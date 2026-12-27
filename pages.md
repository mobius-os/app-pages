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

Inside the storage tree, an ordinary page uses two paths, both written only
by the Pages service (see "Publish a page"). A format skill may additionally
preserve editable inputs under the optional third path:

```
artifacts/<artifact_id>.json      # the record — metadata + version index (read-only for you)
versions/<artifact_id>/v<N>.html  # one immutable file per version (read-only for you)
sources/<artifact_id>/...         # durable builder source, optionally managed by Projects
staging/<name>.html               # your drop box for a page about to be published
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
publishing the version that names them.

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

**Never touch `shares/`, `projects/` or `operations/`** — those are the app's
own bookkeeping for public sharing and for its publish and delete journal
(intents, receipts and the tombstones that keep a deleted page deleted).
Sharing is the partner's action, taken in the app.

---

## Publish a page (create or iterate)

**Publishing and deleting belong to the Pages service.** It is the only
writer of `artifacts/` and `versions/`: it serializes every publish with every
deletion, journals each attempt before it changes anything, and finishes an
interrupted attempt on the next request. Never write, edit, move or remove a
record or a `v<N>.html` yourself, by file or by storage `PUT` — a direct write
is exactly the unserialized second writer this removes, and it can strand a
half-published version.

1. Author the page (rules below) and save it as `page.html`.
2. **New page:** mint the id — slugified title + 4 random hex, all
   `[a-z0-9-]`, ≤ 45 chars total, e.g. `"Tip Calculator"` →
   `tip-calculator-7f3a` — and use `BASE=0`.
   **Existing page:** reuse its `artifact_id` (it is in your earlier reply's
   link, or list `$D/artifacts/` and match by title or `chat_id`; reading is
   fine). `BASE` is the `current_version` you read **before editing** — the
   version your edits are built on.
3. Stage the file and ask the service to publish it. Pass every value through
   **argv** (never interpolate a title or note into Python source) and keep the
   heredoc **quoted**:

```bash
D="/data/apps/$PAGES_APP_ID"
AID="${AID:-tip-calculator-$(openssl rand -hex 2)}"   # existing page: its artifact_id
BASE=0                                        # existing page: the version you edited from
NOTE="first version"                          # what changed in this version
TITLE="Tip Calculator"                        # required for a new page; "" keeps an existing title
DESC="Split a bill and compute per-person tips."   # "" keeps an existing description
# If this page is explicitly about an existing app, copy its real identity
# from linked-app context; otherwise keep this as an empty JSON array.
RELATED_APPS_JSON='[]'
# One key per publish attempt. Keep it, and the id: repeating the SAME request
# (same page.html, same values) with the SAME id and key after a lost or failed
# reply returns that attempt's result instead of publishing twice. A key is
# tied to the exact page bytes and values first accepted with it: change
# anything and you need a new key.
KEY="${KEY:-$(openssl rand -hex 8)}"

test -s page.html || { echo "page.html is empty or missing — nothing published"; exit 1; }
mkdir -p "$D/staging" && cp page.html "$D/staging/$AID-$KEY.html" || exit 1
REQ=$(mktemp)
python3 - "$AID" "$KEY" "$BASE" "$AID-$KEY.html" "$CHAT_ID" "$NOTE" "$TITLE" "$DESC" \
         "$RELATED_APPS_JSON" page.html > "$REQ" <<'PY'
import hashlib, json, sys
aid, key, base, staged, chat, note, title, desc, related_json, page = sys.argv[1:11]
req = {"id": aid, "key": key, "base": int(base), "staged": staged,
       "sha256": hashlib.sha256(open(page, "rb").read()).hexdigest(),  # ties the key to these bytes
       "chat_id": chat,                      # provenance — the app links back here
       "note": note}
if title: req["title"] = title
if desc: req["description"] = desc
related = json.loads(related_json)
if related: req["related_apps"] = related    # semantic target — its app chat also shows it
json.dump(req, sys.stdout)
PY
RESULT=$(mapi -X POST "/api/apps/$PAGES_APP_ID/service/publish" --data-binary @- \
         -w '\n%{http_code}' < "$REQ")
rm -f "$REQ" "$D/staging/$AID-$KEY.html"   # a re-run stages again; the service keeps its own copy
CODE="${RESULT##*$'\n'}"; RESULT="${RESULT%$'\n'*}"   # last line is the HTTP status
printf 'AID=%s KEY=%s HTTP=%s\n%s\n' "$AID" "$KEY" "$CODE" "$RESULT"
case "$CODE" in 403|404)
  echo "STOP (HTTP $CODE): the Pages service is unavailable or refuses this caller."
  echo "Retrying cannot help. Do not write page files yourself — report it."
  exit 2 ;;
esac
python3 -c 'import json, sys
try: ok = json.loads(sys.argv[1]).get("status") == "published"
except ValueError: ok = False
sys.exit(0 if ok else 1)' "$RESULT" || { echo "not published — see the status above"; exit 1; }
```

Stamp `$CHAT_ID` exactly as shown — it is how the partner gets the
"open the chat this came from" link. To change a builder page's
`project_import`, add it to the request object; omit it to keep the existing
one. Staging over HTTP is equivalent: `PUT
$API_BASE_URL/api/storage/apps/$PAGES_APP_ID/staging/<name>.html` with
`Bearer $AGENT_TOKEN` and `Content-Type: text/html`, then the same service
call. `staging/` is only a drop box; nothing in it is a page until the service
publishes it.

4. Act on the answer's `status`. Only `published` means the version exists.

| `status` | What happened | Do |
|---|---|---|
| `published` | `v<version>` is recorded (`replayed: true` when this is a repeat of an attempt that had already succeeded). | Link it. |
| `advanced` | Another chat published first; the page is at `current_version`, not `BASE`. Nothing was written. | Read that version, merge its changes into yours, set `BASE` to it and publish with a **new** key. Never just raise `BASE` — that discards their work. |
| `deleted` | The partner deleted the page (or it never existed). A deleted page is never republished. | Say so. Publish under a new id only if the partner wants a new page. |
| `exists` | `BASE=0` but the id is taken. | Mint a new id. |
| `unknown_orphan` | A `v<N>.html` sits where the next version goes, and no record entry or pending publish names it, so nobody can say whose it is. The service neither adopts nor removes it, and refuses to publish. | Tell the partner which file it is. Do not delete, rename, overwrite or skip past it yourself; removing it is their explicit decision. For a new page, mint a new id. |
| `aborted` | The attempt was accepted, then met a change made outside the service (`reason`: `deleted`, `advanced`, `version_taken`). Other writers' files were left alone. | Treat as the matching row above, with a new key. |
| HTTP 404 or 403 (the block prints `STOP` and exits 2) | 404: this Möbius has no Pages service to call — the installed Pages predates it, or its permissions have not been accepted. 403: this caller may not change pages (`forbidden`, for example a read-only helper). Nothing was published and nothing will change by itself. | **Stop.** Do not run the block again, and never fall back to writing `artifacts/` or `versions/` yourself. Tell the partner (or the agent that started you) that the page is built but not published, and why. |
| `busy`, `failed`, a 5xx, a timeout, or no JSON | The outcome is not known yet. If the attempt was accepted it is journaled and will be finished. | Run the **same** block again with `AID=` and `KEY=` set to the printed values (shell variables do not survive between commands). Do not mint a new key and do not touch the files. |
| `staged_missing` | The staged file was gone before the attempt was accepted. Nothing was published. | Run the same block again with the same `AID` and `KEY`; it stages again. |
| `key_reused` | This key was already accepted for different page bytes (`mismatch: content`) or different values (`mismatch: request`). That earlier attempt stands as journaled (`outcome`, `version`); nothing from this request was published. | Read the page's `current_version`. If it is your earlier attempt, treat that as your `BASE`; then publish this content with a **new** key. Never retry a changed page under an old key. |
| `invalid_request`, `invalid_page`, `invalid_record`, `invalid_intent`, `invalid_receipt`, `pending_operation`, `unsafe_storage` | Refused with nothing written; `detail` says why. | Fix what `detail` names. For `invalid_record`, `invalid_intent`, `pending_operation` or `unsafe_storage`, tell the partner rather than repairing files by hand; for `invalid_receipt`, publish with a new key. |

A version, once published, is immutable; history only grows. There is no
recipe for repairing an interrupted publish by hand, because there is nothing
to repair: repeating the request with its key is the recovery.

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
| Built a page | Confirm the service answered `published`; reply in partner language (what it does, not how it's stored); put the Open link in the closing message (the card's `message` when a card ends the turn); send the notification. |
| Iterated one | Confirm the service answered `published` with the new `current_version`; say what changed; re-link it in the closing message. If it was shared, mention the Share sheet can update the public version. |
| Hit a gotcha | Log it the usual way so future-you avoids it. |

Sharing, version browsing, downloading, deletion, and importing into Projects
are the partner's actions inside the Pages app and Projects — point them there
rather than doing it for them.
