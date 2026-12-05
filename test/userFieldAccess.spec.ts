import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { canViewPrivateUserFields, USER_PRIVATE_FIELDS } from '../src/services/userFieldAccess'
import { UserPayload } from '../src/types'

const accountId = new Types.ObjectId('610000000000000000000001')
const otherId = new Types.ObjectId('610000000000000000000002')
const viewer = (id: unknown, role = '0'): UserPayload =>
    ({ _id: id, role, username: 'fixture', name: 'Fixture', tokenVersion: 0 }) as UserPayload

test('the private-field inventory is explicit, stable, and contains only account data', () => {
    assert.deepEqual(USER_PRIVATE_FIELDS, [
        'email',
        'role',
        'commented',
        'likedBlogs',
        'followings',
        'followers',
        'followingIds',
        'followerIds',
    ])
    assert.equal(new Set(USER_PRIVATE_FIELDS).size, USER_PRIVATE_FIELDS.length)
})

test('anonymous viewers cannot see any private account fields', () => {
    assert.equal(canViewPrivateUserFields({ _id: accountId }, null), false)
    assert.equal(canViewPrivateUserFields({ _id: accountId }, undefined), false)
})

test('a user can inspect their own account using matching ObjectIds', () => {
    assert.equal(canViewPrivateUserFields({ _id: accountId }, viewer(accountId)), true)
})

test('a user can inspect their own account when JWT and Mongo ID types differ', () => {
    assert.equal(
        canViewPrivateUserFields({ _id: accountId }, viewer(accountId.toHexString())),
        true
    )
})

test('an administrator can inspect another account', () => {
    assert.equal(canViewPrivateUserFields({ _id: accountId }, viewer(otherId, '1')), true)
})

test('an ordinary authenticated user cannot inspect another account', () => {
    assert.equal(canViewPrivateUserFields({ _id: accountId }, viewer(otherId)), false)
})

test('only the canonical administrator role grants cross-account access', () => {
    for (const role of ['', '0', 'admin', '01', '2', 'true']) {
        assert.equal(canViewPrivateUserFields({ _id: accountId }, viewer(otherId, role)), false)
    }
})

test('an administrator can also inspect their own account', () => {
    assert.equal(canViewPrivateUserFields({ _id: accountId }, viewer(accountId, '1')), true)
})

test('missing target identities are never treated as matching accounts', () => {
    assert.equal(canViewPrivateUserFields(null, viewer(accountId)), false)
    assert.equal(canViewPrivateUserFields(undefined, viewer(accountId)), false)
    assert.equal(canViewPrivateUserFields({} as { _id: unknown }, viewer(accountId)), false)
})

test('an administrator token with no usable account identity is rejected', () => {
    assert.equal(
        canViewPrivateUserFields(
            { _id: accountId },
            { ...viewer(accountId, '1'), _id: '' } as unknown as UserPayload
        ),
        false
    )
    assert.equal(canViewPrivateUserFields({ _id: accountId }, { ...viewer('', '1'), role: '1' }), false)
})

test('unusable object identities do not accidentally match', () => {
    const unusable = { toString: () => '[object Object]' }
    assert.equal(canViewPrivateUserFields({ _id: unusable }, viewer(unusable)), false)
})

test('a viewer with a different ID cannot gain access through matching display names', () => {
    const account = { _id: accountId, name: 'Same Name', username: 'same' }
    const principal = { ...viewer(otherId), name: 'Same Name', username: 'same' }

    assert.equal(canViewPrivateUserFields(account, principal), false)
})

test('a missing role does not grant administrative access', () => {
    const principal = { ...viewer(otherId), role: undefined } as unknown as UserPayload
    assert.equal(canViewPrivateUserFields({ _id: accountId }, principal), false)
})
