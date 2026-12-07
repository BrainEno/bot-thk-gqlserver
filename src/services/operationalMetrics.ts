import type { Request, Response } from 'express'

/**
 * Small dependency-free Prometheus text registry for the process-local metrics
 * needed by a single backend instance. Counters and histogram buckets are
 * monotonic; snapshots are safe while requests update the registry because JS
 * executes each synchronous mutation atomically on the event loop.
 *
 * The registry intentionally has a fixed label vocabulary. Request paths,
 * operation names, user identifiers, request IDs and error messages are never
 * labels: doing so would both disclose data and create unbounded cardinality.
 */
export type HttpMetricOutcome = '2xx' | '3xx' | '4xx' | '5xx' | 'unknown'

export type HttpMetricRoute =
    | 'graphql'
    | 'graphql_sse'
    | 'healthz'
    | 'readyz'
    | 'metrics'
    | 'other'

export interface HttpMetricSample {
    route: HttpMetricRoute
    method: string
    outcome: HttpMetricOutcome
    durationSeconds: number
}

export interface MetricsRegistryOptions {
    now?: () => number
    uptime?: () => number
    memoryUsage?: () => NodeJS.MemoryUsage
    cpuUsage?: () => NodeJS.CpuUsage
}

const HISTOGRAM_BUCKETS_SECONDS = [
    0.005,
    0.01,
    0.025,
    0.05,
    0.1,
    0.25,
    0.5,
    1,
    2.5,
    5,
    10,
] as const

const FIXED_ROUTES: readonly HttpMetricRoute[] = [
    'graphql',
    'graphql_sse',
    'healthz',
    'readyz',
    'metrics',
    'other',
]

const FIXED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER'] as const

const escapeLabel = (value: string): string =>
    value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')

const formatNumber = (value: number): string =>
    Number.isFinite(value) ? String(value) : '0'

const routeForPath = (path: string): HttpMetricRoute => {
    if (path === '/graphql') return 'graphql'
    if (path === '/graphql/stream') return 'graphql_sse'
    if (path === '/healthz') return 'healthz'
    if (path === '/readyz') return 'readyz'
    if (path === '/metrics') return 'metrics'
    return 'other'
}

const normalizedMethod = (method: string): string =>
    FIXED_METHODS.includes(method as (typeof FIXED_METHODS)[number]) ? method : 'OTHER'

const outcomeForStatus = (status: number): HttpMetricOutcome => {
    if (!Number.isInteger(status) || status < 100 || status > 599) return 'unknown'
    if (status < 300) return '2xx'
    if (status < 400) return '3xx'
    if (status < 500) return '4xx'
    return '5xx'
}

interface HttpSeries {
    count: number
    durationSum: number
    bucketCounts: number[]
}

/** Process-local metrics registry with bounded labels and deterministic output. */
export class OperationalMetrics {
    private readonly http = new Map<string, HttpSeries>()
    private readonly now: () => number
    private readonly uptime: () => number
    private readonly memoryUsage: () => NodeJS.MemoryUsage
    private readonly cpuUsage: () => NodeJS.CpuUsage
    private startedAt: number

    constructor(options: MetricsRegistryOptions = {}) {
        this.now = options.now ?? Date.now
        this.uptime = options.uptime ?? process.uptime.bind(process)
        this.memoryUsage = options.memoryUsage ?? process.memoryUsage.bind(process)
        this.cpuUsage = options.cpuUsage ?? process.cpuUsage.bind(process)
        this.startedAt = this.now()
    }

    observeHttp(sample: HttpMetricSample): void {
        const route = FIXED_ROUTES.includes(sample.route) ? sample.route : 'other'
        const method = normalizedMethod(sample.method)
        const outcome = ['2xx', '3xx', '4xx', '5xx', 'unknown'].includes(sample.outcome)
            ? sample.outcome
            : 'unknown'
        const key = `${route}\u0000${method}\u0000${outcome}`
        let series = this.http.get(key)
        if (!series) {
            series = {
                count: 0,
                durationSum: 0,
                bucketCounts: HISTOGRAM_BUCKETS_SECONDS.map(() => 0),
            }
            this.http.set(key, series)
        }

        const duration = Number.isFinite(sample.durationSeconds)
            ? Math.max(0, sample.durationSeconds)
            : 0
        series.count += 1
        series.durationSum += duration
        HISTOGRAM_BUCKETS_SECONDS.forEach((bucket, index) => {
            if (duration <= bucket) series.bucketCounts[index] += 1
        })
    }

    /** Useful for deterministic tests and controlled in-process restarts. */
    reset(): void {
        this.http.clear()
        this.startedAt = this.now()
    }

    renderPrometheus(): string {
        const lines: string[] = [
            '# HELP bot_thk_process_uptime_seconds Process uptime in seconds.',
            '# TYPE bot_thk_process_uptime_seconds gauge',
            `bot_thk_process_uptime_seconds ${formatNumber(this.uptime())}`,
            '# HELP bot_thk_process_start_time_seconds Process start time as a Unix timestamp.',
            '# TYPE bot_thk_process_start_time_seconds gauge',
            `bot_thk_process_start_time_seconds ${formatNumber(this.startedAt / 1000)}`,
        ]

        const memory = this.memoryUsage()
        const memoryFields: ReadonlyArray<readonly [string, number]> = [
            ['rss', memory.rss],
            ['heap_used', memory.heapUsed],
            ['heap_total', memory.heapTotal],
            ['external', memory.external],
            ['array_buffers', memory.arrayBuffers],
        ]
        lines.push(
            '# HELP bot_thk_process_memory_bytes Node.js process memory by type.',
            '# TYPE bot_thk_process_memory_bytes gauge'
        )
        for (const [type, value] of memoryFields) {
            lines.push(`bot_thk_process_memory_bytes{type="${type}"} ${formatNumber(value)}`)
        }

        const cpu = this.cpuUsage()
        lines.push(
            '# HELP bot_thk_process_cpu_seconds_total CPU time used by the process.',
            '# TYPE bot_thk_process_cpu_seconds_total counter',
            `bot_thk_process_cpu_seconds_total{type="user"} ${formatNumber(cpu.user / 1_000_000)}`,
            `bot_thk_process_cpu_seconds_total{type="system"} ${formatNumber(cpu.system / 1_000_000)}`,
            '# HELP bot_thk_http_requests_total Completed HTTP responses.',
            '# TYPE bot_thk_http_requests_total counter',
            '# HELP bot_thk_http_request_duration_seconds HTTP response duration in seconds.',
            '# TYPE bot_thk_http_request_duration_seconds histogram'
        )

        const seriesEntries = [...this.http.entries()].sort(([left], [right]) =>
            left.localeCompare(right)
        )
        for (const [key, series] of seriesEntries) {
            const [route, method, outcome] = key.split('\u0000') as [
                HttpMetricRoute,
                string,
                HttpMetricOutcome,
            ]
            const labels = `route="${escapeLabel(route)}",method="${escapeLabel(method)}",outcome="${escapeLabel(outcome)}"`
            for (let index = 0; index < HISTOGRAM_BUCKETS_SECONDS.length; index += 1) {
                const bucket = HISTOGRAM_BUCKETS_SECONDS[index]
                lines.push(
                    `bot_thk_http_request_duration_seconds_bucket{${labels},le="${bucket}"} ${series.bucketCounts[index]}`
                )
            }
            lines.push(
                `bot_thk_http_request_duration_seconds_bucket{${labels},le="+Inf"} ${series.count}`,
                `bot_thk_http_request_duration_seconds_sum{${labels}} ${formatNumber(series.durationSum)}`,
                `bot_thk_http_request_duration_seconds_count{${labels}} ${series.count}`,
                `bot_thk_http_requests_total{${labels}} ${series.count}`
            )
        }

        return `${lines.join('\n')}\n`
    }
}

export const operationalMetrics = new OperationalMetrics()

/** Express middleware records finished responses, including client aborts. */
export const collectHttpMetrics = (
    metrics: OperationalMetrics = operationalMetrics,
    clock: () => number = () => Number(process.hrtime.bigint()) / 1_000_000_000
) => (req: Request, res: Response, next: () => void): void => {
    const startedAt = clock()
    let recorded = false
    const record = () => {
        if (recorded) return
        recorded = true
        const elapsed = Math.max(0, clock() - startedAt) / 1_000_000_000
        const requestPath = req.path
        metrics.observeHttp({
            route: routeForPath(requestPath),
            method: normalizedMethod(req.method),
            outcome: outcomeForStatus(res.statusCode),
            durationSeconds: elapsed,
        })
    }
    res.once('finish', record)
    res.once('close', record)
    next()
}

export const metricsContentType = 'text/plain; version=0.0.4; charset=utf-8'

export const operationalMetricInternals = {
    HISTOGRAM_BUCKETS_SECONDS,
    routeForPath,
    outcomeForStatus,
    normalizedMethod,
}
