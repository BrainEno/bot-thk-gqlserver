import assert from 'node:assert/strict'
import test from 'node:test'
import { UserInputError } from '../src/errors/graphqlErrors'
import {
    createWithUniqueSlug,
    escapeRegexLiteral,
    isMongoDuplicateKeyError,
    makeSlugCandidate,
    MAX_COMMENT_TEXT_LENGTH,
    MAX_SLUG_ATTEMPTS,
    MAX_SLUG_LENGTH,
    MAX_TAG_OR_CATEGORY_NAME_LENGTH,
    normalizeCommentText,
    normalizeTaxonomyName,
} from '../src/services/contentPolicy'

const expectBadInput = (callback: () => unknown, messagePart: string) => {
    assert.throws(callback, (error: unknown) => {
        assert.ok(error instanceof UserInputError)
        assert.equal(error.extensions.code, 'BAD_USER_INPUT')
        assert.match(error.message, new RegExp(messagePart))
        return true
    })
}

test('comment policy trims edges while preserving internal whitespace and text content', () => {
    assert.equal(normalizeCommentText('  A plain text comment.  '), 'A plain text comment.')
    assert.equal(normalizeCommentText('line one\nline two\tcontinued'), 'line one\nline two\tcontinued')
    assert.equal(normalizeCommentText('<b>literal text</b>'), '<b>literal text</b>')
})

test('comment policy rejects empty or whitespace-only content', () => {
    for (const value of ['', ' ', '\n\t ', '    ']) {
        expectBadInput(() => normalizeCommentText(value), 'must not be empty')
    }
})

test('comment policy enforces its maximum using JavaScript string character length', () => {
    assert.equal(normalizeCommentText('x'.repeat(MAX_COMMENT_TEXT_LENGTH)).length, MAX_COMMENT_TEXT_LENGTH)
    expectBadInput(
        () => normalizeCommentText('x'.repeat(MAX_COMMENT_TEXT_LENGTH + 1)),
        `at most ${MAX_COMMENT_TEXT_LENGTH}`
    )
})

test('comment policy rejects NUL, C0 controls, DEL, and non-whitespace controls', () => {
    const disallowed = ['\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u000e', '\u001f', '\u007f']
    for (const control of disallowed) {
        expectBadInput(() => normalizeCommentText(`before${control}after`), 'control characters')
    }
})

test('comment policy rejects non-string values at the service boundary', () => {
    for (const value of [null, undefined, 1, {}, ['comment']]) {
        expectBadInput(() => normalizeCommentText(value), 'must be text')
    }
})

test('taxonomy names are trimmed, whitespace-normalized and bounded', () => {
    assert.equal(normalizeTaxonomyName('  Web   Development  ', 'Tag name'), 'Web Development')
    assert.equal(normalizeTaxonomyName('中 文', 'Category name'), '中 文')
    assert.equal(
        normalizeTaxonomyName('x'.repeat(MAX_TAG_OR_CATEGORY_NAME_LENGTH), 'Tag name').length,
        MAX_TAG_OR_CATEGORY_NAME_LENGTH
    )
})

test('taxonomy names reject whitespace-only and overlong strings', () => {
    expectBadInput(() => normalizeTaxonomyName(' \t\n ', 'Tag name'), 'must not be empty')
    expectBadInput(
        () => normalizeTaxonomyName('x'.repeat(MAX_TAG_OR_CATEGORY_NAME_LENGTH + 1), 'Tag name'),
        `at most ${MAX_TAG_OR_CATEGORY_NAME_LENGTH}`
    )
})

test('taxonomy names reject control characters, including tabs and newlines', () => {
    for (const value of ['name\u0000suffix', 'bad\u007fname', 'name\u0001suffix']) {
        expectBadInput(() => normalizeTaxonomyName(value, 'Category name'), 'control characters')
    }
})

test('taxonomy fields report their user-facing name in validation failures', () => {
    assert.throws(
        () => normalizeTaxonomyName('', 'Category name'),
        (error: unknown) => error instanceof UserInputError && error.message.startsWith('Category name')
    )
    assert.throws(
        () => normalizeTaxonomyName('', 'Tag name'),
        (error: unknown) => error instanceof UserInputError && error.message.startsWith('Tag name')
    )
})

test('slug candidates preserve the old base and suffix collisions without replacing one another', () => {
    assert.equal(makeSlugCandidate({ baseSlug: 'writing', attempt: 0 }), 'writing')
    assert.equal(makeSlugCandidate({ baseSlug: 'writing', attempt: 1 }), 'writing-2')
    assert.equal(makeSlugCandidate({ baseSlug: 'writing', attempt: 2 }), 'writing-3')
    assert.equal(makeSlugCandidate({ baseSlug: 'writing', attempt: 9 }), 'writing-10')
})

test('slug candidate lengths remain bounded even for long Unicode input', () => {
    for (const attempt of [0, 1, 8, 9, 98, 99]) {
        const candidate = makeSlugCandidate({
            baseSlug: '很長的類別名稱'.repeat(40),
            attempt,
        })
        assert.ok(candidate.length <= MAX_SLUG_LENGTH)
        assert.ok(candidate.length > 0)
    }
})

test('slug candidate generation rejects invalid attempt numbers and limits', () => {
    for (const attempt of [-1, 0.5, MAX_SLUG_ATTEMPTS, Number.NaN]) {
        assert.throws(() => makeSlugCandidate({ baseSlug: 'slug', attempt }), RangeError)
    }
})

test('unique create retries slug index races and returns the committed candidate', async () => {
    const attempts: string[] = []
    const result = await createWithUniqueSlug(
        'release',
        async () => false,
        async (slug) => {
            attempts.push(slug)
            if (slug === 'release') throw { code: 11000 }
            return { storedSlug: slug }
        }
    )
    assert.deepEqual(attempts, ['release', 'release-2'])
    assert.deepEqual(result, { slug: 'release-2', value: { storedSlug: 'release-2' } })
})

test('unique create does not retry non-duplicate storage errors', async () => {
    let attempts = 0
    await assert.rejects(createWithUniqueSlug(
        'release',
        async () => false,
        async () => {
            attempts += 1
            throw new Error('database unavailable')
        }
    ), /database unavailable/)
    assert.equal(attempts, 1)
})

test('duplicate key recognition supports Mongo code and canonical error message', () => {
    assert.equal(isMongoDuplicateKeyError({ code: 11000 }), true)
    assert.equal(isMongoDuplicateKeyError(new Error('E11000 duplicate key error collection')), true)
    assert.equal(isMongoDuplicateKeyError({ code: 11001 }), false)
    assert.equal(isMongoDuplicateKeyError(new Error('network error')), false)
    assert.equal(isMongoDuplicateKeyError(null), false)
})

test('small custom slug bounds reject collision suffixes that cannot fit', () => {
    assert.throws(() => makeSlugCandidate({ baseSlug: 'a', attempt: 99, maxLength: 4 }), RangeError)
    assert.throws(() => makeSlugCandidate({ baseSlug: 'a', attempt: 0, maxLength: 1 }), RangeError)
})

test('regex escaping treats user taxonomy names as literals', () => {
    const malicious = 'news.*(admin)?[x]$'
    const escaped = escapeRegexLiteral(malicious)
    assert.equal(new RegExp(`^${escaped}$`, 'i').test(malicious), true)
    assert.equal(new RegExp(`^${escaped}$`, 'i').test('newsZZZadminx'), false)
    assert.equal(escapeRegexLiteral('name'), 'name')
})
