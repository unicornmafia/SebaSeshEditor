"""Client for SebaShem, the machine transliteration and translation service.

SebaShem turns MdC into a transliteration (/v1/transliterate), a transliteration into
English (/v1/translate), and MdC into both at once (/v1/pipeline/joint, which chooses the
transliteration and its translation together; /v1/pipeline on a SebaShem without it). The editor asks for one line at a time; SebaShem may divide a line
into several segments (at '!'), whose results are joined again. Line references (|B276) are
passed along: SebaShem echoes them in place in its output.

Each answer comes with up to ALTERNATIVES other readings or translations, best first (the
first is the answer itself), so the editor can offer them in its place. A SebaShem that
cannot give alternatives gives only the answer.

The service's address is SEBASHEM_URL (default http://localhost:8000).
"""

import json
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass, field

from hieropy import uninames

from . import hiero, signs
from .documents import Line, join_suffixes, line_to_mdc
from .translit import unicode_to_ascii

TIMEOUT = 120
# Alternatives asked for: SebaShem's ten best.
ALTERNATIVES = 10


class SebaShemError(Exception):
    def __init__(self, message: str, status: int = 502, upstream: int | None = None):
        super().__init__(message)
        self.status = status
        self.upstream = upstream  # SebaShem's own HTTP status, if it answered


def base_url() -> str:
    return os.environ.get('SEBASHEM_URL', 'http://localhost:8000').rstrip('/')


def _post(path: str, text: str, **options) -> dict:
    req = urllib.request.Request(base_url() + path, data=json.dumps({'text': text, **options}).encode(),
                                 headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as err:
        try:
            detail = json.load(err).get('detail')
        except Exception:
            detail = None
        if not isinstance(detail, str):
            detail = f'error {err.code}'
        # Its 422 (nothing to translate) is the caller's problem, anything else is the service's.
        raise SebaShemError(f'SebaShem: {detail}', 422 if err.code == 422 else 502, err.code) from None
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        reason = getattr(err, 'reason', err)
        raise SebaShemError(f'SebaShem is not reachable at {base_url()} ({reason})', 503) from None


def _joined(segments: list[dict], field: str) -> str:
    """The segments' results, each with its line references in place when it has any."""
    return ' '.join(_marked(seg, field) for seg in segments).strip()


def _marked(item: dict, field: str) -> str:
    """A result (a segment or a candidate), with its line references in place when it has any."""
    return (item.get('marked') or {}).get(field) or item[field]


def _combined(options: list[list], key=lambda option: option) -> list:
    """Whole-line options from each segment's options (best first): the k-th option takes each
    segment's k-th, or its last when it has fewer. Repeats (by `key`) are left out."""
    combined, seen = [], set()
    for k in range(max(map(len, options), default=0)):
        parts = [opts[min(k, len(opts) - 1)] for opts in options]
        option = ' '.join(parts) if isinstance(parts[0], str) else tuple(' '.join(p) for p in zip(*parts))
        if key(option) not in seen:
            seen.add(key(option))
            combined.append(option)
    return combined[:ALTERNATIVES]


def _segment_options(seg: dict, field: str) -> list[str]:
    """A segment's result followed by its alternatives (with line references in place)."""
    first = _marked(seg, field)
    return [first, *(a.get('marked') or a['text'] for a in seg.get('alternatives') or [])]


@dataclass
class Result:
    """SebaShem's text for a line and its alternatives, best first (the first is `text`)."""
    text: str
    alternatives: list[str] = field(default_factory=list)


@dataclass
class PipelineResult:
    """A transliteration and its translation, the alternative pairs (best first, the first is
    this pair), and whether SebaShem chose them together (/v1/pipeline/joint)."""
    transliteration: str
    translation: str
    alternatives: list[tuple[str, str]] = field(default_factory=list)
    joint: bool = False


# A sign name in MdC; not a reference (|R1), a modifier (\\R90) or a command ($r, #b).
_SIGN_NAME = re.compile(r'(?<![\\|$#A-Za-z0-9])[A-Za-z]+[0-9]*[A-Za-z]*')


def _gardiner_name(token: str) -> str:
    char = hiero.sign_to_char(token)
    return (uninames.char_to_name(char) if char else None) or token


def gardiner_mdc(source: str) -> str:
    """A hieroglyphic line as MdC with Gardiner codes only (imAx -> F39, mr -> U6): SebaShem
    knows only a few phonetic codes. Codes nobody knows are passed on as typed."""
    mdc = line_to_mdc(Line(mode='hiero', source=source), [], 1) or ''
    return _SIGN_NAME.sub(lambda m: _gardiner_name(m.group(0)), mdc)


def _sign_reading(source: str) -> str | None:
    """A line of one sign: its usual reading (F39 -> imAx), as the sign list gives it, with the
    line's references around it. None for any other line."""
    interp = hiero.interpret(source)
    if not interp.ok or interp.sign_notes:
        return None
    chars = [c for c in interp.unicode if uninames.char_to_name(c)]
    readings = signs.readings_of(chars[0]) if len(chars) == 1 else []
    if not readings:
        return None
    reading = unicode_to_ascii(readings[0])
    if not interp.parts:
        return reading
    return ' '.join('|' + p.ref if p.ref is not None else reading for p in interp.parts)


def transliterate(source: str) -> Result:
    """A hieroglyphic line's transliteration (MdC ASCII) and its alternatives."""
    if reading := _sign_reading(source):
        return Result(reading, [reading])
    data = _post('/v1/transliterate', gardiner_mdc(source), alternatives=ALTERNATIVES)
    options = _combined([[join_suffixes(t) for t in _segment_options(seg, 'transliteration')]
                         for seg in data['segments']])
    return Result(options[0] if options else '', options)


def _sentence(text: str) -> str:
    """The model writes lower case: starts the sentence with a capital (after any reference)."""
    words = text.split(' ')
    for i, word in enumerate(words):
        if word and not word.startswith('|'):
            words[i] = word[0].upper() + word[1:]
            break
    return ' '.join(words)


def _english_key(text: str) -> str:
    """Translations that differ only in case or final punctuation are the same choice."""
    return text.lower().rstrip(' .,;:')


def translate(translit: str) -> Result:
    """A transliteration line's English translation and its alternatives."""
    segments = _post('/v1/translate', translit, alternatives=ALTERNATIVES)['segments']
    options = _combined([_segment_options(seg, 'translation') for seg in segments], lambda t: _english_key(t))
    options = [_sentence(t) for t in options]
    return Result(options[0] if options else '', options)


def _pair_options(seg: dict) -> list[tuple[str, str]]:
    """A joint segment's chosen pair followed by the other pairs it compared."""
    first = (_marked(seg, 'transliteration'), _marked(seg, 'translation'))
    return [first, *((_marked(c, 'transliteration'), _marked(c, 'translation')) for c in seg.get('candidates') or [])]


def transliterate_and_translate(source: str) -> PipelineResult:
    """A hieroglyphic line's transliteration (MdC ASCII) and English translation, chosen together,
    with the other pairs SebaShem compared."""
    if reading := _sign_reading(source):
        english = translate(reading)
        return PipelineResult(reading, english.text, [(reading, e) for e in english.alternatives])
    mdc = gardiner_mdc(source)
    joint = True
    try:
        data = _post('/v1/pipeline/joint', mdc)
    except SebaShemError as err:
        if err.upstream != 404:
            raise
        data, joint = _post('/v1/pipeline', mdc), False  # an older SebaShem
    pairs = _combined([_pair_options(seg) for seg in data['segments']], lambda p: (p[0], _english_key(p[1])))
    pairs = [(join_suffixes(t), _sentence(e)) for t, e in pairs]
    if not pairs:
        return PipelineResult('', '', [], joint)
    return PipelineResult(*pairs[0], pairs, joint)
