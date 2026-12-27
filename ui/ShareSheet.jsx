import React, { useEffect, useMemo, useRef } from 'react'
import { Alert, Button, ConfirmDialog, IconButton, List, ListRow, Modal } from '@mobius/ui'
import { artifactLinkPreviewDataUrl } from '../linkPreview.js'
import {
  ArrowUpRightIcon,
  ChatIcon,
  CopyIcon,
  DownloadIcon,
  ShareIcon,
  TrashIcon,
} from './Icons.jsx'

/* A dialog covers the app's toasts, so what happened is said inside it. On a
   short screen the end of the dialog is out of view, so it is scrolled to. */
function Notice({ notice }) {
  const ref = useRef(null)
  useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest' }) }, [notice])
  return notice ? <div ref={ref}><Alert className="af-notice" tone={notice.tone} title={notice.message} /></div> : null
}

export function ShareSheet({
  open,
  artifact,
  share,
  busy,
  needsUpdate,
  notice,
  onClose,
  onPublish,
  onCopy,
  onStop,
}) {
  const current = Number(artifact?.current_version) || 1
  const shared = Boolean(share?.published)
  const previewVersion = shared && !share?.recovered
    ? Number(share?.shared_version) || current
    : current
  const previewUrl = useMemo(
    () => open ? artifactLinkPreviewDataUrl(artifact, previewVersion) : '',
    [open, artifact, previewVersion],
  )
  const disabled = Boolean(busy)
  return (
    <Modal
      open={open}
      onClose={disabled ? undefined : onClose}
      title={shared ? 'Shared page' : 'Share this page'}
      closeLabel="Close sharing"
      className="af-sheet"
      footer={shared ? (
        <>
          <Button color="danger" onClick={onStop} disabled={disabled} loading={busy === 'stop'}>{busy === 'stop' ? 'Stopping…' : 'Stop sharing'}</Button>
          {needsUpdate && (
            <Button onClick={() => onPublish(current)} disabled={disabled} loading={busy === 'publish'}>
              {busy === 'publish' ? 'Updating…' : `Update to v${current}`}
            </Button>
          )}
        </>
      ) : (
        <Button onClick={() => onPublish(current)} disabled={disabled} loading={busy === 'publish'}>
          {busy === 'publish' ? 'Publishing…' : `Share version ${current}`}
        </Button>
      )}
    >
      <p>{shared
        ? (share.recovered
          // Recovered from the platform's token hint after the share
          // record was lost — the version only ever lived in that record,
          // so claim nothing about it.
          ? 'This page has a public link, but its saved share details were lost. Stop sharing to take it down.'
          : `Public snapshot: version ${share.shared_version}`)
        : `Publish version ${current} as a public snapshot.`}</p>

      <figure className="af-share-preview">
        <img src={previewUrl} alt="" />
        <figcaption>
          <span>Link preview</span>
          <span>v{previewVersion}</span>
        </figcaption>
      </figure>

      {shared && share.url && (
        <div className="af-share-link">
          <span className="af-share-url">{share.url}</span>
          <IconButton label="Open shared page" href={share.url} target="_blank" rel="noopener noreferrer" icon={<ArrowUpRightIcon />} />
          <Button onClick={onCopy} disabled={disabled} icon={<CopyIcon />}>Copy link</Button>
        </div>
      )}
      <Notice notice={notice} />
    </Modal>
  )
}

export function ArtifactOptionsSheet({
  open,
  busy,
  notice,
  description,
  originLabel,
  originDisabled,
  shareLabel,
  shareDescription,
  onClose,
  onShare,
  onOpenOrigin,
  onCopy,
  onDownload,
  onDelete,
}) {
  return (
    <Modal open={open} onClose={busy ? undefined : onClose} title="Page options" className="af-sheet">
      {description && <p>{description}</p>}
      <List className="af-rows" label="Page options">
        <ListRow wrap lead={<ShareIcon />} title={shareLabel} subtitle={shareDescription} onClick={onShare} disabled={busy} />
        <ListRow wrap lead={<ChatIcon />} title="Open origin chat" subtitle={originLabel} onClick={onOpenOrigin} disabled={busy || originDisabled} />
        <ListRow wrap lead={<CopyIcon />} title="Copy HTML" subtitle="Copy the selected version as plain text" onClick={onCopy} disabled={busy} />
        <ListRow wrap lead={<DownloadIcon />} title="Download HTML (includes scripts)" subtitle="Scripts may run when the downloaded file is opened" onClick={onDownload} disabled={busy} />
        <ListRow wrap className="af-danger" lead={<TrashIcon />} title="Delete…" subtitle="Remove every version and public share" onClick={onDelete} disabled={busy} />
      </List>
      <Notice notice={notice} />
    </Modal>
  )
}

export function DeleteSheet({ open, title, busy, notice, onClose, onDelete }) {
  return (
    <ConfirmDialog
      open={open}
      tone="danger"
      title={`Delete “${title || 'Untitled page'}”?`}
      message={<>
        This removes every version and stops public sharing. This action cannot be undone.
        {notice && <span className="af-delete-error" role="alert">{notice.message}</span>}
      </>}
      confirmLabel={busy ? 'Deleting…' : 'Delete page'}
      busy={busy}
      onCancel={busy ? undefined : onClose}
      onConfirm={onDelete}
    />
  )
}
