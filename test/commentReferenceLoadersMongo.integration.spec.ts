import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql } from 'graphql'
import mongoose, { Types } from 'mongoose'
import { BlogModel, UserModel } from '../src/models'
import { CommentModel } from '../src/entities/comment'
import { createRequestLoaders } from '../src/services/requestLoaders'
import { createSchema } from '../src/utils/createSchema'

const mongoUri = process.env.MONGODB_URI

test('comment reply, article, and author references execute through real MongoDB loaders', {
    skip: !mongoUri,
}, async () => {
    assert.ok(mongoUri)
    await mongoose.connect(mongoUri, {
        dbName: `bot-thk-comment-loaders-${process.pid}`,
        serverSelectionTimeoutMS: 5_000,
    })

    let stage = 'seed comment fixtures'
    try {
        const ownerId = new Types.ObjectId('960000000000000000000001')
        const replierId = new Types.ObjectId('960000000000000000000002')
        const blogId = new Types.ObjectId('970000000000000000000001')
        const parentId = new Types.ObjectId('980000000000000000000001')
        const replyIds = [
            new Types.ObjectId('980000000000000000000002'),
            new Types.ObjectId('980000000000000000000003'),
        ]
        const timestamp = new Date('2026-06-07T08:09:10.000Z')

        await Promise.all([
            UserModel.collection.insertMany([
                {
                    _id: ownerId,
                    username: 'mongo-comment-owner',
                    name: 'Mongo Comment Owner',
                    email: 'owner-private@example.test',
                    profile: 'https://example.test/mongo-owner',
                    photo: 'https://example.test/mongo-owner.png',
                    role: '0',
                    hashed_password: 'private-hash',
                    salt: 'private-salt',
                    createdAt: timestamp,
                    updatedAt: timestamp,
                },
                {
                    _id: replierId,
                    username: 'mongo-comment-replier',
                    name: 'Mongo Comment Replier',
                    email: 'replier-private@example.test',
                    profile: 'https://example.test/mongo-replier',
                    photo: 'https://example.test/mongo-replier.png',
                    role: '0',
                    hashed_password: 'private-hash',
                    salt: 'private-salt',
                    createdAt: timestamp,
                    updatedAt: timestamp,
                },
            ]),
            BlogModel.collection.insertOne({
                _id: blogId,
                title: 'Loader-backed article',
                slug: 'loader-backed-article',
                description: 'public fixture',
                body: 'A sufficiently long body for a Mongo-backed comment reference fixture.'.padEnd(80, '.'),
                active: true,
                author: ownerId,
                comments: [parentId],
                createdAt: timestamp,
                updatedAt: timestamp,
            }),
        ])

        await CommentModel.collection.insertMany([
            {
                _id: parentId,
                content: 'Mongo parent comment',
                by: ownerId,
                atBlog: blogId,
                replies: replyIds,
                createdAt: timestamp,
                updatedAt: timestamp,
            },
            {
                _id: replyIds[0],
                content: 'Mongo first reply',
                by: replierId,
                replyTo: parentId,
                replies: [],
                createdAt: new Date(timestamp.getTime() + 1_000),
                updatedAt: timestamp,
            },
            {
                _id: replyIds[1],
                content: 'Mongo second reply',
                by: ownerId,
                replyTo: parentId,
                replies: [],
                createdAt: new Date(timestamp.getTime() + 2_000),
                updatedAt: timestamp,
            },
        ])

        const schema = createSchema()
        stage = 'execute nested comment and reference fields'
        const result = await graphql({
            schema,
            source: `query {
                blogComments(blogId: "${blogId.toString()}") {
                    content
                    by { _id name email role }
                    atBlog { _id title }
                    replyTo { content }
                    replies {
                        content
                        by { name }
                        atBlog { title }
                        replyTo { content }
                    }
                }
            }`,
            contextValue: { user: null, loaders: createRequestLoaders() },
        })

        assert.deepEqual(result.errors, undefined)
        assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
            blogComments: [
                {
                    content: 'Mongo parent comment',
                    by: {
                        _id: ownerId.toString(),
                        name: 'Mongo Comment Owner',
                        email: null,
                        role: null,
                    },
                    atBlog: { _id: blogId.toString(), title: 'Loader-backed article' },
                    replyTo: null,
                    replies: [
                        {
                            content: 'Mongo first reply',
                            by: { name: 'Mongo Comment Replier' },
                            atBlog: null,
                            replyTo: { content: 'Mongo parent comment' },
                        },
                        {
                            content: 'Mongo second reply',
                            by: { name: 'Mongo Comment Owner' },
                            atBlog: null,
                            replyTo: { content: 'Mongo parent comment' },
                        },
                    ],
                },
            ],
        })

        stage = 'verify unauthorized comment deletion is denied'
        const unauthorizedDelete = await graphql({
            schema,
            source: `mutation {
                deleteComment(commentId: "${parentId.toString()}")
            }`,
            contextValue: {
                user: { _id: replierId },
                loaders: createRequestLoaders(),
            },
        })
        assert.ok(
            unauthorizedDelete.errors?.some((error) => error.message === 'Access denied'),
            `Unexpected unauthorized delete result: ${JSON.stringify({
                errors: unauthorizedDelete.errors?.map((error) => error.message),
                data: unauthorizedDelete.data,
            })}`
        )

        stage = 'verify author projection excludes private fields'
        const projectedUsers = await UserModel.find({ _id: { $in: [ownerId, replierId] } })
            .select('_id name username photo profile')
            .exec()
        assert.equal(projectedUsers.length, 2)
        for (const projectedUser of projectedUsers) {
            assert.equal(projectedUser.email, undefined)
            assert.equal(projectedUser.hashed_password, undefined)
            assert.equal(projectedUser.salt, undefined)
        }
    } catch (error) {
        if (process.env.GITHUB_ACTIONS === 'true') {
            const message = error instanceof Error ? error.message : 'Unknown failure'
            const safeMessage = message
                .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://[redacted]')
                .slice(0, 500)
                .replace(/%/g, '%25')
                .replace(/\r/g, '%0D')
                .replace(/\n/g, '%0A')
            process.stdout.write(
                `::error file=test/commentReferenceLoadersMongo.integration.spec.ts,title=Comment reference integration failed::${stage}: ${safeMessage}\n`
            )
        }
        throw error
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
