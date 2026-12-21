function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function reuseRecordList(current, next) {
  if (current.length !== next.length) return next
  return current.every((record, index) => sameJson(record, next[index]))
    ? current
    : next
}

export function reuseRecordMap(current, next) {
  if (current.size !== next.size) return next
  for (const [key, value] of next) {
    if (!current.has(key) || !sameJson(current.get(key), value)) return next
  }
  return current
}

// Reads a folder of JSON records. A partial listing still yields the records
// this device knows about; `complete` says whether absence means anything.
export async function readFolder(storage, prefix) {
  const { entries, complete } = await storage.listWithStatus(prefix, { includeContent: true })
  const values = await Promise.all(entries.map(async (entry) => {
    const path = entry?.path || (entry?.name ? `${prefix}${entry.name}` : null)
    if (typeof path !== 'string' || !path.endsWith('.json')) return null
    if (entry?.content !== undefined) {
      if (typeof entry.content !== 'string') return entry.content
      try {
        return JSON.parse(entry.content)
      } catch {
        return null
      }
    }
    return storage.getFresh(path).catch(() => null)
  }))
  return { records: values.filter((value) => value && typeof value === 'object'), complete }
}

// Known records are shown even when the folder is only partly known, but an
// empty partial listing is a cold cache, not an empty catalog.
export function knownCatalog(records, complete) {
  if (!complete && records.length === 0) {
    throw new Error('Offline, and this device has no saved copy of the catalog.')
  }
  return { records, partial: !complete }
}
