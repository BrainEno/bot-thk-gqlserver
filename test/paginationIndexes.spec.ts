import assert from 'node:assert/strict'
import test from 'node:test'
import { BlogModel, ConversationModel, MessageModel } from '../src/models'
import { CommentModel } from '../src/entities/comment'
import { AuditEventModel } from '../src/entities/auditEvent'

type IndexModel = {
    schema: {
        indexes(): Array<[Record<string, string | number>, unknown]>
    }
}

const canonicalIndex = (keys: Record<string, string | number>): string =>
    JSON.stringify(Object.entries(keys).sort(([left], [right]) => left.localeCompare(right)))

const hasIndex = (model: IndexModel, expected: Record<string, number>): boolean => {
    const expectedIndex = canonicalIndex(expected)
    return model.schema.indexes().some(([keys]) => canonicalIndex(keys) === expectedIndex)
}

test('cursor-paginated collections declare matching compound indexes', () => {
    assert.equal(hasIndex(BlogModel, { active: 1, createdAt: -1, _id: -1 }), true)
    assert.equal(hasIndex(CommentModel, { atBlog: 1, createdAt: 1, _id: 1 }), true)
    assert.equal(hasIndex(CommentModel, { replyTo: 1, createdAt: 1, _id: 1 }), true)
    assert.equal(hasIndex(MessageModel, { conversationId: 1, createdAt: -1, _id: -1 }), true)
    assert.equal(
        hasIndex(ConversationModel, { participantUserIds: 1, createdAt: -1, _id: -1 }),
        true
    )
    assert.equal(hasIndex(AuditEventModel, { targetType: 1, targetId: 1, createdAt: -1 }), true)
    assert.equal(hasIndex(AuditEventModel, { actorId: 1, createdAt: -1 }), true)
})
