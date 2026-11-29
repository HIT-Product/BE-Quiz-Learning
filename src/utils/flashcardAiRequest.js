import { inspect } from 'node:util'

export function isFlashcardAiRequest(req) {
  const path = (req.originalUrl || req.url || '').split('?')[0]
  return /\/decks\/[^/]+\/cards\/ai-(?:drafts|documents)(?:\/|$)/i.test(path)
}

export function formatRequestBody(req) {
  return isFlashcardAiRequest(req) ? '[redacted]' : JSON.stringify(req.body)
}

export function formatMongoDebug(collection, method, args) {
  const operation = 'MongoDB ' + collection + '.' + method
  return collection === 'flashcarddrafts' || collection === 'flashcards'
    ? operation
    : operation + ' ' + inspect(args)
}
