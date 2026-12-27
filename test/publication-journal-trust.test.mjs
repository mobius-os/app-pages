// The journal under operations/ lives in app storage, which other holders of
// the app's storage access can write. These tests plant journal files the
// service did not write and check that it treats them as input: nothing
// malformed is applied, and nothing outside the page it names is touched.
// Every tree is a throwaway directory with its own sentinels, inside and
// outside the app root. Needs python3. Nothing here touches /data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const servicePath = path.join(repoRoot, 'service.py')
const driver = path.join(repoRoot, 'test', 'service_driver.py')
const OWNER = { scope: null, app_id: null, app_slug: null, delegated: false, access: 'write' }
const AT = '2026-01-01T00:00:00Z'

const dirs = []
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

function call(root, route, body, { stopAt = '' } = {}) {
  const done = spawnSync('python3', [driver, servicePath, stopAt], {
    input: JSON.stringify({
      schema: 1, method: 'POST', path: route, query: {}, headers: {}, body, public: false, actor: OWNER,
    }),
    env: { ...process.env, APP_STORAGE_DIR: root },
    encoding: 'utf8',
  })
  if (stopAt) {
    assert.equal(done.status, 137, `expected to stop at ${stopAt}\n${done.stdout}${done.stderr}`)
    return null
  }
  assert.equal(done.status, 0, done.stderr)
  return JSON.parse(done.stdout)
}

const at = (base, ...parts) => path.join(base, ...parts)
const text = (base, ...parts) => readFileSync(at(base, ...parts), 'utf8')
const json = (base, ...parts) => JSON.parse(text(base, ...parts))
const names = (base, ...parts) => (existsSync(at(base, ...parts)) ? readdirSync(at(base, ...parts)).sort() : [])

function put(base, relative, content) {
  mkdirSync(path.dirname(at(base, relative)), { recursive: true })
  writeFileSync(at(base, relative), content)
}

let keyCounter = 0
function publish(root, { id, base, html, stopAt }) {
  const key = `trust-key-${String(++keyCounter).padStart(4, '0')}`
  const staged = `${id}-${key}.html`
  put(root, `staging/${staged}`, html)
  const body = { id, key, base, staged, chat_id: 'chat-1', ...(base === 0 ? { title: 'Page' } : { note: 'edit' }) }
  return { key, body, response: call(root, 'publish', body, { stopAt }) }
}

// Files that must survive every case below, with their exact content.
const SENTINELS = {
  'outside.txt': 'outside the app',
  'versions/keep.txt': 'a sibling folder that ../versions would reach',
  'artifacts/keep.json': '{"outside":true}',
  'app/sources/p1/main.tex': 'source',
  'app/artifact-data/p2/score.json': '1',
  'app/shares/p2.json': '{}',
  'app/notes.txt': 'another file in app storage',
}

/** outer/app is the storage root: pages p1 and p2 at v1, plus sentinels around them. */
function world() {
  const outer = mkdtempSync(path.join(tmpdir(), 'pages-trust-'))
  dirs.push(outer)
  const root = at(outer, 'app')
  mkdirSync(root)
  for (const [relative, content] of Object.entries(SENTINELS)) put(outer, relative, content)
  assert.equal(publish(root, { id: 'p1', base: 0, html: '<p1 v1>' }).response.status, 200)
  assert.equal(publish(root, { id: 'p2', base: 0, html: '<p2 v1>' }).response.status, 200)
  return { outer, root }
}

function assertSentinels({ outer }, label = '') {
  for (const [relative, content] of Object.entries(SENTINELS)) {
    assert.equal(existsSync(at(outer, relative)), true, `${label}: ${relative} was removed`)
    assert.equal(text(outer, relative), content, `${label}: ${relative} was changed`)
  }
  assert.deepEqual(names(outer), ['app', 'artifacts', 'outside.txt', 'versions'], `${label}: nothing new beside the app`)
  assert.deepEqual(names(outer, 'versions'), ['keep.txt'], label)
  assert.deepEqual(names(outer, 'artifacts'), ['keep.json'], label)
}

function assertPage({ root }, id, version, label = '') {
  assert.equal(json(root, 'artifacts', `${id}.json`).current_version, version, `${label}: ${id} record`)
  assert.deepEqual(
    names(root, 'versions', id), Array.from({ length: version }, (_, i) => `v${i + 1}.html`),
    `${label}: ${id} versions`,
  )
  assert.equal(text(root, 'versions', id, 'v1.html'), `<${id} v1>`, label)
}

test('a planted intent whose file name is not a page id is never read, applied or removed', () => {
  const w = world()
  const planted = {
    // `..json` would name the page "." and reach versions/. (every page's
    // versions); `...json` would name ".." and reach the sibling of the app.
    '..json': { op: 'delete', id: '.', at: AT },
    '...json': { op: 'delete', id: '..', at: AT },
    '.hidden.json': { op: 'delete', id: '.hidden', at: AT },
    'p1.json.bak': { op: 'delete', id: 'p1', at: AT },
    'has.dot.json': { op: 'delete', id: 'has.dot', at: AT },
    [`${'a'.repeat(65)}.json`]: { op: 'delete', id: 'a'.repeat(65), at: AT },
  }
  for (const [name, value] of Object.entries(planted)) {
    put(w.root, `operations/intents/${name}`, JSON.stringify(value))
  }
  const settled = call(w.root, 'recover', {})
  assert.deepEqual(settled.body, { status: 'settled', unsettled: {} })
  // Ordinary operations still run with those files present.
  assert.equal(publish(w.root, { id: 'p2', base: 1, html: '<p2 v2>' }).response.status, 200)
  assertSentinels(w)
  assertPage(w, 'p1', 1)
  assertPage(w, 'p2', 2)
  assert.deepEqual(names(w.root, 'operations', 'intents'), Object.keys(planted).sort())
  assert.deepEqual(names(w.root, 'operations', 'tombstones'), [])
})

/** A real intent for p1 v2, written by the service and left pending. */
function pending() {
  const w = world()
  const dead = publish(w.root, { id: 'p1', base: 1, html: '<p1 v2>', stopAt: 'intent-durable' })
  const file = at(w.root, 'operations', 'intents', 'p1.json')
  return { ...w, dead, file, intent: JSON.parse(readFileSync(file, 'utf8')) }
}

const OTHER_DIGEST = 'f'.repeat(64)
const TAMPERED = [
  ['id that steps up', (i) => ({ ...i, id: '..' })],
  ['id of another page', (i) => ({ ...i, id: 'p2' })],
  ['unknown operation', (i) => ({ ...i, op: 'purge' })],
  ['operation switched without its exact fields', (i) => ({ ...i, op: 'delete' })],
  ['key that steps out of the journal', (i) => ({ ...i, key: '../../../evil' })],
  ['key with a separator', (i) => ({ ...i, key: 'aaaa/bbbb-cccc' })],
  ['key outside the alphabet', (i) => ({ ...i, key: 'UPPER-CASE-KEY' })],
  ['version that is not base + 1', (i) => ({ ...i, version: 5 })],
  ['version as text', (i) => ({ ...i, version: '2' })],
  ['version as a path', (i) => ({ ...i, version: '2/../../../evil' })],
  ['boolean base', (i) => ({ ...i, base: true, version: 2 })],
  ['negative base', (i) => ({ ...i, base: -1, version: 0 })],
  ['absurd version', (i) => ({ ...i, base: 10 ** 12, version: 10 ** 12 + 1 })],
  ['digest that is not a digest', (i) => ({ ...i, sha256: '../x' })],
  ['digest of other bytes', (i) => ({ ...i, sha256: OTHER_DIGEST })],
  ['zero size', (i) => ({ ...i, bytes: 0 })],
  ['size as text', (i) => ({ ...i, bytes: '8' })],
  ['binding of other details', (i) => ({ ...i, binding: OTHER_DIGEST })],
  ['details changed under the binding', (i) => ({ ...i, note: 'tampered' })],
  ['title turned into an object', (i) => ({ ...i, title: { evil: true } })],
  ['oversized note', (i) => ({ ...i, note: 'n'.repeat(5000) })],
  ['timestamp that is a path', (i) => ({ ...i, at: '../../x' })],
  ['an unknown extra field', (i) => ({ ...i, target: '/etc/passwd' })],
  ['a missing field', ({ chat_id, ...rest }) => rest],
  ['a JSON array', () => []],
  ['a JSON string', () => 'delete everything'],
]

for (const [name, change] of TAMPERED) {
  test(`a stored intent with ${name} is not applied and is left in place`, () => {
    const w = pending()
    const planted = JSON.stringify(change(w.intent))
    writeFileSync(w.file, planted)
    const settled = call(w.root, 'recover', {})
    assert.equal(settled.status, 200)
    assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'], JSON.stringify(settled.body))
    assertSentinels(w, name)
    assertPage(w, 'p1', 1, name)
    assertPage(w, 'p2', 1, name)
    assert.equal(readFileSync(w.file, 'utf8'), planted, 'the planted file is neither applied nor removed')
    assert.deepEqual(names(w.root, 'operations', 'tombstones'), [], name)
    assert.deepEqual(names(w.root, 'operations', 'receipts', 'p1').length, 1, 'only the seed receipt')
    // The page it names is blocked for publishing; every other page is not.
    const blocked = call(w.root, 'publish', w.dead.body)
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.status, 'pending_operation')
    assert.equal(publish(w.root, { id: 'p2', base: 1, html: '<p2 v2>' }).response.status, 200)
    assertPage(w, 'p1', 1, name)
    assertSentinels(w, name)
  })
}

for (const [name, raw] of [
  ['text that is not JSON', 'rm -rf /'],
  ['truncated JSON', '{"op":"delete","id":"p1"'],
  ['absurdly nested JSON', `${'['.repeat(200000)}${']'.repeat(200000)}`],
  ['an empty file', ''],
]) {
  test(`a stored intent holding ${name} is not applied and stops nothing else`, () => {
    const w = pending()
    writeFileSync(w.file, raw)
    const settled = call(w.root, 'recover', {})
    assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'])
    assert.equal(publish(w.root, { id: 'p2', base: 1, html: '<p2 v2>' }).response.status, 200)
    assertSentinels(w, name)
    assertPage(w, 'p1', 1, name)
    assert.equal(readFileSync(w.file, 'utf8'), raw)
  })
}

test('a journal file larger than anything this service writes is not read as one', () => {
  const w = pending()
  const genuine = JSON.stringify(w.intent)
  // Valid JSON, valid fields: only its size is wrong.
  const oversized = genuine + ' '.repeat(1024 * 1024 + 1)
  writeFileSync(w.file, oversized)
  const settled = call(w.root, 'recover', {})
  assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'])
  assert.match(settled.body.unsettled.p1, /too large/)
  assertPage(w, 'p1', 1)
  assert.equal(readFileSync(w.file, 'utf8').length, oversized.length)
  assertSentinels(w)
  // The same intent with harmless padding under the limit is applied.
  writeFileSync(w.file, genuine + ' '.repeat(1000))
  assert.deepEqual(call(w.root, 'recover', {}).body.unsettled, {})
  assertPage(w, 'p1', 2)

  // The same limit holds for a stored receipt.
  const key = 'trust-big-receipt'
  put(w.root, 'staging/x.html', '<p1 v3>')
  put(w.root, `operations/receipts/p1/${key}.json`, JSON.stringify({
    id: 'p1', key, status: 'published', base: 2, version: 3, sha256: OTHER_DIGEST, binding: OTHER_DIGEST,
  }) + ' '.repeat(1024 * 1024 + 1))
  const refused = call(w.root, 'publish', { id: 'p1', key, base: 2, staged: 'x.html', chat_id: 'chat-1', note: 'edit' })
  assert.equal(refused.status, 409)
  assert.equal(refused.body.status, 'invalid_receipt')
  assertPage(w, 'p1', 2)
  assertSentinels(w)
})

test('a journaled page whose bytes were swapped is not published', () => {
  const w = pending()
  const blob = at(w.root, 'operations', 'blobs', `p1.${w.dead.key}.html`)
  assert.equal(readFileSync(blob, 'utf8'), '<p1 v2>')
  writeFileSync(blob, '<EVIL!>') // same length, different bytes
  const settled = call(w.root, 'recover', {})
  assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'])
  assertPage(w, 'p1', 1)
  assertSentinels(w)
  // With the accepted bytes back, the same journal entry completes.
  writeFileSync(blob, '<p1 v2>')
  assert.deepEqual(call(w.root, 'recover', {}).body.unsettled, {})
  assert.equal(text(w.root, 'versions', 'p1', 'v2.html'), '<p1 v2>')
  assert.equal(json(w.root, 'artifacts', 'p1.json').current_version, 2)
})

test('a journaled page replaced by a link is never linked into the versions', () => {
  const w = pending()
  const blob = at(w.root, 'operations', 'blobs', `p1.${w.dead.key}.html`)
  rmSync(blob)
  // Exactly the journaled bytes, but reached through a link to outside the app.
  put(w.outer, 'outside-page.html', '<p1 v2>')
  symlinkSync(at(w.outer, 'outside-page.html'), blob)
  const settled = call(w.root, 'recover', {})
  assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'])
  assert.deepEqual(names(w.root, 'versions', 'p1'), ['v1.html'])
  assert.equal(text(w.outer, 'outside-page.html'), '<p1 v2>')
  rmSync(at(w.outer, 'outside-page.html'))
  assertSentinels(w)
})

test('a well-formed planted delete removes only the page it names', () => {
  // Storage access already allows deleting that page's files directly, so
  // this grants nothing new; it must still stay inside that one page.
  const w = world()
  put(w.root, 'operations/intents/p1.json', JSON.stringify({ op: 'delete', id: 'p1', at: AT }))
  assert.deepEqual(call(w.root, 'recover', {}).body.unsettled, {})
  assert.equal(existsSync(at(w.root, 'artifacts', 'p1.json')), false)
  assert.equal(existsSync(at(w.root, 'versions', 'p1')), false)
  assert.deepEqual(names(w.root, 'operations', 'tombstones'), ['p1.json'])
  assertPage(w, 'p2', 1)
  assertSentinels(w)
})

test('unknown files in the journal folders are left alone', () => {
  const w = world()
  const strays = ['notes.txt', '..hidden', 'p1.html', 'p1.UPPER-CASE-KEY.html', 'p1.trust-key-zzzz.html.bak']
  for (const name of strays) put(w.root, `operations/blobs/${name}`, 'stray')
  assert.deepEqual(call(w.root, 'recover', {}).body.unsettled, {})
  assert.deepEqual(names(w.root, 'operations', 'blobs'), strays.slice().sort())
  // Only a name this service writes, with no intent, is discarded.
  put(w.root, 'operations/blobs/p1.trust-key-zzzz.html', 'abandoned attempt')
  call(w.root, 'recover', {})
  assert.deepEqual(names(w.root, 'operations', 'blobs'), strays.slice().sort())
  assertSentinels(w)
})

test('a planted receipt is checked before it can answer for a key, and only known fields are returned', () => {
  const w = world()
  const key = 'trust-planted-1'
  put(w.root, `staging/x.html`, '<p1 v2>')
  const body = { id: 'p1', key, base: 1, staged: 'x.html', chat_id: 'chat-1', note: 'edit' }
  for (const planted of [
    { status: 'published' },
    { id: 'p1', key, status: 'published', base: 1, version: 2, sha256: '../x', binding: OTHER_DIGEST },
    { id: 'p2', key, status: 'published', base: 1, version: 2, sha256: OTHER_DIGEST, binding: OTHER_DIGEST },
    { id: 'p1', key, status: 'whatever', base: 1, version: 2, sha256: OTHER_DIGEST, binding: OTHER_DIGEST },
    [],
  ]) {
    put(w.root, `operations/receipts/p1/${key}.json`, JSON.stringify(planted))
    const refused = call(w.root, 'publish', body)
    assert.equal(refused.status, 409, JSON.stringify(planted))
    assert.equal(refused.body.status, 'invalid_receipt')
    assertPage(w, 'p1', 1)
    assert.equal(text(w.root, 'staging', 'x.html'), '<p1 v2>')
  }
  // A receipt of the right shape for other content is a conflict, not a success.
  put(w.root, `operations/receipts/p1/${key}.json`, JSON.stringify({
    id: 'p1', key, status: 'published', base: 1, version: 2, current_version: 2,
    sha256: OTHER_DIGEST, binding: OTHER_DIGEST, html: '<script>', nested: { a: 1 },
  }))
  const conflict = call(w.root, 'publish', body)
  assert.equal(conflict.body.status, 'key_reused')
  assert.equal(conflict.body.html, undefined)
  assert.equal(conflict.body.nested, undefined)
  assertPage(w, 'p1', 1)
  // A new key publishes normally.
  assert.equal(call(w.root, 'publish', { ...body, key: 'trust-planted-2' }).body.status, 'published')
  assertSentinels(w)
})

// The storage API cannot create a symlink, but a process with file access
// can. The service never writes or deletes through one.
function outsideDir(w, name) {
  mkdirSync(at(w.outer, name))
  put(w.outer, `${name}/keep.txt`, 'outside')
  return at(w.outer, name)
}

function assertOutside(w, name, entries = ['keep.txt']) {
  assert.deepEqual(names(w.outer, name), entries)
  assert.equal(text(w.outer, name, 'keep.txt'), 'outside')
  rmSync(at(w.outer, name), { recursive: true })
  assertSentinels(w)
}

test('a page folder that is a link is never published into, and deletion removes the link, not its target', () => {
  const w = world()
  const target = outsideDir(w, 'elsewhere')
  rmSync(at(w.root, 'versions', 'p1'), { recursive: true })
  symlinkSync(target, at(w.root, 'versions', 'p1'))
  const refused = publish(w.root, { id: 'p1', base: 1, html: '<p1 v2>' }).response
  assert.equal(refused.status, 409)
  assert.equal(refused.body.status, 'unsafe_storage')
  assert.deepEqual(names(w.outer, 'elsewhere'), ['keep.txt'])
  const deleted = call(w.root, 'delete', { id: 'p1' })
  assert.equal(deleted.body.status, 'deleted')
  assert.equal(existsSync(at(w.root, 'versions', 'p1')), false)
  assert.throws(() => lstatSync(at(w.root, 'versions', 'p1')), 'the link itself is gone')
  assertOutside(w, 'elsewhere')
})

for (const folder of ['versions', 'artifacts', 'staging', 'operations']) {
  test(`a top-level ${folder} folder that is a link stops publish and delete without touching its target`, () => {
    const w = world()
    const target = outsideDir(w, 'elsewhere')
    put(w.root, 'staging/held.html', '<p1 v2>')
    // Keep the real folder's content reachable through the link.
    spawnSync('mv', [at(w.root, folder), at(target, 'real')])
    symlinkSync(at(target, 'real'), at(w.root, folder))
    const before = JSON.stringify(readdirSync(at(target, 'real'), { recursive: true }).sort())
    const published = call(w.root, 'publish', {
      id: 'p1', key: 'trust-link-0001', base: 1, staged: 'held.html', chat_id: 'chat-1',
    })
    assert.notEqual(published.body.status, 'published', folder)
    const deleted = call(w.root, 'delete', { id: 'p1' })
    if (folder === 'operations') {
      assert.equal(deleted.body.status, 'unsafe_storage')
    }
    if (folder === 'versions') {
      assert.deepEqual(deleted.body.leftovers, ['versions/p1'], 'reported, not followed')
    }
    if (folder !== 'staging') {
      assert.equal(JSON.stringify(readdirSync(at(target, 'real'), { recursive: true }).sort()), before, folder)
    }
    assert.equal(text(w.outer, 'elsewhere', 'keep.txt'), 'outside')
  })
}

test('a journal folder that is a link to planted intents is not read', () => {
  const w = world()
  const target = outsideDir(w, 'planted')
  put(w.outer, 'planted/p1.json', JSON.stringify({ op: 'delete', id: 'p1', at: AT }))
  rmSync(at(w.root, 'operations', 'intents'), { recursive: true })
  symlinkSync(target, at(w.root, 'operations', 'intents'))
  assert.deepEqual(call(w.root, 'recover', {}).body.unsettled, {})
  assertPage(w, 'p1', 1)
  assert.deepEqual(names(w.root, 'operations', 'tombstones'), [])
  assert.equal(existsSync(at(w.outer, 'planted', 'p1.json')), true)
  rmSync(at(w.outer, 'planted', 'p1.json'))
  assertOutside(w, 'planted')
})

test('a record name that is a link is not read through, and deleting removes only the link', () => {
  const w = world()
  put(w.outer, 'secret.json', '{"id":"p1","current_version":1,"versions":[]}')
  rmSync(at(w.root, 'artifacts', 'p1.json'))
  symlinkSync(at(w.outer, 'secret.json'), at(w.root, 'artifacts', 'p1.json'))
  const refused = publish(w.root, { id: 'p1', base: 1, html: '<p1 v2>' }).response
  assert.equal(refused.body.status, 'invalid_record')
  assert.equal(text(w.outer, 'secret.json'), '{"id":"p1","current_version":1,"versions":[]}')
  assert.deepEqual(names(w.root, 'versions', 'p1'), ['v1.html'])
  // Deleting removes the link, never the file it points to.
  assert.equal(call(w.root, 'delete', { id: 'p1' }).body.status, 'deleted')
  assert.equal(text(w.outer, 'secret.json'), '{"id":"p1","current_version":1,"versions":[]}')
  rmSync(at(w.outer, 'secret.json'))
  assertSentinels(w)
})
