import { extname, basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import yauzl from 'yauzl'
import JSZip from 'jszip'

import ApiError from '../../utils/ApiError.js'

const maxUnits = 200
const maxExtractedChars = 500000
const maxDocxBytes = 24 * 1024 * 1024
const maxDocxEntries = 1000

async function readBoundedDocx(buffer) {
  const archive = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) reject(error)
      else resolve(zip)
    })
  })
  try {
    if (archive.entryCount > maxDocxEntries) throw new ApiError(413, 'DOCX chứa quá nhiều mục.')
    let bytes = 0
    const names = new Set()
    const checked = new JSZip()
    for await (const entry of archive.eachEntry()) {
      if (names.has(entry.fileName)) throw new ApiError(400, 'DOCX có mục trùng tên.')
      names.add(entry.fileName)
      if (bytes + entry.uncompressedSize > maxDocxBytes) {
        throw new ApiError(413, 'Nội dung DOCX sau giải nén vượt quá giới hạn.')
      }
      if (entry.fileName.endsWith('/')) continue
      const stream = await new Promise((resolve, reject) => {
        archive.openReadStream(entry, (error, input) => {
          if (error) reject(error)
          else resolve(input)
        })
      })
      const chunks = []
      for await (const chunk of stream) {
        bytes += chunk.length
        if (bytes > maxDocxBytes) throw new ApiError(413, 'Nội dung DOCX sau giải nén vượt quá giới hạn.')
        chunks.push(chunk)
      }
      checked.file(entry.fileName, Buffer.concat(chunks))
    }
    return await checked.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
  } finally {
    archive.close()
  }
}

export async function extractDocument(file) {
  if (!file) throw new ApiError(400, 'Hãy chọn một tài liệu.')
  const name = basename(file.originalname)
  const extension = extname(name).toLowerCase()
  let units
  try {
    if (extension === '.txt' && !file.buffer.includes(0)) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer)
      units = text.split(/\r?\n\s*\r?\n/u).flatMap((paragraph) => paragraph.match(/[\s\S]{1,6000}/gu) ?? [])
        .map((part, index) => ({ label: 'Đoạn ' + (index + 1), text: part.trim() }))
    } else if (extension === '.docx' && file.buffer.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) {
      const buffer = await readBoundedDocx(file.buffer)
      const mammoth = (await import('mammoth')).default
      const { value } = await mammoth.convertToMarkdown({ buffer }, {
        convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
        externalFileAccess: false
      })
      units = []
      for (const line of value.split(/\r?\n/u)) {
        const heading = line.match(/^#{1,6}\s+(.+)$/u)
        if (heading || !units.length) units.push({ label: heading ? heading[1] : 'Nội dung', text: '' })
        units.at(-1).text += line + '\n'
      }
    } else if (extension === '.pdf' && file.buffer.subarray(0, 5).toString() === '%PDF-') {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const resources = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
      const task = getDocument({
        data: new Uint8Array(file.buffer),
        isEvalSupported: false,
        useSystemFonts: false,
        standardFontDataUrl: join(resources, 'standard_fonts') + '/',
        cMapUrl: join(resources, 'cmaps') + '/'
      })
      try {
        const pdf = await task.promise
        if (pdf.numPages > maxUnits) throw new ApiError(400, 'Tài liệu có quá 200 trang.')
        units = []
        let chars = 0
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
          const page = await pdf.getPage(pageNumber)
          const content = await page.getTextContent()
          const text = content.items.map((item) => item.str ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim()
          chars += text.length
          if (chars > maxExtractedChars) throw new ApiError(400, 'Tài liệu có quá nhiều văn bản.')
          units.push({ label: 'Trang ' + pageNumber, page: pageNumber, text })
          page.cleanup()
        }
      } finally {
        await task.destroy()
      }
    } else {
      throw new ApiError(400, 'Chọn file TXT UTF-8, DOCX hoặc PDF có văn bản.')
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error.code === 'ERR_MODULE_NOT_FOUND') throw new ApiError(503, 'Bộ đọc tài liệu chưa sẵn sàng.')
    throw new ApiError(422, 'Không đọc được tài liệu. Hãy kiểm tra định dạng hoặc mật khẩu bảo vệ.')
  }
  if (units.length > maxUnits || units.reduce((sum, unit) => sum + unit.text.length, 0) > maxExtractedChars) {
    throw new ApiError(400, 'Tài liệu vượt giới hạn văn bản. Hãy chia thành các file nhỏ hơn.')
  }
  if (!units.some((unit) => unit.text.trim())) throw new ApiError(422, 'Tài liệu không có văn bản để tạo thẻ. PDF scan cần OCR.')
  return { name, units }
}
