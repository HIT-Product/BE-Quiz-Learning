import { initWorkers } from './workers/index.js'
import { logger } from './utils/index.js'

import mongoose from 'mongoose'
import { connectDB } from './configs/index.js'
import { redisClient } from './configs/redis.config.js'

await connectDB()
const workers = await initWorkers()

logger.info('Worker process started')

let isShuttingDown = false

const shutdown = async (signal) => {
  if (isShuttingDown) return
  isShuttingDown = true

  logger.info(`Received ${signal}, shutting down worker...`)

  try {
    await Promise.all(Object.values(workers).map(worker => worker.close()))
    redisClient.disconnect()
    await mongoose.disconnect()
    logger.info('Worker process shut down gracefully.')
    process.exit(0)
  } catch (error) {
    logger.error(`Error while shutting down worker: ${error.message}`)
    process.exit(1)
  }
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
