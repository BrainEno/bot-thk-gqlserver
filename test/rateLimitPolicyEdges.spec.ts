import assert from 'node:assert/strict'
import test from 'node:test'
import { RateLimitError } from '../src/errors/graphqlErrors'
import { AUTH_RATE_LIMITS, RequestRateLimiter } from '../src/services/rateLimit'

test('every authentication policy has a unique stable name and bounded positive quota', () => {
    const policies = Object.values(AUTH_RATE_LIMITS)
    const names = policies.map((policy) => policy.name)

    assert.equal(new Set(names).size, names.length)
    for (const policy of policies) {
        assert.match(policy.name, /^auth\.[a-z_]+$/)
        assert.ok(policy.limit > 0)
        assert.ok(policy.windowMs >= 1_000)
        assert.ok(Number.isSafeInteger(policy.limit))
        assert.ok(Number.isSafeInteger(policy.windowMs))
    }
})

test('long retry delays stay finite and the error never suggests an immediate retry', () => {
    for (const retryAfterMs of [-1, 0, 1, 999, 1_000, 3_600_000]) {
        const error = new RateLimitError(retryAfterMs)
        assert.ok(Number.isSafeInteger(error.retryAfterSeconds))
        assert.ok(error.retryAfterSeconds >= 1)
        assert.equal(error.extensions.retryAfterSeconds, error.retryAfterSeconds)
    }
})

test('fixed-window counters stay independent across a deterministic identity matrix', async () => {
    const counters = new Map<string, number>()
    const limiter = new RequestRateLimiter({
        async increment(bucketId) {
            const count = (counters.get(bucketId) ?? 0) + 1
            counters.set(bucketId, count)
            return count
        },
    }, () => 240_000, 'edge-test-rate-limit-secret-longer-than-32-characters')
    const names = ['auth.login', 'auth.register', 'auth.reset']
    const identities = Array.from({ length: 8 }, (_, index) => `192.0.2.${index + 1}`)

    for (const name of names) {
        for (const identity of identities) {
            const result = await limiter.consume({ name, limit: 2, windowMs: 60_000 }, identity)
            assert.equal(result.remaining, 1)
        }
    }

    assert.equal(counters.size, names.length * identities.length)
})

test('blank request identifiers do not spend a persistent quota entry', async () => {
    let storeCalls = 0
    const limiter = new RequestRateLimiter({
        async increment() {
            storeCalls += 1
            return 1
        },
    }, () => 1_000, 'edge-test-rate-limit-secret-longer-than-32-characters')

    await assert.rejects(
        limiter.consume(AUTH_RATE_LIMITS.login, '\n\t  '),
        TypeError
    )
    assert.equal(storeCalls, 0)
})
