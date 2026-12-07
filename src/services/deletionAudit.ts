import { Types } from 'mongoose'
import { ApolloError } from '../errors/graphqlErrors'
import { AuditEventModel, AuditOutcome, AuditedEntityType } from '../entities/auditEvent'
import { logFailure } from './LogService'

export interface DeletionAuditRecord {
    targetType: AuditedEntityType
    targetId: string
    actorId: string
    action: 'delete'
    outcome: AuditOutcome
    completedAt?: Date
}

export interface DeletionAuditRepository {
    create(record: DeletionAuditRecord): Promise<{ _id: Types.ObjectId | string }>
    complete(id: Types.ObjectId | string, outcome: AuditOutcome, completedAt: Date): Promise<void>
}

const mongoAuditRepository: DeletionAuditRepository = {
    create: async (record) => AuditEventModel.create(record),
    complete: async (id, outcome, completedAt) => {
        await AuditEventModel.updateOne({ _id: id }, { $set: { outcome, completedAt } })
    },
}

export interface AuditedDeletionInput {
    targetType: AuditedEntityType
    targetId: string
    actorId: string
    deleteTarget: () => Promise<boolean>
    repository?: DeletionAuditRepository
    now?: () => Date
}

/**
 * Write a durable intent before destructive work, then finalize the outcome.
 * If the process exits between these steps, the pending record is evidence of
 * an interrupted deletion. Failure to write the intent prevents deletion.
 */
export const performAuditedDeletion = async ({
    targetType,
    targetId,
    actorId,
    deleteTarget,
    repository = mongoAuditRepository,
    now = () => new Date(),
}: AuditedDeletionInput): Promise<boolean> => {
    let event: { _id: Types.ObjectId | string }
    try {
        event = await repository.create({
            targetType,
            targetId,
            actorId,
            action: 'delete',
            outcome: 'pending',
        })
    } catch (error) {
        logFailure('audit.deletion.intent.failed', error)
        throw new ApolloError('Unable to complete deletion')
    }

    try {
        const deleted = await deleteTarget()
        const outcome: AuditOutcome = deleted ? 'completed' : 'not_found'
        await repository.complete(event._id, outcome, now())
        return deleted
    } catch (error) {
        try {
            await repository.complete(event._id, 'failed', now())
        } catch (auditError) {
            logFailure('audit.deletion.finalization.failed', auditError)
        }
        logFailure('audit.deletion.operation.failed', error)
        throw new ApolloError('Unable to complete deletion')
    }
}
