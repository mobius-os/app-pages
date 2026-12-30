import React from 'react'
import { formatDistanceToNowStrict } from 'date-fns'
import { Badge, List, ListRow, Modal } from '@mobius/ui'
import { CheckIcon } from './Icons.jsx'

function relativeTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Unknown time'
  return formatDistanceToNowStrict(date, { addSuffix: true })
}

function formatBytes(value) {
  const bytes = Math.max(0, Number(value) || 0)
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function VersionSheet({ open, versions, currentVersion, selectedVersion, onSelect, onClose }) {
  const ordered = [...(Array.isArray(versions) ? versions : [])]
    .sort((a, b) => Number(b.v) - Number(a.v))

  return (
    <Modal open={open} onClose={onClose} title="Version history" className="af-sheet">
      <List className="af-rows" label="Versions">
        {ordered.map((item) => {
          const selected = Number(item.v) === Number(selectedVersion)
          return (
            <ListRow
              key={item.v}
              wrap
              aria-pressed={selected}
              onClick={() => {
                onSelect(Number(item.v))
                onClose()
              }}
              title={<>Version {item.v}{Number(item.v) === Number(currentVersion) && <Badge>Current</Badge>}</>}
              subtitle={<>
                {item.note && <span className="af-version-note">{item.note}</span>}
                {relativeTime(item.created_at)} · {formatBytes(item.bytes)}
              </>}
              trail={selected && <CheckIcon size={18} />}
            />
          )
        })}
      </List>
    </Modal>
  )
}
