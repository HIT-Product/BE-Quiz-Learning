import { StatusCodes } from 'http-status-codes'

import { DECK_VISIBILITY, FLASHCARD_SOURCE } from '../../constants/index.js'
import { deckModel, flashcardModel, folderModel, deckCopyLogModel, userModel } from '../../models/index.js'
import { ApiError } from '../../utils/index.js'

// Tìm deck sở hữu
const findOwnedDeck = async (deckId, ownerId) => {
  const deck = await deckModel.findOne({ _id: deckId, ownerId })
  if (!deck) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }
  return deck
}

// Kiểm tra folder sở hữu
const assertOwnedFolder = async (folderId, ownerId) => {
  if (!folderId) return
  const folder = await folderModel.findOne({ _id: folderId, ownerId })
  if (!folder) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy thư mục.')
  }
}

// Lấy danh sách deck của tôi
const list = async (ownerId, { folderId } = {}) => {
  const filter = { ownerId }
  if (folderId) filter.folderId = folderId
  return deckModel.find(filter).sort({ createdAt: -1 })
}

// Lấy chi tiết deck
const getById = async (deckId, userId) => {
  const deck = await deckModel.findById(deckId)
  if (!deck) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }

  const isOwner = deck.ownerId.toString() === userId.toString()
  if (!isOwner && deck.visibility !== DECK_VISIBILITY.PUBLIC) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ.')
  }

  return deck
}

// Tạo deck
const create = async (ownerId, payload) => {
  await assertOwnedFolder(payload.folderId, ownerId)
  return deckModel.create({ ...payload, ownerId })
}

// Cập nhật deck
const update = async (deckId, ownerId, payload) => {
  const deck = await findOwnedDeck(deckId, ownerId)
  if (payload.folderId !== undefined) {
    await assertOwnedFolder(payload.folderId, ownerId)
  }
  const filter = { _id: deck._id, ownerId }
  if (payload.visibility === DECK_VISIBILITY.PUBLIC) filter.moderationHidden = { $ne: true }
  const updated = await deckModel.findOneAndUpdate(filter, { $set: payload }, { new: true, runValidators: true })
  if (!updated) throw new ApiError(StatusCodes.CONFLICT, 'Bộ thẻ không thể công khai hoặc đã bị xóa.')
  return updated
}

// Xoá deck
const remove = async (deckId, ownerId) => {
  const deck = await findOwnedDeck(deckId, ownerId)
  await flashcardModel.deleteMany({ deckId: deck._id })
  await deck.deleteOne()
}

// Copy deck public
const copy = async (sourceDeckId, userId) => {
  const source = await deckModel.findById(sourceDeckId)
  if (!source || source.visibility !== DECK_VISIBILITY.PUBLIC) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ công khai.')
  }

  const sourceCards = await flashcardModel.find({ deckId: source._id }).sort({ sortOrder: 1 })

  const newDeck = new deckModel({
    ownerId: userId,
    title: source.title,
    description: source.description,
    visibility: DECK_VISIBILITY.PRIVATE,
    copiedFromId: source._id,
    cardCount: sourceCards.length
  })

  try {
    if (sourceCards.length > 0) {
      const clonedCards = sourceCards.map((card) => ({
        deckId: newDeck._id,
        front: card.front,
        back: card.back,
        ipa: card.ipa,
        example: card.example,
        stem: card.stem,
        cardType: card.cardType,
        distractors: card.distractors,
        sortOrder: card.sortOrder,
        source: FLASHCARD_SOURCE.COPY
      }))
      await flashcardModel.insertMany(clonedCards)
    }

    await newDeck.save()
    await deckCopyLogModel.create({ sourceDeckId: source._id, copiedDeckId: newDeck._id, copiedBy: userId })
    await deckModel.updateOne({ _id: sourceDeckId }, { $inc: { copyCount: 1 } })
  } catch (error) {
    await Promise.allSettled([
      flashcardModel.deleteMany({ deckId: newDeck._id }),
      deckCopyLogModel.deleteOne({ copiedDeckId: newDeck._id }),
      deckModel.deleteOne({ _id: newDeck._id, ownerId: userId })
    ])
    throw error
  }

  return newDeck
}

const publicListFields = { title: 1, description: 1, cardCount: 1, copyCount: 1, updatedAt: 1, ownerId: 1 }

const listPublic = async ({ q, sort, page, limit, hasCards } = {}) => {
  // Tự coerce + default vì middleware không ghi lại req.query, query params là string
  const pageNum = Math.max(1, Number(page) || 1)
  const limitNum = Math.min(50, Math.max(1, Number(limit) || 20))
  const keyword = (q || '').trim()
  const skip = (pageNum - 1) * limitNum

  const filter = { visibility: DECK_VISIBILITY.PUBLIC }
  if (hasCards === 'true' || hasCards === true) filter.cardCount = { $gt: 0 }
  let order = { createdAt: -1, _id: -1 }
  let projection = publicListFields
  if (keyword) {
    filter.$text = { $search: keyword }
    projection = { ...publicListFields, score: { $meta: 'textScore' } }
    if (!sort) order = { score: { $meta: 'textScore' }, ...order }
  }
  if (sort === 'popular') order = { copyCount: -1, ...order }

  const [decks, total] = await Promise.all([
    deckModel.find(filter, projection).sort(order).skip(skip).limit(limitNum)
      .populate('ownerId', 'displayName avatarUrl -_id').lean(),
    deckModel.countDocuments(filter)
  ])
  const data = decks.map(({ ownerId: owner, ...deck }) => ({ ...deck, owner }))
  return { data, total, page: pageNum, limit: limitNum }
}

// Lấy đầy đủ dữ liệu cho màn chi tiết deck công khai
const getPublicById = async (deckId, { preview = false } = {}) => {
  const deck = await deckModel.findOne({ _id: deckId, visibility: DECK_VISIBILITY.PUBLIC }).lean()
  if (!deck) {
    throw new ApiError(StatusCodes.NOT_FOUND, 'Không tìm thấy bộ thẻ công khai.')
  }

  const filter = { deckId: deck._id }
  const cardsQuery = flashcardModel.find(filter).sort({ sortOrder: 1, createdAt: 1 })
  if (preview) cardsQuery.limit(5)
  const [owner, cards, totalCards] = await Promise.all([
    userModel.findById(deck.ownerId).select(preview ? 'displayName avatarUrl -_id' : 'displayName avatarUrl').lean(),
    cardsQuery.select(preview ? 'front back' : 'front back stem cardType distractors sortOrder').lean(),
    preview ? flashcardModel.countDocuments(filter) : null
  ])

  if (preview) {
    const { _id, title, description, copyCount } = deck
    return { _id, title, description, copyCount, owner, cards, cardCount: totalCards }
  }
  return { ...deck, owner, cards, cardCount: cards.length }
}

export default { list, listPublic, getPublicById, getById, create, update, remove, copy }
