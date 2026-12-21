import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

let version = 0
async function freshStorage() {
  return import(`../storage.js?chat-title=${++version}`)
}

// A stub of GET /api/chat-logs: newest activity first, offset `cursor` or the
// `before_recency` + `before_id` keyset, at most 100 chats per page. Like the
// platform it returns `next_before` for the keyset; `legacy` drops it, as
// servers that predate it did. `intercept` runs before each answer and may
// await, change the chats, or return a status to send instead.
function chatLogs(t, count, { status, legacy = false, intercept } = {}) {
  const chats = Array.from({ length: count }, (_, i) => ({
    id: `chat-${String(i).padStart(5, '0')}`,
    title: `title ${i}`,
    recency_at: new Date(Date.UTC(2026, 11, 17) - i * 60000).toISOString().replace('Z', ''),
    deleted: false,
  }))
  const urls = []
  const previous = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const index = urls.push(url) - 1
    const params = new URL(url, 'http://pages.test').searchParams
    const answer = status || await intercept?.(params, index)
    init.signal?.throwIfAborted()
    if (answer) return { ok: false, status: answer, json: async () => ({}) }
    const limit = Math.min(100, Number(params.get('limit')))
    const cursor = Number(params.get('cursor') || 0)
    const beforeRecency = params.get('before_recency')
    const beforeId = params.get('before_id')
    assert.ok(beforeRecency === null || !cursor, 'cursor cannot be combined with keyset pagination')
    let rows = chats.filter(chat => !chat.deleted)
      .sort((a, b) => b.recency_at.localeCompare(a.recency_at) || b.id.localeCompare(a.id))
    rows = beforeRecency === null
      ? rows.slice(cursor)
      : rows.filter(chat => chat.recency_at < beforeRecency || (chat.recency_at === beforeRecency && chat.id < beforeId))
    const items = rows.slice(0, limit).map(({ deleted, ...item }) => item)
    const more = rows.length > limit
    const last = items.at(-1)
    return {
      ok: true,
      status: 200,
      json: async () => ({
        items,
        next_cursor: more && beforeRecency === null ? cursor + limit : null,
        ...(legacy ? {} : { next_before: more && last ? { recency_at: last.recency_at, id: last.id } : null }),
      }),
    }
  }
  t.after(() => { globalThis.fetch = previous })
  return { chats, urls }
}

function gate() {
  let open
  const opened = new Promise(resolve => { open = resolve })
  return { opened, open }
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

test('a walk stops once every page that asked for it has been left', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 3557)
  for (const chatId of ['chat-03000', 'chat-03100']) {
    const left = new AbortController()
    const title = loadChatTitle('tok', chatId, { signal: left.signal })
    left.abort()
    await assert.rejects(title, { name: 'AbortError' })
  }
  assert.deepEqual(await loadChatTitle('tok', 'chat-03556'), { permission: 'allowed', title: 'title 3556' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(urls.length, 1 + 1 + 36)
})

test('a page that stays keeps a shared walk going after another leaves', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 3557)
  const left = new AbortController()
  const leaving = loadChatTitle('tok', 'chat-03556', { signal: left.signal })
  const staying = loadChatTitle('tok', 'chat-03556', { signal: new AbortController().signal })
  left.abort()
  await assert.rejects(leaving, { name: 'AbortError' })
  assert.deepEqual(await staying, { permission: 'allowed', title: 'title 3556' })
  assert.equal(urls.length, 36)
})

test('an open after every reader left starts a fresh walk', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 500)
  const left = new AbortController()
  const abandoned = loadChatTitle('tok', 'chat-00450', { signal: left.signal })
  left.abort()
  await assert.rejects(abandoned, { name: 'AbortError' })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00450'), { permission: 'allowed', title: 'title 450' })
  assert.equal(urls.length, 1 + 5)
})

test('a lookup finishing after another was refused cannot undo the refusal', async t => {
  const { loadChatTitle } = await freshStorage()
  const held = gate()
  const { urls } = chatLogs(t, 10, {
    intercept: async (_params, index) => {
      if (index === 0) await held.opened
      if (index === 1) return 403
      return undefined
    },
  })
  const authorized = loadChatTitle('tok', 'chat-00001')
  assert.deepEqual(await loadChatTitle('tok', 'chat-00002'), { permission: 'forbidden', title: null })
  held.open()
  assert.deepEqual(await authorized, { permission: 'forbidden', title: null })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00003'), { permission: 'forbidden', title: null })
  assert.equal(urls.length, 2)
})

test('a walk finds its chat when one ahead of it leaves the list between pages', async t => {
  const { loadChatTitle } = await freshStorage()
  const { chats, urls } = chatLogs(t, 101, {
    intercept: async (_params, index) => {
      if (index === 1) chats[0].deleted = true
      return undefined
    },
  })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00100'), { permission: 'allowed', title: 'title 100' })
  const second = new URL(urls[1], 'http://pages.test').searchParams
  assert.equal(second.get('before_id'), 'chat-00099')
  assert.equal(second.get('cursor'), null)
})

test('servers without next_before are still walked by offset', async t => {
  const { loadChatTitle } = await freshStorage()
  const { urls } = chatLogs(t, 250, { legacy: true })
  assert.deepEqual(await loadChatTitle('tok', 'chat-00249'), { permission: 'allowed', title: 'title 249' })
  assert.deepEqual(urls.map(url => new URL(url, 'http://pages.test').searchParams.get('cursor')), ['0', '100', '200'])
})

test('a failed reopen shortcut still lets the normal walk find the title', async t => {
  for (const failure of ['request', 'decode']) {
    const { loadChatTitle } = await freshStorage()
    let probing = false
    const { urls } = chatLogs(t, 3557, {
      intercept: async params => {
        if (!probing || params.get('limit') !== '1') return undefined
        if (failure === 'request') throw new TypeError('Failed to fetch')
        return 'decode'
      },
    })
    const { fetch: stub } = globalThis
    globalThis.fetch = async (url, init) => {
      const response = await stub(url, init)
      return response === undefined || response.status !== 'decode' ? response
        : { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input') } }
    }
    await loadChatTitle('tok', 'chat-01778')
    probing = true
    urls.length = 0
    assert.deepEqual(await loadChatTitle('tok', 'chat-01778'), { permission: 'allowed', title: 'title 1778' }, failure)
    assert.equal(urls.length, 1 + 18, failure)
    globalThis.fetch = stub
  }
})

test('leaving during the reopen shortcut does not start the normal walk', async t => {
  const { loadChatTitle } = await freshStorage()
  const held = gate()
  let probing = false
  const { urls } = chatLogs(t, 3557, {
    intercept: async params => {
      if (probing && params.get('limit') === '1') await held.opened
      return undefined
    },
  })
  await loadChatTitle('tok', 'chat-01778')
  probing = true
  urls.length = 0
  const left = new AbortController()
  const title = loadChatTitle('tok', 'chat-01778', { signal: left.signal })
  await new Promise(resolve => setTimeout(resolve, 0))
  left.abort()
  held.open()
  await assert.rejects(title, { name: 'AbortError' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(urls.length, 1)
})

test('a refused reopen shortcut reads as forbidden without walking', async t => {
  const { loadChatTitle } = await freshStorage()
  let probing = false
  const { urls } = chatLogs(t, 3557, {
    intercept: async params => (probing && params.get('limit') === '1' ? 403 : undefined),
  })
  await loadChatTitle('tok', 'chat-01778')
  probing = true
  urls.length = 0
  assert.deepEqual(await loadChatTitle('tok', 'chat-01778'), { permission: 'forbidden', title: null })
  assert.equal(urls.length, 1)
})

test('a keyset that does not move forward is a broken listing, never the end of it', async t => {
  const { loadChatTitle } = await freshStorage()
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1
    return Response.json({ items: [{ id: 'a', recency_at: '2026-12-17T00:00:00' }], next_before: { recency_at: '2026-12-17T00:00:00', id: 'a' } })
  })
  await assert.rejects(loadChatTitle('tok', 'missing'), /cursor/i)
  assert.equal(calls, 2)
})

test('an origin still loading never reads as a deleted chat', async () => {
  const { originChatInfo } = await freshStorage()
  assert.deepEqual(originChatInfo('chat-1', null), { permission: 'loading', title: null })
  assert.deepEqual(originChatInfo('chat-1', { chatId: 'chat-0', permission: 'allowed', title: 'old' }), { permission: 'loading', title: null })
  assert.deepEqual(originChatInfo('chat-1', { chatId: 'chat-1', permission: 'allowed', title: 'Plan' }), { permission: 'allowed', title: 'Plan' })
  assert.deepEqual(originChatInfo('chat-1', { chatId: 'chat-1', permission: 'allowed', title: null }), { permission: 'allowed', title: null })
  assert.deepEqual(originChatInfo(null, null), { permission: 'allowed', title: null })
})

test('Detail leaves its title lookup and shows only its own origin result', async () => {
  const source = await readFile(new URL('../ui/Detail.jsx', import.meta.url), 'utf8')
  assert.match(source, /loadChatTitle\(token, chatId, \{ signal: leave\.signal \}\)/)
  assert.match(source, /return \(\) => leave\.abort\(\)/)
  assert.match(source, /const chatInfo = originChatInfo\(record\?\.chat_id, chatTitleResult\)/)
})
