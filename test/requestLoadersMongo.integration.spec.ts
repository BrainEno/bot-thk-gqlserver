import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql, GraphQLList, GraphQLObjectType, GraphQLSchema } from 'graphql'
import mongoose, { Types } from 'mongoose'
import { CategoryModel, TagModel, UserModel } from '../src/models'
import { createSchema } from '../src/utils/createSchema'
import { createRequestLoaders } from '../src/services/requestLoaders'

const mongoUri = process.env.MONGODB_URI

test('request loaders batch real MongoDB lookups with safe projections and stable key order', {
    skip: !mongoUri,
}, async () => {
    assert.ok(mongoUri)
    await mongoose.connect(mongoUri, {
        dbName: `bot-thk-request-loaders-${process.pid}`,
        serverSelectionTimeoutMS: 5_000,
    })

    try {
        const userA = new Types.ObjectId('750000000000000000000001')
        const userB = new Types.ObjectId('750000000000000000000002')
        const tagA = new Types.ObjectId('760000000000000000000001')
        const tagB = new Types.ObjectId('760000000000000000000002')
        const categoryId = new Types.ObjectId('770000000000000000000001')
        const timestamp = new Date('2026-05-06T07:08:09.000Z')

        await Promise.all([
            UserModel.collection.insertMany([
                {
                    _id: userA,
                    username: 'loader-user-a',
                    name: 'Loader User A',
                    email: 'private-a@example.test',
                    profile: 'https://example.test/a',
                    photo: 'https://example.test/a.png',
                    role: '0',
                    hashed_password: 'not-a-real-hash',
                    salt: 'not-a-real-salt',
                    createdAt: timestamp,
                    updatedAt: timestamp,
                },
                {
                    _id: userB,
                    username: 'loader-user-b',
                    name: 'Loader User B',
                    email: 'private-b@example.test',
                    profile: 'https://example.test/b',
                    photo: 'https://example.test/b.png',
                    role: '0',
                    hashed_password: 'not-a-real-hash',
                    salt: 'not-a-real-salt',
                    createdAt: timestamp,
                    updatedAt: timestamp,
                },
            ]),
            TagModel.collection.insertMany([
                { _id: tagA, name: 'Loader Tag A', slug: 'loader-tag-a' },
                { _id: tagB, name: 'Loader Tag B', slug: 'loader-tag-b' },
            ]),
            CategoryModel.collection.insertOne({
                _id: categoryId,
                name: 'Loader Category',
                slug: 'loader-category',
            }),
        ])

        const loaders = createRequestLoaders()
        const [users, tags, categories] = await Promise.all([
            loaders.users.loadMany([userB.toString(), userA.toString()]),
            loaders.tags.loadMany([tagA.toString(), tagB.toString()]),
            loaders.categories.loadMany([categoryId.toString()]),
        ])

        assert.deepEqual(users.map((entry) => entry instanceof Error ? entry : entry?.name), [
            'Loader User B',
            'Loader User A',
        ])
        assert.deepEqual(tags.map((entry) => entry instanceof Error ? entry : entry?.name), [
            'Loader Tag A',
            'Loader Tag B',
        ])
        assert.deepEqual(
            categories.map((entry) => entry instanceof Error ? entry : entry?.name),
            ['Loader Category']
        )

        const loadedUser = users[0]
        assert.ok(loadedUser && !(loadedUser instanceof Error))
        assert.equal(loadedUser.email, undefined)
        assert.equal(loadedUser.hashed_password, undefined)
        assert.equal(loadedUser.salt, undefined)

        process.env.NODE_ENV = 'test'
        const runtimeSchema = createSchema()
        const cardType = runtimeSchema.getType('PopulatedCardBlog')
        const fullType = runtimeSchema.getType('PopulatedBlog')
        assert.ok(cardType instanceof GraphQLObjectType)
        assert.ok(fullType instanceof GraphQLObjectType)
        const query = new GraphQLObjectType({
            name: 'MongoLoaderFixtureQuery',
            fields: {
                cards: {
                    type: new GraphQLList(cardType),
                    resolve: () => [
                        {
                            _id: 'mongo-card-a',
                            title: 'Mongo card',
                            slug: 'mongo-card',
                            author: userA,
                            tags: [tagB, tagA],
                        },
                        {
                            _id: 'mongo-card-b',
                            title: 'Mongo card B',
                            slug: 'mongo-card-b',
                            author: userB,
                            tags: [tagA],
                        },
                    ],
                },
                full: {
                    type: fullType,
                    resolve: () => ({
                        _id: 'mongo-full',
                        title: 'Mongo full',
                        slug: 'mongo-full',
                        description: 'description',
                        body: 'body',
                        mtitle: 'title',
                        author: userA,
                        tags: [tagA],
                        categories: [categoryId],
                    }),
                },
            },
        })
        const graphResult = await graphql({
            schema: new GraphQLSchema({ query }),
            source: `query {
                cards { title author { _id name username photo profile } tags { name slug } }
                full { author { name } tags { name } categories { name slug } }
            }`,
            contextValue: { user: null, loaders: createRequestLoaders() },
        })
        assert.deepEqual(graphResult.errors, undefined)
        assert.deepEqual(JSON.parse(JSON.stringify(graphResult.data)), {
            cards: [
                {
                    title: 'Mongo card',
                    author: {
                        _id: userA.toString(),
                        name: 'Loader User A',
                        username: 'loader-user-a',
                        photo: 'https://example.test/a.png',
                        profile: 'https://example.test/a',
                    },
                    tags: [
                        { name: 'Loader Tag B', slug: 'loader-tag-b' },
                        { name: 'Loader Tag A', slug: 'loader-tag-a' },
                    ],
                },
                {
                    title: 'Mongo card B',
                    author: {
                        _id: userB.toString(),
                        name: 'Loader User B',
                        username: 'loader-user-b',
                        photo: 'https://example.test/b.png',
                        profile: 'https://example.test/b',
                    },
                    tags: [{ name: 'Loader Tag A', slug: 'loader-tag-a' }],
                },
            ],
            full: {
                author: { name: 'Loader User A' },
                tags: [{ name: 'Loader Tag A' }],
                categories: [{ name: 'Loader Category', slug: 'loader-category' }],
            },
        })
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
