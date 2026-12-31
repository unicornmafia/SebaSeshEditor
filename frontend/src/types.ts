export type Mode = 'hiero' | 'translit' | 'latin' | 'bold' | 'italic';

/** A language SebaShem translates into. */
export type Language = 'english' | 'german';
/** The translation languages chosen in the toolbar. */
export type LanguageChoice = 'english' | 'german' | 'both';
/** SebaShem's transliterator: fast, or accurate (better readings, several times slower). */
export type TransliteratorChoice = 'fast' | 'accurate';
export const LANGUAGES_OF: Record<LanguageChoice, Language[]> = {
  english: ['english'], german: ['german'], both: ['english', 'german'],
};
export const LANGUAGE_NAMES: Record<Language, string> = { english: 'English', german: 'German' };

/** What SebaShem does with a line: transliterate (hieroglyphs), translate (a transliteration), or both (hieroglyphs). */
export type MachineTask = 'transliterate' | 'translate' | 'both';

/**
 * How SebaShem made a line: what it was asked to do, whether the transliteration and translation
 * were chosen together (/v1/pipeline/joint), and the text it gave, so an edit shows.
 */
export interface MachineOrigin {
  task: MachineTask;
  joint: boolean;
  text: string;
  /** A translation's language (undefined: English, or a transliteration). */
  language?: Language;
}

/**
 * SebaShem's choices for the lines it put directly below a line: each option holds the texts of
 * those lines in order (a transliteration, a translation, or both), best first; `index` is the
 * one showing. They can be switched only while those lines are still directly below, unedited,
 * and this line still has the text they were made from (`source`); see machine.ts.
 */
export interface MachineChoices {
  task: MachineTask;
  joint: boolean;
  source: string;
  options: string[][];
  index: number;
  /** The translations' languages, in the order of their lines (undefined: English only). */
  languages?: Language[];
}

/** Writing direction of a hieroglyphic line: h(orizontal)/v(ertical) + lr/rl. Default 'hlr'. */
export type Direction = 'hlr' | 'hrl' | 'vlr' | 'vrl';
export type Orientation = 'h' | 'v';
export type Flow = 'lr' | 'rl';

export const orientationOf = (d: Direction): Orientation => d[0] as Orientation;
export const flowOf = (d: Direction): Flow => d.slice(1) as Flow;
export const makeDirection = (o: Orientation, f: Flow): Direction => `${o}${f}` as Direction;

/** `icon` is a Font Awesome class; `glyph`, when given, is shown as text instead. */
export const MODES: { mode: Mode; label: string; short: string; icon: string; glyph?: string }[] = [
  { mode: 'hiero', label: 'Hieroglyphs', short: 'Glyphs', icon: 'fa-solid fa-ankh' },
  // ṯ: the transliteration of MdC 'T'
  { mode: 'translit', label: 'Transliteration', short: 'Translit', icon: '', glyph: '\u1E6F' },
  { mode: 'latin', label: 'Latin', short: 'Latin', icon: 'fa-solid fa-font' },
  { mode: 'bold', label: 'Bold', short: 'Bold', icon: 'fa-solid fa-bold' },
  { mode: 'italic', label: 'Italic', short: 'Italic', icon: 'fa-solid fa-italic' },
];

/** Piece of a line with JSesh line references (|B237): hieroglyphs or a reference label. */
export interface RenderPart {
  unicode: string | null;
  ref: string | null;
}

/** Result of interpreting a hieroglyphic line on the server (hieropy). */
export interface RenderResult {
  ok: boolean;
  error: string;
  warnings: string[];
  /** The hieroglyphs, without any line references. */
  unicode: string;
  sourceFormat: 'empty' | 'mdc' | 'unicode' | 'hybrid';
  /** Only for lines with line references: hieroglyphs and references in order. */
  parts?: RenderPart[];
  /** The line's top-level groups and references one by one (what can be selected and cut). */
  items?: RenderPart[];
}

export interface Line {
  id: string;
  mode: Mode;
  source: string;
  /** Per-line font size; undefined means the document's size. */
  fontsize?: number;
  /** Writing direction of a hieroglyphic line; undefined means 'hlr'. */
  direction?: Direction;
  /** Set when SebaShem made the line. */
  origin?: MachineOrigin;
  /** SebaShem's other choices for the lines it put below this one. */
  choices?: MachineChoices;
  /** Latest server result for `source` (hieroglyphic lines only). */
  result?: RenderResult;
  /** Unicode of the last source that could be rendered; what the display box shows. */
  rendered?: string;
  /** Parts of that source, when it has line references. */
  renderedParts?: RenderPart[];
  /** Its groups and references one by one. */
  renderedItems?: RenderPart[];
}

/**
 * Where the user is among the glyphs of the current line: a selection of items (from `anchor`
 * to `head`, both included) or a caret before item `at` (to paste at).
 */
export type GlyphCursor =
  | { lineId: string; kind: 'items'; anchor: number; head: number }
  | { lineId: string; kind: 'caret'; at: number };

export interface StoredDocument {
  fontsize: number;
  lines: {
    mode: Mode; source: string; fontsize?: number; direction?: Direction;
    origin?: MachineOrigin; choices?: MachineChoices;
  }[];
  /** File name the document is saved (or will be saved) under; absent for an untitled document. */
  name?: string;
  /** Hash of the content when last saved to a file (see files.ts), to show unsaved changes. */
  savedHash?: number;
}

/**
 * Font used to show hieroglyphs in the main window. 'newgardiner' is laid out by HieroJax;
 * the NewGardinerOmni builds lay out groups themselves via OpenType (liga/mark/vert), and the
 * browser's text engine does the shaping. Exports always use hieropy with NewGardiner.
 */
export type HieroFont = 'newgardiner' | 'omni2d3' | 'omni2d4' | 'omni3' | 'omni4';

// In Chrome the 2-digit Omni builds render complex groups correctly; the 3-digit builds
// overwhelm the browser's shaper (complex groups collapse; Omni 4 even simple ones).
export const HIERO_FONTS: { value: HieroFont; label: string; family?: string }[] = [
  { value: 'newgardiner', label: 'NewGardiner (HieroJax)' },
  { value: 'omni2d3', label: 'Omni 2d3', family: 'SebaOmni2d3' },
  { value: 'omni2d4', label: 'Omni 2d4', family: 'SebaOmni2d4' },
  { value: 'omni3', label: 'Omni 3 (unreliable)', family: 'SebaOmni3' },
  { value: 'omni4', label: 'Omni 4 (unreliable)', family: 'SebaOmni4' },
];

export type ExportFormat = 'gly' | 'mdc' | 'res' | 'unicode' | 'pdf' | 'svg';
export type ImportFormat = 'gly' | 'mdc' | 'res' | 'unicode';
