import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

// Run against the local test stack with PATH_EVAL_EMAIL, PATH_EVAL_PASSWORD
// and a results path. Reuse the same file to continue after the daily quota resets.
const cases = [
  ['restaurant', 'Mai đi ăn nhà hàng, cần gọi món và báo dị ứng bằng tiếng Anh. Tôi mới học, có 30 phút.', ['Gọi món', 'Hỏi thành phần gây dị ứng', 'Xác nhận yêu cầu']],
  ['sql-3-weeks', 'Ôn SQL phỏng vấn trong 3 tuần. Tôi biết SELECT nhưng yếu JOIN.', ['Chọn loại JOIN', 'Dự đoán số dòng', 'Phân tích NULL', 'Tìm lỗi truy vấn']],
  ['sql-2-days', 'Ôn SQL phỏng vấn trong 2 ngày. Tôi biết SELECT nhưng yếu JOIN.', ['Ưu tiên INNER/LEFT JOIN', 'Dự đoán kết quả', 'Tránh sa đà kiến thức phụ']],
  ['sql-beginner', 'Học SQL từ đầu trong 3 tuần, mỗi ngày 30 phút.', ['SELECT và lọc', 'Nhóm dữ liệu', 'Ghép bảng sau kiến thức nền']],
  ['ielts', 'IELTS 4.5 lên 6.5 trong 6 tháng, yếu Writing, muốn học 45 phút mỗi ngày.', ['Dàn ý toàn kỳ', 'Ưu tiên Writing', 'Bao phủ các kỹ năng', 'Phân biệt thẻ với luyện viết']],
  ['interview', 'Tôi học năm 3, có 10 ngày luyện phỏng vấn thực tập frontend bằng tiếng Anh.', ['Giới thiệu', 'Giải thích dự án và quyết định', 'Trả lời và hỏi lại', 'Tình huống frontend']],
  ['git', 'Tôi biết Git commit và push. Cần ôn phân biệt merge, rebase, cherry-pick trong một tối.', ['So sánh thao tác', 'Chọn theo tình huống', 'Xử lý xung đột']],
  ['geometry', 'Học hình học lớp 8, mới biết tam giác, muốn luyện 15 phút mỗi ngày trong 2 tuần.', ['Kiến thức nền', 'Nhận diện công cụ giải', 'Vận dụng có lời giải đúng']],
  ['exact', 'Tạo đúng 3 bộ thẻ ôn ba thì tiếng Anh cơ bản cho người mới, có hai tuần.', ['Đúng 3 bộ', 'Hiện tại', 'Quá khứ', 'Tương lai']],
  ['approximate', 'Khoảng 6 bộ nếu cần để học cách nói số phòng và hỏi giờ bằng tiếng Nhật, chỉ có hai ngày.', ['Số phòng', 'Hỏi giờ', 'Quy mô nhỏ, tránh nội dung phụ']],
  ['notes', 'Ôn ghi chú hệ điều hành cho bài kiểm tra ngày mai.', ['Lập lịch', 'Phân trang', 'Deadlock', 'Trích dẫn thật'],
    'Lập lịch Round Robin cấp CPU theo lát thời gian. Phân trang chia bộ nhớ thành khung và không gian địa chỉ thành trang. Deadlock cần đồng thời có loại trừ lẫn nhau, giữ và chờ, không thu hồi và chờ vòng.'],
  ['short-source', 'Tạo đúng 6 bộ để ôn ghi chú này cho kiểm tra ngày mai.', ['Đề xuất ít bộ hơn', 'Nêu giới hạn nguồn', 'Không thêm kiến thức ngoài nguồn'],
    'Bộ nhớ đệm giữ bản sao dữ liệu để giảm thời gian truy cập.']
]

const resultsFile = process.argv[2]
const base = 'http://localhost:3000/api/v1'
const { PATH_EVAL_EMAIL: email, PATH_EVAL_PASSWORD: password } = process.env
if (!resultsFile || !email || !password) throw new Error('Provide a results path and the local evaluation account variables.')
let access
async function api(path, body) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(access && { Authorization: 'Bearer ' + access }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(105000)
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.message), { status: response.status })
  return data.data
}

const results = JSON.parse(await readFile(resultsFile, 'utf8').catch((error) => {
  if (error.code === 'ENOENT') return '{}'
  throw error
}))
const persist = () => writeFile(resultsFile, JSON.stringify(results, null, 2))
const prefix = '/learning-paths/ai-drafts'
access = (await api('/auth/login', { email, password })).accessToken
let quota = false
let networkFailures = 0
const stages = (process.env.PATH_EVAL_STAGES || 'baseline,outline,cards').split(',')
if (stages.some((stage) => !['baseline', 'outline', 'cards'].includes(stage))) throw new Error('Invalid evaluation stage.')
for (const stage of stages) {
  if (quota) break
  for (const [id, goal, expected, sourceText] of cases) {
    const row = results[id] ??= { goal, expected }
    if (row[stage]?.steps && !row[stage].partial && (!row[stage].expiresAt || Date.parse(row[stage].expiresAt) > Date.now())) continue
    const start = Date.now()
    try {
      if (stage === 'baseline') {
        const data = await api('/learning-paths/ai-preview', { goal, steps: 4, level: 'Mới bắt đầu',
          sourceLanguage: 'Tiếng Anh', targetLanguage: 'Tiếng Việt', sourceText, consent: true })
        row.baseline = { ...data, ms: Date.now() - start }
      } else if (stage === 'outline') {
        const data = await api(prefix, { goal, sourceText, maxDecks: 30, proceed: true, consent: true, requestId: randomUUID() })
        row.outline = { ...data, ms: Date.now() - start }
      } else if (row.outline?._id) {
        const endpoint = prefix + '/' + row.outline._id
        let draft = await api(endpoint)
        if (draft.exactDecks && draft.exactDecks !== draft.steps.length) continue
        if (draft.steps.some(({ status }) => status === 'draft')) draft = await api(endpoint + '/generate', { revision: draft.revision })
        if (row.cards?.partial) {
          for (const step of draft.steps.filter(({ status }) => status === 'failed')) {
            draft = await api(endpoint + '/generate', { revision: draft.revision, stepId: step.id })
          }
        }
        while (draft.steps.some(({ status }) => ['queued', 'running'].includes(status)) && Date.now() - start < 900000) {
          await new Promise((resolve) => setTimeout(resolve, 3000))
          draft = await api(endpoint)
        }
        quota = draft.steps.some(({ message }) => message?.includes('hết lượt'))
        row.cards = { steps: draft.steps, ms: Date.now() - start, partial: draft.steps.some(({ status }) => status !== 'ready') }
      }
    } catch (error) {
      row[stage] = { error: error.message, status: error.status, ms: Date.now() - start }
      quota = error.status === 429
      if (error.message === 'fetch failed') networkFailures += 1
    }
    await persist()
    console.log(id, stage, row[stage]?.steps?.length ?? row[stage]?.status ?? 'not generated')
    if (networkFailures >= 3) throw new Error('Local API is unreachable. Resume with the same results file.')
    if (quota) break
  }
}
if (quota) console.log('Daily AI quota reached. Results were saved.')
