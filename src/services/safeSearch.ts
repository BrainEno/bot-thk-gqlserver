const MAX_SEARCH_LENGTH = 64

export const normalizeSearchTerm = (value: string): string =>
    value.trim().slice(0, MAX_SEARCH_LENGTH)

export const escapeRegexLiteral = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const literalCaseInsensitiveRegex = (value: string): RegExp =>
    new RegExp(escapeRegexLiteral(normalizeSearchTerm(value)), 'i')
