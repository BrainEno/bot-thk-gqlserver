import { GraphQLError } from 'graphql'

export class ApolloError extends GraphQLError {
    constructor(message: string, code = 'INTERNAL_SERVER_ERROR') {
        super(message, { extensions: { code } })
        this.name = 'ApolloError'
    }
}

export class AuthenticationError extends ApolloError {
    constructor(message: string) {
        super(message, 'UNAUTHENTICATED')
        this.name = 'AuthenticationError'
    }
}

export class UserInputError extends ApolloError {
    constructor(message: string) {
        super(message, 'BAD_USER_INPUT')
        this.name = 'UserInputError'
    }
}

export class RateLimitError extends ApolloError {
    readonly retryAfterSeconds: number

    constructor(retryAfterMs: number) {
        const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1_000))
        super('Too many requests. Please try again later.', 'TOO_MANY_REQUESTS')
        this.name = 'RateLimitError'
        this.retryAfterSeconds = retryAfterSeconds
        Object.assign(this.extensions, { retryAfterSeconds })
    }
}
