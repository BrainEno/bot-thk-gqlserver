import assert from 'node:assert/strict'
import test from 'node:test'
import {
    graphql,
    GraphQLList,
    GraphQLObjectType,
    GraphQLSchema,
} from 'graphql'
import { Types } from 'mongoose'
import { MessageModel } from '../src/models'
import { ConversationModel, ParticipantModel, UserModel } from '../src/models'
import {
    createRequestLoaders,
    MAX_REFERENCE_BATCH_SIZE,
    RequestLoaders,
} from '../src/services/requestLoaders'
import { resolveReference, resolveReferenceList, sourceField } from '../src/services/resolveReferences'
import { createSchema } from '../src/utils/createSchema'

const conversationIds = [
    new Types.ObjectId('810000000000000000000001'),
    new Types.ObjectId('810000000000000000000002'),
]
const participantIds = [
    new Types.ObjectId('820000000000000000000001'),
    new Types.ObjectId('820000000000000000000002'),
    new Types.ObjectId('820000000000000000000003'),
]
const messageIds = [
    new Types.ObjectId('830000000000000000000001'),
    new Types.ObjectId('830000000000000000000002'),
    new Types.ObjectId('830000000000000000000003'),
]
const userIds = [
    new Types.ObjectId('840000000000000000000001'),
    new Types.ObjectId('840000000000000000000002'),
    new Types.ObjectId('840000000000000000000003'),
]

const makeUser = (index: number) => new UserModel({
    _id: userIds[index],
    username: `member-${index + 1}`,
    name: `Member ${index + 1}`,
    email: `private-${index + 1}@example.test`,
    profile: `https://example.test/member-${index + 1}`,
    photo: `https://example.test/member-${index + 1}.png`,
    hashed_password: `hash-${index + 1}`,
    salt: `salt-${index + 1}`,
})

const makeParticipant = (index: number, userIndex: number, conversationIndex = 0) =>
    new ParticipantModel({
        _id: participantIds[index],
        user: userIds[userIndex],
        userId: userIds[userIndex].toString(),
        conversation: conversationIds[conversationIndex],
        conversationId: conversationIds[conversationIndex].toString(),
        hasSeenLatestMessage: index !== 1,
    })

const makeMessage = (index: number, senderIndex: number, conversationIndex = 0) =>
    new MessageModel({
        _id: messageIds[index],
        sender: userIds[senderIndex],
        senderId: userIds[senderIndex].toString(),
        conversation: conversationIds[conversationIndex],
        conversationId: conversationIds[conversationIndex].toString(),
        body: `Message ${index + 1}`,
        createdAt: new Date(`2025-01-0${index + 1}T00:00:00.000Z`),
        updatedAt: new Date(`2025-01-0${index + 1}T00:00:00.000Z`),
    })

const conversationRoots = [
    new ConversationModel({
        _id: conversationIds[0],
        participantUserIds: [userIds[0].toString(), userIds[1].toString()],
        participants: [participantIds[0], participantIds[1]],
        messages: [messageIds[0], messageIds[1]],
        latestMessage: messageIds[1],
    }),
    new ConversationModel({
        _id: conversationIds[1],
        participantUserIds: [userIds[1].toString(), userIds[2].toString()],
        participants: [participantIds[1], participantIds[2]],
        messages: [messageIds[1], messageIds[2]],
        latestMessage: messageIds[2],
    }),
]

const makeSchema = () => {
    const runtimeSchema = createSchema()
    const conversationType = runtimeSchema.getType('Conversation')
    assert.ok(conversationType instanceof GraphQLObjectType)
    const query = new GraphQLObjectType({
        name: 'ConversationReferenceFixtureQuery',
        fields: {
            conversations: {
                type: new GraphQLList(conversationType),
                resolve: (_source, _args, context) => context.roots,
            },
            one: {
                type: conversationType,
                resolve: (_source, _args, context) => context.roots[0],
            },
        },
    })
    return new GraphQLSchema({ query })
}

const emptyRepositories = () => ({
    usersByIds: async () => [],
    tagsByIds: async () => [],
    categoriesByIds: async () => [],
    conversationsByIds: async () => [],
    messagesByIds: async () => [],
    participantsByIds: async () => [],
})

const makeRepositories = (calls: Record<string, string[][]>) => ({
    ...emptyRepositories(),
    usersByIds: async (ids: Types.ObjectId[]) => {
        calls.users.push(ids.map(String))
        return [makeUser(2), makeUser(1), makeUser(0)]
    },
    participantsByIds: async (ids: Types.ObjectId[]) => {
        calls.participants.push(ids.map(String))
        return [makeParticipant(2, 2, 1), makeParticipant(0, 0), makeParticipant(1, 1)]
    },
    messagesByIds: async (ids: Types.ObjectId[]) => {
        calls.messages.push(ids.map(String))
        return [makeMessage(2, 2, 1), makeMessage(0, 0), makeMessage(1, 1)]
    },
})

const graphSchema = makeSchema()

test('conversation GraphQL fields batch participants, messages, and users across sibling roots', async () => {
    const calls = { users: [] as string[][], participants: [] as string[][], messages: [] as string[][] }
    const loaders = createRequestLoaders(makeRepositories(calls))
    const result = await graphql({
        schema: graphSchema,
        source: `query {
            conversations {
                participants { user { _id name username email } userId hasSeenLatestMessage }
                messages { _id body sender { _id name } }
                latestMessage { _id body sender { name } }
            }
        }`,
        contextValue: { user: null, loaders, roots: conversationRoots },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        conversations: [
            {
                participants: [
                    { user: { _id: userIds[0].toString(), name: 'Member 1', username: 'member-1', email: null }, userId: userIds[0].toString(), hasSeenLatestMessage: true },
                    { user: { _id: userIds[1].toString(), name: 'Member 2', username: 'member-2', email: null }, userId: userIds[1].toString(), hasSeenLatestMessage: false },
                ],
                messages: [
                    { _id: messageIds[0].toString(), body: 'Message 1', sender: { _id: userIds[0].toString(), name: 'Member 1' } },
                    { _id: messageIds[1].toString(), body: 'Message 2', sender: { _id: userIds[1].toString(), name: 'Member 2' } },
                ],
                latestMessage: { _id: messageIds[1].toString(), body: 'Message 2', sender: { name: 'Member 2' } },
            },
            {
                participants: [
                    { user: { _id: userIds[1].toString(), name: 'Member 2', username: 'member-2', email: null }, userId: userIds[1].toString(), hasSeenLatestMessage: false },
                    { user: { _id: userIds[2].toString(), name: 'Member 3', username: 'member-3', email: null }, userId: userIds[2].toString(), hasSeenLatestMessage: true },
                ],
                messages: [
                    { _id: messageIds[1].toString(), body: 'Message 2', sender: { _id: userIds[1].toString(), name: 'Member 2' } },
                    { _id: messageIds[2].toString(), body: 'Message 3', sender: { _id: userIds[2].toString(), name: 'Member 3' } },
                ],
                latestMessage: { _id: messageIds[2].toString(), body: 'Message 3', sender: { name: 'Member 3' } },
            },
        ],
    })
    assert.deepEqual(calls.participants, [[participantIds[0].toString(), participantIds[1].toString(), participantIds[2].toString()]])
    assert.deepEqual(calls.messages, [[messageIds[0].toString(), messageIds[1].toString(), messageIds[2].toString()]])
    assert.deepEqual(calls.users, [[userIds[0].toString(), userIds[1].toString(), userIds[2].toString()]])
})

test('omitted conversation relation selections issue no participant, message, or user reads', async () => {
    const calls = { users: [] as string[][], participants: [] as string[][], messages: [] as string[][] }
    const result = await graphql({
        schema: graphSchema,
        source: '{ conversations { _id participantUserIds } }',
        contextValue: {
            user: null,
            loaders: createRequestLoaders(makeRepositories(calls)),
            roots: conversationRoots,
        },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(calls, { users: [], participants: [], messages: [] })
})

test('selecting only participant state does not load participant accounts', async () => {
    const calls = { users: [] as string[][], participants: [] as string[][], messages: [] as string[][] }
    const result = await graphql({
        schema: graphSchema,
        source: '{ one { participants { userId hasSeenLatestMessage } } }',
        contextValue: {
            user: null,
            loaders: createRequestLoaders(makeRepositories(calls)),
            roots: conversationRoots,
        },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(calls.participants, [[participantIds[0].toString(), participantIds[1].toString()]])
    assert.deepEqual(calls.users, [])
    assert.deepEqual(calls.messages, [])
})

test('participant conversation back-references batch through the conversation loader', async () => {
    const calls = { conversations: [] as string[][] }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        conversationsByIds: async (ids) => {
            calls.conversations.push(ids.map(String))
            return [conversationRoots[0]]
        },
        participantsByIds: async () => [makeParticipant(0, 0), makeParticipant(1, 1)],
    })
    const result = await graphql({
        schema: graphSchema,
        source: '{ one { participants { userId conversation { _id } } } }',
        contextValue: { user: null, loaders, roots: conversationRoots },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(JSON.parse(JSON.stringify(result.data)), {
        one: {
            participants: [
                { userId: userIds[0].toString(), conversation: { _id: conversationIds[0].toString() } },
                { userId: userIds[1].toString(), conversation: { _id: conversationIds[0].toString() } },
            ],
        },
    })
    assert.deepEqual(calls.conversations, [[conversationIds[0].toString()]])
})

test('selecting conversation messages but not senders avoids user loader reads', async () => {
    const calls = { users: [] as string[][], participants: [] as string[][], messages: [] as string[][] }
    const result = await graphql({
        schema: graphSchema,
        source: '{ one { messages { body senderId } latestMessage { body } } }',
        contextValue: {
            user: null,
            loaders: createRequestLoaders(makeRepositories(calls)),
            roots: conversationRoots,
        },
    })

    assert.deepEqual(result.errors, undefined)
    assert.deepEqual(calls.messages, [[messageIds[0].toString(), messageIds[1].toString()]])
    assert.deepEqual(calls.users, [])
    assert.deepEqual(calls.participants, [])
})

test('conversation source fields support TypeGraphQL converted documents', () => {
    const source = {
        _doc: {
            participants: [participantIds[0]],
            messages: [messageIds[0]],
            latestMessage: messageIds[1],
        },
    }

    assert.deepEqual(sourceField(source, 'participants'), [participantIds[0]])
    assert.deepEqual(sourceField(source, 'messages'), [messageIds[0]])
    assert.equal(sourceField(source, 'latestMessage'), messageIds[1])
    assert.equal(sourceField(source, 'missing'), undefined)
})

test('source field resolution prefers the class-converted field over the original document data', () => {
    const source = {
        participants: [participantIds[1]],
        _doc: { participants: [participantIds[0]] },
    }

    assert.deepEqual(sourceField(source, 'participants'), [participantIds[1]])
})

test('source field resolution preserves an explicit null instead of resurrecting stale document data', () => {
    const source = {
        latestMessage: null,
        _doc: { latestMessage: messageIds[0] },
    }

    assert.equal(sourceField(source, 'latestMessage'), null)
})

test('list resolver filters deleted participant and message records without reordering remaining references', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => [makeParticipant(2, 2), makeParticipant(0, 0)],
        messagesByIds: async () => [makeMessage(2, 2), makeMessage(0, 0)],
    })
    const participants = await resolveReferenceList(
        [participantIds[2], participantIds[1], participantIds[0]],
        loaders.participants
    )
    const messages = await resolveReferenceList(
        [messageIds[2], messageIds[1], messageIds[0]],
        loaders.messages
    )

    assert.deepEqual(participants.map((entry) => entry._id.toString()), [participantIds[2].toString(), participantIds[0].toString()])
    assert.deepEqual(messages.map((entry) => entry._id.toString()), [messageIds[2].toString(), messageIds[0].toString()])
})

test('single latest-message resolver returns null for absent or deleted references', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        messagesByIds: async () => [],
    })

    assert.equal(await resolveReference(undefined, loaders.messages), null)
    assert.equal(await resolveReference(messageIds[0], loaders.messages), null)
})

test('unordered participant and message repository results restore requested key order', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => [makeParticipant(2, 2), makeParticipant(0, 0), makeParticipant(1, 1)],
        messagesByIds: async () => [makeMessage(2, 2), makeMessage(0, 0), makeMessage(1, 1)],
    })

    const participants = await loaders.participants.loadMany([
        participantIds[1].toString(),
        participantIds[2].toString(),
        participantIds[0].toString(),
    ])
    const messages = await loaders.messages.loadMany([
        messageIds[1].toString(),
        messageIds[2].toString(),
        messageIds[0].toString(),
    ])

    assert.deepEqual(participants.map((item) => item instanceof Error ? item : item?._id.toString()), [
        participantIds[1].toString(), participantIds[2].toString(), participantIds[0].toString(),
    ])
    assert.deepEqual(messages.map((item) => item instanceof Error ? item : item?._id.toString()), [
        messageIds[1].toString(), messageIds[2].toString(), messageIds[0].toString(),
    ])
})

test('participant and message loaders deduplicate duplicate references within one request', async () => {
    const calls = { participants: [] as string[][], messages: [] as string[][] }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            calls.participants.push(ids.map(String))
            return [makeParticipant(0, 0)]
        },
        messagesByIds: async (ids) => {
            calls.messages.push(ids.map(String))
            return [makeMessage(0, 0)]
        },
    })

    const [participantA, participantB, messageA, messageB] = await Promise.all([
        loaders.participants.load(participantIds[0].toString()),
        loaders.participants.load(participantIds[0].toString()),
        loaders.messages.load(messageIds[0].toString()),
        loaders.messages.load(messageIds[0].toString()),
    ])

    assert.equal(participantA, participantB)
    assert.equal(messageA, messageB)
    assert.deepEqual(calls.participants, [[participantIds[0].toString()]])
    assert.deepEqual(calls.messages, [[messageIds[0].toString()]])
})

test('distinct request loader sets do not share conversation relation cache entries', async () => {
    const firstCalls: string[][] = []
    const secondCalls: string[][] = []
    const first = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            firstCalls.push(ids.map(String))
            return [makeParticipant(0, 0)]
        },
    })
    const second = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            secondCalls.push(ids.map(String))
            return [makeParticipant(0, 0)]
        },
    })

    await Promise.all([
        first.participants.load(participantIds[0].toString()),
        second.participants.load(participantIds[0].toString()),
    ])

    assert.equal(firstCalls.length, 1)
    assert.equal(secondCalls.length, 1)
})

test('participant and message batch failures are not cached and can be retried', async () => {
    let participantAttempts = 0
    let messageAttempts = 0
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => {
            participantAttempts += 1
            if (participantAttempts === 1) throw new Error('temporary participant failure')
            return [makeParticipant(0, 0)]
        },
        messagesByIds: async () => {
            messageAttempts += 1
            if (messageAttempts === 1) throw new Error('temporary message failure')
            return [makeMessage(0, 0)]
        },
    })

    await assert.rejects(loaders.participants.load(participantIds[0].toString()), /temporary participant failure/)
    await assert.rejects(loaders.messages.load(messageIds[0].toString()), /temporary message failure/)
    assert.equal((await loaders.participants.load(participantIds[0].toString()))?._id.toString(), participantIds[0].toString())
    assert.equal((await loaders.messages.load(messageIds[0].toString()))?._id.toString(), messageIds[0].toString())
    assert.equal(participantAttempts, 2)
    assert.equal(messageAttempts, 2)
})

test('batch-limit segmentation bounds large participant and message lookups without truncating results', async () => {
    const participantBatchSizes: number[] = []
    const messageBatchSizes: number[] = []
    const participantStart = 0x1000
    const messageStart = 0x2000
    const participantRefs = Array.from({ length: MAX_REFERENCE_BATCH_SIZE + 17 }, (_, index) =>
        new Types.ObjectId((participantStart + index).toString(16).padStart(24, '0'))
    )
    const messageRefs = Array.from({ length: MAX_REFERENCE_BATCH_SIZE + 9 }, (_, index) =>
        new Types.ObjectId((messageStart + index).toString(16).padStart(24, '0'))
    )
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            participantBatchSizes.push(ids.length)
            return ids.map((id, index) => new ParticipantModel({
                _id: id,
                user: userIds[index % userIds.length],
                userId: userIds[index % userIds.length].toString(),
                hasSeenLatestMessage: true,
            }))
        },
        messagesByIds: async (ids) => {
            messageBatchSizes.push(ids.length)
            return ids.map((id, index) => new MessageModel({
                _id: id,
                sender: userIds[index % userIds.length],
                senderId: userIds[index % userIds.length].toString(),
                body: `large batch ${index}`,
            }))
        },
    })

    const [participants, messages] = await Promise.all([
        loaders.participants.loadMany(participantRefs.map(String)),
        loaders.messages.loadMany(messageRefs.map(String)),
    ])

    assert.deepEqual(participantBatchSizes, [MAX_REFERENCE_BATCH_SIZE, 17])
    assert.deepEqual(messageBatchSizes, [MAX_REFERENCE_BATCH_SIZE, 9])
    assert.equal(participants.length, participantRefs.length)
    assert.equal(messages.length, messageRefs.length)
    assert.equal(participants.some((item) => item instanceof Error), false)
    assert.equal(messages.some((item) => item instanceof Error), false)
})

test('participant batch size is independently bounded when only one relation is requested', async () => {
    const batchSizes: number[] = []
    const references = Array.from({ length: MAX_REFERENCE_BATCH_SIZE * 2 + 1 }, (_, index) =>
        new Types.ObjectId((0x3000 + index).toString(16).padStart(24, '0'))
    )
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            batchSizes.push(ids.length)
            return ids.map((id) => new ParticipantModel({
                _id: id,
                user: userIds[0],
                userId: userIds[0].toString(),
                hasSeenLatestMessage: false,
            }))
        },
    })

    const result = await loaders.participants.loadMany(references.map(String))

    assert.deepEqual(batchSizes, [MAX_REFERENCE_BATCH_SIZE, MAX_REFERENCE_BATCH_SIZE, 1])
    assert.equal(result.length, references.length)
})

test('malformed reference IDs fail closed while valid zero-valued ObjectIds remain queryable', async () => {
    const calls: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            calls.push(ids.map(String))
            return []
        },
    })
    const zeroId = new Types.ObjectId('000000000000000000000000')

    const malformed = await resolveReference('not-an-object-id', loaders.participants)
    const missingButValid = await resolveReference(zeroId, loaders.participants)

    assert.equal(malformed, null)
    assert.equal(missingButValid, null)
    assert.deepEqual(calls, [[zeroId.toString()]])
})

test('malformed references in a list are dropped while valid keys keep their original order', async () => {
    const calls: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            calls.push(ids.map(String))
            return ids.map((id, index) => new ParticipantModel({
                _id: id,
                user: userIds[index % userIds.length],
                userId: userIds[index % userIds.length].toString(),
                hasSeenLatestMessage: true,
            }))
        },
    })
    const result = await resolveReferenceList(
        ['broken-id', participantIds[2], null, participantIds[0]],
        loaders.participants
    )

    assert.deepEqual(result.map((item) => item._id.toString()), [participantIds[2].toString(), participantIds[0].toString()])
    assert.deepEqual(calls, [[participantIds[2].toString(), participantIds[0].toString()]])
})

test('already populated participant and message objects pass through without database reads', async () => {
    const reads = { participants: 0, messages: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => { reads.participants += 1; return [] },
        messagesByIds: async () => { reads.messages += 1; return [] },
    })
    const populatedParticipant = { _id: participantIds[0], userId: userIds[0].toString(), hasSeenLatestMessage: true, populated: () => userIds[0] }
    const populatedMessage = { _id: messageIds[0], body: 'already populated', populated: () => userIds[0] }

    const [participant, message] = await Promise.all([
        resolveReference(populatedParticipant, loaders.participants),
        resolveReference(populatedMessage, loaders.messages),
    ])

    assert.equal(participant, populatedParticipant)
    assert.equal(message, populatedMessage)
    assert.deepEqual(reads, { participants: 0, messages: 0 })
})

test('mutation callers can invalidate and prime participant and message caches', async () => {
    let participantReads = 0
    let messageReads = 0
    const updatedParticipant = new ParticipantModel({
        _id: participantIds[0],
        user: userIds[1],
        userId: userIds[1].toString(),
        hasSeenLatestMessage: false,
    })
    const updatedMessage = new MessageModel({
        _id: messageIds[0],
        sender: userIds[1],
        senderId: userIds[1].toString(),
        body: 'updated body',
    })
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => { participantReads += 1; return [makeParticipant(0, 0)] },
        messagesByIds: async () => { messageReads += 1; return [makeMessage(0, 0)] },
    })
    await loaders.participants.load(participantIds[0].toString())
    await loaders.messages.load(messageIds[0].toString())

    loaders.participants.clear(participantIds[0].toString()).prime(participantIds[0].toString(), updatedParticipant)
    loaders.messages.clear(messageIds[0].toString()).prime(messageIds[0].toString(), updatedMessage)

    assert.equal((await loaders.participants.load(participantIds[0].toString()))?.userId, userIds[1].toString())
    assert.equal((await loaders.messages.load(messageIds[0].toString()))?.body, 'updated body')
    assert.equal(participantReads, 1)
    assert.equal(messageReads, 1)
})

test('missing participant and message references map to null at each exact key position', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => [makeParticipant(2, 2)],
        messagesByIds: async () => [makeMessage(2, 2)],
    })

    const [participants, messages] = await Promise.all([
        loaders.participants.loadMany([participantIds[0].toString(), participantIds[2].toString()]),
        loaders.messages.loadMany([messageIds[0].toString(), messageIds[2].toString()]),
    ])

    assert.deepEqual(participants.map((item) => item instanceof Error ? item : item?._id.toString() ?? null), [null, participantIds[2].toString()])
    assert.deepEqual(messages.map((item) => item instanceof Error ? item : item?._id.toString() ?? null), [null, messageIds[2].toString()])
})

test('mixed participant and message batches preserve caller key identity across mixed ObjectId forms', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => ids.map((id) => new ParticipantModel({
            _id: id,
            user: userIds[0],
            userId: userIds[0].toString(),
            hasSeenLatestMessage: true,
        })),
        messagesByIds: async (ids) => ids.map((id) => new MessageModel({
            _id: id,
            sender: userIds[0],
            senderId: userIds[0].toString(),
            body: 'mixed key',
        })),
    })

    const [participant, message] = await Promise.all([
        resolveReference({ _id: participantIds[1].toString() }, loaders.participants),
        resolveReference({ _id: messageIds[1] }, loaders.messages),
    ])

    assert.equal(participant?._id.toString(), participantIds[1].toString())
    assert.equal(message?._id.toString(), messageIds[1].toString())
})

test('conversation field resolver data retains every participant and message reference without paging truncation', async () => {
    const manyParticipantIds = Array.from({ length: 24 }, (_, index) =>
        new Types.ObjectId((0x4000 + index).toString(16).padStart(24, '0'))
    )
    const manyMessageIds = Array.from({ length: 31 }, (_, index) =>
        new Types.ObjectId((0x5000 + index).toString(16).padStart(24, '0'))
    )
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => ids.map((id) => new ParticipantModel({
            _id: id,
            user: userIds[0],
            userId: userIds[0].toString(),
            hasSeenLatestMessage: false,
        })),
        messagesByIds: async (ids) => ids.map((id, index) => new MessageModel({
            _id: id,
            sender: userIds[0],
            senderId: userIds[0].toString(),
            body: `message-${index}`,
        })),
    })
    const root = new ConversationModel({
        _id: conversationIds[0],
        participants: manyParticipantIds,
        messages: manyMessageIds,
    })

    const [participants, messages] = await Promise.all([
        resolveReferenceList(sourceField(root, 'participants') as unknown[], loaders.participants),
        resolveReferenceList(sourceField(root, 'messages') as unknown[], loaders.messages),
    ])

    assert.equal(participants.length, manyParticipantIds.length)
    assert.equal(messages.length, manyMessageIds.length)
    assert.deepEqual(participants.map((item) => item._id.toString()), manyParticipantIds.map(String))
    assert.deepEqual(messages.map((item) => item._id.toString()), manyMessageIds.map(String))
})

test('GraphQL non-null participant user boundary reports missing accounts rather than fabricating values', async () => {
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => [makeParticipant(0, 0)],
        usersByIds: async () => [],
    })
    const result = await graphql({
        schema: graphSchema,
        source: '{ one { participants { user { name } } } }',
        contextValue: { user: null, loaders, roots: conversationRoots },
    })

    assert.ok(result.errors?.some((error) => error.message === 'Conversation participant user is unavailable'))
    assert.equal(result.data?.one, null)
})

test('empty conversation reference arrays return immediately and do not call repository adapters', async () => {
    const reads = { participants: 0, messages: 0 }
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async () => { reads.participants += 1; return [] },
        messagesByIds: async () => { reads.messages += 1; return [] },
    })

    assert.deepEqual(await resolveReferenceList([], loaders.participants), [])
    assert.deepEqual(await resolveReferenceList(undefined, loaders.messages), [])
    assert.deepEqual(reads, { participants: 0, messages: 0 })
})

test('null latest-message references resolve without attempting an ObjectId lookup', async () => {
    const requested: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        messagesByIds: async (ids) => { requested.push(ids.map(String)); return [] },
    })

    assert.equal(await resolveReference(null, loaders.messages), null)
    assert.deepEqual(requested, [])
})

test('request loader construction keeps earlier blog and conversation repositories independent', async () => {
    const requested = { users: [] as string[][], tags: [] as string[][], categories: [] as string[][], participants: [] as string[][] }
    const loaders: RequestLoaders = createRequestLoaders({
        ...emptyRepositories(),
        usersByIds: async (ids) => { requested.users.push(ids.map(String)); return [makeUser(0)] },
        tagsByIds: async (ids) => { requested.tags.push(ids.map(String)); return [] },
        categoriesByIds: async (ids) => { requested.categories.push(ids.map(String)); return [] },
        participantsByIds: async (ids) => { requested.participants.push(ids.map(String)); return [makeParticipant(0, 0)] },
    })

    await Promise.all([
        loaders.users.load(userIds[0].toString()),
        loaders.tags.load('850000000000000000000001'),
        loaders.categories.load('860000000000000000000001'),
        loaders.participants.load(participantIds[0].toString()),
    ])

    assert.deepEqual(requested.users, [[userIds[0].toString()]])
    assert.deepEqual(requested.tags, [['850000000000000000000001']])
    assert.deepEqual(requested.categories, [['860000000000000000000001']])
    assert.deepEqual(requested.participants, [[participantIds[0].toString()]])
})

test('conversation fields are resolved with a per-operation cache across repeated GraphQL executions', async () => {
    const participantReads: string[][] = []
    const loaders = createRequestLoaders({
        ...emptyRepositories(),
        participantsByIds: async (ids) => {
            participantReads.push(ids.map(String))
            return ids.map((id, index) => new ParticipantModel({
                _id: id,
                user: userIds[index % userIds.length],
                userId: userIds[index % userIds.length].toString(),
                hasSeenLatestMessage: true,
            }))
        },
    })
    const rootSet = [conversationRoots[0], conversationRoots[0]]
    const result = await graphql({
        schema: graphSchema,
        source: '{ conversations { participants { userId } } }',
        contextValue: { user: null, loaders, roots: rootSet },
    })

    assert.deepEqual(result.errors, undefined)
    assert.equal(participantReads.length, 1)
    assert.deepEqual(participantReads[0], [participantIds[0].toString(), participantIds[1].toString()])
})

test('Conversation entity reference fields no longer trigger schema autopopulate', () => {
    assert.equal(ConversationModel.schema.path('participants')?.options.autopopulate, undefined)
    assert.equal(ConversationModel.schema.path('messages')?.options.autopopulate, undefined)
    assert.equal(ConversationModel.schema.path('latestMessage')?.options.autopopulate, undefined)
})
