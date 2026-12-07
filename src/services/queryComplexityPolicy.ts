import { GraphQLError } from 'graphql'

export const DEFAULT_GRAPHQL_MAX_COMPLEXITY = 40
export const MAX_GRAPHQL_COMPLEXITY = 10_000

/** Parse the optional limit once at startup and reject dangerous configuration. */
export const parseGraphqlComplexityLimit = (
    configured: string | undefined
): number => {
    if (configured === undefined || configured.trim() === '') {
        return DEFAULT_GRAPHQL_MAX_COMPLEXITY
    }
    if (!/^[1-9]\d*$/.test(configured.trim())) {
        throw new Error('GRAPHQL_MAX_COMPLEXITY must be a positive integer')
    }
    const limit = Number(configured)
    if (!Number.isSafeInteger(limit) || limit > MAX_GRAPHQL_COMPLEXITY) {
        throw new Error(`GRAPHQL_MAX_COMPLEXITY must not exceed ${MAX_GRAPHQL_COMPLEXITY}`)
    }
    return limit
}

export const queryTooComplexError = (complexity: number, maximum: number): GraphQLError =>
    new GraphQLError('GraphQL query exceeds the complexity limit', {
        extensions: {
            code: 'QUERY_TOO_COMPLEX',
            maximumComplexity: maximum,
            measuredComplexity: complexity,
        },
    })

export const assertWithinComplexityLimit = (complexity: number, maximum: number): void => {
    if (complexity > maximum) throw queryTooComplexError(complexity, maximum)
}
