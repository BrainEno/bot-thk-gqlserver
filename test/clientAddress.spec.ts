import assert from 'node:assert/strict'
import test from 'node:test'
import type { Request } from 'express'
import { getClientAddress } from '../src/utils/clientAddress'

type ClientAddressRequest = Pick<Request, 'ip' | 'socket'>

const requestWith = (
    ip: string | undefined,
    remoteAddress: string | undefined
): ClientAddressRequest => ({
    ip,
    socket: { remoteAddress } as Request['socket'],
}) as ClientAddressRequest

test('uses Express-resolved request IP when available', () => {
    assert.equal(getClientAddress(requestWith('198.51.100.10', '10.0.0.2')), '198.51.100.10')
})

test('falls back to the transport address when Express has no resolved IP', () => {
    assert.equal(getClientAddress(requestWith(undefined, '198.51.100.11')), '198.51.100.11')
})

test('normalizes IPv4-mapped IPv6 addresses to their IPv4 identity', () => {
    assert.equal(getClientAddress(requestWith('::ffff:198.51.100.12', '::1')), '198.51.100.12')
})

test('lowercases IPv6 addresses for stable bucket keys', () => {
    assert.equal(getClientAddress(requestWith('2001:DB8::A', '::1')), '2001:db8::a')
})

test('uses a bounded non-empty fallback when transport metadata is absent', () => {
    assert.equal(getClientAddress(requestWith(undefined, undefined)), 'unknown')
    assert.equal(getClientAddress(requestWith('   ', undefined)), 'unknown')
})

test('does not trust arbitrary forwarded headers as a client identity', () => {
    const request = {
        ...requestWith('10.0.0.8', '10.0.0.8'),
        headers: { 'x-forwarded-for': '198.51.100.13' },
    }
    assert.equal(getClientAddress(request), '10.0.0.8')
})

test('does not allow whitespace differences to create separate client buckets', () => {
    assert.equal(getClientAddress(requestWith('  198.51.100.14 ', undefined)), '198.51.100.14')
})
