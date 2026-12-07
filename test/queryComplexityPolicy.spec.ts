import assert from 'node:assert/strict'
import test from 'node:test'
import { GraphQLError } from 'graphql'
import {
    assertWithinComplexityLimit,
    DEFAULT_GRAPHQL_MAX_COMPLEXITY,
    MAX_GRAPHQL_COMPLEXITY,
    parseGraphqlComplexityLimit,
    queryTooComplexError,
} from '../src/services/queryComplexityPolicy'

test('defaults to the established query complexity ceiling', () => {
    assert.equal(parseGraphqlComplexityLimit(undefined), DEFAULT_GRAPHQL_MAX_COMPLEXITY)
    assert.equal(parseGraphqlComplexityLimit(''), DEFAULT_GRAPHQL_MAX_COMPLEXITY)
    assert.equal(parseGraphqlComplexityLimit('  '), DEFAULT_GRAPHQL_MAX_COMPLEXITY)
    assert.equal(DEFAULT_GRAPHQL_MAX_COMPLEXITY, 40)
})

test('accepts a configured positive integer and trims surrounding whitespace', () => {
    assert.equal(parseGraphqlComplexityLimit(' 75 '), 75)
    assert.equal(parseGraphqlComplexityLimit('1'), 1)
    assert.equal(parseGraphqlComplexityLimit(String(MAX_GRAPHQL_COMPLEXITY)), MAX_GRAPHQL_COMPLEXITY)
})

test('rejects zero, negative, decimal, exponent, hexadecimal and non-numeric limits', () => {
    for (const invalid of ['0', '-1', '+4', '1.5', '1e3', '0x10', 'NaN', 'Infinity', '4x']) {
        assert.throws(
            () => parseGraphqlComplexityLimit(invalid),
            /GRAPHQL_MAX_COMPLEXITY/,
            `Expected ${invalid} to be rejected`
        )
    }
})

test('rejects unsafe integers and ceilings above the hard maximum', () => {
    assert.throws(
        () => parseGraphqlComplexityLimit(String(MAX_GRAPHQL_COMPLEXITY + 1)),
        /must not exceed/
    )
    assert.throws(
        () => parseGraphqlComplexityLimit(String(Number.MAX_SAFE_INTEGER + 1)),
        /must not exceed/
    )
})

test('accepts complexity equal to the ceiling and rejects only larger operations', () => {
    assert.doesNotThrow(() => assertWithinComplexityLimit(40, 40))
    assert.doesNotThrow(() => assertWithinComplexityLimit(39, 40))
    assert.throws(() => assertWithinComplexityLimit(41, 40), (error: unknown) => {
        assert.ok(error instanceof GraphQLError)
        assert.equal(error.extensions.code, 'QUERY_TOO_COMPLEX')
        assert.equal(error.extensions.maximumComplexity, 40)
        assert.equal(error.extensions.measuredComplexity, 41)
        return true
    })
})

test('creates stable client-safe complexity error semantics', () => {
    const error = queryTooComplexError(101, 100)
    assert.equal(error.message, 'GraphQL query exceeds the complexity limit')
    assert.deepEqual(error.extensions, {
        code: 'QUERY_TOO_COMPLEX',
        maximumComplexity: 100,
        measuredComplexity: 101,
    })
    assert.doesNotMatch(JSON.stringify(error), /stack|database|secret/i)
})

test('invalid configuration fails fast rather than silently disabling the guard', () => {
    assert.throws(() => parseGraphqlComplexityLimit('forty'), {
        message: 'GRAPHQL_MAX_COMPLEXITY must be a positive integer',
    })
})
