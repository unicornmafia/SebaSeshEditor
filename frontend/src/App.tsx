import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import * as api from './api';
import type { Sign } from './api';
import AboutDialog from './components/AboutDialog';
import DisplayBox, { EDIT_IN_PLACE, textOffsetAt } from './components/DisplayBox';
import ImportDialog from './components/ImportDialog';
import InputBar from './components/InputBar';
import Notices, { type Notice } from './components/Notices';
import Sidebar from './components/Sidebar';
import GlyphPicker from './components/GlyphPicker';
import LoadingOverlay from './components/LoadingOverlay';
import { asciiToUnicode } from './translit';
import { machineLanguages, machineModes, switchChoice } from './machine';
import Toolbar, { stepFontsize } from './components/Toolbar';
import { loadTabView, openTabDocument, saveTabDocument, saveTabView } from './storage';
import { copyAsImage } from './clipboard';
import { printPdf } from './print';
import { lineMatches, signsOf, type SearchScope } from './search';
import FindBar from './components/FindBar';
import {
  CAN_SAVE_IN_PLACE, UNTITLED, addRecent, contentHash, pickOpenFile, reopenRecent, type RecentFile, loadHandle, mayWrite, pickSaveFile, saveNameFor, stemOf, storeHandle,
  writeFile, type SaveHandle,
} from './files';
import { useUndoHistory, type EditKind, type Snapshot } from './history';
import {
  flowOf, HIERO_FONTS, LANGUAGES_OF, makeDirection, orientationOf,
  type Direction, type LanguageChoice, type TransliteratorChoice, type HieroFont, type ExportFormat, type Flow, type Line, type Mode, type Orientation, type RenderResult, type StoredDocument,
  type GlyphCursor, type MachineChoices, type MachineTask,
} from './types';

const SIDEBAR_KEY = 'sebasesh.sidebarOpen';
const PICKER_KEY = 'sebasesh.pickerOpen';
const PDF_SIZE_KEY = 'sebasesh.pdfFontsize';
/** Size of the hieroglyphs in the PDF and when printing, unless the user chose another. */
const DEFAULT_PDF_FONTSIZE = 20;
const HIERO_FONT_KEY = 'sebasesh.hieroFont';
const HIERO_OPTIONS_KEY = 'sebasesh.hieroOptionsOpen';
const LANGUAGE_KEY = 'sebasesh.language';
const KNOWN_WORDS_KEY = 'sebasesh.knownWords';
const TRANSLITERATOR_KEY = 'sebasesh.transliterator';
const DEFAULT_FONTSIZE = 48;
const EMPTY_RESULT: RenderResult = { ok: true, error: '', warnings: [], unicode: '', sourceFormat: 'empty' };

let nextId = 0;
const newId = () => `line-${++nextId}`;
const makeLine = (mode: Mode = 'hiero', source = '', fontsize?: number, direction?: Direction): Line => ({
  id: newId(), mode, source, fontsize, direction: direction === 'hlr' ? undefined : direction,
});



// This tab's document (each browser tab edits its own; see storage.ts). Chosen once per page load.
const tabDocument = openTabDocument();
// Where the user was in it, if this tab is reloading (else the document opens at the top).
const savedView = loadTabView(tabDocument.id);

function initialState(): { lines: Line[]; fontsize: number; name?: string; savedHash?: number } {
  const stored = tabDocument.doc && tabDocument.doc.lines.length > 0 ? tabDocument.doc : null;
  if (!stored) return { lines: [makeLine()], fontsize: DEFAULT_FONTSIZE };
  return {
    lines: stored.lines.map((l) => ({ ...makeLine(l.mode, l.source, l.fontsize, l.direction), origin: l.origin, choices: l.choices })),
    fontsize: stored.fontsize || DEFAULT_FONTSIZE,
    name: stored.name,
    savedHash: stored.savedHash,
  };
}

function loadHieroFont(): HieroFont {
  try {
    const value = localStorage.getItem(HIERO_FONT_KEY);
    return HIERO_FONTS.some((f) => f.value === value) ? (value as HieroFont) : 'newgardiner';
  } catch {
    return 'newgardiner';
  }
}

function loadLanguage(): LanguageChoice {
  try {
    const value = localStorage.getItem(LANGUAGE_KEY);
    return value === 'german' || value === 'both' ? value : 'english';
  } catch {
    return 'english';
  }
}

function loadTransliterator(): TransliteratorChoice {
  try {
    return localStorage.getItem(TRANSLITERATOR_KEY) === 'accurate' ? 'accurate' : 'fast';
  } catch {
    return 'fast';
  }
}

function loadKnownWords(): boolean {
  try {
    return localStorage.getItem(KNOWN_WORDS_KEY) === 'true';
  } catch {
    return false;
  }
}

function loadSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== 'false';
  } catch {
    return true;
  }
}

const toStored = (lines: Line[], fontsize: number): StoredDocument => ({
  fontsize,
  lines: lines.map(({ mode, source, fontsize: size, direction, origin, choices }) => ({
    mode,
    source,
    ...(size ? { fontsize: size } : {}),
    ...(direction && direction !== 'hlr' ? { direction } : {}),
    ...(origin ? { origin } : {}),
    ...(choices ? { choices } : {}),
  })),
});

const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * Resolves once HieroJax has drawn every hieroglyphic line in the main window. HieroJax may
 * draw asynchronously (it first waits for its font); it replaces an element's text with its
 * drawing, so an element that still holds only text has not been drawn yet. Gives up after
 * `timeoutMs` so a line HieroJax cannot draw never leaves the spinner up.
 */
async function waitForHieroglyphs(root: () => HTMLElement | null, timeoutMs = 60_000): Promise<void> {
  // Fonts still downloading (e.g. a newly chosen Omni font) must arrive first.
  await document.fonts.ready;
  const started = performance.now();
  const undrawn = () => [...(root()?.querySelectorAll<HTMLElement>('.hiero-host > .hierojax') ?? [])]
    .some((el) => el.firstElementChild === null && el.textContent !== '');
  return new Promise((resolve) => {
    const check = () => {
      if (!undrawn() || performance.now() - started > timeoutMs) {
        // A short delay (not requestAnimationFrame, which never fires in a background tab)
        // so the drawn lines are painted before the spinner goes.
        setTimeout(resolve, 16);
      } else {
        setTimeout(check, 50);
      }
    };
    check();
  });
}

/** A hieroglyphic line with a server result; what is displayed only changes if it could be rendered. */
function withResult(l: Line, result: RenderResult): Line {
  if (!result.ok) return { ...l, result };
  return {
    ...l, result, rendered: result.unicode,
    renderedParts: result.parts?.length ? result.parts : undefined,
    renderedItems: result.items,
  };
}

/** A line's text as copied: the Unicode encoding of hieroglyphs, else the displayed text. */
function lineText(l: Line): string {
  if (l.mode === 'hiero') return l.rendered ?? l.source;
  return l.mode === 'translit' ? asciiToUnicode(l.source) : l.source;
}

// Lines copied from the editor, kept with the text put on the clipboard, so that pasting that
// text back (in this tab or another, in any document) restores the lines exactly: their kind,
// MdC as typed, size and direction. The text alone (Unicode hieroglyphs, transliteration as
// shown) loses all that. Kept in localStorage, so it is shared by the editor's tabs.
const COPIED_KEY = 'sebasesh.copiedLines';

type CopiedLine = StoredDocument['lines'][number];

const sameClipboardText = (a: string, b: string) =>
  a.replace(/\r\n?/g, '\n').trimEnd() === b.replace(/\r\n?/g, '\n').trimEnd();

function rememberCopy(lines: Line[], text: string) {
  try {
    localStorage.setItem(COPIED_KEY, JSON.stringify({ text, lines: toStored(lines, 0).lines }));
  } catch {
    // pasting still works from the text
  }
}

/** The lines copied from the editor, if `text` is what was put on the clipboard with them. */
function recallCopy(text: string): CopiedLine[] | null {
  try {
    const kept = JSON.parse(localStorage.getItem(COPIED_KEY) ?? 'null') as { text: string; lines: CopiedLine[] } | null;
    return kept && sameClipboardText(kept.text, text) ? kept.lines : null;
  } catch {
    return null;
  }
}

/** Copies lines as image + text (see clipboard.ts) and reports what was copied. */
function copyLinesAsImage(lines: Line[], text: string, fontsize: number, notify: (n: Omit<Notice, 'id'>) => void) {
  const n = lines.length;
  copyAsImage(toStored(lines, fontsize), text).then(async (formats) => {
    if (formats.length === 0) {
      // No image accepted: make sure at least the text is on the clipboard.
      await navigator.clipboard?.writeText(text).catch(() => undefined);
    }
    notify(formats.length > 0
      ? { kind: 'success', title: `Copied ${n} line${n === 1 ? '' : 's'} as ${formats.includes('image/svg+xml') ? 'SVG (and PNG)' : 'PNG'} image` }
      : { kind: 'warning', title: 'Copied as text only', details: ['This browser did not accept an image on the clipboard.'] });
  });
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The '-' to put before and after signs inserted between `before` and `after` in MdC: signs
 * follow each other with '-', unless something that joins signs is already there.
 */
function separators(before: string, after: string): [string, string] {
  return [before && !/[-:*&(\s]$/.test(before) ? '-' : '', after && !/^[-:*&)\s!]/.test(after) ? '-' : ''];
}

/**
 * Whether a click on a hieroglyphic line is after its last sign: right of the signs (left of
 * them for right-to-left lines), or below them for columns.
 */
function pastEndOfGlyphs(content: HTMLElement, line: Line, e: React.MouseEvent): boolean {
  if (!line.renderedItems?.length) return false;
  const glyphs = content.firstElementChild;
  if (!glyphs) return false;
  const r = glyphs.getBoundingClientRect();
  const direction = line.direction ?? 'hlr';
  if (direction.startsWith('v')) return e.clientY > r.bottom;
  return direction === 'hrl' ? e.clientX < r.left : e.clientX > r.right;
}

export default function App() {
  const [initial] = useState(initialState);
  const storageWarned = useRef(false);
  const [lines, setLines] = useState<Line[]>(initial.lines);
  const [fontsize, setFontsize] = useState(initial.fontsize);
  const [activeIndex, setActiveIndex] = useState(() =>
    savedView ? Math.min(Math.max(0, savedView.activeIndex), initial.lines.length - 1) : 0);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  /** Message of the loading spinner over the main window, or null when hidden. */
  const [loading, setLoading] = useState<string | null>(() =>
    // Shown from the first paint when a saved document has hieroglyphs to draw.
    initial.lines.some((l) => l.mode === 'hiero' && l.source.trim()) ? 'Loading document…' : null);
  // Each time the spinner is shown it gets a new ticket; whatever finishes that load hides it
  // only if no newer load has replaced it.
  const loadingTicket = useRef(0);
  // Ticket of a load whose batch results have been applied: the spinner is hidden once the
  // render that draws them with HieroJax has been committed and every line is drawn.
  const hideAfterRender = useRef<number | null>(null);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [importing, setImporting] = useState<{
    filename: string; result: api.ImportResult; file: File; handle?: Parameters<typeof addRecent>[1];
  } | null>(null);
  // The file the document is saved under (absent: untitled), and its content when last saved.
  const [docName, setDocName] = useState<string | undefined>(initial.name);
  const [savedHash, setSavedHash] = useState<number | undefined>(initial.savedHash);
  const saveHandle = useRef<SaveHandle | null>(null);
  // Search (⌘F): the query, and its signs when it reads as MdC (from the server).
  const [findOpen, setFindOpen] = useState(false);
  const [findTick, setFindTick] = useState(0);
  const [findText, setFindText] = useState('');
  // The signs of a query, with the query they are for (so a late reply never applies to a newer one).
  const [findSigns, setFindSigns] = useState({ text: '', signs: '' });
  const [findScope, setFindScope] = useState<SearchScope>('all');
  // Lines selected in the main window; font size changes apply to these (or to everything when empty).
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sidebarOpen, setSidebarOpen] = useState(loadSidebarOpen);
  const [pdfFontsize, setPdfFontsize] = useState(() => {
    try {
      return Number(localStorage.getItem(PDF_SIZE_KEY)) || DEFAULT_PDF_FONTSIZE;
    } catch {
      return DEFAULT_PDF_FONTSIZE;
    }
  });
  // The hieroglyph picker on the right: closed unless the user opened it.
  const [pickerOpen, setPickerOpen] = useState(() => {
    try {
      return localStorage.getItem(PICKER_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [hieroFont, setHieroFont] = useState<HieroFont>(loadHieroFont);
  // What SebaShem translates into, and whether it offers only readings of known words.
  const [language, setLanguage] = useState<LanguageChoice>(loadLanguage);
  const [knownWords, setKnownWords] = useState<boolean>(loadKnownWords);
  const [transliterator, setTransliterator] = useState<TransliteratorChoice>(loadTransliterator);
  const [aboutOpen, setAboutOpen] = useState(false);
  // Glyph font and orientation/direction controls: collapsed unless the user opened them.
  const [hieroOptionsOpen, setHieroOptionsOpen] = useState(() => {
    try {
      return localStorage.getItem(HIERO_OPTIONS_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const inputRef = useRef<HTMLInputElement>(null);
  // The current line's text in the main window, when it is Latin text edited in place.
  const textEditorRef = useRef<HTMLTextAreaElement>(null);
  const displayRef = useRef<HTMLDivElement>(null);
  const centerRef = useRef<HTMLElement>(null); // the scrolling main window
  const history = useUndoHistory();
  const controllers = useRef(new Map<string, AbortController>());

  const active = lines[Math.min(activeIndex, lines.length - 1)];

  // ------------------------------------------------------------ notices

  const notify = useCallback((notice: Omit<Notice, 'id'>) => {
    const id = Date.now() + Math.random();
    setNotices((ns) => [...ns, { ...notice, id }]);
    if (notice.kind === 'success') setTimeout(() => setNotices((ns) => ns.filter((n) => n.id !== id)), 4000);
  }, []);

  // ------------------------------------------------------------ rendering

  /** Applies a server result to a line, unless the line has changed since the request. */
  const applyResult = useCallback((id: string, source: string, result: RenderResult) => {
    setLines((ls) => ls.map((l) =>
      l.id === id && l.source === source && l.mode === 'hiero'
        ? withResult(l, result)
        : l));
  }, []);

  /** Interprets one hieroglyphic line on every keystroke; stale requests are aborted. */
  const renderOne = useCallback((id: string, source: string) => {
    controllers.current.get(id)?.abort();
    if (!source.trim()) {
      controllers.current.delete(id);
      setPending((p) => { const n = new Set(p); n.delete(id); return n; });
      applyResult(id, source, EMPTY_RESULT);
      return;
    }
    const controller = new AbortController();
    controllers.current.set(id, controller);
    setPending((p) => new Set(p).add(id));
    api.renderLine(source, controller.signal)
      .then((result) => applyResult(id, source, result))
      .catch((err: unknown) => {
        if ((err as Error).name !== 'AbortError') {
          applyResult(id, source, { ...EMPTY_RESULT, ok: false, error: 'Server unavailable' });
        }
      })
      .finally(() => {
        if (controllers.current.get(id) === controller) {
          controllers.current.delete(id);
          setPending((p) => { const n = new Set(p); n.delete(id); return n; });
        }
      });
  }, [applyResult]);

  /** Shows the spinner; returns its ticket. */
  const showLoading = useCallback((message: string) => {
    setLoading(message);
    return ++loadingTicket.current;
  }, []);

  /** Hides the spinner if it still belongs to `ticket`. */
  const hideLoading = useCallback((ticket: number) => {
    if (loadingTicket.current === ticket) setLoading(null);
  }, []);

  /**
   * Interprets many lines at once (after loading or importing a document). With `message`,
   * the loading spinner is shown until the lines have been drawn.
   */
  const renderMany = useCallback((targets: Line[], message?: string) => {
    const ticket = message ? showLoading(message) : null;
    const hiero = targets.filter((l) => l.mode === 'hiero' && l.source.trim());
    if (hiero.length === 0) {
      if (ticket !== null) hideLoading(ticket);
      return;
    }
    api.renderBatch(hiero.map((l) => l.source))
      .then((results) => {
        const byId = new Map(hiero.map((l, i) => [l.id, { source: l.source, result: results[i] }]));
        // One state update for all lines (one per line would re-render the document each time).
        setLines((ls) => ls.map((l) => {
          const r = byId.get(l.id);
          return r && l.source === r.source && l.mode === 'hiero'
            ? withResult(l, r.result)
            : l;
        }));
        // Only the current load may schedule hiding; a superseded load's results arriving
        // later must not overwrite the current load's pending ticket.
        if (ticket !== null && ticket === loadingTicket.current) hideAfterRender.current = ticket;
      })
      .catch(() => {
        notify({ kind: 'danger', title: 'Could not reach the rendering server' });
        if (ticket !== null) hideLoading(ticket);
      });
  }, [notify, showLoading, hideLoading]);

  useEffect(() => {
    const ticket = hideAfterRender.current;
    if (ticket === null) return;
    hideAfterRender.current = null;
    // Not cancelled when the lines change again (typing, a line's result arriving): the ticket
    // decides whether this spinner is still the current one.
    waitForHieroglyphs(() => displayRef.current).then(() => hideLoading(ticket));
  }, [lines, hideLoading]);

  useEffect(() => {
    renderMany(initial.lines, 'Loading document…');
  }, [initial, renderMany]);

  const contentJson = useMemo(() => JSON.stringify(toStored(lines, fontsize)), [lines, fontsize]);
  const hasContent = useMemo(() => lines.some((l) => l.source.trim()), [lines]);
  const unsaved = savedHash === undefined ? hasContent : contentHash(contentJson) !== savedHash;
  const shownName = docName ?? UNTITLED;

  useEffect(() => {
    document.title = `${unsaved ? '• ' : ''}${shownName} – Seba-Sesh`;
  }, [shownName, unsaved]);

  useEffect(() => {
    loadHandle(tabDocument.id).then((h) => { saveHandle.current ??= h; });
  }, []);

  useEffect(() => {
    if (!saveTabDocument(tabDocument.id, { ...toStored(lines, fontsize), name: docName, savedHash }) && !storageWarned.current) {
      storageWarned.current = true;
      notify({ kind: 'warning', title: 'Could not save to browser storage', details: [
        'The document is kept while this tab is open; export it to keep a copy.'] });
    }
  }, [lines, fontsize, docName, savedHash]);

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, String(sidebarOpen));
    } catch {
      // not essential
    }
  }, [sidebarOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(PICKER_KEY, String(pickerOpen));
    } catch {
      // not essential
    }
  }, [pickerOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(HIERO_FONT_KEY, hieroFont);
    } catch {
      // not essential
    }
  }, [hieroFont]);

  useEffect(() => {
    try {
      localStorage.setItem(LANGUAGE_KEY, language);
      localStorage.setItem(KNOWN_WORDS_KEY, String(knownWords));
      localStorage.setItem(TRANSLITERATOR_KEY, transliterator);
    } catch {
      // not essential
    }
  }, [language, knownWords, transliterator]);

  useEffect(() => {
    try {
      localStorage.setItem(HIERO_OPTIONS_KEY, String(hieroOptionsOpen));
    } catch {
      // not essential
    }
  }, [hieroOptionsOpen]);

  // ------------------------------------------------------------ position in the document

  // On a reload, return to the saved scroll position once the document has been drawn (line
  // heights are only final then: when the loading spinner goes). Otherwise start at the top.
  const initialScrollDone = useRef(false);
  useEffect(() => {
    if (initialScrollDone.current || loading) return;
    initialScrollDone.current = true;
    const target = savedView?.scrollTop ?? 0;
    document.fonts.ready.then(() => {
      if (centerRef.current) centerRef.current.scrollTop = target;
    });
  }, [loading]);

  // Remember the position (per tab, for reloads): on scrolling and when the current line changes.
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  const saveView = useCallback(() => {
    if (!initialScrollDone.current || !centerRef.current) return; // don't overwrite before restoring
    saveTabView(tabDocument.id, { scrollTop: centerRef.current.scrollTop, activeIndex: activeIndexRef.current });
  }, []);
  useEffect(() => {
    saveView();
  }, [activeIndex, saveView]);
  useEffect(() => {
    const el = centerRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(saveView, 150);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', saveView);
    return () => {
      clearTimeout(timer);
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', saveView);
    };
  }, [saveView]);

  /** A newly loaded document (New, Open → Replace) starts at its top. */
  const scrollToTop = () => {
    requestAnimationFrame(() => {
      if (centerRef.current) centerRef.current.scrollTop = 0;
    });
  };

  // ------------------------------------------------------------ selection

  /*
   * Text selected with the mouse (or shift-click) in the main window selects the lines it touches.
   * The selection is kept in state, so it survives the browser clearing its highlight when the
   * font-size control takes focus; it is cleared explicitly (click on a line, Esc, typing).
   */
  useEffect(() => {
    const onSelectionChange = () => {
      const box = displayRef.current;
      const sel = document.getSelection();
      if (!box || !sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!box.contains(range.commonAncestorContainer)) return;
      const ids = new Set(
        [...box.querySelectorAll<HTMLElement>('[data-line-id]')]
          .filter((el) => range.intersectsNode(el))
          .map((el) => el.dataset.lineId!),
      );
      setSelectedIds((prev) => (sameSet(prev, ids) ? prev : ids));
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, []);

  // Copying from the main window. A selection that includes hieroglyphic lines is copied as an
  // image: an SVG export of the selected lines (plus a PNG for applications without SVG), with
  // their text alongside, one line per line: the Unicode encoding for hieroglyphic lines, the
  // displayed text for the others. The text is set at once; the image follows when exported.
  // A selection of text lines only is left to the browser, so part of a sentence can be copied.
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const fontsizeRef = useRef(fontsize);
  fontsizeRef.current = fontsize;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  useEffect(() => {
    const box = displayRef.current;
    if (!box) return;
    const onCopy = (e: ClipboardEvent) => {
      const sel = document.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !e.clipboardData) return;
      const range = sel.getRangeAt(0);
      const ids = new Set([...box.querySelectorAll<HTMLElement>('[data-line-id]')]
        .filter((el) => range.intersectsNode(el)).map((el) => el.dataset.lineId!));
      const selected = linesRef.current.filter((l) => ids.has(l.id));
      if (!selected.some((l) => l.mode === 'hiero')) return;
      const text = selected.map(lineText).join('\n');
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
      rememberCopy(selected, text);
      copyLinesAsImage(selected, text, fontsizeRef.current, notifyRef.current);
    };
    box.addEventListener('copy', onCopy);
    return () => box.removeEventListener('copy', onCopy);
  }, []);

  /**
   * Copy button on a line: its text, which for hieroglyphic lines is their Unicode encoding.
   * With `asImage` (Shift-click), hieroglyphic lines are copied as image and text, like ⌘C.
   */
  const copyLine = (index: number, asImage = false) => {
    const line = lines[index];
    const text = lineText(line);
    if (asImage && line.mode === 'hiero' && line.rendered) {
      rememberCopy([line], text);
      copyLinesAsImage([line], text, fontsize, notify);
      return;
    }
    rememberCopy([line], text);
    navigator.clipboard?.writeText(text)
      .then(() => notify({ kind: 'success', title: line.mode === 'hiero' ? 'Copied line as Unicode' : 'Copied line text' }))
      .catch(() => notify({ kind: 'danger', title: 'Could not copy to the clipboard' }));
  };

  const clearSelection = () => {
    setSelectedIds((prev) => (prev.size ? new Set() : prev));
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && displayRef.current?.contains(sel.anchorNode)) sel.removeAllRanges();
  };

  const selectedLines = lines.filter((l) => selectedIds.has(l.id));

  /** Lines the font size control acts on: the selected ones, else the current line (like direction). */
  const fontsizeTargets = selectedLines.length > 0 ? selectedLines : [active];

  /** Size shown in the toolbar: the target lines' common size, or null if they differ. */
  const shownFontsize = (() => {
    const sizes = new Set(fontsizeTargets.map((l) => l.fontsize ?? fontsize));
    return sizes.size === 1 ? [...sizes][0] : null;
  })();

  // ------------------------------------------------------------ undo / redo

  const snapshot = (): Snapshot => ({ lines, fontsize, activeIndex });
  /** Records the current state as an undo step; call before applying an edit. */
  const recordEdit = (kind: EditKind, lineId?: string) => history.record(snapshot(), kind, lineId);

  const restore = (snap: Snapshot) => {
    // Re-interpret hieroglyphic lines whose text differs from what is on screen now,
    // since a request for the text being replaced may still have been in flight.
    const current = new Map(lines.map((l) => [l.id, l]));
    const changed = snap.lines.filter((l) => {
      const c = current.get(l.id);
      return !c || c.source !== l.source || c.mode !== l.mode;
    });
    clearSelection();
    setLines(snap.lines);
    setFontsize(snap.fontsize);
    setActiveIndex(Math.min(snap.activeIndex, snap.lines.length - 1));
    renderMany(changed);
    focusInput();
  };

  const undo = () => {
    const snap = history.undo(snapshot());
    if (snap) restore(snap);
  };

  const redo = () => {
    const snap = history.redo(snapshot());
    if (snap) restore(snap);
  };

  // Cmd/Ctrl+Z undoes, Cmd/Ctrl+Shift+Z or Ctrl+Y redoes, wherever the focus is
  // (this also replaces the input's native undo, which cannot follow React updates).
  const undoRedoRef = useRef({ undo, redo });
  undoRedoRef.current = { undo, redo };

  /**
   * Selects every line (⌘A), as a selection in the main window: font size and direction then
   * apply to all lines, and ⌘C copies them all. Esc (or a click on a line) goes back to editing.
   */
  const selectAllLines = () => {
    const box = displayRef.current;
    if (!box) return;
    setGlyphCursor(null);
    (document.activeElement as HTMLElement | null)?.blur();
    document.getSelection()?.selectAllChildren(box);
    setSelectedIds(new Set(linesRef.current.map((l) => l.id)));
  };
  const selectAllRef = useRef(selectAllLines);
  selectAllRef.current = selectAllLines;
  const leaveSelectAllRef = useRef(() => undefined as void);
  leaveSelectAllRef.current = () => {
    clearSelection();
    focusInput();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // After ⌘A the focus is on the page: Esc returns to the current line.
      if (e.key === 'Escape' && document.activeElement === document.body) {
        leaveSelectAllRef.current();
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === 'a' && !e.shiftKey) {
        // Select all lines, except while typing a search or a sign name.
        if ((e.target as HTMLElement | null)?.closest?.('.find-bar, .glyph-picker, .modal')) return;
        e.preventDefault();
        selectAllRef.current();
        return;
      }
      if (key === 'f' && !e.shiftKey) {
        // Search the document rather than the page.
        e.preventDefault();
        setFindOpen(true);
        setFindTick((t) => t + 1);
        return;
      }
      // In the search box, undo/redo edit the query (natively), not the document.
      if ((key === 'z' || key === 'y') && (e.target as HTMLElement | null)?.closest?.('.find-bar')) return;
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undoRedoRef.current.undo();
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.metaKey)) {
        e.preventDefault();
        undoRedoRef.current.redo();
      } else if (key === 's') {
        // Save (Shift: save as), rather than the browser saving the web page.
        e.preventDefault();
        saveRef.current(e.shiftKey);
      } else if (key === 'p' && !e.shiftKey) {
        // Print the document as typeset (the PDF), not the editor's window.
        e.preventDefault();
        printRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const changeFontsize = (size: number) => {
    if (size === shownFontsize) return;
    const ids = new Set(fontsizeTargets.map((l) => l.id));
    recordEdit('fontsize');
    setLines((ls) => ls.map((l) => (ids.has(l.id) ? { ...l, fontsize: size } : l)));
  };

  /** +/−: each target line moves one size step from its own size (keeps differences between lines). */
  const stepTargetsFontsize = (delta: number) => {
    const next = new Map(fontsizeTargets.map((l) => [l.id, stepFontsize(l.fontsize ?? fontsize, delta)]));
    if (fontsizeTargets.every((l) => next.get(l.id) === (l.fontsize ?? fontsize))) return; // at the limit
    recordEdit('fontsize');
    setLines((ls) => ls.map((l) => (next.has(l.id) ? { ...l, fontsize: next.get(l.id) } : l)));
  };

  // ------------------------------------------------------------ writing direction

  /** Hieroglyphic lines the direction buttons act on: the selected ones, else the current line. */
  const directionTargets = (selectedLines.length > 0 ? selectedLines : [active]).filter((l) => l.mode === 'hiero');

  const directionState = (() => {
    const dirs = directionTargets.map((l) => l.direction ?? 'hlr');
    const common = <T,>(values: T[]) => (values.length > 0 && values.every((v) => v === values[0]) ? values[0] : null);
    return {
      orientation: common(dirs.map(orientationOf)),
      flow: common(dirs.map(flowOf)),
      disabled: directionTargets.length === 0,
    };
  })();

  const changeDirection = (orientation?: Orientation, flow?: Flow) => {
    if (directionTargets.length === 0) return;
    const ids = new Set(directionTargets.map((l) => l.id));
    recordEdit('direction');
    setLines((ls) => ls.map((l) => {
      if (!ids.has(l.id)) return l;
      const current = l.direction ?? 'hlr';
      const next = makeDirection(orientation ?? orientationOf(current), flow ?? flowOf(current));
      return { ...l, direction: next === 'hlr' ? undefined : next };
    }));
    focusInput('keep');
  };

  // Where the mouse went down in the main window, to tell a click from a drag-selection.
  const mouseDownAt = useRef<{ x: number; y: number } | null>(null);

  const onLineClick = (index: number, e: React.MouseEvent) => {
    const down = mouseDownAt.current;
    const dragged = down !== null && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4;
    if (dragged || e.shiftKey || e.detail > 1) {
      return; // selecting text (drag, shift-click, double/triple-click), not choosing a line to edit
    }
    const line = lines[index];
    const id = line.id;
    if (e.metaKey || e.ctrlKey) {
      // Cmd/Ctrl-click adds or removes a line from the selection (starting from the current line).
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.size === 0 && index !== activeIndex) next.add(lines[activeIndex].id);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      return;
    }
    clearSelection();
    const content = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('.line-content');
    let glyph: GlyphCursor | null = null;
    let textCaret: number | null = null;
    if (line.mode === 'hiero' && content && pastEndOfGlyphs(content, line, e)) {
      // A click after the hieroglyphs puts the cursor after the last one.
      glyph = { lineId: id, kind: 'caret', at: line.renderedItems?.length ?? 0 };
    } else if (EDIT_IN_PLACE.has(line.mode) && content) {
      // A click in Latin text puts the caret where it was clicked.
      const text = content.querySelector<HTMLElement>('.text-line');
      textCaret = text ? textOffsetAt(text, e.clientX, e.clientY) : null;
    }
    if (index === activeIndex) {
      setGlyphCursor(glyph);
      if (glyph) holdGlyphFocus();
      else focusInput(textCaret ?? undefined);
      return;
    }
    pendingGlyphCursor.current = glyph;
    pendingTextCaret.current = textCaret;
    setActiveIndex(index);
  };

  // ------------------------------------------------------------ editing

  // Caret to restore in the input line once React has committed the next render
  // (a controlled input moves its caret to the end when its value is replaced).
  const pendingCaret = useRef<number | 'end' | 'keep' | null>(null);
  const [caretTick, setCaretTick] = useState(0);

  /** Focuses the input line, placing the caret at `caret`, at the end, or ('keep') where it was. */
  const focusInput = (caret?: number | 'keep') => {
    pendingCaret.current = caret ?? 'end';
    setCaretTick((t) => t + 1);
  };

  useLayoutEffect(() => {
    // A Latin line is edited where it is shown; other lines in the input bar.
    const el = textEditorRef.current ?? inputRef.current;
    if (!el || pendingCaret.current === null) return;
    const caret = pendingCaret.current;
    pendingCaret.current = null;
    el.focus();
    if (caret === 'keep') return; // an input keeps its selection while blurred
    const pos = caret === 'end' ? el.value.length : caret;
    el.setSelectionRange(pos, pos);
  }, [caretTick]);

  // Set by a click that also chooses where to edit (see onLineClick).
  const pendingGlyphCursor = useRef<GlyphCursor | null>(null);
  const pendingTextCaret = useRef<number | null>(null);

  useEffect(() => {
    const glyph = pendingGlyphCursor.current;
    const text = pendingTextCaret.current;
    pendingGlyphCursor.current = null;
    pendingTextCaret.current = null;
    setGlyphCursor(glyph);
    if (glyph) {
      holdGlyphFocus();
      return;
    }
    // Not while going through search results: typing continues in the search box.
    if (document.activeElement?.closest('.find-bar')) return;
    focusInput(text ?? undefined);
  }, [activeIndex]);

  const setSource = (value: string, kind: EditKind = 'type') => {
    const line = active;
    if (value === line.source) return;
    recordEdit(kind, line.id);
    clearSelection();
    setLines((ls) => ls.map((l) => (l.id === line.id ? { ...l, source: value } : l)));
    if (line.mode === 'hiero') renderOne(line.id, value);
  };

  const setMode = (mode: Mode) => {
    const line = active;
    if (mode === line.mode) return;
    recordEdit('mode', line.id);
    setLines((ls) => ls.map((l) =>
      l.id === line.id ? { ...l, mode, result: undefined, ...(mode === 'hiero' ? {} : { rendered: undefined, renderedParts: undefined, renderedItems: undefined }) } : l));
    if (mode === 'hiero') renderOne(line.id, line.source);
    focusInput();
  };

  const insertAtCaret = (text: string) => {
    const el = inputRef.current;
    const value = active.source;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    setSource(value.slice(0, start) + text + value.slice(end), 'insert');
    focusInput(start + text.length);
  };

  const newLineAfter = (index: number) => {
    // The new line continues the current line's type, size and direction.
    const { mode = 'hiero', fontsize: size, direction } = lines[index] ?? {};
    recordEdit('newline');
    setLines((ls) => [...ls.slice(0, index + 1), makeLine(mode, '', size, direction), ...ls.slice(index + 1)]);
    setActiveIndex(index + 1);
  };

  // ------------------------------------------------------------ SebaShem

  /** Lines waiting for SebaShem, and what for. */
  const [machineBusy, setMachineBusy] = useState<Map<string, MachineTask>>(() => new Map());
  // A busy mouse pointer while SebaShem is working on any line.
  useEffect(() => {
    document.body.classList.toggle('machine-busy', machineBusy.size > 0);
  }, [machineBusy]);
  useEffect(() => () => document.body.classList.remove('machine-busy'), []);
  /**
   * Puts SebaShem's first choice in new lines below line `id` (wherever it is by now), marked as
   * SebaShem's, and keeps all its choices on line `id` so they can be switched.
   */
  const addMachineLines = (id: string, choices: MachineChoices) => {
    const index = lines.findIndex((l) => l.id === id);
    const first = choices.options[0];
    if (index < 0 || !first?.length) return;
    recordEdit('newline');
    const { task, joint, languages } = choices;
    const lineLanguages = machineLanguages(task, languages);
    const made = machineModes(task, languages).map((mode, k) => ({
      ...makeLine(mode, first[k]),
      origin: { task, joint, text: first[k], ...(lineLanguages[k] && lineLanguages[k] !== 'english' ? { language: lineLanguages[k] } : {}) },
    }));
    setLines((ls) => {
      const at = ls.findIndex((l) => l.id === id);
      return [...ls.slice(0, at), { ...ls[at], choices }, ...made, ...ls.slice(at + 1)];
    });
    setActiveIndex((a) => (a > index ? a + made.length : a));
  };
  // The request finishes after later renders: use the latest state then.
  const addMachineLinesRef = useRef(addMachineLines);
  addMachineLinesRef.current = addMachineLines;

  /**
   * SebaShem on line `index`: 'transliterate' a hieroglyphic line, 'translate' a transliteration
   * line, or 'both': a hieroglyphic line's transliteration and translation, as two new lines.
   */
  const machineLine = (index: number, task: MachineTask) => {
    const line = lines[index];
    if (!line?.source.trim() || machineBusy.has(line.id)) return;
    if (line.mode !== (task === 'translate' ? 'translit' : 'hiero')) return;
    const busy = (on: boolean) => setMachineBusy((b) => {
      const next = new Map(b);
      if (on) next.set(line.id, task);
      else next.delete(line.id);
      return next;
    });
    busy(true);
    const source = line.source;
    const request: Promise<MachineChoices> = api.machine(task, source, { knownWords, languages: LANGUAGES_OF[language], transliterator })
      .then((r) => {
        if (r.warnings.length) notify({ kind: 'warning', title: 'SebaShem', details: r.warnings });
        const languages = r.languages.length && !(r.languages.length === 1 && r.languages[0] === 'english')
          ? { languages: r.languages } : {};
        return { task, joint: r.joint, source, index: 0, options: r.options, ...languages };
      });
    request
      .then((choices) => addMachineLinesRef.current(line.id, choices))
      .catch((err) => notify({
        kind: 'danger',
        title: task === 'transliterate' ? 'Could not transliterate the line' : 'Could not translate the line',
        details: [(err as Error).message],
      }))
      .finally(() => busy(false));
  };

  /** Puts SebaShem's choice `to` for line `index` in place of the lines it put below it. */
  const chooseMachine = (index: number, to: number) => {
    const next = switchChoice(lines, index, to);
    if (next === lines) return;
    recordEdit('choice');
    setLines(next);
  };

  const deleteLine = (index: number) => {
    if (lines.length <= 1) return;
    recordEdit('delete');
    controllers.current.get(lines[index].id)?.abort();
    setLines((ls) => ls.filter((_, i) => i !== index));
    setActiveIndex((a) => (a > index ? a - 1 : a === index ? Math.max(0, index - 1) : a));
  };

  const moveLine = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= lines.length) return;
    recordEdit('move');
    setLines((ls) => {
      const copy = [...ls];
      [copy[index], copy[target]] = [copy[target], copy[index]];
      return copy;
    });
    setActiveIndex((a) => (a === index ? target : a === target ? index : a));
  };

  /** Moves lines (by id, in their order) to before line `at` (an index in the lines as they are). */
  const moveLinesTo = (ids: string[], at: number) => {
    const moving = new Set(ids);
    const moved = lines.filter((l) => moving.has(l.id));
    if (!moved.length) return;
    const before = lines.slice(0, at).filter((l) => !moving.has(l.id)).length;
    const rest = lines.filter((l) => !moving.has(l.id));
    const next = [...rest.slice(0, before), ...moved, ...rest.slice(before)];
    if (next.every((l, i) => l === lines[i])) return;
    recordEdit('move');
    setLines(next);
    const activeId = lines[activeIndex].id;
    setActiveIndex(next.findIndex((l) => l.id === activeId));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    // In a wrapped Latin line edited in place, ↑/↓ move within its text until its first/last row.
    const el = e.currentTarget;
    if (el instanceof HTMLTextAreaElement && !e.shiftKey && el.selectionStart === el.selectionEnd
      && ((e.key === 'ArrowUp' && el.selectionStart > 0) || (e.key === 'ArrowDown' && el.selectionStart < el.value.length))) {
      const before = el.selectionStart;
      requestAnimationFrame(() => {
        // The caret did not move: it was on the first/last row, so go to the line before/after.
        if (el.selectionStart === before && el.isConnected) {
          const target = activeIndex + (e.key === 'ArrowUp' ? -1 : 1);
          if (target >= 0 && target < linesRef.current.length) setActiveIndex(target);
        }
      });
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      newLineAfter(activeIndex);
    } else if (e.key === 'Escape') {
      clearSelection();
    } else if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Shift+↑/↓ extends the line selection from the current line.
      e.preventDefault();
      const target = activeIndex + (e.key === 'ArrowUp' ? -1 : 1);
      if (target < 0 || target >= lines.length) return;
      setSelectedIds((prev) => new Set(prev).add(lines[activeIndex].id).add(lines[target].id));
      setActiveIndex(target);
    } else if (e.key === 'ArrowUp' && activeIndex > 0) {
      e.preventDefault();
      setActiveIndex(activeIndex - 1);
    } else if (e.key === 'ArrowDown' && activeIndex < lines.length - 1) {
      e.preventDefault();
      setActiveIndex(activeIndex + 1);
    } else if (e.key === 'Backspace' && active.source === '' && lines.length > 1) {
      e.preventDefault();
      deleteLine(activeIndex);
    }
  };

  // ------------------------------------------------------------ documents

  const storedDocument = (): StoredDocument => toStored(lines, fontsize);

  const onNew = () => {
    const hasContent = lines.some((l) => l.source.trim());
    if (hasContent && !window.confirm('Start a new document? (You can get the current one back with Undo.)')) return;
    recordEdit('new');
    controllers.current.forEach((c) => c.abort());
    controllers.current.clear();
    setPending(new Set());
    clearSelection();
    setLines([makeLine()]);
    setActiveIndex(0);
    scrollToTop();
    forgetFile(undefined);
  };

  /** The document is no longer the saved file: it starts over as `name` (absent: untitled). */
  const forgetFile = (name: string | undefined) => {
    setDocName(name);
    setSavedHash(undefined);
    saveHandle.current = null;
    storeHandle(tabDocument.id, null);
  };

  /**
   * Saves as JSesh .gly: the first time (or with `saveAs`) asks where, later writes over that
   * file. Without the File System Access API, downloads the file instead.
   */
  const onSave = async (saveAs = false) => {
    if (busy) return;
    const suggested = docName ?? saveNameFor(UNTITLED);
    const doc = storedDocument();
    const hash = contentHash(JSON.stringify(doc));
    let handle = saveAs ? null : saveHandle.current;
    try {
      // The dialog (or permission prompt) must open within the key press or click, before the export.
      if (CAN_SAVE_IN_PLACE) {
        if (handle && !(await mayWrite(handle))) handle = null;
        handle ??= await pickSaveFile(suggested);
        if (!handle) return; // cancelled
      }
      setBusy(true);
      const result = await api.exportDocument('gly', doc, stemOf(handle?.name ?? suggested));
      if (handle) {
        await writeFile(handle, result.blob);
        if (handle !== saveHandle.current) {
          saveHandle.current = handle;
          storeHandle(tabDocument.id, handle);
        }
      } else {
        download(result.blob, suggested);
      }
      const name = handle?.name ?? suggested;
      setDocName(name);
      setSavedHash(hash);
      if (result.warnings.length > 0) {
        notify({ kind: 'warning', title: `Saved ${name} with notes`, details: result.warnings });
      } else {
        notify({ kind: 'success', title: `Saved ${name}` });
      }
    } catch (err) {
      notify({ kind: 'danger', title: 'Could not save', details: [(err as Error).message] });
    } finally {
      setBusy(false);
    }
  };
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  const onImport = async (file: File, handle?: Parameters<typeof addRecent>[1]) => {
    setBusy(true);
    const ticket = showLoading(`Opening ${file.name}…`);
    try {
      const result = await api.importFile(file);
      if (result.lines.length === 0) {
        notify({ kind: 'warning', title: `No text found in ${file.name}`, details: result.warnings });
      } else {
        setImporting({ filename: file.name, result, file, handle });
      }
    } catch (err) {
      notify({ kind: 'danger', title: `Could not open ${file.name}`, details: [(err as Error).message] });
    } finally {
      hideLoading(ticket); // the import dialog takes over; drawing the lines shows the spinner again
      setBusy(false);
    }
  };

  const finishImport = (replace: boolean) => {
    if (!importing) return;
    const imported = importing.result.lines.map((l) => makeLine(l.mode, l.source, undefined, l.direction));
    const onlyEmpty = lines.length === 1 && !lines[0].source.trim();
    recordEdit('import');
    if (replace || onlyEmpty) {
      controllers.current.forEach((c) => c.abort());
      controllers.current.clear();
      setPending(new Set());
      clearSelection();
      setLines(imported);
      setActiveIndex(0);
      scrollToTop();
      forgetFile(saveNameFor(importing.filename));
    } else {
      setLines((ls) => [...ls, ...imported]);
      setActiveIndex(lines.length);
    }
    const count = imported.filter((l) => l.mode === 'hiero').length;
    renderMany(imported, `Rendering ${count.toLocaleString()} hieroglyphic line${count === 1 ? '' : 's'}…`);
    notify({ kind: 'success', title: `Opened ${importing.filename} (${imported.length} lines)` });
    addRecent(importing.file, importing.handle);
    setImporting(null);
  };

  const onOpenPicker = async () => {
    try {
      const picked = await pickOpenFile();
      if (picked) onImport(picked.file, picked.handle);
    } catch (err) {
      notify({ kind: 'danger', title: 'Could not open the file', details: [(err as Error).message] });
    }
  };

  const onOpenRecent = async (entry: RecentFile) => {
    const { file, fromCopy } = await reopenRecent(entry);
    if (fromCopy && entry.handle) {
      notify({ kind: 'warning', title: `Opened the copy of ${entry.name} from ${new Date(entry.opened).toLocaleString()}`,
        details: ['The file itself could not be read (moved, deleted, or permission refused).'] });
    }
    onImport(file, fromCopy ? undefined : entry.handle);
  };

  const onExport = async (format: ExportFormat, options: { text?: boolean } = {}) => {
    setBusy(true);
    try {
      const result = await api.exportDocument(format, storedDocument(), stemOf(shownName), {
        // SVG: signs as outlines (shown the same everywhere) unless text was asked for.
        outline: format === 'svg' && !options.text,
        pdfFontsize: format === 'pdf' ? pdfFontsize : undefined,
      });
      download(result.blob, result.filename);
      if (result.warnings.length > 0) {
        notify({ kind: 'warning', title: `Exported ${result.filename} with notes`, details: result.warnings });
      } else {
        notify({ kind: 'success', title: `Exported ${result.filename}` });
      }
    } catch (err) {
      notify({ kind: 'danger', title: 'Export failed', details: [(err as Error).message] });
    } finally {
      setBusy(false);
    }
  };

  const onPrint = async () => {
    setBusy(true);
    let warnings: string[] = [];
    try {
      const shown = await printPdf(async () => {
        const result = await api.exportDocument('pdf', storedDocument(), stemOf(shownName), { pdfFontsize });
        warnings = result.warnings;
        return result.blob;
      });
      if (warnings.length > 0) {
        notify({ kind: 'warning', title: 'Printing with notes', details: warnings });
      } else if (shown === 'tab') {
        notify({ kind: 'success', title: 'Opened the PDF in a new tab: print it from there' });
      }
    } catch (err) {
      notify({ kind: 'danger', title: 'Could not print', details: [(err as Error).message] });
    } finally {
      setBusy(false);
    }
  };
  const printRef = useRef(onPrint);
  printRef.current = onPrint;

  // ------------------------------------------------------------ glyph cut and paste

  // Groups selected (or a paste position) on the current line; while set, the focus is in a
  // hidden text box so that ⌘C/⌘X/⌘V arrive as clipboard events in every browser.
  const [glyphCursor, setGlyphCursor] = useState<GlyphCursor | null>(null);
  const glyphCursorRef = useRef(glyphCursor);
  glyphCursorRef.current = glyphCursor;
  const glyphClipboard = useRef<HTMLTextAreaElement>(null);
  const glyphBusy = useRef(false);

  const holdGlyphFocus = () => {
    const el = glyphClipboard.current;
    if (!el) return;
    el.value = ' '; // some browsers only send copy/cut events when something is selected
    el.focus({ preventScroll: true });
    el.select();
  };

  const onItemDown = (index: number, shift: boolean) => {
    const lineId = active.id;
    setGlyphCursor((c) => {
      if (!shift || c?.lineId !== lineId) return { lineId, kind: 'items', anchor: index, head: index };
      const anchor = c.kind === 'items' ? c.anchor : index >= c.at ? c.at : c.at - 1;
      return { lineId, kind: 'items', anchor: Math.max(0, anchor), head: index };
    });
    holdGlyphFocus();
  };
  const onItemEnter = (index: number) =>
    setGlyphCursor((c) => (c?.kind === 'items' ? { ...c, head: index } : c));
  const onGapDown = (at: number) => {
    setGlyphCursor({ lineId: active.id, kind: 'caret', at });
    holdGlyphFocus();
  };

  /**
   * Copies, cuts, deletes or pastes at the glyph cursor (on the server, which keeps the MdC as
   * typed where it can). Pasting over a selection replaces it. Resolves to the MdC taken, if any.
   */
  const glyphEdit = async (op: 'copy' | 'cut' | 'delete' | 'paste', text = ''): Promise<string> => {
    const c = glyphCursorRef.current;
    const line = c && linesRef.current.find((l) => l.id === c.lineId);
    if (!c || !line || glyphBusy.current) return '';
    const [from, to] = c.kind === 'items'
      ? [Math.min(c.anchor, c.head), Math.max(c.anchor, c.head) + 1] : [c.at, c.at];
    if (op !== 'paste' && from === to) return '';
    glyphBusy.current = true;
    try {
      let source = line.source;
      if (op === 'paste' && from < to) {
        const cut = await api.editLine(source, 'cut', from, to);
        if (!cut.ok) throw new Error(cut.error);
        source = cut.source;
      }
      const r = await api.editLine(source, op === 'delete' ? 'cut' : op, from, to, text);
      if (!r.ok) throw new Error(r.error);
      if (r.warnings.length) notify({ kind: 'warning', title: 'Glyphs edited with notes', details: r.warnings });
      if (op === 'copy') return r.mdc;
      // Apply unless the line changed meanwhile.
      if (linesRef.current.find((l) => l.id === line.id)?.source !== line.source) return r.mdc;
      recordEdit('insert', line.id);
      setLines((ls) => ls.map((l) => (l.id === line.id ? { ...l, source: r.source } : l)));
      renderOne(line.id, r.source);
      setGlyphCursor({ lineId: line.id, kind: 'caret', at: op === 'paste' ? from + r.count : from });
      return r.mdc;
    } catch (err) {
      notify({ kind: 'danger', title: `Could not ${op === 'delete' ? 'delete' : op} the glyphs`, details: [(err as Error).message] });
      return '';
    } finally {
      glyphBusy.current = false;
    }
  };

  /** Puts text that is still being produced on the clipboard (created within the key press). */
  const writeClipboardLater = (text: Promise<string>) => {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const blob = text.then((t) => new Blob([t], { type: 'text/plain' }));
      navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
        .catch(() => text.then((t) => (t ? navigator.clipboard.writeText(t) : undefined)).catch(() => undefined));
    } else {
      text.then((t) => (t ? navigator.clipboard?.writeText(t) : undefined)).catch(() => undefined);
    }
  };

  const onGlyphClipboard = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    if (e.type === 'paste') {
      const text = e.clipboardData.getData('text/plain');
      if (!text.trim()) noTextToPaste(e.clipboardData.types);
      else if (looksLikeJsesh(text, true)) {
        // One line pastes at the glyph cursor; more are added as lines.
        const copied = recallCopy(text);
        const single = copied ? copied.length === 1 && copied[0].mode === 'hiero'
          : !/[\r\n]/.test(text.trim()) && !/(^|-)\+[stlbi]|^\+\+/m.test(text);
        if (single) glyphEdit('paste', copied ? copied[0].source : text.trim().replace(/-?!+$/, ''));
        else pasteMdcBlock(text, null);
      } else glyphEdit('paste', text);
    } else {
      writeClipboardLater(glyphEdit(e.type === 'cut' ? 'cut' : 'copy'));
    }
  };

  const onGlyphKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const c = glyphCursorRef.current;
    if (!c) return;
    const count = active.renderedItems?.length ?? 0;
    const direction = active.direction ?? 'hlr';
    if (e.key === 'Escape') {
      e.preventDefault();
      setGlyphCursor(null);
      focusInput();
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      if (c.kind === 'items') {
        glyphEdit('delete');
      } else {
        // A caret deletes the group before it (Backspace) or after it (Delete).
        const index = e.key === 'Backspace' ? c.at - 1 : c.at;
        if (index < 0 || index >= count) return;
        glyphCursorRef.current = { lineId: c.lineId, kind: 'items', anchor: index, head: index };
        glyphEdit('delete');
      }
    } else if (e.key.startsWith('Arrow')) {
      // Moves the caret along the line: down a column, or along a row in its writing direction.
      const steps: Record<string, number> = direction.startsWith('v')
        ? { ArrowDown: 1, ArrowUp: -1 }
        : direction === 'hrl' ? { ArrowLeft: 1, ArrowRight: -1 } : { ArrowRight: 1, ArrowLeft: -1 };
      const forward = steps[e.key];
      if (forward === undefined) return;
      e.preventDefault();
      const pos = c.kind === 'caret' ? c.at + forward
        : forward > 0 ? Math.max(c.anchor, c.head) + 1 : Math.min(c.anchor, c.head);
      setGlyphCursor({ lineId: c.lineId, kind: 'caret', at: Math.max(0, Math.min(count, pos)) });
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      // Along a row, ↑/↓ go to the line before/after, as in the input bar.
      e.preventDefault();
      const target = activeIndex + (e.key === 'ArrowUp' ? -1 : 1);
      if (target < 0 || target >= lines.length) return;
      setGlyphCursor(null);
      setActiveIndex(target);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      setGlyphCursor(null);
      newLineAfter(activeIndex);
    } else if (!(e.metaKey || e.ctrlKey || e.altKey) && e.key.length === 1) {
      // Typing goes into the line's text where the glyph cursor is, and on in the input bar.
      e.preventDefault();
      typeAtGlyphCursor(e.key);
    }
  };

  // Keys typed while the place to type them is being looked up (they go in together).
  const typedAhead = useRef<string | null>(null);

  /** Types `key` into the current line's MdC where the glyph cursor is (after a selection). */
  const typeAtGlyphCursor = async (key: string) => {
    if (typedAhead.current !== null) {
      typedAhead.current += key;
      return;
    }
    const c = glyphCursorRef.current;
    const line = c && linesRef.current.find((l) => l.id === c.lineId);
    if (!c || !line) return;
    const at = c.kind === 'caret' ? c.at : Math.max(c.anchor, c.head) + 1;
    typedAhead.current = key;
    let offset = -1;
    try {
      offset = (await api.editLine(line.source, 'locate', at)).offset;
    } catch {
      // typed at the end instead
    }
    const typed = typedAhead.current ?? key;
    typedAhead.current = null;
    const current = linesRef.current.find((l) => l.id === line.id);
    if (!current || current.source !== line.source) return;
    if (offset < 0) offset = at === 0 ? 0 : line.source.trimEnd().replace(/-?!+$/, '').length;
    const value = line.source;
    const [pre, post] = typed === ' ' ? ['', ''] : separators(value.slice(0, offset), value.slice(offset));
    const source = value.slice(0, offset) + pre + typed + post + value.slice(offset);
    setGlyphCursor(null);
    recordEdit('type', line.id);
    clearSelection();
    setLines((ls) => ls.map((l) => (l.id === line.id ? { ...l, source } : l)));
    renderOne(line.id, source);
    focusInput(offset + pre.length + typed.length);
  };

  // ------------------------------------------------------------ hieroglyph picker

  /**
   * Puts a sign from the picker at the cursor: at the glyph cursor if there is one (replacing
   * selected groups), else at the caret of the input line, as MdC in an MdC line (with '-'
   * where needed) or as Unicode in a Unicode line. A non-hieroglyphic line gets a new
   * hieroglyphic line after it for the sign.
   */
  const insertSign = (sign: Sign) => {
    const code = sign.mdc ?? sign.char;
    const c = glyphCursorRef.current;
    if (c && c.lineId === active.id && active.mode === 'hiero') {
      glyphEdit('paste', code);
      return;
    }
    if (active.mode !== 'hiero') {
      const { fontsize: size, direction } = active;
      const line = makeLine('hiero', code, size, direction);
      recordEdit('newline');
      setLines((ls) => [...ls.slice(0, activeIndex + 1), line, ...ls.slice(activeIndex + 1)]);
      renderOne(line.id, code);
      setActiveIndex(activeIndex + 1);
      return;
    }
    const format = active.source.trim() ? active.result?.sourceFormat ?? 'mdc' : 'empty';
    if (format === 'unicode') {
      insertAtCaret(sign.char);
      return;
    }
    const el = inputRef.current;
    insertSigns(code, el?.selectionStart ?? active.source.length, el?.selectionEnd ?? active.source.length);
  };

  /** Puts MdC in the current hieroglyphic line in place of [start, end), with '-' where needed. */
  const insertSigns = (code: string, start: number, end: number, lineId = active.id) => {
    const line = linesRef.current.find((l) => l.id === lineId);
    if (!line) return;
    const value = line.source;
    const [pre, post] = separators(value.slice(0, start), value.slice(end));
    const source = value.slice(0, start) + pre + code + post + value.slice(end);
    if (line.id === active.id) {
      setSource(source, 'insert');
    } else {
      recordEdit('insert', line.id);
      setLines((ls) => ls.map((l) => (l.id === line.id ? { ...l, source } : l)));
      renderOne(line.id, source);
    }
    focusInput(start + pre.length + code.length);
  };

  // ------------------------------------------------------------ pasting (JSesh)

  /**
   * Pastes MdC copied from JSesh (or any MdC text): text of one hieroglyphic line goes in at the
   * caret; several lines (or text lines, +s...) are read like a .gly file and added after the
   * current line. Resolves to whether the text was taken.
   */
  const pasteMdcBlock = async (text: string, caret: { start: number; end: number } | null) => {
    try {
      const copied = recallCopy(text);
      // Lines copied from the editor come back as they were; other text is read as a file:
      // Unicode if it has hieroglyphs in it (as copied from here or elsewhere), else MdC (JSesh).
      const unicode = /[\u{13000}-\u{143FF}]/u.test(text);
      const result = copied ? { lines: copied, warnings: [] as string[] }
        : await api.importFile(new File([text], unicode ? 'clipboard.txt' : 'clipboard.gly'), unicode ? 'unicode' : 'mdc');
      const imported = result.lines;
      // Read text ends with blank lines that were only its line breaks (lines copied here are kept as they were).
      while (!copied && imported.length > 1 && !imported[imported.length - 1].source.trim()) imported.pop();
      if (!imported.length) return;
      const current = linesRef.current[activeIndexRef.current];
      if (imported.length === 1 && imported[0].mode === 'hiero' && current.mode === 'hiero' && caret) {
        insertSigns(imported[0].source, caret.start, caret.end, current.id);
        return;
      }
      const added = imported.map((l) => makeLine(l.mode, l.source,
        (l as CopiedLine).fontsize ?? current.fontsize, l.direction ?? current.direction));
      const index = linesRef.current.indexOf(current);
      const replace = !current.source.trim();
      recordEdit('insert');
      setLines((ls) => [...ls.slice(0, replace ? index : index + 1), ...added, ...ls.slice(index + 1)]);
      setActiveIndex((replace ? index : index + 1) + added.length - 1);
      renderMany(added);
      notify({ kind: 'success', title: `Pasted ${added.length} line${added.length === 1 ? '' : 's'}`,
        details: result.warnings.length ? result.warnings.slice(0, 5) : undefined });
    } catch (err) {
      notify({ kind: 'danger', title: 'Could not paste', details: [(err as Error).message] });
    }
  };

  /** Whether pasted text is MdC to read line by line: JSesh line ends (-!), text lines (+s), or several lines. */
  const looksLikeJsesh = (text: string, intoHiero: boolean) => {
    const t = text.trim();
    // Copied here: lines to restore, unless it is one text line (then it is just text).
    const copied = recallCopy(text);
    if (copied) return copied.length > 1 || copied[0]?.mode === 'hiero';
    // Several lines with hieroglyphs: lines to add, whatever line is being edited.
    if (/[\r\n]/.test(t) && /[\u{13000}-\u{143FF}]/u.test(t)) return true;
    if (/(^|-)\+[stlbi]|^\+\+/m.test(t)) return true;
    return intoHiero && (/[\r\n]/.test(t) || /(^|-)!$/.test(t));
  };

  /** The clipboard had no text (JSesh copies only pictures unless told to copy text too). */
  const noTextToPaste = (types: readonly string[]) => {
    if (!types.length) return;
    notify({ kind: 'warning', title: 'Nothing to paste as text: the clipboard holds a picture',
      details: ['To paste from JSesh, have it copy text too: in JSesh\'s Preferences, among the clipboard formats, tick “plain text”, then copy again.'] });
  };

  /** Paste into the input bar or a Latin line edited in place. */
  const onTextPaste = (e: React.ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text) {
      if (!e.clipboardData.types.length || e.clipboardData.types.includes('text/plain')) return;
      e.preventDefault();
      noTextToPaste(e.clipboardData.types);
      return;
    }
    if (!looksLikeJsesh(text, active.mode === 'hiero')) return;
    e.preventDefault();
    const el = e.currentTarget;
    pasteMdcBlock(text, { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length });
  };

  /** Gives the focus back to where it was before using the picker's category list. */
  const pickerDone = () => {
    if (glyphCursorRef.current) holdGlyphFocus();
    else focusInput('keep');
  };

  // ------------------------------------------------------------ search

  // The query read as MdC (or Unicode): its signs, unless it is not valid MdC or names unknown signs.
  useEffect(() => {
    const text = findText.trim();
    if (!findOpen || !text) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.renderLine(text, controller.signal)
        .then((r) => setFindSigns({ text, signs: r.ok && !r.warnings.some((w) => w.startsWith('Unknown sign code'))
          ? signsOf(r.unicode) : '' }))
        .catch(() => undefined);
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [findText, findOpen]);

  const findQuery = useMemo(() => {
    const text = findText.trim();
    return { text, signs: findSigns.text === text ? findSigns.signs : '', scope: findScope };
  }, [findText, findSigns, findScope]);
  const matchIndexes = useMemo(() => (findOpen
    ? lines.flatMap((l, i) => (lineMatches(l, findQuery) ? [i] : []))
    : []), [lines, findQuery, findOpen]);
  const matchIds = useMemo(() => new Set(matchIndexes.map((i) => lines[i].id)), [matchIndexes, lines]);
  const currentMatch = matchIndexes.indexOf(activeIndex);

  /** Goes to the next (+1) or previous (-1) matching line after/before the current line, wrapping. */
  const stepMatch = (delta: number) => {
    if (!matchIndexes.length) return;
    const next = delta > 0
      ? matchIndexes.find((i) => i > activeIndex) ?? matchIndexes[0]
      : [...matchIndexes].reverse().find((i) => i < activeIndex) ?? matchIndexes[matchIndexes.length - 1];
    clearSelection();
    setActiveIndex(next);
  };

  // While typing a query, go to the first match from the current line on (as browsers do).
  const stepRef = useRef(stepMatch);
  stepRef.current = stepMatch;
  useEffect(() => {
    if (!findOpen || !findQuery.text) return;
    if (!matchIndexes.includes(activeIndexRef.current)) stepRef.current(1);
  }, [findQuery, findOpen]); // not on every edit of the lines

  const closeFind = () => {
    setFindOpen(false);
    focusInput();
  };

  // ------------------------------------------------------------ layout

  return (
    <div className="app-shell">
      <nav className="navbar navbar-dark seba-navbar">
        <div className="container-fluid">
          <div className="navbar-home d-flex align-items-center">
            <span className="nav-home-btn" aria-hidden="true">{'\u{13080}'}</span>
            <span className="navbar-brand ms-2">
              <span className="brand-full">Seba-Sesh Hieroglyphic Editor</span>
              <span className="brand-short">Seba-Sesh</span>
            </span>
          </div>
          <div className="doc-name" title={docName
            ? `${docName}${unsaved ? ' (unsaved changes)' : ''}`
            : 'Not saved yet'}>
            <i className="fa-regular fa-file-lines me-2" aria-hidden="true" />
            <span className="doc-name-text">{shownName}</span>
            {unsaved && <span className="doc-unsaved" aria-label="unsaved changes">•</span>}
          </div>
          <div className="navbar-links">
            <a className="nav-link" href="https://sebaseba.marshbot.com" target="_blank" rel="noopener noreferrer"
              title="Seba-Seba Egyptian Dictionary (opens in a new tab)" aria-label="Dictionary">
              <i className="fa-solid fa-book me-1" /><span className="nav-label">Dictionary</span>
            </a>
            <button type="button" className="nav-link" onClick={() => setAboutOpen(true)} title="About Seba-Sesh" aria-label="About">
              <i className="fa-solid fa-circle-info me-1" /><span className="nav-label">About</span>
            </button>
          </div>
        </div>
      </nav>

      <Toolbar
        mode={active.mode}
        fontsize={shownFontsize}
        selectionCount={selectedLines.length}
        canUndo={history.canUndo}
        canRedo={history.canRedo}
        direction={directionState}
        hieroFont={hieroFont}
        hieroOptionsOpen={hieroOptionsOpen}
        onToggleHieroOptions={() => setHieroOptionsOpen((o) => !o)}
        onHieroFont={(f) => {
          setHieroFont(f);
          const family = HIERO_FONTS.find((x) => x.value === f)?.family;
          if (family) {
            // An Omni font is a 5-6 MB download: show the spinner until it has arrived.
            const ticket = showLoading('Loading font…');
            document.fonts.load(`32px '${family}'`, '\u{13000}')
              .catch(() => notify({ kind: 'danger', title: `Could not load ${family}` }))
              .finally(() => hideLoading(ticket));
          }
          focusInput('keep');
        }}
        onDirection={(o, f) => changeDirection(o, f)}
        language={language}
        onLanguage={(l) => { setLanguage(l); focusInput('keep'); }}
        knownWords={knownWords}
        onToggleKnownWords={() => { setKnownWords((k) => !k); focusInput('keep'); }}
        transliterator={transliterator}
        onTransliterator={(t) => { setTransliterator(t); focusInput('keep'); }}
        busy={busy}
        onMode={setMode}
        onFontsize={(s) => { changeFontsize(s); focusInput('keep'); }}
        onFontsizeStep={(d) => { stepTargetsFontsize(d); focusInput('keep'); }}
        onClearSelection={() => { clearSelection(); focusInput(); }}
        onUndo={undo}
        onRedo={redo}
        onNew={onNew}
        onImport={onImport}
        onExport={onExport}
        pdfFontsize={pdfFontsize}
        onPdfFontsize={(size) => {
          setPdfFontsize(size);
          try {
            localStorage.setItem(PDF_SIZE_KEY, String(size));
          } catch {
            // not essential
          }
        }}
        onPrint={onPrint}
        onSave={() => onSave(false)}
        onOpenPicker={onOpenPicker}
        onOpenRecent={onOpenRecent}
      />

      <div className="editor-main">
        <div className="drawer">
          {sidebarOpen && <Sidebar disabled={active.mode !== 'hiero'} onInsert={insertAtCaret} />}
          {/* Tab on the drawer's edge that opens/closes the control-character panel. */}
          <button type="button" className="drawer-handle" onMouseDown={(e) => e.preventDefault()}
            onClick={() => setSidebarOpen((o) => !o)} aria-expanded={sidebarOpen}
            title={sidebarOpen ? 'Hide control characters panel' : 'Show control characters panel'}
            aria-label={sidebarOpen ? 'Hide control characters panel' : 'Show control characters panel'}>
            <i className={`fa-solid ${sidebarOpen ? 'fa-angles-left' : 'fa-angles-right'}`} />
          </button>
        </div>
        <div className="editor-center-wrap">
          <main ref={centerRef} className="editor-center" onMouseDown={(e) => { mouseDownAt.current = { x: e.clientX, y: e.clientY }; }}>
            <DisplayBox
              ref={displayRef}
              lines={lines}
              activeIndex={activeIndex}
              selectedIds={selectedIds}
              fontsize={fontsize}
              hieroFont={hieroFont}
              onLineClick={onLineClick}
              onMove={moveLine}
              onDelete={deleteLine}
              onCopy={copyLine}
              onMachine={machineLine}
              onChoice={chooseMachine}
              machineBusy={machineBusy}
              matchIds={matchIds}
              highlight={findOpen && findScope !== 'hiero' ? findQuery.text : ''}
              glyphCursor={glyphCursor}
              onItemDown={onItemDown}
              onItemEnter={onItemEnter}
              onGapDown={onGapDown}
              onReorder={moveLinesTo}
              textEditorRef={textEditorRef}
              onTextChange={setSource}
              onTextKeyDown={onKeyDown}
              onTextPaste={onTextPaste}
            />
            <textarea ref={glyphClipboard} className="glyph-clipboard" aria-hidden="true" tabIndex={-1}
              onCopy={onGlyphClipboard} onCut={onGlyphClipboard} onPaste={onGlyphClipboard} onKeyDown={onGlyphKey}
              onChange={() => undefined}
              onBlur={(e) => {
                // The picker's category list takes the focus for a moment and gives it back.
                if ((e.relatedTarget as Element | null)?.closest('.glyph-picker')) return;
                if (document.hasFocus()) setGlyphCursor(null);
              }} />
          </main>
          {findOpen && (
            <FindBar text={findText} scope={findScope} count={matchIndexes.length} current={currentMatch}
              focusTick={findTick} onText={setFindText} onScope={setFindScope} onStep={stepMatch} onClose={closeFind} />
          )}
          {loading && <LoadingOverlay message={loading} />}
        </div>
        <div className="drawer drawer-right">
          {/* Tab on the drawer's edge that opens/closes the hieroglyph picker. */}
          <button type="button" className="drawer-handle" onMouseDown={(e) => e.preventDefault()}
            onClick={() => setPickerOpen((o) => !o)} aria-expanded={pickerOpen}
            title={pickerOpen ? 'Hide hieroglyph picker' : 'Show hieroglyph picker'}
            aria-label={pickerOpen ? 'Hide hieroglyph picker' : 'Show hieroglyph picker'}>
            <i className={`fa-solid ${pickerOpen ? 'fa-angles-right' : 'fa-angles-left'}`} />
          </button>
          {pickerOpen && <GlyphPicker onInsert={insertSign} onDone={pickerDone} />}
        </div>
      </div>

      <InputBar
        ref={inputRef}
        line={active}
        lineNumber={activeIndex + 1}
        pending={pending.has(active.id)}
        onChange={setSource}
        onKeyDown={onKeyDown}
        // Highlighting text in the input line selects that line, so font size (and
        // direction) changes apply to it rather than to the whole document.
        onSelectText={() => setSelectedIds((prev) =>
          prev.size === 1 && prev.has(active.id) ? prev : new Set([active.id]))}
        onCommit={() => newLineAfter(activeIndex)}
        onPaste={onTextPaste}
      />

      <Notices notices={notices} onDismiss={(id) => setNotices((ns) => ns.filter((n) => n.id !== id))} />

      {aboutOpen && <AboutDialog onClose={() => { setAboutOpen(false); focusInput('keep'); }} />}

      {importing && (
        <ImportDialog
          filename={importing.filename}
          result={importing.result}
          onReplace={() => finishImport(true)}
          onAppend={() => finishImport(false)}
          onCancel={() => setImporting(null)}
        />
      )}
    </div>
  );
}
