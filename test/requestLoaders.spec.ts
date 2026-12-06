import assert from 'node:assert/strict'
import test from 'node:test'
import { graphql, GraphQLList, GraphQLObjectType, GraphQLSchema } from 'graphql'
import { Types } from 'mongoose'
import { Category } from '../src/entities/category'
import { Tag } from '../src/entities/tag'
import { User } from '../src/entities/user'
import { CommentModel } from '../src/entities/comment'
import { MessageModel } from '../src/models'
import {
    createRequestLoaders,
    MAX_REFERENCE_BATCH_SIZE,
    referenceId,
    ReferenceRepositories,
} from '../src/services/requestLoaders'
import { resolveReference, resolveReferenceList } from '../src/services/resolveReferences'
import { createSchema } from '../src/utils/createSchema'

const userIdA = new Types.ObjectId('720000000000000000000001')
const userIdB = new Types.ObjectId('720000000000000000000002')
const tagIdA = new Types.ObjectId('730000000000000000000001')
const tagIdB = new Types.ObjectId('730000000000000000000002')
const categoryId = new Types.ObjectId('740000000000000000000001')
process.env.NODE_ENV = 'test'
const runtimeSchema = createSchema()

const user = (id: Types.ObjectId, name: string) =>
    ({
        _id: id,
        name,
        username: name.toLowerCase().replace(/ /g, '-'),
        photo: `https://example.test/${id.toString()}.png`,
        profile: `https://example.test/users/${id.toString()}`,
    }) as unknown as User

const tag = (id: Types.ObjectId, name: string) =>
    ({ _id: id, name, slug: name.toLowerCase().replace(/ /g, '-') }) as unknown as Tag

const category = (id: Types.ObjectId, name: string) =>
    ({ _id: id, name, slug: name.toLowerCase().replace(/ /g, '-') }) as unknown as Category

const repositories = (overrides: Partial<ReferenceRepositories> = {}) => {
    const calls = {
        users: [] as string[][],
        tags: [] as string[][],
        categories: [] as string[][],
    }
    const defaults: ReferenceRepositories = {
        blogsByIds: async () => [],
        commentsByIds: async () => [],
        usersByIds: async (ids) => {
            calls.users.push(ids.map(String))
            return [user(userIdB, 'User B'), user(userIdA, 'User A')]
        },
        tagsByIds: async (ids) => {
            calls.tags.push(ids.map(String))
            return [tag(tagIdB, 'Tag B'), tag(tagIdA, 'Tag A')]
        },
        categoriesByIds: async (ids) => {
            calls.categories.push(ids.map(String))
            return [category(categoryId, 'Category A')]
        },
        conversationsByIds: async () => [],
        messagesByIds: async () => [],
        participantsByIds: async () => [],
    }
    return { calls, value: { ...defaults, ...overrides } }
}

test('batch loaders preserve key order when repository results are unordered', async () => {
    const repo = repositories()
    const loaders = createRequestLoaders(repo.value)
    const [users, tags, categories] = await Promise.all([
        loaders.users.loadMany([userIdA.toString(), userIdB.toString()]),
        loaders.tags.loadMany([tagIdA.toString(), tagIdB.toString()]),
        loaders.categories.loadMany([categoryId.toString()]),
    ])

    const values = (items: Array<User | Tag | Category | Error | null>) =>
        items.map((item) => item instanceof Error ? item : item?.name ?? null)
    assert.deepEqual(values(users), ['User A', 'User B'])
    assert.deepEqual(values(tags), ['Tag A', 'Tag B'])
    assert.deepEqual(values(categories), ['Category A'])
    assert.deepEqual(repo.calls.users, [[userIdA.toString(), userIdB.toString()]])
    assert.deepEqual(repo.calls.tags, [[tagIdA.toString(), tagIdB.toString()]])
})

test('loaders deduplicate keys within one operation and cache misses', async () => {
    let userReads = 0
    const loaders = createRequestLoaders({
        ...repositories().value,
        usersByIds: async () => {
            userReads += 1
            return [user(userIdA, 'User A')]
        },
    })
    const results = await Promise.all([
        loaders.users.load(userIdA.toString()),
        loaders.users.load(userIdA.toString()),
        loaders.users.load(userIdB.toString()),
        loaders.users.load(userIdB.toString()),
    ])

    assert.equal(results[0], results[1])
    assert.equal(results[2], null)
    assert.equal(results[3], null)
    assert.equal(userReads, 1)
})

test('separate request loader factories do not share values or caches', async () => {
    let reads = 0
    const repo: ReferenceRepositories = {
        ...repositories().value,
        usersByIds: async () => {
            reads += 1
            return [user(userIdA, `User ${reads}`)]
        },
    }
    const firstRequest = createRequestLoaders(repo)
    const secondRequest = createRequestLoaders(repo)
    const first = await firstRequest.users.load(userIdA.toString())
    const second = await secondRequest.users.load(userIdA.toString())

    assert.equal(first?.name, 'User 1')
    assert.equal(second?.name, 'User 2')
    assert.equal(reads, 2)
})

test('a missing record resolves as null at its original batch position', async () => {
    const loaders = createRequestLoaders({
        ...repositories().value,
        tagsByIds: async () => [tag(tagIdB, 'Tag B')],
    })
    const results = await loaders.tags.loadMany([tagIdA.toString(), tagIdB.toString()])

    assert.deepEqual(results.map((item) => item instanceof Error ? item : item?.name ?? null), [
        null,
        'Tag B',
    ])
})

test('a rejected repository batch rejects all keys and does not cache the failure', async () => {
    let calls = 0
    const loaders = createRequestLoaders({
        ...repositories().value,
        usersByIds: async () => {
            calls += 1
            if (calls === 1) throw new Error('temporary database failure')
            return [user(userIdA, 'Recovered User')]
        },
    })
    const rejected = await Promise.allSettled([
        loaders.users.load(userIdA.toString()),
        loaders.users.load(userIdB.toString()),
    ])
    assert.deepEqual(rejected.map((item) => item.status), ['rejected', 'rejected'])
    assert.equal((await loaders.users.load(userIdA.toString()))?.name, 'Recovered User')
    assert.equal(calls, 2)
})

test('empty loads return immediately without querying any repositories', async () => {
    const repo = repositories()
    const loaders = createRequestLoaders(repo.value)

    assert.deepEqual(await loaders.users.loadMany([]), [])
    assert.deepEqual(await loaders.tags.loadMany([]), [])
    assert.deepEqual(await loaders.categories.loadMany([]), [])
    assert.deepEqual(repo.calls, { users: [], tags: [], categories: [] })
})

test('large input batches are divided into bounded database requests', async () => {
    const ids = Array.from({ length: MAX_REFERENCE_BATCH_SIZE * 2 + 17 }, () => new Types.ObjectId())
    const observedBatchSizes: number[] = []
    const loaders = createRequestLoaders({
        ...repositories().value,
        usersByIds: async (batchIds) => {
            observedBatchSizes.push(batchIds.length)
            return batchIds.map((id) => user(id, `User ${id.toString()}`))
        },
    })

    const results = await loaders.users.loadMany(ids.map((id) => id.toString()))

    assert.deepEqual(observedBatchSizes, [MAX_REFERENCE_BATCH_SIZE, MAX_REFERENCE_BATCH_SIZE, 17])
    assert.equal(results.length, ids.length)
    assert.equal(results.every((result, index) =>
        !(result instanceof Error) && result?._id.toString() === ids[index].toString()
    ), true)
})

test('reference list resolution filters malformed and deleted refs without reordering valid entries', async () => {
    const repo = repositories()
    const loaders = createRequestLoaders({
        ...repo.value,
        tagsByIds: async (ids) => {
            repo.calls.tags.push(ids.map(String))
            return ids
                .filter((id) => id.toString() === tagIdB.toString())
                .map((id) => tag(id, 'Tag B'))
        },
    })
    const resolved = await resolveReferenceList<Tag>([
        tagIdA,
        'not-an-object-id',
        tagIdB.toString(),
    ], loaders.tags)

    assert.deepEqual(resolved.map((entry) => entry.name), ['Tag B'])
    assert.equal(repo.calls.tags.length, 1)
    assert.deepEqual(repo.calls.tags[0], [tagIdA.toString(), tagIdB.toString()])
})

test('loaders support explicit cache invalidation and priming after mutations', async () => {
    let name = 'Before Update'
    let reads = 0
    const loaders = createRequestLoaders({
        ...repositories().value,
        usersByIds: async () => {
            reads += 1
            return [user(userIdA, name)]
        },
    })
    assert.equal((await loaders.users.load(userIdA.toString()))?.name, 'Before Update')
    loaders.users.clear(userIdA.toString())
    name = 'After Update'
    loaders.users.prime(userIdA.toString(), user(userIdA, name))
    assert.equal((await loaders.users.load(userIdA.toString()))?.name, 'After Update')
    assert.equal(reads, 1)
})

test('an ID-only object wrapper is loaded instead of being mistaken for populated data', async () => {
    const repo = repositories()
    const loaders = createRequestLoaders(repo.value)
    const resolved = await resolveReference<Tag>({ _id: tagIdA }, loaders.tags)

    assert.equal(resolved?.name, 'Tag A')
    assert.deepEqual(repo.calls.tags, [[tagIdA.toString()]])
})

test('reference ID extraction accepts raw and populated IDs but rejects malformed IDs', () => {
    assert.equal(referenceId(userIdA), userIdA.toString())
    assert.equal(referenceId(userIdA.toString()), userIdA.toString())
    assert.equal(referenceId({ _id: userIdA }), userIdA.toString())
    assert.equal(referenceId({ _id: userIdA.toString() }), userIdA.toString())
    assert.equal(referenceId('not-an-object-id'), null)
    assert.equal(referenceId({ _id: 'bad-id' }), null)
    assert.equal(referenceId(null), null)
    assert.equal(referenceId(undefined), null)
})

test('comment authors are batched only when selected, using Mongoose reference documents', async () => {
    const commentType = runtimeSchema.getType('Comment')
    assert.ok(commentType instanceof GraphQLObjectType)
    const commentIdA = new Types.ObjectId('750000000000000000000001')
    const commentIdB = new Types.ObjectId('750000000000000000000002')
    const comments = [
        new CommentModel({ _id: commentIdA, content: 'A', by: userIdA, createdAt: new Date() }),
        new CommentModel({ _id: commentIdB, content: 'B', by: userIdB, createdAt: new Date() }),
    ]
    const schema = new GraphQLSchema({
        query: new GraphQLObjectType({
            name: 'CommentLoaderFixtureQuery',
            fields: {
                comments: {
                    type: new GraphQLList(commentType),
                    resolve: () => comments,
                },
            },
        }),
    })
    const calls: string[][] = []
    const loaders = createRequestLoaders({
        usersByIds: async (ids) => {
            calls.push(ids.map(String))
            return [user(userIdB, 'User B'), user(userIdA, 'User A')]
        },
        tagsByIds: async () => [],
        categoriesByIds: async () => [],
    })

    const selectedAuthors = await graphql({
        schema,
        source: '{ comments { content by { name email } } }',
        contextValue: { user: null, loaders },
    })
    assert.deepEqual(selectedAuthors.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(selectedAuthors.data)), {
        comments: [
            { content: 'A', by: { name: 'User A', email: null } },
            { content: 'B', by: { name: 'User B', email: null } },
        ],
    })
    assert.deepEqual(calls, [[userIdA.toString(), userIdB.toString()]])

    calls.length = 0
    const unselectedAuthors = await graphql({
        schema,
        source: '{ comments { content } }',
        contextValue: {
            user: null,
            loaders: createRequestLoaders({
                usersByIds: async (ids) => {
                    calls.push(ids.map(String))
                    return []
                },
                tagsByIds: async () => [],
                categoriesByIds: async () => [],
            }),
        },
    })
    assert.deepEqual(unselectedAuthors.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(unselectedAuthors.data)), {
        comments: [{ content: 'A' }, { content: 'B' }],
    })
    assert.deepEqual(calls, [])
})

test('message senders are batched only when selected from Mongoose documents', async () => {
    const messageType = runtimeSchema.getType('Message')
    assert.ok(messageType instanceof GraphQLObjectType)
    const conversationId = new Types.ObjectId('780000000000000000000001')
    const messageIds = [
        new Types.ObjectId('780000000000000000000002'),
        new Types.ObjectId('780000000000000000000003'),
    ]
    const messages = [
        new MessageModel({
            _id: messageIds[0],
            conversationId: conversationId.toString(),
            sender: userIdA,
            senderId: userIdA.toString(),
            body: 'Message A',
            createdAt: new Date(),
        }),
        new MessageModel({
            _id: messageIds[1],
            conversationId: conversationId.toString(),
            sender: userIdB,
            senderId: userIdB.toString(),
            body: 'Message B',
            createdAt: new Date(),
        }),
    ]
    const schema = new GraphQLSchema({
        query: new GraphQLObjectType({
            name: 'MessageLoaderFixtureQuery',
            fields: {
                messages: {
                    type: new GraphQLList(messageType),
                    resolve: () => messages,
                },
            },
        }),
    })
    const calls: string[][] = []
    const loaders = createRequestLoaders({
        usersByIds: async (ids) => {
            calls.push(ids.map(String))
            return [user(userIdB, 'User B'), user(userIdA, 'User A')]
        },
        tagsByIds: async () => [],
        categoriesByIds: async () => [],
    })

    const selectedSenders = await graphql({
        schema,
        source: '{ messages { body sender { name email } } }',
        contextValue: { user: null, loaders },
    })
    assert.deepEqual(selectedSenders.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(selectedSenders.data)), {
        messages: [
            { body: 'Message A', sender: { name: 'User A', email: null } },
            { body: 'Message B', sender: { name: 'User B', email: null } },
        ],
    })
    assert.deepEqual(calls, [[userIdA.toString(), userIdB.toString()]])

    calls.length = 0
    const unselectedSenders = await graphql({
        schema,
        source: '{ messages { body } }',
        contextValue: {
            user: null,
            loaders: createRequestLoaders({
                usersByIds: async (ids) => {
                    calls.push(ids.map(String))
                    return []
                },
                tagsByIds: async () => [],
                categoriesByIds: async () => [],
            }),
        },
    })
    assert.deepEqual(unselectedSenders.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(unselectedSenders.data)), {
        messages: [{ body: 'Message A' }, { body: 'Message B' }],
    })
    assert.deepEqual(calls, [])
})

const createCardFixtureSchema = () => {
    const cardType = runtimeSchema.getType('PopulatedCardBlog')
    assert.ok(cardType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'LoaderFixtureQuery',
        fields: {
            cards: {
                type: new GraphQLList(cardType),
                resolve: () => [
                    { _id: 'blog-a', title: 'A', slug: 'a', author: userIdA, tags: [tagIdA, tagIdB] },
                    { _id: 'blog-b', title: 'B', slug: 'b', author: userIdB, tags: [tagIdB, tagIdA] },
                ],
            },
        },
    })
    return new GraphQLSchema({ query })
}

test('unselected relation fields trigger no repository reads', async () => {
    process.env.NODE_ENV = 'test'
    const calls = { users: 0, tags: 0, categories: 0 }
    const loaders = createRequestLoaders({
        usersByIds: async () => { calls.users += 1; return [] },
        tagsByIds: async () => { calls.tags += 1; return [] },
        categoriesByIds: async () => { calls.categories += 1; return [] },
    })
    const result = await graphql({
        schema: createCardFixtureSchema(),
        source: '{ cards { title } }',
        contextValue: { user: null, loaders },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        cards: [{ title: 'A' }, { title: 'B' }],
    })
    assert.deepEqual(calls, { users: 0, tags: 0, categories: 0 })
})

test('GraphQL card fields batch authors and tags across sibling blog results', async () => {
    process.env.NODE_ENV = 'test'
    const calls = { users: 0, tags: 0 }
    const requestLoaders = createRequestLoaders({
        usersByIds: async () => {
            calls.users += 1
            return [user(userIdB, 'User B'), user(userIdA, 'User A')]
        },
        tagsByIds: async () => {
            calls.tags += 1
            return [tag(tagIdB, 'Tag B'), tag(tagIdA, 'Tag A')]
        },
        categoriesByIds: async () => [],
    })
    const result = await graphql({
        schema: createCardFixtureSchema(),
        source: 'query { cards { title author { _id name username photo profile } tags { _id name slug } } }',
        contextValue: { user: null, loaders: requestLoaders },
    })

    assert.deepEqual(result.errors, undefined)
    const cards = JSON.parse(JSON.stringify(result.data)) as {
        cards: Array<{ title: string; author: { name: string }; tags: Array<{ name: string }> }>
    }
    assert.deepEqual(cards.cards.map((card) => ({
        title: card.title,
        author: card.author.name,
        tags: card.tags.map((entry) => entry.name),
    })), [
        { title: 'A', author: 'User A', tags: ['Tag A', 'Tag B'] },
        { title: 'B', author: 'User B', tags: ['Tag B', 'Tag A'] },
    ])
    assert.deepEqual(calls, { users: 1, tags: 1 })
})

test('GraphQL full-blog fields batch authors, tags, and categories', async () => {
    process.env.NODE_ENV = 'test'
    const calls = { users: 0, tags: 0, categories: 0 }
    const requestLoaders = createRequestLoaders({
        usersByIds: async () => {
            calls.users += 1
            return [user(userIdA, 'User A'), user(userIdB, 'User B')]
        },
        tagsByIds: async () => {
            calls.tags += 1
            return [tag(tagIdA, 'Tag A'), tag(tagIdB, 'Tag B')]
        },
        categoriesByIds: async () => {
            calls.categories += 1
            return [category(categoryId, 'Category A')]
        },
    })
    const fullBlogType = runtimeSchema.getType('PopulatedBlog')
    assert.ok(fullBlogType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'FullBlogLoaderFixtureQuery',
        fields: {
            blog: {
                type: fullBlogType,
                resolve: () => ({
                    _id: 'full-blog',
                    title: 'Full',
                    slug: 'full',
                    description: 'description',
                    body: 'body',
                    mtitle: 'title',
                    author: userIdA,
                    tags: [tagIdA, tagIdB],
                    categories: [categoryId],
                }),
            },
        },
    })
    const result = await graphql({
        schema: new GraphQLSchema({ query }),
        source: 'query { blog { author { name } tags { name } categories { name } } }',
        contextValue: { user: null, loaders: requestLoaders },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        blog: {
            author: { name: 'User A' },
            tags: [{ name: 'Tag A' }, { name: 'Tag B' }],
            categories: [{ name: 'Category A' }],
        },
    })
    assert.deepEqual(calls, { users: 1, tags: 1, categories: 1 })
})

test('malformed author refs fail at the non-null field boundary without broad queries', async () => {
    process.env.NODE_ENV = 'test'
    let userQueries = 0
    const loaders = createRequestLoaders({
        usersByIds: async () => { userQueries += 1; return [] },
        tagsByIds: async () => [],
        categoriesByIds: async () => [],
    })
    const cardType = runtimeSchema.getType('PopulatedCardBlog')
    assert.ok(cardType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'MalformedAuthorFixtureQuery',
        fields: {
            cards: {
                type: new GraphQLList(cardType),
                resolve: () => [{ _id: 'bad-blog', title: 'Bad', slug: 'bad', author: 'not-an-id', tags: [] }],
            },
        },
    })
    const result = await graphql({
        schema: new GraphQLSchema({ query }),
        source: '{ cards { author { name } } }',
        contextValue: { user: null, loaders },
    })

    assert.equal(result.errors?.[0]?.message, 'Blog author reference is unavailable')
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), { cards: [null] })
    assert.equal(userQueries, 0)
})

test('card fields pass populated references through without querying repositories', async () => {
    process.env.NODE_ENV = 'test'
    const calls = { users: 0, tags: 0 }
    const loaders = createRequestLoaders({
        usersByIds: async () => { calls.users += 1; return [] },
        tagsByIds: async () => { calls.tags += 1; return [] },
        categoriesByIds: async () => [],
    })
    const cardType = runtimeSchema.getType('PopulatedCardBlog')
    assert.ok(cardType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'PopulatedReferenceFixtureQuery',
        fields: {
            card: {
                type: cardType,
                resolve: () => ({
                    _id: 'blog-populated',
                    title: 'Populated',
                    slug: 'populated',
                    author: { _id: userIdA.toString(), name: 'Already Loaded', photo: 'photo', profile: 'profile' },
                    tags: [{ _id: tagIdA.toString(), name: 'Already Loaded', slug: 'loaded' }],
                }),
            },
        },
    })
    const result = await graphql({
        schema: new GraphQLSchema({ query }),
        source: '{ card { author { name } tags { name } } }',
        contextValue: { user: null, loaders },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        card: { author: { name: 'Already Loaded' }, tags: [{ name: 'Already Loaded' }] },
    })
    assert.deepEqual(calls, { users: 0, tags: 0 })
})
