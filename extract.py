"""Bounded, offline document extraction; no uploaded markup reaches the reader."""
import json, sys, zipfile, posixpath, subprocess, os, re
from html.parser import HTMLParser
from xml.etree import ElementTree as ET
MAX_TEXT = 2_000_000
MAX_MEMBER = 30_000_000
BOLD, ITALIC, SUP, SUB = 1, 2, 4, 8
INLINE = {'span', 'a', 'em', 'i', 'b', 'strong', 'small', 'big', 'sup', 'sub', 'font', 'u', 's', 'abbr', 'cite', 'code', 'q', 'mark', 'del', 'ins', 'tt', 'var', 'kbd', 'label'}
VOID = {'br', 'img', 'hr', 'meta', 'link', 'input', 'col', 'area', 'base', 'wbr', 'source', 'param', 'embed', 'image'}


def _parse_style_attr(style, mask):
    """Apply inline CSS font-weight / font-style / vertical-align declarations onto mask."""
    for decl in style.split(';'):
        if ':' not in decl: continue
        prop, val = decl.split(':', 1)
        prop, val = prop.strip().lower(), val.strip().lower().split('!')[0].strip()
        if prop == 'font-style':
            if val in ('italic', 'oblique'): mask |= ITALIC
            elif val == 'normal': mask &= ~ITALIC
        elif prop == 'font-weight':
            if val in ('bold', 'bolder') or (val.isdigit() and int(val) >= 600): mask |= BOLD
            elif val in ('normal', 'lighter') or (val.isdigit() and int(val) < 600): mask &= ~BOLD
        elif prop == 'vertical-align':
            if val == 'super': mask = (mask & ~SUB) | SUP
            elif val == 'sub': mask = (mask & ~SUP) | SUB
            elif val == 'baseline': mask &= ~(SUP | SUB)
    return mask


def _merge_styles(runs):
    """Collapse contiguous runs into sorted, non-overlapping [start, end, mask] tuples."""
    out, pos = [], 0
    for text, mask in runs:
        if not text: continue
        end = pos + len(text)
        if mask:
            if out and out[-1][1] == pos and out[-1][2] == mask:
                out[-1][1] = end
            else:
                out.append([pos, end, mask])
        pos = end
    return out


def clean_styled(runs):
    """Clean text identically to clean(), while tracking bold/italic masks per character."""
    lines, cur = [], []
    for text, mask in runs:
        if not text: continue
        text = text.replace('\x00', '')
        parts = text.splitlines(True)
        for part in parts:
            ended = part.endswith(('\n', '\r'))
            body = part.rstrip('\r\n')
            if body: cur.append((body, mask))
            if ended:
                lines.append(cur)
                cur = []
    if cur: lines.append(cur)

    out = []  # list of (plain_str, list_of_(char_run, mask))
    for raw_line in lines:
        tokens = []  # list of (ws_mask_before, word_runs_list)
        word, ws_mask, in_ws = [], None, True
        for text, mask in raw_line:
            i, n = 0, len(text)
            while i < n:
                if text[i].isspace():
                    if not in_ws and word:
                        tokens.append((ws_mask if ws_mask is not None else 0, word))
                        word, ws_mask = [], None
                    in_ws = True
                    ws_mask = mask if ws_mask is None else (ws_mask & mask)
                    while i < n and text[i].isspace(): i += 1
                else:
                    j = i
                    while j < n and not text[j].isspace(): j += 1
                    word.append((text[i:j], mask))
                    in_ws = False
                    i = j
        if word: tokens.append((ws_mask if ws_mask is not None else 0, word))
        if not tokens: continue

        line_runs = []
        for idx, (sep_mask, tok) in enumerate(tokens):
            if idx:
                prev_m = line_runs[-1][1]
                next_m = tok[0][1]
                line_runs.append((' ', prev_m & sep_mask & next_m))
            line_runs.extend(tok)
        line_str = ''.join(t for t, _ in line_runs)

        if out and _continues(out[-1][0], line_str):
            prev_str, prev_runs = out[-1]
            if prev_str.endswith('-') and line_str[:1].islower():
                # Trim the trailing hyphen from the last non-empty run
                while prev_runs and not prev_runs[-1][0]: prev_runs.pop()
                if prev_runs:
                    t, m = prev_runs[-1]
                    if len(t) == 1: prev_runs.pop()
                    else: prev_runs[-1] = (t[:-1], m)
                out[-1] = (prev_str[:-1] + line_str, prev_runs + line_runs)
            else:
                space_mask = (prev_runs[-1][1] if prev_runs else 0) & line_runs[0][1]
                out[-1] = (prev_str + ' ' + line_str, prev_runs + [(' ', space_mask)] + line_runs)
        else:
            out.append((line_str, line_runs))

    joined_runs = []
    for idx, (_, para_runs) in enumerate(out):
        if idx: joined_runs.append(('\n\n', 0))
        joined_runs.extend(para_runs)
    return ''.join(t for t, _ in joined_runs), _merge_styles(joined_runs)


class Text(HTMLParser):
    """Text per block; h1-h3 headings start a new section so an article becomes topics."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts, self.skip, self.sections, self.heading, self.title = [], 0, [], None, ''
        self.stack = []
    def _mask(self):
        return self.stack[-1][1] if self.stack else 0
    def flush(self):
        text, styles = clean_styled(self.parts)
        # A heading followed directly by another heading (chapter title, then scene heading) still counts: keep it with empty text.
        if text or (self.title and (not self.sections or self.sections[-1]['title'] != self.title)):
            sec = {'title': self.title or ('Início' if not self.sections else f'Parte {len(self.sections)+1}'), 'text': text}
            if styles: sec['styles'] = styles
            self.sections.append(sec)
        self.parts = []
    def handle_starttag(self, tag, attrs):
        if tag in ('script', 'style', 'head', 'noscript', 'title'): self.skip += 1
        if tag not in VOID:
            mask = self._mask()
            if tag in ('b', 'strong', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'): mask |= BOLD
            elif tag in ('i', 'em', 'cite', 'var', 'dfn'): mask |= ITALIC
            elif tag == 'sup': mask = (mask & ~SUB) | SUP
            elif tag == 'sub': mask = (mask & ~SUP) | SUB
            attr_map = dict(attrs)
            if 'style' in attr_map: mask = _parse_style_attr(attr_map['style'], mask)
            self.stack.append((tag, mask))
        if self.skip: return
        if tag in ('h1', 'h2', 'h3'): self.flush(); self.heading = []
        elif self.heading is not None: self.heading.append(' ')  # place / date spans inside a heading are separate words
        elif tag in ('p', 'br', 'div', 'li', 'section', 'h4', 'h5', 'h6', 'blockquote', 'tr'): self.parts.append(('\n', 0))
    def handle_endtag(self, tag):
        if tag not in VOID:
            for i in range(len(self.stack) - 1, -1, -1):
                if self.stack[i][0] == tag:
                    del self.stack[i:]
                    break
        if tag in ('script', 'style', 'head', 'noscript', 'title'): self.skip = max(0, self.skip - 1)
        if self.skip: return
        if tag in ('h1', 'h2', 'h3') and self.heading is not None:
            self.title = ' '.join(''.join(self.heading).split())[:200]; self.heading = None
        elif tag in ('p', 'div', 'li', 'section', 'h4', 'h5', 'h6', 'blockquote', 'tr'): self.parts.append(('\n', 0))
    def handle_data(self, data):
        if self.skip: return
        # Newlines inside HTML text are just whitespace (Word/EPUB wrap lines); only block tags end a paragraph.
        data = data.replace('\r', ' ').replace('\n', ' ')
        if self.heading is not None: self.heading.append(data)
        else: self.parts.append((data, self._mask()))
    def text(self): return clean_styled(self.parts)[0]
    def topics(self):
        self.flush(); return self.sections

def clean(text):
    """Paragraphs from lines. Lines broken mid-sentence (PDF text, one block per visual line in converted EPUBs) are
    joined back: a line that does not end a sentence, followed by one starting in lower case or with trailing punctuation."""
    out = []
    for line in (' '.join(p.split()) for p in text.replace('\x00', '').splitlines()):
        if not line: continue
        if out and _continues(out[-1], line):
            out[-1] = out[-1][:-1] + line if out[-1].endswith('-') and line[:1].islower() else out[-1] + ' ' + line
        else: out.append(line)
    return '\n\n'.join(out)

def _continues(prev, line):
    if prev[-1] in '.!?…:;"»”)' and not prev.endswith('-'): return False
    return line[:1].islower() or line[:1] in ',;:)»”' or (prev.endswith('-') and line[:1].isalpha())

def html_styled(text):
    """Extract cleaned plain text plus merged bold/italic [start, end, mask] ranges."""
    pieces, styles, pos = [], [], 0
    for s in html_topics(text):
        title = s['title'] if s['title'] not in ('Início',) and not s['title'].startswith('Parte ') else ''
        body = s['text']
        if title and body:
            part = title + '\n\n' + body
            body_offset = len(title) + 2
        elif title:
            part = title
            body_offset = 0
        elif body:
            part = body
            body_offset = 0
        else:
            continue
        if pieces:
            pieces.append('\n\n')
            pos += 2
        if title:
            styles.append([pos, pos + len(title), BOLD])
        for a, b, m in s.get('styles', []):
            styles.append([pos + body_offset + a, pos + body_offset + b, m])
        pieces.append(part)
        pos += len(part)
    return ''.join(pieces), styles

def html_text(text):
    return html_styled(text)[0]

def html_topics(text):
    p = Text(); p.feed(text); return p.topics()

def safe_zip(file):
    z = zipfile.ZipFile(file)
    members = z.infolist()
    if len(members) > 5000 or sum(x.file_size for x in members) > 200_000_000: raise ValueError('Ficheiro comprimido demasiado grande.')
    if any(x.file_size > MAX_MEMBER or x.file_size > max(1, x.compress_size) * 1000 for x in members): raise ValueError('Ficheiro comprimido expande demasiado.')
    return z

def toc_labels(z, opf, base):
    """Chapter names from the book's own table of contents (EPUB 3 nav, else EPUB 2 NCX): zip path -> label."""
    from urllib.parse import unquote
    items = [x.attrib for x in opf.iter() if x.tag.endswith('}item')]
    nav = next((i['href'] for i in items if 'nav' in i.get('properties', '').split()), None)
    ncx = next((i['href'] for i in items if i.get('media-type') == 'application/x-dtbncx+xml'), None)
    labels = {}
    def add(doc, href, label):
        name = posixpath.normpath(posixpath.join(posixpath.dirname(doc), unquote(href.split('#')[0])))
        label = ' '.join(label.split())
        if label and name not in labels: labels[name] = label[:200]
    try:
        if nav:
            doc = posixpath.normpath(posixpath.join(base, unquote(nav))); root = ET.fromstring(z.read(doc))
            toc = next((n for n in root.iter() if n.tag.endswith('}nav') and 'toc' in n.attrib.get('{http://www.idpf.org/2007/ops}type', 'toc')), None)
            for a in (toc.iter() if toc is not None else []):
                if a.tag.endswith('}a') and a.attrib.get('href'): add(doc, a.attrib['href'], ''.join(a.itertext()))
        elif ncx:
            doc = posixpath.normpath(posixpath.join(base, unquote(ncx))); root = ET.fromstring(z.read(doc))
            for point in root.iter():
                if point.tag.endswith('}navPoint'):
                    text = next((''.join(t.itertext()) for t in point.iter() if t.tag.endswith('}text')), '')
                    src = next((c.attrib.get('src', '') for c in point if c.tag.endswith('}content')), '')
                    if src: add(doc, src, text)
    except Exception: pass
    return labels

def _section(title, text, styles=None, **extra):
    sec = {'title': title, 'text': text, **extra}
    if styles: sec['styles'] = styles
    return sec

def _rpr_mask(el, mask):
    """Update bold/italic/superscript/subscript mask from a Word <w:rPr> element."""
    if el is None: return mask
    for child in el:
        local = child.tag.rsplit('}', 1)[-1]
        if local in ('b', 'i'):
            bit = BOLD if local == 'b' else ITALIC
            val = next((v for k, v in child.attrib.items() if k.rsplit('}', 1)[-1] == 'val'), None)
            if val is not None and val.lower() in ('0', 'false', 'off'): mask &= ~bit
            else: mask |= bit
        elif local == 'vertAlign':
            val = next((v for k, v in child.attrib.items() if k.rsplit('}', 1)[-1] == 'val'), '').lower()
            if val == 'superscript': mask = (mask & ~SUB) | SUP
            elif val == 'subscript': mask = (mask & ~SUP) | SUB
            elif val == 'baseline': mask &= ~(SUP | SUB)
    return mask

def _docx_extract(z):
    """Extract cleaned text and bold/italic ranges from a DOCX archive."""
    style_masks = {}
    if 'word/styles.xml' in z.namelist():
        try:
            sroot = ET.fromstring(z.read('word/styles.xml'))
            for st in sroot.iter():
                if not st.tag.endswith('}style'): continue
                sid = next((v for k, v in st.attrib.items() if k.rsplit('}', 1)[-1] == 'styleId'), None)
                if not sid: continue
                m = 0
                name_el = next((c for c in st if c.tag.endswith('}name')), None)
                sname = next((v for k, v in (name_el.attrib.items() if name_el is not None else ()) if k.rsplit('}', 1)[-1] == 'val'), '')
                if re.match(r'^(heading\s*\d+|title|subtitle)$', sname, re.I): m |= BOLD
                rpr = next((c for c in st if c.tag.endswith('}rPr')), None)
                style_masks[sid] = _rpr_mask(rpr, m)
        except Exception: pass
    root = ET.fromstring(z.read('word/document.xml'))
    runs = []
    for p in root.iter():
        if not p.tag.endswith('}p'): continue
        pmask = 0
        ppr = next((c for c in p if c.tag.endswith('}pPr')), None)
        if ppr is not None:
            pst = next((c for c in ppr if c.tag.endswith('}pStyle')), None)
            if pst is not None:
                sid = next((v for k, v in pst.attrib.items() if k.rsplit('}', 1)[-1] == 'val'), '')
                pmask = style_masks.get(sid, BOLD if re.match(r'^(Heading\d+|Title)$', sid, re.I) else 0)
            pmask = _rpr_mask(next((c for c in ppr if c.tag.endswith('}rPr')), None), pmask)
        for r in p.iter():
            if not r.tag.endswith('}r'): continue
            rmask = _rpr_mask(next((c for c in r if c.tag.endswith('}rPr')), None), pmask)
            for node in r:
                tag = node.tag.rsplit('}', 1)[-1]
                if tag == 't' and node.text: runs.append((node.text, rmask))
                elif tag == 'tab': runs.append((' ', rmask))
                elif tag in ('br', 'cr'): runs.append(('\n', 0))
        runs.append(('\n', 0))
    return clean_styled(runs)

_MD_INLINE = re.compile(
    r'(\*\*\*|___)(?=\S)(.+?)(?<=\S)\1'
    r'|(\*\*|__)(?=\S)(.+?)(?<=\S)\3'
    r'|\*(?=\S)([^*]+?)(?<=\S)\*'
    r'|(?<![\w])_(?=\S)([^_]+?)(?<=\S)_(?![\w])'
)

def _md_runs(text, base_mask=0):
    runs, pos = [], 0
    for m in _MD_INLINE.finditer(text):
        if m.start() > pos: runs.append((text[pos:m.start()], base_mask))
        if m.group(2) is not None: runs.extend(_md_runs(m.group(2), base_mask | BOLD | ITALIC))
        elif m.group(4) is not None: runs.extend(_md_runs(m.group(4), base_mask | BOLD))
        elif m.group(5) is not None: runs.extend(_md_runs(m.group(5), base_mask | ITALIC))
        elif m.group(6) is not None: runs.extend(_md_runs(m.group(6), base_mask | ITALIC))
        pos = m.end()
    if pos < len(text): runs.append((text[pos:], base_mask))
    return runs

def _markdown_extract(text):
    runs = []
    for line in text.splitlines():
        hm = re.match(r'^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$', line)
        if hm:
            runs.extend(_md_runs(hm.group(1), BOLD))
        else:
            runs.extend(_md_runs(line, 0))
        runs.append(('\n', 0))
    return clean_styled(runs)

def epub(z, unpack=None):
    container = ET.fromstring(z.read('META-INF/container.xml'))
    rootfile = next(x for x in container.iter() if x.tag.endswith('rootfile')).attrib['full-path']
    opf = ET.fromstring(z.read(rootfile)); base = posixpath.dirname(rootfile)
    title = next((x.text for x in opf.iter() if x.tag.endswith('}title') and x.text), 'Livro EPUB')
    manifest = {x.attrib['id']: x.attrib.get('href', '') for x in opf.iter() if x.tag.endswith('}item')}
    types = {x.attrib['id']: x.attrib.get('media-type', '') for x in opf.iter() if x.tag.endswith('}item')}
    from urllib.parse import unquote
    labels = toc_labels(z, opf, base)
    sections = []; page = -1
    for item in opf.iter():
        if not item.tag.endswith('}itemref'): continue
        href = manifest.get(item.attrib.get('idref'), '').split('#')[0]
        if not href: continue
        if 'html' in types.get(item.attrib.get('idref'), ''): page += 1  # Kavita's page = index among the XHTML documents of the spine
        name = posixpath.normpath(posixpath.join(base, unquote(href)))
        if name.startswith('../') or name.startswith('/'): raise ValueError('Caminho EPUB inválido.')
        source = z.read(name).decode('utf-8', errors='replace'); text, styles = html_styled(source)
        if text:
            sections.append(_section(labels.get(name) or text.split('\n')[0][:100] or f'Capítulo {len(sections)+1}', text, styles, href=name, page=max(page, 0)))
    doc = {'title': title, 'sections': sections}
    if unpack:
        # The author's edition (XHTML, CSS, fonts, images) for the "edição do livro" reading mode; safe_zip already bounded sizes.
        for m in z.infolist():
            target = posixpath.normpath(m.filename)
            if m.is_dir() or target.startswith(('../', '/')) or target == '..' or '\\' in target: continue
            dest = os.path.join(unpack, *target.split('/'))
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest, 'wb') as f: f.write(z.read(m))
        doc['book'] = True
    return doc

def extract(file, name, depth=0, unpack=None):
    ext = os.path.splitext(name.lower())[1]
    if ext == '.pdf':
        result = subprocess.run(['pdftotext', file, '-'], capture_output=True, timeout=60)
        if result.returncode: raise ValueError('Não foi possível ler este PDF.')
        if len(result.stdout) > 15_000_000: raise ValueError('PDF demasiado extenso.')
        pages = result.stdout.decode('utf-8', errors='replace').split('\f')
        doc = {'title': os.path.splitext(os.path.basename(name))[0], 'sections': [_section(f'Página {i+1}', clean(t), page=i + 1) for i,t in enumerate(pages) if t.strip()]}
        if not doc['sections']: raise ValueError('Este PDF não contém texto selecionável. Precisa de OCR.')
        return doc
    if ext in ('.epub', '.docx', '.zip'):
        with safe_zip(file) as z:
            if 'META-INF/container.xml' in z.namelist(): return epub(z, unpack)
            if 'word/document.xml' in z.namelist():
                text, styles = _docx_extract(z)
                return {'title': os.path.splitext(os.path.basename(name))[0], 'sections': [_section('Documento', text, styles)]}
            if depth: raise ValueError('Formato de ficheiro não suportado.')
            supported = [x for x in z.namelist() if os.path.splitext(x.lower())[1] in ('.epub', '.pdf', '.docx', '.txt', '.md') and not x.startswith('__MACOSX/')]
            if not supported: raise ValueError('O livro não contém EPUB, PDF, DOCX ou TXT legível.')
            import tempfile
            with tempfile.TemporaryDirectory() as temp:
                target = os.path.join(temp, 'book' + os.path.splitext(supported[0])[1])
                with open(target, 'wb') as f: f.write(z.read(supported[0]))
                return extract(target, supported[0], depth+1, unpack)
    if ext in ('.html', '.htm'):
        with open(file, 'rb') as f: data = f.read(10_000_001)
        if len(data) > 10_000_000: raise ValueError('Página demasiado grande.')
        source = data.decode('utf-8', errors='replace')
        found = re.search(r'<title[^>]*>(.*?)</title>', source, re.I | re.S)
        title = html_text(found.group(1)).replace('\n', ' ') if found else os.path.splitext(os.path.basename(name))[0]
        # One section per article: headings stay in the text as their own paragraphs, so the whole piece reads top to bottom.
        text, styles = html_styled(source)
        return {'title': title[:300] or 'Artigo', 'sections': [_section('Artigo', text, styles)]}
    if ext in ('.txt', '.md'):
        with open(file, 'rb') as f: data = f.read(10_000_001)
        if len(data) > 10_000_000: raise ValueError('Texto demasiado grande.')
        try: raw = data.decode('utf-8-sig')
        except UnicodeDecodeError: raw = data.decode('cp1252', errors='replace')
        text, styles = _markdown_extract(raw) if ext == '.md' else (clean(raw), [])
        return {'title': os.path.splitext(os.path.basename(name))[0], 'sections': [_section('Texto', text, styles)]}
    raise ValueError('Formato não suportado. Usa EPUB, PDF, DOCX, HTML ou TXT.')

class Anchors(HTMLParser):
    """Each block that holds text, with the xpath Kavita stores as bookScrollId ("//body/div[1]/p[3]", or id("x")/p[2])."""
    def __init__(self):
        super().__init__(convert_charrefs=True); self.stack, self.out = [], []
    def handle_starttag(self, tag, attrs):
        if tag in VOID: return
        if tag == 'body': self.stack = [{'tag': 'body', 'n': {}, 'xpath': '//body', 'idpath': None}]; return
        if not self.stack: return
        up = self.stack[-1]; n = up['n'][tag] = up['n'].get(tag, 0) + 1; own = dict(attrs).get('id')
        self.stack.append({'tag': tag, 'n': {}, 'xpath': f"{up['xpath']}/{tag}[{n}]", 'idpath': f'id("{own}")' if own else up['idpath'] and f"{up['idpath']}/{tag}[{n}]"})
    def handle_endtag(self, tag):
        if tag in VOID: return
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i]['tag'] == tag: del self.stack[i:]; return
    def handle_data(self, data):
        if len(self.stack) < 2: return
        block = next(e for e in reversed(self.stack) if e['tag'] not in INLINE)
        if 'text' not in block:
            if not data.strip(): return
            block['text'] = ''; self.out.append(block)
        if len(block['text']) < 200: block['text'] += data
    def result(self): return [{'xpath': b['xpath'], 'idpath': b['idpath'], 'text': ' '.join(b['text'].split())[:60]} for b in self.out]

if __name__ == '__main__' and sys.argv[1] == '--anchors':
    p = Anchors(); p.feed(open(sys.argv[2], encoding='utf-8', errors='replace').read(MAX_MEMBER)); print(json.dumps(p.result(), ensure_ascii=False))
elif __name__ == '__main__':
    try:
        doc = extract(sys.argv[1], sys.argv[2], unpack=sys.argv[3] if len(sys.argv) > 3 else None)
        if not doc['sections'] or not any(s['text'].strip() for s in doc['sections']): raise ValueError('O documento não contém texto legível.')
        if sum(len(s['text']) for s in doc['sections']) > MAX_TEXT: raise ValueError('Documento demasiado extenso (máximo dois milhões de caracteres).')
        print(json.dumps(doc, ensure_ascii=False))
    except Exception as error:
        print(json.dumps({'error': str(error) if isinstance(error, ValueError) else 'Não foi possível extrair o texto deste documento.'}, ensure_ascii=False)); sys.exit(1)
