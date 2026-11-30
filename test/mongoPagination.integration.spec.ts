import assert from 'node:assert/strict'
import test from 'node:test'
import mongoose, { Types } from 'mongoose'
import BlogResolvers from '../src/resolvers/BlogResolvers'
import CommentResolvers from '../src/resolvers/CommentResolvers'
import ConversationResolvers from '../src/resolvers/ConversationResolvers'
import MessageResolvers from '../src/resolvers/MessageResolvers'
import { AuthenticationError } from '../src/errors/graphqlErrors'
import { BlogModel, ConversationModel, MessageModel } from '../src/models'
import { CommentModel } from '../src/entities/comment'

const mongoUri = process.env.MONGODB_URI
const integrationModels = [BlogModel, CommentModel, ConversationModel, MessageModel]

type IndexedModel = (typeof integrationModels)[number]

const hasIndex = async (
    model: IndexedModel,
    expected: Record<string, number>
): Promise<boolean> => {
    const indexes = await model.collection.listIndexes().toArray()
    const expectedKeys = JSON.stringify(Object.entries(expected))
    return indexes.some((index) => JSON.stringify(Object.entries(index.key)) === expectedKeys)
}

test('MongoDB pagination queries use composite cursors, membership filters, and declared indexes', {
    skip: !mongoUri,
}, async () => {
    assert.ok(mongoUri)
    let stage = 'connect to MongoDB'
    await mongoose.connect(mongoUri, {
        dbName: `bot-thk-pagination-${process.pid}`,
        serverSelectionTimeoutMS: 5_000,
    })

    try {
        stage = 'create and verify pagination indexes'
        await Promise.all(integrationModels.map((model) => model.createIndexes()))
        assert.equal(await hasIndex(BlogModel, { active: 1, createdAt: -1, _id: -1 }), true)
        assert.equal(await hasIndex(CommentModel, { atBlog: 1, createdAt: 1, _id: 1 }), true)
        assert.equal(await hasIndex(CommentModel, { replyTo: 1, createdAt: 1, _id: 1 }), true)
        assert.equal(
            await hasIndex(MessageModel, { conversationId: 1, createdAt: -1, _id: -1 }),
            true
        )
        assert.equal(
            await hasIndex(ConversationModel, {
                participantUserIds: 1,
                createdAt: -1,
                _id: -1,
            }),
            true
        )

        stage = 'execute blog cursor and search queries'
        const timestamp = new Date('2026-01-02T03:04:05.000Z')
        const blogIds = [
            new Types.ObjectId('000000000000000000000001'),
            new Types.ObjectId('000000000000000000000002'),
            new Types.ObjectId('000000000000000000000003'),
            new Types.ObjectId('000000000000000000000004'),
        ]
        const blogId = new Types.ObjectId('100000000000000000000001')
        await BlogModel.collection.insertMany([
            ...blogIds.slice(0, 3).map((_id, index) => ({
                _id,
                title: `Cursor needle ${index + 1}`,
                body: 'A long enough body used by the integration fixture.'.repeat(2),
                description: 'matching fixture',
                author: new Types.ObjectId(),
                active: true,
                createdAt: timestamp,
                updatedAt: timestamp,
            })),
            {
                _id: blogIds[3],
                title: 'Draft must stay hidden',
                body: 'A long enough body used by the integration fixture.'.repeat(2),
                author: new Types.ObjectId(),
                active: false,
                createdAt: timestamp,
                updatedAt: timestamp,
            },
        ])

        const blogResolvers = new BlogResolvers()
        const firstBlogs = await blogResolvers.blogsPage(2)
        assert.deepEqual(firstBlogs.nodes.map((blog) => blog._id.toString()), [
            blogIds[2].toString(),
            blogIds[1].toString(),
        ])
        assert.equal(firstBlogs.pageInfo.hasNextPage, true)
        assert.ok(firstBlogs.pageInfo.endCursor)

        const secondBlogs = await blogResolvers.blogsPage(2, firstBlogs.pageInfo.endCursor)
        assert.deepEqual(secondBlogs.nodes.map((blog) => blog._id.toString()), [
            blogIds[0].toString(),
        ])
        assert.equal(secondBlogs.pageInfo.hasNextPage, false)

        const searchResults = await blogResolvers.searchBlogsPage('needle', 10)
        assert.equal(searchResults.nodes.length, 3)
        assert.equal(searchResults.pageInfo.hasNextPage, false)

        stage = 'execute top-level comment and reply queries'
        const rootCommentId = new Types.ObjectId('200000000000000000000001')
        const replyIds = [
            new Types.ObjectId('200000000000000000000002'),
            new Types.ObjectId('200000000000000000000003'),
        ]
        await CommentModel.collection.insertMany([
            {
                _id: rootCommentId,
                atBlog: blogId,
                by: new Types.ObjectId(),
                content: 'root comment',
                createdAt: timestamp,
                updatedAt: timestamp,
            },
            ...replyIds.map((_id, index) => ({
                _id,
                atBlog: blogId,
                replyTo: rootCommentId,
                by: new Types.ObjectId(),
                content: `reply ${index + 1}`,
                createdAt: new Date(timestamp.getTime() + index + 1),
                updatedAt: timestamp,
            })),
        ])

        const commentResolvers = new CommentResolvers()
        const rootComments = await commentResolvers.blogCommentsPage(blogId.toString(), 10)
        assert.deepEqual(
            rootComments.nodes.map((comment) => comment._id.toString()),
            [rootCommentId.toString()]
        )
        const replies = await commentResolvers.commentRepliesPage(rootCommentId.toString(), 10)
        assert.deepEqual(
            replies.nodes.map((reply) => reply._id.toString()),
            replyIds.map((id) => id.toString())
        )

        stage = 'execute conversation and message membership queries'
        const memberId = new Types.ObjectId('300000000000000000000001')
        const outsiderId = new Types.ObjectId('300000000000000000000002')
        const conversationId = new Types.ObjectId('400000000000000000000001')
        await ConversationModel.collection.insertMany([
            {
                _id: conversationId,
                participantUserIds: [memberId.toString()],
                participants: [],
                messages: [],
                createdAt: timestamp,
                updatedAt: timestamp,
            },
            {
                _id: new Types.ObjectId('400000000000000000000002'),
                participantUserIds: [outsiderId.toString()],
                participants: [],
                messages: [],
                createdAt: new Date(timestamp.getTime() + 1),
                updatedAt: timestamp,
            },
        ])
        await MessageModel.collection.insertMany(
            [1, 2, 3].map((sequence) => ({
                _id: new Types.ObjectId(`50000000000000000000000${sequence}`),
                conversationId: conversationId.toString(),
                sender: memberId,
                senderId: memberId.toString(),
                body: `message ${sequence}`,
                createdAt: new Date(timestamp.getTime() + sequence),
                updatedAt: timestamp,
            }))
        )

        const context = { user: { _id: memberId } } as never
        const messages = await new MessageResolvers().messagesPage(context, conversationId.toString(), 2)
        assert.deepEqual(messages.nodes.map((message) => message.body), ['message 3', 'message 2'])
        assert.equal(messages.pageInfo.hasNextPage, true)
        await assert.rejects(
            new MessageResolvers().messagesPage(
                { user: { _id: outsiderId } } as never,
                conversationId.toString(),
                2
            ),
            AuthenticationError
        )

        const conversations = await new ConversationResolvers().conversationsPage(context, 10)
        assert.deepEqual(
            conversations.nodes.map((conversation) => conversation._id.toString()),
            [conversationId.toString()]
        )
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
                `::error file=test/mongoPagination.integration.spec.ts,title=MongoDB integration failed::${stage}: ${safeMessage}\n`
            )
        }
        throw error
    } finally {
        await mongoose.connection.dropDatabase()
        await mongoose.disconnect()
    }
})
