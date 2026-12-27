import test from 'node:test'
import assert from 'node:assert/strict'
import { makeStorage } from '../storage.js'
import { removePageStorage, takeDownPublicLink } from '../ui/deletePage.js'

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

// The screen's whole delete flow against a model of the platform and the
// service: the platform's publish-token hint, the app's share record, a
// storage cap that refuses every write, and the service's 409 `shared` rule.
function platform(t, { hint, share, atCap = false, guest = false, unpublishStatus = null }) {
  const state = { hint, share: share ?? null, deleted: false }
  const calls = []
  const previousWindow = globalThis.window
  globalThis.window = undefined
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  })
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const method = options.method || 'GET'
    calls.push(`${method} ${url}`)
    if (url === '/api/apps/1/publish?project_id=p1' && method === 'DELETE') {
      // Only the installation owner may stop sharing, whatever is public.
      if (guest) return Response.json({ detail: 'Only the owner can unpublish.' }, { status: 403 })
      if (unpublishStatus) return Response.json({ detail: 'Publishing failed.' }, { status: unpublishStatus })
      state.hint = false // the link is dead, so the platform drops its hint
      return new Response(null, { status: 204 })
    }
    if (url === '/api/storage/apps/1/shares/p1.json' && method === 'PUT') {
      if (atCap) return Response.json({ detail: 'Storage limit reached.' }, { status: 413 })
      state.share = JSON.parse(options.body)
      return Response.json({ ok: true })
    }
    if (url === '/api/storage/apps/1/shares/p1.json' && method === 'DELETE') {
      if (state.share === null) return new Response(null, { status: 404 })
      state.share = null // a removal is never refused by the cap
      return new Response(null, { status: 204 })
    }
    if (url === SERVICE_DELETE && method === 'POST') {
      if (state.hint || state.share?.published === true) {
        return Response.json({ status: 'shared', detail: 'p1 still has a public link.' }, { status: 409 })
      }
      state.deleted = true
      return Response.json({ status: 'deleted', id: 'p1', replayed: false, leftovers: [] })
    }
    throw new Error(`unexpected ${method} ${url}`)
  })
  return { state, calls, storage: makeStorage(1, 'test-token') }
}

async function deleteLikeTheScreen(storage) {
  await takeDownPublicLink(storage, 'p1')
  return removePageStorage(storage, 'p1')
}

test('a shared page still deletes when storage is at its cap', async (t) => {
  const p = platform(t, { hint: true, share: { published: true, token: 'tok' }, atCap: true })
  const result = await deleteLikeTheScreen(p.storage)
  assert.equal(result.status, 'deleted')
  assert.equal(p.state.deleted, true)
  assert.equal(p.state.hint, false)
  assert.ok(!p.calls.some((call) => call.startsWith('PUT ')), 'no write the cap could refuse')
  assert.deepEqual(p.calls, [
    'DELETE /api/apps/1/publish?project_id=p1',
    'DELETE /api/storage/apps/1/shares/p1.json',
    `POST ${SERVICE_DELETE}`,
  ])
})

test('a stopped share record with a live link still takes the link down and deletes', async (t) => {
  const p = platform(t, { hint: true, share: { published: false, stopped_at: '2026-12-01T00:00:00Z' } })
  const result = await deleteLikeTheScreen(p.storage)
  assert.equal(result.status, 'deleted')
  assert.equal(p.state.hint, false, 'the live link was revoked')
  assert.equal(p.state.share, null)
  assert.equal(p.calls[0], 'DELETE /api/apps/1/publish?project_id=p1')
})

test('a page that was never shared deletes after a harmless unpublish', async (t) => {
  const p = platform(t, { hint: false, share: null })
  const result = await deleteLikeTheScreen(p.storage)
  assert.equal(result.status, 'deleted')
  assert.equal(p.calls.length, 3)
})

test('a failed unpublish stops before the share record or the page is touched', async (t) => {
  const calls = []
  const storage = {
    async unpublish() { calls.push('unpublish'); throw new Error('Could not stop sharing (502).') },
    async remove(path) { calls.push(`remove ${path}`); return { synced: true } },
    async deletePage() { calls.push('deletePage'); return { status: 'deleted', id: 'p1' } },
  }
  await assert.rejects(deleteLikeTheScreen(storage), /take the public link down\. Nothing was deleted/)
  assert.deepEqual(calls, ['unpublish'])
})

test('a queued share record removal stops the deletion', async (t) => {
  const calls = []
  const storage = {
    async unpublish() { calls.push('unpublish') },
    async remove(path) { calls.push(`remove ${path}`); return { queued: true } },
    async deletePage() { calls.push('deletePage'); return { status: 'deleted', id: 'p1' } },
  }
  await assert.rejects(deleteLikeTheScreen(storage), /take the public link down\. Nothing was deleted/)
  assert.deepEqual(calls, ['unpublish', 'remove shares/p1.json'])
})

test('unpublish errors carry their HTTP status', async (t) => {
  const p = platform(t, { hint: false, share: null, guest: true })
  await assert.rejects(p.storage.unpublish('p1'), (error) => error.status === 403 && /Only the owner/.test(error.message))
})

test('a guest deletes a page that was never shared', async (t) => {
  const p = platform(t, { hint: false, share: null, guest: true })
  const result = await deleteLikeTheScreen(p.storage)
  assert.equal(result.status, 'deleted')
  assert.equal(p.state.deleted, true)
  assert.deepEqual(p.calls, [
    'DELETE /api/apps/1/publish?project_id=p1',
    `POST ${SERVICE_DELETE}`,
  ])
})

test('a guest deleting a page with a stopped share record and no link succeeds', async (t) => {
  const p = platform(t, { hint: false, share: { published: false }, guest: true })
  const result = await deleteLikeTheScreen(p.storage)
  assert.equal(result.status, 'deleted')
})

for (const [name, options] of [
  ['a live token hint', { hint: true, share: null }],
  ['a published share record', { hint: false, share: { published: true, token: 'tok' } }],
]) {
  test(`a guest cannot delete a page with ${name}, and the record is left alone`, async (t) => {
    const p = platform(t, { ...options, guest: true })
    const before = structuredClone(p.state)
    await assert.rejects(deleteLikeTheScreen(p.storage), /could not be confirmed \(p1 still has a public link\.\)/)
    assert.deepEqual(p.state, before, 'nothing was taken down, removed or deleted')
    assert.ok(!p.calls.some((call) => call.includes('/api/storage/')), 'the share record was not touched')
    assert.deepEqual(p.calls, [
      'DELETE /api/apps/1/publish?project_id=p1',
      `POST ${SERVICE_DELETE}`,
    ])
  })
}

test('a 500 from unpublish still stops the deletion', async (t) => {
  const p = platform(t, { hint: false, share: null, unpublishStatus: 500 })
  await assert.rejects(deleteLikeTheScreen(p.storage), /take the public link down\. Nothing was deleted/)
  assert.equal(p.state.deleted, false)
  assert.deepEqual(p.calls, ['DELETE /api/apps/1/publish?project_id=p1'])
})
