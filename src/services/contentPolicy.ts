import { UserInputError } from '../errors/graphqlErrors'

export const MAX_COMMENT_TEXT_LENGTH = 10_000
export const MAX_TAG_OR_CATEGORY_NAME_LENGTH = 32
export const MAX_SLUG_LENGTH = 96
export const MAX_SLUG_ATTEMPTS = 100
export const MAX_LEGACY_COMMENT_PAGE_SIZE = 100

const invalidContent = (field: string, expectation: string): UserInputError =>
    new UserInputError(`${field} ${expectation}`)

/**
 * Validate and normalize human-authored plain text without silently rewriting
 * markup. Rendering clients remain responsible for context-sensitive escaping;
 * this guard rejects empty/oversized values and dangerous control characters.
 */
export const normalizeCommentText = (input: unknown): string => {
    if (typeof input !== 'string') {
        throw invalidContent('Comment', 'must be text')
    }
    const normalized = input.trim()
    if (normalized.length === 0) {
        throw invalidContent('Comment', 'must not be empty')
    }
    if (normalized.length > MAX_COMMENT_TEXT_LENGTH) {
        throw invalidContent('Comment', `must be at most ${MAX_COMMENT_TEXT_LENGTH} characters`)
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(normalized)) {
        throw invalidContent('Comment', 'contains unsupported control characters')
    }
    return normalized
}

export const normalizeTaxonomyName = (input: unknown, field: string): string => {
    if (typeof input !== 'string') {
        throw invalidContent(field, 'must be text')
    }
    const normalized = input.trim().replace(/\s+/gu, ' ')
    if (normalized.length === 0) {
        throw invalidContent(field, 'must not be empty')
    }
    if (normalized.length > MAX_TAG_OR_CATEGORY_NAME_LENGTH) {
        throw invalidContent(field, `must be at most ${MAX_TAG_OR_CATEGORY_NAME_LENGTH} characters`)
    }
    if (/[\u0000-\u001F\u007F]/u.test(normalized)) {
        throw invalidContent(field, 'contains unsupported control characters')
    }
    return normalized
}

export interface SlugCandidateOptions {
    baseSlug: string
    attempt: number
    maxLength?: number
}

/** Deterministic, bounded, non-overlapping slug candidates for duplicate names. */
export const makeSlugCandidate = ({
    baseSlug,
    attempt,
    maxLength = MAX_SLUG_LENGTH,
}: SlugCandidateOptions): string => {
    if (!Number.isInteger(attempt) || attempt < 0 || attempt >= MAX_SLUG_ATTEMPTS) {
        throw new RangeError('Slug candidate attempt is outside the supported range')
    }
    if (!Number.isInteger(maxLength) || maxLength < 2) {
        throw new RangeError('Slug maximum length must be an integer of at least two')
    }
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`
    if (suffix.length >= maxLength) {
        throw new RangeError('Slug length cannot fit the next collision suffix')
    }
    const prefixLength = maxLength - suffix.length
    const prefix = baseSlug.slice(0, prefixLength).replace(/-+$/u, '') || 'item'
    return `${prefix}${suffix}`
}

export const createWithUniqueSlug = async <T>(
    baseSlug: string,
    exists: (slug: string) => Promise<boolean>,
    create: (slug: string) => Promise<T>,
    maxLength = MAX_SLUG_LENGTH
): Promise<{ slug: string; value: T }> => {
    if (!baseSlug || !Number.isInteger(maxLength) || maxLength < 5) {
        throw new UserInputError('A valid name is required to generate a slug')
    }
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt += 1) {
        const slug = makeSlugCandidate({ baseSlug, attempt, maxLength })
        if (await exists(slug)) continue
        try {
            return { slug, value: await create(slug) }
        } catch (error) {
            if (isMongoDuplicateKeyError(error)) continue
            throw error
        }
    }
    throw new UserInputError('Unable to allocate a unique slug for this name')
}

export const isMongoDuplicateKeyError = (error: unknown): boolean => {
    if (!error || typeof error !== 'object') return false
    const candidate = error as { code?: unknown; message?: unknown }
    return candidate.code === 11000 ||
        (typeof candidate.message === 'string' && /E11000 duplicate key/u.test(candidate.message))
}

export const escapeRegexLiteral = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
