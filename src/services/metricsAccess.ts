import { timingSafeEqual } from 'node:crypto'
import type { Request } from 'express'

/**
 * Metrics are operationally sensitive and often expose deployment topology.
 * They remain disabled until an explicit bearer secret is configured. The
 * secret is compared in constant time after checking equal byte lengths.
 */
export const isMetricsAuthorized = (
    request: Pick<Request, 'headers'>,
    expectedSecret: string | undefined
): boolean => {
    if (!expectedSecret || expectedSecret.length < 32) return false
    const authorization = request.headers.authorization
    if (typeof authorization !== 'string') return false
    const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(authorization)
    if (!match) return false

    const supplied = Buffer.from(match[1], 'utf8')
    const expected = Buffer.from(expectedSecret, 'utf8')
    if (supplied.length !== expected.length) return false
    return timingSafeEqual(supplied, expected)
}
