import test from 'node:test'
import assert from 'node:assert/strict'
import { makeStorage } from '../storage.js'
import { removePageStorage } from '../ui/deletePage.js'

const SERVICE_DELETE = '/api/apps/1/service/delete'

// The screen deletes a page with exactly one request to the app's service.
// It must never fall back to removing files itself, and never treat a queued
// or optimistic runtime result as a finished deletion.
function harness(t, respond) {
  const calls = []
  const runtime = {
    async get() { return null },
    async remove(path) { calls.push(`runtime remove ${path}`); return { synced: true } },
  }
  const previousWindow = globalThis.window
  globalThis.window = { mobius: { storage: runtime } }
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    calls.push(`${options.method || 'GET'} ${url}`)
    assert.equal(url, SERVICE_DELETE, 'deletion must not touch storage routes')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Authorization, 'Bearer test-token')
    assert.equal(options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(options.body), { id: 'p1' })
    return respond()
  })
  return { calls, storage: makeStorage(1, 'test-token') }
}

test('a confirmed service deletion is one request and resolves with its result', async (t) => {
  const h = harness(t, () => Response.json({ status: 'deleted', id: 'p1', replayed: false, leftovers: [] }))
  const result = await removePageStorage(h.storage, 'p1')
  assert.equal(result.status, 'deleted')
  assert.deepEqual(h.calls, [`POST ${SERVICE_DELETE}`])
})

test('a replayed deletion and reported leftovers still count as deleted', async (t) => {
  const h = harness(t, () => Response.json({
    status: 'deleted', id: 'p1', replayed: true, leftovers: ['projects/p1'],
  }))
  const result = await removePageStorage(h.storage, 'p1')
  assert.deepEqual(result.leftovers, ['projects/p1'])
  assert.deepEqual(h.calls, [`POST ${SERVICE_DELETE}`])
})

for (const [name, respond, message] of [
  ['a busy service', () => Response.json({ status: 'busy', detail: 'Another Pages operation is still running.' }, { status: 503 }), /could not be confirmed \(Another Pages operation is still running\.\)/],
  ['a failed service process', () => Response.json({ detail: 'App service failed.' }, { status: 502 }), /could not be confirmed \(App service failed\.\)/],
  ['a service that is not available', () => new Response('', { status: 404 }), /could not be confirmed \(Could not delete the page \(404\)\.\)/],
  ['a refused request', () => Response.json({ status: 'forbidden', detail: 'Sign in to change pages.' }, { status: 403 }), /could not be confirmed/],
  ['an unexpected success body', () => Response.json({ status: 'settled' }), /could not be confirmed/],
  ['a deletion answered for another page', () => Response.json({ status: 'deleted', id: 'p2' }), /could not be confirmed/],
  ['a non-JSON success body', () => new Response('ok', { status: 200 }), /could not be confirmed/],
]) {
  test(`${name} keeps the page and never falls back to removing files`, async (t) => {
    const h = harness(t, respond)
    await assert.rejects(removePageStorage(h.storage, 'p1'), message)
    assert.deepEqual(h.calls, [`POST ${SERVICE_DELETE}`])
  })
}

test('an offline request keeps the page and is not queued for later', async (t) => {
  const h = harness(t, () => { throw new TypeError('network unavailable') })
  await assert.rejects(removePageStorage(h.storage, 'p1'), /could not be confirmed \(network unavailable\)/)
  assert.deepEqual(h.calls, [`POST ${SERVICE_DELETE}`])
})
