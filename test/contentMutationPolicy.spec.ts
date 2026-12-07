import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { graphql } from 'graphql'
import { AuditEventModel } from '../src/entities/auditEvent'
import { CommentModel } from '../src/entities/comment'
import { BlogModel, CategoryModel, TagModel } from '../src/models'
import { createRequestLoaders } from '../src/services/requestLoaders'
import { createSchema } from '../src/utils/createSchema'
import TagResolvers from '../src/resolvers/TagResolvers'
import CatResolvers from '../src/resolvers/CatResolvers'
import CommentResolvers from '../src/resolvers/CommentResolvers'

const withModelOverrides = async <T>(
    model: object,
    replacements: Record<string, unknown>,
    run: () => Promise<T>
): Promise<T> => {
    const mutable = model as Record<string, unknown>
    const originals = new Map<string, unknown>()
    for (const [key, replacement] of Object.entries(replacements)) {
        originals.set(key, mutable[key])
        mutable[key] = replacement
    }
    try {
        return await run()
    } finally {
        for (const [key, original] of originals) mutable[key] = original
    }
}

const admin = { _id: '780000000000000000000001', role: '1', name: 'Admin', username: 'admin' }
const ordinary = { _id: '780000000000000000000002', role: '0', name: 'Reader', username: 'reader' }
const contextFor = (user: typeof admin | null) => ({
    user,
    requestId: 'taxonomy-policy-test',
    loaders: createRequestLoaders(),
})

test('new taxonomy writes are denied to anonymous and ordinary viewers', async () => {
    let queries = 0
    await withModelOverrides(TagModel, {
        findOne: async () => { queries += 1; return null },
    }, async () => {
        for (const user of [null, ordinary]) {
            const result = await graphql({
                schema: createSchema(),
                source: 'mutation { newTag(tagName: "test") }',
                contextValue: contextFor(user),
            })
            assert.ok(result.errors?.length)
        }
    })
    assert.equal(queries, 0)
})

test('administrator can create a normalized tag with an unoccupied slug', async () => {
    const calls: unknown[] = []
    await withModelOverrides(TagModel, {
        findOne: async (filter: unknown) => {
            calls.push(['findOne', filter])
            return null
        },
        exists: async (filter: unknown) => {
            calls.push(['exists', filter])
            return false
        },
        create: async (value: unknown) => {
            calls.push(['create', value])
            return { _id: 'tag-id' }
        },
    }, async () => {
        const result = await graphql({
            schema: createSchema(),
            source: 'mutation { newTag(tagName: "  Web   Development  ") }',
            contextValue: contextFor(admin),
        })
        assert.deepEqual(result.errors, undefined)
        assert.equal(result.data?.newTag, true)
    })
    assert.equal(calls.length, 3)
    assert.deepEqual(calls[2], ['create', { name: 'Web Development', slug: 'web-development' }])
})

test('administrator category creation uses the same normalized collision-safe policy', async () => {
    const candidates: string[] = []
    let created: unknown
    await withModelOverrides(CategoryModel, {
        findOne: async () => null,
        exists: async (filter: { slug: string }) => {
            candidates.push(filter.slug)
            return filter.slug === 'news'
        },
        create: async (value: unknown) => {
            created = value
            return { _id: 'category-id' }
        },
    }, async () => {
        const result = await graphql({
            schema: createSchema(),
            source: 'mutation { newCat(catName: " News ") }',
            contextValue: contextFor(admin),
        })
        assert.deepEqual(result.errors, undefined)
        assert.equal(result.data?.newCat, true)
    })
    assert.deepEqual(candidates, ['news', 'news-2'])
    assert.deepEqual(created, { name: 'News', slug: 'news-2' })
})

test('invalid tag and category values return BAD_USER_INPUT before database access', async () => {
    let databaseCalls = 0
    await withModelOverrides(TagModel, {
        findOne: async () => { databaseCalls += 1; return null },
    }, async () => {
        const result = await graphql({
            schema: createSchema(),
            source: `mutation { newTag(tagName: "${'x'.repeat(33)}") }`,
            contextValue: contextFor(admin),
        })
        assert.equal(result.errors?.[0]?.extensions.code, 'BAD_USER_INPUT')
    })
    await withModelOverrides(CategoryModel, {
        findOne: async () => { databaseCalls += 1; return null },
    }, async () => {
        const result = await graphql({
            schema: createSchema(),
            source: 'mutation { newCat(catName: "   ") }',
            contextValue: contextFor(admin),
        })
        assert.equal(result.errors?.[0]?.extensions.code, 'BAD_USER_INPUT')
    })
    assert.equal(databaseCalls, 0)
})

test('duplicate taxonomy names return false and do not allocate another slug', async () => {
    let slugChecks = 0
    let creates = 0
    await withModelOverrides(TagModel, {
        findOne: async () => ({ _id: 'existing' }),
        exists: async () => { slugChecks += 1; return false },
        create: async () => { creates += 1; return {} },
    }, async () => {
        const result = await graphql({
            schema: createSchema(),
            source: 'mutation { newTag(tagName: "NEWS") }',
            contextValue: contextFor(admin),
        })
        assert.equal(result.data?.newTag, false)
    })
    assert.equal(slugChecks, 0)
    assert.equal(creates, 0)
})

test('deleting a referenced tag is blocked before delete or audit', async () => {
    let tagDeletes = 0
    await withModelOverrides(BlogModel, {
        exists: async (filter: unknown) => {
            assert.deepEqual(filter, { tags: 'tag-id' })
            return { _id: 'blog-id' }
        },
    }, async () => withModelOverrides(TagModel, {
        deleteOne: async () => { tagDeletes += 1; return { deletedCount: 1 } },
    }, async () => {
        const result = await new TagResolvers().deleteTag('tag-id', contextFor(admin) as never)
        assert.equal(result, false)
    }))
    assert.equal(tagDeletes, 0)
})

test('deleting a referenced category is blocked without removing the reference', async () => {
    let categoryDeletes = 0
    await withModelOverrides(BlogModel, {
        exists: async (filter: unknown) => {
            assert.deepEqual(filter, { categories: 'category-id' })
            return true
        },
    }, async () => withModelOverrides(CategoryModel, {
        deleteOne: async () => { categoryDeletes += 1; return { deletedCount: 1 } },
    }, async () => {
        const result = await new CatResolvers().deleteCat('category-id', contextFor(admin) as never)
        assert.equal(result, false)
    }))
    assert.equal(categoryDeletes, 0)
})

test('taxonomy delete with no caller identity fails closed', async () => {
    let existsCalls = 0
    await withModelOverrides(BlogModel, {
        exists: async () => { existsCalls += 1; return false },
    }, async () => {
        const result = await new TagResolvers().deleteTag('tag-id', contextFor(null) as never)
        assert.equal(result, false)
    })
    assert.equal(existsCalls, 1)
})

test('comment replies reject invalid text before looking up a parent', async () => {
    let lookups = 0
    await withModelOverrides(CommentModel, {
        findOne: () => { lookups += 1; throw new Error('must not query') },
    }, async () => {
        await assert.rejects(
            new CommentResolvers().replyComment(contextFor(admin) as never, 'comment-id', ' \n '),
            (error: unknown) => {
                assert.equal((error as { extensions?: { code?: string } }).extensions?.code, 'BAD_USER_INPUT')
                return true
            }
        )
    })
    assert.equal(lookups, 0)
})

test('comment replies only accept a top-level target and never create nested threads', async () => {
    await withModelOverrides(CommentModel, {
        findOne: () => ({
            select: () => ({
                exec: async () => ({
                    _id: 'reply-id',
                    replyTo: 'root-id',
                    replies: [],
                }),
            }),
        }),
    }, async () => {
        await assert.rejects(
            new CommentResolvers().replyComment(contextFor(admin) as never, 'reply-id', 'valid reply'),
            (error: unknown) => {
                assert.equal((error as { extensions?: { code?: string } }).extensions?.code, 'BAD_USER_INPUT')
                assert.match((error as Error).message, /top-level/)
                return true
            }
        )
    })
})

test('anonymous users cannot create comments even with valid text', async () => {
    let blogQueries = 0
    await withModelOverrides(BlogModel, {
        findOne: async () => { blogQueries += 1; return null },
    }, async () => {
        await assert.rejects(
            new CommentResolvers().newComment(contextFor(null) as never, 'valid comment', 'blog-id'),
            (error: unknown) => (error as { extensions?: { code?: string } }).extensions?.code === 'UNAUTHENTICATED'
        )
    })
    assert.equal(blogQueries, 0)
})

test('deleting a root with replies is refused to avoid orphaned reply records', async () => {
    let auditWrites = 0
    let deleteCalls = 0
    const commentId = new Types.ObjectId('780000000000000000000010')
    const actorId = new Types.ObjectId(admin._id)
    await withModelOverrides(CommentModel, {
        findById: () => ({
            select: () => ({
                exec: async () => ({
                    _id: commentId,
                    by: actorId,
                    atBlog: new Types.ObjectId('780000000000000000000020'),
                    replies: [new Types.ObjectId('780000000000000000000030')],
                }),
            }),
        }),
        deleteOne: async () => { deleteCalls += 1; return { deletedCount: 1 } },
    }, async () => withModelOverrides(AuditEventModel, {
        create: async () => { auditWrites += 1; return { _id: 'audit-id' } },
    }, async () => {
        const result = await new CommentResolvers().deleteComment(
            contextFor(admin) as never,
            commentId.toString()
        )
        assert.equal(result, false)
    }))
    assert.equal(auditWrites, 0)
    assert.equal(deleteCalls, 0)
})

test('deleting an owned root detaches it, persists audit intent, then deletes the document', async () => {
    const events: string[] = []
    const commentId = new Types.ObjectId('780000000000000000000040')
    const blogId = new Types.ObjectId('780000000000000000000050')
    const actorId = new Types.ObjectId(admin._id)
    await withModelOverrides(CommentModel, {
        findById: () => ({
            select: () => ({
                exec: async () => ({
                    _id: commentId,
                    by: actorId,
                    atBlog: blogId,
                    replies: [],
                    deleteOne: async () => { events.push('comment.delete') },
                }),
            }),
        }),
    }, async () => withModelOverrides(BlogModel, {
        updateOne: async (filter: unknown, update: unknown) => {
            assert.deepEqual(filter, { _id: blogId })
            assert.deepEqual(update, { $pull: { comments: commentId } })
            events.push('blog.detach')
            return { modifiedCount: 1 }
        },
    }, async () => withModelOverrides(AuditEventModel, {
        create: async (record: { targetType: string; targetId: string; actorId: string }) => {
            assert.deepEqual(record, {
                targetType: 'comment',
                targetId: commentId.toString(),
                actorId: admin._id,
                action: 'delete',
                outcome: 'pending',
            })
            events.push('audit.intent')
            return { _id: 'audit-id' }
        },
        updateOne: async (_filter: unknown, update: { $set: { outcome: string } }) => {
            events.push(`audit.${update.$set.outcome}`)
            return { modifiedCount: 1 }
        },
    }, async () => {
        const result = await new CommentResolvers().deleteComment(
            contextFor(admin) as never,
            commentId.toString()
        )
        assert.equal(result, true)
    })))
    assert.deepEqual(events, ['audit.intent', 'blog.detach', 'comment.delete', 'audit.completed'])
})

test('deleting an owned reply detaches it from its parent and audits the action', async () => {
    const events: string[] = []
    const commentId = new Types.ObjectId('780000000000000000000060')
    const parentId = new Types.ObjectId('780000000000000000000070')
    const actorId = new Types.ObjectId(admin._id)
    await withModelOverrides(CommentModel, {
        findById: () => ({
            select: () => ({
                exec: async () => ({
                    _id: commentId,
                    by: actorId,
                    replyTo: parentId,
                    replies: [],
                    deleteOne: async () => { events.push('reply.delete') },
                }),
            }),
        }),
        updateOne: async (filter: unknown, update: unknown) => {
            assert.deepEqual(filter, { _id: parentId })
            assert.deepEqual(update, { $pull: { replies: commentId } })
            events.push('parent.detach')
            return { modifiedCount: 1 }
        },
    }, async () => withModelOverrides(AuditEventModel, {
        create: async () => { events.push('audit.intent'); return { _id: 'audit-id' } },
        updateOne: async () => { events.push('audit.completed'); return { modifiedCount: 1 } },
    }, async () => {
        const result = await new CommentResolvers().deleteComment(
            contextFor(admin) as never,
            commentId.toString()
        )
        assert.equal(result, true)
    }))
    assert.deepEqual(events, ['audit.intent', 'parent.detach', 'reply.delete', 'audit.completed'])
})
