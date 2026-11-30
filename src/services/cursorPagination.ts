import { Types } from 'mongoose'
import { UserInputError } from '../errors/graphqlErrors'

export const DEFAULT_PAGE_SIZE = 20
export const MAX_PAGE_SIZE = 100
const CURSOR_VERSION = 1
const MAX_CURSOR_LENGTH = 512

export type CursorDirection = 'asc' | 'desc'
export interface CursorRecord {
    _id: unknown
}

export type CreatedAtCursorConstraint = {
    $or: Array<
        | { createdAt: { $lt: Date } }
        | { createdAt: Date; _id: { $lt: Types.ObjectId } }
        | { createdAt: { $gt: Date } }
        | { createdAt: Date; _id: { $gt: Types.ObjectId } }
    >
}

export interface CursorPageInfo {
    hasNextPage: boolean
    hasPreviousPage: boolean
    startCursor: string | null
    endCursor: string | null
}

export interface CursorPage<T> {
    nodes: T[]
    pageInfo: CursorPageInfo
}

interface DecodedCursor {
    id: Types.ObjectId
    value: Date
}

const invalidCursor = (): UserInputError =>
    new UserInputError('The pagination cursor is invalid')

const invalidPageSize = (): UserInputError =>
    new UserInputError(`Page size must be between 1 and ${MAX_PAGE_SIZE}`)

const getIdString = (id: unknown): string => {
    if (id instanceof Types.ObjectId) return id.toHexString()
    if (typeof id === 'string' && Types.ObjectId.isValid(id)) {
        return new Types.ObjectId(id).toHexString()
    }
    if (id && typeof id === 'object' && '_id' in id) {
        return getIdString((id as { _id: unknown })._id)
    }
    throw invalidCursor()
}

const getDateValue = (value: unknown): Date => {
    const date = value instanceof Date ? value : new Date(String(value))
    if (!Number.isFinite(date.getTime())) throw invalidCursor()
    return date
}

export const normalizePageSize = (first?: number | null): number => {
    if (first === undefined || first === null) return DEFAULT_PAGE_SIZE
    if (!Number.isInteger(first) || first < 1 || first > MAX_PAGE_SIZE) {
        throw invalidPageSize()
    }
    return first
}

export const encodeCursor = <T extends CursorRecord>(
    record: T,
    sortField: string
): string => {
    const id = getIdString(record._id)
    const value = getDateValue(
        (record as unknown as Record<string, unknown>)[sortField]
    ).toISOString()
    const payload = JSON.stringify({ v: CURSOR_VERSION, id, value })
    return Buffer.from(payload, 'utf8').toString('base64url')
}

const decodeCursor = (cursor: string): DecodedCursor => {
    if (
        cursor.length === 0 ||
        cursor.length > MAX_CURSOR_LENGTH ||
        !/^[A-Za-z0-9_-]+$/.test(cursor)
    ) {
        throw invalidCursor()
    }

    let parsed: unknown
    try {
        const decoded = Buffer.from(cursor, 'base64url').toString('utf8')
        if (Buffer.from(decoded, 'utf8').toString('base64url') !== cursor) {
            throw invalidCursor()
        }
        parsed = JSON.parse(decoded)
    } catch {
        throw invalidCursor()
    }

    if (!parsed || typeof parsed !== 'object') throw invalidCursor()
    const payload = parsed as Record<string, unknown>
    if (
        payload.v !== CURSOR_VERSION ||
        typeof payload.id !== 'string' ||
        !Types.ObjectId.isValid(payload.id) ||
        typeof payload.value !== 'string'
    ) {
        throw invalidCursor()
    }

    const value = new Date(payload.value)
    if (!Number.isFinite(value.getTime()) || value.toISOString() !== payload.value) {
        throw invalidCursor()
    }

    return {
        id: new Types.ObjectId(payload.id),
        value,
    }
}

/**
 * Create a keyset range for a stable timestamp/ObjectId sort. The ObjectId
 * comparison breaks ties when several records share the same timestamp.
 */
export const buildCursorConstraint = (
    after: string | null | undefined,
    direction: CursorDirection
): CreatedAtCursorConstraint | null => {
    if (after === undefined || after === null) return null
    const cursor = decodeCursor(after)
    if (direction === 'desc') {
        return {
            $or: [
                { createdAt: { $lt: cursor.value } },
                { createdAt: cursor.value, _id: { $lt: cursor.id } },
            ],
        }
    }
    return {
        $or: [
            { createdAt: { $gt: cursor.value } },
            { createdAt: cursor.value, _id: { $gt: cursor.id } },
        ],
    }
}

export const combineCursorConstraint = <T extends object>(
    baseFilter: T,
    cursorConstraint: CreatedAtCursorConstraint | null
): T | CreatedAtCursorConstraint | { $and: [T, CreatedAtCursorConstraint] } => {
    if (!cursorConstraint) return baseFilter
    if (Object.keys(baseFilter).length === 0) return cursorConstraint
    return { $and: [baseFilter, cursorConstraint] }
}

export const buildCursorPage = <T extends CursorRecord>(
    records: readonly T[],
    first: number,
    sortField: string,
    after?: string | null
): CursorPage<T> => {
    const pageSize = normalizePageSize(first)
    const hasNextPage = records.length > pageSize
    const nodes = records.slice(0, pageSize)
    const cursors = nodes.map((node) => encodeCursor(node, sortField))

    return {
        nodes: [...nodes],
        pageInfo: {
            hasNextPage,
            hasPreviousPage: after !== undefined && after !== null,
            startCursor: cursors[0] ?? null,
            endCursor: cursors[cursors.length - 1] ?? null,
        },
    }
}
