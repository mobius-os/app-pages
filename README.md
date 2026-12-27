# Pages

Pages is the Möbius catalog for self-contained pages — interactive mockups, visualizations, explainers, and polished documents — created by the in-product agent. Its package id is `pages` and its canonical repository is `mobius-os/app-pages`. A Project's build output is the thing Möbius calls an artifact. Pages gives owners one place to browse their pages, preview or inspect each version, copy or download its HTML, return to the originating chat, and publish a stable public snapshot.

Pages ships an always-on prompt fragment that nudges the agent to offer visuals when they would help.

## What it does

- Polls the app storage catalog while visible and reflects agent-created records without a reload.
- Runs self-contained HTML in an opaque nested iframe with scripts and popups, but no same-origin access.
- Keeps shell keyboard shortcuts (such as Cmd/Ctrl+K) working while focus is inside a preview.
- Shows immutable version history and lets the owner preview or inspect syntax-coloured, read-only source for any recorded version.
- Copies selected-version HTML as plain text and downloads it with an explicit scripts warning.
- Resolves origin chat titles through the redacted chat-log summary permission.
- Stages a selected version through Möbius publishing, tracks its stable public URL, updates it on demand, and unpublishes it.
- Injects an optional per-artifact JSON storage API: owners can write from the current preview, while public shares can read the same capped data without receiving app credentials.
- Handles `/shell/?app=pages&intent=artifact:<id>` intents and provides chat handoffs in both directions.

Version 0.5.0 adds owner-write/public-read artifact persistence. Stored version
files remain immutable; the app injects the appropriate preview or published
storage shim only when rendering or staging a copy.

## Storage contract

```text
artifacts/<artifact_id>.json
versions/<artifact_id>/v<N>.html
shares/<artifact_id>.json
projects/<artifact_id>/build/site/index.html
staging/<name>.html
operations/{lock,intents,blobs,receipts,tombstones}/
```

Records and version files have one writer: the app's service (`service.py`). Agents stage a page under `staging/` and call `POST /api/apps/<id>/service/publish`; the screen calls `POST .../service/delete`. Both run under one `flock` on `operations/lock`. Each operation writes a durable intent before it changes a record or version, every request first finishes any pending intent, a repeated request returns its receipt by key, and a deleted id keeps a permanent tombstone. A `v<N>.html` that no record entry or pending intent names is refused, never adopted or removed. The journal under `operations/` is ordinary app storage, so the service treats every stored intent, receipt and blob as input: it is validated like a request before it is applied, paths are built only from checked single names under the storage root, and nothing is read, written or removed through a symlink. Deleting never takes a public link down: the service answers 409 `shared` while the platform's `projects/<id>/build/publish-token.txt` hint exists or `shares/<id>.json` says `published`, so before every delete the screen stops sharing (which succeeds when nothing is public) and removes `shares/<id>.json` rather than writing a stopped copy, because a removal is never refused by the storage cap and a missing record is not shared. Only the owner may stop sharing: when a guest's stop-sharing request gets 403, the screen leaves the record alone and lets the service decide, so a page that is not public deletes and one that still looks public is refused. Share records and share staging remain written by the screen through app storage.

## Development

The app is a source-only Möbius mini-app. `index.jsx` is the composition entry, `domain.js` contains pure record/version/share logic, `storage.js` owns runtime and HTTP integration, `theme.js` contains the scoped `af-` stylesheet, and feature UI lives under `ui/` and `preview/`.

Run the unit tests:

```bash
npm test
```

The platform bundles `index.jsx` with Rolldown as one ESM module and supplies React and `date-fns` through the Möbius import map.

## License

MIT
