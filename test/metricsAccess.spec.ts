import assert from 'node:assert/strict'
import test from 'node:test'
import type { Request } from 'express'
import { isMetricsAuthorized } from '../src/services/metricsAccess'

const secret = 'metrics-access-secret-which-is-long-enough'
const request = (authorization?: string) => ({
    headers: authorization === undefined ? {} : { authorization },
}) as Request

test('allows only a matching configured bearer token', () => {
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret}`), secret), true)
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret}x`), secret), false)
    assert.equal(isMetricsAuthorized(request('Bearer wrong-secret'), secret), false)
})

test('keeps metrics disabled when the secret is absent or weak', () => {
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret}`), undefined), false)
    assert.equal(isMetricsAuthorized(request('Bearer short'), 'short'), false)
    assert.equal(isMetricsAuthorized(request(), secret), false)
})

test('rejects malformed authorization syntax and duplicate/non-string headers', () => {
    assert.equal(isMetricsAuthorized(request(secret), secret), false)
    assert.equal(isMetricsAuthorized(request(`Basic ${secret}`), secret), false)
    assert.equal(isMetricsAuthorized(request(`bearer ${secret}`), secret), false)
    assert.equal(isMetricsAuthorized({ headers: { authorization: ['Bearer', secret] } } as unknown as Request, secret), false)
})

test('does not accept tokens containing whitespace or control characters', () => {
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret} `), secret), false)
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret}\n`), secret), false)
    assert.equal(isMetricsAuthorized(request(`Bearer ${secret}\u0000`), secret), false)
})
