# Seba-Sesh Hieroglyphic Editor

A web editor for ancient Egyptian hieroglyphic text, transliteration and Latin text, in the spirit of
[JSesh](https://jsesh.qenherkhopeshef.org/). It is styled like the Seba-Seba Egyptian Dictionary; transliteration is set in New Athena Unicode Italic.

* **Frontend:** React + TypeScript (Vite) with Bootstrap 5 and Font Awesome. Hieroglyphs in the main window
  are drawn by [HieroJax](https://nederhof.github.io/hierojax/).
* **Backend:** Python (FastAPI) using [hieropy](https://github.com/nederhof/hieropy) (installed from PyPI) to interpret Manuel de Codage, RES and Unicode,
  and to render the PDF and SVG exports.

## Running

```bash
docker compose up --build        # then open http://localhost:8090
```

Without compose:

```bash
docker build -t sebasesh .
docker run -p 8090:8000 sebasesh
```

hieropy is installed from PyPI (pinned in `backend/requirements.txt`).

## Using the editor

The document is a list of lines. You type each line in the input bar at the bottom, and it renders in
the main window on every keystroke. When a hieroglyphic line can't be rendered yet (for example,
`i-w-r:` with an unfinished group), the status bar shows why. The line keeps showing its last valid
rendering, dimmed. As soon as the text is valid again, it renders.

| Line type | What you type | Example |
| --- | --- | --- |
| Hieroglyphs | Manuel de Codage | `<-ra:mn-xpr->-i-w-r:a` |
| | Unicode hieroglyphs and format controls | `𓀀𓐱𓁐` |
| | Sign codes or mnemonics mixed with control characters | `A1𓐰B1𓐱nfr` |
| Transliteration | ASCII MdC transliteration (`^` capitalises) | `^imn-Htp sA=f` → Ꞽmn-ḥtp sꜣ=f |
| Latin / Bold / Italic | plain text | |

* **Left sidebar:** Unicode control characters (joiners, insertions, enclosures, blanks/lacunae,
  mirroring, rotation, damage). Clicking one inserts it at the caret.
* **Toolbar:** show/hide the control-character panel, undo/redo, line type for the current line,
  orientation (Horizontal/Vertical) and direction (L→R/R→L) of hieroglyphic lines, font size, New, Open, Export.
* **Writing direction:** each hieroglyphic line is horizontal left-to-right unless set otherwise. The
  orientation and direction buttons act on the current line, or on all selected hieroglyphic lines; they are
  only shown when the current line is a hieroglyphic line or the selection includes one.
  Right-to-left lines are mirrored and set flush right; vertical lines are columns. A new line keeps the
  direction of the line it follows.
* **Layout toggle** (toolbar, sliders icon): shows or hides the font size control and, on hieroglyphic
  lines, the glyph font menu and the orientation/direction buttons. It is remembered, starts collapsed,
  and shows a dot while collapsed if the current hieroglyphic line is not horizontal left-to-right.
* **Glyph font** (𓀀 menu, behind the layout toggle): how
  hieroglyphs are drawn in the main window. *NewGardiner
  (HieroJax)* is the default. The *Omni* entries are Nederhof's NewGardinerOmni builds (from
  `frontend/fonts/`), which lay out groups themselves through OpenType, with the browser doing the
  shaping; each is a 5-6 MB download, fetched only when chosen. Omni 2d3/2d4 render well in Chrome; the
  3-digit builds (Omni 3/4) are too complex for browsers' shapers and are marked unreliable. The Omni
  fonts only do left-to-right, so right-to-left lines stay with HieroJax. PDF/SVG export always uses
  hieropy with NewGardiner.
* **Undo/redo:** ⌘Z / Ctrl+Z and ⇧⌘Z / Ctrl+Y, or the toolbar buttons. Up to 100 steps are kept
  (`DEFAULT_UNDO_LIMIT` in `frontend/src/history.ts`). Typing in one line counts as one step until you pause
  for a second; every other edit (control icons, line type, new/deleted/moved lines, font size, New, Open) is
  its own step. History lasts for the browser session.
* **Font size:** like the direction buttons, it applies to the selected lines, or to the current line
  when nothing is selected. Select by dragging across text in the main window, shift-click, Cmd/Ctrl-click a
  line, Shift+↑/↓ in the input line, or by highlighting text in the input line; Esc or the × on the
  "lines selected" chip clears the selection. A new line takes the size of the line before it. Sizes carry
  into PDF/SVG export.
* **Copy** (⌘C / Ctrl+C) with hieroglyphic lines selected puts them on the clipboard as an image: an SVG
  export of the selected lines with all text as outlines (browsers strip fonts from clipboard SVG), a
  PNG of it, and the Unicode text, so each application can paste the format it understands. Chrome
  writes all three; Safari writes PNG and text. A selection of text lines only copies plain text.
  Each line also has a copy button (with move up/down and delete): a hieroglyphic line is copied as
  its Unicode text (Shift-click copies it as image and text, like ⌘C), any other line as its
  displayed text.
* **Keys:** Enter adds a new line, ↑/↓ move between lines, and Backspace on an empty line deletes it.
  You can also click any line to edit it.
* Documents are saved automatically in the browser (localStorage), one per tab: each tab edits its own
  document and gets it back on reload. A new tab opens the most recently edited document that no other
  tab has open (or an empty one); a duplicated tab continues on a copy. The 20 most recently edited
  documents are kept. A document opens at its top (new tab, New, Open → Replace); reloading a tab
  returns to the same scroll position and current line.

In sign codes and mnemonics, `j` may be typed for `i` (`jnj` = `ini`, `jb` = `ib`); `.gly` export writes the
`i` form. In mixed input, `:` `*` `(` `)` `\` `.` `..` `/` `//` keep their MdC meanings, and spaces or `-` separate
groups. As in MdC, signs must be separated: `B1-nfr`, not `B1nfr`.

### Open (import)

| Format | Notes |
| --- | --- |
| JSesh `.gly` / MdC | The JSesh header's orientation/direction applies to all hieroglyphic lines. `!` ends a line. `+l` `+b` `+i` `+t` text segments become Latin, bold, italic or transliteration lines. The MdC source is kept as typed. |
| RES `.res` | One fragment per line, converted to Unicode with hieropy; a `[hrl]`-style header sets the line's direction. |
| Unicode text | Hieroglyphic runs become hieroglyph lines. Text containing Egyptological characters becomes a transliteration line; other text becomes a Latin line. |

### Export

| Format | Notes |
| --- | --- |
| JSesh `.gly` | JSesh header (one direction for the whole document: the most common one, with a note if lines differ) and MdC lines ending in `-!`; text lines use `+l`, `+b`, `+i` or `+t`. Lines typed in MdC are written exactly as typed. |
| MdC `.mdc` | Same content without the JSesh header. |
| RES `.res` | Hieroglyphic lines only, since RES has no text lines; non-default directions are written as `[hrl]` etc. |
| Unicode `.txt` | One line per editor line (no writing direction; noted if any line isn't horizontal left-to-right). |
| PDF | A4, vector, with selectable text. Hieroglyphs are drawn by hieropy. |
| SVG | One image; the fonts are subset and embedded, so the file is portable. |

Anything a target format can't express (for example, MdC has no middle insertion) is approximated, and
listed in a notice after export. Lines that can't be rendered are skipped and reported the same way.

### Machine transliteration and translation (SebaShem)

Hieroglyphic lines have a ṯ button among their line buttons: it sends the line to
[SebaShem](../SebaShem) and puts the transliteration it returns in a new line directly below.
Next to it, a translate button adds both the transliteration and the English translation as two
new lines below, chosen together by SebaShem's `/v1/pipeline/joint` (or `/v1/pipeline` on an
older SebaShem). Transliteration lines have a translate button that adds the English translation.
Line references (`|R12`) are kept in place. A line of a single sign gets the sign's usual
reading, as the sign panel lists it (`F39` -> `imAx`), without asking SebaShem; other lines go to
SebaShem with every sign as its Gardiner code (`imAx` -> `F39`), since it knows only a few
phonetic codes. SebaShem reads known single words from its dictionaries rather than its models.

Lines SebaShem made carry a small robot after their text. It is green when the transliteration
and translation were chosen together by `/v1/pipeline/joint` (not on an older SebaShem, or for a
single sign); hovering over it says *Transliterated*, *Translated* or *Joint translated*. The document keeps this with each line (`origin`: the task, whether it was joint,
and the text SebaShem gave).

After a SebaShem button is used, ‹ › arrows and a counter (`1/10`) appear after it: they step
through SebaShem's ten best choices, putting each in place of the line it added (or the two lines,
for the translate button on a hieroglyphic line). Translations that differ only in case or final
punctuation are offered once. The arrows, and the robots on those lines, go away as soon as those
lines are edited, moved, or no longer directly below, or the line itself is changed; undo brings
them back. The choices are kept
with the line they came from (`choices`).

The toolbar's Transliterator menu picks which SebaShem model reads the hieroglyphs: Fast (the
default) or Accurate (slower), SebaShem's ByT5 model, which gets more readings right but takes
several times as long (about 4 s rather than 2 s a line for the translate button on the swarm).
The choice is remembered in the browser and sent as `transliterator`; a SebaShem without the
accurate model answers with a notice.

The editor's server calls SebaShem (the browser never
does), at `SEBASHEM_URL`: by default `http://localhost:8000`, and in `docker-compose.yml`
`http://host.docker.internal:8000`, a SebaShem running on the host (`docker compose up` in
`../SebaShem`). When SebaShem isn't running, the buttons show a notice saying so.

## Development

```bash
# backend tests (Python 3.12 is required: hieropy's RES parser uses int.is_integer)
docker build --target test -t sebasesh-test . && docker run --rm sebasesh-test

# frontend dev server (proxies /api and /fonts to the backend; set BACKEND_URL to change the target)
cd frontend && npm install && BACKEND_URL=http://localhost:8090 npm run dev
```

Layout:

```
backend/app/hiero.py      input interpretation (MdC / Unicode / mixed) via hieropy
backend/app/convert.py    Unicode -> MdC (JSesh) and Unicode -> RES writers
backend/app/documents.py  .gly / MdC / RES / Unicode import and text exports
backend/app/render.py     PDF and SVG document export
backend/app/translit.py   ASCII -> Unicode transliteration (mirrored in frontend/src/translit.ts)
frontend/src/             React app; frontend/public/ holds HieroJax and its NewGardiner.otf
```

## Licences

* hieropy and HieroJax (M.-J. Nederhof) are GPL-3.0; see `frontend/public/HIEROJAX-LICENSE.txt`.
* New Athena Unicode (Society for Classical Studies) is under the SIL OFL 1.1, as stated in the font itself.
* Noto Sans and Noto Serif are under the SIL OFL (`backend/fonts/OFL-Noto.txt`).
* The favicon comes from the Seba-Seba Egyptian Dictionary.
