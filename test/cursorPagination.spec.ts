import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { UserInputError } from '../src/errors/graphqlErrors'
import {
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    buildCursorConstraint,
    buildCursorPage,
    combineCursorConstraint,
    encodeCursor,
    normalizePageSize,
} from '../src/services/cursorPagination'

const id = (suffix: number): Types.ObjectId =>
    new Types.ObjectId(suffix.toString(16).padStart(24, '0'))

const record = (suffix: number, createdAt: Date) => ({
    _id: id(suffix),
    createdAt,
    value: `record-${suffix}`,
})

const encodePayload = (payload: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')

const expectBadInput = (operation: () => unknown): void => {
    assert.throws(operation, (error: unknown) => {
        assert.ok(error instanceof UserInputError)
        assert.equal(error.extensions.code, 'BAD_USER_INPUT')
        return true
    })
}

test('page sizes default safely and reject invalid or excessive values', () => {
    assert.equal(normalizePageSize(undefined), DEFAULT_PAGE_SIZE)
    assert.equal(normalizePageSize(null), DEFAULT_PAGE_SIZE)
    assert.equal(normalizePageSize(1), 1)
    assert.equal(normalizePageSize(MAX_PAGE_SIZE), MAX_PAGE_SIZE)

    for (const value of [0, -1, 1.5, MAX_PAGE_SIZE + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expectBadInput(() => normalizePageSize(value))
    }
})

test('cursor encoding is stable and round-trips into a descending composite range', () => {
    const timestamp = new Date('2025-03-01T12:34:56.789Z')
    const cursorRecord = record(5, timestamp)
    const cursor = encodeCursor(cursorRecord, 'createdAt')
    const decodedJson = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))

    assert.equal(decodedJson.v, 1)
    assert.equal(decodedJson.id, cursorRecord._id.toHexString())
    assert.equal(decodedJson.value, timestamp.toISOString())
    assert.equal(encodeCursor(cursorRecord, 'createdAt'), cursor)

    const constraint = buildCursorConstraint(cursor, 'desc') as {
        $or: Array<Record<string, Record<string, unknown>>>
    }
    assert.equal(constraint.$or.length, 2)
    assert.deepEqual(constraint.$or[0], { createdAt: { $lt: timestamp } })
    assert.deepEqual(constraint.$or[1], {
        createdAt: timestamp,
        _id: { $lt: cursorRecord._id },
    })
})

test('ascending cursor ranges break timestamp ties with the ObjectId', () => {
    const timestamp = new Date('2025-03-01T12:34:56.000Z')
    const cursor = encodeCursor(record(8, timestamp), 'createdAt')
    const constraint = buildCursorConstraint(cursor, 'asc') as {
        $or: Array<Record<string, Record<string, unknown>>>
    }

    assert.deepEqual(constraint.$or[0], { createdAt: { $gt: timestamp } })
    assert.deepEqual(constraint.$or[1], {
        createdAt: timestamp,
        _id: { $gt: id(8) },
    })
})

test('query filters preserve existing predicates while adding cursor constraints', () => {
    const baseFilter = {
        active: true,
        $or: [{ title: /release/i }, { description: /release/i }],
    }
    const cursor = encodeCursor(record(3, new Date('2024-12-01T00:00:00.000Z')), 'createdAt')
    const predicate = buildCursorConstraint(cursor, 'desc')
    const combined = combineCursorConstraint(baseFilter, predicate) as {
        $and: unknown[]
    }

    assert.equal(combined.$and.length, 2)
    assert.equal(combined.$and[0], baseFilter)
    assert.equal(combined.$and[1], predicate)
    assert.equal(combineCursorConstraint(baseFilter, null), baseFilter)
    assert.deepEqual(combineCursorConstraint({}, predicate), predicate)
})

test('page construction returns only requested nodes and a usable next cursor', () => {
    const timestamp = new Date('2025-01-01T00:00:00.000Z')
    const records = [record(9, timestamp), record(8, timestamp), record(7, timestamp)]
    const page = buildCursorPage(records, 2, 'createdAt')

    assert.deepEqual(page.nodes.map((node) => node.value), ['record-9', 'record-8'])
    assert.equal(page.pageInfo.hasNextPage, true)
    assert.equal(page.pageInfo.hasPreviousPage, false)
    assert.equal(page.pageInfo.startCursor, encodeCursor(records[0], 'createdAt'))
    assert.equal(page.pageInfo.endCursor, encodeCursor(records[1], 'createdAt'))

    const nextPredicate = buildCursorConstraint(page.pageInfo.endCursor, 'desc') as {
        $or: Array<Record<string, Record<string, unknown>>>
    }
    assert.deepEqual(nextPredicate.$or[1], {
        createdAt: timestamp,
        _id: { $lt: records[1]._id },
    })
})

test('empty, short, and exact-size pages report correct navigation metadata', () => {
    const timestamp = new Date('2025-01-01T00:00:00.000Z')
    const cursor = encodeCursor(record(4, timestamp), 'createdAt')

    const emptyPage = buildCursorPage([], 3, 'createdAt')
    assert.deepEqual(emptyPage.nodes, [])
    assert.equal(emptyPage.pageInfo.hasNextPage, false)
    assert.equal(emptyPage.pageInfo.startCursor, null)
    assert.equal(emptyPage.pageInfo.endCursor, null)

    const shortPage = buildCursorPage([record(3, timestamp)], 3, 'createdAt', cursor)
    assert.equal(shortPage.pageInfo.hasNextPage, false)
    assert.equal(shortPage.pageInfo.hasPreviousPage, true)

    const exactPage = buildCursorPage(
        [record(3, timestamp), record(2, timestamp), record(1, timestamp)],
        3,
        'createdAt'
    )
    assert.equal(exactPage.pageInfo.hasNextPage, false)
})

test('cursor decoder rejects malformed, noncanonical, oversized, and unsupported cursors', () => {
    const invalidCursors = [
        'not-a-cursor!',
        'e30',
        encodePayload({ v: 2, id: id(1).toHexString(), value: new Date().toISOString() }),
        encodePayload({ v: 1, id: 'not-an-object-id', value: new Date().toISOString() }),
        encodePayload({ v: 1, id: id(1).toHexString(), value: 'not-a-date' }),
        'a'.repeat(513),
    ]

    for (const cursor of invalidCursors) {
        expectBadInput(() => buildCursorConstraint(cursor, 'desc'))
    }

    const validCursor = encodeCursor(record(1, new Date('2024-01-01T00:00:00.000Z')), 'createdAt')
    expectBadInput(() => buildCursorConstraint(`${validCursor}A`, 'desc'))
})

test('cursor encoding rejects records without a valid timestamp or Mongo identifier', () => {
    expectBadInput(() => encodeCursor({ _id: id(1), createdAt: 'bad-date' }, 'createdAt'))
    expectBadInput(() => encodeCursor({ _id: 'not-an-object-id', createdAt: new Date() }, 'createdAt'))
})

test('cursor encoding accepts populated ObjectId references and normalizes their identifier', () => {
    const objectId = id(12)
    const cursor = encodeCursor(
        { _id: { _id: objectId }, createdAt: new Date('2024-06-01T00:00:00.000Z') },
        'createdAt'
    )
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    assert.equal(decoded.id, objectId.toHexString())
})
