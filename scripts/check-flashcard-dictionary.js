import { buildDictionary, createDictionarySearch, dictionaryKey } from '../src/services/client/flashcardDictionary.service.js'

const cases = [
  ['bank', 'ngân hàng'], ['bank', 'bờ sông'], ['light', 'ánh sáng'], ['light', 'nhẹ'],
  ['match', 'trận đấu'], ['apple', 'quả táo'], ['water', 'nước'], ['teacher', 'giáo viên'],
  ['school', 'trường học'], ['language', 'ngôn ngữ'], ['book', 'sách'], ['computer', 'máy tính'],
  ['internet', 'mạng internet'], ['airport', 'sân bay'], ['library', 'thư viện'], ['hospital', 'bệnh viện'],
  ['railway station', 'nhà ga'], ['ice cream', 'kem'], ['public transport', 'giao thông công cộng'],
  ['job interview', 'phỏng vấn xin việc'], ['work experience', 'kinh nghiệm làm việc'],
  ['customer service', 'dịch vụ khách hàng'], ['time management', 'quản lý thời gian'],
  ['teamwork', 'làm việc nhóm'], ['greenhouse effect', 'hiệu ứng nhà kính']
]
const holdout = [
  ['deadline', 'hạn chót'],
  ['scholarship', 'học bổng'],
  ['neighborhood', 'khu phố'],
  ['traffic jam', 'tắc đường'],
  ['climate change', 'biến đổi khí hậu'],
  ['seat belt', 'dây an toàn'],
  ['first aid', 'sơ cứu'],
  ['hot air balloon', 'khinh khí cầu'],
  ['password', 'mật khẩu'],
  ['appointment', 'cuộc hẹn'],
  ['battery', 'pin'],
  ['umbrella', 'ô'],
  ['fair', 'công bằng'],
  ['spring', 'mùa xuân'],
  ['spring', 'lò xo']
]

const snapshot = process.argv[2]
if (!snapshot) throw new Error('Usage: node scripts/check-flashcard-dictionary.js /path/to/kaikki.jsonl')
const dictionary = await buildDictionary(snapshot)
const { find } = createDictionarySearch(dictionary)
const lookup = { allowVariants: true, suggest: true }
const matchKey = (value) => dictionaryKey(value).replace(/\s*[-‐‑]\s*/gu, ' ')
for (const [suite, queries] of [['plan', cases], ['holdout', holdout]]) {
  for (const [direction, flip] of [['en-vi', false], ['vi-en', true]]) {
    let hits = 0
    let missing = 0
    let firstChoice = 0
    let withIpa = 0
    for (const [english, vietnamese] of queries) {
      const key = dictionaryKey(flip ? vietnamese : english)
      const results = find(key, direction, lookup)
      const wanted = matchKey(flip ? english : vietnamese)
      const position = results.findIndex((result) => matchKey(flip ? result.english : result.vietnamese) === wanted)
      if (position < 0) {
        missing++
        console.log(direction, 'MISSING', key, wanted)
      } else {
        hits++
        if (position === 0) firstChoice++
      }
      if (results.slice(0, 3).some((result) => result.ipa)) withIpa++
    }
    console.log(suite, direction, 'top-3 hits', hits + '/' + queries.length, 'missing', missing, 'top-1', firstChoice + '/' + queries.length, 'IPA', withIpa + '/' + queries.length)
    if (hits / queries.length < 0.8) process.exitCode = 1
  }
}
