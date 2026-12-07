/* eslint-disable @typescript-eslint/explicit-function-return-type -- Node executes this JavaScript integration test directly. */
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import test from 'node:test'
import worker from './playtest_worker.mjs'

test('publication and preview permissions remain scoped through key rotation and revocation', async () => {
  const records = new Map()
  const env = {
    ZONE: 'example.test',
    SESSION_SIGNING_KEY: randomBytes(32).toString('hex'),
    GAMES: {
      get: async (name) => (records.has(name) ? { text: async () => records.get(name) } : null)
    }
  }
  const a = randomUUID(),
    b = randomUUID()
  const issue = (bot) => {
    const key = 'p1_' + randomBytes(32).toString('hex')
    records.set('publishers/' + bot, createHash('sha256').update(key).digest('hex'))
    return key
  }
  const status = async (method, path, key) =>
    (
      await worker.fetch(
        new Request('https://publish-play.example.test' + path, {
          method,
          headers: { Authorization: 'Bearer ' + key }
        }),
        env,
        {}
      )
    ).status
  const first = issue(a),
    second = issue(b)
  assert.equal(await status('GET', '/access/' + a, first), 200)
  assert.equal(await status('POST', '/access/' + b + '/preview', first), 403)
  assert.equal(await status('PUT', '/upload/' + b + '/live', first), 403)
  assert.equal(await status('POST', '/access/' + b, first), 403)
  assert.equal(await status('GET', '/access/' + a, env.SESSION_SIGNING_KEY), 403)
  const rotated = issue(a)
  assert.equal(await status('GET', '/access/' + a, first), 403)
  assert.equal(await status('GET', '/access/' + a, rotated), 200)
  records.set('publishers/' + a, 'revoked')
  assert.equal(await status('GET', '/access/' + a, rotated), 403)
  assert.equal(await status('GET', '/access/' + b, second), 200)
})
