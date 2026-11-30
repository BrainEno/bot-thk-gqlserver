import assert from 'node:assert/strict'
import test from 'node:test'
import {
    AUTH_RATE_LIMITS,
    hashRateLimitIdentity,
    RateLimitDecision,
    RateLimitPolicy,
    RateLimitStore,
    RequestRateLimiter,
} from '../src/services/rateLimit'
import { RateLimitError } from '../src/errors/graphqlErrors'

class RecordingStore implements RateLimitStore {
    readonly buckets = new Map<string, { count: number; expiresAt: Date }>()
    failure: Error | null = null
    returnedCount: number | null = null

    async increment(bucketId: string, expiresAt: Date): Promise<number> {
        if (this.failure) throw this.failure
        if (this.returnedCount !== null) return this.returnedCount
        const previous = this.buckets.get(bucketId)
        const count = (previous?.count ?? 0) + 1
        this.buckets.set(bucketId, { count, expiresAt })
        return count
    }
}

const testSecret = 'test-rate-limit-hash-secret-with-more-than-32-bytes'

const samplePolicy: RateLimitPolicy = {
    name: 'test.login',
    limit: 3,
    windowMs: 10_000,
}

const createLimiter = (store = new RecordingStore(), now = 12_345) => ({
    limiter: new RequestRateLimiter(store, () => now, testSecret),
    store,
})

test('auth policies apply conservative action-specific windows', () => {
    assert.deepEqual(AUTH_RATE_LIMITS, {
        register: { name: 'auth.register', limit: 5, windowMs: 900_000 },
        login: { name: 'auth.login', limit: 10, windowMs: 600_000 },
        forgotPassword: { name: 'auth.forgot_password', limit: 5, windowMs: 3_600_000 },
        resetPassword: { name: 'auth.reset_password', limit: 5, windowMs: 3_600_000 },
        refreshToken: { name: 'auth.refresh_token', limit: 30, windowMs: 60_000 },
    })
})

test('rate-limit identity hashes are stable and scoped to both action and identity', () => {
    const first = hashRateLimitIdentity('auth.login', '192.0.2.4', testSecret)
    assert.equal(first, hashRateLimitIdentity('auth.login', '192.0.2.4', testSecret))
    assert.notEqual(first, hashRateLimitIdentity('auth.register', '192.0.2.4', testSecret))
    assert.notEqual(first, hashRateLimitIdentity('auth.login', '192.0.2.5', testSecret))
    assert.match(first, /^[a-f0-9]{64}$/)
    assert.equal(first.includes('192.0.2.4'), false)
})

test('hashed identities are keyed so a database dump cannot be reversed by guessing IP addresses', () => {
    const knownIdentity = '192.0.2.24'
    const knownDigest = hashRateLimitIdentity('auth.login', knownIdentity, testSecret)

    assert.equal(knownDigest.includes(knownIdentity), false)
    assert.notEqual(
        knownDigest,
        hashRateLimitIdentity('auth.login', knownIdentity, 'different-test-key-with-more-than-32-bytes')
    )
    assert.throws(
        () => hashRateLimitIdentity('auth.login', knownIdentity, 'short-key'),
        TypeError
    )
})

test('identities are trimmed before hashing without changing meaningful characters', () => {
    assert.equal(
        hashRateLimitIdentity('auth.login', '  192.0.2.4  ', testSecret),
        hashRateLimitIdentity('auth.login', '192.0.2.4', testSecret)
    )
    assert.notEqual(
        hashRateLimitIdentity('auth.login', '192.0.2.4', testSecret),
        hashRateLimitIdentity('auth.login', '192.0.2.40', testSecret)
    )
})

test('the limiter reports remaining capacity and the exact fixed-window reset', async () => {
    const { limiter } = createLimiter()
    const decisions: RateLimitDecision[] = []
    for (let request = 0; request < samplePolicy.limit; request += 1) {
        decisions.push(await limiter.consume(samplePolicy, '192.0.2.10'))
    }

    assert.deepEqual(decisions.map(({ remaining }) => remaining), [2, 1, 0])
    assert.deepEqual(decisions.map(({ resetAt }) => resetAt.getTime()), [20_000, 20_000, 20_000])
    assert.deepEqual(decisions.map(({ policy }) => policy), [
        'test.login',
        'test.login',
        'test.login',
    ])
})

test('the bucket key contains only a policy, digest, and fixed-window timestamp', async () => {
    const { limiter, store } = createLimiter()
    await limiter.consume(samplePolicy, 'customer@example.test')
    const [bucketId] = store.buckets.keys()

    assert.match(bucketId, /^test\.login:[a-f0-9]{64}:10000$/)
    assert.equal(bucketId.includes('customer@example.test'), false)
})

test('bucket retention extends one window beyond its reset boundary', async () => {
    const { limiter, store } = createLimiter()
    await limiter.consume(samplePolicy, '192.0.2.11')
    const [bucket] = store.buckets.values()

    assert.equal(bucket.expiresAt.getTime(), 30_000)
})

test('requests over policy limit raise a retryable GraphQL rate-limit error', async () => {
    const { limiter } = createLimiter()
    for (let request = 0; request < samplePolicy.limit; request += 1) {
        await limiter.consume(samplePolicy, '192.0.2.12')
    }

    await assert.rejects(
        limiter.consume(samplePolicy, '192.0.2.12'),
        (error: unknown) => {
            assert.ok(error instanceof RateLimitError)
            assert.equal(error.extensions.code, 'TOO_MANY_REQUESTS')
            assert.equal(error.extensions.retryAfterSeconds, 8)
            assert.equal(error.retryAfterSeconds, 8)
            assert.equal(error.message, 'Too many requests. Please try again later.')
            return true
        }
    )
})

test('retry time rounds up and never reports fewer than one second', async () => {
    const now = 19_999
    const { limiter } = createLimiter(new RecordingStore(), now)
    for (let request = 0; request < samplePolicy.limit; request += 1) {
        await limiter.consume(samplePolicy, '192.0.2.13')
    }
    await assert.rejects(
        limiter.consume(samplePolicy, '192.0.2.13'),
        (error: unknown) => {
            assert.ok(error instanceof RateLimitError)
            assert.equal(error.retryAfterSeconds, 1)
            return true
        }
    )
})

test('a new fixed window permits requests immediately after the prior boundary', async () => {
    let now = 12_345
    const store = new RecordingStore()
    const limiter = new RequestRateLimiter(store, () => now, testSecret)
    for (let request = 0; request < samplePolicy.limit; request += 1) {
        await limiter.consume(samplePolicy, '192.0.2.14')
    }
    await assert.rejects(limiter.consume(samplePolicy, '192.0.2.14'), RateLimitError)

    now = 20_000
    const nextWindow = await limiter.consume(samplePolicy, '192.0.2.14')
    assert.equal(nextWindow.remaining, samplePolicy.limit - 1)
    assert.equal(store.buckets.size, 2)
})

test('separate identities and policies use independent counters', async () => {
    const { limiter } = createLimiter()
    for (let request = 0; request < samplePolicy.limit; request += 1) {
        await limiter.consume(samplePolicy, '192.0.2.15')
    }

    assert.equal((await limiter.consume(samplePolicy, '192.0.2.16')).remaining, 2)
    assert.equal(
        (await limiter.consume({ ...samplePolicy, name: 'test.register' }, '192.0.2.15')).remaining,
        2
    )
})

test('policy names reject values that could corrupt storage keys', async () => {
    const { limiter } = createLimiter()
    for (const name of ['', 'UPPER', 'name:other', 'white space', 'x'.repeat(65)]) {
        await assert.rejects(
            limiter.consume({ ...samplePolicy, name }, '192.0.2.17'),
            TypeError
        )
    }
})

test('limits and windows must be positive safe integers', async () => {
    const { limiter } = createLimiter()
    const invalidPolicies: RateLimitPolicy[] = [
        { ...samplePolicy, limit: 0 },
        { ...samplePolicy, limit: -1 },
        { ...samplePolicy, limit: 1.5 },
        { ...samplePolicy, limit: Number.MAX_SAFE_INTEGER + 1 },
        { ...samplePolicy, windowMs: 0 },
        { ...samplePolicy, windowMs: 999 },
        { ...samplePolicy, windowMs: 10_000.5 },
        { ...samplePolicy, windowMs: Number.MAX_SAFE_INTEGER + 1 },
    ]

    for (const policy of invalidPolicies) {
        await assert.rejects(limiter.consume(policy, '192.0.2.18'))
    }
})

test('empty identities and identities over the bounded size are rejected', async () => {
    const { limiter } = createLimiter()
    for (const identity of ['', '   ', 'x'.repeat(2_049)]) {
        await assert.rejects(limiter.consume(samplePolicy, identity), TypeError)
    }
})

test('a policy identity with surrounding whitespace is accepted', async () => {
    const { limiter, store } = createLimiter()
    const decision = await limiter.consume(samplePolicy, '   192.0.2.19   ')

    assert.equal(decision.remaining, 2)
    assert.equal(store.buckets.size, 1)
})

test('invalid clocks are rejected before touching the persistent store', async () => {
    for (const now of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const store = new RecordingStore()
        const limiter = new RequestRateLimiter(store, () => now, testSecret)
        await assert.rejects(limiter.consume(samplePolicy, '192.0.2.20'), RangeError)
        assert.equal(store.buckets.size, 0)
    }
})

test('store errors are propagated for fail-closed middleware handling', async () => {
    const store = new RecordingStore()
    store.failure = new Error('storage down')
    const limiter = new RequestRateLimiter(store, () => 1_000, testSecret)

    await assert.rejects(limiter.consume(samplePolicy, '192.0.2.21'), /storage down/)
})

test('invalid counts from a broken store are rejected', async () => {
    for (const returnedCount of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
        const store = new RecordingStore()
        store.returnedCount = returnedCount
        const limiter = new RequestRateLimiter(store, () => 1_000, testSecret)
        await assert.rejects(limiter.consume(samplePolicy, '192.0.2.22'), /invalid request count/)
    }
})

test('one-second windows align reset times to exact boundaries', async () => {
    const store = new RecordingStore()
    const limiter = new RequestRateLimiter(store, () => 1_000, testSecret)
    const policy = { ...samplePolicy, windowMs: 1_000 }
    assert.equal((await limiter.consume(policy, '192.0.2.23')).resetAt.getTime(), 2_000)
})
