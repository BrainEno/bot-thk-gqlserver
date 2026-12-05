import { UserPayload } from '../types'
import { areUserIdsEqual, normalizeUserId } from './userIdentity'

export const USER_PRIVATE_FIELDS = [
    'email',
    'role',
    'commented',
    'likedBlogs',
    'followings',
    'followers',
    'followingIds',
    'followerIds',
] as const

export type UserPrivateField = (typeof USER_PRIVATE_FIELDS)[number]

export type UserAccountReference = {
    _id?: unknown
    _doc?: Record<string, unknown>
}

/**
 * TypeGraphQL converts a Mongoose document into the resolver target class before
 * calling @FieldResolver methods. Mongoose document fields are prototype getters,
 * so that conversion copies the document's `_doc` payload but not those getters.
 * Read the public property first, then the copied payload as a fallback.
 */
export const readUserAccountField = <K extends string>(
    account: UserAccountReference | null | undefined,
    field: K
): unknown => {
    if (!account) return undefined

    const directValue = (account as Record<string, unknown>)[field]
    if (directValue !== undefined) return directValue

    const documentData = account._doc
    if (documentData && typeof documentData === 'object') {
        return documentData[field]
    }
    return undefined
}

export const canViewPrivateUserFields = (
    account: UserAccountReference | null | undefined,
    viewer: UserPayload | null | undefined
): boolean => {
    if (!account || !viewer) return false
    const accountId = readUserAccountField(account, '_id')
    if (!normalizeUserId(accountId) || !normalizeUserId(viewer._id)) return false
    return areUserIdsEqual(accountId, viewer._id) || viewer.role === '1'
}
