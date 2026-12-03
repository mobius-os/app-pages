// Runs the syntax-check recipe as written in pages.md on throwaway pages, so
// the skill text itself is what is tested. The recipe is a best-effort lint,
// not a browser emulator; these cases pin its behavior, not browser fidelity.
// Needs bash and node on PATH, and parse5 in the one host directory the recipe
// reads: absolute MOBIUS_FRONTEND_NODE_MODULES (as in CI) or the shell's
// /app/shell-src/node_modules.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skill = readFileSync(path.join(repoRoot, 'pages.md'), 'utf8')
const heading = '### Syntax-check inline JS before publishing'
assert.notEqual(skill.indexOf(heading), -1, 'pages.md must keep the syntax-check section')
const RECIPE = skill.slice(skill.indexOf(heading)).match(/```bash\n([\s\S]*?)\n```/)[1]

const dirs = []
test.after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }) })

const tempDir = () => { const dir = mkdtempSync(path.join(tmpdir(), 'pages-syntax-')); dirs.push(dir); return dir }
function check(html, env = process.env) {
  const dir = tempDir()
  writeFileSync(path.join(dir, 'page.html'), html)
  return { dir, ...spawnSync('bash', ['-c', RECIPE], { cwd: dir, env, encoding: 'utf8' }) }
}
const page = (body) => `<!doctype html><meta charset="utf-8"><p>x</p>${body}`
const ok = (html) => { const r = check(page(html)); assert.equal(r.status, 0, `${html}\n${r.stdout}${r.stderr}`) }
const refused = (html, message = /SyntaxError/) => {
  const r = check(page(html))
  assert.equal(r.status, 1, `${html}\n${r.stdout}${r.stderr}`)
  assert.match(r.stdout, message, html)
}

test('classic scripts accept names that only CommonJS reserves', () => {
  ok('<script>const module = { exports: {} }; module.exports.x = 1</script>')
  ok('<script>const require = (name) => name; require("a")</script>')
  ok('<script>let exports = 1, __filename = "a", __dirname = "b"</script>')
})

test('classic scripts refuse top-level return, await and broken syntax', () => {
  refused('<script>if (true) { return }</script>', /Illegal return/)
  refused('<script>await Promise.resolve(1)</script>', /await/)
  refused("<script>const s = 'it's broken'</script>")
})

test('modules are still checked as ES modules', () => {
  ok('<script type="module">const x = await Promise.resolve(1); export {}</script>')
  ok('<script type="MODULE">export const y = 2</script>')
  refused('<script type="module">import {</script>')
})

test('type and src are read from real attributes, not from quoted values', () => {
  refused(`<script data-note="x type='application/ld+json'">return</script>`, /Illegal return/)
  refused(`<script data-note="see src='lazy.js'">return</script>`, /Illegal return/)
  refused("<script title='a > b'>return</script>", /Illegal return/)
})

test('JavaScript MIME types are checked; a type with parameters only warns', () => {
  refused('<script type="application/javascript">return</script>', /Illegal return/)
  refused('<script type="TEXT/JavaScript">return</script>', /Illegal return/)
  refused('<script type="">return</script>', /Illegal return/)
  refused('<script language="javascript">return</script>', /Illegal return/)
  // Browsers treat a type with parameters as a data block, so it is never refused.
  const r = check(page('<script type="text/javascript; charset=utf-8">return; it\'s data</script>'))
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /warning: .*will not run/)
  const data = check(page('<script type="\u00a0text/javascript">return</script>'))
  assert.equal(data.status, 0)
  assert.doesNotMatch(data.stdout, /warning:/)
})

test('type and language follow the spec: exact empty, trimmed type, untrimmed language', () => {
  // Bodies tell the outcomes apart: "return" is refused by both parsers, "export {}"
  // only as a classic script, so ok() on either means the script was skipped.
  const classic = (attrs) => { refused(`<script ${attrs}>export {}</script>`, /export/); refused(`<script ${attrs}>return</script>`, /Illegal return/) }
  const module = (attrs) => { ok(`<script ${attrs}>export {}</script>`); refused(`<script ${attrs}>import {</script>`) }
  const skipped = (attrs) => { ok(`<script ${attrs}>return</script>`); ok(`<script ${attrs}>export {}</script>`) }
  classic('')
  classic('type=""')
  classic('type="" language="vbscript"')        // a present type wins over language
  classic('language=""')
  classic('language="JavaScript"')
  classic('language="javascript1.5"')
  classic('type=" text/javascript\t"')
  classic('type="\ntext/ECMAScript\f"')
  skipped('type=" "')                           // only an exactly empty type means JavaScript
  skipped('type="\t\n\r\f "')
  skipped('type="text/plain" language="javascript"')
  skipped('language=" javascript"')             // language is not trimmed
  skipped('language="vbscript"')
  skipped('language="module"')                  // "text/module" is no script type
  skipped('type=" text/javascript"')       // only ASCII whitespace is trimmed
  skipped('type="text/javascript "')
  skipped('type="text/javascript2"')
  module('type="module"')
  module('type="MoDuLe"')
  skipped('type=" MODULE\t\n"')
  skipped('type=" module"')
  skipped('type="module﻿"')
  skipped('type="mod ule"')
  skipped('type="text/module"')
})

test('external scripts, data blocks, comments and templates are skipped', () => {
  ok('<script src="a.js">return</script>')
  ok('<script SRC=a.js></script>')
  ok('<script type="application/ld+json">{"@context": "x"}</script>')
  ok('<script type="importmap">{"imports": {}}</script>')
  ok('<script type="text/template"><p>{{ return }}</p></script>')
  ok('<!-- <script>return</script> -->')
  ok('<template><script>return</script></template>')
})

test('scripts are reported in document order, nested or not, and templates stay skipped', () => {
  const r = check(page('<div><p><script>return</script></p><template><script>return</script></template></div>\n' +
    '<svg><g><script>return</script></g><foreignObject><div><script>return</script></div></foreignObject></svg>\n' +
    '<script>return</script>'))
  assert.equal(r.status, 1, r.stdout + r.stderr)
  const lines = [...r.stdout.matchAll(/<script> at line (\d+):/g)].map((m) => Number(m[1]))
  assert.deepEqual(lines, [1, 2, 2, 3], r.stdout)
  assert.equal(r.stdout.match(/Illegal return/g).length, 4, r.stdout)
})

test('a frameset document is not checked, but the word alone changes nothing', () => {
  const unchecked = (html) => {
    const r = check(html)
    assert.equal(r.status, 2, `${html}\n${r.stdout}${r.stderr}`)
    assert.match(r.stdout, /<frameset> at line \d+: frameset pages are not supported; nothing checked/, html)
    assert.doesNotMatch(r.stdout, /SyntaxError|Illegal/, html)
  }
  // The frameset replaces the body, dropping a script a browser has already run.
  unchecked('<!doctype html><div></div><script>return</script><frameset><frame src="a.html"></frameset>')
  unchecked('<!doctype html><html><head><script>ok()</script></head><frameset cols="50%,50%"></frameset></html>')
  unchecked('<!doctype html><script>return</script><frameset>')
  // Only a parsed HTML frameset counts: not text, comments, attributes or SVG,
  // nor a frameset the parser ignores once the body has content.
  ok('<!-- <frameset> --><script>ok()</script>')
  ok('<p>&lt;frameset&gt; and frameset</p><script>ok()</script>')
  ok('<div title="<frameset>"></div><script>const s = "<frameset>"</script>')
  ok('<textarea><frameset></textarea><script>ok()</script>')
  ok('<svg><frameset></frameset></svg><script>ok()</script>')
  ok('<template><frameset></frameset></template><script>ok()</script>')
  refused('<script>return</script><frameset></frameset>', /Illegal return/)
})

test('every script is checked, including nomodule', () => {
  refused('<script>ok()</script><script>return</script>', /Illegal return/)
  refused('<script nomodule>return</script>', /Illegal return/)
})

test('a script left open at end of file is refused, whatever it holds', () => {
  // Browsers never run it, so the recipe refuses it without compiling anything.
  const never = /line \d+: never closed/
  refused('<script>const a = "<p>"; if (a) {', never)
  refused('<script>ok()', never)
  refused('<script>', never)
  refused('<script src="a.js">', never)
  refused('<script type="application/ld+json">{}', never)
  refused('<script/>ok()', never)
})

test('JavaScript alone decides what is whitespace', () => {
  ok('<script></script>')
  ok('<script> \t\n\u00a0\ufeff\u2028</script>')
  // Python's str.strip() and similar trims drop these; JavaScript does not treat them as space.
  refused('<script>\u0085</script>')
  refused('<script>\u001c</script>')
  refused('<script type="module">\u0085</script>')
})

test('non-ASCII source reaches the parser intact', () => {
  ok('<script>const s = "café ✓ 😀"; const π = 3.14</script>')
  refused('<script>const s = \'café\'s\'</script>')
  ok('<script type="module">export const ü = "ß"</script>')
})

test('text that only looks like a script is never compiled', () => {
  ok('<textarea><script>return</script></textarea>')
  ok('<title><script>return</script></title>')
  ok('<noscript><script>return</script></noscript>')
  ok('<iframe><script>return</script></iframe>')
  ok('<plaintext><script>return</script>')
  ok('<template/><script>return</script>')
  refused('<textarea>x</textarea><script>return</script>', /Illegal return/)
})

test('a duplicate attribute keeps its first value', () => {
  refused('<script type="module" type="application/ld+json">import {</script>')
  ok('<script type="application/ld+json" type="module">import {</script>')
  refused('<script type="text/javascript" type="text/plain">return</script>', /Illegal return/)
})

test('a self-closing script still opens a script element', () => {
  refused('<script/>return</script>', /Illegal return/)
  refused('<script />return', /never closed/)
  ok('<script/>ok()</script><p>after</p>')
})

test('the parser is the HTML one, so SVG scripts may close themselves', () => {
  // Paired: "/>" is ignored on an HTML script but closes an SVG one.
  ok('<svg><script/></svg><p>after</p>')
  ok('<svg><script /><circle r="1"/></svg>')
  refused('<svg><script/></svg><script>return</script>', /Illegal return/)
  refused('<script/>return</script><svg><script/></svg>', /Illegal return/)
  refused('<script/>', /never closed/)
})

test('a slash closes an SVG script only when the tokenizer says so', () => {
  // Paired on the same tag: a quoted or spaced value leaves "/>" self-closing; an
  // unquoted value ending in "/" swallows the slash, so the script stays open.
  const never = /never closed by <\/script>/
  ok('<svg><script a="b"/>')                          // empty body, end of file
  refused('<svg><script a=b/>', never)
  ok('<svg><script a=b />')
  ok("<svg><script a='/'/>")
  refused('<svg><script a=/>', never)
  ok('<svg><script a=b/ />')                          // value "b/", then a real self-close
  refused('<svg><script a=b/ >', never)
  ok('<svg><script a="x" a="b"/>')
  refused('<svg><script a="x" a=b/>', never)         // a dropped duplicate still owns its slash
  // Truncated bodies: the open script is cut off by end of file or by </svg>.
  ok('<svg><script a="b"/>return')
  refused('<svg><script a=b/>return', never)
  ok('<svg><script a="b"/></svg><p>x</p>')
  refused('<svg><script a=b/></svg><p>x</p>', never)
  // Closed by </script>, so the body is compiled only when the tag did not close itself.
  ok('<svg><script a="b"/>return</script></svg>')
  refused('<svg><script a=b/>return</script></svg>', /Illegal return/)
  ok('<svg><script a=b/></script></svg>')
  // In HTML the slash never closes a script, quoted or not.
  refused('<script a="b"/>return</script>', /Illegal return/)
  refused('<script a=b/>return</script>', /Illegal return/)
})

test('SVG scripts are checked like HTML ones, with href for src', () => {
  refused('<svg><script>return</script></svg>', /Illegal return/)
  refused('<svg><script type="text/javascript">return</script></svg>', /Illegal return/)
  ok('<svg><script type="application/ld+json">return</script></svg>')
  ok('<svg><script href="a.js">return</script></svg>')
  ok('<svg><script xlink:href="a.js">return</script></svg>')
  refused('<script href="a.js">return</script>', /Illegal return/)
})

test('SVG script text is markup, HTML script text is raw', () => {
  ok('<svg><script>if (1 &lt; 2) ok()</script></svg>')
  ok('<svg><script><![CDATA[if (1 < 2) ok()]]></script></svg>')
  refused('<script>if (1 &lt; 2) ok()</script>')
  ok('<script>if (1 < 2) ok()</script>')
  refused('<svg><script>ok()<br>more()</script></svg>', /never closed by <\/script>; in SVG/)
})

test('foreignObject holds HTML again, and MathML has no scripts', () => {
  refused('<svg><foreignObject><script>return</script></foreignObject></svg>', /Illegal return/)
  refused('<svg><foreignObject><script/>return</script></foreignObject></svg>', /Illegal return/)
  ok('<svg><foreignObject><textarea><script>return</script></textarea></foreignObject></svg>')
  ok('<svg><foreignObject><script>ok()</script></foreignObject><script/></svg>')
  ok('<math><script>return</script></math>')
})

test('checking never runs page code', () => {
  for (const html of [
    '<script>require("fs").writeFileSync("ran", "")</script>',
    '<script type="module">import fs from "node:fs"; fs.writeFileSync("ran", "")</script>',
    '<svg><script>require("fs").writeFileSync("ran", "")</script></svg>',
  ]) {
    const r = check(page(html))
    assert.equal(r.status, 0, `${html}\n${r.stdout}${r.stderr}`)
    assert.equal(existsSync(path.join(r.dir, 'ran')), false, html)
  }
})

test('a page that cannot be read exits 2, not 1', () => {
  const run = (dir) => spawnSync('bash', ['-c', RECIPE], { cwd: dir, encoding: 'utf8' })
  const absent = run(tempDir())
  assert.equal(absent.status, 2, absent.stdout + absent.stderr)
  assert.match(absent.stdout, /cannot read page\.html: .*ENOENT.*; nothing checked/)
  const dir = tempDir()
  mkdirSync(path.join(dir, 'page.html'))
  const folder = run(dir)
  assert.equal(folder.status, 2, folder.stdout + folder.stderr)
  assert.match(folder.stdout, /cannot read page\.html: .*EISDIR.*; nothing checked/)
})

test('parse5 comes only from the one absolute host directory', () => {
  const host = process.env.MOBIUS_FRONTEND_NODE_MODULES || '/app/shell-src/node_modules'
  // The real host parser, named explicitly, checks the page.
  const real = check(page('<script>return</script>'), { ...process.env, MOBIUS_FRONTEND_NODE_MODULES: host })
  assert.equal(real.status, 1, real.stdout + real.stderr)
  assert.match(real.stdout, /Illegal return/)
  // A host directory without parse5 exits 2: nothing was checked, not a pass.
  const empty = tempDir()
  const missing = check(page('<script>ok()</script>'), { ...process.env, MOBIUS_FRONTEND_NODE_MODULES: empty })
  assert.equal(missing.status, 2, missing.stdout + missing.stderr)
  assert.match(missing.stdout, /parse5 not found in .*; nothing checked/)
  // A relative override is refused before anything is loaded.
  for (const rel of ['node_modules', './node_modules', '../node_modules']) {
    const r = check(page('<script>ok()</script>'), { ...process.env, MOBIUS_FRONTEND_NODE_MODULES: rel })
    assert.equal(r.status, 2, rel + r.stdout + r.stderr)
    assert.match(r.stdout, /must be absolute/)
  }
})

test('a module check that does not finish exits 2, never pass or fail', () => {
  // A preload swaps in a fake spawnSync result, so no real process is killed and
  // nothing is exhausted; only the recipe's reading of the result is exercised.
  const dir = tempDir()
  const preload = path.join(dir, 'fake-spawn.cjs')
  writeFileSync(preload, `const cp = require('node:child_process'), { syncBuiltinESMExports } = require('node:module')
const fake = JSON.parse(process.env.FAKE_SPAWN_RESULT)
cp.spawnSync = () => ({ stdout: '', stderr: '', ...fake, error: fake.error && new Error(fake.error) })
syncBuiltinESMExports()
`)
  const run = (fake) => check(page('<script type="module">export {}</script>'),
    { ...process.env, NODE_OPTIONS: `--require ${preload}`, FAKE_SPAWN_RESULT: JSON.stringify(fake) })
  for (const [fake, why] of [
    [{ status: null, signal: 'SIGKILL' }, /SIGKILL/],
    [{ status: null, signal: 'SIGTERM', stderr: 'partial' }, /SIGTERM/],
    [{ status: 134, signal: null }, /exit 134/],
    [{ status: null, signal: null, error: 'spawnSync node ENOBUFS' }, /ENOBUFS/],
  ]) {
    const r = run(fake)
    assert.equal(r.status, 2, JSON.stringify(fake) + r.stdout + r.stderr)
    assert.match(r.stdout, /node --check did not finish .*; not fully checked/)
    assert.match(r.stdout, why)
  }
  // The same seam still reports a real verdict: 1 is a syntax error, 0 a pass.
  const bad = run({ status: 1, signal: null, stderr: 'SyntaxError: fake' })
  assert.equal(bad.status, 1, bad.stdout + bad.stderr)
  assert.match(bad.stdout, /SyntaxError: fake/)
  const good = run({ status: 0, signal: null })
  assert.equal(good.status, 0, good.stdout + good.stderr)
})
