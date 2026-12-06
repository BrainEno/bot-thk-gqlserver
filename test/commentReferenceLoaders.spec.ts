import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql, GraphQLList, GraphQLObjectType, GraphQLSchema } from 'graphql'
import { Types } from 'mongoose'
import { BlogModel } from '../src/models'
import { CommentModel } from '../src/entities/comment'
import { UserModel } from '../src/models'
import { createRequestLoaders, MAX_REFERENCE_BATCH_SIZE } from '../src/services/requestLoaders'
import { resolveReference, resolveReferenceList, sourceField } from '../src/services/resolveReferences'
import { createSchema } from '../src/utils/createSchema'

const blogIds = [
    new Types.ObjectId('910000000000000000000001'),
    new Types.ObjectId('910000000000000000000002'),
]
const commentIds = [
    new Types.ObjectId('920000000000000000000001'),
    new Types.ObjectId('920000000000000000000002'),
    new Types.ObjectId('920000000000000000000003'),
    new Types.ObjectId('920000000000000000000004'),
]
const userIds = [
    new Types.ObjectId('930000000000000000000001'),
    new Types.ObjectId('930000000000000000000002'),
    new Types.ObjectId('930000000000000000000003'),
]

const makeUser = (index: number) => new UserModel({
    _id: userIds[index],
    username: `writer-${index + 1}`,
    name: `Writer ${index + 1}`,
    email: `private-${index + 1}@example.test`,
    profile: `https://example.test/writer-${index + 1}`,
    photo: `https://example.test/writer-${index + 1}.png`,
    hashed_password: `test-hash-${index + 1}`,
    salt: `test-salt-${index + 1}`,
})

const makeBlog = (index: number) => new BlogModel({
    _id: blogIds[index],
    title: `Comment blog ${index + 1}`,
    slug: `comment-blog-${index + 1}`,
    body: `This is a fixture body for blog ${index + 1}.`.padEnd(60, '.'),
    active: true,
})

const makeComment = (
    index: number,
    byIndex: number,
    options: {
        atBlog?: number | null
        replyTo?: number | null
        replies?: number[]
    } = {}
) => new CommentModel({
    _id: commentIds[index],
    content: `Comment ${index + 1}`,
    by: userIds[byIndex],
    atBlog: options.atBlog === null ? null : blogIds[options.atBlog ?? 0],
    replyTo: options.replyTo === null ? null : commentIds[options.replyTo ?? 0],
    replies: (options.replies ?? []).map((replyIndex) => commentIds[replyIndex]),
    createdAt: new Date(`2025-02-0${index + 1}T00:00:00.000Z`),
    updatedAt: new Date(`2025-02-0${index + 1}T00:00:00.000Z`),
})

const rootComments = [
    makeComment(0, 0, { atBlog: 0, replies: [2, 3] }),
    makeComment(1, 1, { atBlog: 0, replyTo: 2 }),
]

const createCommentSchema = () => {
    const runtimeSchema = createSchema()
    const commentType = runtimeSchema.getType('Comment')
    assert.ok(commentType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'CommentReferenceFixtureQuery',
        fields: {
            comments: {
                type: new GraphQLList(commentType),
                resolve: (_source, _args, context) => context.roots,
            },
            one: {
                type: commentType,
                resolve: (_source, _args, context) => context.roots[0],
            },
        },
    })
    return new GraphQLSchema({ query })
}

const emptyRepositories = () => ({
    blogsByIds: async () => [],
    commentsByIds: async () => [],
    usersByIds: async () => [],
    tagsByIds: async () => [],
    categoriesByIds: async () => [],
    conversationsByIds: async () => [],
    messagesByIds: async () => [],
    participantsByIds: async () => [],
})

const schema = createCommentSchema()

test('comment GraphQL fields batch reply, parent, blog, and author references across sibling comments', async () => {
    const requested = {
        blogs: [] as string[][],
        comments: [] as string[][],
        users: [] as string[][],
    }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async (ids) => {
            requested.blogs.push(ids.map(String))
            return [makeBlog(1), makeBlog(0)]
        },
        commentsByIds: async (ids) => {
            requested.comments.push(ids.map(String))
            return [makeComment(3, 2, { atBlog: 1 }), makeComment(2, 1, { atBlog: 0 })]
        },
        usersByIds: async (ids) => {
            requested.users.push(ids.map(String))
            return [makeUser(2), makeUser(1), makeUser(0)]
        },
    })
    const result = await graphql({
        schema,
        source: `query {
            comments {
                content
                by { name }
                atBlog { title }
                replyTo { content }
                replies { content by { name } atBlog { title } }
            }
        }`,
        contextValue: { user: null, loaders, roots: rootComments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        comments: [
            {
                content: 'Comment 1',
                by: { name: 'Writer 1' },
                atBlog: { title: 'Comment blog 1' },
                replyTo: null,
                replies: [
                    { content: 'Comment 3', by: { name: 'Writer 2' }, atBlog: { title: 'Comment blog 1' } },
                    { content: 'Comment 4', by: { name: 'Writer 3' }, atBlog: { title: 'Comment blog 2' } },
                ],
            },
            {
                content: 'Comment 2',
                by: { name: 'Writer 2' },
                atBlog: { title: 'Comment blog 1' },
                replyTo: { content: 'Comment 3' },
                replies: [],
            },
        ],
    })
    assert.ok(requested.comments.flat().includes(commentIds[2].toString()))
    assert.ok(requested.comments.flat().includes(commentIds[3].toString()))
    assert.deepEqual(new Set(requested.blogs.flat()), new Set(blogIds.map(String)))
    assert.deepEqual(new Set(requested.users.flat()), new Set(userIds.map(String)))
})

test('unselected comment relations do not read blog, comment, or user repositories', async () => {
    const requested = { blogs: 0, comments: 0, users: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => { requested.blogs += 1; return [] },
        commentsByIds: async () => { requested.comments += 1; return [] },
        usersByIds: async () => { requested.users += 1; return [] },
    })
    const result = await graphql({
        schema,
        source: '{ comments { content createdAt } }',
        contextValue: { user: null, loaders, roots: rootComments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(requested, { blogs: 0, comments: 0, users: 0 })
})

test('selecting only comment replies does not load reply authors or blog details', async () => {
    const requested = { blogs: 0, comments: [] as string[][], users: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => { requested.blogs += 1; return [] },
        commentsByIds: async (ids) => {
            requested.comments.push(ids.map(String))
            return [makeComment(2, 1), makeComment(3, 2)]
        },
        usersByIds: async () => { requested.users += 1; return [] },
    })
    const result = await graphql({
        schema,
        source: '{ one { replies { content } } }',
        contextValue: { user: null, loaders, roots: rootComments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(requested.comments, [[commentIds[2].toString(), commentIds[3].toString()]])
    assert.equal(requested.blogs, 0)
    assert.equal(requested.users, 0)
})

test('selecting only the comment article loads blogs but not reply or author records', async () => {
    const requested = { blogs: [] as string[][], comments: 0, users: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async (ids) => {
            requested.blogs.push(ids.map(String))
            return [makeBlog(0)]
        },
        commentsByIds: async () => { requested.comments += 1; return [] },
        usersByIds: async () => { requested.users += 1; return [] },
    })
    const result = await graphql({
        schema,
        source: '{ comments { atBlog { title } } }',
        contextValue: { user: null, loaders, roots: rootComments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        comments: [{ atBlog: { title: 'Comment blog 1' } }, { atBlog: { title: 'Comment blog 1' } }],
    })
    assert.deepEqual(requested.blogs, [[blogIds[0].toString()]])
    assert.equal(requested.comments, 0)
    assert.equal(requested.users, 0)
})

test('selecting comment author alone does not load comment or blog relations', async () => {
    const requested = { blogs: 0, comments: 0, users: [] as string[][] }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => { requested.blogs += 1; return [] },
        commentsByIds: async () => { requested.comments += 1; return [] },
        usersByIds: async (ids) => {
            requested.users.push(ids.map(String))
            return [makeUser(0), makeUser(1)]
        },
    })
    const result = await graphql({
        schema,
        source: '{ comments { by { name } } }',
        contextValue: { user: null, loaders, roots: rootComments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { comments: [{ by: { name: 'Writer 1' } }, { by: { name: 'Writer 2' } }] })
    assert.deepEqual(requested.users, [[userIds[0].toString(), userIds[1].toString()]])
    assert.equal(requested.blogs, 0)
    assert.equal(requested.comments, 0)
})

test('deleted comment references disappear from replies without disturbing survivor order', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => [makeComment(3, 2), makeComment(2, 1)],
    })
    const resolved = await resolveReferenceList(
        [commentIds[3], commentIds[1], commentIds[2]],
        loaders.comments
    )

    assert.deepEqual(resolved.map((item) => item._id.toString()), [commentIds[3].toString(), commentIds[2].toString()])
})

test('missing nullable parent comments resolve to null', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => [],
    })

    assert.equal(await resolveReference(commentIds[2], loaders.comments), null)
    assert.equal(await resolveReference(null, loaders.comments), null)
    assert.equal(await resolveReference(undefined, loaders.comments), null)
})

test('missing article references resolve to null while a selected empty reply list remains empty', async () => {
    const missingArticle = makeComment(0, 0, { atBlog: 1 })
    const emptyReplies = makeComment(1, 1, { replies: [] })
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => [],
        commentsByIds: async () => [],
    })
    const [article, replies] = await Promise.all([
        resolveReference(sourceField(missingArticle, 'atBlog'), loaders.blogs),
        resolveReferenceList(sourceField(emptyReplies, 'replies') as unknown[], loaders.comments),
    ])

    assert.equal(article, null)
    assert.deepEqual(replies, [])
})

test('reply references preserve their BSON ObjectId order after an unordered query result', async () => {
    const requested: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            requested.push(ids.map(String))
            return [makeComment(3, 2), makeComment(2, 1)]
        },
    })
    const replies = await resolveReferenceList(
        [commentIds[2], commentIds[3]],
        loaders.comments
    )

    assert.deepEqual(replies.map((item) => item._id.toString()), [commentIds[2].toString(), commentIds[3].toString()])
    assert.deepEqual(requested, [[commentIds[2].toString(), commentIds[3].toString()]])
})

test('blog loader restores article order when Mongo repository returns reversed records', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => [makeBlog(1), makeBlog(0)],
    })
    const articles = await loaders.blogs.loadMany(blogIds.map(String))

    assert.deepEqual(articles.map((item) => item instanceof Error ? item : item?.title), [
        'Comment blog 1',
        'Comment blog 2',
    ])
})

test('comment loader deduplicates a reply referenced by parent and replyTo fields', async () => {
    const requests: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            requests.push(ids.map(String))
            return [makeComment(2, 1)]
        },
    })
    const [fromReplies, fromParent] = await Promise.all([
        resolveReferenceList([commentIds[2], commentIds[2]], loaders.comments),
        resolveReference(commentIds[2], loaders.comments),
    ])

    assert.equal(fromReplies[0], fromParent)
    assert.equal(fromReplies[1], fromParent)
    assert.deepEqual(requests, [[commentIds[2].toString()]])
})

test('blog cache deduplicates the same article referenced by many comments in one operation', async () => {
    const requests: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async (ids) => {
            requests.push(ids.map(String))
            return [makeBlog(0)]
        },
    })
    const [one, two, three] = await Promise.all([
        loaders.blogs.load(blogIds[0].toString()),
        loaders.blogs.load(blogIds[0].toString()),
        loaders.blogs.load(blogIds[0].toString()),
    ])

    assert.equal(one, two)
    assert.equal(two, three)
    assert.deepEqual(requests, [[blogIds[0].toString()]])
})

test('comment loaders keep caches isolated between independent GraphQL requests', async () => {
    const firstReads: string[][] = []
    const secondReads: string[][] = []
    const first = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            firstReads.push(ids.map(String))
            return [makeComment(2, 1)]
        },
    })
    const second = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            secondReads.push(ids.map(String))
            return [makeComment(2, 2)]
        },
    })

    const [a, b] = await Promise.all([
        first.comments.load(commentIds[2].toString()),
        second.comments.load(commentIds[2].toString()),
    ])

    assert.equal(a?.by.toString(), userIds[1].toString())
    assert.equal(b?.by.toString(), userIds[2].toString())
    assert.equal(firstReads.length, 1)
    assert.equal(secondReads.length, 1)
})

test('blog and comment loader failures do not cache rejected batches', async () => {
    let blogAttempts = 0
    let commentAttempts = 0
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => {
            blogAttempts += 1
            if (blogAttempts === 1) throw new Error('temporary blog read failure')
            return [makeBlog(0)]
        },
        commentsByIds: async () => {
            commentAttempts += 1
            if (commentAttempts === 1) throw new Error('temporary comment read failure')
            return [makeComment(2, 1)]
        },
    })

    await assert.rejects(loaders.blogs.load(blogIds[0].toString()), /temporary blog read failure/)
    await assert.rejects(loaders.comments.load(commentIds[2].toString()), /temporary comment read failure/)
    assert.equal((await loaders.blogs.load(blogIds[0].toString()))?.title, 'Comment blog 1')
    assert.equal((await loaders.comments.load(commentIds[2].toString()))?.content, 'Comment 3')
    assert.equal(blogAttempts, 2)
    assert.equal(commentAttempts, 2)
})

test('comment and blog caches can be cleared and primed after same-operation writes', async () => {
    let blogReads = 0
    let commentReads = 0
    const updatedBlog = new BlogModel({ _id: blogIds[0], title: 'Updated comment blog' })
    const updatedComment = makeComment(2, 1)
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => { blogReads += 1; return [makeBlog(0)] },
        commentsByIds: async () => { commentReads += 1; return [makeComment(2, 0)] },
    })
    await loaders.blogs.load(blogIds[0].toString())
    await loaders.comments.load(commentIds[2].toString())

    loaders.blogs.clear(blogIds[0].toString()).prime(blogIds[0].toString(), updatedBlog)
    loaders.comments.clear(commentIds[2].toString()).prime(commentIds[2].toString(), updatedComment)

    assert.equal((await loaders.blogs.load(blogIds[0].toString()))?.title, 'Updated comment blog')
    assert.equal((await loaders.comments.load(commentIds[2].toString()))?.by.toString(), userIds[1].toString())
    assert.equal(blogReads, 1)
    assert.equal(commentReads, 1)
})

test('large nested comment lists split into capped database batches without truncation', async () => {
    const batchSizes: number[] = []
    const references = Array.from({ length: MAX_REFERENCE_BATCH_SIZE + 23 }, (_, index) =>
        new Types.ObjectId((0xa000 + index).toString(16).padStart(24, '0'))
    )
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            batchSizes.push(ids.length)
            return ids.map((id, index) => new CommentModel({
                _id: id,
                content: `bulk comment ${index}`,
                by: userIds[index % userIds.length],
                replies: [],
            }))
        },
    })

    const result = await loaders.comments.loadMany(references.map(String))

    assert.deepEqual(batchSizes, [MAX_REFERENCE_BATCH_SIZE, 23])
    assert.equal(result.length, references.length)
    assert.equal(result.some((item) => item instanceof Error), false)
})

test('large article reference batches are capped independently from comment batches', async () => {
    const batchSizes: number[] = []
    const references = Array.from({ length: MAX_REFERENCE_BATCH_SIZE + 5 }, (_, index) =>
        new Types.ObjectId((0xb000 + index).toString(16).padStart(24, '0'))
    )
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async (ids) => {
            batchSizes.push(ids.length)
            return ids.map((id) => new BlogModel({ _id: id, title: 'bounded article batch' }))
        },
    })

    const result = await loaders.blogs.loadMany(references.map(String))

    assert.deepEqual(batchSizes, [MAX_REFERENCE_BATCH_SIZE, 5])
    assert.equal(result.length, references.length)
})

test('malformed comment identifiers do not invoke comment or blog repository methods', async () => {
    const reads = { comments: 0, blogs: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => { reads.comments += 1; return [] },
        blogsByIds: async () => { reads.blogs += 1; return [] },
    })

    assert.equal(await resolveReference('not-an-id', loaders.comments), null)
    assert.equal(await resolveReference({ _id: 'also-not-an-id' }, loaders.blogs), null)
    assert.deepEqual(reads, { comments: 0, blogs: 0 })
})

test('malformed entries in a reply array are filtered while valid comment references retain order', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => [makeComment(3, 2), makeComment(2, 1)],
    })
    const result = await resolveReferenceList(
        [commentIds[3], 'bad-ref', null, commentIds[2]],
        loaders.comments
    )

    assert.deepEqual(result.map((item) => item._id.toString()), [commentIds[3].toString(), commentIds[2].toString()])
})

test('sourceField reads original Mongoose data copied under _doc', () => {
    const convertedComment = {
        _doc: {
            by: userIds[0],
            atBlog: blogIds[0],
            replyTo: commentIds[1],
            replies: [commentIds[2]],
        },
    }

    assert.equal(sourceField(convertedComment, 'by'), userIds[0])
    assert.equal(sourceField(convertedComment, 'atBlog'), blogIds[0])
    assert.equal(sourceField(convertedComment, 'replyTo'), commentIds[1])
    assert.deepEqual(sourceField(convertedComment, 'replies'), [commentIds[2]])
})

test('sourceField preserves explicit null for a removed article relationship', () => {
    const source = { atBlog: null, _doc: { atBlog: blogIds[0] } }
    assert.equal(sourceField(source, 'atBlog'), null)
})

test('comment and blog ObjectId wrappers normalize before loader access', async () => {
    const calls = { comments: [] as string[][], blogs: [] as string[][] }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            calls.comments.push(ids.map(String))
            return [makeComment(2, 1)]
        },
        blogsByIds: async (ids) => {
            calls.blogs.push(ids.map(String))
            return [makeBlog(0)]
        },
    })

    await Promise.all([
        resolveReference({ _id: commentIds[2].toString() }, loaders.comments),
        resolveReference({ _id: blogIds[0] }, loaders.blogs),
    ])

    assert.deepEqual(calls.comments, [[commentIds[2].toString()]])
    assert.deepEqual(calls.blogs, [[blogIds[0].toString()]])
})

test('already-populated comments and blogs pass through without duplicate database queries', async () => {
    const reads = { comments: 0, blogs: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => { reads.comments += 1; return [] },
        blogsByIds: async () => { reads.blogs += 1; return [] },
    })
    const populatedComment = {
        _id: commentIds[2],
        content: 'already loaded reply',
        populated: () => userIds[1],
    }
    const populatedBlog = {
        _id: blogIds[0],
        title: 'already loaded blog',
        populated: () => true,
    }

    const [comment, blog] = await Promise.all([
        resolveReference(populatedComment, loaders.comments),
        resolveReference(populatedBlog, loaders.blogs),
    ])

    assert.equal(comment, populatedComment)
    assert.equal(blog, populatedBlog)
    assert.deepEqual(reads, { comments: 0, blogs: 0 })
})

test('a valid missing ObjectId remains a targeted lookup rather than a broad query', async () => {
    const requested: string[][] = []
    const absentId = new Types.ObjectId('940000000000000000000099')
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => { requested.push(ids.map(String)); return [] },
    })

    assert.equal(await resolveReference(absentId, loaders.comments), null)
    assert.deepEqual(requested, [[absentId.toString()]])
})

test('unavailable non-null comment author fails at the GraphQL field boundary', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        usersByIds: async () => [],
    })
    const result = await graphql({
        schema,
        source: '{ one { content by { name } } }',
        contextValue: { user: null, loaders, roots: [makeComment(0, 0)] },
    })

    assert.ok(result.errors?.some((error) => error.message === 'Comment author reference is unavailable'))
    assert.equal(result.data?.one, null)
})

test('public user projection on comment authors keeps private account fields unavailable', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        usersByIds: async () => [makeUser(0)],
    })
    const result = await graphql({
        schema,
        source: '{ one { by { name email role } } }',
        contextValue: { user: null, loaders, roots: [makeComment(0, 0)] },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        one: { by: { name: 'Writer 1', email: null, role: null } },
    })
})

test('nested reply author batches are request local even when several parents share authors', async () => {
    const reads: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => [makeComment(2, 1), makeComment(3, 1)],
        usersByIds: async (ids) => {
            reads.push(ids.map(String))
            return [makeUser(1)]
        },
    })
    const result = await graphql({
        schema,
        source: '{ one { replies { content by { name } } } }',
        contextValue: { user: null, loaders, roots: [makeComment(0, 0, { replies: [2, 3] })] },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        one: { replies: [{ content: 'Comment 3', by: { name: 'Writer 2' } }, { content: 'Comment 4', by: { name: 'Writer 2' } }] },
    })
    assert.deepEqual(reads.flat(), [userIds[1].toString()])
})

test('deleted article references remain nullable in comment GraphQL results', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => [],
    })
    const result = await graphql({
        schema,
        source: '{ one { content atBlog { title } } }',
        contextValue: { user: null, loaders, roots: [makeComment(0, 0, { atBlog: 1 })] },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { one: { content: 'Comment 1', atBlog: null } })
})

test('root comments are not reloaded when a reply points back to a root selected in the same operation', async () => {
    const requests: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async (ids) => {
            requests.push(ids.map(String))
            return [rootComments[0]]
        },
    })
    const [one, two] = await Promise.all([
        resolveReference(commentIds[0], loaders.comments),
        resolveReference({ _id: commentIds[0] }, loaders.comments),
    ])

    assert.equal(one, two)
    assert.deepEqual(requests, [[commentIds[0].toString()]])
})

test('empty reply references resolve without touching the repository', async () => {
    let reads = 0
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        commentsByIds: async () => { reads += 1; return [] },
    })

    assert.deepEqual(await resolveReferenceList([], loaders.comments), [])
    assert.deepEqual(await resolveReferenceList(undefined, loaders.comments), [])
    assert.equal(reads, 0)
})

test('reply array resolver returns an empty list for comments with no stored reply references', async () => {
    const loaders = createRequestLoaders(emptyRepositories())
    const result = await graphql({
        schema,
        source: '{ one { replies { content } } }',
        contextValue: { user: null, loaders, roots: [makeComment(0, 0, { replies: [] })] },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { one: { replies: [] } })
})

test('article and reply keys use independent loader caches and database calls', async () => {
    const reads = { blogs: [] as string[][], comments: [] as string[][] }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async (ids) => { reads.blogs.push(ids.map(String)); return [makeBlog(0)] },
        commentsByIds: async (ids) => { reads.comments.push(ids.map(String)); return [makeComment(2, 1)] },
    })

    await Promise.all([
        loaders.blogs.load(blogIds[0].toString()),
        loaders.comments.load(commentIds[2].toString()),
    ])

    assert.deepEqual(reads.blogs, [[blogIds[0].toString()]])
    assert.deepEqual(reads.comments, [[commentIds[2].toString()]])
})

test('Comment model reference lists are ordinary stored refs rather than implicit autopopulate paths', () => {
    assert.equal(CommentModel.schema.path('replies')?.options.autopopulate, undefined)
    assert.equal(CommentModel.schema.path('atBlog')?.options.autopopulate, undefined)
    assert.equal(CommentModel.schema.path('replyTo')?.options.autopopulate, undefined)
})

test('all comments in a wide GraphQL root list share request-scoped user cache', async () => {
    const usersRead: string[][] = []
    const comments = [
        makeComment(0, 0),
        makeComment(1, 1),
        makeComment(2, 0),
        makeComment(3, 1),
    ]
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        usersByIds: async (ids) => {
            usersRead.push(ids.map(String))
            return [makeUser(0), makeUser(1)]
        },
    })
    const result = await graphql({
        schema,
        source: '{ comments { by { name } } }',
        contextValue: { user: null, loaders, roots: comments },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        comments: [
            { by: { name: 'Writer 1' } },
            { by: { name: 'Writer 2' } },
            { by: { name: 'Writer 1' } },
            { by: { name: 'Writer 2' } },
        ],
    })
    assert.deepEqual(usersRead, [[userIds[0].toString(), userIds[1].toString()]])
})

test('comment and blog loaders retain database result identity and cache values by canonical ID', async () => {
    const article = makeBlog(0)
    const comment = makeComment(2, 1)
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => [article],
        commentsByIds: async () => [comment],
    })
    const [articleFromHex, articleFromObjectId, commentFromString, commentFromWrapper] = await Promise.all([
        loaders.blogs.load(blogIds[0].toString()),
        resolveReference(blogIds[0], loaders.blogs),
        loaders.comments.load(commentIds[2].toString()),
        resolveReference({ _id: commentIds[2] }, loaders.comments),
    ])

    assert.equal(articleFromHex, article)
    assert.equal(articleFromObjectId, article)
    assert.equal(commentFromString, comment)
    assert.equal(commentFromWrapper, comment)
})

test('comment and article references with equal string IDs remain isolated across loader types', async () => {
    const sharedId = new Types.ObjectId('950000000000000000000001')
    const requests = { blog: 0, comment: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => { requests.blog += 1; return [new BlogModel({ _id: sharedId, title: 'same-id blog' })] },
        commentsByIds: async () => { requests.comment += 1; return [new CommentModel({ _id: sharedId, content: 'same-id comment' })] },
    })

    const [blog, comment] = await Promise.all([
        loaders.blogs.load(sharedId.toString()),
        loaders.comments.load(sharedId.toString()),
    ])

    assert.equal(blog?.title, 'same-id blog')
    assert.equal(comment?.content, 'same-id comment')
    assert.deepEqual(requests, { blog: 1, comment: 1 })
})

test('comment author batching is not affected by missing article and reply records', async () => {
    const userReads: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        blogsByIds: async () => [],
        commentsByIds: async () => [],
        usersByIds: async (ids) => {
            userReads.push(ids.map(String))
            return [makeUser(0)]
        },
    })
    const result = await graphql({
        schema,
        source: '{ one { by { name } atBlog { title } replies { content } } }',
        contextValue: {
            user: null,
            loaders,
            roots: [makeComment(0, 0, { atBlog: 1, replies: [2] })],
        },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { one: { by: { name: 'Writer 1' }, atBlog: null, replies: [] } })
    assert.deepEqual(userReads, [[userIds[0].toString()]])
})
