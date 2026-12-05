import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { buildSchema, printSchema } from 'graphql'
import { createSchema } from '../src/utils/createSchema'

test('the checked-in GraphQL SDL snapshot matches the executable runtime schema', () => {
    process.env.NODE_ENV = 'test'
    const runtimeSchema = printSchema(createSchema())
    const snapshotPath = path.resolve(process.cwd(), 'src/schemas/schema.graphql')
    const snapshot = buildSchema(readFileSync(snapshotPath, 'utf8'))

    assert.equal(printSchema(snapshot), runtimeSchema)
})

test('public profile schema omits private email and relationship fields', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const publicUserFields = schema.getType('UserInfoResponse')

    assert.ok(publicUserFields && 'getFields' in publicUserFields)
    const fields = publicUserFields.getFields()
    assert.deepEqual(Object.keys(fields).sort(), [
        '_id',
        'about',
        'createdAt',
        'name',
        'photo',
        'username',
    ])

    const userType = schema.getType('User')
    assert.ok(userType && 'getFields' in userType)
    const internalUserFields = userType.getFields()
    assert.equal(internalUserFields.salt, undefined)
    assert.equal(internalUserFields.hashed_password, undefined)
    assert.equal(internalUserFields.resetPasswordLink, undefined)
})

test('conversation removal subscription is part of the additive GraphQL contract', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const subscriptionFields = schema.getSubscriptionType()?.getFields()

    assert.ok(subscriptionFields)
    assert.equal(subscriptionFields.conversationRemoved.type.toString(), 'String!')
    assert.deepEqual(
        subscriptionFields.blogPublished.args.map((arg) => arg.name),
        ['followingIds']
    )
    assert.deepEqual(
        subscriptionFields.userFollowed.args.map((arg) => arg.name),
        ['name']
    )
})

test('cursor pagination queries are additive and expose bounded page arguments', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const fields = schema.getQueryType()?.getFields()

    assert.ok(fields)
    assert.equal(fields.blogsPage.type.toString(), 'BlogCursorPage!')
    assert.equal(fields.searchBlogsPage.type.toString(), 'BlogCursorPage!')
    assert.equal(fields.blogCommentsPage.type.toString(), 'CommentCursorPage!')
    assert.equal(fields.commentRepliesPage.type.toString(), 'CommentReplyCursorPage!')
    assert.equal(fields.messagesPage.type.toString(), 'MessageCursorPage!')
    assert.equal(fields.conversationsPage.type.toString(), 'ConversationCursorPage!')
    assert.deepEqual(fields.blogsPage.args.map((arg) => arg.name).sort(), ['after', 'first'])
    assert.deepEqual(
        fields.searchBlogsPage.args.map((arg) => arg.name).sort(),
        ['after', 'first', 'query']
    )
    assert.deepEqual(
        fields.blogCommentsPage.args.map((arg) => arg.name).sort(),
        ['after', 'blogId', 'first']
    )
    assert.deepEqual(
        fields.commentRepliesPage.args.map((arg) => arg.name).sort(),
        ['after', 'commentId', 'first']
    )
    assert.deepEqual(
        fields.messagesPage.args.map((arg) => arg.name).sort(),
        ['after', 'conversationId', 'first']
    )
    assert.deepEqual(
        fields.conversationsPage.args.map((arg) => arg.name).sort(),
        ['after', 'first']
    )
    assert.equal(fields.messages.type.toString(), '[Message!]!')
    assert.equal(fields.conversations.type.toString(), '[Conversation!]!')
})

test('password reset contract requires a token, not an account identifier', () => {
    process.env.NODE_ENV = 'test'
    const schema = createSchema()
    const resetArgs = schema
        .getMutationType()
        ?.getFields().resetPassword.args.map((arg) => arg.name)

    assert.deepEqual(resetArgs?.sort(), ['password', 'token'])
})
