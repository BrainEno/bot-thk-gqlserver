import assert from 'node:assert/strict'
import test from 'node:test'
import { Types } from 'mongoose'
import { canViewPrivateUserFields } from '../src/services/userFieldAccess'
import { UserPayload } from '../src/types'

const targetId = new Types.ObjectId('710000000000000000000001')
const otherId = new Types.ObjectId('710000000000000000000002')

const principal = (id: unknown, role: unknown = '0'): UserPayload =>
    ({
        _id: id,
        name: 'Shared display name',
        username: 'shared-username',
        role,
        tokenVersion: 0,
    }) as UserPayload

type AccessCase = {
    name: string
    targetId: unknown
    viewer: UserPayload | null | undefined
    expected: boolean
}

const cases: AccessCase[] = [
    {
        name: 'anonymous viewer',
        targetId,
        viewer: null,
        expected: false,
    },
    {
        name: 'missing viewer context',
        targetId,
        viewer: undefined,
        expected: false,
    },
    {
        name: 'owner with a Mongo ObjectId',
        targetId,
        viewer: principal(targetId),
        expected: true,
    },
    {
        name: 'owner with a token string ID',
        targetId,
        viewer: principal(targetId.toHexString()),
        expected: true,
    },
    {
        name: 'unrecognized populated ID wrapper',
        targetId,
        viewer: principal({ _id: targetId }),
        expected: false,
    },
    {
        name: 'unrelated ordinary account',
        targetId,
        viewer: principal(otherId),
        expected: false,
    },
    {
        name: 'administrator inspecting another account',
        targetId,
        viewer: principal(otherId, '1'),
        expected: true,
    },
    {
        name: 'administrator inspecting their own account',
        targetId,
        viewer: principal(targetId, '1'),
        expected: true,
    },
    {
        name: 'administrator claim with an empty ID',
        targetId,
        viewer: principal('', '1'),
        expected: false,
    },
    {
        name: 'administrator claim with no ID',
        targetId,
        viewer: principal(undefined, '1'),
        expected: false,
    },
    {
        name: 'noncanonical administrator role',
        targetId,
        viewer: principal(otherId, '01'),
        expected: false,
    },
    {
        name: 'numeric role is not a signed administrator claim',
        targetId,
        viewer: principal(otherId, 1),
        expected: false,
    },
    {
        name: 'matching display name does not grant access',
        targetId,
        viewer: principal(otherId),
        expected: false,
    },
    {
        name: 'target without an identity',
        targetId: undefined,
        viewer: principal(targetId),
        expected: false,
    },
    {
        name: 'empty target identity',
        targetId: '',
        viewer: principal(''),
        expected: false,
    },
]

test('the user-field access decision matrix fails closed for invalid principals', () => {
    for (const scenario of cases) {
        assert.equal(
            canViewPrivateUserFields({ _id: scenario.targetId }, scenario.viewer),
            scenario.expected,
            scenario.name
        )
    }
})

test('the access decision depends only on account IDs and the canonical role', () => {
    const account = {
        _id: targetId,
        name: 'Shared display name',
        username: 'shared-username',
    }
    const strangerWithMatchingLabels = {
        ...principal(otherId),
        name: account.name,
        username: account.username,
    }
    const unrelatedAdmin = {
        ...principal(otherId, '1'),
        name: 'Different name',
        username: 'different-username',
    }

    assert.equal(canViewPrivateUserFields(account, strangerWithMatchingLabels), false)
    assert.equal(canViewPrivateUserFields(account, unrelatedAdmin), true)
})

test('a target with an unusable object ID cannot be matched by a viewer', () => {
    const invalidId = { toString: () => '[object Object]' }

    assert.equal(
        canViewPrivateUserFields({ _id: invalidId }, principal(invalidId)),
        false
    )
    assert.equal(
        canViewPrivateUserFields({ _id: invalidId }, principal(otherId, '1')),
        false
    )
})

test('empty and non-string principal identities cannot trigger the same-account branch', () => {
    const invalidIdentities: unknown[] = [undefined, null, '', 0, false, {}]

    for (const id of invalidIdentities) {
        assert.equal(
            canViewPrivateUserFields({ _id: targetId }, principal(id)),
            false,
            `identity ${String(id)} must not match a Mongo account ID`
        )
    }
})

test('administrator override is independent from the target identity representation', () => {
    const targetRepresentations: unknown[] = [
        targetId,
        targetId.toHexString(),
    ]

    for (const target of targetRepresentations) {
        assert.equal(
            canViewPrivateUserFields({ _id: target }, principal(otherId, '1')),
            true,
            `a valid account ID ${String(target)} remains inspectable by administrators`
        )
    }
})
