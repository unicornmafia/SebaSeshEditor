// What SebaShem made, and switching between its choices.
//
// A SebaShem button puts lines directly below the line it was pressed on: a transliteration,
// a translation per chosen language (English, German or both), or the transliteration and the
// translations. That line keeps SebaShem's choices (Line.choices), and each
// new line is marked as SebaShem's (Line.origin). The choices can be switched while the new
// lines are still directly below, in order, unedited, and the line they came from is unchanged.

import { LANGUAGE_NAMES, type Language, type Line, type MachineChoices, type MachineOrigin, type MachineTask, type Mode } from './types';

/** Most lines a task puts below its line: a transliteration and two translations. */
const MAX_MADE = 3;

/** The kinds of the lines a task puts below its line, in order: a transliteration, then a line per language. */
export function machineModes(task: MachineTask, languages: Language[] = ['english']): Mode[] {
  const translations: Mode[] = languages.map(() => 'latin');
  return task === 'both' ? ['translit', ...translations] : task === 'transliterate' ? ['translit'] : translations;
}

/** The language of each line a task puts below its line (undefined for a transliteration). */
export function machineLanguages(task: MachineTask, languages: Language[] = ['english']): (Language | undefined)[] {
  return task === 'both' ? [undefined, ...languages] : task === 'transliterate' ? [undefined] : languages;
}

/** True if the lines SebaShem put below line `index` are still there, in order and unedited, and line `index` is unchanged. */
function intact(lines: Line[], index: number): boolean {
  const line = lines[index];
  const choices = line?.choices;
  if (!choices || line.source !== choices.source) return false;
  const modes = machineModes(choices.task, choices.languages);
  return choices.options[choices.index].every((text, k) => {
    const made = lines[index + 1 + k];
    return made?.origin !== undefined && made.mode === modes[k] && made.source === text;
  });
}

/** True if the choices on line `index` can still replace the lines below it. */
export function choicesLive(lines: Line[], index: number): boolean {
  return (lines[index]?.choices?.options.length ?? 0) > 1 && intact(lines, index);
}

/**
 * True if line `index` is a line SebaShem made that is still as it made it: unedited, directly
 * below the line it came from, which is unchanged. Only then is it shown as SebaShem's.
 */
export function machineLive(lines: Line[], index: number): boolean {
  if (!lines[index]?.origin) return false;
  for (let k = 0; k < MAX_MADE; k++) {
    const from = index - 1 - k;
    const choices = lines[from]?.choices;
    if (choices && k < machineModes(choices.task, choices.languages).length && intact(lines, from)) return true;
  }
  return false;
}

/** The lines with choice `to` of line `index` in place of the lines below it (unchanged if it cannot be). */
export function switchChoice(lines: Line[], index: number, to: number): Line[] {
  const choices = lines[index]?.choices;
  if (!choices || !choicesLive(lines, index) || to < 0 || to >= choices.options.length || to === choices.index) {
    return lines;
  }
  const texts = choices.options[to];
  return lines.map((l, i) => {
    if (i === index) return { ...l, choices: { ...choices, index: to } };
    const k = i - index - 1;
    if (k < 0 || k >= texts.length) return l;
    return { ...l, source: texts[k], origin: { ...(l.origin as MachineOrigin), text: texts[k] } };
  });
}

/** The hover text on a line SebaShem made: "Joint translated", "Transliterated" or "Translated", and a German line's language. */
export function originTitle(line: Line): string {
  if (!line.origin) return '';
  const language = line.origin.language === 'german' ? ` (${LANGUAGE_NAMES.german})` : '';
  if (line.origin.joint) return `Joint translated${language}`;
  return line.mode === 'translit' ? 'Transliterated' : `Translated${language}`;
}

/** What the choices on a line are called, for the arrows' tooltips. */
export function choiceNoun(choices: MachineChoices): string {
  const translations = (choices.languages?.length ?? 1) > 1 ? 'translations' : 'translation';
  return choices.task === 'both' ? `transliteration and ${translations}`
    : choices.task === 'transliterate' ? 'transliteration' : translations;
}
