import { createHmac } from 'node:crypto'
import type { Collection, Document } from 'mongodb'
import { RateLimitError } from '../errors/graphqlErrors'

export interface RateLimitPolicy {
    name: string
    limit: number
    windowMs: number
}

export interface RateLimitDecision {
    policy: string
    limit: number
    remaining: number
    resetAt: Date
}

export interface RateLimitStore {
    increment(bucketId: string, expiresAt: Date): Promise<number>
}

export interface RateLimitBucket extends Document {
    _id: string
    count: number
    expiresAt: Date
}

export const AUTH_RATE_LIMITS = {
    register: { name: 'auth.register', limit: 5, windowMs: 15 * 60_000 },
    login: { name: 'auth.login', limit: 10, windowMs: 10 * 60_000 },
    forgotPassword: { name: 'auth.forgot_password', limit: 5, windowMs: 60 * 60_000 },
    resetPassword: { name: 'auth.reset_password', limit: 5, windowMs: 60 * 60_000 },
    refreshToken: { name: 'auth.refresh_token', limit: 30, windowMs: 60_000 },
} satisfies Record<string, RateLimitPolicy>

const DUPLICATE_KEY_CODE = 11000
const RATE_LIMIT_COLLECTION = 'api_rate_limit_buckets'
const RATE_LIMIT_TTL_INDEX = 'expires_at_ttl'

const validatePolicy = (policy: RateLimitPolicy): void => {
    if (!/^[a-z0-9._-]{1,64}$/.test(policy.name)) {
        throw new TypeError('Rate limit policy name is invalid')
    }
    if (!Number.isSafeInteger(policy.limit) || policy.limit < 1) {
        throw new RangeError('Rate limit policy must allow at least one request')
    }
    if (!Number.isSafeInteger(policy.windowMs) || policy.windowMs < 1_000) {
        throw new RangeError('Rate limit window must be at least one second')
    }
}

const normalizeIdentity = (identity: string): string => {
    const normalized = identity.trim()
    if (!normalized || normalized.length > 2_048) {
        throw new TypeError('Rate limit identity is invalid')
    }
    return normalized
}

export const hashRateLimitIdentity = (
    policyName: string,
    identity: string,
    secret: string
): string => {
    if (secret.length < 32) throw new TypeError('Rate limit hashing secret is too short')
    return createHmac('sha256', secret)
        .update(`${policyName}\u0000${normalizeIdentity(identity)}`)
        .digest('hex')
}

const isDuplicateKeyError = (error: unknown): boolean =>
    Boolean(
        error &&
        typeof error === 'object' &&
        'code' in error &&
        (error as { code?: unknown }).code === DUPLICATE_KEY_CODE
    )

export class MongoRateLimitStore implements RateLimitStore {
    private indexCreation?: Promise<string>

    constructor(
        private readonly getCollection: () => Collection<RateLimitBucket>
    ) {}

    private async ensureTtlIndex(): Promise<void> {
        if (!this.indexCreation) {
            this.indexCreation = this.getCollection().createIndex(
                { expiresAt: 1 },
                { name: RATE_LIMIT_TTL_INDEX, expireAfterSeconds: 0 }
            )
            this.indexCreation = this.indexCreation.catch((error: unknown) => {
                this.indexCreation = undefined
                throw error
            })
        }
        await this.indexCreation
    }

    private async incrementOnce(
        collection: Collection<RateLimitBucket>,
        bucketId: string,
        expiresAt: Date
    ): Promise<number | null> {
        const result = await collection.findOneAndUpdate(
            { _id: bucketId },
            {
                $inc: { count: 1 },
                $setOnInsert: { expiresAt },
            },
            {
                upsert: true,
                returnDocument: 'after',
            }
        )
        return result?.count ?? null
    }

    async increment(bucketId: string, expiresAt: Date): Promise<number> {
        if (!bucketId || bucketId.length > 256 || !Number.isFinite(expiresAt.getTime())) {
            throw new TypeError('Rate limit bucket is invalid')
        }

        await this.ensureTtlIndex()
        const collection = this.getCollection()
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                const count = await this.incrementOnce(collection, bucketId, expiresAt)
                if (count !== null) return count
            } catch (error) {
                if (!isDuplicateKeyError(error) || attempt === 2) throw error
                const existing = await collection.findOneAndUpdate(
                    { _id: bucketId },
                    { $inc: { count: 1 } },
                    { returnDocument: 'after' }
                )
                if (existing) return existing.count
            }
        }
        throw new Error('Rate limit bucket update did not return a record')
    }
}

export class RequestRateLimiter {
    constructor(
        private readonly store: RateLimitStore,
        private readonly now: () => number = Date.now,
        private readonly identitySecret: string = process.env.ACCESS_TOKEN_SECRET ?? ''
    ) {}

    async consume(
        policy: RateLimitPolicy,
        identity: string
    ): Promise<RateLimitDecision> {
        validatePolicy(policy)
        const normalizedIdentity = normalizeIdentity(identity)
        const currentTime = this.now()
        if (!Number.isSafeInteger(currentTime) || currentTime < 0) {
            throw new RangeError('Rate limit clock returned an invalid timestamp')
        }

        const windowStart = Math.floor(currentTime / policy.windowMs) * policy.windowMs
        const resetAt = windowStart + policy.windowMs
        const identityHash = hashRateLimitIdentity(
            policy.name,
            normalizedIdentity,
            this.identitySecret
        )
        const bucketId = `${policy.name}:${identityHash}:${windowStart}`
        const expiresAt = new Date(resetAt + policy.windowMs)
        const count = await this.store.increment(bucketId, expiresAt)
        if (!Number.isSafeInteger(count) || count < 1) {
            throw new Error('Rate limit store returned an invalid request count')
        }
        if (count > policy.limit) {
            throw new RateLimitError(resetAt - currentTime)
        }

        return {
            policy: policy.name,
            limit: policy.limit,
            remaining: policy.limit - count,
            resetAt: new Date(resetAt),
        }
    }
}

export const createMongoRateLimiter = (
    getCollection: () => Collection<RateLimitBucket>,
    now?: () => number,
    identitySecret?: string
): RequestRateLimiter =>
    new RequestRateLimiter(
        new MongoRateLimitStore(getCollection),
        now,
        identitySecret ?? process.env.ACCESS_TOKEN_SECRET ?? ''
    )

export const rateLimitCollectionName = RATE_LIMIT_COLLECTION
export const rateLimitTtlIndexName = RATE_LIMIT_TTL_INDEX
