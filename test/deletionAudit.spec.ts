import assert from 'node:assert/strict'
import test from 'node:test'
import { ApolloError } from '../src/errors/graphqlErrors'
import {
    DeletionAuditRecord,
    DeletionAuditRepository,
    performAuditedDeletion,
} from '../src/services/deletionAudit'

const makeRepository = () => {
    const calls: string[] = []
    const records: DeletionAuditRecord[] = []
    let nextId = 0
    const repository: DeletionAuditRepository = {
        create: async (record) => {
            calls.push('audit.create')
            records.push({ ...record })
            nextId += 1
            return { _id: `audit-${nextId}` }
        },
        complete: async (_id, outcome, completedAt) => {
            calls.push(`audit.complete:${outcome}`)
            const record = records[records.length - 1]
            record.outcome = outcome
            record.completedAt = completedAt
        },
    }
    return { repository, calls, records }
}

test('deletion writes intent before destructive work and records completion after it', async () => {
    const state = makeRepository()
    let deleted = false
    const now = new Date('2026-12-07T12:00:00.000Z')
    const result = await performAuditedDeletion({
        targetType: 'comment',
        targetId: 'id-1',
        actorId: 'actor-1',
        repository: state.repository,
        now: () => now,
        deleteTarget: async () => {
            assert.deepEqual(state.calls, ['audit.create'])
            deleted = true
            state.calls.push('target.delete')
            return true
        },
    })
    assert.equal(result, true)
    assert.equal(deleted, true)
    assert.deepEqual(state.calls, ['audit.create', 'target.delete', 'audit.complete:completed'])
    assert.deepEqual(state.records[0], {
        targetType: 'comment',
        targetId: 'id-1',
        actorId: 'actor-1',
        action: 'delete',
        outcome: 'completed',
        completedAt: now,
    })
})

test('a target no-op is recorded as not_found rather than completed', async () => {
    const state = makeRepository()
    const result = await performAuditedDeletion({
        targetType: 'tag',
        targetId: 'missing-tag',
        actorId: 'admin',
        repository: state.repository,
        deleteTarget: async () => false,
    })
    assert.equal(result, false)
    assert.equal(state.records[0].outcome, 'not_found')
    assert.equal(state.calls[1], 'audit.complete:not_found')
})

test('the completed audit event contains only target identity, actor, action, status, and timestamp', async () => {
    const state = makeRepository()
    await performAuditedDeletion({
        targetType: 'category',
        targetId: 'category-9',
        actorId: 'admin-3',
        repository: state.repository,
        deleteTarget: async () => true,
    })
    assert.deepEqual(Object.keys(state.records[0]).sort(), [
        'action', 'actorId', 'completedAt', 'outcome', 'targetId', 'targetType',
    ])
})

test('failure to persist intent fails closed before the target callback can run', async () => {
    let targetCalled = false
    const repository: DeletionAuditRepository = {
        create: async () => { throw new Error('private database connection details') },
        complete: async () => undefined,
    }
    await assert.rejects(
        performAuditedDeletion({
            targetType: 'comment',
            targetId: 'id-1',
            actorId: 'actor-1',
            repository,
            deleteTarget: async () => {
                targetCalled = true
                return true
            },
        }),
        (error: unknown) => {
            assert.ok(error instanceof ApolloError)
            assert.equal(error.extensions.code, 'INTERNAL_SERVER_ERROR')
            assert.equal(error.message, 'Unable to complete deletion')
            return true
        }
    )
    assert.equal(targetCalled, false)
})

test('target errors mark the pending record failed and return a sanitized GraphQL error', async () => {
    const state = makeRepository()
    await assert.rejects(
        performAuditedDeletion({
            targetType: 'category',
            targetId: 'id-2',
            actorId: 'admin-1',
            repository: state.repository,
            deleteTarget: async () => { throw new Error('mongodb://private:secret@host/db') },
        }),
        (error: unknown) => {
            assert.ok(error instanceof ApolloError)
            assert.equal(error.message, 'Unable to complete deletion')
            return true
        }
    )
    assert.equal(state.records[0].outcome, 'failed')
    assert.ok(state.records[0].completedAt instanceof Date)
    assert.deepEqual(state.calls, ['audit.create', 'audit.complete:failed'])
})

test('failure to finalize a successful destructive operation remains visibly pending', async () => {
    const calls: string[] = []
    const repository: DeletionAuditRepository = {
        create: async () => ({ _id: 'audit-pending' }),
        complete: async (_id, outcome) => {
            calls.push(`audit.finalize:${outcome}`)
            throw new Error('store unavailable')
        },
    }
    await assert.rejects(
        performAuditedDeletion({
            targetType: 'tag',
            targetId: 'tag-1',
            actorId: 'admin-1',
            repository,
            deleteTarget: async () => {
                calls.push('target.delete')
                return true
            },
        }),
        (error: unknown) => error instanceof ApolloError && error.message === 'Unable to complete deletion'
    )
    assert.deepEqual(calls, ['target.delete', 'audit.finalize:completed', 'audit.finalize:failed'])
})

test('failure to finalize a failed operation does not expose either storage error', async () => {
    const calls: string[] = []
    const repository: DeletionAuditRepository = {
        create: async () => ({ _id: 'audit-1' }),
        complete: async (_id, outcome) => {
            calls.push(`finalize:${outcome}`)
            throw new Error('audit-store-secret')
        },
    }
    await assert.rejects(
        performAuditedDeletion({
            targetType: 'comment',
            targetId: 'comment-1',
            actorId: 'actor-1',
            repository,
            deleteTarget: async () => { throw new Error('target-secret') },
        }),
        (error: unknown) => {
            assert.ok(error instanceof ApolloError)
            assert.doesNotMatch(error.message, /secret/)
            return true
        }
    )
    assert.deepEqual(calls, ['finalize:failed'])
})

test('each supported audited target type is retained verbatim in the event', async () => {
    for (const targetType of ['comment', 'tag', 'category'] as const) {
        const state = makeRepository()
        await performAuditedDeletion({
            targetType,
            targetId: `${targetType}-id`,
            actorId: 'admin',
            repository: state.repository,
            deleteTarget: async () => true,
        })
        assert.equal(state.records[0].targetType, targetType)
        assert.equal(state.records[0].targetId, `${targetType}-id`)
    }
})
