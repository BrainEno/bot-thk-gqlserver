import assert from 'node:assert/strict'
import test from 'node:test'
import { ApolloError, RateLimitError } from '../src/errors/graphqlErrors'
import { createAuthRateLimitMiddleware } from '../src/middlewares/authRateLimit'
import { RateLimitPolicy, RequestRateLimiter } from '../src/services/rateLimit'
import { TContext } from '../src/types'

const policy: RateLimitPolicy = {
    name: 'test.middleware',
    limit: 2,
    windowMs: 60_000,
}

const createContext = (ip = '203.0.113.10'): TContext =>
    ({
        req: {
            ip,
            socket: { remoteAddress: '10.0.0.4' },
        },
    }) as unknown as TContext

const invoke = (
    middleware: ReturnType<typeof createAuthRateLimitMiddleware>,
    context: TContext,
    next: () => Promise<unknown> = async () => 'resolver result'
) => middleware({ context } as never, next)

const fakeLimiter = (
    consume: (policy: RateLimitPolicy, identity: string) => Promise<unknown>
): RequestRateLimiter => ({ consume } as unknown as RequestRateLimiter)

test('allows the resolver after a successful limiter decision', async () => {
    const calls: Array<{ name: string; identity: string }> = []
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async (usedPolicy, identity) => {
            calls.push({ name: usedPolicy.name, identity })
        }),
        policy
    )
    let nextCalls = 0

    const result = await invoke(middleware, createContext(), async () => {
        nextCalls += 1
        return 'success'
    })

    assert.equal(result, 'success')
    assert.equal(nextCalls, 1)
    assert.deepEqual(calls, [{ name: 'test.middleware', identity: '203.0.113.10' }])
})

test('preserves a GraphQL rate-limit error without invoking the resolver', async () => {
    const limiterError = new RateLimitError(3_000)
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async () => {
            throw limiterError
        }),
        policy
    )
    let nextCalls = 0

    await assert.rejects(
        invoke(middleware, createContext(), async () => {
            nextCalls += 1
            return 'not reached'
        }),
        (error: unknown) => {
            assert.equal(error, limiterError)
            assert.equal(error instanceof RateLimitError, true)
            return true
        }
    )
    assert.equal(nextCalls, 0)
})

test('fails closed with a generic service error when storage is unavailable', async () => {
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async () => {
            throw new Error('MongoDB connection string must not be returned')
        }),
        policy
    )
    let nextCalls = 0

    await assert.rejects(
        invoke(middleware, createContext(), async () => {
            nextCalls += 1
            return 'not reached'
        }),
        (error: unknown) => {
            assert.ok(error instanceof ApolloError)
            assert.equal(error.message, 'Authentication service is temporarily unavailable')
            assert.equal(error.extensions.code, 'SERVICE_UNAVAILABLE')
            assert.equal(error.message.includes('connection string'), false)
            return true
        }
    )
    assert.equal(nextCalls, 0)
})

test('uses separate operation policies for independent authentication actions', async () => {
    const seenPolicies: string[] = []
    const limiter = fakeLimiter(async (usedPolicy) => {
        seenPolicies.push(usedPolicy.name)
    })
    const loginMiddleware = createAuthRateLimitMiddleware(limiter, policy)
    const recoveryMiddleware = createAuthRateLimitMiddleware(limiter, {
        ...policy,
        name: 'test.recovery',
    })

    await invoke(loginMiddleware, createContext())
    await invoke(recoveryMiddleware, createContext())

    assert.deepEqual(seenPolicies, ['test.middleware', 'test.recovery'])
})

test('middleware does not derive identity from user-controlled input arguments', async () => {
    let observedIdentity = ''
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async (_usedPolicy, identity) => {
            observedIdentity = identity
        }),
        policy
    )

    await middleware(
        {
            context: createContext('203.0.113.11'),
            args: { email: 'attacker-controlled@example.test', ip: '192.0.2.1' },
        } as never,
        async () => true
    )

    assert.equal(observedIdentity, '203.0.113.11')
})

test('express middleware supports a context without an authenticated user', async () => {
    let observedIdentity = ''
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async (_usedPolicy, identity) => {
            observedIdentity = identity
        }),
        policy
    )
    const anonymousContext = { ...createContext('203.0.113.12'), user: null }

    await invoke(middleware, anonymousContext)

    assert.equal(observedIdentity, '203.0.113.12')
})

test('resolver errors thrown by next are not converted into storage errors', async () => {
    const resolverError = new ApolloError('business operation failed', 'BUSINESS_FAILURE')
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async () => undefined),
        policy
    )

    await assert.rejects(invoke(middleware, createContext(), async () => {
        throw resolverError
    }), (error: unknown) => error === resolverError)
})

test('fixed-window limit state is shared by middleware calls using one limiter', async () => {
    const counts = new Map<string, number>()
    const limiter = new RequestRateLimiter({
        async increment(bucketId) {
            const nextCount = (counts.get(bucketId) ?? 0) + 1
            counts.set(bucketId, nextCount)
            return nextCount
        },
    }, () => 60_000, 'test-rate-limit-hash-secret-with-more-than-32-bytes')
    const middleware = createAuthRateLimitMiddleware(limiter, policy)
    const outcomes: Array<'allowed' | 'limited'> = []

    for (let index = 0; index < 3; index += 1) {
        try {
            await invoke(middleware, createContext('203.0.113.13'))
            outcomes.push('allowed')
        } catch (error) {
            assert.ok(error instanceof RateLimitError)
            outcomes.push('limited')
        }
    }

    assert.deepEqual(outcomes, ['allowed', 'allowed', 'limited'])
})

test('middleware forwards a resolver return value without reshaping it', async () => {
    const payload = { ok: true, createdId: 'known-test-id' }
    const middleware = createAuthRateLimitMiddleware(
        fakeLimiter(async () => undefined),
        policy
    )

    assert.equal(await invoke(middleware, createContext(), async () => payload), payload)
})
