export const categories = {
  friend_request_received: 'friends',
  friend_request_accepted: 'friends',
  direct_message: 'messages',
  review: 'study',
  streak: 'achievements',
  invite: 'rooms',
  premium: 'system',
  announcement: 'system'
}
export const groups = [...new Set(Object.values(categories))]
export const defaultChannels = () => Object.fromEntries(groups.map((key) => [key, { inbox: true, push: false }]))
export const milestones = [3, 7, 14, 30, 60, 100, 365]

export function studyReminder(due, studied) {
  if (due) return { title: 'Đến giờ ôn tập', body: 'Bạn có ' + due + ' thẻ đến hạn ôn.', due }
  if (!studied) return { title: 'Đến giờ học', body: 'Dành vài phút học cùng Quiz Learning hôm nay nhé.' }
  return null
}

export function describe(note) {
  const actor = note.actorId?.displayName || 'Một người bạn'
  const { type, data = {} } = note
  const content = {
    friend_request_received: [actor + ' đã gửi lời mời kết bạn', '/friends'],
    friend_request_accepted: [actor + ' đã đồng ý kết bạn', '/friends'],
    direct_message: [actor + ' đã gửi tin nhắn', '/friends?chat=' + (note.actorId?._id || '')],
    review: [data.title, data.due ? '/reviews/due' : '/dashboard'],
    streak: [data.title, '/dashboard'],
    invite: [actor + ' mời bạn vào phòng học', '/notifications/' + note._id],
    announcement: [data.title, '/notifications/' + note._id],
    premium: [data.title, '/plan-settings']
  }[type]
  return {
    id: note._id,
    type,
    title: content[0],
    path: content[1],
    body: data.body || '',
    invitationId: type === 'invite' ? note.entityId : undefined,
    createdAt: note.createdAt,
    readAt: note.readAt
  }
}

export function validEndpoint(value) {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /^(fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.apple\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com)$/.test(
        url.hostname
      )
    )
  } catch {
    return false
  }
}
