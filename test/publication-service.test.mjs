// Runs service.py as the platform does (one process per request, one JSON
// envelope on stdin) against throwaway storage trees. A "crash" is a request
// that exits at a named point between two durable steps, with no cleanup.
// Needs python3 and bash on PATH. Nothing here touches /data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const servicePath = path.join(repoRoot, 'service.py')
const driver = path.join(repoRoot, 'test', 'service_driver.py')
const fakeMapi = path.join(repoRoot, 'test', 'fake_mapi.py')

const dirs = []
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

function tree() {
  const root = mkdtempSync(path.join(tmpdir(), 'pages-service-'))
  dirs.push(root)
  return root
}

const OWNER = { scope: null, app_id: null, app_slug: null, delegated: false, access: 'write' }

function envelope(route, body, overrides = {}) {
  return JSON.stringify({
    schema: 1, method: 'POST', path: route, query: {}, headers: {}, body,
    public: false, actor: OWNER, ...overrides,
  })
}

/** One request. With `stopAt` the request must die at that checkpoint. */
function call(root, route, body, { stopAt = '', overrides, env = {} } = {}) {
  const done = spawnSync('python3', [driver, servicePath, stopAt], {
    input: envelope(route, body, overrides),
    env: { ...process.env, APP_STORAGE_DIR: root, ...env },
    encoding: 'utf8',
  })
  if (stopAt) {
    assert.equal(done.status, 137, `expected to stop at ${stopAt}\n${done.stdout}${done.stderr}`)
    return null
  }
  assert.equal(done.status, 0, done.stderr)
  return JSON.parse(done.stdout)
}

function callAsync(root, route, body) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [driver, servicePath], {
      env: { ...process.env, APP_STORAGE_DIR: root },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(err || `exit ${code}`))
      else resolve(JSON.parse(out))
    })
    child.stdin.end(envelope(route, body))
  })
}

const at = (root, ...parts) => path.join(root, ...parts)
const text = (root, ...parts) => readFileSync(at(root, ...parts), 'utf8')
const json = (root, ...parts) => JSON.parse(text(root, ...parts))
const names = (root, ...parts) => (existsSync(at(root, ...parts)) ? readdirSync(at(root, ...parts)).sort() : [])

function stage(root, name, html) {
  mkdirSync(at(root, 'staging'), { recursive: true })
  writeFileSync(at(root, 'staging', name), html)
}

let keyCounter = 0
const newKey = () => `key-${String(++keyCounter).padStart(8, '0')}`

/** Stage and publish in one step; returns the service response. */
function publish(root, { id = 'p1', base, html, key = newKey(), stopAt, ...rest }) {
  const staged = `${id}-${key}.html`
  stage(root, staged, html)
  const body = {
    id, key, base, staged, chat_id: 'chat-1',
    ...(base === 0 ? { title: 'Tip Calculator', description: 'Splits a bill.' } : { note: `edit ${base + 1}` }),
    ...rest,
  }
  return { key, body, response: call(root, 'publish', body, { stopAt }) }
}

function assertSettled(root) {
  assert.deepEqual(names(root, 'operations', 'intents'), [], 'no pending intent')
  assert.deepEqual(names(root, 'operations', 'blobs'), [], 'no leftover blob')
}

/** A page at v1 (`<v1>`), created through the service. */
function seeded() {
  const root = tree()
  const { response } = publish(root, { base: 0, html: '<v1>' })
  assert.equal(response.status, 200, JSON.stringify(response))
  return root
}

test('a new page gets v1, a record, a receipt and no leftovers', () => {
  const root = tree()
  const { key, response } = publish(root, {
    base: 0, html: '<h1>hello</h1>', related_apps: [{ id: 39, slug: 'app-store', name: 'App Store' }],
  })
  assert.equal(response.status, 200)
  assert.deepEqual(
    { status: response.body.status, version: response.body.version, replayed: response.body.replayed },
    { status: 'published', version: 1, replayed: false },
  )
  assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<h1>hello</h1>')
  const record = json(root, 'artifacts', 'p1.json')
  assert.equal(record.id, 'p1')
  assert.equal(record.title, 'Tip Calculator')
  assert.equal(record.description, 'Splits a bill.')
  assert.equal(record.chat_id, 'chat-1')
  assert.equal(record.current_version, 1)
  assert.equal(record.created_at, record.updated_at)
  assert.deepEqual(record.related_apps, [{ id: 39, slug: 'app-store', name: 'App Store' }])
  assert.deepEqual(record.versions.map((v) => [v.v, v.chat_id, v.note, v.bytes, v.publish_key]), [
    [1, 'chat-1', 'first version', 14, key],
  ])
  assert.deepEqual(names(root, 'artifacts'), ['p1.json'], 'no temp file is left beside the record')
  assert.deepEqual(names(root, 'staging'), [], 'the staged file is consumed')
  assert.equal(json(root, 'operations', 'receipts', 'p1', `${key}.json`).status, 'published')
  assertSettled(root)
})

test('iterating appends the next version and never rewrites history', () => {
  const root = seeded()
  const { key, response } = publish(root, { base: 1, html: '<v2>', title: 'Renamed' })
  assert.equal(response.status, 200)
  assert.equal(response.body.current_version, 2)
  assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<v1>')
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<v2>')
  const record = json(root, 'artifacts', 'p1.json')
  assert.equal(record.current_version, 2)
  assert.equal(record.title, 'Renamed')
  assert.equal(record.description, 'Splits a bill.', 'an omitted field is kept')
  assert.deepEqual(record.versions.map((v) => [v.v, v.note, v.publish_key ?? null].slice(0, 2)), [
    [1, 'first version'], [2, 'edit 2'],
  ])
  assert.equal(record.versions[1].publish_key, key)
  assertSettled(root)
})

test('a repeated request with the same key returns its receipt and publishes nothing new', () => {
  const root = seeded()
  const first = publish(root, { base: 1, html: '<v2>' })
  assert.equal(first.response.status, 200)
  // The reply was lost; the caller stages again and repeats the same request.
  stage(root, first.body.staged, '<v2>')
  const again = call(root, 'publish', first.body)
  assert.equal(again.status, 200)
  assert.equal(again.body.status, 'published')
  assert.equal(again.body.version, 2)
  assert.equal(again.body.replayed, true)
  assert.equal(json(root, 'artifacts', 'p1.json').versions.length, 2)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
  assert.deepEqual(names(root, 'staging'), [])
  // The same key with a different base is a different attempt.
  stage(root, first.body.staged, '<other>')
  const reused = call(root, 'publish', { ...first.body, base: 2 })
  assert.equal(reused.status, 409)
  assert.equal(reused.body.status, 'key_reused')
})

const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('a key is tied to its page bytes and request details: a changed repeat is a conflict, never a replay', () => {
  const root = seeded()
  const first = publish(root, { base: 1, html: '<original>' })
  assert.equal(first.response.status, 200)
  const before = text(root, 'artifacts', 'p1.json')

  // Same key, different page.
  stage(root, first.body.staged, '<edited>')
  const content = call(root, 'publish', first.body)
  assert.equal(content.status, 409)
  assert.deepEqual(
    [content.body.status, content.body.mismatch, content.body.outcome, content.body.version],
    ['key_reused', 'content', 'published', 2],
  )
  assert.equal(content.body.replayed, undefined)
  assert.equal(text(root, 'staging', first.body.staged), '<edited>', 'the incoming page is kept, not consumed')

  // Same key and page, different details.
  stage(root, first.body.staged, '<original>')
  for (const change of [
    { note: 'another note' }, { chat_id: 'chat-2' }, { title: 'New title' },
    { description: 'New description' }, { related_apps: [{ slug: 'x' }] },
    { project_import: { template_id: 'latex:document', files: [] } }, { base: 2 },
  ]) {
    const details = call(root, 'publish', { ...first.body, ...change })
    assert.equal(details.status, 409, JSON.stringify(change))
    assert.equal(details.body.status, 'key_reused', JSON.stringify(change))
    assert.equal(details.body.mismatch, 'request', JSON.stringify(change))
  }
  assert.equal(text(root, 'staging', first.body.staged), '<original>')

  // A declared digest binds the content even when no file is staged.
  rmSync(at(root, 'staging', first.body.staged))
  const declared = call(root, 'publish', { ...first.body, sha256: sha256('<edited>') })
  assert.equal(declared.body.status, 'key_reused')
  assert.equal(declared.body.mismatch, 'content')

  assert.equal(text(root, 'artifacts', 'p1.json'), before)
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<original>')
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
  assertSettled(root)

  // The identical request stays idempotent: with the page, with its digest, or with neither.
  stage(root, first.body.staged, '<original>')
  for (const same of [first.body, { ...first.body, sha256: sha256('<original>') }, first.body]) {
    const replay = call(root, 'publish', same)
    assert.equal(replay.status, 200)
    assert.equal(replay.body.replayed, true)
    assert.equal(replay.body.version, 2)
  }
  assert.equal(text(root, 'artifacts', 'p1.json'), before)
})

for (const stopAt of ['intent-durable', 'version-linked', 'record-durable', 'receipt-durable']) {
  test(`after a publish killed at ${stopAt}, a changed retry under its key conflicts and the journaled page stands`, () => {
    for (const change of ['content', 'request']) {
      const root = seeded()
      const dead = publish(root, { base: 1, html: '<journaled>', stopAt })
      if (change === 'content') stage(root, dead.body.staged, '<edited after the crash>')
      const body = change === 'content' ? dead.body : { ...dead.body, note: 'edited after the crash' }
      const retry = call(root, 'publish', body)
      assert.equal(retry.status, 409, `${stopAt} ${change}`)
      assert.deepEqual(
        [retry.body.status, retry.body.mismatch, retry.body.outcome, retry.body.version],
        ['key_reused', change, 'published', 2],
      )
      // The accepted attempt was finished exactly as journaled.
      const record = json(root, 'artifacts', 'p1.json')
      assert.equal(record.current_version, 2)
      assert.equal(record.versions[1].note, 'edit 2')
      assert.equal(record.versions[1].publish_key, dead.key)
      assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<journaled>')
      assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
      assertSettled(root)
      // The incoming page was not dropped, and publishes under its own key.
      const expected = change === 'content' ? '<edited after the crash>' : '<journaled>'
      assert.equal(text(root, 'staging', dead.body.staged), expected)
      const next = publish(root, { base: 2, html: '<edited after the crash>' }).response
      assert.equal(next.body.status, 'published')
      assert.equal(text(root, 'versions', 'p1', 'v3.html'), '<edited after the crash>')
      assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<journaled>')
    }
  })
}

test('a key binds only once an attempt is accepted: before that, a changed retry is simply a new attempt', () => {
  const root = seeded()
  const dead = publish(root, { base: 1, html: '<never accepted>', stopAt: 'blob-durable' })
  stage(root, dead.body.staged, '<edited>')
  const retry = call(root, 'publish', { ...dead.body, note: 'edited' })
  assert.equal(retry.status, 200)
  assert.equal(retry.body.replayed, false)
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<edited>')
  assert.equal(json(root, 'artifacts', 'p1.json').versions[1].note, 'edited')
  assertSettled(root)
})

test('a staged file that is not the declared page is refused before anything is journaled', () => {
  const root = seeded()
  stage(root, 'x.html', '<swapped>')
  const refused = call(root, 'publish', {
    id: 'p1', key: 'key-declared-1', base: 1, staged: 'x.html', sha256: sha256('<intended>'),
  })
  assert.equal(refused.status, 422)
  assert.equal(refused.body.status, 'invalid_page')
  assert.equal(call(root, 'publish', {
    id: 'p1', key: 'key-declared-1', base: 1, staged: 'x.html', sha256: 'ABC',
  }).body.status, 'invalid_request')
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html'])
  assert.equal(text(root, 'staging', 'x.html'), '<swapped>')
  assertSettled(root)
  const accepted = call(root, 'publish', {
    id: 'p1', key: 'key-declared-1', base: 1, staged: 'x.html', sha256: sha256('<swapped>'),
  })
  assert.equal(accepted.body.status, 'published')
})

test('a stale base is refused as advanced and writes nothing', () => {
  const root = seeded()
  assert.equal(publish(root, { base: 1, html: '<v2>' }).response.status, 200)
  const before = text(root, 'artifacts', 'p1.json')
  const { response } = publish(root, { base: 1, html: '<mine>' })
  assert.equal(response.status, 409)
  assert.equal(response.body.status, 'advanced')
  assert.equal(response.body.current_version, 2)
  assert.equal(text(root, 'artifacts', 'p1.json'), before)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
  assertSettled(root)
})

test('a new page cannot take an existing id, and an unknown id cannot be iterated', () => {
  const root = seeded()
  const taken = publish(root, { base: 0, html: '<again>' }).response
  assert.equal(taken.status, 409)
  assert.equal(taken.body.status, 'exists')
  const missing = publish(root, { id: 'never-made', base: 3, html: '<x>' }).response
  assert.equal(missing.status, 410, 'a 404 is reserved for a service that cannot be reached')
  assert.equal(missing.body.status, 'deleted')
  assert.equal(existsSync(at(root, 'artifacts', 'never-made.json')), false)
  assert.equal(existsSync(at(root, 'versions', 'never-made')), false)
})

test('concurrent publishes from the same base: exactly one wins, the rest are told to merge', async () => {
  const root = seeded()
  const attempts = Array.from({ length: 6 }, (_, index) => {
    const key = newKey()
    const staged = `p1-${key}.html`
    stage(root, staged, `<writer ${index}>`)
    return { index, key, body: { id: 'p1', key, base: 1, staged, chat_id: `chat-${index}`, note: 'race' } }
  })
  const results = await Promise.all(attempts.map((a) => callAsync(root, 'publish', a.body)))
  const published = results.filter((r) => r.body.status === 'published')
  const advanced = results.filter((r) => r.body.status === 'advanced')
  assert.equal(published.length, 1, JSON.stringify(results.map((r) => r.body.status)))
  assert.equal(advanced.length, 5)
  const winner = attempts[results.indexOf(published[0])]
  const record = json(root, 'artifacts', 'p1.json')
  assert.equal(record.current_version, 2)
  assert.equal(record.versions.length, 2)
  assert.equal(record.versions[1].publish_key, winner.key)
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), `<writer ${winner.index}>`)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
  assertSettled(root)
})

test('a request killed before its intent is durable published nothing, and a retry publishes once', () => {
  const root = seeded()
  const before = text(root, 'artifacts', 'p1.json')
  const dead = publish(root, { base: 1, html: '<v2>', stopAt: 'blob-durable' })
  assert.equal(text(root, 'artifacts', 'p1.json'), before)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html'])
  assert.deepEqual(names(root, 'operations', 'intents'), [])
  const retry = call(root, 'publish', dead.body)
  assert.equal(retry.status, 200)
  assert.equal(retry.body.status, 'published')
  assert.equal(retry.body.replayed, false)
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<v2>')
  assert.equal(json(root, 'artifacts', 'p1.json').versions.length, 2)
  assertSettled(root)
})

for (const stopAt of ['intent-durable', 'version-linked', 'record-durable', 'receipt-durable']) {
  test(`a publish killed at ${stopAt} is finished exactly once by retrying the same key`, () => {
    const root = seeded()
    const dead = publish(root, { base: 1, html: '<v2 body>', stopAt })
    // Even with the staged file gone, the journaled attempt completes.
    rmSync(at(root, 'staging'), { recursive: true, force: true })
    const retry = call(root, 'publish', dead.body)
    assert.equal(retry.status, 200, JSON.stringify(retry))
    assert.equal(retry.body.status, 'published')
    assert.equal(retry.body.version, 2)
    const record = json(root, 'artifacts', 'p1.json')
    assert.equal(record.current_version, 2)
    assert.deepEqual(record.versions.map((v) => v.v), [1, 2])
    assert.equal(record.versions.filter((v) => v.publish_key === dead.key).length, 1)
    assert.equal(record.versions[1].bytes, 9)
    assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<v2 body>')
    assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<v1>')
    assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
    assertSettled(root)
    // And a third identical request is still only a replay.
    const third = call(root, 'publish', dead.body)
    assert.equal(third.body.replayed, true)
    assert.equal(json(root, 'artifacts', 'p1.json').versions.length, 2)
  })

  test(`a publish killed at ${stopAt} is also finished by any other request, without a retry`, () => {
    const root = seeded()
    const dead = publish(root, { base: 1, html: '<v2>', stopAt })
    const other = publish(root, { id: 'p2', base: 0, html: '<other page>' }).response
    assert.equal(other.status, 200)
    assert.equal(json(root, 'artifacts', 'p1.json').current_version, 2)
    assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<v2>')
    assert.equal(json(root, 'operations', 'receipts', 'p1', `${dead.key}.json`).status, 'published')
    assertSettled(root)
    // A different chat that still thinks the page is at v1 must merge.
    const stale = publish(root, { base: 1, html: '<theirs>' }).response
    assert.equal(stale.body.status, 'advanced')
    assert.equal(stale.body.current_version, 2)
  })
}

test('the recover route settles a killed publish for a new page', () => {
  const root = tree()
  publish(root, { base: 0, html: '<first>', stopAt: 'version-linked' })
  assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false)
  const settled = call(root, 'recover', {})
  assert.deepEqual(settled.body, { status: 'settled', unsettled: {} })
  assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
  assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<first>')
  assertSettled(root)
})

test('an unrecorded version file of unknown origin is refused, never adopted or removed', () => {
  const root = seeded()
  // What an interrupted direct write by an older recipe leaves behind.
  writeFileSync(at(root, 'versions', 'p1', 'v2.html'), '<orphan>')
  const before = text(root, 'artifacts', 'p1.json')
  const first = publish(root, { base: 1, html: '<mine>' })
  assert.equal(first.response.status, 409)
  assert.equal(first.response.body.status, 'unknown_orphan')
  assert.equal(first.response.body.version, 2)
  // Identical bytes do not make it this caller's file either.
  const same = publish(root, { base: 1, html: '<orphan>' }).response
  assert.equal(same.body.status, 'unknown_orphan')
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<orphan>')
  assert.equal(text(root, 'artifacts', 'p1.json'), before)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'])
  assert.deepEqual(names(root, 'operations', 'receipts', 'p1').length, 1, 'only the seed receipt')
  assertSettled(root)
  // Once the owner removes it, the same request publishes.
  rmSync(at(root, 'versions', 'p1', 'v2.html'))
  const retry = call(root, 'publish', first.body)
  assert.equal(retry.body.status, 'published')
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<mine>')
})

test('a new page is refused when its version folder already holds unknown files', () => {
  const root = tree()
  mkdirSync(at(root, 'versions', 'p1'), { recursive: true })
  writeFileSync(at(root, 'versions', 'p1', 'v1.html'), '<orphan>')
  const { response } = publish(root, { base: 0, html: '<mine>' })
  assert.equal(response.status, 409)
  assert.equal(response.body.status, 'unknown_orphan')
  assert.deepEqual(response.body.files, ['v1.html'])
  assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<orphan>')
  assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false)
})

function withContent(root) {
  for (const folder of ['projects/p1/build/site', 'artifact-data/p1', 'shares', 'sources/p1']) {
    mkdirSync(at(root, folder), { recursive: true })
  }
  writeFileSync(at(root, 'projects/p1/build/site/index.html'), '<shared>')
  writeFileSync(at(root, 'artifact-data/p1/score.json'), '1')
  writeFileSync(at(root, 'shares/p1.json'), '{}')
  writeFileSync(at(root, 'sources/p1/main.tex'), 'source')
}

function assertDeleted(root) {
  assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false)
  for (const gone of ['versions/p1', 'projects/p1', 'artifact-data/p1', 'shares/p1.json']) {
    assert.equal(existsSync(at(root, gone)), false, gone)
  }
  assert.equal(text(root, 'sources/p1/main.tex'), 'source', 'a managed source tree is not page content')
  assert.equal(json(root, 'operations', 'tombstones', 'p1.json').id, 'p1')
  assert.equal(existsSync(at(root, 'operations', 'receipts', 'p1')), false)
  assertSettled(root)
}

test('delete removes the record and content, keeps sources, and leaves a permanent tombstone', () => {
  const root = seeded()
  const second = publish(root, { base: 1, html: '<v2>' })
  withContent(root)
  const other = publish(root, { id: 'p2', base: 0, html: '<other>' })
  const deleted = call(root, 'delete', { id: 'p1' })
  assert.equal(deleted.status, 200)
  assert.deepEqual(deleted.body, { status: 'deleted', id: 'p1', replayed: false, leftovers: [] })
  assertDeleted(root)
  assert.equal(json(root, 'artifacts', 'p2.json').current_version, 1, 'other pages are untouched')
  assert.equal(other.response.status, 200)

  // Nothing brings it back: not the next version, not a fresh create, not a replay.
  for (const attempt of [
    publish(root, { base: 2, html: '<v3>' }).response,
    publish(root, { base: 0, html: '<reborn>' }).response,
    (stage(root, second.body.staged, '<v2>'), call(root, 'publish', second.body)),
  ]) {
    assert.equal(attempt.status, 410)
    assert.equal(attempt.body.status, 'deleted')
  }
  assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false)
  assert.equal(existsSync(at(root, 'versions', 'p1')), false)

  const again = call(root, 'delete', { id: 'p1' })
  assert.deepEqual(again.body, { status: 'deleted', id: 'p1', replayed: true, leftovers: [] })
})

for (const stopAt of ['delete-intent-durable', 'tombstone-durable', 'record-removed', 'content-removed']) {
  test(`a delete killed at ${stopAt} is finished by the next request and cannot be outrun by a publish`, () => {
    const root = seeded()
    withContent(root)
    call(root, 'delete', { id: 'p1' }, { stopAt })
    // The very next request is a publish on the page being deleted.
    const racing = publish(root, { base: 1, html: '<late>' }).response
    assert.equal(racing.status, 410)
    assert.equal(racing.body.status, 'deleted')
    assertDeleted(root)
    const again = call(root, 'delete', { id: 'p1' })
    assert.equal(again.body.status, 'deleted')
    assert.equal(again.body.replayed, true)
  })
}

test('deleting a page with a half-applied publish finishes then removes it; its key replays as deleted', () => {
  for (const stopAt of ['intent-durable', 'version-linked', 'record-durable']) {
    const root = seeded()
    withContent(root)
    const dead = publish(root, { base: 1, html: '<v2>', stopAt })
    const deleted = call(root, 'delete', { id: 'p1' })
    assert.equal(deleted.body.status, 'deleted', stopAt)
    assertDeleted(root)
    stage(root, dead.body.staged, '<v2>')
    const replay = call(root, 'publish', dead.body)
    assert.equal(replay.status, 410, stopAt)
    assert.equal(existsSync(at(root, 'versions', 'p1')), false)
  }
})

test('a page with a live public link is not deleted until sharing is stopped', () => {
  const root = seeded()
  withContent(root)
  const before = text(root, 'artifacts', 'p1.json')
  const intact = (label) => {
    assert.equal(text(root, 'artifacts', 'p1.json'), before, label)
    assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<v1>', label)
    assert.equal(text(root, 'projects/p1/build/site/index.html'), '<shared>', label)
    assert.equal(existsSync(at(root, 'shares/p1.json')), true, label)
    assert.deepEqual(names(root, 'operations', 'tombstones'), [], label)
    assertSettled(root)
  }

  // What the platform writes on publish and removes only once the link is dead.
  writeFileSync(at(root, 'projects/p1/build/publish-token.txt'), 'abcdef0123456789')
  writeFileSync(at(root, 'shares/p1.json'), JSON.stringify({ published: true, project_id: 'p1', shared_version: 1 }))
  const hinted = call(root, 'delete', { id: 'p1' })
  assert.equal(hinted.status, 409)
  assert.deepEqual([hinted.body.status, hinted.body.evidence], ['shared', 'publish-token'])
  // The refusal reaches guests too, who cannot take a link down themselves.
  assert.match(hinted.body.detail, /owner can stop sharing/)
  assert.doesNotMatch(hinted.body.detail, /try again/i)
  intact('token hint')
  assert.equal(text(root, 'projects/p1/build/publish-token.txt'), 'abcdef0123456789')

  // The hint alone is enough, even when the app's own record says nothing.
  writeFileSync(at(root, 'shares/p1.json'), '{}')
  assert.equal(call(root, 'delete', { id: 'p1' }).body.evidence, 'publish-token')
  intact('token hint without a record')

  // The record alone is enough too: a lost hint does not prove the link is down.
  rmSync(at(root, 'projects/p1/build/publish-token.txt'))
  writeFileSync(at(root, 'shares/p1.json'), JSON.stringify({ published: true, project_id: 'p1', shared_version: 1 }))
  const recorded = call(root, 'delete', { id: 'p1' })
  assert.equal(recorded.status, 409)
  assert.deepEqual([recorded.body.status, recorded.body.evidence], ['shared', 'share-record'])
  intact('share record')

  // A refused delete leaves the page fully usable.
  assert.equal(publish(root, { base: 1, html: '<v2>' }).response.status, 200)

  // Sharing stopped: the hint is gone and the screen marked the record.
  writeFileSync(at(root, 'shares/p1.json'), JSON.stringify({ published: false, project_id: 'p1', unpublished_at: 'now' }))
  const deleted = call(root, 'delete', { id: 'p1' })
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body.status, 'deleted')
  assertDeleted(root)
})

test('a delete found pending is not finished once the page has a public link again', () => {
  const root = seeded()
  withContent(root)
  call(root, 'delete', { id: 'p1' }, { stopAt: 'delete-intent-durable' })
  writeFileSync(at(root, 'projects/p1/build/publish-token.txt'), 'abcdef0123456789')
  const settled = call(root, 'recover', {})
  assert.deepEqual(Object.keys(settled.body.unsettled), ['p1'])
  assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
  assert.equal(text(root, 'versions', 'p1', 'v1.html'), '<v1>')
  assert.equal(text(root, 'projects/p1/build/publish-token.txt'), 'abcdef0123456789')
  assert.deepEqual(names(root, 'operations', 'tombstones'), [])
  // Once sharing is stopped, the same pending delete completes.
  rmSync(at(root, 'projects/p1/build/publish-token.txt'))
  assert.deepEqual(call(root, 'recover', {}).body.unsettled, {})
  assertDeleted(root)
})

test('recovery syncs the version folder before the record, even when the link already exists', () => {
  for (const stopAt of ['version-link-created', 'version-linked']) {
    const root = seeded()
    // Killed after the hard link: with or without its directory sync.
    const dead = publish(root, { base: 1, html: '<v2>', stopAt })
    assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html', 'v2.html'], stopAt)
    assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
    const trace = at(root, 'trace.log')
    const retry = call(root, 'publish', dead.body, { env: { PAGES_TRACE: trace } })
    assert.equal(retry.body.status, 'published', stopAt)
    const steps = readFileSync(trace, 'utf8').trim().split('\n')
    const synced = steps.indexOf(`fsync ${at(root, 'versions', 'p1')}`)
    const recorded = steps.indexOf(`write ${at(root, 'artifacts', 'p1.json')}`)
    assert.notEqual(synced, -1, `${stopAt}: the version folder is synced\n${steps.join('\n')}`)
    assert.notEqual(recorded, -1, stopAt)
    assert.ok(synced < recorded, `${stopAt}: synced before the record certifies v2\n${steps.join('\n')}`)
    assert.equal(json(root, 'artifacts', 'p1.json').current_version, 2)
  }
})

test('a page written by the older direct recipe is iterated and deleted without rewriting what it holds', () => {
  const root = tree()
  const id = 'legacy-page-1a2b'
  mkdirSync(at(root, 'versions', id), { recursive: true })
  mkdirSync(at(root, 'artifacts'), { recursive: true })
  writeFileSync(at(root, 'versions', id, 'v1.html'), '<old v1>')
  writeFileSync(at(root, 'versions', id, 'v2.html'), '<old v2>')
  // Exactly what the earlier recipe wrote: no publish_key, plus fields this
  // service does not know.
  const legacy = {
    id, title: 'Old Page', description: 'From the old recipe.', chat_id: 'chat-old',
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', current_version: 2,
    versions: [
      { v: 1, created_at: '2026-01-01T00:00:00Z', chat_id: 'chat-old', note: 'first version', bytes: 8 },
      { v: 2, created_at: '2026-01-02T00:00:00Z', chat_id: 'chat-other', note: 'tweak', bytes: 8 },
    ],
    related_apps: [{ id: 39, slug: 'app-store', name: 'App Store' }],
    project_import: { template_id: 'latex:document', files: [{ storage_path: `sources/${id}/main.tex`, path: 'main.tex' }] },
    custom_field: { kept: true },
  }
  writeFileSync(at(root, 'artifacts', `${id}.json`), JSON.stringify(legacy))

  const stale = publish(root, { id, base: 1, html: '<mine>' }).response
  assert.equal(stale.body.status, 'advanced')
  assert.equal(stale.body.current_version, 2)

  const { key, response } = publish(root, { id, base: 2, html: '<new v3>' })
  assert.equal(response.status, 200, JSON.stringify(response))
  assert.equal(response.body.current_version, 3)
  const record = json(root, 'artifacts', `${id}.json`)
  assert.deepEqual(record.versions.slice(0, 2), legacy.versions, 'earlier entries are untouched')
  assert.deepEqual(
    [record.versions[2].v, record.versions[2].publish_key, record.versions[2].bytes],
    [3, key, 8],
  )
  for (const kept of ['id', 'title', 'description', 'chat_id', 'created_at', 'related_apps', 'project_import', 'custom_field']) {
    assert.deepEqual(record[kept], legacy[kept], kept)
  }
  assert.equal(record.current_version, 3)
  assert.equal(text(root, 'versions', id, 'v1.html'), '<old v1>')
  assert.equal(text(root, 'versions', id, 'v2.html'), '<old v2>')
  assert.equal(text(root, 'versions', id, 'v3.html'), '<new v3>')
  assertSettled(root)

  assert.equal(call(root, 'delete', { id }).body.status, 'deleted')
  assert.equal(existsSync(at(root, 'artifacts', `${id}.json`)), false)
  assert.equal(existsSync(at(root, 'versions', id)), false)
})

test('a long version history is still read: the small read limit is for the journal, not for records', () => {
  const root = tree()
  const id = 'big-history'
  const count = 20000
  const versions = Array.from({ length: count }, (_, index) => ({
    v: index + 1, created_at: '2026-01-01T00:00:00Z', chat_id: 'chat-old', note: 'n'.repeat(60), bytes: 1,
  }))
  const body = JSON.stringify({
    id, title: 'Long', description: '', chat_id: 'chat-old', created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z', current_version: count, versions,
  })
  assert.ok(body.length > 2 * 1024 * 1024, 'the record is larger than the journal limit')
  mkdirSync(at(root, 'artifacts'), { recursive: true })
  writeFileSync(at(root, 'artifacts', `${id}.json`), body)
  const { response } = publish(root, { id, base: count, html: '<next>' })
  assert.equal(response.status, 200, JSON.stringify(response))
  const record = json(root, 'artifacts', `${id}.json`)
  assert.equal(record.current_version, count + 1)
  assert.equal(record.versions.length, count + 1)
  assert.equal(text(root, 'versions', id, `v${count + 1}.html`), '<next>')
})

test('a journaled page is hashed only on the paths that link or withdraw a version', () => {
  const verifies = (trace) => (existsSync(trace)
    ? readFileSync(trace, 'utf8').split('\n').filter((line) => line.startsWith('verify ')).length
    : 0)

  // Already recorded: settling needs no page bytes.
  let root = seeded()
  let dead = publish(root, { base: 1, html: '<v2>', stopAt: 'record-durable' })
  let trace = at(root, 'trace.log')
  let retry = call(root, 'publish', dead.body, { env: { PAGES_TRACE: trace } })
  assert.equal(retry.body.status, 'published')
  assert.equal(verifies(trace), 0, 'committed path')

  // Advanced outside the service: aborting needs no page bytes.
  root = seeded()
  dead = publish(root, { base: 1, html: '<mine>', stopAt: 'intent-durable' })
  writeFileSync(at(root, 'versions', 'p1', 'v2.html'), '<theirs>')
  const record = json(root, 'artifacts', 'p1.json')
  record.current_version = 2
  record.versions.push({ v: 2, created_at: 'now', chat_id: 'other', note: 'direct', bytes: 8 })
  writeFileSync(at(root, 'artifacts', 'p1.json'), JSON.stringify(record))
  trace = at(root, 'trace.log')
  retry = call(root, 'publish', dead.body, { env: { PAGES_TRACE: trace } })
  assert.equal(retry.body.reason, 'advanced')
  assert.equal(verifies(trace), 0, 'aborted-advanced path')
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<theirs>')

  // A stuck page (unreadable record) is not re-hashed on every request.
  root = seeded()
  dead = publish(root, { base: 1, html: '<mine>', stopAt: 'intent-durable' })
  writeFileSync(at(root, 'artifacts', 'p1.json'), '{ torn')
  trace = at(root, 'trace.log')
  call(root, 'recover', {}, { env: { PAGES_TRACE: trace } })
  call(root, 'recover', {}, { env: { PAGES_TRACE: trace } })
  assert.equal(verifies(trace), 0, 'stuck on an unreadable record')

  // Linking a version does verify the exact journaled bytes first.
  root = seeded()
  dead = publish(root, { base: 1, html: '<v2>', stopAt: 'intent-durable' })
  trace = at(root, 'trace.log')
  retry = call(root, 'publish', dead.body, { env: { PAGES_TRACE: trace } })
  assert.equal(retry.body.status, 'published')
  assert.equal(verifies(trace), 1, 'link path')

  // Withdrawing this attempt's own file for a page deleted outside the
  // service still proves it is that file first.
  root = seeded()
  dead = publish(root, { base: 1, html: '<v2>', stopAt: 'version-linked' })
  rmSync(at(root, 'artifacts', 'p1.json'))
  trace = at(root, 'trace.log')
  retry = call(root, 'publish', dead.body, { env: { PAGES_TRACE: trace } })
  assert.equal(retry.body.reason, 'deleted')
  assert.equal(verifies(trace), 1, 'withdraw path')
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html'])
})

test('deleting an id with nothing stored still records the tombstone', () => {
  const root = tree()
  const deleted = call(root, 'delete', { id: 'ghost' })
  assert.equal(deleted.body.status, 'deleted')
  assert.equal(publish(root, { id: 'ghost', base: 0, html: '<x>' }).response.status, 410)
})

// Writers that bypass the service (an older recipe) are not serialized by it.
// A journaled attempt that meets their change is aborted without touching
// their files.
test('an unserialized writer taking the version first aborts the attempt and keeps its file', () => {
  const root = seeded()
  const dead = publish(root, { base: 1, html: '<mine>', stopAt: 'intent-durable' })
  writeFileSync(at(root, 'versions', 'p1', 'v2.html'), '<theirs>')
  const retry = call(root, 'publish', dead.body)
  assert.equal(retry.status, 409)
  assert.equal(retry.body.status, 'aborted')
  assert.equal(retry.body.reason, 'version_taken')
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<theirs>')
  assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
  assertSettled(root)
  assert.equal(call(root, 'publish', dead.body).body.replayed, true, 'the abort is a durable receipt')
})

test('an unserialized writer advancing the record first aborts the attempt as advanced', () => {
  const root = seeded()
  const dead = publish(root, { base: 1, html: '<mine>', stopAt: 'intent-durable' })
  writeFileSync(at(root, 'versions', 'p1', 'v2.html'), '<theirs>')
  const record = json(root, 'artifacts', 'p1.json')
  record.current_version = 2
  record.versions.push({ v: 2, created_at: 'now', chat_id: 'other', note: 'direct', bytes: 8 })
  writeFileSync(at(root, 'artifacts', 'p1.json'), JSON.stringify(record))
  const retry = call(root, 'publish', dead.body)
  assert.equal(retry.body.status, 'aborted')
  assert.equal(retry.body.reason, 'advanced')
  assert.equal(retry.body.current_version, 2)
  assert.equal(text(root, 'versions', 'p1', 'v2.html'), '<theirs>')
  assert.equal(json(root, 'artifacts', 'p1.json').versions.length, 2)
  assertSettled(root)
})

test('a record removed outside the service is never recreated by a pending publish', () => {
  for (const stopAt of ['intent-durable', 'version-linked']) {
    const root = seeded()
    const dead = publish(root, { base: 1, html: '<mine>', stopAt })
    rmSync(at(root, 'artifacts', 'p1.json'))
    const retry = call(root, 'publish', dead.body)
    assert.equal(retry.status, 409, stopAt)
    assert.equal(retry.body.status, 'aborted')
    assert.equal(retry.body.reason, 'deleted')
    assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false, stopAt)
    // Only the attempt's own journaled, never-recorded file is withdrawn.
    assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html'], stopAt)
    assertSettled(root)
  }
})

test('an unreadable record blocks only its own page and is left as it is', () => {
  const root = seeded()
  const dead = publish(root, { base: 1, html: '<mine>', stopAt: 'intent-durable' })
  writeFileSync(at(root, 'artifacts', 'p1.json'), '{ torn')
  const other = publish(root, { id: 'p2', base: 0, html: '<other>' }).response
  assert.equal(other.status, 200, 'another page still publishes')
  const retry = call(root, 'publish', dead.body)
  assert.equal(retry.status, 409)
  assert.equal(retry.body.status, 'pending_operation')
  assert.equal(text(root, 'artifacts', 'p1.json'), '{ torn')
  assert.deepEqual(names(root, 'operations', 'intents'), ['p1.json'], 'the intent waits, it is not dropped')
  // The owner can still delete the page.
  assert.equal(call(root, 'delete', { id: 'p1' }).body.status, 'deleted')
  assert.equal(existsSync(at(root, 'artifacts', 'p1.json')), false)
  assertSettled(root)
})

test('requests are validated before anything is written', () => {
  const root = seeded()
  const base = { id: 'p1', key: 'key-valid-1', base: 1, staged: 'x.html', chat_id: 'c' }
  stage(root, 'x.html', '<x>')
  for (const [change, status] of [
    [{ id: '../p1' }, 'invalid_request'],
    [{ id: 'a/b' }, 'invalid_request'],
    [{ id: '' }, 'invalid_request'],
    [{ key: 'short' }, 'invalid_request'],
    [{ key: '../../etc/x' }, 'invalid_request'],
    [{ base: '1' }, 'invalid_request'],
    [{ base: -1 }, 'invalid_request'],
    [{ base: true }, 'invalid_request'],
    [{ staged: '../artifacts/p1.json' }, 'invalid_request'],
    [{ staged: 'sub/x.html' }, 'invalid_request'],
    [{ staged: 'gone.html' }, 'staged_missing'],
    [{ note: 'n'.repeat(5000) }, 'invalid_request'],
    [{ related_apps: 'nope' }, 'invalid_request'],
  ]) {
    const refused = call(root, 'publish', { ...base, ...change })
    assert.equal(refused.status, 422, JSON.stringify(change))
    assert.equal(refused.body.status, status, JSON.stringify(change))
  }
  assert.equal(call(root, 'publish', { id: 'new-1', key: 'key-valid-2', base: 0, staged: 'x.html' }).body.status,
    'invalid_request', 'a new page needs a title')
  assert.equal(call(root, 'delete', { id: '../p1' }).status, 422)

  writeFileSync(at(root, 'staging', 'empty.html'), '')
  assert.equal(call(root, 'publish', { ...base, staged: 'empty.html' }).body.status, 'invalid_page')
  writeFileSync(at(root, 'secret.txt'), 'private')
  symlinkSync(at(root, 'secret.txt'), at(root, 'staging', 'link.html'))
  assert.equal(call(root, 'publish', { ...base, staged: 'link.html' }).body.status, 'staged_missing',
    'a symlink in staging is never followed')

  assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
  assert.deepEqual(names(root, 'versions', 'p1'), ['v1.html'])
  assert.deepEqual(names(root, 'operations', 'tombstones'), [])
  assertSettled(root)
})

test('only signed-in writers reach the operations, and only the declared routes exist', () => {
  const root = seeded()
  const body = { id: 'p1' }
  assert.equal(call(root, 'delete', body, { overrides: { public: true, actor: { scope: 'public' } } }).status, 403)
  assert.equal(call(root, 'delete', body, {
    overrides: { actor: { ...OWNER, delegated: true, access: 'read' } },
  }).status, 403)
  assert.equal(call(root, 'delete', body, { overrides: { method: 'GET' } }).status, 404)
  assert.equal(call(root, 'tools/delete', body).status, 404)
  assert.equal(call(root, 'purge', body).status, 404)
  assert.equal(json(root, 'artifacts', 'p1.json').current_version, 1)
  // The app's own frame and a trusted helper are writers.
  const helper = publish(root, { base: 1, html: '<v2>' })
  assert.equal(helper.response.status, 200)
  assert.equal(call(root, '/delete/', body, {
    overrides: { actor: { scope: 'app', app_id: 7, app_slug: 'pages', delegated: false, access: 'write' } },
  }).body.status, 'deleted')
})

// The recipe in pages.md, run unchanged except for the storage root, against
// the real service through a stand-in `mapi`.
const skill = readFileSync(path.join(repoRoot, 'pages.md'), 'utf8')
const heading = '## Publish a page (create or iterate)'
assert.notEqual(skill.indexOf(heading), -1, 'pages.md must keep the publish section')
const RECIPE = skill.slice(skill.indexOf(heading)).match(/```bash\n([\s\S]*?)\n```/)[1]
const ROOT_LINE = 'D="/data/apps/$PAGES_APP_ID"'
assert.ok(RECIPE.includes(ROOT_LINE), 'the recipe names the storage root once')

test('the pages.md recipe stops, without retrying, when the service is missing or forbidden', () => {
  const root = seeded()
  const before = text(root, 'artifacts', 'p1.json')
  for (const [name, env, code] of [
    ['no service on this Möbius', { FAKE_MAPI_PLATFORM: '404' }, 404],
    ['a platform refusal', { FAKE_MAPI_PLATFORM: '403' }, 403],
    ['a read-only helper', {
      FAKE_MAPI_ACTOR: JSON.stringify({ scope: null, app_id: null, delegated: true, access: 'read' }),
    }, 403],
  ]) {
    const stopped = recipe(root, '<h1>built</h1>', { AID: 'new-page-0001', KEY: 'recipe-stop-0001', ...env })
    assert.equal(stopped.status, 2, `${name}\n${stopped.stdout}${stopped.stderr}`)
    assert.match(stopped.stdout, new RegExp(`HTTP=${code}\\n`), name)
    assert.match(stopped.stdout, new RegExp(`STOP \\(HTTP ${code}\\)`), name)
    assert.match(stopped.stdout, /Retrying cannot help\. Do not write page files yourself/, name)
    assert.doesNotMatch(stopped.stdout, /not published — see the status above/, name)
    assert.equal(existsSync(at(root, 'artifacts', 'new-page-0001.json')), false, name)
    assert.equal(existsSync(at(root, 'versions', 'new-page-0001')), false, name)
    assert.deepEqual(names(root, 'staging'), [], name)
  }
  assert.equal(text(root, 'artifacts', 'p1.json'), before)
  // A deleted page is a domain answer (410), not a missing service.
  call(root, 'delete', { id: 'p1' })
  const gone = recipe(root, '<h1>built</h1>', { AID: 'p1', KEY: 'recipe-stop-0002' })
  assert.equal(gone.status, 1)
  assert.match(gone.stdout, /HTTP=410\n/)
  assert.match(gone.stdout, /"status": "deleted"/)
})

function recipe(root, html, env) {
  const work = mkdtempSync(path.join(tmpdir(), 'pages-recipe-'))
  dirs.push(work)
  mkdirSync(path.join(work, 'bin'))
  writeFileSync(path.join(work, 'bin', 'mapi'), `#!/bin/sh\nexec python3 "${fakeMapi}" "$@"\n`)
  chmodSync(path.join(work, 'bin', 'mapi'), 0o755)
  if (html !== null) writeFileSync(path.join(work, 'page.html'), html)
  return spawnSync('bash', ['-c', RECIPE.replace(ROOT_LINE, 'D="$TEST_ROOT"')], {
    cwd: work,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(work, 'bin')}:${process.env.PATH}`,
      TEST_ROOT: root, APP_STORAGE_DIR: root, PAGES_APP_ID: '7', CHAT_ID: 'chat-9',
      PAGES_SERVICE: servicePath, PAGES_DRIVER: driver,
      ...env,
    },
  })
}

test('the pages.md recipe creates, replays by key, iterates, and reports a refusal', () => {
  const root = tree()
  const created = recipe(root, '<h1>tips</h1>', { AID: 'tip-calculator-7f3a', KEY: 'recipe-key-0001' })
  assert.equal(created.status, 0, created.stdout + created.stderr)
  assert.match(created.stdout, /AID=tip-calculator-7f3a KEY=recipe-key-0001/)
  const record = json(root, 'artifacts', 'tip-calculator-7f3a.json')
  assert.equal(record.title, 'Tip Calculator')
  assert.equal(record.chat_id, 'chat-9')
  assert.equal(record.current_version, 1)
  assert.equal(text(root, 'versions', 'tip-calculator-7f3a', 'v1.html'), '<h1>tips</h1>')

  // Running the identical block again (a lost reply) publishes nothing new.
  const replayed = recipe(root, '<h1>tips</h1>', { AID: 'tip-calculator-7f3a', KEY: 'recipe-key-0001' })
  assert.equal(replayed.status, 0, replayed.stdout + replayed.stderr)
  assert.match(replayed.stdout, /"replayed": true/)
  assert.deepEqual(names(root, 'versions', 'tip-calculator-7f3a'), ['v1.html'])

  // The block as written mints its own id and key.
  const minted = recipe(root, '<p>second page</p>', {})
  assert.equal(minted.status, 0, minted.stdout + minted.stderr)
  assert.match(minted.stdout, /AID=tip-calculator-[0-9a-f]{4} KEY=[0-9a-f]{16} HTTP=200\n/)

  // A stale base exits non-zero and says why.
  const stale = recipe(root, '<h1>late</h1>', { AID: 'tip-calculator-7f3a', KEY: 'recipe-key-0002' })
  assert.equal(stale.status, 1)
  assert.match(stale.stdout, /"status": "exists"/)
  assert.match(stale.stdout, /not published/)

  const empty = recipe(root, '', { AID: 'tip-calculator-7f3a', KEY: 'recipe-key-0003' })
  assert.equal(empty.status, 1)
  assert.match(empty.stdout, /empty or missing/)
  const absent = recipe(root, null, { AID: 'tip-calculator-7f3a', KEY: 'recipe-key-0004' })
  assert.equal(absent.status, 1)
  assert.deepEqual(names(root, 'versions', 'tip-calculator-7f3a'), ['v1.html'])
  assert.deepEqual(names(root, 'staging'), [])
  assertSettled(root)
})
