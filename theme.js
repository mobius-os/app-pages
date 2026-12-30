/* Pages draws with @mobius/ui. Only what the kit has no part for lives here:
   the page cards with their live preview, the full-height stage of an open
   page, and the link preview in the share dialog. */
export const CSS = `
.af-root {
  position: relative;
  width: 100%;
  height: 100dvh;
  min-height: 100%;
  overflow: hidden;
  background: var(--bg);
  --code-comment: var(--muted);
  --code-string: color-mix(in srgb, #42a85d 76%, var(--text));
  --code-keyword: color-mix(in srgb, var(--accent) 74%, var(--text));
  --code-literal: color-mix(in srgb, #1598bc 78%, var(--text));
  --code-number: color-mix(in srgb, #d77a24 78%, var(--text));
  --code-tag: color-mix(in srgb, #d94e63 76%, var(--text));
}

/* The list. Isolated, so its sticky header stays under an open page. */
.af-gallery { isolation: isolate; }
.af-mark { border-radius: 0; background: transparent; }
.af-page { display: flex; flex-direction: column; gap: var(--m-space-6, 24px); }
.af-page > .m-section { margin-top: 0; }
.af-skill-note { flex-direction: row; align-items: flex-start; gap: var(--m-space-3, 12px); }
.af-skill-note img { flex: none; width: 34px; height: 34px; object-fit: contain; }

.af-card {
  position: relative;
  gap: 0;
  padding: 0;
  overflow: hidden;
  transition: border-color var(--m-dur-micro, 160ms) var(--m-ease-out, ease-out);
  contain: layout paint style;
}
@media (hover: hover) { .af-card:hover { border-color: color-mix(in srgb, var(--text) 22%, var(--border)); } }
.af-card-preview {
  position: relative;
  width: 100%;
  height: 160px;
  overflow: hidden;
  border-bottom: 1px solid var(--border-light);
  background: var(--surface-2);
  pointer-events: none;
  isolation: isolate;
}
.af-card-preview iframe {
  position: absolute;
  inset: 0;
  width: 200%;
  height: 200%;
  z-index: 1;
  border: 0;
  background: transparent;
  opacity: 0;
  zoom: 0.5;
  pointer-events: none;
}
.af-card-preview iframe.is-ready { opacity: 1; }
@supports not (zoom: 0.5) {
  .af-card-preview iframe { transform: scale(0.5); transform-origin: 0 0; }
}
.af-card-preview-backing { position: absolute; inset: 0; z-index: 0; }
.af-card-body { display: flex; flex: 1; align-items: center; gap: var(--m-space-3, 12px); padding: var(--m-space-3, 12px) var(--m-space-4, 16px); }
.af-card-main { display: flex; flex: 1; min-width: 0; flex-direction: column; gap: var(--m-space-1, 4px); }
.af-card-topline { display: flex; align-items: flex-start; gap: var(--m-space-2, 8px); }
.af-card-topline .m-card__title { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.af-card-topline .m-badge { flex: none; margin-top: 2px; }
.af-card-description { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
.af-card-meta { margin: 0; color: var(--muted); font-size: var(--m-text-secondary, 12px); line-height: var(--m-leading-secondary, 16px); font-variant-numeric: tabular-nums; }
.af-card-chevron { flex: none; color: var(--muted); }
/* The whole card opens the page; its menu sits above that target. */
.af-card-open {
  position: absolute;
  inset: 0;
  z-index: 2;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: inherit;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}
.m-app .af-card-open:focus-visible { outline-offset: -3px; }
.af-card-options { position: absolute; top: var(--m-space-2, 8px); right: var(--m-space-2, 8px); z-index: 3; }
.af-card-actions { position: absolute; top: 50px; right: var(--m-space-2, 8px); left: auto; z-index: 4; max-width: calc(100% - 16px); }
.af-card-actions p { margin: var(--m-space-1, 4px) 10px var(--m-space-2, 8px); max-width: 28ch; color: var(--danger-text, var(--danger)); font-size: var(--m-text-row, 13px); line-height: var(--m-leading-row, 20px); }

/* An open page */
.af-detail { position: absolute; inset: 0; z-index: 2; }
.af-detail > .m-app-header { row-gap: 0; }
/* "Pages" is a short way back, so the view switch stays on its row. */
.af-detail .m-app-header__lead { min-width: 0; }
.af-detail .m-app-header__actions { flex-basis: auto; }
.af-options[data-update]::before {
  content: '';
  position: absolute;
  top: 6px;
  right: 5px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent);
}
.af-detail-heading { margin: 0; font: inherit; }
.af-detail-heading button {
  display: flex;
  align-items: center;
  gap: var(--m-space-2, 8px);
  max-width: 100%;
  min-height: 36px;
  padding: 0;
  border: 0;
  border-radius: var(--m-radius-control, 8px);
  background: transparent;
  color: var(--muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.af-detail-title { min-width: 0; overflow: hidden; color: var(--text); font-size: 18px; line-height: 24px; font-weight: var(--m-weight-semibold, 600); text-overflow: ellipsis; white-space: nowrap; }
.af-detail-version { flex: none; font-size: var(--m-text-row, 13px); font-variant-numeric: tabular-nums; }
.af-detail-heading svg { flex: none; margin-left: -4px; }
@media (hover: hover) { .af-detail-heading button:hover { color: var(--text); } }

.af-artifact-stage {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border-top: 1px solid var(--border-light);
}
.af-stage-loading { flex: 1; width: 100%; height: 100%; }
.af-preview, .af-source { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.af-preview > .m-state, .af-source > .m-state { height: 100%; }
.af-preview-loading { position: absolute; inset: 0; }
.af-preview-frame { display: block; width: 100%; height: 100%; border: 0; background: var(--bg); opacity: 0; }
.af-preview-frame.is-ready { opacity: 1; }
.af-cm-host { width: 100%; height: 100%; min-height: 0; overflow: hidden; }
.af-cm-host .cm-scroller { scrollbar-width: none; -ms-overflow-style: none; }
.af-cm-host .cm-scroller::-webkit-scrollbar { display: none; width: 0; height: 0; }

/* Dialogs */
.af-rows { margin-inline: calc(-1 * var(--m-space-3, 12px)); }
.af-rows .m-row__title { display: flex; align-items: center; gap: var(--m-space-2, 8px); }
.af-rows .m-row__lead { color: var(--muted); }
.af-rows .af-danger, .af-rows .af-danger .m-row__lead { color: var(--danger-text, var(--danger)); }
.af-version-note { display: block; color: var(--text); }
.af-share-preview { overflow: hidden; margin: 0; border: 1px solid var(--border-light); border-radius: var(--m-radius-card, 12px); }
.af-share-preview img { display: block; width: 100%; height: auto; aspect-ratio: 1200 / 630; object-fit: cover; }
.af-share-preview figcaption { display: flex; justify-content: space-between; padding: var(--m-space-2, 8px) var(--m-space-3, 12px); border-top: 1px solid var(--border-light); color: var(--muted); font-size: var(--m-text-secondary, 12px); line-height: var(--m-leading-secondary, 16px); }
.af-share-link { display: flex; align-items: center; gap: var(--m-space-2, 8px); margin-top: var(--m-space-3, 12px); }
.af-share-url { flex: 1; min-width: 0; overflow: hidden; color: var(--text); font-family: var(--mono); font-size: var(--m-text-secondary, 12px); text-overflow: ellipsis; white-space: nowrap; }
.af-notice { margin-top: var(--m-space-3, 12px); }
.af-delete-error { display: block; margin-top: var(--m-space-2, 8px); color: var(--danger-text, var(--danger)); }
`
