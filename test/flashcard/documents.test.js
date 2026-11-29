import assert from 'node:assert/strict'
import JSZip from 'jszip'
import test from 'node:test'

const { extractDocument } = await import('../../src/services/client/flashcardDocuments.service.js')

test('extracts Vietnamese UTF-8 paragraphs and rejects a mislabelled upload', async () => {
  const document = await extractDocument({ originalname: 'ghi-chu.txt', buffer: Buffer.from('Tiếng Việt\n\nMục tiếp theo.') })
  assert.deepEqual(document.units.map(({ text }) => text), ['Tiếng Việt', 'Mục tiếp theo.'])
  await assert.rejects(extractDocument({ originalname: 'bad.pdf', buffer: Buffer.from('Plain text') }), { statusCode: 400 })
})

function pdfWithBlankThenText() {
  const stream = 'BT /F1 12 Tf 24 50 Td (Page two) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = body.length
    body += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
    return offset
  })
  const xref = body.length
  body += 'xref\n0 7\n0000000000 65535 f \n' + offsets.map((offset) => String(offset).padStart(10, '0') + ' 00000 n \n').join('')
  return Buffer.from(body + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF')
}

test('preserves the physical page number when a PDF has pages without text', async () => {
  const document = await extractDocument({ originalname: 'example.pdf', buffer: pdfWithBlankThenText() })
  assert.deepEqual(document.units.map(({ page, text }) => [page, text]), [[1, ''], [2, 'Page two']])
})

test('extracts DOCX headings as selectable sections', async () => {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Khí hậu</w:t></w:r></w:p>
    <w:p><w:r><w:t>Nội dung bài học.</w:t></w:r></w:p>
    </w:body></w:document>`)
  const document = await extractDocument({
    originalname: 'notes.docx',
    buffer: await zip.generateAsync({ type: 'nodebuffer' })
  })
  assert.equal(document.units[0].label, 'Khí hậu')
  assert.match(document.units[0].text, /Nội dung bài học/u)
})

test('rejects a small DOCX upload whose expanded entries exceed the budget', async () => {
  const zip = new JSZip()
  zip.file('word/document.xml', Buffer.alloc(25 * 1024 * 1024, 32))
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  assert.ok(buffer.length < 10 * 1024 * 1024)
  await assert.rejects(extractDocument({ originalname: 'large.docx', buffer }), { statusCode: 413 })
})
