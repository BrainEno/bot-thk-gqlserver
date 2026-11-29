import assert from 'node:assert/strict'
import test from 'node:test'
import { AuthenticationError } from '../src/errors/graphqlErrors'
import ConversationResolvers from '../src/resolvers/ConversationResolvers'
import MessageResolvers from '../src/resolvers/MessageResolvers'

test('message pagination rejects anonymous callers before querying MongoDB', async () => {
    const resolver = new MessageResolvers()

    await assert.rejects(
        resolver.messagesPage({ user: null } as never, 'conversation-id'),
        AuthenticationError
    )
})

test('conversation pagination rejects anonymous callers before querying MongoDB', async () => {
    const resolver = new ConversationResolvers()

    await assert.rejects(
        resolver.conversationsPage({ user: null } as never),
        AuthenticationError
    )
})
