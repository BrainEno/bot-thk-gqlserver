import assert from 'node:assert/strict'
import test from 'node:test'
import {
    escapeRegexLiteral,
    literalCaseInsensitiveRegex,
    normalizeSearchTerm,
} from '../src/services/safeSearch'

test('literal search escapes every regex metacharacter', () => {
    const input = '.*+?^${}()|[]\\'
    const escaped = escapeRegexLiteral(input)
    const regex = new RegExp(escaped)

    assert.equal(regex.test(input), true)
    assert.equal(regex.test('ordinary text'), false)
})

test('case-insensitive search matches literal text, not user-supplied patterns', () => {
    const regex = literalCaseInsensitiveRegex('Intro.*')

    assert.equal(regex.test('INTRO.*'), true)
    assert.equal(regex.test('Introduction'), false)
})

test('search terms are trimmed and bounded before compiling regular expressions', () => {
    const longQuery = `${'x'.repeat(64)}.*`
    const normalized = normalizeSearchTerm(`  ${longQuery}  `)
    const regex = literalCaseInsensitiveRegex(`  ${longQuery}  `)

    assert.equal(normalized.length, 64)
    assert.equal(normalized, 'x'.repeat(64))
    assert.equal(regex.test('x'.repeat(64)), true)
    assert.equal(regex.test(`${'x'.repeat(63)}.*`), false)
})

test('empty and whitespace-only queries normalize to empty strings', () => {
    assert.equal(normalizeSearchTerm(''), '')
    assert.equal(normalizeSearchTerm('   '), '')
})
