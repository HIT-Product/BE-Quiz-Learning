import { Queue, Worker } from 'bullmq'
import { createRedisClient } from '../configs/redis.config.js'
import { failPathStep, runPathStep } from '../services/client/learningPathDraft.service.js'
import { learningPathConcurrency } from '../services/client/flashcardAi.provider.js'
import { logger } from '../utils/index.js'

const name = 'learning-path-ai'
let queue
let producer

function getQueue() {
  if (!queue) {
    producer = createRedisClient({ maxRetriesPerRequest: 1 })
    queue = new Queue(name, { connection: producer })
    queue.on('error', (error) => logger.warn('learning_path_queue ' + error.name))
  }
  return queue
}

export function enqueuePathSteps(jobs) {
  return getQueue().addBulk(jobs.map((data) => ({
    name: 'write-deck', data, opts: { jobId: data.jobId, removeOnComplete: { age: 86400 }, removeOnFail: { age: 86400 } }
  })))
}

export async function startLearningPathWorker() {
  const concurrency = learningPathConcurrency()
  await getQueue().setGlobalConcurrency(concurrency)
  const connection = createRedisClient()
  const worker = new Worker(name, (job) => runPathStep(job.data), { connection, concurrency })
  worker.on('error', (error) => logger.warn('learning_path_worker ' + error.name))
  worker.on('failed', (job) => {
    if (!job) return
    failPathStep(job.data, 'Quá trình tạo bị gián đoạn. Hãy thử lại bộ này.')
      .catch((error) => logger.warn('learning_path_failed_state ' + error.name))
  })
  return async () => {
    try {
      await Promise.all([worker.close(), queue.close()])
    } finally {
      connection.disconnect()
      producer.disconnect()
    }
  }
}
