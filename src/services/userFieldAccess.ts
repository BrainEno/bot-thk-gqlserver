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
    _id: unknown
}

export const canViewPrivateUserFields = (
    account: UserAccountReference | null | undefined,
    viewer: UserPayload | null | undefined
): boolean => {
    if (!account || !viewer) return false
    if (!normalizeUserId(account._id) || !normalizeUserId(viewer._id)) return false
    return areUserIdsEqual(account._id, viewer._id) || viewer.role === '1'
}
