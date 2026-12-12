import { StatusCodes } from 'http-status-codes'
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk'

import { envConfig } from '../../configs/index.js'
import { ApiError, logger } from '../../utils/index.js'
import roomSessionService from '../../sockets/services/roomSession.service.js'

const apiUrl = String(envConfig.livekit?.url || '')
  .replace(/^wss:/, 'https:')
  .replace(/^ws:/, 'http:')

const liveKitCloud = Boolean(apiUrl && new URL(apiUrl).hostname.endsWith('.livekit.cloud'))
const participantIdentity = (userId, lease) => `${String(userId)}-${lease.generation}-${lease.socketId}`

const client =
  apiUrl && envConfig.livekit?.apiKey && envConfig.livekit?.apiSecret
    ? new RoomServiceClient(apiUrl, envConfig.livekit.apiKey, envConfig.livekit.apiSecret)
    : null

const assertConfigured = () => {
  if (!client) {
    throw new ApiError(StatusCodes.SERVICE_UNAVAILABLE, 'Dịch vụ âm thanh và hình ảnh chưa được cấu hình.')
  }
  return client
}

const matchesUserIdentity = (identity, userId) => {
  const prefix = `${String(userId)}-`
  return String(identity) === String(userId) || String(identity).startsWith(prefix)
}

const listUserParticipants = async (roomId, userId) => {
  try {
    const participants = await assertConfigured().listParticipants(String(roomId))
    return participants.filter((participant) => matchesUserIdentity(participant.identity, userId))
  } catch (error) {
    ignoreMissing(error)
    return []
  }
}

const issueParticipantToken = async ({ room, user, deviceId, sessionId }) => {
  assertConfigured()
  const activeDevice = await roomSessionService.getActiveDevice(user._id)
  const ownsLease =
    activeDevice &&
    String(activeDevice.roomId) === String(room._id) &&
    String(activeDevice.deviceId) === String(deviceId) &&
    String(activeDevice.sessionId) === String(sessionId)

  if (!ownsLease) {
    throw new ApiError(StatusCodes.CONFLICT, 'Phiên phòng học không còn hợp lệ. Hãy kết nối lại.')
  }

  const isHost = String(room.hostId) === String(user._id)
  const sources = []
  if (room.settings?.cameraAllowed !== false) sources.push(TrackSource.CAMERA)
  if (room.settings?.micAllowed !== false && (isHost || !room.settings?.micLocked)) {
    sources.push(TrackSource.MICROPHONE)
  }
  if (room.settings?.screenShareAllowed !== false) {
    sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO)
  }

  const identity = participantIdentity(user._id, activeDevice)
  const token = new AccessToken(envConfig.livekit.apiKey, envConfig.livekit.apiSecret, {
    identity,
    name: user.displayName,
    ttl: '60s',
    metadata: JSON.stringify({
      userId: String(user._id),
      roomId: String(room._id),
      generation: Number(activeDevice.generation)
    })
  })
  token.addGrant({
    room: String(room._id),
    roomJoin: true,
    canSubscribe: true,
    canPublish: sources.length > 0,
    canPublishData: true,
    canPublishSources: sources
  })

  return {
    token: await token.toJwt(),
    url: envConfig.livekit.url,
    identity
  }
}

const ignoreMissing = (error) => {
  const message = String(error?.message || '').toLowerCase()
  if (error?.code === 5 || message.includes('not found') || message.includes('does not exist')) return
  throw error
}

const removeParticipant = async (roomId, userId, previousLease) => {
  const service = assertConfigured()
  const [participants, lease] = await Promise.all([
    listUserParticipants(roomId, userId),
    previousLease ?? roomSessionService.getActiveDevice(userId)
  ])
  const identities = new Set(participants.map(({ identity }) => identity))
  // Include a token issued to a session that has yet to open its media connection.
  if (liveKitCloud && String(lease?.roomId) === String(roomId)) {
    identities.add(participantIdentity(userId, lease))
  }
  const cutoff = liveKitCloud ? { revokeTokenTs: BigInt(Math.floor(Date.now() / 1000) + 1) } : undefined
  await Promise.all([...identities].map((identity) =>
    service.removeParticipant(String(roomId), identity, cutoff).catch(ignoreMissing)
  ))
}

const deleteRoom = async (roomId) => {
  try {
    await assertConfigured().deleteRoom(String(roomId))
  } catch (error) {
    ignoreMissing(error)
  }
}

const muteMemberMicrophone = async (roomId, userId) => {
  const service = assertConfigured()
  const participants = await listUserParticipants(roomId, userId)
  await Promise.all(participants.flatMap(({ identity, tracks = [] }) => tracks
    .filter(track => track.source === TrackSource.MICROPHONE && !track.muted)
    .map(track => service.mutePublishedTrack(String(roomId), identity, track.sid, true))))
}

const muteAllMicrophones = async (roomId, exceptUserId = null) => {
  const service = assertConfigured()
  let participants
  try {
    participants = await service.listParticipants(String(roomId))
  } catch (error) {
    ignoreMissing(error)
    return
  }
  const jobs = []
  for (const participant of participants) {
    if (exceptUserId && matchesUserIdentity(participant.identity, exceptUserId)) continue
    for (const track of participant.tracks || []) {
      if (track.source === TrackSource.MICROPHONE && !track.muted) {
        jobs.push(service.mutePublishedTrack(String(roomId), participant.identity, track.sid, true))
      }
    }
  }
  await Promise.allSettled(jobs)
}

const updateMicrophonePermission = async ({
  roomId,
  userId,
  allowMicrophone,
  allowCamera = true,
  allowScreenShare = true
}) => {
  const sources = []
  if (allowCamera) sources.push(TrackSource.CAMERA)
  if (allowMicrophone) sources.push(TrackSource.MICROPHONE)
  if (allowScreenShare) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO)

  const service = assertConfigured()
  const participants = await listUserParticipants(roomId, userId)
  await Promise.allSettled(
    participants.map((participant) =>
      service.updateParticipant(String(roomId), participant.identity, undefined, {
        canSubscribe: true,
        canPublish: sources.length > 0,
        canPublishData: true,
        canPublishSources: sources
      })
    )
  )
}

const removeParticipantForHandoff = async (roomId, userId, previousLease) => {
  try {
    await removeParticipant(roomId, userId, previousLease)
  } catch (error) {
    logger.warn(`LiveKit handoff cleanup failed: room=${roomId} user=${userId} error=${error.message}`)
  }
}

export default {
  issueParticipantToken,
  removeParticipant,
  deleteRoom,
  muteMemberMicrophone,
  muteAllMicrophones,
  updateMicrophonePermission,
  removeParticipantForHandoff
}
