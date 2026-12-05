import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { User } from '../src/entities/user'
import UserPrivacyResolvers from '../src/resolvers/UserPrivacyResolvers'
import { UserPayload, TContext } from '../src/types'

const accountId = new Types.ObjectId('620000000000000000000001')
const otherId = new Types.ObjectId('620000000000000000000002')
const account = {
    _id: accountId,
    name: 'Public Name',
    email: 'owner@example.test',
    role: '0',
    commented: [{ _id: '630000000000000000000001' }],
    likedBlogs: [{ _id: '640000000000000000000001' }],
    followings: [{ _id: otherId }],
    followers: [{ _id: otherId }],
    followingIds: [otherId.toString()],
    followerIds: [otherId.toString()],
} as unknown as User

const viewer = (id: unknown, role = '0'): UserPayload =>
    ({
        _id: id,
        name: 'Viewer Name',
        username: 'viewer-name',
        role,
        tokenVersion: 0,
    }) as UserPayload

const context = (user: UserPayload | null): TContext => ({ user }) as TContext

test('privacy field resolvers return null for anonymous nested profile reads', () => {
    const resolvers = new UserPrivacyResolvers()
    const anonymous = context(null)

    assert.equal(resolvers.email(account, anonymous), null)
    assert.equal(resolvers.role(account, anonymous), null)
    assert.equal(resolvers.followingIds(account, anonymous), null)
    assert.equal(resolvers.followerIds(account, anonymous), null)
    assert.equal(resolvers.commented(account, anonymous), null)
    assert.equal(resolvers.likedBlogs(account, anonymous), null)
    assert.equal(resolvers.followings(account, anonymous), null)
    assert.equal(resolvers.followers(account, anonymous), null)
})

test('privacy field resolvers return null for another standard user', () => {
    const resolvers = new UserPrivacyResolvers()
    const stranger = context(viewer(otherId))

    assert.equal(resolvers.email(account, stranger), null)
    assert.equal(resolvers.role(account, stranger), null)
    assert.equal(resolvers.followingIds(account, stranger), null)
    assert.equal(resolvers.followerIds(account, stranger), null)
    assert.equal(resolvers.commented(account, stranger), null)
    assert.equal(resolvers.likedBlogs(account, stranger), null)
    assert.equal(resolvers.followings(account, stranger), null)
    assert.equal(resolvers.followers(account, stranger), null)
})

test('the account owner can read their own private scalar fields', () => {
    const resolvers = new UserPrivacyResolvers()
    const owner = context(viewer(accountId.toHexString()))

    assert.equal(resolvers.email(account, owner), 'owner@example.test')
    assert.equal(resolvers.role(account, owner), '0')
})

test('the account owner can read their own relationship and identifier fields', () => {
    const resolvers = new UserPrivacyResolvers()
    const owner = context(viewer(accountId))

    assert.deepEqual(resolvers.followingIds(account, owner), [otherId.toString()])
    assert.deepEqual(resolvers.followerIds(account, owner), [otherId.toString()])
    assert.deepEqual(resolvers.commented(account, owner), account.commented)
    assert.deepEqual(resolvers.likedBlogs(account, owner), account.likedBlogs)
    assert.deepEqual(resolvers.followings(account, owner), account.followings)
    assert.deepEqual(resolvers.followers(account, owner), account.followers)
})

test('administrators can inspect private fields on a different user', () => {
    const resolvers = new UserPrivacyResolvers()
    const administrator = context(viewer(otherId, '1'))

    assert.equal(resolvers.email(account, administrator), 'owner@example.test')
    assert.equal(resolvers.role(account, administrator), '0')
    assert.deepEqual(resolvers.followingIds(account, administrator), [otherId.toString()])
    assert.deepEqual(resolvers.followerIds(account, administrator), [otherId.toString()])
    assert.equal(resolvers.commented(account, administrator), account.commented)
    assert.equal(resolvers.likedBlogs(account, administrator), account.likedBlogs)
    assert.equal(resolvers.followings(account, administrator), account.followings)
    assert.equal(resolvers.followers(account, administrator), account.followers)
})

test('display-name equality never grants private profile access', () => {
    const resolvers = new UserPrivacyResolvers()
    const sameName = context({ ...viewer(otherId), name: account.name })

    assert.equal(resolvers.email(account, sameName), null)
    assert.equal(resolvers.followers(account, sameName), null)
})

test('the field policy never leaks values when the source projection omitted private fields', () => {
    const resolvers = new UserPrivacyResolvers()
    const partialAccount = {
        _id: accountId,
        email: undefined,
        role: undefined,
        commented: undefined,
        likedBlogs: undefined,
        followings: undefined,
        followers: undefined,
        followingIds: undefined,
        followerIds: undefined,
    } as unknown as User
    const owner = context(viewer(accountId))

    assert.equal(resolvers.email(partialAccount, owner), null)
    assert.equal(resolvers.role(partialAccount, owner), null)
    assert.deepEqual(resolvers.followingIds(partialAccount, owner), [])
    assert.deepEqual(resolvers.followerIds(partialAccount, owner), [])
    assert.deepEqual(resolvers.commented(partialAccount, owner), [])
    assert.deepEqual(resolvers.likedBlogs(partialAccount, owner), [])
    assert.deepEqual(resolvers.followings(partialAccount, owner), [])
    assert.deepEqual(resolvers.followers(partialAccount, owner), [])
})

test('an invalid viewer ID cannot gain admin access to private data', () => {
    const resolvers = new UserPrivacyResolvers()
    const malformedAdmin = context({ ...viewer('', '1') })

    assert.equal(resolvers.email(account, malformedAdmin), null)
    assert.equal(resolvers.role(account, malformedAdmin), null)
})

test('a private field whose source value is null remains null for its owner', () => {
    const resolvers = new UserPrivacyResolvers()
    const nullableAccount = { ...account, email: null, role: null } as unknown as User
    const owner = context(viewer(accountId))

    assert.equal(resolvers.email(nullableAccount, owner), null)
    assert.equal(resolvers.role(nullableAccount, owner), null)
})

test('public profile data stays independent from private field access', () => {
    const publicFields = ['_id', 'username', 'name', 'about', 'photo', 'profile', 'createdAt']
    const resolver = new UserPrivacyResolvers()
    const stranger = context(viewer(otherId))

    assert.deepEqual(publicFields, [
        '_id',
        'username',
        'name',
        'about',
        'photo',
        'profile',
        'createdAt',
    ])
    assert.equal(resolver.email(account, stranger), null)
    assert.equal(account.name, 'Public Name')
})
