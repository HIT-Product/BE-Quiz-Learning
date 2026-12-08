import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import express from 'express'
import JSZip from 'jszip'
import mongoose from 'mongoose'

const uri = process.env.PUBLIC_STUDY_TEST_MONGO_URI

function mixedPdf(image) {
  const text = 'BT /F1 12 Tf 10 20 Td (Text page) Tj ET'
  const paint = 'q 180 0 0 50 0 0 cm /Im0 Do Q'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 50] /Resources << /XObject << /Im0 7 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 180 50] /Resources << /Font << /F1 8 0 R >> >> /Contents 6 0 R >>',
    `<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width 180 /Height 50 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n${image.toString('latin1')}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  const start = body.length
  return Buffer.from(body + 'xref\n0 9\n0000000000 65535 f \n' + offsets.join('') +
    `trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`, 'latin1')
}

test('review queue and private learning paths through authenticated routes', { skip: !uri }, async (t) => {
  assert.match(new URL(uri).pathname, /_test$/)
  const { redisClient } = await import('../../src/configs/redis.config.js')
  redisClient.disconnect()
  t.mock.method(redisClient, 'incr', async () => 1)
  t.mock.method(redisClient, 'expire', async () => 1)
  t.mock.method(redisClient, 'set', async () => 'OK')
  t.mock.method(redisClient, 'eval', async () => 1)
  const { default: clientRouter } = await import('../../src/routers/client/index.js')
  const { getReviewOverview } = await import('../../src/services/client/reviewQueue.service.js')
  const { cardProgressModel, deckModel, flashcardModel, sessionModel, studyActivityModel, userModel } = await import('../../src/models/index.js')
  const { jwtUtils } = await import('../../src/utils/index.js')
  const { default: pathModel } = await import('../../src/models/learningPath.model.js')
  await mongoose.connect(uri)
  t.after(() => mongoose.disconnect())
  await pathModel.init()

  async function createActor() {
    const _id = new mongoose.Types.ObjectId()
    const session = await sessionModel.create({ userId: _id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000) })
    return { _id, token: jwtUtils.generateAccessToken({ _id }, session.id) }
  }
  const owner = await createActor()
  const visitor = await createActor()
  await userModel.create({
    _id: owner._id, email: `${randomUUID()}@example.test`, passwordHash: 'test-only', displayName: 'Tác giả kiểm thử'
  })
  const app = express()
  app.use(express.json(), clientRouter)
  app.use((error, _req, res, _next) => res.status(error.statusCode ?? 500).json({ message: error.message }))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const realFetch = globalThis.fetch
  const steps = Array.from({ length: 4 }, (_, i) => ({
    title: 'Chặng ' + (i + 1), description: 'Phỏng vấn frontend',
    cards: Array.from({ length: 3 }, (_, j) => ({ front: 'Question ' + j, back: 'Trả lời ' + j }))
  }))
  const preview = { title: 'Luyện phỏng vấn', description: '', steps }
  process.env.FLASHCARD_AI_ENABLED = 'true'
  process.env.FLASHCARD_AI_MODELS = 'mock/vision'
  process.env.FLASHCARD_AI_URL = 'https://provider.example.test/v1/chat/completions'
  process.env.FLASHCARD_AI_KEY = 'test-only'
  let imageCalls = 0
  let imageText = 'Bộ nhớ đệm giúp giảm độ trễ.'
  let imageFinishReason
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== process.env.FLASHCARD_AI_URL) return realFetch(url, options)
    const { messages } = JSON.parse(options.body)
    const content = messages[1].content
    let payload = preview
    if (Array.isArray(content)) {
      assert.match(content[1].image_url.url, /^data:image\/(png|jpeg);base64,/)
      imageCalls++
      payload = { text: imageText }
    } else if (JSON.parse(content).sections) {
      payload = { cards: [{ front: 'Bộ nhớ đệm giúp ích gì?', back: 'Giảm độ trễ.', sourceId: '1' }] }
    }
    return Response.json({ choices: [{
      message: { content: JSON.stringify(payload) },
      finish_reason: Array.isArray(content) ? imageFinishReason : undefined
    }] })
  })

  async function api(path, actor = owner, body, expectedError) {
    const data = body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body)
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: data === undefined ? 'GET' : 'POST', body: data,
      headers: {
        Authorization: 'Bearer ' + actor.token,
        ...(typeof data === 'string' && { 'Content-Type': 'application/json' })
      }
    })
    const json = await res.json()
    if (res.status >= 500 && res.status !== expectedError) assert.fail(JSON.stringify(json))
    return { status: res.status, data: json.data }
  }

  const [first, second] = await deckModel.create([
    { ownerId: owner._id, title: 'A', cardCount: 125 },
    { ownerId: owner._id, title: 'B', cardCount: 1 }
  ])
  const cards = await flashcardModel.insertMany(Array.from({ length: 126 }, (_, i) => ({
    deckId: i === 0 ? second._id : first._id, front: 'Câu hỏi ' + i, back: 'Đáp án ' + i
  })))
  await cardProgressModel.insertMany(cards.map((card, i) => ({
    userId: owner._id, flashcardId: card._id, status: i < 2 ? 'remembered' : 'learning',
    correctStreak: i === 0 ? 3 : 0, lastReviewedAt: new Date('2020-01-01'),
    nextReviewAt: i === 0 ? null : new Date('2020-01-02')
  })))
  const boundary = new Date('2025-05-01T17:00:00Z')
  await cardProgressModel.updateOne({ flashcardId: cards[1]._id }, { nextReviewAt: boundary })
  const beforeBoundary = await getReviewOverview(owner._id, new Date(+boundary - 1))
  assert.deepEqual(beforeBoundary.forecast.slice(0, 2).map(({ count }) => count), [125, 1])
  assert.equal((await getReviewOverview(owner._id, boundary)).dueToday, 126)
  const before = (await api('/dashboard')).data.spacedReview
  assert.equal(before.dueToday, 126)
  assert.equal(before.mastered, 1)
  assert.equal(before.forecast.length, 7)
  assert.equal((await api('/reviews/due', visitor)).data.length, 0)
  await cardProgressModel.create({
    userId: visitor._id, flashcardId: cards[0]._id, status: 'remembered', nextReviewAt: new Date('2020-01-02')
  })
  await second.updateOne({ visibility: 'public' })
  const publicDecks = await api('/decks/public?limit=50', visitor)
  assert.equal(publicDecks.status, 200)
  const listedDeck = publicDecks.data.find(({ _id }) => _id === second.id)
  assert.deepEqual(listedDeck?.owner, { displayName: 'Tác giả kiểm thử' })
  assert.equal(listedDeck.ownerId, undefined)
  assert.equal(publicDecks.data.some(({ _id }) => _id === first.id), false)
  assert.equal((await api('/reviews/due', visitor)).data.length, 1)
  await second.updateOne({ visibility: 'private' })
  assert.equal((await api('/reviews/due', visitor)).data.length, 0)
  const batch = (await api('/reviews/due')).data
  assert.equal(batch.length, 100)
  const reviewedIds = new Set()
  async function answer(card, remembered = false, expectedError) {
    const response = await api(`/decks/${card.deckId}/study/cards/${card._id}/review`, owner, {
      remembered, lastReviewedAt: card.lastReviewedAt
    }, expectedError)
    assert.equal(response.status, expectedError ?? 200)
    if (!expectedError) reviewedIds.add(card._id)
  }
  t.mock.method(studyActivityModel, 'updateOne', async () => {
    throw new Error('Simulated failure writing study activity')
  }, { times: 1 })
  await answer(batch[0], true, 500)
  assert.equal(await studyActivityModel.countDocuments({ userId: owner._id }), 0)
  await answer(batch[0], true)
  const reviewed = await cardProgressModel.findOne({ flashcardId: batch[0]._id, userId: owner._id })
    .select('+pendingReviewActivity').lean()
  assert.equal(reviewed.reviewCount, 1)
  assert.equal(reviewed.pendingReviewActivity.length, 0)
  const activity = await studyActivityModel.findOne({ userId: owner._id }).lean()
  assert.deepEqual(activity.firstActivityAt, reviewed.lastReviewedAt)
  for (const card of batch.slice(1, 20)) await answer(card)
  assert.equal((await api('/dashboard')).data.spacedReview.dueToday, 106)
  for (const card of batch.slice(20)) await answer(card)
  const tail = (await api('/reviews/due')).data
  assert.equal(tail.length, 26)
  for (const card of tail) {
    assert.ok(!reviewedIds.has(card._id))
    await answer(card)
  }
  assert.equal(reviewedIds.size, 126)
  assert.deepEqual((await api('/reviews/due')).data, [])
  assert.equal((await api('/dashboard')).data.spacedReview.dueToday, 0)

  const manual = { requestId: randomUUID(), title: 'Lộ trình riêng', deckIds: [second.id, first.id] }
  const saved = (await api('/learning-paths', owner, manual)).data
  assert.equal((await api('/learning-paths', owner, manual)).data._id, saved._id)
  const mine = (await api('/learning-paths')).data.paths[0]
  assert.deepEqual(mine.steps.map(({ title }) => title), ['B', 'A'])
  assert.equal(mine.steps[0].remembered, 1)
  assert.deepEqual((await api('/learning-paths', visitor)).data.paths, [])
  assert.equal((await api('/learning-paths', visitor, manual)).status, 400)

  const input = { goal: 'Phỏng vấn frontend', level: 'Trung cấp', steps: 4, consent: true }
  const generated = (await api('/learning-paths/ai-preview', owner, input)).data
  assert.deepEqual(generated, preview)
  assert.equal(await deckModel.countDocuments({ ownerId: owner._id }), 2)
  const generatedSave = { ...generated, requestId: randomUUID() }
  const realBulkWrite = deckModel.bulkWrite
  t.mock.method(deckModel, 'bulkWrite', async () => {
    throw new Error('Simulated interruption before decks were saved')
  }, { times: 1 })
  assert.equal((await api('/learning-paths/ai-save', owner, generatedSave, 500)).status, 500)
  const afterReload = (await api('/learning-paths', owner)).data
  assert.equal(afterReload.paths.length, 1)
  assert.deepEqual(afterReload.pending.map(({ requestId, title }) => ({ requestId, title })), [
    { requestId: generatedSave.requestId, title: generated.title }
  ])
  const { requestId } = afterReload.pending[0]
  assert.deepEqual((await api('/learning-paths', visitor)).data.pending, [])
  assert.equal((await api('/learning-paths/ai-resume', visitor, { requestId })).status, 404)
  const [a, b] = await Promise.all([
    api('/learning-paths/ai-resume', owner, { requestId }), api('/learning-paths/ai-save', owner, generatedSave)
  ])
  assert.equal(a.data._id, b.data._id)
  assert.equal(deckModel.bulkWrite, realBulkWrite)
  assert.equal(await deckModel.countDocuments({ ownerId: owner._id }), 6)
  const aiPath = (await api('/learning-paths')).data.paths.find(({ source }) => source === 'ai')
  assert.deepEqual(aiPath.steps.map(({ cardCount }) => cardCount), [3, 3, 3, 3])
  assert.deepEqual((await api('/learning-paths')).data.pending, [])
  assert.equal(await flashcardModel.countDocuments({ deckId: { $in: aiPath.steps.map(({ _id }) => _id) } }), 12)
  const publicDraft = { requestId: randomUUID(), title: 'IELTS cache', visibility: 'public', deckIds: [second.id] }
  assert.equal((await api('/learning-paths', owner, publicDraft)).status, 400)
  await second.updateOne({ visibility: 'public' })
  const mixed = (await api('/learning-paths/ai-save', visitor, {
    requestId: randomUUID(), title: 'IELTS cache', visibility: 'public',
    steps: [{ deckId: second.id }, generated.steps[0]]
  })).data
  const catalog = (await api('/learning-paths/public?q=IELTS', owner)).data
  assert.equal(catalog.total, 1)
  assert.deepEqual(catalog.paths[0].steps.map(({ title }) => title), ['B', generated.steps[0].title])
  assert.equal(catalog.paths[0].steps[1].owned, false)
  assert.equal(await deckModel.countDocuments({ ownerId: visitor._id, visibility: 'public' }), 1)
  const bookmark = `http://127.0.0.1:${server.address().port}/learning-paths/${mixed._id}/bookmark`
  const setBookmark = (saved) => fetch(bookmark, {
    method: 'PUT', headers: { Authorization: 'Bearer ' + owner.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ saved })
  })
  assert.equal((await setBookmark(true)).status, 200)
  assert.equal((await api('/learning-paths/saved', owner)).data[0]._id, mixed._id)
  assert.deepEqual((await api('/learning-paths/saved', visitor)).data, [])
  assert.equal((await setBookmark(false)).status, 200)
  assert.deepEqual((await api('/learning-paths/saved', owner)).data, [])
  await second.updateOne({ visibility: 'private' })
  const updated = (await api('/learning-paths/public/' + mixed._id, visitor)).data
  assert.equal(updated.steps[0].missing, true)
  const { decodeLearningPath } = await import('../../src/services/client/learningPath.service.js')
  assert.equal(decodeLearningPath({ ...preview, steps: steps.slice(1) }, 4), null)
  assert.equal(decodeLearningPath({ ...preview, steps: [steps[1], ...steps.slice(1)] }, 4), null)

  const { createCanvas } = await import('@napi-rs/canvas')
  const image = createCanvas(180, 50)
  image.getContext('2d').fillText('Bộ nhớ đệm', 8, 20)
  const upload = new FormData()
  upload.append('file', new Blob([image.toBuffer('image/png')], { type: 'image/png' }), 'notes.png')
  const documentEndpoint = `/decks/${first.id}/cards/ai-documents`
  assert.equal((await api(documentEndpoint, owner, upload)).status, 400)
  assert.equal(imageCalls, 0)
  upload.append('ocrConsent', 'true')
  const attachment = (await api('/learning-paths/ai-image', owner, upload)).data
  assert.match(attachment.text, /Bộ nhớ đệm/)
  const { data: document } = await api(documentEndpoint, owner, upload)
  assert.match(document.units[0].text, /Bộ nhớ đệm/)
  async function createEditedCard(documentId, index, back) {
    const draft = (await api(`/decks/${first.id}/cards/ai-drafts`, owner, {
      mode: 'document', type: 'qa', count: 1, consent: true, documentId, indices: [index]
    })).data
    const [{ id, front }] = draft.cards
    assert.equal((await api(`/decks/${first.id}/cards/ai-drafts/${draft.draftId}/commit`, owner, {
      cards: [{ id, front, back }]
    })).status, 200)
    assert.equal(await flashcardModel.countDocuments({ deckId: first._id, back }), 1)
  }
  await createEditedCard(document.documentId, 0, 'Đáp án đã sửa từ PNG.')

  const pdf = new FormData()
  pdf.append('file', new Blob([mixedPdf(image.toBuffer('image/jpeg'))], { type: 'application/pdf' }), 'mixed.pdf')
  const direct = (await api(documentEndpoint, owner, pdf)).data
  assert.deepEqual(direct.units.map(({ text }) => text), ['', 'Text page'])
  assert.equal(imageCalls, 2)
  await createEditedCard(direct.documentId, 1, 'Đáp án đã sửa từ PDF có chữ.')
  pdf.append('ocrConsent', 'true')
  const scanned = (await api(documentEndpoint, owner, pdf)).data
  assert.deepEqual(scanned.units.map(({ text }) => text), ['Bộ nhớ đệm giúp giảm độ trễ.', 'Text page'])
  assert.equal(imageCalls, 3)
  await createEditedCard(scanned.documentId, 0, 'Đáp án đã sửa từ trang scan.')

  const docx = new JSZip()
  docx.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  docx.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  docx.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Ghi chú về bộ nhớ đệm.</w:t></w:r></w:p></w:body></w:document>')
  const documents = [
    ['notes.txt', Buffer.from('Ghi chú về bộ nhớ đệm.')],
    ['notes.docx', await docx.generateAsync({ type: 'nodebuffer' })]
  ]
  for (const [name, bytes] of documents) {
    const form = new FormData()
    form.append('file', new Blob([bytes]), name)
    const { data } = await api(documentEndpoint, owner, form)
    assert.match(data.units[0].text, /bộ nhớ đệm/)
    await createEditedCard(data.documentId, 0, 'Đáp án đã sửa từ ' + name)
  }
  imageText = 'A'.repeat(6000) + 'END'
  const longer = (await api(documentEndpoint, owner, upload)).data
  assert.equal(longer.units[0].text, imageText)
  imageFinishReason = 'length'
  assert.equal((await api(documentEndpoint, owner, upload)).status, 422)

  imageFinishReason = 'stop'
  imageText = 'Ảnh ghi chú để kiểm tra nhóm OCR.'
  const imageIds = []
  for (let index = 1; index <= 25; index++) {
    const form = new FormData()
    form.append('file', new Blob([image.toBuffer('image/png')], { type: 'image/png' }), `anh-${index}.png`)
    form.append('ocrConsent', 'true')
    imageIds.push((await api(documentEndpoint, owner, form)).data.documentId)
  }
  const groupEndpoint = documentEndpoint + '/group'
  const group = await api(groupEndpoint, owner, { documentIds: imageIds })
  assert.equal(group.status, 200)
  assert.equal(group.data.units.length, 25)
  assert.equal(group.data.units[24].name, 'anh-25.png')
  assert.equal((await api(groupEndpoint, visitor, { documentIds: imageIds })).status, 404)
  assert.equal((await api(groupEndpoint, owner, { documentIds: [...imageIds, new mongoose.Types.ObjectId().toString()] })).status, 400)
  await createEditedCard(group.data.documentId, 24, 'Đáp án sửa từ ảnh 25.')
})
