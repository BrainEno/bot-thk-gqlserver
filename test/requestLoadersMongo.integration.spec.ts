import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql, GraphQLList, GraphQLObjectType, GraphQLSchema } from 'graphql'
import mongoose, { Types } from 'mongoose'
import { CategoryModel, ConversationModel, MessageModel, ParticipantModel, TagModel, UserModel } from '../src/models'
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

        const conversationId = new Types.ObjectId('780000000000000000000020')
        const messageIds = [
            new Types.ObjectId('780000000000000000000010'),
            new Types.ObjectId('780000000000000000000011'),
        ]
        const participantIds = [
            new Types.ObjectId('780000000000000000000030'),
            new Types.ObjectId('780000000000000000000031'),
        ]
        await ParticipantModel.collection.insertMany([
            {
                _id: participantIds[0],
                user: userA,
                userId: userA.toString(),
                conversation: conversationId,
                conversationId: conversationId.toString(),
                hasSeenLatestMessage: true,
            },
            {
                _id: participantIds[1],
                user: userB,
                userId: userB.toString(),
                conversation: conversationId,
                conversationId: conversationId.toString(),
                hasSeenLatestMessage: false,
            },
        ])
        await ConversationModel.collection.insertOne({
            _id: conversationId,
            participantUserIds: [userA.toString(), userB.toString()],
            participants: participantIds,
            messages: messageIds,
            latestMessage: messageIds[1],
            latestMessageId: messageIds[1].toString(),
            createdAt: timestamp,
            updatedAt: timestamp,
        })
        await MessageModel.collection.insertMany([
            {
                _id: messageIds[0],
                conversationId: conversationId.toString(),
                sender: userA,
                senderId: userA.toString(),
                body: 'Message from user A',
                createdAt: timestamp,
                updatedAt: timestamp,
            },
            {
                _id: messageIds[1],
                conversationId: conversationId.toString(),
                sender: userB,
                senderId: userB.toString(),
                body: 'Message from user B',
                createdAt: timestamp,
                updatedAt: timestamp,
            },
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
        const messageType = runtimeSchema.getType('Message')
        const conversationType = runtimeSchema.getType('Conversation')
        assert.ok(cardType instanceof GraphQLObjectType)
        assert.ok(fullType instanceof GraphQLObjectType)
        assert.ok(messageType instanceof GraphQLObjectType)
        assert.ok(conversationType instanceof GraphQLObjectType)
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
                messages: {
                    type: new GraphQLList(messageType),
                    resolve: () =>
                        MessageModel.find({ _id: { $in: messageIds } })
                            .sort({ _id: 1 })
                            .exec(),
                },
                conversation: {
                    type: conversationType,
                    resolve: () => ConversationModel.findById(conversationId).exec(),
                },
            },
        })
        const graphResult = await graphql({
            schema: new GraphQLSchema({ query }),
            source: `query {
                cards { title author { _id name username photo profile } tags { name slug } }
                full { author { name } tags { name } categories { name slug } }
                messages { body sender { _id name email } }
                conversation {
                    participants { user { name email } userId hasSeenLatestMessage }
                    messages { body sender { name } }
                    latestMessage { body sender { name } }
                }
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
            messages: [
                {
                    body: 'Message from user A',
                    sender: {
                        _id: userA.toString(),
                        name: 'Loader User A',
                        email: null,
                    },
                },
                {
                    body: 'Message from user B',
                    sender: {
                        _id: userB.toString(),
                        name: 'Loader User B',
                        email: null,
                    },
                },
            ],
            conversation: {
                participants: [
                    { user: { name: 'Loader User A', email: null }, userId: userA.toString(), hasSeenLatestMessage: true },
                    { user: { name: 'Loader User B', email: null }, userId: userB.toString(), hasSeenLatestMessage: false },
                ],
                messages: [
                    { body: 'Message from user A', sender: { name: 'Loader User A' } },
                    { body: 'Message from user B', sender: { name: 'Loader User B' } },
                ],
                latestMessage: { body: 'Message from user B', sender: { name: 'Loader User B' } },
            },
        })

        const conversationQueryResult = await graphql({
            schema: runtimeSchema,
            source: `query {
                conversations {
                    participants {
                        userId
                        user { _id name email }
                        conversation { _id }
                        hasSeenLatestMessage
                    }
                    messages { body sender { name } }
                    latestMessage { body sender { name } }
                }
            }`,
            contextValue: {
                user: { _id: userA },
                loaders: createRequestLoaders(),
            },
        })
        assert.deepEqual(conversationQueryResult.errors, undefined)
        assert.deepEqual(JSON.parse(JSON.stringify(conversationQueryResult.data)), {
            conversations: [
                {
                    participants: [
                        { userId: userA.toString(), user: { _id: userA.toString(), name: 'Loader User A', email: null }, conversation: { _id: conversationId.toString() }, hasSeenLatestMessage: true },
                        { userId: userB.toString(), user: { _id: userB.toString(), name: 'Loader User B', email: null }, conversation: { _id: conversationId.toString() }, hasSeenLatestMessage: false },
                    ],
                    messages: [
                        { body: 'Message from user A', sender: { name: 'Loader User A' } },
                        { body: 'Message from user B', sender: { name: 'Loader User B' } },
                    ],
                    latestMessage: { body: 'Message from user B', sender: { name: 'Loader User B' } },
                },
            ],
        })
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
