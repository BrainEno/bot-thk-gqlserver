import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { CommentModel } from '../src/entities/comment'
import CommentResolvers from '../src/resolvers/CommentResolvers'
import { MAX_LEGACY_COMMENT_PAGE_SIZE } from '../src/services/contentPolicy'
import { createRequestLoaders } from '../src/services/requestLoaders'

const withCommentFind = async <T>(find: unknown, run: () => Promise<T>): Promise<T> => {
    const model = CommentModel as unknown as Record<string, unknown>
    const previous = model.find
    model.find = find
    try {
        return await run()
    } finally {
        model.find = previous
    }
}

test('legacy blogComments returns only ordered root comments within the compatibility cap', async () => {
    const calls: unknown[] = []
    const query = {
        select: (selection: string) => {
            calls.push(['select', selection])
            return query
        },
        sort: (sort: Record<string, number>) => {
            calls.push(['sort', sort])
            return query
        },
        limit: (limit: number) => {
            calls.push(['limit', limit])
            return query
        },
        exec: async () => [],
    }
    await withCommentFind((filter: unknown) => {
        calls.push(['find', filter])
        return query
    }, async () => {
        const result = await new CommentResolvers().blogComments('blog-id')
        assert.deepEqual(result, [])
    })
    assert.deepEqual(calls[0], ['find', {
        atBlog: 'blog-id',
        $or: [{ replyTo: { $exists: false } }, { replyTo: null }],
    }])
    assert.deepEqual(calls.find((call) => Array.isArray(call) && call[0] === 'sort'), [
        'sort', { createdAt: 1, _id: 1 },
    ])
    assert.deepEqual(calls.find((call) => Array.isArray(call) && call[0] === 'limit'), [
        'limit', MAX_LEGACY_COMMENT_PAGE_SIZE,
    ])
})

test('legacy replies field limits old embedded reference arrays to the migration page size', async () => {
    const ids = Array.from({ length: MAX_LEGACY_COMMENT_PAGE_SIZE + 25 }, () => new Types.ObjectId())
    let requested: string[] = []
    const loaders = createRequestLoaders({
        commentsByIds: async (batch) => {
            requested = batch.map((id) => id.toString())
            return batch.map((id) => ({
                _id: id,
                content: `comment-${id.toString()}`,
                by: new Types.ObjectId(),
                replies: [],
            }) as never)
        },
    })
    const resolved = await new CommentResolvers().replies(
        { replies: ids } as never,
        { loaders } as never
    )
    assert.equal(resolved.length, MAX_LEGACY_COMMENT_PAGE_SIZE)
    assert.equal(requested.length, MAX_LEGACY_COMMENT_PAGE_SIZE)
    assert.deepEqual(requested, ids.slice(0, MAX_LEGACY_COMMENT_PAGE_SIZE).map((id) => id.toString()))
})

test('a comment without reply references returns an empty list without a repository call', async () => {
    let calls = 0
    const loaders = createRequestLoaders({
        commentsByIds: async () => {
            calls += 1
            return []
        },
    })
    const result = await new CommentResolvers().replies(
        { replies: [] } as never,
        { loaders } as never
    )
    assert.deepEqual(result, [])
    assert.equal(calls, 0)
})

test('legacy reply cap is finite and leaves the new cursor page ceiling available', () => {
    assert.equal(MAX_LEGACY_COMMENT_PAGE_SIZE, 100)
    assert.ok(MAX_LEGACY_COMMENT_PAGE_SIZE > 0)
    assert.ok(MAX_LEGACY_COMMENT_PAGE_SIZE <= 100)
})
