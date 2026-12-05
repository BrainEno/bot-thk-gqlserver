import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { GraphQLObjectType } from 'graphql'
import type { GraphQLResolveInfo, GraphQLSchema } from 'graphql'
import { createSchema } from '../src/utils/createSchema'
import { User } from '../src/entities/user'
import { USER_PRIVATE_FIELDS } from '../src/services/userFieldAccess'
import { UserPayload } from '../src/types'

const accountId = new Types.ObjectId('650000000000000000000001')
const otherId = new Types.ObjectId('650000000000000000000002')
const account = {
    _id: accountId,
    email: 'owner@example.test',
    role: '0',
    commented: [{ _id: '660000000000000000000001' }],
    likedBlogs: [{ _id: '670000000000000000000001' }],
    followings: [{ _id: otherId }],
    followers: [{ _id: otherId }],
    followingIds: [otherId.toString()],
    followerIds: [otherId.toString()],
} as unknown as User

const viewer = (id: unknown, role = '0'): UserPayload =>
    ({ _id: id, role, username: 'viewer', name: 'Viewer', tokenVersion: 0 }) as UserPayload

const getObjectFields = (schema: GraphQLSchema, typeName: string) => {
    const type = schema.getType(typeName)
    assert.ok(type instanceof GraphQLObjectType, `${typeName} must be an object type`)
    return type.getFields()
}

type UserFieldResolver = (
    source: unknown,
    args: Record<string, unknown>,
    context: { user: UserPayload | null },
    info: GraphQLResolveInfo
) => unknown

const resolveField = async (
    resolve: UserFieldResolver,
    principal: UserPayload | null
): Promise<unknown> => resolve(account, {}, { user: principal }, {} as GraphQLResolveInfo)

test('user-private field names remain in the schema but are nullable for public profiles', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const fields = getObjectFields(schema, 'User')

    for (const name of USER_PRIVATE_FIELDS) {
        assert.ok(fields[name], `User.${name} must remain queryable for compatibility`)
        assert.equal(
            fields[name].type.toString().endsWith('!'),
            false,
            `User.${name} must be nullable when the viewer lacks access`
        )
        assert.equal(typeof fields[name].resolve, 'function')
    }
})

test('every private User field resolver denies anonymous and unrelated viewer access', async () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const fields = getObjectFields(schema, 'User')

    for (const name of USER_PRIVATE_FIELDS) {
        const result = await resolveField(
            fields[name].resolve as UserFieldResolver,
            viewer(otherId)
        )
        assert.equal(result, null, `User.${name} should be private to other accounts`)
        const anonymous = await resolveField(fields[name].resolve as UserFieldResolver, null)
        assert.equal(anonymous, null, `User.${name} should not be visible anonymously`)
    }
})

test('every private User field is backed by an explicit resolver', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const fields = getObjectFields(schema, 'User')

    for (const name of USER_PRIVATE_FIELDS) {
        assert.equal(typeof fields[name].resolve, 'function', `User.${name} must use its access policy`)
    }
})

test('private field schema types preserve value and list-item compatibility', () => {
    process.env.NODE_ENV = 'test'
    const fields = getObjectFields(createSchema(), 'User')
    const expectedTypes: Record<string, string> = {
        email: 'String',
        role: 'String',
        commented: '[Comment!]',
        likedBlogs: '[Blog!]',
        followings: '[User!]',
        followers: '[User!]',
        followingIds: '[String!]',
        followerIds: '[String!]',
    }

    for (const name of USER_PRIVATE_FIELDS) {
        assert.equal(
            fields[name].type.toString(),
            expectedTypes[name],
            `User.${name} stays nullable only at the field boundary`
        )
    }
})

test('the public user DTO does not acquire any protected User entity field', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const publicFields = getObjectFields(schema, 'UserInfoResponse')

    for (const name of USER_PRIVATE_FIELDS) {
        assert.equal(publicFields[name], undefined)
    }
    assert.deepEqual(Object.keys(publicFields).sort(), [
        '_id',
        'about',
        'createdAt',
        'name',
        'photo',
        'username',
    ])
})

test('nested public-user DTO remains an explicit allowlist with no account internals', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const publicFields = getObjectFields(schema, 'PopulatedUser')

    for (const name of USER_PRIVATE_FIELDS) {
        assert.equal(publicFields[name], undefined)
    }
    assert.deepEqual(Object.keys(publicFields).sort(), [
        '_id',
        'name',
        'photo',
        'profile',
        'username',
    ])
})

test('the stable public profile fields retain their previous nullability contract', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const fields = getObjectFields(schema, 'User')

    for (const name of ['_id', 'username', 'name', 'profile', 'photo', 'createdAt']) {
        assert.equal(fields[name].type.toString().endsWith('!'), true)
    }
    assert.equal(fields.about.type.toString(), 'String')
})
