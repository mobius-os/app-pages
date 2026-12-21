import test from 'node:test'
import assert from 'node:assert/strict'
import { loadChatTitles, makeStorage } from '../storage.js'
import { knownCatalog, readFolder } from '../ui/catalogSnapshot.js'
import { friendlyLoadError } from '../domain.js'

const file = { type: 'file', name: 'one.json' }

test('a partial device cache cannot stand in for all the keys in a page', async t => {
  let complete = false
  globalThis.window = { mobius: { storage: {
    list: async () => [file],
    listWithStatus: async () => ({ entries: [file], complete, source: complete ? 'cache' : 'derived' }),
  } } }
  t.after(() => { delete globalThis.window })
  const storage = makeStorage(1, 'fixture')
  await assert.rejects(storage.artifactDataKeys('sample'), /incomplete/i)
  complete = true
  assert.deepEqual(await storage.artifactDataKeys('sample'), ['one'])
})

test('the fallback rejects a missing directory page rather than returning just the first', async t => {
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('cursor=')
    ? {} : { entries: [file], next_cursor: 'more' }))
  await assert.rejects(makeStorage(1, 'fixture').list('artifacts/'), /incomplete/i)
})

test('the fallback stops at a repeated continuation before fetching a page twice', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    entries: [], next_cursor: ['a', 'b', 'a', null][calls++],
  }))
  await assert.rejects(makeStorage(1, 'fixture').list('shares/'), /cursor/i)
  assert.equal(calls, 3)
})

test('chat title refresh rejects broken pages, then recovers', async t => {
  let replies
  t.mock.method(globalThis, 'fetch', async () => Response.json(replies.shift()))
  const first = { items: [{ id: 'a', title: 'First' }], next_cursor: 100 }
  const last = { items: [{ id: 'b', title: 'Last' }], next_cursor: null }
  replies = [first, {}, last]
  await assert.rejects(loadChatTitles('fixture'), /incomplete/i)
  replies = [first, last]
  const { titles } = await loadChatTitles('fixture')
  assert.deepEqual([...titles.values()], ['First', 'Last'])
})

test('older stores keep their original listing contract', async t => {
  const store = { list: async () => [file] }
  globalThis.window = { mobius: { storage: store } }
  t.after(() => { delete globalThis.window })
  const storage = makeStorage(1, 'fixture')
  assert.deepEqual(await storage.artifactDataKeys('sample'), ['one'])
  store.listWithStatus = async () => ({ source: 'legacy', complete: false, entries: [file] })
  assert.deepEqual(await storage.artifactDataKeys('sample'), ['one'])
})

test('a chat cursor must progress even when each page has an items array', async t => {
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    items: [], next_cursor: [100, 100, null][calls++],
  }))
  await assert.rejects(loadChatTitles('fixture'), /cursor/i)
  assert.equal(calls, 2)
})

function partialDevice(folders) {
  globalThis.window = { mobius: { storage: {
    list: async prefix => folders[prefix] || [],
    listWithStatus: async prefix => ({ entries: folders[prefix] || [], complete: false, source: 'derived' }),
  } } }
}

test('the gallery still shows pages this device knows when the folder is only partly known', async t => {
  const page = { id: 'kept-page', title: 'Kept' }
  partialDevice({ 'artifacts/': [{ type: 'file', name: 'kept-page.json', path: 'artifacts/kept-page.json', content: page }] })
  t.after(() => { delete globalThis.window })
  const storage = makeStorage(1, 'fixture')
  const catalog = await readFolder(storage, 'artifacts/')
  assert.deepEqual(catalog, { records: [page], complete: false })
  assert.deepEqual(knownCatalog(catalog.records, catalog.complete), { records: [page], partial: true })
  // Membership-dependent callers still refuse the same partial folder.
  await assert.rejects(storage.list('artifacts/'), /incomplete/i)
})

test('a partly known shares folder keeps the badges it does know', async t => {
  const share = { project_id: 'kept-page', published: true }
  partialDevice({ 'shares/': [{ type: 'file', name: 'kept-page.json', path: 'shares/kept-page.json', content: share }] })
  t.after(() => { delete globalThis.window })
  assert.deepEqual((await readFolder(makeStorage(1, 'fixture'), 'shares/')).records, [share])
})

test('a cold cache is reported as unreachable, never as an empty catalog', () => {
  assert.throws(() => knownCatalog([], false), error => {
    assert.match(friendlyLoadError(error), /couldn.t reach/)
    return true
  })
  assert.deepEqual(knownCatalog([], true), { records: [], partial: false })
})
