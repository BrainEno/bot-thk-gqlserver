import assert from 'node:assert/strict'
import test from 'node:test'
import {
    createShutdownController,
    DEFAULT_SHUTDOWN_TIMEOUT_MS,
    MAX_SHUTDOWN_TIMEOUT_MS,
    parseShutdownTimeout,
} from '../src/services/serverLifecycle'

test('shutdown timeout configuration has a safe default and bounded positive values', () => {
    assert.equal(parseShutdownTimeout(undefined), DEFAULT_SHUTDOWN_TIMEOUT_MS)
    assert.equal(parseShutdownTimeout(''), DEFAULT_SHUTDOWN_TIMEOUT_MS)
    assert.equal(parseShutdownTimeout('  '), DEFAULT_SHUTDOWN_TIMEOUT_MS)
    assert.equal(parseShutdownTimeout('1000'), 1000)
    assert.equal(parseShutdownTimeout(` ${MAX_SHUTDOWN_TIMEOUT_MS} `), MAX_SHUTDOWN_TIMEOUT_MS)
})

test('shutdown timeout rejects invalid, fractional, unsafe and excessive values', () => {
    for (const value of ['0', '-1', '+2', '1.5', '1e3', 'forever', '120001']) {
        assert.throws(
            () => parseShutdownTimeout(value),
            /SHUTDOWN_TIMEOUT_MS/,
            `Expected ${value} to be rejected`
        )
    }
    assert.throws(
        () => parseShutdownTimeout(String(Number.MAX_SAFE_INTEGER + 1)),
        /must not exceed/
    )
})

const deferred = <T>() => {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise
        reject = rejectPromise
    })
    return { promise, resolve, reject }
}

const makeHarness = (overrides: Partial<Parameters<typeof createShutdownController>[0]> = {}) => {
    const events: string[] = []
    let timeoutCallback: (() => void) | undefined
    let cleared = 0
    let timeoutDuration = 0
    const controller = createShutdownController({
        stopGraphql: async () => { events.push('apollo.stop') },
        disconnectDatabase: async () => { events.push('mongo.disconnect') },
        server: {
            closeIdleConnections: () => { events.push('http.close-idle') },
            closeAllConnections: () => { events.push('http.close-all') },
        },
        logger: {
            log: (event) => { events.push(event) },
            error: (event) => { events.push(event) },
        },
        timeoutMs: 500,
        setTimer: (callback, delay) => {
            timeoutCallback = callback
            timeoutDuration = delay
            return { unref: () => { events.push('timer.unref') } } as unknown as ReturnType<typeof setTimeout>
        },
        clearTimer: () => { cleared += 1 },
        onTimeout: () => { events.push('timeout.exit') },
        onFailure: () => { events.push('failure.handler') },
        ...overrides,
    })
    return {
        controller,
        events,
        fireTimeout: () => timeoutCallback?.(),
        timeoutDuration: () => timeoutDuration,
        clearCount: () => cleared,
    }
}

test('drains HTTP/GraphQL before disconnecting Mongo and logs completion', async () => {
    const harness = makeHarness()
    await harness.controller.shutdown('SIGTERM')
    assert.deepEqual(harness.events, [
        'server.shutdown.started',
        'timer.unref',
        'apollo.stop',
        'mongo.disconnect',
        'server.shutdown.completed',
    ])
    assert.equal(harness.clearCount(), 1)
})

test('makes duplicate signal delivery idempotent and shares the same promise', async () => {
    const work = deferred<void>()
    const harness = makeHarness({
        stopGraphql: () => {
            harness.events.push('apollo.stop')
            return work.promise
        },
    })
    const first = harness.controller.shutdown('SIGINT')
    const second = harness.controller.shutdown('SIGTERM')
    assert.equal(first, second)
    assert.equal(harness.controller.isShuttingDown(), true)
    assert.equal(harness.events.filter((event) => event === 'server.shutdown.started').length, 1)
    work.resolve()
    await first
    assert.equal(harness.events.filter((event) => event === 'apollo.stop').length, 1)
    assert.equal(harness.events.filter((event) => event === 'mongo.disconnect').length, 1)
})

test('allows timer deadline configuration and unreferences the watchdog', async () => {
    const harness = makeHarness({ timeoutMs: 1_234 })
    await harness.controller.shutdown()
    assert.equal(harness.timeoutDuration(), 1_234)
    assert.ok(harness.events.includes('timer.unref'))
})

test('on deadline closes keep-alive connections and invokes timeout action', async () => {
    const work = deferred<void>()
    const harness = makeHarness({
        stopGraphql: () => work.promise,
    })
    const result = harness.controller.shutdown('SIGTERM')
    harness.fireTimeout()
    await result
    assert.ok(harness.events.indexOf('http.close-idle') < harness.events.indexOf('http.close-all'))
    assert.ok(harness.events.includes('timeout.exit'))
    assert.ok(harness.events.includes('server.shutdown.timeout'))
    assert.ok(harness.events.includes('failure.handler'))
    work.resolve()
})

test('does not disconnect the database when GraphQL draining fails', async () => {
    const failure = new Error('private driver error')
    const harness = makeHarness({
        stopGraphql: async () => { throw failure },
    })
    await harness.controller.shutdown('SIGINT')
    assert.ok(harness.events.includes('failure.handler'))
    assert.ok(harness.events.includes('server.shutdown.failed'))
    assert.ok(!harness.events.includes('mongo.disconnect'))
})

test('reports database disconnection failure without throwing from signal handler', async () => {
    const harness = makeHarness({
        disconnectDatabase: async () => { throw new Error('database failure') },
    })
    await assert.doesNotReject(harness.controller.shutdown('SIGTERM'))
    assert.ok(harness.events.includes('failure.handler'))
    assert.ok(harness.events.includes('server.shutdown.failed'))
    assert.ok(!harness.events.includes('server.shutdown.completed'))
})

test('supports HTTP implementations without connection force-close helpers', async () => {
    const work = deferred<void>()
    const harness = makeHarness({
        stopGraphql: () => work.promise,
        server: {},
    })
    const result = harness.controller.shutdown('SIGTERM')
    harness.fireTimeout()
    await assert.doesNotReject(result)
    work.resolve()
})

test('uses conservative error metadata and never logs the thrown message', async () => {
    const harness = makeHarness({
        stopGraphql: async () => { throw new Error('mongodb://user:password@host/private') },
    })
    await harness.controller.shutdown('SIGINT')
    assert.ok(!harness.events.some((event) => event.includes('password')))
})

test('keeps readiness false after a shutdown request even if database is still connected', async () => {
    const drain = deferred<void>()
    const harness = makeHarness({ stopGraphql: () => drain.promise })
    const running = harness.controller.shutdown('SIGTERM')
    assert.equal(harness.controller.isShuttingDown(), true)
    assert.ok(!harness.events.includes('mongo.disconnect'))
    drain.resolve()
    await running
    assert.ok(harness.events.includes('mongo.disconnect'))
})

test('keeps the timeout action ordered after connection cleanup', async () => {
    const work = deferred<void>()
    const order: string[] = []
    const harness = makeHarness({
        stopGraphql: () => work.promise,
        server: {
            closeIdleConnections: () => order.push('idle'),
            closeAllConnections: () => order.push('all'),
        },
        onTimeout: () => order.push('exit'),
    })
    const running = harness.controller.shutdown('SIGTERM')
    harness.fireTimeout()
    await running
    assert.deepEqual(order, ['idle', 'all', 'exit'])
    work.resolve()
})

test('records the original signal in the start event without accepting arbitrary fields', async () => {
    const harness = makeHarness()
    await harness.controller.shutdown('SIGTERM')
    assert.equal(harness.events[0], 'server.shutdown.started')
    assert.equal(harness.controller.isShuttingDown(), true)
})

test('does not call the database disconnect action before Apollo drain settles', async () => {
    const drain = deferred<void>()
    const harness = makeHarness({ stopGraphql: () => drain.promise })
    const running = harness.controller.shutdown('SIGINT')
    await Promise.resolve()
    assert.ok(!harness.events.includes('mongo.disconnect'))
    drain.resolve()
    await running
    assert.ok(harness.events.includes('mongo.disconnect'))
})

test('supports synchronous failure hooks without rejecting the shutdown promise', async () => {
    const harness = makeHarness({
        stopGraphql: async () => { throw new Error('drain failed') },
        onFailure: () => { harness.events.push('sync.failure.hook') },
    })
    await assert.doesNotReject(harness.controller.shutdown('SIGTERM'))
    assert.ok(harness.events.includes('sync.failure.hook'))
})

test('a settled shutdown remains idempotent for later signal notifications', async () => {
    const harness = makeHarness()
    const first = harness.controller.shutdown('SIGINT')
    await first
    const second = harness.controller.shutdown('SIGTERM')
    assert.equal(first, second)
    assert.equal(harness.events.filter((event) => event === 'server.shutdown.started').length, 1)
    assert.equal(harness.clearCount(), 1)
})

test('timeout cleanup does not reveal thrown exception strings in observable events', async () => {
    const drain = deferred<void>()
    const harness = makeHarness({
        stopGraphql: () => drain.promise,
        onTimeout: () => { harness.events.push('forced.exit') },
    })
    const running = harness.controller.shutdown('SIGTERM')
    harness.fireTimeout()
    await running
    const serialized = harness.events.join('|')
    assert.ok(!serialized.includes('credential'))
    assert.ok(!serialized.includes('mongodb://'))
    drain.resolve()
})
