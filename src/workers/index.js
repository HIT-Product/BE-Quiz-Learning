import { logger } from '../utils/index.js'
import emailWorker from './email.worker.js'
import { startNotifications } from './notification.worker.js'

const initWorkers = async () => {
  const workers = { emailWorker, notifications: await startNotifications() }

  logger.info(`Workers registered: ${Object.keys(workers).join(', ')}`)

  return workers
}

export { initWorkers }
