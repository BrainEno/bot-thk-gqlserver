import assert from 'node:assert/strict'
import test from 'node:test'
import type { Collection } from 'mongodb'
import {
    MongoRateLimitStore,
    RateLimitBucket,
    rateLimitCollectionName,
    rateLimitTtlIndexName,
} from '../src/services/rateLimit'

type StoredBucket = { _id: string; count: number; expiresAt: Date }
type QueryOptions = { upsert?: boolean }
type Update = {
    $inc?: { count?: number }
    $setOnInsert?: { expiresAt?: Date }
}

class FakeRateLimitCollection {
    records = new Map<string, StoredBucket>()
    createdIndexes: Array<{ keys: unknown; options: unknown }> = []
    indexFailure: Error | null = null
    duplicateOnNextUpsert = false
    returnNullOnNextUpdate = false
    updateCalls: Array<{ filter: unknown; update: unknown; options: unknown }> = []

    async createIndex(keys: unknown, options: unknown): Promise<string> {
        if (this.indexFailure) {
            const error = this.indexFailure
            this.indexFailure = null
            throw error
        }
        this.createdIndexes.push({ keys, options })
        return rateLimitTtlIndexName
    }

    async findOneAndUpdate(
        filter: { _id: string },
        update: Update,
        options: QueryOptions = {}
    ): Promise<StoredBucket | null> {
        this.updateCalls.push({ filter, update, options })
        if (this.returnNullOnNextUpdate) {
            this.returnNullOnNextUpdate = false
            return null
        }
        const current = this.records.get(filter._id)
        if (!current && !options.upsert) return null
        if (!current && options.upsert && this.duplicateOnNextUpsert) {
            this.duplicateOnNextUpsert = false
            this.records.set(filter._id, {
                _id: filter._id,
                count: 1,
                expiresAt: update.$setOnInsert?.expiresAt ?? new Date(0),
            })
            throw Object.assign(new Error('duplicate key'), { code: 11000 })
        }

        const record = current ?? {
            _id: filter._id,
            count: 0,
            expiresAt: update.$setOnInsert?.expiresAt ?? new Date(0),
        }
        record.count += update.$inc?.count ?? 0
        this.records.set(filter._id, record)
        return { ...record }
    }
}

const createStore = (collection: FakeRateLimitCollection) =>
    new MongoRateLimitStore(
        () => collection as unknown as Collection<RateLimitBucket>
    )

test('Mongo bucket store creates a zero-delay TTL index exactly once', async () => {
    const collection = new FakeRateLimitCollection()
    const store = createStore(collection)

    await store.increment('safe-bucket-key', new Date(20_000))
    await store.increment('safe-bucket-key', new Date(20_000))

    assert.deepEqual(collection.createdIndexes, [
        {
            keys: { expiresAt: 1 },
            options: { name: 'expires_at_ttl', expireAfterSeconds: 0 },
        },
    ])
    assert.equal(rateLimitCollectionName, 'api_rate_limit_buckets')
})

test('concurrent increments share index initialization and preserve every request', async () => {
    const collection = new FakeRateLimitCollection()
    const store = createStore(collection)

    await Promise.all(
        Array.from({ length: 25 }, () =>
            store.increment('parallel-bucket', new Date(30_000))
        )
    )

    assert.equal(collection.createdIndexes.length, 1)
    assert.equal(collection.records.get('parallel-bucket')?.count, 25)
    assert.equal(collection.updateCalls.length, 25)
})

test('duplicate-key races retry against the concurrently inserted bucket', async () => {
    const collection = new FakeRateLimitCollection()
    collection.duplicateOnNextUpsert = true
    const store = createStore(collection)

    const count = await store.increment('racing-bucket', new Date(40_000))

    assert.equal(count, 2)
    assert.equal(collection.records.get('racing-bucket')?.count, 2)
    assert.equal(collection.updateCalls.length, 2)
    assert.equal((collection.updateCalls[0].options as QueryOptions).upsert, true)
    assert.equal((collection.updateCalls[1].options as QueryOptions).upsert, undefined)
})

test('TTL-index creation failures can be retried on the next operation', async () => {
    const collection = new FakeRateLimitCollection()
    collection.indexFailure = new Error('index creation failure')
    const store = createStore(collection)

    await assert.rejects(store.increment('retry-index', new Date(50_000)), /index creation failure/)
    assert.equal(await store.increment('retry-index', new Date(50_000)), 1)
    assert.equal(collection.createdIndexes.length, 1)
})

test('failed upsert races retry within a bounded number of attempts', async () => {
    const collection = new FakeRateLimitCollection()
    const duplicateError = Object.assign(new Error('duplicate key'), { code: 11000 })
    collection.findOneAndUpdate = async (_filter, _update, options = {}) => {
        collection.updateCalls.push({ filter: _filter, update: _update, options })
        if (options.upsert) throw duplicateError
        return null
    }
    const store = createStore(collection)

    await assert.rejects(store.increment('unrecoverable-race', new Date(60_000)), duplicateError)
    assert.equal(collection.updateCalls.length, 5)
})

test('store rejects empty or excessively long bucket identifiers', async () => {
    const collection = new FakeRateLimitCollection()
    const store = createStore(collection)

    for (const bucketId of ['', 'x'.repeat(257)]) {
        await assert.rejects(store.increment(bucketId, new Date(70_000)), TypeError)
    }
    assert.equal(collection.createdIndexes.length, 0)
})

test('store rejects invalid expiration dates before touching MongoDB', async () => {
    const collection = new FakeRateLimitCollection()
    const store = createStore(collection)

    await assert.rejects(store.increment('bad-expiry', new Date(Number.NaN)), TypeError)
    assert.equal(collection.createdIndexes.length, 0)
})

test('store fails visibly if MongoDB does not return an updated bucket', async () => {
    const collection = new FakeRateLimitCollection()
    collection.findOneAndUpdate = async (filter, update, options = {}) => {
        collection.updateCalls.push({ filter, update, options })
        return null
    }
    const store = createStore(collection)

    await assert.rejects(
        store.increment('missing-update', new Date(80_000)),
        /did not return a record/
    )
})

test('expiration timestamps stay fixed after later requests in the same bucket', async () => {
    const collection = new FakeRateLimitCollection()
    const store = createStore(collection)

    await store.increment('fixed-expiry', new Date(90_000))
    await store.increment('fixed-expiry', new Date(100_000))

    assert.equal(collection.records.get('fixed-expiry')?.count, 2)
    assert.equal(collection.records.get('fixed-expiry')?.expiresAt.getTime(), 90_000)
})
