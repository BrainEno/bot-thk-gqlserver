import assert from 'node:assert/strict'
import test from 'node:test'
import {
    graphql,
    GraphQLObjectType,
    GraphQLSchema,
} from 'graphql'
import { Types } from 'mongoose'
import { User } from '../src/entities/user'
import { UserModel } from '../src/models'
import { USER_PRIVATE_FIELDS } from '../src/services/userFieldAccess'
import { UserPayload } from '../src/types'
import { createSchema } from '../src/utils/createSchema'

let runtimeSchema: GraphQLSchema | undefined

const getRuntimeSchema = (): GraphQLSchema => {
    runtimeSchema ??= createSchema()
    return runtimeSchema
}

const ownerId = new Types.ObjectId('6b0000000000000000000001')
const otherId = new Types.ObjectId('6b0000000000000000000002')
const account = {
    _id: ownerId,
    username: 'privacy-owner',
    name: 'Privacy Owner',
    email: 'private@example.test',
    profile: 'https://example.test/u/privacy-owner',
    role: '0',
    photo: 'https://example.test/photo.png',
    about: 'public biography',
    commented: [{ _id: new Types.ObjectId('6c0000000000000000000001') }],
    likedBlogs: [{ _id: new Types.ObjectId('6d0000000000000000000001') }],
    followings: [{ _id: otherId }],
    followers: [{ _id: otherId }],
    followingIds: [otherId.toString()],
    followerIds: [otherId.toString()],
    createdAt: new Date('2026-03-04T05:06:07.000Z'),
} as unknown as User

const buildFixtureSchema = (): GraphQLSchema => {
    const userType = getRuntimeSchema().getType('User')
    assert.ok(userType instanceof GraphQLObjectType)

    const query = new GraphQLObjectType({
        name: 'UserPrivacyFixtureQuery',
        fields: {
            direct: { type: userType, resolve: () => account },
            articleAuthor: { type: userType, resolve: () => account },
            commentAuthor: { type: userType, resolve: () => account },
            messageSender: { type: userType, resolve: () => account },
            conversationParticipant: { type: userType, resolve: () => account },
        },
    })
    return new GraphQLSchema({ query })
}

const contextFor = (id: unknown, role = '0') => ({
    user: {
        _id: id as UserPayload['_id'],
        name: 'Viewer',
        username: 'viewer',
        role,
        tokenVersion: 0,
    } satisfies UserPayload,
})

test('private fields are masked at direct and nested User object boundaries', async () => {
    process.env.NODE_ENV = 'test'
    const schema = buildFixtureSchema()
    const query = `query {
        direct { name email role commented { _id } likedBlogs { _id } followings { _id } followers { _id } followingIds followerIds }
        articleAuthor { email role commented { _id } likedBlogs { _id } followings { _id } followers { _id } followingIds followerIds }
        commentAuthor { email role commented { _id } likedBlogs { _id } followings { _id } followers { _id } followingIds followerIds }
        messageSender { email role commented { _id } likedBlogs { _id } followings { _id } followers { _id } followingIds followerIds }
        conversationParticipant { email role commented { _id } likedBlogs { _id } followings { _id } followers { _id } followingIds followerIds }
    }`
    const result = await graphql({
        schema,
        source: query,
        contextValue: contextFor(otherId),
    })

    assert.deepEqual(result.errors, undefined)
    assert.ok(result.data)
    const response = result.data as Record<string, Record<string, unknown>>
    assert.equal(response.direct.name, 'Privacy Owner')
    for (const path of [
        'direct',
        'articleAuthor',
        'commentAuthor',
        'messageSender',
        'conversationParticipant',
    ]) {
        assert.equal(response[path].email, null, `${path}.email should not leak`)
        assert.equal(response[path].role, null, `${path}.role should not leak`)
        assert.equal(response[path].followingIds, null, `${path}.followingIds should not leak`)
        assert.equal(response[path].followerIds, null, `${path}.followerIds should not leak`)
        for (const field of ['commented', 'likedBlogs', 'followings', 'followers']) {
            assert.equal(response[path][field], null, `${path}.${field} should not leak`)
        }
    }
})

test('private fields work when TypeGraphQL converts a Mongoose document to User', async () => {
    process.env.NODE_ENV = 'test'
    const accountDocument = new UserModel({
        _id: ownerId,
        username: 'privacy-owner',
        name: 'Privacy Owner',
        email: 'private@example.test',
        profile: 'https://example.test/u/privacy-owner',
        role: '0',
        followingIds: [otherId.toString()],
        followerIds: [otherId.toString()],
    })
    const userType = getRuntimeSchema().getType('User')
    assert.ok(userType instanceof GraphQLObjectType)
    const schema = new GraphQLSchema({
        query: new GraphQLObjectType({
            name: 'MongooseUserPrivacyFixtureQuery',
            fields: {
                mongoDocument: { type: userType, resolve: () => accountDocument },
            },
        }),
    })
    const query = 'query { mongoDocument { email role followingIds followerIds } }'

    const ownerResult = await graphql({
        schema,
        source: query,
        contextValue: contextFor(ownerId),
    })
    assert.deepEqual(ownerResult.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(ownerResult.data)), {
        mongoDocument: {
            email: 'private@example.test',
            role: '0',
            followingIds: [otherId.toString()],
            followerIds: [otherId.toString()],
        },
    })

    const publicResult = await graphql({
        schema,
        source: query,
        contextValue: contextFor(otherId),
    })
    assert.deepEqual(publicResult.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(publicResult.data)), {
        mongoDocument: {
            email: null,
            role: null,
            followingIds: null,
            followerIds: null,
        },
    })
})

test('all entity relationship arrays are nullable and masked on public nested Users', async () => {
    process.env.NODE_ENV = 'test'
    const schema = buildFixtureSchema()
    const relationshipSelection = `commented { _id } likedBlogs { _id }
        followings { _id } followers { _id }`
    const result = await graphql({
        schema,
        source: `query { articleAuthor { ${relationshipSelection} } }`,
        contextValue: contextFor(otherId),
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        articleAuthor: {
            commented: null,
            likedBlogs: null,
            followings: null,
            followers: null,
        },
    })
})

test('all access-controlled field names have executable schema resolvers', () => {
    process.env.NODE_ENV = 'test'
    const schema = getRuntimeSchema()
    const userType = schema.getType('User')
    assert.ok(userType instanceof GraphQLObjectType)
    const fields = userType.getFields()

    for (const field of USER_PRIVATE_FIELDS) {
        assert.equal(typeof fields[field].resolve, 'function')
        assert.equal(fields[field].type.toString().endsWith('!'), false)
    }
})
