# Building pages (the Pages app)

A page is a single self-contained HTML file — interactive (a chart,
calculator, small game, animated explainer), a design mockup (a proposed UI, a
flow diagram, an interactive explainer of a tradeoff), or a polished document (a
report, write-up, brief, or code explanation) — that the partner can open,
version, and share from the Pages app. You build the page; the Pages app is its
gallery: it shows which chat each page came from, its version history, a live
preview, and a public share button. This file is the source of truth for how
pages are stored and linked. Read this before building anything you would call
a canvas, visualization, mockup, report, or shareable page — and before
iterating on one that already exists.

In the partner's words, an item in this app is a **page**. A Project's
compiled or deployed build output is an **artifact** and lives with its Project,
not here.

---

## Page or mini-app?

Reach for a page when the thing is **significant and self-contained** —
substantial enough to stand on its own (a rule of thumb: more than a dozen
lines, not a one-liner you'd just put in the chat).

| Build a PAGE when… | Build a MINI-APP when… |
|---|---|
| It is a self-contained page to look at, play with, read, or share — a viz, mockup, UI design, diagram, report, calculator, infographic, small game, document | It is a durable tool the partner returns to, with saved records and its own data model |
| It needs no storage or only small public-readable shared JSON; no embedded chat or cron — the page IS the product | It needs private records, `window.mobius` APIs, notifications, schedules, or registration |
| A logged-out person you share it with should be able to use it | It only makes sense inside Möbius |

When genuinely unsure, name both options in your clarifying turn and let the
partner pick. A page is much cheaper — prefer it for one-shot interactive
content and for standalone documents. When the partner is working inside a
Project (a `$PROJECT_ROOT` is set), build the Project's artifact instead — see
the project skill for that Project type.

## Suggest before building

A page can be the best feedback surface without being the best *first*
action. When a choice is primarily visual, spatial, or comparative and seeing
options would materially improve the partner's answer, offer a concrete
clarifying-question option such as **Create a visual comparison
(Recommended)**. Include concise non-page alternatives when they remain
reasonable. Do not create the page unless the partner chooses that option
or explicitly requests one.

Good moments to suggest one include choosing between interface directions,
comparing layouts or information hierarchy, reacting to a flow diagram, or
reviewing a dense visual report. Skip the suggestion for small copy choices,
straightforward defaults, and nonvisual decisions that are clearer in chat.

---

## Persisting data (optional)

Stay stateless by default. When a shared page genuinely needs owner-set
state—such as configuration, a counter, leaderboard, or dashboard data—use the
injected `window.mobiusArtifact.storage` API. It is shared per page, carries
across versions, and works automatically in previews and public shares; never
handle a share token yourself.

```js
const store = window.mobiusArtifact.storage
try {
  const value = await store.get('score')       // JSON value, or null
  await store.set('score', { total: 12 })      // current editor preview only
  await store.remove('score')                  // current editor preview only
  const keys = await store.list()              // string[]
} catch (error) {
  // Degrade gracefully: network, quota, and read-only failures are expected.
}
```

Check `store.writable` before showing write controls. `store.mode` is `editor`
in preview and `public-readonly` in a shared page; historical previews are also
read-only. Public viewers can read the shared data, so never store secrets, PII,
or private source material. Values must be JSON; keys match
`[a-z0-9._-]{1,64}`, each value is at most 64 KB, and the server caps a
page at 1 MB and 100 stored keys. `list()` is answered by the server from
what is actually stored, so it never drifts from `set()`/`remove()`. `set()` and `remove()` reject when writes
are unavailable—they never pretend to save.

---

## Where pages live

Pages are files in the **Pages app's storage tree**:
`/data/apps/<PAGES_APP_ID>/` where `PAGES_APP_ID` is the app's
**numeric id**. The installed app slug and package id are both `pages`. Resolve
the numeric id fresh every time — it changes if the app is ever
reinstalled, so never hardcode it:

```bash
PAGES_APP_ID=$(mapi -f /api/apps/ | python3 -c \
  "import sys,json; print(next((a['id'] for a in json.load(sys.stdin) if a.get('slug')=='pages'),''))")
```

If it comes back empty, the Pages app is not installed — tell the partner
to install it from the App Store, and offer to build the page as a plain
mini-app instead. **Do not confuse the storage tree with
`/data/apps/pages/`** — that slug-named directory is the viewer app's source
code; never write page records there.

Inside the storage tree, an ordinary page uses two paths. A format skill
may additionally preserve editable inputs under the optional third path:

```
artifacts/<artifact_id>.json      # the record — metadata + version index
versions/<artifact_id>/v<N>.html  # one immutable file per version
sources/<artifact_id>/...         # durable builder source, optionally managed by Projects
```

Keep `sources/` absent for an ordinary self-contained page. Use it only
when the Web Studio or LaTeX builder skill owns a durable editable source tree.
Only these explicitly attributed builder outputs are eligible for **Add to
Projects**; ordinary mockups, diagrams, and reports are not. Do not infer a
builder from a title, extension, or the HTML preview. The record includes:

```json
{
  "project_import": {
    "template_id": "latex:document",
    "files": [
      {"storage_path": "sources/<artifact_id>/main.tex", "path": "main.tex"}
    ]
  }
}
```

`template_id` is `latex:document` or `webstudio:website` and must name an
installed Project template. Each `storage_path` is exactly
`sources/<artifact_id>/<path>` relative to the numeric Pages storage root.
List real editable source inputs needed to rebuild, never generated output,
private data, symlinks, or unrelated files. Write source inputs before
atomically publishing the record.

**Add to Projects manages the existing source tree; it never creates a second
editable copy.** The source directory remains the same before and after adding
it. Later edits use that source and publish a new build/preview; existing Page
versions are immutable snapshots and must not be rewritten. Preserve
`project_import` when iterating, updating its file list to match deliberate
source changes. Never detach or relocate a managed source tree while editing.
A builder output already managed by a Project is not offered again. In Pages,
use the page card's actions button, right-click, or long-press to choose
**Add to Projects** when eligible. Do not
retroactively label an old page without verifying its builder and complete
editable source. Collaboration via an agent need not require a Project;
Projects adds the source, Git, and collaborator management interface.

A page can also carry an optional `related_apps` array when it is
specifically about an existing Möbius app — for example, a redesign mockup,
flow diagram, or report for that app. Each entry uses the app row's real
identity: `{"id": 39, "slug": "app-store", "name": "App Store"}`. This is
separate from `chat_id` provenance: the page remains linked to the chat
that created each version, while also appearing among the work in the related
app's current maintaining chat.

Use `related_apps` only for an explicit relationship you can establish from
the current linked-app context or the live apps list. Include `id`, `slug`, and
`name` when available. The slug is the durable identity across installations;
the numeric id is only a fallback for older slug-less relationships. Never
infer a relationship from a similar title.
When iterating a page, preserve its existing relationships rather than
replacing them with whatever apps happen to be linked to the current chat.

**Never touch `shares/` or `projects/`** — those are the app's own bookkeeping
for public sharing. Sharing is the partner's action, taken in the app.

---

## Create a page

1. Author the page (rules below) and save it to a temp file.
2. Mint the id: slugified title + 4 random hex, all `[a-z0-9-]`, ≤ 45 chars
   total — e.g. `"Tip Calculator"` → `tip-calculator-7f3a`.
3. Write the version blob, then the record. Pass every value through
   **argv** (never interpolate a title/description into the Python source — a
   `"` or `$(...)` in it would break or inject), use a **quoted** heredoc, and
   write the record **atomically** (unique temp + `os.replace`) so the live
   gallery never reads a half-written file. Create the blob with `noclobber`
   so a rare id collision can never overwrite an existing page:

```bash
AID="tip-calculator-$(openssl rand -hex 2)"
D="/data/apps/$PAGES_APP_ID"
NOW=$(date -u +%FT%TZ)
TITLE="Tip Calculator"
DESC="Split a bill and compute per-person tips."
# If this page is explicitly about an existing app, copy its real identity
# from linked-app context; otherwise keep this as an empty JSON array.
RELATED_APPS_JSON='[]'

mkdir -p "$D/versions/$AID" "$D/artifacts"
# guard the source first — noclobber only catches an existing destination, so
# an empty or missing page.html would otherwise publish a 0-byte version.
test -s page.html || { echo "page.html is empty or missing — nothing published"; exit 1; }
# exclusive create — noclobber makes `>` fail instead of overwriting; a
# collision means mint a fresh id and retry rather than clobber someone's work.
if ! (set -o noclobber; cat page.html > "$D/versions/$AID/v1.html") 2>/dev/null; then
  echo "v1 already exists for $AID — mint a new id and retry"; exit 1
fi

python3 - "$D/artifacts/$AID.json" "$AID" "$TITLE" "$DESC" "$CHAT_ID" "$NOW" \
         "$D/versions/$AID/v1.html" "$RELATED_APPS_JSON" <<'PY'
import json, os, sys
path, aid, title, desc, chat, now, blob, related_json = sys.argv[1:9]
related = json.loads(related_json)
rec = {"id": aid, "title": title, "description": desc,
       "chat_id": chat,                      # provenance — the app links back here
       "created_at": now, "updated_at": now, "current_version": 1,
       "versions": [{"v": 1, "created_at": now, "chat_id": chat,
                     "note": "first version", "bytes": os.path.getsize(blob)}]}
if related:
    rec["related_apps"] = related             # semantic target — its app chat also shows it
tmp = f"{path}.{os.getpid()}.tmp"            # unique temp — concurrent writers don't collide
with open(tmp, "w") as f: json.dump(rec, f)
os.replace(tmp, path)                        # atomic swap — no torn reads
PY
```

Stamp `$CHAT_ID` exactly as shown — it is how the partner gets the
"open the chat this came from" link. If you prefer HTTP, the equivalent is
`PUT $API_BASE_URL/api/storage/apps/$PAGES_APP_ID/<path>` with
`Bearer $AGENT_TOKEN` (`.html` → `Content-Type: text/html` raw body; `.json` →
`application/json`, the body IS the document, no envelope). The HTTP PUT path
writes atomically on the server and enforces the storage quota, so it is the
safer choice for large pages.

---

## Iterate an existing page

Find the id first: it is in your earlier reply's link, or list
`$D/artifacts/` and match by title or `chat_id`. Then:

1. **Reuse the same `artifact_id`** — a new id would create a second page
   instead of a new version. When you first read the page, note its
   `current_version` as `BASE`: it is the version your edits are built on.
2. **Never overwrite an existing `v<N>.html`** — history is immutable. Write
   the next free version number, and refuse to clobber if it already exists
   (a concurrent turn may have taken it):

```bash
REC="$D/artifacts/$AID.json"
# BASE is the version your edits were built on — record it when you read the
# page, before editing. noclobber only guards the exact next number: if another
# chat published v14–v15 while you edited from v13, your v16 would be free and
# would silently discard their changes. Compare before publishing.
BASE=13   # the version you started from
CUR=$(python3 -c "import json; print(json.load(open('$REC'))['current_version'])")
if [ "$CUR" != "$BASE" ]; then
  echo "page advanced to v$CUR while editing from v$BASE — re-read v$CUR, merge, retry"; exit 1
fi
NEXT=$((CUR + 1))
DEST="$D/versions/$AID/v$NEXT.html"
NOTE="dark theme + rounding"
test -s page.html || { echo "page.html is empty or missing"; exit 1; }
# exclusive create — if a concurrent turn already took v$NEXT, `>` fails here
# (no torn overwrite of immutable history). That means another chat published
# from the same base: read their v$NEXT, merge it into your edits, then retry —
# never just bump BASE, which would discard their changes.
if ! (set -o noclobber; cat page.html > "$DEST") 2>/dev/null; then
  echo "v$NEXT already exists — another chat published from v$BASE; re-read v$NEXT, merge, retry"; exit 1
fi
python3 - "$REC" "$DEST" "$NEXT" "$NOTE" "$CHAT_ID" <<'PY'
import json, os, sys, datetime
rec, blob, nxt, note, chat = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4], sys.argv[5]
d = json.load(open(rec))                     # re-read fresh, then append
now = datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
d["current_version"] = nxt; d["updated_at"] = now
d["versions"].append({"v": nxt, "created_at": now, "chat_id": chat,
                      "note": note, "bytes": os.path.getsize(blob)})
tmp = f"{rec}.{os.getpid()}.tmp"; json.dump(d, open(tmp, "w")); os.replace(tmp, rec)
PY
```

3. The block compares the record with `BASE` right before publishing, and the
   Python step re-reads it fresh to append (bumping `current_version` +
   `updated_at`). If either the comparison or the exclusive create refuses,
   a different chat published from the same base: read its newer version,
   merge its changes into yours, set `BASE` to the version you merged onto and
   retry. Do not just raise `BASE` or the version number — that brings back the
   lost update these checks exist to stop.

If the partner shared the page publicly, the shared copy keeps showing the
version it was shared at — tell them they can update the shared version from
the app's Share sheet.

---

## Authoring rules — what makes a good page

- **One file, everything inline.** All CSS in `<style>`, all JS in inline
  `<script>`, images as inline SVG or `data:` URIs. **No CDNs, no webfonts, no
  remote `<script src>`** — the preview runs in a sandbox and shared pages must
  work anywhere; an external request is a broken page.
- **Mobile-first.** `<meta name="viewport" content="width=device-width, initial-scale=1">`,
  fluid layout, tap targets ≥ 44px. The partner opens these on a phone.
- **Design both themes** with `@media (prefers-color-scheme: dark)` — unless
  the piece deliberately commits to one visual world (a neon game can stay
  dark). Keep contrast legible in both.
- **Calibrate the treatment.** A data report wants clean typography and quiet
  color; a game or showpiece earns a scene. Don't over-design utility pages,
  don't under-design the centerpiece. Real content throughout — never lorem.
- **Robust.** Wrap risky JS in try/catch and render a visible fallback message;
  a crashed page must not be blank. A try/catch cannot catch a **parse** error:
  one unescaped apostrophe closing a single-quoted string stops the whole
  inline `<script>` from running and the page renders blank. Before publishing
  a page with non-trivial inline JS, syntax-check it (recipe below).
- **In-page navigation.** For slides, tabs or other in-page routing, keep the
  state in JavaScript and leave the address alone. The preview document is
  `about:srcdoc` but resolves relative URLs against the Pages app's address, so
  `history.pushState` and `replaceState` throw a `SecurityError` for a relative
  URL such as `'#3'`. A click on `<a href="#x">` only scrolls there: no
  `hashchange` fires and `:target` never matches. Set `location.hash` only when
  the partner wants Back to step through views: changes after load can add
  history entries, while writes during startup may replace the current one, so
  don't promise that Back visits every view. `pushState` without a URL adds an
  entry too, and the browser's address bar still does not show the view.
- **Lean.** Keep the file well under 50 MB (large `data:` assets count) — the
  storage tree is capped at 1 GB; prefer SVG and generated canvas over big
  base64 blobs.
- **Title it like a product** ("Berlin Marathon Pacing", not "chart-v2") and
  give the record a one-line description — both show in the gallery.

### Syntax-check inline JS before publishing

Run this on `page.html`. Exit 0 means every script parsed, 1 means one will
not — fix it before publishing — and 2 means the page was not fully checked (it
could not be read, the parser could not be loaded, it is a frameset document,
or a module's `node --check` failed to start, was killed by a signal or exited
with anything but 0 or 1), which is not a pass. It is a best-effort authoring
lint, not a browser emulator.

- **Which scripts.** parse5, the spec-conformant HTML parser that ships with
  the Möbius shell, builds the page's tree as a browser would, namespaces
  included. Text in `<textarea>`, `<title>`, `<noscript>`, after
  `<plaintext>`, in comments and in `<template>` content holds no scripts;
  `<foreignObject>` content is HTML again; a MathML `<script>` is not a script.
- **Not frameset pages.** When a `<frameset>` replaces the body, the parser
  drops the body and any script that already ran in it, so the final tree
  cannot show every script. A page whose tree holds an HTML `<frameset>` exits
  2 with nothing checked. Only the parsed element counts: the word in a
  comment, text or attribute, an SVG `<frameset>`, or a `<frameset>` the parser
  ignores (after body content) does not.
- **Which are JavaScript.** Inline HTML and SVG scripts (no `src`; in SVG no
  `href`) whose `type` is absent, exactly empty, a JavaScript MIME type or
  `module`, case-insensitive. Only MIME matching ignores outer ASCII
  whitespace, so a `type` of only spaces is data. With no `type`, a non-empty
  `language` such as `javascript` names `text/<language>`. Data blocks
  (JSON-LD, import maps, `text/template`) are skipped;
  `text/javascript; charset=…` only warns, since browsers treat a type with
  parameters as data. `nomodule` scripts are checked: older browsers run them.
- **Closed or not.** A script runs only at its `</script>`, or in SVG at its own
  `/>` (an HTML `<script/>` stays open). Whether a tag closed itself is read
  from parse5's tokenizer, not the text, because in `<script a=b/>` the slash
  belongs to the unquoted value. A script the file leaves open, or that markup
  cuts short in SVG, is refused (in SVG, write `<` as `&lt;` or wrap code in
  `<![CDATA[ … ]]>`).
- **How they are parsed.** Each body goes to the JavaScript parser exactly as
  written, even a blank one, so only JavaScript decides what is whitespace.
  Nothing is run. Classic scripts are compiled with Node's `vm` as plain
  scripts, as in a browser: `module` or `require` are ordinary names, and a
  top-level `return` or `await` is an error. Do not swap in `node --check` on a
  `.js` or `.cjs` file — Node wraps that in CommonJS and gets both cases wrong.
  Modules go to `node --check` as ES modules on stdin, with no temp files.
- **Where parse5 comes from.** It is not a package of this app, and the recipe
  never looks for it near the page (its folder, the current directory or their
  parents). It loads parse5 from exactly one host directory: the shell's
  `/app/shell-src/node_modules`, or the absolute path in
  `$MOBIUS_FRONTEND_NODE_MODULES` when the operator's environment sets one (as
  CI does). A relative path there, or a directory without parse5, exits 2.

```bash
node --input-type=module - page.html <<'JS'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'

// One absolute host directory, never one near the page: no cwd, no parents.
const root = process.env.MOBIUS_FRONTEND_NODE_MODULES || '/app/shell-src/node_modules'
if (!isAbsolute(root)) { console.log(`MOBIUS_FRONTEND_NODE_MODULES must be absolute, not ${JSON.stringify(root)}; nothing checked`); process.exit(2) }
let parse5
try {
  const meta = JSON.parse(readFileSync(join(root, 'parse5', 'package.json'), 'utf8'))
  parse5 = await import(pathToFileURL(join(root, 'parse5', meta.exports?.import ?? meta.module)).href)
} catch {}
if (!parse5?.parse) { console.log(`parse5 not found in ${root}; nothing checked`); process.exit(2) }

const HTML = 'http://www.w3.org/1999/xhtml', SVG = 'http://www.w3.org/2000/svg'
const JS_MIME = new Set(['application/ecmascript', 'application/javascript', 'application/x-ecmascript',
  'application/x-javascript', 'text/ecmascript', 'text/javascript', 'text/jscript', 'text/livescript',
  'text/x-ecmascript', 'text/x-javascript', ...[0, 1, 2, 3, 4, 5].map((n) => `text/javascript1.${n}`)])

function kind(el) {                     // the HTML spec's script-type rules
  const a = Object.fromEntries(el.attrs.map((x) => [x.name, x.value]))  // parse5 keeps a duplicate's first value
  if (el.namespaceURI === HTML ? 'src' in a : 'href' in a) return []  // external: the inline text never runs
  // Only an exactly empty type, or no type and no (or an empty) language, means JavaScript.
  if ('type' in a ? a.type === '' : !a.language) return ['classic']
  // Otherwise type loses ASCII whitespace at its ends (so " " is data); language is used as written.
  const t = ('type' in a ? a.type.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, '') : `text/${a.language}`).toLowerCase()
  if (JS_MIME.has(t)) return ['classic']
  if (a.type?.toLowerCase() === 'module') return ['module']
  const semi = t.indexOf(';')
  if (semi >= 0 && JS_MIME.has(t.slice(0, semi).replace(/[ \t\n\f\r]+$/g, ''))) return [null, `type=${JSON.stringify(t)} has parameters, so browsers will not run this script`]
  return []                             // importmap, JSON-LD, templates: data, not code
}

let html
try { html = readFileSync(process.argv[2], 'utf8') } catch (e) { console.log(`cannot read ${process.argv[2]}: ${e.message}; nothing checked`); process.exit(2) }
// An explicit stack, not recursion, so any nesting depth is walked; children are
// pushed last-first, one at a time, so scripts come out in document order.
// <template> content sits outside childNodes, so it is skipped.
const scripts = [], stack = [parse5.parse(html, { sourceCodeLocationInfo: true })]
let frameset = null
while (stack.length) {
  const node = stack.pop(), kids = node.childNodes ?? []
  if (node.tagName === 'script' && (node.namespaceURI === HTML || node.namespaceURI === SVG)) scripts.push(node)
  if (node.tagName === 'frameset' && node.namespaceURI === HTML) frameset ??= node
  for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
}
// A frameset that replaced the body took the body's scripts out of the final
// tree, though a browser may already have run them; so such a page is unchecked.
if (frameset) {
  console.log(`<frameset> at line ${frameset.sourceCodeLocation.startLine}: frameset pages are not supported; nothing checked`)
  process.exit(2)
}

// Whether a start tag closed itself is the tokenizer's call, not the text's: in
// <script a=b/> the slash belongs to the unquoted value. So the tag's exact
// source goes back through parse5's own tokenizer, which reports selfClosing.
const noop = () => {}
function selfClosing(tag) {
  let closed = false
  new parse5.Tokenizer({}, { onStartTag: (t) => { closed = t.selfClosing }, onEndTag: noop, onComment: noop,
    onDoctype: noop, onEof: noop, onCharacter: noop, onNullCharacter: noop, onWhitespaceCharacter: noop }).write(tag, true)
  return closed
}

let failed = false
for (const el of scripts) {
  const { startTag, endTag, startLine: line } = el.sourceCodeLocation
  // Browsers run a script only at its </script>, or an SVG one at its own "/>";
  // one cut off by the end of file or by an enclosing </svg> never runs.
  if (!endTag && !(el.namespaceURI === SVG && selfClosing(html.slice(startTag.startOffset, startTag.endOffset)))) {
    failed = true
    console.log(`<script> at line ${line}: never closed by </script>` +
      (el.namespaceURI === SVG ? '; in SVG, write < as &lt; or wrap the code in <![CDATA[ ]]>' : ''))
    continue
  }
  const [k, warning] = kind(el)
  if (warning) console.log(`line ${line}: warning: ${warning}`)
  if (!k) continue
  // What the browser runs: the script's own text children, as written; no trimming.
  const body = el.childNodes.filter((c) => c.nodeName === '#text').map((c) => c.value).join('')
  let error = ''
  if (k === 'classic') {
    try { new vm.Script(body, { filename: 'script' }) } catch (e) { error = e.stack || String(e) }
  } else {
    const r = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: body, encoding: 'utf8' })
    // Only exit 1 is a syntax verdict; failing to start, a signal or any other
    // status means the module was not fully checked, which is not a pass or a fail.
    if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) {
      console.log(`<script type=module> at line ${line}: node --check did not finish (${r.error?.message ?? r.signal ?? `exit ${r.status}`}); not fully checked`)
      process.exit(2)
    }
    if (r.status === 1) error = r.stderr || 'node --check reported a syntax error'
  }
  if (error) { failed = true; console.log(`<script> at line ${line}:\n${error}`) }
}
process.exit(failed ? 1 : 0)
JS
```

### Documents and reports

A report, brief, write-up, or code explanation is a first-class page.
Render it as **semantic, self-contained HTML** — `<article>`, real headings,
paragraphs, lists, tables, links, and `<pre><code>` for code — with readable
typography and selectable text. Don't invent interactivity a document doesn't
need. Storage stays `.html` like any other page.

### Diagrams

Pre-render diagrams and flowcharts as accessible inline `<svg>` with a `<title>`
and `<desc>`. Do not emit raw Mermaid source and do not load Mermaid or any
diagram library from a CDN — the sandbox blocks it and a shared page must work
offline.

---

## Link it back in the chat

Every turn that creates or updates a page shows its Open link in your
**closing message**. The shell opens it in place:

```
[Open "Tip Calculator" →](/shell/?app=pages&intent=artifact:<artifact_id>)
```

When the turn ends with a question or approval card (for example "which
option should I build?"), the closing message is the card's `message`, which
appears directly above the card. Text written before the call also works. The
card's question text does not. Never end with "Publishing it to Pages:" and no
link.

Also send the durable notification so the partner can tap in later. It does
not replace the in-chat link: Möbius skips a push while the partner is
viewing this chat.

```bash
mapi -f -X POST /api/notifications/send \
  -H "Content-Type: application/json" \
  -d '{"title": "Page ready", "body": "Tip Calculator is ready to open and share.",
       "source_id": "'"$CHAT_ID"'",
       "target": "/shell/?app=pages&intent=artifact:'"$AID"'"}'
```

---

## Before you hand back

| If this turn… | Do before finishing |
|---|---|
| Built a page | Verify both files exist and the record parses (`python3 -m json.tool`); reply in partner language (what it does, not how it's stored); put the Open link in the closing message (the card's `message` when a card ends the turn); send the notification. |
| Iterated one | Confirm `current_version` bumped and the new `v<N>.html` exists; say what changed; re-link it in the closing message. If it was shared, mention the Share sheet can update the public version. |
| Hit a gotcha | Log it the usual way so future-you avoids it. |

Sharing, version browsing, downloading, deletion, and importing into Projects
are the partner's actions inside the Pages app and Projects — point them there
rather than doing it for them.
