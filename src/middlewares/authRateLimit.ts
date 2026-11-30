import mongoose from 'mongoose'
import type { MiddlewareFn } from 'type-graphql'
import { ApolloError, RateLimitError } from '../errors/graphqlErrors'
import { TContext } from '../types'
import { logFailure } from '../services/LogService'
import {
    AUTH_RATE_LIMITS,
    createMongoRateLimiter,
    rateLimitCollectionName,
    RateLimitPolicy,
    RateLimitBucket,
    RequestRateLimiter,
} from '../services/rateLimit'
import { getClientAddress } from '../utils/clientAddress'

const authRateLimiter: RequestRateLimiter = createMongoRateLimiter(() => {
    const database = mongoose.connection.db
    if (!database) throw new Error('Database is not ready for request limiting')
    return database.collection<RateLimitBucket>(rateLimitCollectionName)
})

export const createAuthRateLimitMiddleware = (
    limiter: RequestRateLimiter,
    policy: RateLimitPolicy
): MiddlewareFn<TContext> => async ({ context }, next) => {
    try {
        await limiter.consume(policy, getClientAddress(context.req))
    } catch (error) {
        if (error instanceof RateLimitError) throw error
        logFailure('auth.rate_limit.unavailable', error)
        throw new ApolloError('Authentication service is temporarily unavailable', 'SERVICE_UNAVAILABLE')
    }
    return next()
}

export const limitRegistration = createAuthRateLimitMiddleware(
    authRateLimiter,
    AUTH_RATE_LIMITS.register
)

export const limitLogin = createAuthRateLimitMiddleware(
    authRateLimiter,
    AUTH_RATE_LIMITS.login
)

export const limitForgotPassword = createAuthRateLimitMiddleware(
    authRateLimiter,
    AUTH_RATE_LIMITS.forgotPassword
)

export const limitResetPassword = createAuthRateLimitMiddleware(
    authRateLimiter,
    AUTH_RATE_LIMITS.resetPassword
)

export const limitRefreshToken = createAuthRateLimitMiddleware(
    authRateLimiter,
    AUTH_RATE_LIMITS.refreshToken
)
