import assert from 'node:assert/strict'
import test from 'node:test'
import jwt from 'jsonwebtoken'
import type { Request, Response } from 'express'
import type { Request as SSERequest } from 'graphql-sse'
import { context, getDynamicContext } from '../src/context/typeGraphQLContext'

const previousSecret = process.env.ACCESS_TOKEN_SECRET
const secret = 'request-context-test-secret-long-enough'

const restoreSecret = () => {
    if (previousSecret === undefined) delete process.env.ACCESS_TOKEN_SECRET
    else process.env.ACCESS_TOKEN_SECRET = previousSecret
}

test('HTTP GraphQL contexts authenticate and create independent request-local loaders', async () => {
    process.env.ACCESS_TOKEN_SECRET = secret
    const token = jwt.sign({
        _id: '780000000000000000000001',
        name: 'Context User',
        username: 'context-user',
        role: '0',
        tokenVersion: 2,
    }, secret)

    try {
        const makeContext = async (requestId: string) => context({
            req: { headers: { authorization: `Bearer ${token}` } } as Request,
            res: { locals: { requestId } } as unknown as Response,
        })
        const first = await makeContext('request-a')
        const second = await makeContext('request-b')

        assert.equal(first.user?.username, 'context-user')
        assert.equal(first.requestId, 'request-a')
        assert.equal(second.requestId, 'request-b')
        assert.notEqual(first.loaders, second.loaders)
        assert.notEqual(first.loaders.users, second.loaders.users)
        assert.notEqual(first.loaders.tags, second.loaders.tags)
    } finally {
        restoreSecret()
    }
})

test('anonymous and invalid-token requests still receive isolated empty-principal loaders', async () => {
    process.env.ACCESS_TOKEN_SECRET = secret
    try {
        const makeContext = (authorization?: string) => context({
            req: { headers: authorization ? { authorization } : {} } as Request,
            res: { locals: {} } as unknown as Response,
        })
        const anonymous = await makeContext()
        const invalidToken = await makeContext('Bearer malformed-token')

        assert.equal(anonymous.user, null)
        assert.equal(invalidToken.user, null)
        assert.ok(anonymous.loaders.users)
        assert.ok(invalidToken.loaders.users)
        assert.notEqual(anonymous.loaders.users, invalidToken.loaders.users)
    } finally {
        restoreSecret()
    }
})

test('SSE GraphQL contexts use the same auth rules and isolated loader lifecycle', async () => {
    process.env.ACCESS_TOKEN_SECRET = secret
    const token = jwt.sign({
        _id: '780000000000000000000002',
        name: 'Stream User',
        username: 'stream-user',
        role: '0',
        tokenVersion: 3,
    }, secret)

    try {
        const makeContext = () => getDynamicContext({
            headers: new Headers({ authorization: `Bearer ${token}` }),
        } as unknown as SSERequest)
        const first = await makeContext()
        const second = await makeContext()

        assert.equal(first.user?.username, 'stream-user')
        assert.notEqual(first.loaders, second.loaders)
        assert.notEqual(first.loaders.users, second.loaders.users)
    } finally {
        restoreSecret()
    }
})
