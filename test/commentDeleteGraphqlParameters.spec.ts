import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql } from 'graphql'
import { Types } from 'mongoose'
import { CommentModel } from '../src/entities/comment'
import { createRequestLoaders } from '../src/services/requestLoaders'
import { createSchema } from '../src/utils/createSchema'

test('deleteComment receives its GraphQL argument and context in their declared parameters', async () => {
    const commentId = new Types.ObjectId('990000000000000000000001')
    const authorId = new Types.ObjectId('990000000000000000000002')
    const otherUserId = new Types.ObjectId('990000000000000000000003')
    const model = CommentModel as unknown as {
        findById: (id: unknown) => {
            select: () => {
                exec: () => Promise<{
                    _id: Types.ObjectId
                    by: Types.ObjectId
                    atBlog: Types.ObjectId
                }>
            }
        }
    }
    const originalFindById = model.findById
    let receivedId: unknown
    model.findById = (id) => {
        receivedId = id
        return {
            select: () => ({
                exec: async () => ({
                    _id: commentId,
                    by: authorId,
                    atBlog: new Types.ObjectId('990000000000000000000004'),
                }),
            }),
        }
    }

    try {
        const result = await graphql({
            schema: createSchema(),
            source: `mutation { deleteComment(commentId: "${commentId.toString()}") }`,
            contextValue: {
                user: { _id: otherUserId },
                loaders: createRequestLoaders(),
            },
        })

        assert.equal(receivedId, commentId.toString())
        assert.deepEqual(result.errors?.map((error) => error.message), ['Access denied'])
    } finally {
        model.findById = originalFindById
    }
})
