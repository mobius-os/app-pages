// Where each origin chat sat in the newest-first chat list when it was last
// found: the listing key of the chat just before it, or null when it led the
// list. A later open asks for the one chat after that key and keeps the answer
// only when it is the wanted chat, so the title is as fresh as a full walk.
const CHAT_PLACE_LIMIT = 200
const chatPlaces = new Map()
const chatTitleLoads = new Map()
let chatTitlePermission = 'unknown'

async function responseDetail(response) {
  try {
    const body = await response.json()
    return body?.detail || body?.error || ''
  } catch {
    return ''
  }
}

async function responseError(response, fallback) {
  const detail = await responseDetail(response)
  const error = new Error(detail || fallback)
  error.status = response.status
  return error
}

export function makeStorage(appId, token) {
  const runtime = (typeof window !== 'undefined' && window.mobius?.storage) || null
  const auth = { Authorization: `Bearer ${token}` }

  function artifactDataPath(artifactId, key) {
    return `artifact-data/${artifactId}/${key}.json`
  }

  async function get(path) {
    if (runtime?.get) return runtime.get(path)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, { headers: auth })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Could not read ${path} (${response.status}).`)
    return response.json()
  }

  async function getFresh(path) {
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, { headers: auth })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Could not read ${path} (${response.status}).`)
    return response.json()
  }

  async function getText(path) {
    if (runtime?.getText) return runtime.getText(path)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, { headers: auth })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`Could not read ${path} (${response.status}).`)
    return response.text()
  }

  async function setJSON(path, value) {
    // Preserve the queued/synced contract, but propagate server refusals.
    // A string artifact value is still JSON, not a raw text file.
    if (typeof runtime?.durableWrite === 'function') {
      const result = await runtime.durableWrite(path, value, { kind: 'json' })
      return result.durability === 'queued' ? { queued: true } : { synced: true }
    }
    if (runtime?.set) return runtime.set(path, value)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    })
    if (!response.ok) throw await responseError(response, `Could not save ${path} (${response.status}).`)
    return { synced: true }
  }

  async function setText(path, value) {
    if (runtime?.setText) return runtime.setText(path, value)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': 'text/html;charset=utf-8' },
      body: value,
    })
    if (!response.ok) throw await responseError(response, `Could not save ${path} (${response.status}).`)
    return { synced: true }
  }

  async function setBlob(path, value) {
    if (runtime?.setBlob) return runtime.setBlob(path, value)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, {
      method: 'PUT',
      headers: { ...auth, 'Content-Type': value?.type || 'application/octet-stream' },
      body: value,
    })
    if (!response.ok) throw await responseError(response, `Could not save ${path} (${response.status}).`)
    return { synced: true }
  }

  async function remove(path) {
    if (runtime?.remove) return runtime.remove(path)
    const response = await fetch(`/api/storage/apps/${appId}/${path}`, {
      method: 'DELETE', headers: auth,
    })
    if (!response.ok && response.status !== 404) {
      throw new Error(`Could not remove ${path} (${response.status}).`)
    }
    return { synced: true }
  }

  // complete:false is what this device knows of the folder: enough to show,
  // never proof that anything else is absent.
  async function listWithStatus(prefix = '', options = {}) {
    if (runtime?.listWithStatus) {
      const listing = await runtime.listWithStatus(prefix, options)
      if (!Array.isArray(listing?.entries)) throw new Error('Incomplete folder listing.')
      return { entries: listing.entries, complete: listing.complete === true || listing.source === 'legacy' }
    }
    if (runtime?.list) return { entries: await runtime.list(prefix, options), complete: true }
    const entries = []
    const cursors = new Set()
    let cursor = null
    do {
      const params = new URLSearchParams({ limit: '500' })
      if (cursor) params.set('cursor', cursor)
      if (options.includeContent) params.set('include_content', 'true')
      const response = await fetch(`/api/storage/apps-list/${appId}/${prefix}?${params}`, { headers: auth })
      if (!response.ok) throw new Error(`Could not list ${prefix} (${response.status}).`)
      const page = await response.json()
      if (!Array.isArray(page?.entries)) throw new Error('Incomplete folder listing.')
      entries.push(...page.entries)
      cursor = page.next_cursor
      if (cursor != null && cursor !== '') {
        if (typeof cursor !== 'string' || cursors.has(cursor)) throw new Error('Invalid folder cursor.')
        cursors.add(cursor)
      }
    } while (cursor)
    return { entries, complete: true }
  }

  // Callers that act on membership (the key list) need the whole folder.
  async function list(prefix = '', options = {}) {
    const listing = await listWithStatus(prefix, options)
    if (!listing.complete) throw new Error('Incomplete folder listing.')
    return listing.entries
  }

  function subscribe(path, callback) {
    if (runtime?.subscribe) return runtime.subscribe(path, callback)
    let active = true
    get(path).then((value) => { if (active) callback(value) }).catch(() => {})
    return () => { active = false }
  }

  async function removeFolder(path) {
    const response = await fetch(`/api/storage/apps/${appId}/folder/${path}`, {
      method: 'DELETE', headers: auth,
    })
    if (!response.ok && response.status !== 404) {
      const detail = await responseDetail(response)
      throw new Error(detail || `Could not remove ${path} (${response.status}).`)
    }
    return { synced: true }
  }

  // Deleting a page is one operation owned by the app's service, which
  // serializes it with agent publishes and keeps a permanent tombstone. This
  // is deliberately a direct request: a queued or optimistic delete could not
  // be told apart from a finished one.
  async function deletePage(artifactId) {
    const response = await fetch(`/api/apps/${appId}/service/delete`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: artifactId }),
    })
    if (!response.ok) {
      throw await responseError(response, `Could not delete the page (${response.status}).`)
    }
    return response.json()
  }

  async function publish(projectId, linkPreview = null) {
    const response = await fetch(`/api/apps/${appId}/publish`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        project_id: projectId,
        ...(linkPreview ? { link_preview: linkPreview } : {}),
      }),
    })
    if (!response.ok) {
      throw await responseError(response, `Could not publish (${response.status}).`)
    }
    return response.json()
  }

  async function unpublish(projectId) {
    const response = await fetch(`/api/apps/${appId}/publish?project_id=${encodeURIComponent(projectId)}`, {
      method: 'DELETE', headers: auth,
    })
    if (!response.ok && response.status !== 404) {
      const detail = await responseDetail(response)
      throw new Error(detail || `Could not stop sharing (${response.status}).`)
    }
  }

  async function artifactDataGet(artifactId, key) {
    return get(artifactDataPath(artifactId, key))
  }

  async function artifactDataKeys(artifactId) {
    // Ordinary app storage already derives listings from the directory, so no
    // client-maintained index or Pages-specific API is needed.
    const entries = await list(`artifact-data/${artifactId}`)
    return entries
      .filter((entry) => entry?.type === 'file' && /^[a-z0-9._-]{1,64}\.json$/.test(entry.name || ''))
      .map((entry) => entry.name.slice(0, -5))
      .sort()
  }

  async function artifactDataSet(artifactId, key, value) {
    await setJSON(artifactDataPath(artifactId, key), value)
  }

  async function artifactDataRemove(artifactId, key) {
    await remove(artifactDataPath(artifactId, key))
  }

  return {
    get,
    getFresh,
    getText,
    setJSON,
    setText,
    setBlob,
    remove,
    list,
    listWithStatus,
    subscribe,
    removeFolder,
    deletePage,
    publish,
    unpublish,
    artifactDataGet,
    artifactDataKeys,
    artifactDataSet,
    artifactDataRemove,
  }
}

async function chatLogPage(token, params, signal) {
  const response = await fetch(`/api/chat-logs?${new URLSearchParams(params)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal,
  })
  // A denial is one-way: no lookup that started earlier may undo it.
  if (response.status === 403) chatTitlePermission = 'forbidden'
  return response
}

function rememberChatPlace(chatId, before) {
  chatPlaces.delete(chatId)
  chatPlaces.set(chatId, before)
  if (chatPlaces.size > CHAT_PLACE_LIMIT) chatPlaces.delete(chatPlaces.keys().next().value)
}

function chatTitleOf(item) {
  return String(item.title || 'Untitled chat')
}

const FORBIDDEN_CHAT_TITLE = Object.freeze({ permission: 'forbidden', title: null })

// The next page of a newest-first walk. The platform's `next_before` keyset
// cannot skip a chat when one ahead of it leaves the list between requests;
// servers that predate it still page by offset. A continuation that does not
// move forward is a broken listing, never the end of the list.
function nextChatLogPage(page, params, seen) {
  const before = page.next_before
  if (before?.recency_at && before?.id) {
    const next = { limit: '100', before_recency: String(before.recency_at), before_id: String(before.id) }
    const key = `${next.before_recency}\n${next.before_id}`
    if (seen.has(key)) throw new Error('Invalid chat title cursor.')
    seen.add(key)
    return next
  }
  const cursor = page.next_cursor
  if (cursor === null || cursor === undefined) return null
  if (params.cursor === undefined || !Number.isSafeInteger(cursor) || cursor <= Number(params.cursor)) {
    throw new Error('Invalid chat title cursor.')
  }
  return { limit: '100', cursor: String(cursor) }
}

// The one chat after a remembered place, or null when that shortcut cannot
// answer. The shortcut is optional: any ordinary failure to ask or to read
// the answer is a miss, so the regular walk still runs. Cancellation and a
// denial are not misses.
async function probeChatPlace(token, chatId, before, signal) {
  const params = before
    ? { limit: '1', before_recency: before.recency_at, before_id: before.id }
    : { limit: '1', cursor: '0' }
  let page
  try {
    const response = await chatLogPage(token, params, signal)
    if (response.status === 403) return FORBIDDEN_CHAT_TITLE
    if (!response.ok) return null
    page = await response.json()
  } catch (error) {
    if (signal.aborted) throw error
    return null
  }
  const item = Array.isArray(page?.items) ? page.items[0] : null
  return item && String(item.id) === chatId ? { permission: 'allowed', title: chatTitleOf(item) } : null
}

// One chat's title from the redacted chat list. Missing (deleted or hidden)
// chats read as null exactly as before, after the whole list was walked.
async function findChatTitle(token, chatId, signal) {
  if (chatPlaces.has(chatId)) {
    const found = await probeChatPlace(token, chatId, chatPlaces.get(chatId), signal)
    if (found) return found
    chatPlaces.delete(chatId)
  }
  let params = { limit: '100', cursor: '0' }
  let previous = null
  const seen = new Set()
  while (params) {
    signal.throwIfAborted()
    if (chatTitlePermission === 'forbidden') return FORBIDDEN_CHAT_TITLE
    const response = await chatLogPage(token, params, signal)
    if (response.status === 403) return FORBIDDEN_CHAT_TITLE
    if (!response.ok) throw new Error(`Could not load chat titles (${response.status}).`)
    const page = await response.json()
    if (!Array.isArray(page?.items)) throw new Error('Incomplete chat title listing.')
    for (const item of page.items) {
      if (!item?.id) continue
      if (String(item.id) === chatId) {
        if (!previous) rememberChatPlace(chatId, null)
        else if (previous.recency_at) rememberChatPlace(chatId, { recency_at: String(previous.recency_at), id: String(previous.id) })
        return { permission: 'allowed', title: chatTitleOf(item) }
      }
      previous = item
    }
    params = nextChatLogPage(page, params, seen)
  }
  return { permission: 'allowed', title: null }
}

function abortReason(signal) {
  return signal.reason ?? new DOMException('The chat title lookup was abandoned.', 'AbortError')
}

// Opens of one chat share one lookup. A reader that passes `signal` leaves
// when it aborts; once every reader has left, the lookup stops paging instead
// of walking the rest of the list for nobody. A denial observed by any lookup
// wins over a result still in flight.
export function loadChatTitle(token, chatId, { signal } = {}) {
  if (chatTitlePermission === 'forbidden') return Promise.resolve(FORBIDDEN_CHAT_TITLE)
  if (signal?.aborted) return Promise.reject(abortReason(signal))
  const key = String(chatId)
  let load = chatTitleLoads.get(key)
  if (!load) {
    const controller = new AbortController()
    load = { controller, readers: 0 }
    load.promise = findChatTitle(token, key, controller.signal)
      .then(result => (chatTitlePermission === 'forbidden' ? FORBIDDEN_CHAT_TITLE : result))
      .finally(() => { if (chatTitleLoads.get(key) === load) chatTitleLoads.delete(key) })
    // Settles unobserved when every reader has left.
    load.promise.catch(() => {})
    chatTitleLoads.set(key, load)
  }
  load.readers += 1
  if (!signal) return load.promise
  const shared = load
  return new Promise((resolve, reject) => {
    const leave = () => {
      reject(abortReason(signal))
      shared.readers -= 1
      if (shared.readers > 0) return
      if (chatTitleLoads.get(key) === shared) chatTitleLoads.delete(key)
      shared.controller.abort()
    }
    signal.addEventListener('abort', leave, { once: true })
    shared.promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', leave))
  })
}

// The origin-chat state Detail shows for `chatId`: a result that belongs to
// another (or no) chat is still loading, never a deleted chat.
export function originChatInfo(chatId, info) {
  if (!chatId) return { permission: 'allowed', title: null }
  if (info?.chatId !== String(chatId)) return { permission: 'loading', title: null }
  return { permission: info.permission, title: info.title || null }
}
