// What SebaShem made, and switching between its choices.
//
// A SebaShem button puts one line (a transliteration or a translation) or two (both) directly
// below the line it was pressed on. That line keeps SebaShem's choices (Line.choices), and each
// new line is marked as SebaShem's (Line.origin). The choices can be switched while the new
// lines are still directly below, in order, unedited, and the line they came from is unchanged.

import type { Line, MachineChoices, MachineOrigin, MachineTask, Mode } from './types';

/** The kinds of the lines a task puts below its line, in order. */
export function machineModes(task: MachineTask): Mode[] {
  return task === 'both' ? ['translit', 'latin'] : task === 'transliterate' ? ['translit'] : ['latin'];
}

/** True if the lines SebaShem put below line `index` are still there, in order and unedited, and line `index` is unchanged. */
function intact(lines: Line[], index: number): boolean {
  const line = lines[index];
  const choices = line?.choices;
  if (!choices || line.source !== choices.source) return false;
  const modes = machineModes(choices.task);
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
  for (let k = 0; k < 2; k++) {
    const from = index - 1 - k;
    const choices = lines[from]?.choices;
    if (choices && k < machineModes(choices.task).length && intact(lines, from)) return true;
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

/** The hover text on a line SebaShem made: "Joint translated", "Transliterated" or "Translated". */
export function originTitle(line: Line): string {
  if (!line.origin) return '';
  if (line.origin.joint) return 'Joint translated';
  return line.mode === 'translit' ? 'Transliterated' : 'Translated';
}

/** What the choices on a line are called, for the arrows' tooltips. */
export function choiceNoun(choices: MachineChoices): string {
  return choices.task === 'both' ? 'transliteration and translation'
    : choices.task === 'transliterate' ? 'transliteration' : 'translation';
}
