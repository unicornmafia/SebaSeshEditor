import json

import pytest
from fastapi.testclient import TestClient
from hieropy import MdcUniConverter, ResParser, ResUniConverter, UniParser

from hieropy.uninames import name_to_char

from app import hiero
from app.convert import fragment_to_mdc, fragment_to_res
from app.documents import Document, Line, export_mdc, import_document
from app.main import app
from app.translit import ascii_to_unicode, unicode_to_ascii

client = TestClient(app)

A1, B1, C1 = (name_to_char(n) for n in ('A1', 'B1', 'C1'))
VER, HOR = '\U00013430', '\U00013431'

# Unicode encodings covering the constructs the converters must handle.
UNICODE_SAMPLES = [
    A1 + HOR + B1,
    '\U000133CF' + VER + '\U000133CF',
    A1 + VER + B1 + HOR + C1,
    '\U00013379\U0001343C\U000131F3\U00013430\U000133E0\U0001343D\U0001337A',  # cartouche
    '\U00013258\U0001343C\U000131F3\U0001343D\U00013282',  # serekh
    A1 + '\U00013440',  # mirrored
    A1 + '\U0001344B',  # damaged (ts? whichever)
    A1 + '\U00013455',  # fully damaged
    '\U00013441\U00013442\U00013443\uFE00',  # blanks & (expanding) lost: MdC/RES lost is expanding
    '[' + A1 + ']',
    '\U000131CB\U00013436\U000133CF',  # overlay
    '\U00013171\U00013433\U000133CF',  # insertion at bottom-start (w + t)
    '\U00013171\U00013433\U000133CF' + HOR + A1,
]


def parse_uni(s):
    return UniParser().parse(s)


# ---------------------------------------------------------------- interpretation

@pytest.mark.parametrize('text,fmt', [
    ('i-w-r:a', 'mdc'),
    ('<-ra:mn-xpr->', 'mdc'),
    (A1 + HOR + B1, 'unicode'),
    ('A1' + HOR + 'B1', 'hybrid'),
    ('nfr' + VER + 'f', 'hybrid'),
    ('A1:B1*C1', 'mdc'),
])
def test_interpret_ok(text, fmt):
    interp = hiero.interpret(text)
    assert interp.ok, interp.error
    assert interp.source_format == fmt
    assert interp.unicode


def test_hybrid_matches_mdc_precedence():
    hybrid = hiero.interpret('A1' + VER + 'B1' + HOR + 'C1')
    mdc = hiero.interpret('A1:B1*C1')
    assert hybrid.unicode == mdc.unicode == A1 + VER + B1 + HOR + C1


@pytest.mark.parametrize('text', ['i-w-r:', 'A1' + VER, 'A1' + HOR])
def test_interpret_incomplete_is_error(text):
    interp = hiero.interpret(text)
    assert not interp.ok
    assert interp.error


def test_empty_is_ok():
    interp = hiero.interpret('   ')
    assert interp.ok and interp.fragment.groups == []


def test_render_svg_has_viewbox():
    svg, w, h = hiero.render_svg(hiero.interpret('A1-B1').fragment)
    assert svg.startswith('<svg viewBox="0 0 ')
    assert w > h > 0
    assert 'NewGardiner' in svg


# ---------------------------------------------------------------- converters

@pytest.mark.parametrize('encoding', [s for s in UNICODE_SAMPLES if parse_uni(s) is not None])
def test_unicode_to_mdc_round_trip(encoding):
    fragment = parse_uni(encoding)
    mdc, _ = fragment_to_mdc(fragment)
    converter = MdcUniConverter()
    back = ''.join(str(f) for f in converter.convert(mdc))
    assert back == str(fragment), (mdc, converter.errors)


@pytest.mark.parametrize('encoding', [s for s in UNICODE_SAMPLES if parse_uni(s) is not None])
def test_unicode_to_res_round_trip(encoding):
    fragment = parse_uni(encoding)
    res, _ = fragment_to_res(fragment)
    parser = ResParser()
    parsed = parser.parse(res)
    assert not parser.last_error, (res, parser.last_error)
    back = str(ResUniConverter().convert_fragment(parsed))
    assert back == str(fragment), res


def test_singleton_res_round_trip_and_mdc_warning():
    fragment = parse_uni('\U0001337A')
    res, _ = fragment_to_res(fragment)
    assert str(ResUniConverter().convert_fragment(ResParser().parse(res))) == '\U0001337A'
    mdc, warnings = fragment_to_mdc(fragment)
    assert mdc == '' and warnings


def test_mdc_rotation_and_damage():
    fragment = parse_uni(A1 + '︀')  # rotated 90
    mdc, _ = fragment_to_mdc(fragment)
    assert mdc == 'A1\\R90'
    fragment = parse_uni(A1 + '\U00013455')
    assert fragment_to_mdc(fragment)[0] == 'A1#1234'


# ---------------------------------------------------------------- transliteration

def test_translit():
    assert ascii_to_unicode('nfr') == 'nfr'
    assert ascii_to_unicode('Axt') == 'ꜣḫt'
    assert ascii_to_unicode('^imn') == 'Ꞽmn'
    assert unicode_to_ascii(ascii_to_unicode('^imn-Htp sA=f Dd')) == '^imn-Htp sA=f Dd'


# ---------------------------------------------------------------- documents

GLY = (
    '++JSesh_Info 1.0 +s\n'
    '++JSesh_page_orientation HORIZONTAL +s\n'
    'i-w-r:a-!\n'
    '+tiw ra+s-!\n'
    '+lHello world+s-!\n'
    '+bBold+s-<-ra:mn->-!\n'
)


def test_import_gly():
    lines, warnings, fmt = import_document('x.gly', GLY)
    assert fmt == 'gly'
    assert [(l.mode, l.source) for l in lines] == [
        ('hiero', 'i-w-r:a'),
        ('translit', 'iw ra'),
        ('latin', 'Hello world'),
        ('bold', 'Bold'),
        ('hiero', '<-ra:mn->'),
    ]
    assert warnings == []


def test_line_references_stay_on_the_hieroglyphic_line():
    lines, warnings, _ = import_document('x.gly', '|B237-i-w-|B238-r:a-!\n')
    assert [(l.mode, l.source) for l in lines] == [('hiero', '|B237-i-w-|B238-r:a')]
    assert warnings == []
    r = client.post('/api/render', json={'text': lines[0].source}).json()
    plain = client.post('/api/render', json={'text': 'i-w-r:a'}).json()
    assert r['ok'] and r['unicode'] == plain['unicode']
    iw = client.post('/api/render', json={'text': 'i-w'}).json()['unicode']
    ra = client.post('/api/render', json={'text': 'r:a'}).json()['unicode']
    assert r['parts'] == [{'unicode': None, 'ref': 'B237'}, {'unicode': iw, 'ref': None},
                          {'unicode': None, 'ref': 'B238'}, {'unicode': ra, 'ref': None}]
    assert plain['parts'] == []


def test_line_reference_labels_may_contain_spaces():
    r = client.post('/api/render', json={'text': 'i-w-|G 1-ra-|AOS,R, 3 -n'}).json()
    assert r['ok'] and r['warnings'] == []
    assert [p['ref'] for p in r['parts'] if p['ref'] is not None] == ['G 1', 'AOS,R, 3']


def test_line_reference_between_ink_changes():
    r = client.post('/api/render', json={'text': 'A1-$b-|B200-$r-B1'}).json()
    assert r['ok'], r['error']


def test_line_references_in_exports():
    doc = Document(lines=[Line(source='i-w-|B238-r:a'), Line(source=A1 + '|7' + B1 + HOR + C1),
                          Line(source='|B239')])
    gly, warnings = export_mdc(doc, jsesh_header=False)
    assert gly == 'i-w-|B238-r:a-!\nA1-|7-B1*C1-!\n|B239-!\n' and warnings == []
    text = client.post('/api/export', json={'format': 'unicode', 'document': doc.model_dump()}).text
    assert '|' not in text and 'B238' not in text
    for fmt in ('pdf', 'svg', 'res'):
        assert client.post('/api/export', json={'format': fmt, 'document': doc.model_dump()}).status_code == 200


def test_pdf_draws_line_references(monkeypatch):
    from reportlab.pdfgen.canvas import Canvas
    from app.render import export_pdf
    labels = []
    original = Canvas.drawCentredString
    monkeypatch.setattr(Canvas, 'drawCentredString', lambda self, x, y, text, *a, **k: (
        labels.append(text), original(self, x, y, text, *a, **k))[1])
    doc = Document(lines=[Line(source='|B237-i-w-|B238-r:a'), Line(source='A1-|7-B1', direction='hrl'),
                          Line(source='|9'), Line(source='i-w-|5-r:a', direction='vlr')])
    pdf, warnings = export_pdf(doc)
    assert pdf.startswith(b'%PDF') and warnings == []
    assert labels == ['B237', 'B238', '7', '9', '5']


@pytest.mark.parametrize('text, shown_as, note', [
    ('M17-M43B-N33', 'M17-M43-N33', 'shown as M43'),
    ('M17:X1-W59A-Z1', 'M17:X1-W59-Z1', 'shown as W59'),
    ('X1-[{*A280*}]-#b-A2-#e', 'X1-[{*//*}]-#b-A2-#e', 'shown as a lost sign'),
])
def test_unknown_signs_get_stand_ins(text, shown_as, note):
    interp = hiero.interpret(text)
    assert interp.ok, interp.error
    assert interp.unicode == hiero.interpret(shown_as).unicode
    assert any(note in w for w in interp.warnings)
    gly, _ = export_mdc(Document(lines=[Line(source=text)]), jsesh_header=False)
    assert gly == text + '-!\n'  # saved as typed


def test_unknown_sign_in_hybrid_input():
    interp = hiero.interpret(A1 + ' M43B')
    assert interp.ok and any('shown as M43' in w for w in interp.warnings)


def test_jsesh_sign_shading():
    interp = hiero.interpret('A2_#1234-Q3')
    assert interp.ok and interp.unicode == hiero.interpret('A2\\shading1234-Q3').unicode


def test_unrenderable_mdc_is_saved_as_typed():
    gly, warnings = export_mdc(Document(lines=[Line(source='A1-(B1')]), jsesh_header=False)
    assert gly == 'A1-(B1-!\n' and 'written as typed' in warnings[0]


def test_line_reference_inside_a_cartouche_is_not_shown():
    r = client.post('/api/render', json={'text': '<-ra-|5-mn->'}).json()
    assert r['ok'] and r['unicode'] == client.post('/api/render', json={'text': '<-ra-mn->'}).json()['unicode']
    assert r['parts'] == [] and any('not shown' in w for w in r['warnings'])


def test_import_keeps_blank_lines():
    gly = '++JSesh_Info 1.0 +s\n++JSesh_page_orientation HORIZONTAL +s\ni-w-!\n!\n\nr:a-!\n+lText+s-!\n\nra-!\n\n\n'
    lines, warnings, _ = import_document('x.gly', gly)
    assert [(l.mode, l.source) for l in lines] == [
        ('hiero', 'i-w'), ('hiero', ''), ('hiero', ''), ('hiero', 'r:a'),
        ('latin', 'Text'), ('hiero', ''), ('hiero', 'ra'),
    ]
    assert warnings == []
    lines, _, _ = import_document('x.res', 'A1\n\nB1\n\n')
    assert [l.source for l in lines] == [A1, '', B1]
    lines, _, _ = import_document('x.txt', A1 + '\n\n the man\n\n')
    assert [(l.mode, l.source) for l in lines] == [('hiero', A1), ('hiero', ''), ('latin', 'the man')]


def test_lone_period_ends_the_line_before():
    gly = ('+tsDm.n=f+s-!\n.-!\n+lHe heard+s-!\n.\ni-w-!\n.-!\n\n.-!\n'
           '+bTitle+s-.-+iBy me+s-!\n+tdone.+s-!\n.-!\n..-!\n')
    lines, _, _ = import_document('x.gly', gly)
    assert [(l.mode, l.source) for l in lines] == [
        ('translit', 'sDm.n=f.'), ('latin', 'He heard.'), ('hiero', 'i-w'), ('hiero', ''),
        ('bold', 'Title'), ('italic', 'By me'), ('translit', 'done.'), ('hiero', '..'),
    ]


def test_period_text_segment_ends_the_line_before():
    gly = '+timn nb nst tAwi+s-+l.  +s-+tsbk+s-!\n+tra+s-!\n+l.+s-!\nA1-+l.+s-!\n'
    lines, _, _ = import_document('x.gly', gly)
    assert [(l.mode, l.source) for l in lines] == [
        ('translit', 'imn nb nst tAwi.'), ('translit', 'sbk'), ('translit', 'ra.'), ('hiero', 'A1'),
    ]


def test_import_attaches_dotted_words_in_transliteration():
    lines, _, _ = import_document('x.gly', '+tHdb .n .i Hr wAt+s-!\n+t.n sw+s-!\n+lsee .n here+s-!\n')
    assert [(l.mode, l.source) for l in lines] == [
        ('translit', 'Hdb.n.i Hr wAt'), ('translit', '.n sw'), ('latin', 'see .n here'),
    ]
    lines, _, _ = import_document('x.txt', 'ḥdb .n .i\n', 'unicode')
    assert [(l.mode, l.source) for l in lines] == [('translit', 'Hdb.n.i')]


def test_blank_lines_round_trip():
    doc = Document(lines=[Line(source='i-w'), Line(source=''), Line(mode='latin', source=''),
                          Line(mode='latin', source='x'), Line(source='ra')])
    text, _ = export_mdc(doc, jsesh_header=True)
    lines, _, _ = import_document('x.gly', text)
    assert [(l.mode, l.source) for l in lines] == [(l.mode, l.source) for l in doc.lines]


def test_gly_round_trip():
    doc = Document(lines=[
        Line(mode='hiero', source='i-w-r:a'),
        Line(mode='hiero', source=A1 + HOR + B1),
        Line(mode='translit', source='sA=f'),
        Line(mode='italic', source='a + b'),
    ])
    text, warnings = export_mdc(doc, jsesh_header=True)
    assert text.startswith('++JSesh_Info')
    lines, _, _ = import_document('x.gly', text)
    assert [l.mode for l in lines] == ['hiero', 'hiero', 'translit', 'italic']
    assert lines[1].source == 'A1*B1'
    assert lines[3].source == 'a + b'


def test_import_res():
    lines, warnings, fmt = import_document('x.res', 'A1-B1:C1\ncartouche(ra-mn)\n')
    assert fmt == 'res'
    assert len(lines) == 2
    assert lines[0].source == A1 + B1 + VER + C1


def test_import_unicode_splits_text():
    lines, _, fmt = import_document('x.txt', A1 + HOR + B1 + ' the man\nꜣḫt\n')
    assert fmt == 'unicode'
    assert [(l.mode, l.source) for l in lines] == [
        ('hiero', A1 + HOR + B1), ('latin', 'the man'), ('translit', 'Axt')]


# ---------------------------------------------------------------- API

def test_api_render():
    r = client.post('/api/render', json={'text': 'i-w-r:a'}).json()
    assert r['ok'] and r['unicode'] and r['sourceFormat'] == 'mdc'
    r = client.post('/api/render', json={'text': 'i-w-r:'}).json()
    assert not r['ok'] and r['error']


@pytest.mark.parametrize('fmt', ['gly', 'mdc', 'res', 'unicode', 'pdf', 'svg'])
def test_api_export(fmt):
    doc = {'fontsize': 40, 'lines': [
        {'mode': 'hiero', 'source': '<-ra:mn-xpr->-i-w-r:a'},
        {'mode': 'translit', 'source': '^imn-Htp'},
        {'mode': 'latin', 'source': 'Amenhotep'},
        {'mode': 'bold', 'source': 'Bold'},
        {'mode': 'hiero', 'source': 'zzzq'},
    ]}
    r = client.post('/api/export', json={'format': fmt, 'document': doc})
    assert r.status_code == 200
    warnings = json.loads(r.headers['X-Export-Warnings'])
    assert any('Line 5' in w for w in warnings)
    if fmt == 'pdf':
        assert r.content.startswith(b'%PDF')
    elif fmt == 'svg':
        assert '@font-face' in r.text and 'Ꞽ' in r.text
    elif fmt == 'unicode':
        assert 'Ꞽmn-ḥtp' in r.text


def test_api_import():
    r = client.post('/api/import', files={'file': ('a.gly', GLY.encode())}).json()
    assert r['format'] == 'gly' and len(r['lines']) == 5


def test_fonts_served():
    assert client.get('/api/fonts/NewGardiner.ttf').status_code == 200
    assert client.get('/api/fonts/NewAthenaUnicode-Italic.ttf').status_code == 200
    assert client.get('/api/fonts/../app/main.py').status_code == 404


def test_per_line_fontsize_in_exports():
    from app.render import export_svg
    import re as _re
    small = Document(fontsize=40, lines=[Line(mode='hiero', source='A1'), Line(mode='latin', source='x')])
    big = Document(fontsize=40, lines=[Line(mode='hiero', source='A1', fontsize=96), Line(mode='latin', source='x')])
    height = lambda svg: float(_re.search(r'height="([0-9.]+)"', svg).group(1))
    assert height(export_svg(big, embed_fonts=False)[0]) > height(export_svg(small, embed_fonts=False)[0]) + 40
    r = client.post('/api/export', json={'format': 'pdf', 'document': {
        'fontsize': 40, 'lines': [{'mode': 'translit', 'source': 'nfr', 'fontsize': 80}]}})
    assert r.status_code == 200 and r.content.startswith(b'%PDF')


# ---------------------------------------------------------------- writing direction

def test_res_direction_round_trip():
    from app.documents import export_res
    doc = Document(lines=[Line(source='A1-B1', direction='hrl'), Line(source='A1:B1', direction='vrl'),
                          Line(source='C1')])
    text, _ = export_res(doc)
    assert text.splitlines()[0].startswith('[hrl]') and text.splitlines()[1].startswith('[vrl]')
    assert not text.splitlines()[2].startswith('[')
    lines, warnings, _ = import_document('x.res', text)
    assert [l.direction for l in lines] == ['hrl', 'vrl', 'hlr']


def test_gly_header_direction():
    doc = Document(lines=[Line(source='A1', direction='vrl'), Line(source='B1', direction='vrl'),
                          Line(source='C1'), Line(mode='latin', source='text')])
    text, warnings = export_mdc(doc, jsesh_header=True)
    assert '++JSesh_text_orientation VERTICAL' in text and '++JSesh_text_direction RIGHT_TO_LEFT' in text
    assert any('line(s) 3' in w for w in warnings)
    lines, _, _ = import_document('x.gly', text)
    assert [l.direction for l in lines if l.mode == 'hiero'] == ['vrl', 'vrl', 'vrl']
    assert lines[3].direction == 'hlr'  # text lines keep the default


def test_plain_mdc_and_unicode_warn_on_direction():
    from app.documents import export_unicode
    doc = Document(lines=[Line(source='A1', direction='hrl')])
    assert export_mdc(doc, jsesh_header=False)[1]
    assert export_unicode(doc)[1]


@pytest.mark.parametrize('direction', ['hlr', 'hrl', 'vlr', 'vrl'])
def test_pdf_svg_directions(direction):
    from app.render import export_pdf, export_svg
    doc = Document(lines=[Line(source='i-w-r:a-nfr-f-r', direction=direction), Line(mode='latin', source='x')])
    pdf, warnings = export_pdf(doc)
    assert pdf.startswith(b'%PDF') and not warnings
    svg, _ = export_svg(doc, embed_fonts=False)
    assert svg.count('<svg') == 1 and svg.count('<g transform="translate(') == 1


@pytest.mark.parametrize('direction', ['hlr', 'hrl', 'vlr'])
def test_pdf_splits_long_lines(monkeypatch, direction):
    from app import render
    split = []
    original_split = render._split_items
    monkeypatch.setattr(render, '_split_items', lambda *a: (split.append(r := original_split(*a)), r)[1])
    doc = Document(lines=[Line(source='-'.join(['|B12-i-w-r:a-nfr-f-r'] * 20), direction=direction)])
    pdf, warnings = render.export_pdf(doc)
    assert pdf.startswith(b'%PDF')
    assert len(split[0]) > 1 and any('split into' in w for w in warnings)
    assert not any('scaled' in w for w in warnings)  # nothing shrunk
    # Every group is drawn once, and a reference starts the line after a break, never ends one.
    assert sum(len(c.fragment.groups) for c in split[0]) == 120
    for chunk in split[0]:
        assert not chunk.parts or chunk.parts[-1].ref is None


def test_invalid_direction_rejected():
    r = client.post('/api/export', json={'format': 'pdf', 'document': {'lines': [{'source': 'A1', 'direction': 'up'}]}})
    assert r.status_code == 422


# ---------------------------------------------------------------- brackets hieropy cannot print

@pytest.mark.parametrize('mdc,expected', [
    # JSesh: a bracket opening after a group belongs to the next group
    ('D21_:X1_*[[-X1-Q3:D36-]]', 'D21:X1-[X1-(Q3:D36)]'),
    ('A1*[[-B1-]]', 'A1-[B1]'),
    ('[[-A1-]]*B1', '[A1]-B1'),
    ('A1-[[-B1:C1-]]', 'A1-[(B1:C1)]'),  # already printable: unchanged
])
def test_misplaced_brackets_are_moved_and_printable(mdc, expected):
    from hieropy import Options
    interp = hiero.interpret(mdc)
    assert interp.ok
    assert repr(interp.fragment) == expected
    interp.fragment.print(Options(imagetype='svg'))  # hieropy used to crash here
    parser = UniParser()
    assert parser.parse(interp.unicode) is not None and not parser.last_error


def test_export_with_misplaced_brackets():
    doc = {'lines': [{'mode': 'hiero', 'source': 'D21_:X1_*[[-X1-Q3:D36-]]'}]}
    for fmt in ('pdf', 'svg'):
        assert client.post('/api/export', json={'format': fmt, 'document': doc}).status_code == 200


# ---------------------------------------------------------------- j for i in sign names

@pytest.mark.parametrize('with_j,with_i', [
    ('jnj', 'ini'), ('j-w-r:a', 'i-w-r:a'), ('jb-Hwj', 'ib-Hwi'), ('jj', 'ii'), ('A1\\R90-jnj', 'A1\\R90-ini'),
])
def test_j_means_i_in_mdc(with_j, with_i):
    a, b = hiero.interpret(with_j), hiero.interpret(with_i)
    assert a.ok and b.ok and a.unicode == b.unicode


def test_j_means_i_in_hybrid_input():
    assert hiero.interpret('jnj' + HOR + 'A1').unicode == hiero.interpret('ini' + HOR + 'A1').unicode


def test_gly_export_writes_i_for_j():
    text, _ = export_mdc(Document(lines=[Line(source='jnj-j-w')]), jsesh_header=False)
    assert text == 'ini-i-w-!\n'


def test_outlined_svg_export_needs_no_fonts():
    doc = {'fontsize': 40, 'lines': [
        {'mode': 'hiero', 'source': '<-ra:mn->-A1\\-[[-B1-]]'}, {'mode': 'hiero', 'source': 'i-w', 'direction': 'hrl'},
        {'mode': 'translit', 'source': '^imn-Htp Xnmw'}, {'mode': 'bold', 'source': 'Bold'}]}
    r = client.post('/api/export', json={'format': 'svg', 'document': doc, 'outline': True})
    assert r.status_code == 200
    assert '<text' not in r.text and '<style' not in r.text and '@font-face' not in r.text
    assert r.text.count('<path') >= 10
    plain = client.post('/api/export', json={'format': 'svg', 'document': doc})
    assert '<text' in plain.text and '@font-face' in plain.text  # the normal export is unchanged


# ---------------------------------------------------------------- cut and paste

def _edit(**kw):
    return client.post('/api/edit', json=kw).json()


def test_render_lists_items():
    r = client.post('/api/render', json={'text': 'i-w-|B1-r:a'}).json()
    assert [i['ref'] or 'g' for i in r['items']] == ['g', 'g', 'B1', 'g']
    assert r['items'][3]['unicode'] == hiero.interpret('r:a').unicode


def test_cut_and_paste_keep_the_mdc_as_typed():
    cut = _edit(source='i-w-r:a-<-ra-mn->-n:f', op='cut', start=1, end=4)
    assert cut['ok'] and cut['mdc'] == 'w-r:a-<-ra-mn->' and cut['source'] == 'i-n:f'
    pasted = _edit(source='A1-B1', op='paste', start=1, text=cut['mdc'])
    assert pasted['ok'] and pasted['source'] == 'A1-w-r:a-<-ra-mn->-B1'
    assert _edit(source='A1-B1', op='paste', start=2, text='nfr')['source'] == 'A1-B1-nfr'


def test_ink_marks_stay_put():
    r = _edit(source='$r-A1-B1-$b-C1', op='cut', start=0, end=2)
    assert r['mdc'] == 'A1-B1' and r['source'] == '$r-$b-C1'


def test_copy_with_references():
    r = _edit(source='i-w-|G 1-r:a', op='copy', start=1, end=4)
    assert r['ok'] and r['source'] == 'i-w-|G 1-r:a' and r['mdc'] == 'w-|G 1-r:a'
    assert _edit(source='n:f', op='paste', start=1, text=r['mdc'])['source'] == 'n:f-w-|G 1-r:a'


def test_unicode_line_stays_unicode():
    r = _edit(source=A1 + B1 + C1, op='cut', start=1, end=2)
    assert r['source'] == A1 + C1 and r['mdc'] == 'B1'
    assert _edit(source=A1, op='paste', start=0, text='B1')['source'] == B1 + A1
    assert _edit(source='', op='paste', start=0, text='r:a')['source'] == 'r:a'


def test_paste_keeps_typed_groups_whole():
    r = _edit(source='A1*B1-C1', op='paste', start=1, text='D1')
    assert r['ok'] and r['source'] == 'A1*B1-D1-C1'


def test_cut_inside_a_typed_piece_rewrites_the_line():
    # Unicode signs typed without separators are one piece: cutting one of them rewrites the line.
    r = _edit(source=A1 + B1 + '-C1', op='cut', start=1, end=2)
    assert r['ok'] and r['mdc'] == 'B1' and hiero.interpret(r['source']).unicode == A1 + C1


def test_paste_into_mdc_keeps_signs_mdc_would_misread():
    """MdC reads T19 as T19f and does not know T19e: picked signs must stay what they are."""
    from app.editing import edit
    for char, expected in (('\U0001331f', 'A1-\U0001331f-G43'),   # T19: Unicode, not T19
                           ('\U0001423c', 'A1-\U0001423c-G43'),   # T19e: no MdC code
                           ('\U00014238', 'A1-T19A-G43'),          # T19a: MdC writes it T19A
                           ('\U00013000', 'A1-A1-G43')):           # A1: plain MdC as before
        r = edit('A1-G43', 'paste', 1, 1, char)
        assert r.ok and r.source == expected, (hex(ord(char)), r.source)
        assert hiero.interpret(r.source).unicode == '\U00013000' + char + '\U00013171'


def test_paste_rejects_non_hieroglyphs():
    r = _edit(source='A1', op='paste', start=1, text='i-w-r:')
    assert not r['ok'] and 'Cannot paste' in r['error']


def test_sign_list_for_picker():
    cats = client.get('/api/signs').json()
    assert [c['id'] for c in cats][:2] == ['A', 'B'] and cats[-1]['id'] == 'Aa'
    g = next(c for c in cats if c['id'] == 'G')
    g17 = next(s for s in g['signs'] if s['name'] == 'G17')
    assert g17['mdc'] == 'G17' and 'm' in g17['readings'] and not g17['extended']
    r8 = next(s for s in next(c for c in cats if c['id'] == 'R')['signs'] if s['name'] == 'R8')
    assert 'nTr' in r8['mnemonics']
    # Every MdC code reads back as its sign.
    for s in g['signs'][:40]:
        if s['mdc']:
            assert hiero.interpret(s['mdc']).unicode == s['char']
    info = client.get('/api/signs/info', params={'char': g17['char']}).json()['info']
    assert info.startswith('<ul>') and '<i>m</i>' in info
    assert client.get('/api/signs/info', params={'char': 'ab'}).status_code == 400


def test_sign_info_keeps_only_list_tags():
    from app.signs import _clean_info
    assert _clean_info('<ul><li><b>Det.</b> <i>s</i> <script>x</script></li></ul>') == \
        '<ul><li><b>Det.</b> <i>s</i> &lt;script&gt;x&lt;/script&gt;</li></ul>'


def test_svg_export_places_every_sign_absolutely():
    from app.render import export_svg
    doc = Document(lines=[Line(source='i-w-r:a-nfr'), Line(source='A1\\R90-<-ra-mn->', direction='hrl'),
                          Line(mode='latin', source='x')])
    svg, _ = export_svg(doc, embed_fonts=False)
    assert 'dx=' not in svg and 'dy=' not in svg and '<tspan' not in svg
    assert '<rect' not in svg and svg.count('<svg') == 1  # no background, no nested drawings
    assert 'opacity: 0' not in svg  # the hidden copy text is gone
    import xml.etree.ElementTree as ET
    root = ET.fromstring(svg)
    signs = [t for t in root.iter('{http://www.w3.org/2000/svg}text') if t.text and ord(t.text[0]) > 0x13000]
    # r above a: same column, different heights; i and w side by side.
    pos = {t.text: (float(t.get('x')), float(t.get('y'))) for t in signs}
    r, a = pos['\U0001308B'], pos['\U0001309D']
    assert abs(r[0] - a[0]) < 5 and r[1] < a[1]
    assert pos['\U000131CB'][0] < pos['\U00013171'][0]
    # Right to left: the first group is drawn rightmost (hieropy mirrors the row).
    from app.render import _flatten_hieropy_svg
    flat = ET.fromstring(_flatten_hieropy_svg(hiero.render_svg(hiero.interpret('A1-B1').fragment, 48, direction='hrl')[0]))
    a1, b1 = [t for t in flat.iter('{http://www.w3.org/2000/svg}text')]
    assert a1.get('transform') == 'scale(-1,1)' and -float(a1.get('x')) > -float(b1.get('x'))
    outlined, _ = export_svg(doc, outline=True)
    assert '<text' not in outlined.replace('<text x="', '') or 'NewGardiner' not in outlined


def test_pdf_fontsize_scales_lines(monkeypatch):
    from app import render
    sizes = []
    original = render._hiero_line
    monkeypatch.setattr(render, '_hiero_line', lambda source, fontsize, *a, **k: (sizes.append(fontsize), original(source, fontsize, *a, **k))[1])
    doc = Document(fontsize=48, lines=[Line(source='A1'), Line(source='B1', fontsize=96)])
    render.export_pdf(doc, 20)
    assert sizes == [20, 40]
    r = client.post('/api/export', json={'format': 'pdf', 'pdf_fontsize': 20, 'document': doc.model_dump()})
    assert r.status_code == 200


@pytest.mark.parametrize('source, at, offset', [
    ('i-w-r:a', 0, 0), ('i-w-r:a', 1, 2), ('i-w-r:a', 3, 7), ('i-w-r:a-!', 3, 7),
    ('|B1-i-w', 1, 4), ('', 0, 0), ('  i-w', 2, 5),
    ('\U000131CB\U00013171', 1, 1), ('\U000131CB\U00013171', 2, 2),
])
def test_locate_typing_position(source, at, offset):
    from app.editing import edit
    r = edit(source, 'locate', at)
    assert r.ok and r.offset == offset


def test_mdc_that_crashes_hieropy_is_an_error_not_a_crash():
    interp = hiero.interpret('iw Hr=f (r=f??) Dr ms.tw?=f')
    assert not interp.ok and 'Cannot parse' in interp.error
    r = client.post('/api/import', files={'file': ('x.gly', 'A1-!\n(r=f??)-!\n')}, data={'format': 'mdc'})
    assert r.status_code == 200


# ---------------------------------------------------------------- SebaShem

@pytest.fixture
def fake_sebashem(monkeypatch):
    """A stand-in SebaShem that records what it is sent and answers like the real one."""
    import http.server
    import threading

    class Sent(list):
        """The (path, text) requests; `missing`: paths answered with 404, as an older SebaShem would."""
        missing: set[str]

    sent = Sent()
    sent.missing = missing = set()
    sent.bodies = []  # the whole requests

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            sent.append((self.path, body['text']))
            sent.bodies.append(body)
            if self.path in missing:
                data = json.dumps({'detail': 'Not Found'}).encode()
                self.send_response(404)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            if self.path.startswith('/v1/pipeline'):
                segs = [{'transliteration': 'Dd .n .f', 'translation': 'he said', 'marked': None},
                        {'transliteration': 'iry pa.t', 'translation': 'the noble',
                         'marked': {'transliteration': '|R12 iry pa.t', 'translation': '|R12 the noble'}}]
                if self.path == '/v1/pipeline/joint':
                    segs[0]['candidates'] = [
                        {'transliteration': 'Dd .n .f', 'translation': 'he said', 'marked': None},
                        {'transliteration': 'Dd .in .f', 'translation': 'so he said', 'marked': None}]
                    segs[1]['candidates'] = [
                        {'transliteration': 'iry pa.t', 'translation': 'the noble',
                         'marked': {'transliteration': '|R12 iry pa.t', 'translation': '|R12 the noble'}}]
                    if body.get('german'):
                        segs[0]['german'] = 'er sagte'
                        segs[0]['candidates'][0]['german'] = 'er sagte'
                        segs[0]['candidates'][1]['german'] = 'da sagte er'
                        segs[1]['german'] = 'der Adlige'
                        segs[1]['marked']['german'] = '|R12 der Adlige'
                        segs[1]['candidates'][0]['german'] = 'der Adlige'
                        segs[1]['candidates'][0]['marked']['german'] = '|R12 der Adlige'
                    if body.get('known_words'):
                        segs[1].update(known_words=False, unknown_words=['pa.t'])
            elif self.path == '/v1/transliterate':
                segs = [{'transliteration': 'Dd .n .f', 'marked': None,
                         'alternatives': [{'text': 'Dd .n .f', 'marked': None}, {'text': 'Dd .in .f', 'marked': None}]},
                        {'transliteration': 'iry pa.t', 'marked': {'transliteration': '|R12 iry pa.t'},
                         'alternatives': [{'text': 'iry pa.t', 'marked': '|R12 iry pa.t'}]}]
            elif body.get('target') == 'german':
                segs = [{'translation': 'er sagte', 'marked': None,
                         'alternatives': [{'text': 'er sagte', 'marked': None}]}]
            else:
                segs = [{'translation': 'he said', 'marked': {'translation': '|R12 he said'},
                         'alternatives': [{'text': 'he said', 'marked': '|R12 he said'},
                                          {'text': 'he spoke', 'marked': '|R12 he spoke'},
                                          {'text': 'He said.', 'marked': '|R12 He said.'}]}]
            data = json.dumps({'segments': segs}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv('SEBASHEM_URL', f'http://127.0.0.1:{server.server_port}')
    yield sent
    server.shutdown()


def test_transliterate_line_through_sebashem(fake_sebashem):
    r = client.post('/api/transliterate', json={'text': '𓂋𓊪|R12-D21'})
    assert r.status_code == 200, r.text
    # Segments joined, references kept, suffixes attached.
    assert r.json()['text'] == 'Dd.n.f |R12 iry pa.t'
    path, mdc = fake_sebashem[0]
    assert path == '/v1/transliterate' and '|R12' in mdc and '𓂋' not in mdc
    # The ten best: each segment's alternatives, combined into whole lines.
    assert fake_sebashem.bodies[0]['alternatives'] == 10
    assert r.json()['alternatives'] == ['Dd.n.f |R12 iry pa.t', 'Dd.in.f |R12 iry pa.t']


def test_translate_line_through_sebashem(fake_sebashem):
    r = client.post('/api/translate', json={'text': '|R12 Dd.n=f'})
    assert r.status_code == 200, r.text
    assert r.json()['text'] == '|R12 He said'
    assert fake_sebashem == [('/v1/translate', '|R12 Dd.n=f')]
    # Translations that differ only in case or final punctuation are offered once.
    assert r.json()['alternatives'] == ['|R12 He said', '|R12 He spoke']


def test_sebashem_unreachable(monkeypatch):
    monkeypatch.setenv('SEBASHEM_URL', 'http://127.0.0.1:9')
    r = client.post('/api/translate', json={'text': 'Dd.n=f'})
    assert r.status_code == 503 and 'not reachable' in r.json()['detail']


def test_transliterate_needs_hieroglyphs(fake_sebashem):
    assert client.post('/api/transliterate', json={'text': '|R12'}).status_code == 422
    assert not fake_sebashem


def test_single_sign_is_read_as_the_sign_list_reads_it(fake_sebashem):
    for text, reading in (('imAx', 'imAx'), ('F39', 'imAx'), ('\U0001312a', 'imAx'), ('|R1-F39', '|R1 imAx')):
        r = client.post('/api/transliterate', json={'text': text})
        assert r.json()['text'] == reading, text
        assert r.json()['alternatives'] == [reading]
    assert not fake_sebashem


def test_transliterate_and_translate_line_through_sebashem(fake_sebashem):
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t-|R12-D21'})
    assert r.status_code == 200, r.text
    data = r.json()
    assert (data['transliteration'], data['translation']) == ('Dd.n.f |R12 iry pa.t', 'He said |R12 the noble')
    assert data['joint'] is True
    assert data['alternatives'] == [
        {'transliteration': 'Dd.n.f |R12 iry pa.t', 'translation': 'He said |R12 the noble'},
        {'transliteration': 'Dd.in.f |R12 iry pa.t', 'translation': 'So he said |R12 the noble'}]
    path, mdc = fake_sebashem[0]
    assert path == '/v1/pipeline/joint' and mdc.startswith('U6-D21:X1') and '|R12' in mdc


def test_transliterate_and_translate_with_an_older_sebashem(fake_sebashem):
    fake_sebashem.missing.add('/v1/pipeline/joint')
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t'})
    assert r.status_code == 200, r.text
    assert [p for p, _ in fake_sebashem] == ['/v1/pipeline/joint', '/v1/pipeline']
    assert r.json()['joint'] is False
    assert r.json()['alternatives'] == [{'transliteration': 'Dd.n.f |R12 iry pa.t',
                                         'translation': 'He said |R12 the noble'}]


def test_transliterate_and_translate_single_sign(fake_sebashem):
    r = client.post('/api/transliterate-translate', json={'text': 'F39'})
    assert r.json()['transliteration'] == 'imAx'
    assert fake_sebashem == [('/v1/translate', 'imAx')]
    # The sign's reading with each of the translations; not a joint choice.
    assert r.json()['joint'] is False
    assert [p['transliteration'] for p in r.json()['alternatives']] == ['imAx', 'imAx']


def test_transliterate_and_translate_needs_hieroglyphs(fake_sebashem):
    assert client.post('/api/transliterate-translate', json={'text': '|R12'}).status_code == 422
    assert not fake_sebashem


def test_sebashem_gets_gardiner_codes(fake_sebashem):
    from app.sebashem import gardiner_mdc
    assert gardiner_mdc('mr-r:t') == 'U6-D21:X1'
    assert gardiner_mdc('|R12-imAx-nTr-!') == '|R12-F39-R8-!'
    # A code nobody knows goes as typed.
    assert gardiner_mdc('mr-iit') == 'U6-iit'
    client.post('/api/transliterate', json={'text': 'mr-r:t'})
    assert fake_sebashem == [('/v1/transliterate', 'U6-D21:X1')]


def test_translate_into_german_and_english(fake_sebashem):
    r = client.post('/api/translate', json={'text': 'Dd.n=f', 'languages': ['german', 'english']})
    assert r.status_code == 200, r.text
    data = r.json()
    # English first, whichever order they were asked in; the k-th choice pairs the k-th of each.
    assert data['languages'] == ['english', 'german']
    assert data['options'] == [['|R12 He said', 'Er sagte'], ['|R12 He spoke', 'Er sagte']]
    assert [b.get('target') for b in fake_sebashem.bodies] == [None, 'german']
    r = client.post('/api/translate', json={'text': 'Dd.n=f', 'languages': ['german']})
    assert (r.json()['text'], r.json()['options']) == ('Er sagte', [['Er sagte']])


def test_translate_rejects_other_languages(fake_sebashem):
    assert client.post('/api/translate', json={'text': 'Dd.n=f', 'languages': ['french']}).status_code == 422


def test_transliterate_and_translate_into_german(fake_sebashem):
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t-|R12-D21', 'languages': ['english', 'german']})
    assert r.status_code == 200, r.text
    data = r.json()
    assert fake_sebashem.bodies[0]['german'] is True
    assert data['options'] == [
        ['Dd.n.f |R12 iry pa.t', 'He said |R12 the noble', 'Er sagte |R12 der Adlige'],
        ['Dd.in.f |R12 iry pa.t', 'So he said |R12 the noble', 'Da sagte er |R12 der Adlige']]
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t', 'languages': ['german']})
    assert r.json()['options'][0] == ['Dd.n.f |R12 iry pa.t', 'Er sagte |R12 der Adlige']


def test_german_needs_a_newer_sebashem(fake_sebashem):
    fake_sebashem.missing.add('/v1/pipeline/joint')
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t', 'languages': ['german']})
    assert r.status_code == 422 and 'German' in r.json()['detail']


def test_known_words_is_passed_on_and_warns(fake_sebashem):
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t', 'known_words': True})
    assert fake_sebashem.bodies[0]['known_words'] is True
    assert r.json()['warnings'] == ['No reading uses only known words; this one has unknown words (pa.t)']
    r = client.post('/api/transliterate', json={'text': 'mr-r:t', 'known_words': True})
    assert fake_sebashem.bodies[1]['known_words'] is True
    r = client.post('/api/transliterate-translate', json={'text': 'mr-r:t'})
    assert 'known_words' not in fake_sebashem.bodies[2] and r.json()['warnings'] == []


def test_accurate_transliterator_is_passed_on(fake_sebashem):
    client.post('/api/transliterate-translate', json={'text': 'mr-r:t', 'transliterator': 'accurate'})
    client.post('/api/transliterate', json={'text': 'mr-r:t', 'transliterator': 'accurate'})
    client.post('/api/transliterate', json={'text': 'mr-r:t'})
    assert [b.get('transliterator') for b in fake_sebashem.bodies] == ['accurate', 'accurate', None]
    r = client.post('/api/transliterate', json={'text': 'mr-r:t', 'transliterator': 'slow'})
    assert r.status_code == 422
