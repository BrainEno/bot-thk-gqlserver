import assert from 'node:assert/strict'
import test from 'node:test'
import mongoose from 'mongoose'
import { graphql } from 'graphql'
import { RateLimitError } from '../src/errors/graphqlErrors'
import { createSchema } from '../src/utils/createSchema'
import {
    AUTH_RATE_LIMITS,
    MongoRateLimitStore,
    RateLimitBucket,
    rateLimitCollectionName,
    rateLimitTtlIndexName,
    RequestRateLimiter,
} from '../src/services/rateLimit'

const mongoUri = process.env.MONGODB_URI

test('Mongo rate limiting atomically counts concurrent auth attempts and expires buckets', {
    skip: !mongoUri,
}, async () => {
    assert.ok(mongoUri)
    await mongoose.connect(mongoUri, {
        dbName: `bot-thk-rate-limit-${process.pid}`,
        serverSelectionTimeoutMS: 5_000,
    })
    let stage = 'initialize persistent limiter'

    try {
        const database = mongoose.connection.db
        assert.ok(database)
        const collection = database.collection<RateLimitBucket>(rateLimitCollectionName)
        let now = 1_800_000_000_123
        const limiter = new RequestRateLimiter(
            new MongoRateLimitStore(() => collection),
            () => now,
            'integration-rate-limit-secret-with-more-than-32-bytes'
        )
        const policy = {
            name: 'auth.login',
            limit: 8,
            windowMs: 60_000,
        }
        const identity = '203.0.113.25'

        stage = 'concurrently increment a shared request bucket'
        const results = await Promise.allSettled(
            Array.from({ length: 32 }, () => limiter.consume(policy, identity))
        )
        const successful = results.filter((result) => result.status === 'fulfilled')
        const rejected = results.filter((result) => result.status === 'rejected')

        assert.equal(successful.length, policy.limit)
        assert.equal(rejected.length, 32 - policy.limit)
        for (const result of rejected) {
            assert.equal(result.status, 'rejected')
            assert.ok(result.reason instanceof RateLimitError)
            assert.equal(result.reason.extensions.code, 'TOO_MANY_REQUESTS')
        }

        stage = 'inspect the persisted hash-only record and TTL index'
        const records = await collection.find({}).toArray()
        assert.equal(records.length, 1)
        assert.equal(records[0].count, 32)
        assert.equal(records[0]._id.includes(identity), false)
        assert.equal(records[0].expiresAt.getTime(), 1_800_000_120_000)
        const indexes = await collection.listIndexes().toArray()
        const ttlIndex = indexes.find((index) => index.name === rateLimitTtlIndexName)
        assert.ok(ttlIndex)
        assert.deepEqual(ttlIndex.key, { expiresAt: 1 })
        assert.equal(ttlIndex.expireAfterSeconds, 0)

        stage = 'allow requests after the next fixed-window boundary'
        now = 1_800_000_060_000
        const nextWindow = await limiter.consume(policy, identity)
        assert.equal(nextWindow.remaining, policy.limit - 1)
        assert.equal(nextWindow.resetAt.getTime(), 1_800_000_120_000)

        stage = 'isolate action and address counters'
        const otherAction = await limiter.consume({ ...policy, name: 'auth.register' }, identity)
        const otherAddress = await limiter.consume(policy, '203.0.113.26')
        assert.equal(otherAction.remaining, policy.limit - 1)
        assert.equal(otherAddress.remaining, policy.limit - 1)
        assert.equal(await collection.countDocuments({}), 4)

        stage = 'enforce the configured login limit through the GraphQL resolver'
        const schema = createSchema()
        const contextValue = {
            req: {
                ip: '198.51.100.44',
                socket: { remoteAddress: '10.0.0.5' },
                headers: {},
            },
            res: {},
            user: null,
            requestId: 'rate-limit-integration',
        }
        const loginOperation = `mutation {
            login(email: "missing-user@example.test", password: "invalid-password") {
                ok
            }
        }`
        const loginResults = await Promise.all(
            Array.from({ length: AUTH_RATE_LIMITS.login.limit }, () =>
                graphql({ schema, source: loginOperation, contextValue })
            )
        )
        assert.ok(loginResults.every((result) =>
            result.errors?.some((error) => error.extensions.code === 'UNAUTHENTICATED')
        ))
        const limitedResult = await graphql({
            schema,
            source: loginOperation,
            contextValue,
        })
        assert.ok(limitedResult.errors?.some((error) =>
            error.extensions.code === 'TOO_MANY_REQUESTS'
        ))
    } catch (error) {
        if (process.env.GITHUB_ACTIONS === 'true') {
            const message = error instanceof Error ? error.message : 'Unknown failure'
            const safeMessage = message
                .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://[redacted]')
                .slice(0, 500)
                .replace(/%/g, '%25')
                .replace(/\r/g, '%0D')
                .replace(/\n/g, '%0A')
            process.stdout.write(
                `::error file=test/rateLimitMongo.integration.spec.ts,title=Mongo rate-limit integration failed::${stage}: ${safeMessage}\n`
            )
        }
        throw error
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
