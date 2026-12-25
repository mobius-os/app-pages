import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AppHeader,
  AppShell,
  Button,
  ContentContainer,
  ErrorState,
  IconButton,
  PageHeader,
  SegmentedControl,
  Skeleton,
  ToastProvider,
  useToast,
} from '@mobius/ui'
import {
  artifactFilename,
  injectArtifactStorageShim,
  shareNeedsUpdate,
  publishedShare,
  stoppedShare,
  versionPath,
} from '../domain.js'
import { loadChatTitle, originChatInfo } from '../storage.js'
import {
  ARTIFACT_PREVIEW_FILENAME,
  artifactLinkPreviewMetadata,
  injectLegacyArtifactLinkPreview,
  renderArtifactLinkPreviewPng,
} from '../linkPreview.js'
import { ArtifactFrame } from '../preview/ArtifactFrame.jsx'
import { SourceViewer } from './SourceViewer.jsx'
import { VersionSheet } from './VersionTimeline.jsx'
import { ArtifactOptionsSheet, DeleteSheet, ShareSheet } from './ShareSheet.jsx'
import { copyPlainText } from './clipboard.js'
import { createDetailSync } from './detailSync.js'
import { removePageStorage } from './deletePage.js'
import { pollWhileVisible } from './adaptivePoll.js'
import { ChevronDownIcon, MoreIcon } from './Icons.jsx'

const PAGE_VIEWS = [
  { value: 'preview', label: 'Preview' },
  { value: 'source', label: 'Source' },
]

function postToShell(message) {
  window.parent.postMessage(message, '*')
}

function toPublicUrl(value) {
  try { return new URL(value, window.location.origin).href } catch { return String(value || '') }
}

const TOO_LARGE_MESSAGE = 'This page is too large to share — ask the agent to trim it.'

function isPayloadTooLarge(error) {
  return Number(error?.status || error?.response?.status) === 413
    || /\b413\b/.test(String(error?.message || ''))
}

function shareFailureMessage(error, fallback) {
  if (error?.userMessage) return error.userMessage
  if (isPayloadTooLarge(error)) return TOO_LARGE_MESSAGE
  return error?.message || fallback
}

/* The toasts live above the screen, so the screen itself can call them. */
export function Detail(props) {
  return <ToastProvider duration={3200}><DetailScreen {...props} /></ToastProvider>
}

function DetailScreen({ artifactId, storage, token, onPreviewFrame, onClose, onDeleted }) {
  const [record, setRecord] = useState(null)
  const [share, setShare] = useState(null)
  const [shareKnown, setShareKnown] = useState(false)
  const [status, setStatus] = useState('loading')
  const [selectedVersion, setSelectedVersion] = useState(null)
  const [sourceReloadTick, setSourceReloadTick] = useState(0)
  const [viewMode, setViewMode] = useState('preview')
  const [sourceState, setSourceState] = useState({ key: '', status: 'idle', html: '', message: '' })
  const [shareOpen, setShareOpen] = useState(false)
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const toast = useToast()
  const [chatTitleResult, setChatTitleResult] = useState(null)
  const detailSyncRef = useRef(null)

  const showToast = useCallback((message, tone) => { toast.show(message, { tone }) }, [toast])
  // For what happens while a dialog stays open: the dialog shows it itself.
  const showNotice = useCallback((message, tone) => { setNotice({ message, tone }) }, [])

  // A dialog opens and closes without the last one's message.
  useEffect(() => { setNotice(null) }, [shareOpen, optionsOpen, deleteOpen])

  useEffect(() => {
    setStatus('loading')
    setShare(null)
    setShareKnown(false)
    setSelectedVersion(null)
    setViewMode('preview')
    setSourceState({ key: '', status: 'idle', html: '', message: '' })
    // Set when the record or share differs from the last one seen, so the
    // poll keeps its fast cadence only while the page is actually changing.
    const lastSeen = {}
    let observedChange = false
    const noteObserved = (kind, value) => {
      const seen = JSON.stringify(value ?? null)
      if (lastSeen[kind] !== seen) observedChange = true
      lastSeen[kind] = seen
    }
    const acceptRecord = (value) => {
      noteObserved('record', value)
      setRecord((current) => {
        if (!value) return null
        if (!current || current.id !== value.id) return value
        const currentTime = new Date(current.updated_at || current.created_at || 0).getTime()
        const nextTime = new Date(value.updated_at || value.created_at || 0).getTime()
        const currentVersion = Number(current.current_version) || 0
        const nextVersion = Number(value.current_version) || 0
        return nextVersion > currentVersion || nextTime >= currentTime ? value : current
      })
      setStatus(value ? 'ready' : 'missing')
    }
    const acceptShare = (value) => {
      noteObserved('share', value)
      if (value) {
        setShare(value)
        setShareKnown(true)
        return
      }
      // Keep a recovered share visible: bounded absence rechecks still return
      // null, and clearing would make Stop sharing disappear from a page that
      // is genuinely still live.
      setShare((current) => (current?.recovered ? current : null))
      setShareKnown(true)
    }
    const sync = createDetailSync({
      artifactId,
      storage,
      onRecord: acceptRecord,
      onRecordError: (error) => {
        setStatus('error')
        showToast(error?.message || 'Page could not be loaded.', 'danger')
      },
      onShare: acceptShare,
      onRecoveredShare: (recovered) => {
        setShare((current) => (current?.published ? current : recovered))
      },
    })
    detailSyncRef.current = sync
    sync.start()
    // Each tick reports what was observed since the previous one instead of
    // awaiting its reads, so one stalled read never stalls the poll; the record
    // and share paths stay independent. A return to view or focus also
    // re-checks a share the gate would skip.
    const poll = pollWhileVisible(({ resumed }) => {
      const changed = observedChange
      observedChange = false
      void sync.refresh({ forceShare: resumed })
      return changed
    })
    window.addEventListener('focus', poll.poke)
    return () => {
      poll.stop()
      window.removeEventListener('focus', poll.poke)
      if (detailSyncRef.current === sync) detailSyncRef.current = null
      sync.dispose()
    }
  }, [artifactId, showToast, storage])

  useEffect(() => {
    if (!record?.chat_id) return undefined
    const chatId = String(record.chat_id)
    const leave = new AbortController()
    loadChatTitle(token, chatId, { signal: leave.signal })
      .then(({ permission, title }) => {
        if (!leave.signal.aborted) setChatTitleResult({ chatId, permission, title })
      })
      .catch(() => {
        if (!leave.signal.aborted) setChatTitleResult({ chatId, permission: 'error', title: null })
      })
    return () => leave.abort()
  }, [record?.chat_id, token])
  const chatInfo = originChatInfo(record?.chat_id, chatTitleResult)

  const currentVersion = Number(record?.current_version) || 1
  const previewVersion = selectedVersion || currentVersion
  const sourceKey = record ? `${record.id}:${previewVersion}` : ''
  const publicShare = useMemo(() => share ? { ...share, url: toPublicUrl(share.url) } : null, [share])
  const needsUpdate = shareNeedsUpdate(record, share)

  useEffect(() => {
    if (viewMode !== 'source' || !record) return undefined
    let active = true
    setSourceState({ key: sourceKey, status: 'loading', html: '', message: '' })
    storage.getText(versionPath(record.id, previewVersion))
      .then((html) => {
        if (!active) return
        if (html == null) throw new Error(`Version ${previewVersion} is missing.`)
        setSourceState({ key: sourceKey, status: 'ready', html, message: '' })
      })
      .catch((error) => {
        if (active) setSourceState({
          key: sourceKey,
          status: 'error',
          html: '',
          message: error?.message || 'Source could not be loaded.',
        })
      })
    return () => { active = false }
  }, [previewVersion, record?.id, sourceKey, sourceReloadTick, storage, viewMode])

  async function readVersionHtml(version) {
    const html = await storage.getText(versionPath(record.id, version))
    if (html == null) throw new Error(`Version ${version} is missing.`)
    return html
  }

  async function stageVersion(version) {
    const html = await readVersionHtml(version)
    const root = `projects/${record.id}/build/site`
    const preview = await renderArtifactLinkPreviewPng(record, version)
    await storage.removeFolder(root)
    const publishedHtml = injectArtifactStorageShim(html, { variant: 'published' })
    const saved = await Promise.all([
      storage.setText(`${root}/index.html`, publishedHtml),
      storage.setBlob(`${root}/${ARTIFACT_PREVIEW_FILENAME}`, preview),
    ])
    if (saved.some((result) => result?.queued)) {
      throw new Error('Connect to the internet before sharing this artifact.')
    }
  }

  async function stageLegacyMetadata(version, publicUrl) {
    const html = await readVersionHtml(version)
    const publishedHtml = injectArtifactStorageShim(html, { variant: 'published' })
    const withPreview = injectLegacyArtifactLinkPreview(
      publishedHtml,
      publicUrl,
      artifactLinkPreviewMetadata(record, version),
    )
    const saved = await storage.setText(
      `projects/${record.id}/build/site/index.html`,
      withPreview,
    )
    if (saved?.queued) {
      throw new Error('Connect to the internet before sharing this artifact.')
    }
  }

  function reflectLocalShare(next) {
    if (detailSyncRef.current) {
      detailSyncRef.current.acceptLocalShare(next)
    } else {
      setShare(next)
      setShareKnown(true)
    }
  }

  async function publish(version) {
    if (!record || busy) return
    setBusy('publish')
    const updating = Boolean(share?.published)
    try {
      await stageVersion(version)
      const metadata = artifactLinkPreviewMetadata(record, version)
      let result = await storage.publish(record.id, metadata)
      // Older Möbius releases do not yet add canonical metadata while making
      // the snapshot. They ignore link_preview and return no public_url, so
      // restage only the HTML once while keeping the same preview asset.
      if (!result.public_url) {
        await stageLegacyMetadata(version, toPublicUrl(result.url))
        result = await storage.publish(record.id, metadata)
      }
      // The snapshot is live now; that is the source of truth. Reflect it in
      // the UI immediately, then persist the share record BEST-EFFORT. If that
      // write fails, the platform already wrote a token hint into the project
      // that the detail synchronizer reads back — so there is nothing
      // to compensate, and the old rollback dance (which also mis-staged a
      // recovered share's null version) is gone.
      const next = publishedShare({
        id: record.id,
        version,
        token: result.token,
        url: result.public_url || result.url,
      })
      reflectLocalShare(next)
      showNotice(updating ? `Shared version updated to v${version}.` : 'Public link created.', 'success')
      try {
        await storage.setJSON(`shares/${record.id}.json`, next)
      } catch { /* live + recoverable from the token hint; nothing to undo */ }
    } catch (error) {
      showNotice(shareFailureMessage(error, 'Page could not be shared.'), 'danger')
    } finally {
      setBusy('')
    }
  }

  async function stopSharing() {
    if (!record || busy) return
    setBusy('stop')
    try {
      await storage.unpublish(record.id)
      // The URL is dead now — reflect it before the metadata write so a failed
      // record save cannot leave the UI stuck showing a live share for a link
      // that is already gone.
      const next = stoppedShare(share)
      reflectLocalShare(next)
      showNotice('Public link removed.', 'success')
      try {
        await storage.setJSON(`shares/${record.id}.json`, next)
      } catch { /* the link is down; a stale record self-heals on next load */ }
    } catch (error) {
      showNotice(shareFailureMessage(error, 'Sharing could not be stopped.'), 'danger')
    } finally {
      setBusy('')
    }
  }

  async function copyLink() {
    const url = publicShare?.url
    if (!url) return
    if (await copyPlainText(url)) {
      showNotice('Public link copied.', 'success')
    } else {
      showNotice('Copy is unavailable. Open the page and copy its address.', 'danger')
    }
  }

  async function selectedHtml() {
    if (sourceState.key === sourceKey && sourceState.status === 'ready') return sourceState.html
    return readVersionHtml(previewVersion)
  }

  async function copyHtml() {
    if (!record || busy) return
    setBusy('copy')
    try {
      const html = await selectedHtml()
      if (!await copyPlainText(html)) throw new Error('clipboard unavailable')
      setOptionsOpen(false)
      showToast('Copied.', 'success')
    } catch {
      showNotice('Copy is unavailable. Switch to Source and select the HTML.', 'danger')
    } finally {
      setBusy('')
    }
  }

  async function downloadHtml() {
    if (!record || busy) return
    setBusy('download')
    try {
      const html = await selectedHtml()
      const blob = new Blob([html], { type: 'application/octet-stream' })
      const objectUrl = URL.createObjectURL(blob)
      try {
        const anchor = document.createElement('a')
        anchor.href = objectUrl
        anchor.download = artifactFilename(record.title, previewVersion)
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
      } finally {
        URL.revokeObjectURL(objectUrl)
      }
      setOptionsOpen(false)
      showToast('Download started.', 'success')
    } catch (error) {
      showNotice(error?.message || 'HTML could not be downloaded.', 'danger')
    } finally {
      setBusy('')
    }
  }

  async function deleteArtifact() {
    if (!record || busy) return
    setBusy('delete')
    try {
      if (!shareKnown || share?.published) {
        try {
          await storage.unpublish(record.id)
        } catch {
          showNotice('Couldn\'t revoke the public link \u2014 try again', 'danger')
          setBusy('')
          return
        }
      }
      await removePageStorage(storage, record.id)
      onDeleted(record.id)
    } catch (error) {
      showNotice(error?.message || 'Page could not be deleted.', 'danger')
      setBusy('')
    }
  }

  function openOriginChat() {
    if (!record?.chat_id) {
      showNotice('The origin chat is no longer available.')
      return
    }
    if (chatInfo.permission === 'allowed' && !chatInfo.title) {
      showNotice('The origin chat was deleted.')
      return
    }
    setOptionsOpen(false)
    postToShell({ type: 'moebius:open-chat', chatId: record.chat_id })
  }

  const back = { label: 'Pages', onClick: onClose }

  if (status === 'loading') {
    return (
      <AppShell className="af-detail" width="wide" bodyClassName="af-artifact-stage" header={<AppHeader back={back} />}>
        <div className="af-stage-loading" role="status" aria-label="Loading page"><Skeleton height="100%" radius={0} /></div>
      </AppShell>
    )
  }

  if (status === 'missing' || status === 'error' || !record) {
    return (
      <AppShell className="af-detail" width="wide" header={<AppHeader back={back} />}>
        <ContentContainer>
          <PageHeader large title="Page unavailable" />
          <ErrorState title="This page could not be found" actions={<Button onClick={onClose}>Back to pages</Button>}>
            It may have been deleted while the catalog was open.
          </ErrorState>
        </ContentContainer>
      </AppShell>
    )
  }

  const deletedChat = chatInfo.permission === 'allowed' && !chatInfo.title
  const showChatTitle = chatInfo.permission !== 'forbidden'
  const fromLabel = chatInfo.permission === 'loading'
    ? 'Finding origin chat…'
    : deletedChat
      ? 'a deleted chat'
      : chatInfo.permission === 'error'
        ? 'chat title unavailable'
        : chatInfo.title

  return (
    <AppShell
      className="af-detail"
      width="wide"
      bodyClassName="af-artifact-stage"
      header={(
        <AppHeader
          back={back}
          actions={<>
            <SegmentedControl label="Page view" options={PAGE_VIEWS} value={viewMode} onChange={setViewMode} />
            <IconButton className="af-options" label="Page options" data-update={needsUpdate ? '' : undefined} onClick={() => setOptionsOpen(true)} icon={<MoreIcon />} />
          </>}
        >
          <h1 className="af-detail-heading">
            <button type="button" onClick={() => setVersionsOpen(true)} aria-label={`${record.title || 'Untitled page'}. Choose page version, currently ${previewVersion}`}>
              <span className="af-detail-title">{record.title || 'Untitled page'}</span>
              <span className="af-detail-version">{previewVersion === currentVersion ? `v${currentVersion}` : `Viewing v${previewVersion}`}</span>
              <ChevronDownIcon size={16} />
            </button>
          </h1>
        </AppHeader>
      )}
    >
        {viewMode === 'preview'
          ? (
            <ArtifactFrame
              artifactId={record.id}
              version={previewVersion}
              storage={storage}
              onPreviewFrame={onPreviewFrame}
              writable={previewVersion === currentVersion}
            />
          )
          : (
            <div className="af-source" aria-label={`HTML source, version ${previewVersion}`}>
              {(sourceState.key !== sourceKey || sourceState.status === 'loading') && (
                <div className="af-stage-loading" role="status" aria-label="Loading page source"><Skeleton height="100%" radius={0} /></div>
              )}
              {sourceState.key === sourceKey && sourceState.status === 'error' && (
                <ErrorState title="Source unavailable" onRetry={() => setSourceReloadTick((n) => n + 1)} retryLabel="Reload">
                  {sourceState.message}
                </ErrorState>
              )}
              {sourceState.key === sourceKey && sourceState.status === 'ready' && (
                <SourceViewer
                  value={sourceState.html}
                  docKey={sourceKey}
                  label={`HTML source, version ${previewVersion}`}
                />
              )}
            </div>
          )}

      <ArtifactOptionsSheet
        open={optionsOpen}
        busy={Boolean(busy)}
        notice={notice}
        description={record.description}
        originLabel={deletedChat ? 'Chat deleted' : showChatTitle && fromLabel ? `From: ${fromLabel}` : 'Return to the conversation'}
        originDisabled={deletedChat}
        shareLabel={share?.published ? 'Manage sharing' : 'Share'}
        shareDescription={share?.published ? (needsUpdate ? `Update public link to v${currentVersion}` : 'Public link is current') : 'Publish a public snapshot'}
        onClose={() => setOptionsOpen(false)}
        onShare={() => {
          setOptionsOpen(false)
          setShareOpen(true)
        }}
        onOpenOrigin={openOriginChat}
        onCopy={copyHtml}
        onDownload={downloadHtml}
        onDelete={() => {
          setOptionsOpen(false)
          setDeleteOpen(true)
        }}
      />
      {/* After the options dialog: that one closes first, so focus has somewhere to return. */}
      <ShareSheet open={shareOpen} artifact={record} share={publicShare} busy={busy} notice={notice} needsUpdate={needsUpdate} onClose={() => setShareOpen(false)} onPublish={publish} onCopy={copyLink} onStop={stopSharing} />
      <VersionSheet
        open={versionsOpen}
        versions={record.versions}
        currentVersion={currentVersion}
        selectedVersion={previewVersion}
        onSelect={(version) => setSelectedVersion(version === currentVersion ? null : version)}
        onClose={() => setVersionsOpen(false)}
      />
      <DeleteSheet open={deleteOpen} title={record.title} busy={busy === 'delete'} notice={notice} onClose={() => setDeleteOpen(false)} onDelete={deleteArtifact} />
    </AppShell>
  )
}
