import { Router } from 'express'
import analyticsRouter from './analytics.route.js'
import managementRouter from './management.route.js'

const adminRouter = Router()

adminRouter.use('/analytics', analyticsRouter)
adminRouter.use('/management', managementRouter)

export default adminRouter
