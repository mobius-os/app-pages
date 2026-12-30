import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function readSource(relativePath) {
  return readFile(path.join(repoRoot, relativePath), 'utf8')
}

test('preview iframe keeps the exact opaque-origin sandbox boundary', async () => {
  const source = await readSource('preview/ArtifactFrame.jsx')
  const sandbox = source.match(/\bsandbox="([^"]+)"/)
  assert.ok(sandbox, 'preview iframe must declare a literal sandbox')
  assert.equal(sandbox[1], 'allow-scripts allow-popups allow-popups-to-escape-sandbox')
  assert.doesNotMatch(sandbox[1], /allow-same-origin|allow-downloads/)
})

test('app source contains no removed new-chat handoff', async () => {
  const manifest = JSON.parse(await readSource('mobius.json'))
  const sourceFiles = [...new Set([manifest.entry, ...manifest.source_files])]
  const forbiddenHandoff = ['moebius', 'new-chat'].join(':')
  for (const file of sourceFiles) {
    assert.doesNotMatch(await readSource(file), new RegExp(forbiddenHandoff), file)
  }
})

test('source view delegates immutable HTML to a read-only CodeMirror surface', async () => {
  const source = await readSource('ui/Detail.jsx')
  const viewer = await readSource('ui/SourceViewer.jsx')
  assert.match(source, /<SourceViewer[\s\S]*?value=\{sourceState\.html\}[\s\S]*?docKey=\{sourceKey\}/)
  assert.match(viewer, /EditorState\.readOnly\.of\(true\)/)
  assert.match(viewer, /EditorView\.editable\.of\(false\)/)
  assert.match(viewer, /EditorView\.lineWrapping/)
  assert.doesNotMatch(source, /dangerouslySetInnerHTML/)
})

test('artifact detail is the single full-height preview surface', async () => {
  const detail = await readSource('ui/Detail.jsx')
  const theme = await readSource('theme.js')
  assert.match(detail, /className="af-detail"\s+width="wide"\s+bodyClassName="af-artifact-stage"/)
  assert.match(detail, /onShare=\{\(\) => \{[\s\S]*?setOptionsOpen\(false\)[\s\S]*?setShareOpen\(true\)/)
  assert.doesNotMatch(detail, /toggleFullscreen|artifact-preview|ExpandIcon/)
  assert.doesNotMatch(detail, /Reload preview|Version v\{previewVersion\}|af-preview-toolbar/)
  assert.match(detail, /\{ value: 'preview', label: 'Preview' \},\s*\{ value: 'source', label: 'Source' \}/)
  assert.match(detail, /<SegmentedControl label="Page view" options=\{PAGE_VIEWS\} value=\{viewMode\} onChange=\{setViewMode\} \/>/)
  assert.match(theme, /\.af-artifact-stage\s*\{[\s\S]*?flex:\s*1;[\s\S]*?min-height:\s*0;/)
  assert.doesNotMatch(theme, /\.af-preview-shell\.is-fullscreen/)
})

test('the list and an open page share the kit frame and one wide column', async () => {
  const gallery = await readSource('ui/Gallery.jsx')
  const detail = await readSource('ui/Detail.jsx')
  assert.match(gallery, /<AppShell\s+width="wide"/)
  assert.equal(detail.match(/<AppShell\b[^>]*?width="wide"/g)?.length, 3, 'loading, unavailable and open')
  assert.equal(detail.match(/back=\{back\}/g)?.length, 3, 'every state has the same named way back')
  assert.match(detail, /const back = \{ label: 'Pages', onClick: onClose \}/)
})

test('an open page covers the list in every state', async () => {
  // A missing page used to render below the fold while the list stayed inert.
  const detail = await readSource('ui/Detail.jsx')
  const theme = await readSource('theme.js')
  assert.equal(detail.match(/className="af-detail"/g)?.length, 3)
  assert.match(theme, /\.af-gallery \{ isolation: isolate; \}/)
})

test('what happens while a dialog stays open is said inside it', async () => {
  // A modal dialog covers the toasts.
  const detail = await readSource('ui/Detail.jsx')
  const sheets = await readSource('ui/ShareSheet.jsx')
  assert.equal(detail.match(/notice=\{notice\}/g)?.length, 3)
  assert.match(detail, /showNotice\('Public link copied\.', 'success'\)/)
  assert.match(detail, /setOptionsOpen\(false\)\n\s+showToast\('Copied\.', 'success'\)/)
  assert.match(sheets, /role="alert">\{notice\.message\}/)
})

test('manifest keeps the Pages system prompt wiring', async () => {
  const manifest = JSON.parse(await readSource('mobius.json'))
  assert.equal(manifest.id, 'pages')
  assert.equal(manifest.previous_id, 'artifacts')
  assert.equal(
    manifest.previous_manifest_url,
    'https://raw.githubusercontent.com/mobius-os/app-artifacts/main/mobius.json',
  )
  assert.equal(manifest.homepage, 'https://github.com/mobius-os/app-pages')
  assert.equal(manifest.system_app, true)
  assert.equal(manifest.system_prompt, 'pages-core.md')
  assert.deepEqual(manifest.skills, ['pages.md'])
  assert.ok(manifest.source_files.includes('pages-core.md'))
})

test('pages skill publishes only through the service and never repairs files by hand', async () => {
  const skill = await readSource('pages.md')
  assert.match(skill, /test -s page\.html/)
  assert.match(skill, /mapi -X POST "\/api\/apps\/\$PAGES_APP_ID\/service\/publish"/)
  assert.match(skill, /KEY="\$\{KEY:-\$\(openssl rand -hex 8\)\}"/)
  assert.match(skill, /Never just raise `BASE`/)
  assert.match(skill, /"sha256": hashlib\.sha256\(open\(page, "rb"\)\.read\(\)\)\.hexdigest\(\)/)
  assert.match(skill, /Never retry a changed page under an old key/)
  // A missing or forbidden service is terminal, never a reason to retry or to
  // fall back to direct writes.
  assert.match(skill, /case "\$CODE" in 403\|404\)[\s\S]*?exit 2 ;;/)
  assert.match(skill, /\| HTTP 404 or 403 [^\n]*\*\*Stop\.\*\* Do not run the block again/)
  assert.doesNotMatch(skill, /\| `busy`[^\n]*40[34]/)
  assert.match(skill, /neither adopts nor removes it/)
  // No direct writer of records or versions remains in the recipe.
  assert.doesNotMatch(skill, /noclobber|os\.replace|> "\$D\/versions|open\(tmp, "w"\)/)
  assert.doesNotMatch(skill, /retry with the next number/)
  // The syntax-check recipe's behavior is exercised in syntax-recipe.test.mjs.
  // Its parser comes from one absolute host directory, never one near the page.
  const recipe = skill.slice(skill.indexOf('### Syntax-check inline JS')).match(/```bash\n([\s\S]*?)\n```/)[1]
  assert.match(recipe, /process\.env\.MOBIUS_FRONTEND_NODE_MODULES \|\| '\/app\/shell-src\/node_modules'/)
  assert.match(recipe, /if \(!isAbsolute\(root\)\)/)
  assert.doesNotMatch(recipe, /createRequire|resolve\(|'node_modules'|process\.cwd/)
  // Only exit 1 from node --check is a verdict; anything unfinished is status 2.
  assert.match(recipe, /r\.error \|\| r\.signal \|\| \(r\.status !== 0 && r\.status !== 1\)/)
})

test('storage bridge identifies only the mounted opaque preview frame', async () => {
  const source = await readSource('index.jsx')
  assert.match(source, /event\.source !== mounted\.frame\.contentWindow/)
  assert.doesNotMatch(source, /event\.origin\s*===/)
  assert.match(source, /planArtifactStorageRequest\(message, mounted\)/)
})

test('published staging injects storage without changing immutable version HTML', async () => {
  const source = await readSource('ui/Detail.jsx')
  assert.match(source, /injectArtifactStorageShim\(html, \{ variant: 'published' \}\)/)
  assert.match(source, /setText\(`\$\{root\}\/index\.html`, publishedHtml\)/)
  assert.match(source, /setBlob\(`\$\{root\}\/\$\{ARTIFACT_PREVIEW_FILENAME\}`/)
})

test('every sharing-sheet icon used by a rendered branch remains imported', async () => {
  const source = await readSource('ui/ShareSheet.jsx')
  const imported = source.match(/import\s+\{([^}]+)\}\s+from '\.\/Icons\.jsx'/)
  assert.ok(imported, 'the shared sheet icon import must remain explicit')
  const importedNames = new Set(
    imported[1].split(',').map((name) => name.trim()).filter(Boolean),
  )
  const used = [...source.matchAll(/<([A-Z][A-Za-z]+Icon)\b/g)]
    .map((match) => match[1])
  for (const icon of used) {
    assert.ok(importedNames.has(icon), `${icon} is rendered but not imported`)
  }
})

test('the in-flight storage cap is never reset on frame remount', async () => {
  // Entries drain when each request settles, so clearing the set on remount
  // would reset the cap while the old document's fetches are still queued —
  // letting a reload admit another full batch of up-to-64KB values on top.
  const source = await readSource('index.jsx')
  assert.doesNotMatch(
    source,
    /storageRequestsRef\.current\.clear\(\)/,
    'the pending-request set must drain naturally, never be cleared',
  )
  assert.match(source, /storageRequestsRef\.current\.delete\(pendingKey\)/)
})

test('gallery records are id-validated before they reach storage paths', async () => {
  // A record id read from artifacts/ is interpolated into storage paths and
  // request URLs; only deep-linked ids used to be validated.
  const source = await readSource('ui/Gallery.jsx')
  assert.match(source, /isValidProjectId/, 'Gallery must validate record ids')
  assert.match(
    source,
    /filter\(\(value\) => isValidProjectId\(value\?\.id\)\)/,
    'records must be filtered by a valid artifact id before use',
  )
})

test('gallery preview enrichment cannot make the artifact catalogue unavailable', async () => {
  const gallery = await readSource('ui/Gallery.jsx')
  assert.match(
    gallery,
    /readFolder\(storage, 'shares\/'\)\.catch\(\(\) => \(\{ records: \[\] \}\)\)/,
    'sharing badges must fail open so records remain accessible',
  )

  const thumbnail = await readSource('ui/ArtifactThumbnail.jsx')
  assert.match(thumbnail, /sandbox=""/, 'gallery thumbnails must not run artifact scripts')
  assert.match(thumbnail, /default-src 'none'/, 'thumbnail documents must block network loading')
  assert.match(thumbnail, /\.catch\(\(\) => \{[\s\S]*status: 'fallback'/)
})

test('eligible builder pages expose one accessible Add to Projects action', async () => {
  const gallery = await readSource('ui/Gallery.jsx')
  const card = await readSource('ui/ArtifactCard.jsx')

  assert.match(gallery, /projects\?\.importSources\?\.\(\)\.catch\(\(\) => \[\]\)/)
  assert.match(gallery, /canImport=\{importable\.has\(String\(artifact\.id\)\)\}/)
  assert.match(gallery, /await window\.mobius\.projects\.importSource\(artifact\.id\)/)
  assert.match(card, /label=\{`Actions for \$\{artifact\.title \|\| 'page'\}`\}/)
  // The menu button has to sit above the target that covers the whole card.
  const theme = await readSource('theme.js')
  const layer = (name) => Number(theme.match(new RegExp(`\\.${name} \\{[^}]*z-index: (\\d+)`))?.[1])
  assert.ok(layer('af-card-options') > layer('af-card-open'), 'the card target must not cover its menu button')
  assert.match(card, /onContextMenu=\{openMenu\}/)
  assert.match(card, /setTimeout\(\(\) => \{ suppressClick\.current = true; setMenu\(true\) \}, 550\)/)
  assert.match(card, /Add to Projects/)
  assert.match(card, /event\.key === 'Escape'/)
})

test('artifact previews keep their placeholder until the staged frame has painted', async () => {
  const detailFrame = await readSource('preview/ArtifactFrame.jsx')
  const thumbnail = await readSource('ui/ArtifactThumbnail.jsx')
  const theme = await readSource('theme.js')

  assert.match(detailFrame, /status: 'staged'/)
  assert.match(detailFrame, /state\.status === 'loading' \|\| state\.status === 'staged'/)
  assert.match(detailFrame, /onLoad=\{showPreview\}/)
  assert.match(detailFrame, /state\.status === 'ready' \? ' is-ready' : ''/)

  assert.match(thumbnail, /status: 'staged'/)
  assert.match(thumbnail, /af-card-preview-backing/)
  assert.match(thumbnail, /onLoad=\{\(\) => setState/)
  assert.match(thumbnail, /state\.status === 'ready' \? 'is-ready' : ''/)

  assert.match(theme, /\.af-card-preview iframe \{[\s\S]*opacity: 0;/)
  assert.match(theme, /\.af-card-preview iframe\.is-ready \{ opacity: 1; \}/)
  assert.match(theme, /\.af-preview-frame \{[\s\S]*opacity: 0;/)
  assert.match(theme, /\.af-preview-frame\.is-ready \{ opacity: 1; \}/)
})

test('scrolling never blanks or pauses artifact preview frames', async () => {
  const gallery = await readSource('ui/Gallery.jsx')
  const card = await readSource('ui/ArtifactCard.jsx')
  const thumbnail = await readSource('ui/ArtifactThumbnail.jsx')
  const theme = await readSource('theme.js')

  assert.doesNotMatch(gallery, /previewPaused|pausePreviewsWhileScrolling|onScroll=/)
  assert.doesNotMatch(card, /previewPaused|paused=/)
  assert.doesNotMatch(thumbnail, /\bpaused\b/)
  assert.match(thumbnail, /rootMargin: '800px 0px'/)
  assert.match(thumbnail, /af-card-preview-backing/)
  assert.match(theme, /\.af-card-preview iframe \{[\s\S]*background: transparent;/)
  assert.match(theme, /\.af-card-preview iframe \{[\s\S]*z-index: 1;/)
  assert.match(theme, /\.af-card-preview-backing \{[\s\S]*z-index: 0;/)
  assert.doesNotMatch(
    theme.match(/\.af-card \{[\s\S]*?\n\}/)?.[0] || '',
    /content-visibility|contain-intrinsic-size/,
    'nested preview frames must remain painted when their card leaves the viewport',
  )
})

test('chat deep links reuse the shell Back entry instead of adding a gallery stop', async () => {
  const source = await readSource('index.jsx')
  assert.match(source, /openDetail\(id, \{ ownBackEntry: false \}\)/)
  assert.match(
    source,
    /if \(!ownBackEntry\) \{[\s\S]*setSelectedId\(id\)[\s\S]*return[\s\S]*\}\n    if \(id === selectedId\) return/,
  )
})

test('detail navigation preserves the painted gallery instead of rebuilding it', async () => {
  const source = await readSource('index.jsx')
  const gallery = await readSource('ui/Gallery.jsx')
  const theme = await readSource('theme.js')

  assert.match(source, /<Gallery[\s\S]*inactive=\{Boolean\(selectedId\)\}[\s\S]*\/>[\s\S]*\{selectedId && \(/)
  assert.match(gallery, /aria-hidden=\{inactive \|\| undefined\}/)
  assert.match(gallery, /inert=\{inactive \|\| undefined\}/)
  assert.match(gallery, /if \(inactive\) return undefined[\s\S]*load\(\)/)
  assert.doesNotMatch(gallery, /aria-label="Loading artifacts"/)
  assert.match(theme, /\.af-detail \{[\s\S]*position: absolute;[\s\S]*z-index: 2;/)
})

test('a recovered share is presented without inventing a version', async () => {
  const source = await readSource('ui/ShareSheet.jsx')
  assert.match(source, /share\.recovered/, 'the sheet must branch on a recovered share')
  // The lost record held the only copy of the shared version.
  assert.doesNotMatch(
    source,
    /version \$\{share\.shared_version\}[^}]*recovered/,
    'a recovered share must not claim a version',
  )
})

test('the app maintains no client-side key index', async () => {
  // Two tabs each read the old index, wrote their own key, and the second index
  // write dropped the first — a value that existed but could not be listed.
  // Enumeration is server-derived now, so nothing may write the index key.
  const source = await readSource('index.jsx')
  assert.doesNotMatch(
    source,
    /artifactDataSet\(\s*\n?\s*plan\.artifactId,\s*\n?\s*ARTIFACT_STORAGE_INDEX_KEY/,
    'set() must not write a key index',
  )
  assert.doesNotMatch(
    source,
    /artifactDataRemove\(plan\.artifactId,\s*ARTIFACT_STORAGE_INDEX_KEY\)/,
    'remove() must not rewrite a key index',
  )
  // list() goes to the ordinary app-storage directory listing.
  assert.match(source, /storage\.artifactDataKeys\(artifactId\)/)

  const storage = await readSource('storage.js')
  assert.match(
    storage,
    /list\(`artifact-data\/\$\{artifactId\}`\)/,
    'artifact keys must use the ordinary app-storage directory listing',
  )
  assert.doesNotMatch(storage, /\/artifact-data\//, 'no Pages-only storage API remains')
})

test('the share flow reflects live state before persisting the record', async () => {
  // The published snapshot / dead link is the source of truth; the shares/
  // record is best-effort because the platform token hint recovers it. So the
  // UI must be updated BEFORE the record write, and a failed write must not
  // throw a compensation dance (which also mis-staged a recovered null version).
  const source = await readSource('ui/Detail.jsx')
  assert.doesNotMatch(source, /compensatedError/, 'the compensation machinery must be gone')

  for (const fn of ['publish', 'stopSharing']) {
    const body = source.slice(source.indexOf(`async function ${fn}(`))
    const setShare = body.indexOf('reflectLocalShare(next)')
    const persist = body.indexOf('setJSON(`shares/')
    assert.ok(setShare !== -1 && persist !== -1, `${fn} must set share + persist`)
    assert.ok(setShare < persist, `${fn} must reflect state before persisting`)
    // persistence is best-effort: the setJSON sits in its own try/catch.
    assert.match(
      body.slice(persist - 40, persist + 120),
      /try \{[\s\S]*setJSON\(`shares\/[\s\S]*?\} catch/,
      `${fn} must persist the record best-effort`,
    )
  }
})

test('detail delegates polling ownership and local share mutations to one synchronizer', async () => {
  const source = await readSource('ui/Detail.jsx')
  assert.match(source, /createDetailSync\(\{/)
  // A return to view or focus (`resumed`) forces the share re-check.
  assert.match(source, /refresh\(\{ forceShare: resumed \}\)/)
  assert.match(source, /detailSyncRef\.current\.acceptLocalShare\(next\)/)
})

test('manifest declares the private service that owns publish and delete', async () => {
  const manifest = JSON.parse(await readSource('mobius.json'))
  assert.deepEqual(manifest.service, { id: 'pages', entry: 'service.py', access: 'self' })
  assert.ok(manifest.source_files.includes('service.py'))
  const service = await readSource('service.py')
  // Stdlib only: the app declares no Python environment.
  assert.equal(manifest.python, undefined)
  for (const line of service.split('\n').filter((l) => /^(import|from) /.test(l))) {
    assert.match(line, /^(from __future__ import annotations|from datetime import UTC, datetime|from pathlib import Path|import (contextlib|fcntl|hashlib|json|os|re|shutil|stat|sys|time))$/, line)
  }
  // The screen has no second deletion path beside the service.
  const deletePage = await readSource('ui/deletePage.js')
  assert.match(deletePage, /storage\.deletePage\(artifactId\)/)
  // Its only removal is the share record, never page files.
  assert.doesNotMatch(deletePage, /removeFolder/)
  assert.deepEqual(deletePage.match(/storage\.remove\([^)]*\)/g), ['storage.remove(`shares/${artifactId}.json`)'])
  // Deleting never takes a public link down: the screen always stops sharing
  // and removes the share record first, and the service refuses a page that
  // still looks public.
  const detail = await readSource('ui/Detail.jsx')
  const flow = detail.slice(detail.indexOf('async function deleteArtifact('))
  const takeDown = flow.indexOf('takeDownPublicLink(storage, record.id)')
  const remove = flow.indexOf('removePageStorage(storage, record.id)')
  assert.ok(takeDown !== -1 && takeDown < remove)
  assert.doesNotMatch(flow.slice(0, remove), /share\?\.published|setJSON/)
  assert.match(service, /def refuse_while_shared\(/)
})

test('manifest declares its pages as creations in the folders it really uses', async () => {
  const manifest = JSON.parse(await readSource('mobius.json'))
  const service = await readSource('service.py')
  const domain = await readSource('domain.js')
  const creations = manifest.contributes?.creations
  assert.deepEqual(creations, {
    version: 1, records: 'artifacts', sources: 'sources', open: 'artifact',
  })
  // Records live at <records>/<id>.json, editable source at <sources>/<id>/,
  // and an item opens with <open>:<id>.
  assert.match(service, new RegExp(`inside\\(root, "${creations.records}", f"\\{page_id\\}\\.json"\\)`))
  assert.match(service, new RegExp(`\`${creations.sources}/<id>\``))
  const { artifactIntent } = await import('../domain.js')
  assert.equal(artifactIntent(`${creations.open}:launch-brief`), 'launch-brief')
  assert.match(domain, /export function artifactIntent/)
})
