import test from 'node:test'
import assert from 'node:assert/strict'

let version = 0
async function freshStorage() {
  return import(`../storage.js?chat-title=${++version}`)
}

// A stub of GET /api/chat-logs: newest activity first, offset `cursor` or the
// `before_recency` + `before_id` keyset, at most 100 chats per page.
function chatLogs(t, count, { status } = {}) {
  const chats = Array.from({ length: count }, (_, i) => ({
    id: `chat-${String(i).padStart(5, '0')}`,
    title: `title ${i}`,
    recency_at: new Date(Date.UTC(2026, 11, 17) - i * 60000).toISOString().replace('Z', ''),
    deleted: false,
  }))
  const urls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url) => {
    urls.push(url)
    if (status) return { ok: false, status, json: async () => ({}) }
    const params = new URL(url, 'http://pages.test').searchParams
    const limit = Math.min(100, Number(params.get('limit')))
    const cursor = Number(params.get('cursor') || 0)
    const beforeRecency = params.get('before_recency')
    const beforeId = params.get('before_id')
    let rows = chats.filter(chat => !chat.deleted)
      .sort((a, b) => b.recency_at.localeCompare(a.recency_at) || b.id.localeCompare(a.id))
    rows = beforeRecency === null
      ? rows.slice(cursor)
      : rows.filter(chat => chat.recency_at < beforeRecency || (chat.recency_at === beforeRecency && chat.id < beforeId))
    const items = rows.slice(0, limit).map(({ deleted, ...item }) => item)
    const more = rows.length > limit
    return { ok: true, status: 200, json: async () => ({ items, next_cursor: more && beforeRecency === null ? cursor + limit : null }) }
  }
  t.after(() => { globalThis.fetch = previous })
  return { chats, urls }
}

test('a title stops the chat-list walk at the page that holds it', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 3557)
  assert.deepEqual(await loadChatTitle('tok', 'chat-00005'), { permission: 'allowed', title: 'title 5' })
  assert.equal(urls.length, 1)
  urls.length = 0
  assert.deepEqual(await loadChatTitle('tok', 'chat-01778'), { permission: 'allowed', title: 'title 1778' })
  assert.equal(urls.length, 18)
})

test('reopening a page asks for its one chat and still sees renames', async t => {
  const { loadChatTitle } = await freshStorage()
  const { chats, urls } = chatLogs(t, 3557)
  await loadChatTitle('tok', 'chat-03556')
  assert.equal(urls.length, 36)
  urls.length = 0
  chats[3556].title = 'renamed'
  assert.deepEqual(await loadChatTitle('tok', 'chat-03556'), { permission: 'allowed', title: 'renamed' })
  assert.equal(urls.length, 1)
  const params = new URL(urls[0], 'http://pages.test').searchParams
  assert.equal(params.get('limit'), '1')
  assert.equal(params.get('before_id'), 'chat-03555')
})

test('a reopened chat that moved or was deleted falls back to the full walk', async t => {
  const { loadChatTitle } = await freshStorage()
  const { chats, urls } = chatLogs(t, 3557)
  await loadChatTitle('tok', 'chat-01778')
  chats[1778].recency_at = '2026-12-18T00:00:00'
  urls.length = 0
  assert.deepEqual(await loadChatTitle('tok', 'chat-01778'), { permission: 'allowed', title: 'title 1778' })
  assert.equal(urls.length, 2)
  chats[1778].deleted = true
  urls.length = 0
  assert.deepEqual(await loadChatTitle('tok', 'chat-01778'), { permission: 'allowed', title: null })
  assert.equal(urls.length, 1 + 36)
})

test('a missing chat reads as deleted after walking every page', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 3557)
  assert.deepEqual(await loadChatTitle('tok', 'gone'), { permission: 'allowed', title: null })
  assert.equal(urls.length, 36)
})

test('concurrent opens of one chat share a single walk', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 500)
  const [a, b] = await Promise.all([loadChatTitle('tok', 'chat-00450'), loadChatTitle('tok', 'chat-00450')])
  assert.deepEqual(a, b)
  assert.equal(urls.length, 5)
})

test('a refused chat-log permission is remembered without asking again', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 10, { status: 403 })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00001'), { permission: 'forbidden', title: null })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00002'), { permission: 'forbidden', title: null })
  assert.equal(urls.length, 1)
})

test('other chat-log failures still reject', async t => {
  const { loadChatTitle } = await freshStorage()
  chatLogs(t, 10, { status: 500 })
  await assert.rejects(loadChatTitle('tok', 'chat-00001'), /Could not load chat titles \(500\)/)
})
