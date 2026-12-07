import { getModelForClass, index, modelOptions, prop } from '@typegoose/typegoose'
import { Types } from 'mongoose'

export type AuditedEntityType = 'comment' | 'tag' | 'category'
export type AuditOutcome = 'pending' | 'completed' | 'not_found' | 'failed'

@index({ targetType: 1, targetId: 1, createdAt: -1 })
@index({ actorId: 1, createdAt: -1 })
@modelOptions({
    schemaOptions: {
        collection: 'audit_events',
        timestamps: { createdAt: true, updatedAt: false },
        versionKey: false,
    },
})
export class AuditEvent {
    readonly _id: Types.ObjectId

    @prop({ type: () => String, required: true, enum: ['comment', 'tag', 'category'] })
    targetType: AuditedEntityType

    @prop({ type: () => String, required: true, maxlength: 64 })
    targetId: string

    @prop({ type: () => String, required: true, maxlength: 64 })
    actorId: string

    @prop({ type: () => String, required: true, enum: ['delete'] })
    action: 'delete'

    @prop({ type: () => String, required: true, enum: ['pending', 'completed', 'not_found', 'failed'] })
    outcome: AuditOutcome

    @prop({ type: () => Date, required: true })
    completedAt?: Date
}

export const AuditEventModel = getModelForClass(AuditEvent)
