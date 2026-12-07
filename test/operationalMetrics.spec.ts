import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import type { Request, Response } from 'express'
import {
    collectHttpMetrics,
    metricsContentType,
    OperationalMetrics,
    operationalMetricInternals,
} from '../src/services/operationalMetrics'

const sampleMemory = () => ({
    rss: 1024,
    heapTotal: 2048,
    heapUsed: 512,
    external: 128,
    arrayBuffers: 64,
}) as NodeJS.MemoryUsage

const makeRegistry = () => {
    let clock = 1_700_000_000_000
    const metrics = new OperationalMetrics({
        now: () => clock,
        uptime: () => 123.5,
        memoryUsage: sampleMemory,
        cpuUsage: () => ({ user: 1_250_000, system: 750_000 }),
    })
    return {
        metrics,
        advance: (milliseconds: number) => { clock += milliseconds },
    }
}

test('renders process metrics in Prometheus text format with a trailing newline', () => {
    const { metrics } = makeRegistry()
    const output = metrics.renderPrometheus()

    assert.match(output, /^# HELP bot_thk_process_uptime_seconds/m)
    assert.match(output, /^# TYPE bot_thk_process_uptime_seconds gauge/m)
    assert.match(output, /^bot_thk_process_uptime_seconds 123\.5$/m)
    assert.match(output, /^bot_thk_process_start_time_seconds 1700000000$/m)
    assert.match(output, /^bot_thk_process_memory_bytes\{type="rss"\} 1024$/m)
    assert.match(output, /^bot_thk_process_memory_bytes\{type="heap_used"\} 512$/m)
    assert.match(output, /^bot_thk_process_cpu_seconds_total\{type="user"\} 1\.25$/m)
    assert.match(output, /^bot_thk_process_cpu_seconds_total\{type="system"\} 0\.75$/m)
    assert.ok(output.endsWith('\n'))
    assert.equal(metricsContentType, 'text/plain; version=0.0.4; charset=utf-8')
})

test('observes request count and duration with fixed low-cardinality labels', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({
        route: 'graphql', method: 'POST', outcome: '2xx', durationSeconds: 0.02,
    })
    metrics.observeHttp({
        route: 'graphql', method: 'POST', outcome: '2xx', durationSeconds: 0.4,
    })
    const output = metrics.renderPrometheus()
    const labels = 'route="graphql",method="POST",outcome="2xx"'

    assert.match(output, new RegExp(`bot_thk_http_requests_total\\{${labels}\\} 2`))
    assert.match(output, new RegExp(`bot_thk_http_request_duration_seconds_count\\{${labels}\\} 2`))
    assert.match(output, new RegExp(`bot_thk_http_request_duration_seconds_sum\\{${labels}\\} 0\\.42`))
    assert.match(output, new RegExp(`bot_thk_http_request_duration_seconds_bucket\\{${labels},le="0\\.025"\\} 1`))
    assert.match(output, new RegExp(`bot_thk_http_request_duration_seconds_bucket\\{${labels},le="0\\.5"\\} 2`))
    assert.match(output, new RegExp(`bot_thk_http_request_duration_seconds_bucket\\{${labels},le="\\+Inf"\\} 2`))
})

test('isolates route, method and outcome series without dynamic labels', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({
        route: 'readyz', method: 'GET', outcome: '5xx', durationSeconds: 1,
    })
    metrics.observeHttp({
        route: 'other', method: 'DELETE', outcome: '4xx', durationSeconds: 0,
    })
    const output = metrics.renderPrometheus()

    assert.match(output, /route="readyz",method="GET",outcome="5xx"\} 1/)
    assert.match(output, /route="other",method="DELETE",outcome="4xx"\} 1/)
    assert.doesNotMatch(output, /userId|requestId|operationName|password|token/i)
})

test('clamps negative and non-finite duration values to zero', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({
        route: 'other', method: 'GET', outcome: 'unknown', durationSeconds: -1,
    })
    metrics.observeHttp({
        route: 'other', method: 'GET', outcome: 'unknown', durationSeconds: Number.NaN,
    })
    const output = metrics.renderPrometheus()
    assert.match(output, /request_duration_seconds_sum\{route="other",method="GET",outcome="unknown"\} 0/)
    assert.match(output, /request_duration_seconds_count\{route="other",method="GET",outcome="unknown"\} 2/)
})

test('normalizes unsupported methods and status values', () => {
    assert.equal(operationalMetricInternals.normalizedMethod('HEAD'), 'OTHER')
    assert.equal(operationalMetricInternals.normalizedMethod('TRACE'), 'OTHER')
    assert.equal(operationalMetricInternals.outcomeForStatus(200), '2xx')
    assert.equal(operationalMetricInternals.outcomeForStatus(301), '3xx')
    assert.equal(operationalMetricInternals.outcomeForStatus(429), '4xx')
    assert.equal(operationalMetricInternals.outcomeForStatus(503), '5xx')
    assert.equal(operationalMetricInternals.outcomeForStatus(99), 'unknown')
    assert.equal(operationalMetricInternals.outcomeForStatus(600), 'unknown')
    assert.equal(operationalMetricInternals.outcomeForStatus(Number.NaN), 'unknown')
})

test('maps known endpoints to fixed route labels and collapses arbitrary paths', () => {
    const { routeForPath } = operationalMetricInternals
    assert.equal(routeForPath('/graphql'), 'graphql')
    assert.equal(routeForPath('/graphql/stream'), 'graphql_sse')
    assert.equal(routeForPath('/healthz'), 'healthz')
    assert.equal(routeForPath('/readyz'), 'readyz')
    assert.equal(routeForPath('/metrics'), 'metrics')
    assert.equal(routeForPath('/users/secret-user'), 'other')
    assert.equal(routeForPath('/api/private?token=hidden'), 'other')
})

test('sorts metric samples deterministically between scrapes', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({ route: 'readyz', method: 'GET', outcome: '2xx', durationSeconds: 0.1 })
    metrics.observeHttp({ route: 'graphql', method: 'POST', outcome: '5xx', durationSeconds: 0.2 })
    const first = metrics.renderPrometheus()
    const second = metrics.renderPrometheus()
    assert.equal(first, second)
    assert.ok(first.indexOf('route="graphql"') < first.indexOf('route="readyz"'))
})

test('reset clears counters and establishes a new process start time', () => {
    const { metrics, advance } = makeRegistry()
    metrics.observeHttp({ route: 'graphql', method: 'POST', outcome: '2xx', durationSeconds: 1 })
    advance(5_000)
    metrics.reset()
    const output = metrics.renderPrometheus()
    assert.match(output, /^bot_thk_process_start_time_seconds 1700000005$/m)
    assert.doesNotMatch(output, /bot_thk_http_requests_total\{/)
})

class FakeResponse extends EventEmitter {
    statusCode = 200
}

const runMiddleware = (
    path: string,
    method: string,
    statusCode: number,
    durationSeconds: number,
    metrics: OperationalMetrics
) => {
    let now = 0
    const response = new FakeResponse()
    response.statusCode = statusCode
    let nextCount = 0
    const middleware = collectHttpMetrics(metrics, () => now)
    middleware(
        { path, method } as Request,
        response as unknown as Response,
        () => { nextCount += 1 }
    )
    now = durationSeconds * 1_000_000_000
    response.emit('finish')
    return { response, nextCount }
}

test('Express middleware calls next and records a finished response once', () => {
    const { metrics } = makeRegistry()
    const { response, nextCount } = runMiddleware('/graphql', 'POST', 200, 0.015, metrics)
    response.emit('finish')
    response.emit('close')
    assert.equal(nextCount, 1)
    const output = metrics.renderPrometheus()
    assert.match(output, /route="graphql",method="POST",outcome="2xx"\} 1/)
    assert.match(output, /request_duration_seconds_sum\{route="graphql",method="POST",outcome="2xx"\} 0\.015/)
})

test('Express middleware records an aborted response on close', () => {
    const { metrics } = makeRegistry()
    const { response } = runMiddleware('/graphql/stream', 'GET', 200, 3.25, metrics)
    response.emit('close')
    response.emit('finish')
    const output = metrics.renderPrometheus()
    assert.match(output, /route="graphql_sse",method="GET",outcome="2xx"\} 1/)
    assert.match(output, /request_duration_seconds_sum\{route="graphql_sse",method="GET",outcome="2xx"\} 3\.25/)
})

test('Express middleware aggregates unrecognized routes and methods safely', () => {
    const { metrics } = makeRegistry()
    const { response } = runMiddleware('/account/1234?email=person@example.test', 'TRACE', 404, 0.2, metrics)
    response.emit('finish')
    const output = metrics.renderPrometheus()
    assert.match(output, /route="other",method="OTHER",outcome="4xx"\} 1/)
    assert.doesNotMatch(output, /1234|person@example|account|TRACE/)
})

test('middleware can be mounted multiple times without registering duplicate samples', () => {
    const { metrics } = makeRegistry()
    const { response } = runMiddleware('/readyz', 'GET', 503, 0.1, metrics)
    response.emit('finish')
    response.emit('finish')
    response.emit('close')
    const output = metrics.renderPrometheus()
    assert.match(output, /bot_thk_http_requests_total\{route="readyz",method="GET",outcome="5xx"\} 1/)
})

test('every standard histogram boundary accumulates all observations at or below it', () => {
    const { metrics } = makeRegistry()
    const boundaries = operationalMetricInternals.HISTOGRAM_BUCKETS_SECONDS
    const series = { route: 'other' as const, method: 'GET', outcome: '2xx' as const }
    boundaries.forEach((durationSeconds) => metrics.observeHttp({ ...series, durationSeconds }))
    const output = metrics.renderPrometheus()
    let priorCount = 0
    for (const boundary of boundaries) {
        const count = boundaries.filter((value) => value <= boundary).length
        assert.ok(count >= priorCount)
        priorCount = count
        assert.match(output, new RegExp(`le="${boundary}"\\} ${count}(?:\\n|$)`))
    }
    assert.match(output, /le="\+Inf"\} 11/)
})

test('duration observations above the highest bucket remain represented in +Inf and sum', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({ route: 'other', method: 'GET', outcome: '2xx', durationSeconds: 20 })
    const output = metrics.renderPrometheus()
    assert.match(output, /le="10"\} 0/)
    assert.match(output, /le="\+Inf"\} 1/)
    assert.match(output, /request_duration_seconds_sum\{route="other",method="GET",outcome="2xx"\} 20/)
})

test('arbitrary runtime labels are normalized rather than interpolated into exposition', () => {
    const { metrics } = makeRegistry()
    metrics.observeHttp({
        route: '../private' as never,
        method: 'METHOD\nINJECTED',
        outcome: 'invalid' as never,
        durationSeconds: 0.5,
    })
    const output = metrics.renderPrometheus()
    assert.match(output, /route="other",method="OTHER",outcome="unknown"/)
    assert.doesNotMatch(output, /private|INJECTED|invalid/)
})

test('multiple dimensions keep independent cumulative counts', () => {
    const { metrics } = makeRegistry()
    const requests = [
        { route: 'graphql', method: 'POST', outcome: '2xx' },
        { route: 'graphql', method: 'POST', outcome: '4xx' },
        { route: 'graphql_sse', method: 'GET', outcome: '2xx' },
        { route: 'readyz', method: 'GET', outcome: '5xx' },
    ] as const
    for (const request of requests) metrics.observeHttp({ ...request, durationSeconds: 0.1 })
    const output = metrics.renderPrometheus()
    for (const request of requests) {
        assert.match(output, new RegExp(`route="${request.route}",method="${request.method}",outcome="${request.outcome}"\\} 1`))
    }
    assert.equal((output.match(/^bot_thk_http_requests_total\{/gm) ?? []).length, 4)
})

test('Express middleware records representative status classes independently', () => {
    const cases = [
        { status: 200, outcome: '2xx' },
        { status: 302, outcome: '3xx' },
        { status: 401, outcome: '4xx' },
        { status: 503, outcome: '5xx' },
    ] as const
    for (const item of cases) {
        const { metrics } = makeRegistry()
        const { response } = runMiddleware('/metrics', 'GET', item.status, 0.1, metrics)
        response.emit('finish')
        assert.match(metrics.renderPrometheus(), new RegExp(`outcome="${item.outcome}"\\} 1`))
    }
})
