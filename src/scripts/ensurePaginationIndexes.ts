import 'dotenv/config'
import mongoose from 'mongoose'
import { BlogModel, ConversationModel, MessageModel } from '../models'
import { CommentModel } from '../entities/comment'
import { AuditEventModel } from '../entities/auditEvent'
import { logger, logFailure } from '../services/LogService'

const paginationModels = [
    BlogModel,
    CommentModel,
    ConversationModel,
    MessageModel,
    AuditEventModel,
]

const ensurePaginationIndexes = async (): Promise<void> => {
    const mongoUri = process.env.MONGODB_URI
    if (!mongoUri) {
        logger.error({ event: 'db.pagination_indexes.missing_uri' })
        process.exitCode = 1
        return
    }

    try {
        await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5_000 })
        const indexResults = await Promise.all(
            paginationModels.map(async (model) => {
                const declaredIndexCount = model.schema.indexes().length
                await model.createIndexes()
                return {
                    collection: model.collection.name,
                    declaredIndexCount,
                }
            })
        )

        logger.info({ event: 'db.pagination_indexes.ready', collections: indexResults })
    } catch (error) {
        logFailure('db.pagination_indexes.failed', error)
        process.exitCode = 1
    } finally {
        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect()
        }
    }
}

void ensurePaginationIndexes()
