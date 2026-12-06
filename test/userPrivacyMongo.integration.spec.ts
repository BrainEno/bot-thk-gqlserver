import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql } from 'graphql'
import mongoose, { Types } from 'mongoose'
import { createSchema } from '../src/utils/createSchema'
import { CommentModel } from '../src/entities/comment'
import { UserModel } from '../src/models'
import { UserPayload } from '../src/types'
import { createRequestLoaders } from '../src/services/requestLoaders'

const mongoUri = process.env.MONGODB_URI

test('Mongo-backed GraphQL user fields mask nested private values and preserve owner access', {
    skip: !mongoUri,
}, async () => {
    assert.ok(mongoUri)
    await mongoose.connect(mongoUri, {
        dbName: `bot-thk-user-privacy-${process.pid}`,
        serverSelectionTimeoutMS: 5_000,
    })
    let stage = 'seed privacy fixtures'

    try {
        const ownerId = new Types.ObjectId('680000000000000000000001')
        const otherUserId = new Types.ObjectId('680000000000000000000002')
        const blogId = new Types.ObjectId('690000000000000000000001')
        const commentId = new Types.ObjectId('6a0000000000000000000001')
        const createdAt = new Date('2026-02-03T04:05:06.000Z')
        await UserModel.collection.insertOne({
            _id: ownerId,
            username: 'privacy-owner',
            name: 'Privacy Owner',
            email: 'private-owner@example.test',
            profile: 'https://example.test/profiles/privacy-owner',
            hashed_password: 'not-a-real-password-hash',
            salt: 'not-a-real-salt',
            role: '0',
            photo: 'https://example.test/photo.png',
            about: 'public fixture',
            commented: [],
            likedBlogs: [],
            followings: [],
            followers: [],
            followingIds: [otherUserId.toString()],
            followerIds: [otherUserId.toString()],
            tokenVersion: 4,
            createdAt,
            updatedAt: createdAt,
        })
        await CommentModel.collection.insertOne({
            _id: commentId,
            atBlog: blogId,
            by: ownerId,
            content: 'public comment fixture',
            replyTo: null,
            replies: [],
            createdAt,
            updatedAt: createdAt,
        })

        const schema = createSchema()
        const publicContext = {
            loaders: createRequestLoaders(),
            user: {
                _id: otherUserId,
                name: 'Another User',
                username: 'another-user',
                role: '0',
                tokenVersion: 0,
            } satisfies UserPayload,
        }
        const commentsQuery = `query {
            blogComments(blogId: "${blogId.toString()}") {
                content
                by {
                    _id
                    name
                    email
                    role
                    commented { _id }
                    likedBlogs { _id }
                    followings { _id }
                    followers { _id }
                    followingIds
                    followerIds
                }
            }
        }`

        stage = 'execute a nested public comment-author projection'
        const publicResult = await graphql({
            schema,
            source: commentsQuery,
            contextValue: publicContext,
        })
        assert.deepEqual(publicResult.errors, undefined)
        const commentRows = publicResult.data?.blogComments as Array<{
            content: string
            by: Record<string, unknown>
        }> | undefined
        assert.equal(commentRows?.length, 1)
        const publicAuthor = commentRows?.[0]?.by
        assert.equal(publicAuthor?.name, 'Privacy Owner')
        for (const field of [
            'email',
            'role',
            'commented',
            'likedBlogs',
            'followings',
            'followers',
            'followingIds',
            'followerIds',
        ]) {
            assert.equal(publicAuthor?.[field], null, `nested User.${field} must be masked`)
        }

        stage = 'execute the authenticated current-account projection'
        const ownerContext = {
            loaders: createRequestLoaders(),
            user: {
                _id: ownerId,
                name: 'Privacy Owner',
                username: 'privacy-owner',
                role: '0',
                tokenVersion: 4,
            } satisfies UserPayload,
        }
        const ownerResult = await graphql({
            schema,
            source: `query {
                currentUser {
                    email
                    role
                    followingIds
                    followerIds
                }
            }`,
            contextValue: ownerContext,
        })
        assert.deepEqual(ownerResult.errors, undefined)
        assert.deepEqual(JSON.parse(JSON.stringify(ownerResult.data?.currentUser)), {
            email: 'private-owner@example.test',
            role: '0',
            followingIds: [otherUserId.toString()],
            followerIds: [otherUserId.toString()],
        })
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
                `::error file=test/userPrivacyMongo.integration.spec.ts,title=User privacy integration failed::${stage}: ${safeMessage}\n`
            )
        }
        throw error
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
