import { Router } from 'express'
import analyticsRouter from './analytics.route.js'
import managementRouter from './management.route.js'
import broadcasts from './notification.route.js'

const adminRouter = Router()

adminRouter.use('/analytics', analyticsRouter)
adminRouter.use('/management', managementRouter)
adminRouter.use('/notifications', broadcasts)

export default adminRouter
