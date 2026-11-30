import type { Request } from 'express'

const normalizeAddress = (address: string): string => {
    const trimmedAddress = address.trim()
    if (trimmedAddress.startsWith('::ffff:')) {
        return trimmedAddress.slice('::ffff:'.length)
    }
    return trimmedAddress.toLowerCase()
}

/**
 * Express resolves `req.ip` according to its `trust proxy` configuration. The
 * app defaults to trusting no proxy; do not read X-Forwarded-For directly.
 */
export const getClientAddress = (request: Pick<Request, 'ip' | 'socket'>): string => {
    const resolvedAddress = request.ip || request.socket.remoteAddress || 'unknown'
    return normalizeAddress(resolvedAddress) || 'unknown'
}
