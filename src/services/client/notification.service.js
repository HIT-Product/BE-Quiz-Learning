import { deliver } from './notificationDelivery.js'
import { logger } from '../../utils/index.js'

const createNotification = async ({ userId, actorId, type, entityType = null, entityId = null, dedupKey, data = {} }) => {
    try {
        return await deliver({ userId, actorId, type, entityType, entityId, dedupKey, data })
    } catch (error) {
        logger.warn(`event=notification.create_failed userId=${userId} type=${type} reason=${error.message}`)
        return null
    }
}

export { createNotification }
export default { createNotification }
