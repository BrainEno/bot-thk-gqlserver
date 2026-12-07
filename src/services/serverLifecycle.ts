export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000
export const MAX_SHUTDOWN_TIMEOUT_MS = 120_000

export const parseShutdownTimeout = (configured: string | undefined): number => {
    if (configured === undefined || configured.trim() === '') {
        return DEFAULT_SHUTDOWN_TIMEOUT_MS
    }
    const normalized = configured.trim()
    if (!/^[1-9]\d*$/.test(normalized)) {
        throw new Error('SHUTDOWN_TIMEOUT_MS must be a positive integer')
    }
    const timeout = Number(normalized)
    if (!Number.isSafeInteger(timeout) || timeout > MAX_SHUTDOWN_TIMEOUT_MS) {
        throw new Error(`SHUTDOWN_TIMEOUT_MS must not exceed ${MAX_SHUTDOWN_TIMEOUT_MS}`)
    }
    return timeout
}

export interface ShutdownServer {
    closeIdleConnections?: () => void
    closeAllConnections?: () => void
}

export interface ShutdownLogger {
    log(event: string, fields?: Record<string, unknown>): void
    error(event: string, fields?: Record<string, unknown>): void
}

export interface ShutdownDependencies {
    stopGraphql: () => Promise<void>
    disconnectDatabase: () => Promise<void>
    server: ShutdownServer
    logger: ShutdownLogger
    timeoutMs?: number
    setTimer?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
    onTimeout?: () => void
    onFailure?: (error: unknown) => void
}

export interface ShutdownController {
    shutdown: (signal?: string) => Promise<void>
    isShuttingDown: () => boolean
}

/**
 * Coordinates idempotent process shutdown. Apollo's drain plugin owns closing
 * the HTTP listener and completing SSE transports when stopGraphql runs; the
 * controller then disconnects Mongo only after Apollo has drained requests.
 *
 * A finite timer bounds deployment termination. It closes idle connections
 * first, then all remaining connections, and invokes the supplied timeout
 * action (the server uses process.exit(1)). Tests inject a no-op action so they
 * never terminate the test runner.
 */
export const createShutdownController = ({
    stopGraphql,
    disconnectDatabase,
    server,
    logger,
    timeoutMs = 25_000,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    onTimeout = () => process.exit(1),
    onFailure = () => { process.exitCode = 1 },
}: ShutdownDependencies): ShutdownController => {
    let shutdownPromise: Promise<void> | undefined
    let shuttingDown = false

    const shutdown = (signal = 'unknown'): Promise<void> => {
        if (shutdownPromise) return shutdownPromise
        shuttingDown = true
        logger.log('server.shutdown.started', { signal })

        let timer!: ReturnType<typeof setTimeout>
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimer(() => {
                logger.error('server.shutdown.timeout', { timeoutMs })
                server.closeIdleConnections?.()
                server.closeAllConnections?.()
                onTimeout()
                reject(new Error('Server shutdown exceeded its deadline'))
            }, timeoutMs)
        })
        // Do not keep an otherwise idle process alive solely for this timer.
        timer.unref?.()

        const drain = (async () => {
            await stopGraphql()
            await disconnectDatabase()
            logger.log('server.shutdown.completed')
        })()

        shutdownPromise = Promise.race([drain, timeout])
            .catch((error: unknown) => {
                onFailure(error)
                logger.error('server.shutdown.failed', {
                    errorName: error instanceof Error ? error.name : 'UnknownError',
                })
            })
            .finally(() => clearTimer(timer!))
        return shutdownPromise
    }

    return {
        shutdown,
        isShuttingDown: () => shuttingDown,
    }
}
