"""Client for SebaShem, the machine transliteration and translation service.

SebaShem turns MdC into a transliteration (/v1/transliterate), a transliteration into
English (/v1/translate), and MdC into both at once (/v1/pipeline/joint, which chooses the
transliteration and its translation together; /v1/pipeline on a SebaShem without it). The editor asks for one line at a time; SebaShem may divide a line
into several segments (at '!'), whose results are joined again. Line references (|B276) are
passed along: SebaShem echoes them in place in its output.

The service's address is SEBASHEM_URL (default http://localhost:8000).
"""

import json
import os
import re
import urllib.error
import urllib.request

from hieropy import uninames

from . import hiero, signs
from .documents import Line, join_suffixes, line_to_mdc
from .translit import unicode_to_ascii

TIMEOUT = 120


class SebaShemError(Exception):
    def __init__(self, message: str, status: int = 502, upstream: int | None = None):
        super().__init__(message)
        self.status = status
        self.upstream = upstream  # SebaShem's own HTTP status, if it answered


def base_url() -> str:
    return os.environ.get('SEBASHEM_URL', 'http://localhost:8000').rstrip('/')


def _post(path: str, text: str) -> dict:
    req = urllib.request.Request(base_url() + path, data=json.dumps({'text': text}).encode(),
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
    return ' '.join((seg.get('marked') or {}).get(field) or seg[field] for seg in segments).strip()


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


def transliterate(source: str) -> str:
    """A hieroglyphic line's transliteration (MdC ASCII)."""
    if reading := _sign_reading(source):
        return reading
    data = _post('/v1/transliterate', gardiner_mdc(source))
    return join_suffixes(_joined(data['segments'], 'transliteration'))


def _sentence(text: str) -> str:
    """The model writes lower case: starts the sentence with a capital (after any reference)."""
    words = text.split(' ')
    for i, word in enumerate(words):
        if word and not word.startswith('|'):
            words[i] = word[0].upper() + word[1:]
            break
    return ' '.join(words)


def translate(translit: str) -> str:
    """A transliteration line's English translation."""
    return _sentence(_joined(_post('/v1/translate', translit)['segments'], 'translation'))


def transliterate_and_translate(source: str) -> tuple[str, str]:
    """A hieroglyphic line's transliteration (MdC ASCII) and English translation, chosen together."""
    if reading := _sign_reading(source):
        return reading, translate(reading)
    mdc = gardiner_mdc(source)
    try:
        data = _post('/v1/pipeline/joint', mdc)
    except SebaShemError as err:
        if err.upstream != 404:
            raise
        data = _post('/v1/pipeline', mdc)  # an older SebaShem
    segments = data['segments']
    return (join_suffixes(_joined(segments, 'transliteration')),
            _sentence(_joined(segments, 'translation')))
