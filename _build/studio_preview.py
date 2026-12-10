"""Compile the public renderers into small, inert draft-preview templates.

Python is used only at build/local-editor time. The Worker fills these templates
with the same pure JavaScript renderer used by the local editor.
"""
import copy
import json
import re
from pathlib import Path


def _region(html, class_name):
    match = re.search(r'<div\b[^>]*class="[^"\n]*\b' + re.escape(class_name) + r'\b[^"\n]*"[^>]*>', html)
    if not match:
        raise ValueError(f"Missing preview region: {class_name}")
    depth = 1
    for tag in re.finditer(r'</?div\b[^>]*>', html[match.end():]):
        depth += -1 if tag[0].startswith('</') else 1
        if not depth:
            return match.end(), match.end() + tag.start()
    raise ValueError(f"Unclosed preview region: {class_name}")


def _inner(html, class_name):
    start, end = _region(html, class_name)
    return html[start:end]


def _replace(html, class_name, value):
    start, end = _region(html, class_name)
    return html[:start] + value + html[end:]


def _inert(html):
    # CSP is also returned by the Worker; stripping executable content keeps the
    # srcdoc itself safe in a local editor and makes form/navigation behavior clear.
    html = re.sub(r'<script\b[^>]*>.*?</script\s*>', '', html, flags=re.S | re.I)
    html = re.sub(r'\s+on[a-z]+\s*=\s*(?:"[^"]*"|\x27[^\x27]*\x27)', '', html, flags=re.I)
    html = re.sub(r'<form\b[^>]*>', '<div class="form-sheet" aria-label="表單預覽，無法送出">', html, flags=re.I)
    html = re.sub(r'</form\s*>', '</div>', html, flags=re.I)
    html = re.sub(r'<(input|select|textarea|button)\b', r'<\1 disabled', html, flags=re.I)
    def anchor(match):
        tag = match[0]
        href = re.search(r'\bhref="([^"]*)"', tag)
        if href and not href[1].startswith('#'):
            tag = re.sub(r'\s+href="[^"]*"', '', tag)
            tag = re.sub(r'\s+target="[^"]*"', '', tag)
            tag += ' aria-disabled="true"'
        return tag
    return re.sub(r'<a\b[^>]*(?=>)', anchor, html, flags=re.I)


def compile_preview(lang):
    from build_all import render_home, render_waterproofing, series_rows
    from build_all2 import render_stone, render_epoxy, render_solution, L
    from build_all3 import render_article, render_about, render_contact, render_insights_index
    from content import COMPANY
    from studio import source
    original = source()
    fields = {}

    def marker(path, mode='text'):
        token = f"__STUDIO_F_{len(fields)}__"
        fields[token] = {'path': path, 'mode': mode}
        return token

    def marked(value, path):
        if isinstance(value, str):
            return marker(path, 'image' if path[-1] in ('hero', 'img', 'photo') else 'text')
        if isinstance(value, list):
            return [marked(child, path + [index]) for index, child in enumerate(value)]
        if isinstance(value, dict):
            return {key: marked(child, path + [key]) for key, child in value.items()}
        return value

    pages, fragments = {}, {}
    home = {key: marker(['home', lang, key], 'heading' if key == 'h1' else 'plain') for key in ('h1', 'lead')}
    media = {key: marker(['media', 'home', lang, key], 'image' if key == 'hero' else 'plain') for key in ('hero', 'alt')}
    pages['home'] = render_home(lang, copy=home, media=media)
    pages['waterproofing'] = render_waterproofing(lang, series=[])
    for page in ('waterproofing',):
        pages[page] = _replace(_replace(pages[page], 'jump', '__STUDIO_JUMP__'), 'schedule', '__STUDIO_ROWS__')

    # Row and list fragments are emitted by the public renderer, so CSS and
    # semantic structure track the published pages rather than a second layout.
    item = {'id': marker(['item', 'id'], 'plain'), 'name': marker(['item', 'name']),
            'tagline': marker(['item', 'tagline']), 'desc': marker(['item', 'desc']),
            'use': marker(['item', 'use']), 'feat': ['__STUDIO_FEATURES__'],
            'spec': [('__STUDIO_SPEC_KEY__', '__STUDIO_SPEC_VALUE__')], 'k': '__STUDIO_NUMBER__'}
    for kind in ('waterproofing', 'epoxy'):
        row = series_rows(lang, [item], L[lang]['h5a'], L[lang]['h5b'], L[lang]['h5c'], category=kind)
        row = row.replace('<li>__STUDIO_FEATURES__</li>', '__STUDIO_FEATURES_HTML__')
        row = row.replace('<div><span>__STUDIO_SPEC_KEY__</span><b>__STUDIO_SPEC_VALUE__</b></div>', '__STUDIO_SPEC_HTML__')
        row = row.replace(f'<span class="brief">{item["desc"]}</span>', '<span class="brief">__STUDIO_BRIEF__</span>')
        fragments[kind + 'Row'] = row

    epoxy = marked(original['epoxy'][lang], ['epoxy', lang])
    epoxy['series'], epoxy['faq'] = [], []
    pages['epoxy'] = _replace(_replace(_replace(render_epoxy(lang, data=epoxy), 'jump', '__STUDIO_JUMP__'), 'schedule', '__STUDIO_ROWS__'), 'qa', '__STUDIO_QA__')

    stone = original['stone'][lang]
    products = marked(stone['products'], ['stone', lang, 'products'])
    for index, product in enumerate(products):
        product['feat'] = [f'__STUDIO_STONE_FEATURE_{index}__']
    swatch = {'img': marker(['item', 'img'], 'image'), 'name': marker(['item', 'name'], 'plain'), 'code': marker(['item', 'code'], 'plain')}
    converted = {'STONE_PRODUCTS': products, 'STONE_SYSTEM': marked(stone['steps'], ['stone', lang, 'steps']), 'STONE_SWATCHES': [swatch]}
    stone_html = render_stone(lang, data=converted)
    fragments['swatch'] = _inner(stone_html, 'swgrid')
    stone_html = _replace(stone_html, 'swgrid', '__STUDIO_SWATCHES__')
    for index in range(len(products)):
        stone_html = stone_html.replace(f'<li>__STUDIO_STONE_FEATURE_{index}__</li>', f'__STUDIO_STONE_FEATURES_{index}__')
        stone_html = stone_html.replace(f'<span class="brief">{products[index]["desc"]}</span>', f'<span class="brief">__STUDIO_STONE_BRIEF_{index}__</span>')
    pages['stone'] = stone_html

    # Build the article/solution body fragments from genuine renderer output.
    # Their conditional paragraphs, lists and tables are joined only after each
    # user-provided value has been escaped by preview.js.
    section = {'h': '__STUDIO_SECTION_HEADING__', 'p': [], 'list': [], 'table': None, 'link': None}
    article_seed = {'slug': 'studio-draft', 'date': '2026-01-01', 'title': '', 'desc': '', 'kw': '',
                    'hero': '/assets/img/photo/hero-4.jpg', 'lead': '', 'sections': []}
    article_seed.update(original['articles'][lang][0] if original['articles'][lang] else {})
    article = marked(article_seed, ['entry'])
    article['slug'], article['sections'] = 'studio-draft', []
    solution = marked(original['solutions'][lang][0], ['entry'])
    solution['slug'], solution['sections'] = original['solutions'][lang][0]['slug'], []
    def body(kind, entry, sec):
        record = dict(entry, sections=[sec])
        html = render_article(lang, record, 0, [record]) if kind == 'article' else render_solution(lang, record, [record])
        return _inner(html, 'doc')
    for kind, entry in (('article', article), ('solution', solution)):
        baseline = body(kind, entry, section)
        fragments[kind + 'Section'] = baseline.replace('</h2>', '</h2>__STUDIO_PARAGRAPHS__', 1) if kind == 'article' else baseline.replace('</h2>', '</h2>__STUDIO_SECTION_BODY__', 1)
        listed = body(kind, entry, dict(section, list=['__STUDIO_LIST_ITEM__']))
        tabled = body(kind, entry, dict(section, table={'head': ['__STUDIO_TABLE_HEAD__'], 'rows': [['__STUDIO_TABLE_CELL__']]}))
        if kind == 'article':
            fragments[kind + 'List'] = listed[len(baseline):]
            fragments[kind + 'Table'] = tabled[len(baseline):]
        else:
            fragments[kind + 'List'] = re.search(r'<ul\b.*?</ul>', listed, flags=re.S)[0]
            fragments[kind + 'Table'] = '<div class="tbl-wrap" style="margin-top:14px">' + _inner(tabled, 'tbl-wrap') + '</div>'
        fragments[kind + 'List'] = fragments[kind + 'List'].replace('<li>__STUDIO_LIST_ITEM__</li>', '__STUDIO_LIST_HTML__')
        fragments[kind + 'Table'] = fragments[kind + 'Table'].replace('<th>__STUDIO_TABLE_HEAD__</th>', '__STUDIO_TABLE_HEAD_HTML__').replace('<tr><td>__STUDIO_TABLE_CELL__</td></tr>', '__STUDIO_TABLE_ROWS_HTML__')
    for slug in [entry['slug'] for entry in original['solutions'][lang]]:
        current = dict(solution, slug=slug)
        html = render_solution(lang, current, [current])
        pages['solutions/' + slug] = _replace(_replace(html, 'doc', '__STUDIO_BODY__'), 'index', '__STUDIO_RELATED__')
    other_solution = marked(original['solutions'][lang][1], ['item'])
    other_solution['slug'] = 'bathroom-waterproofing' if solution['slug'] != 'bathroom-waterproofing' else 'roof-waterproofing'
    fragments['solutionRelated'] = _inner(render_solution(lang, solution, [solution, other_solution]), 'index')
    article_html = render_article(lang, article, 0, [article])
    pages['articles'] = _replace(_replace(article_html, 'doc', '__STUDIO_BODY__'), 'index', '__STUDIO_RELATED__')
    other_article = marked(article_seed, ['item'])
    other_article['slug'] = 'studio-other'
    fragments['articleRelated'] = _inner(render_article(lang, article, 0, [article, other_article]), 'index')
    # The article number is decorative, but it should match the current list.
    pages['articles'] = pages['articles'].replace('TN-01', 'TN-__STUDIO_ARTICLE_NUMBER__').replace('PH-31', 'PH-__STUDIO_PHOTO_NUMBER__')
    fragments['articleRelated'] = fragments['articleRelated'].replace('TN-02', 'TN-__STUDIO_ITEM_NUMBER__')
    list_article = marked(article_seed, ['item'])
    list_article['slug'] = 'studio-list'
    fragments['articleCard'] = _inner(render_insights_index(lang, articles=[list_article]), 'posts').replace('TN-01', 'TN-__STUDIO_ITEM_NUMBER__')
    pages['insights'] = _replace(render_insights_index(lang, articles=[]), 'posts', '__STUDIO_POSTS__')
    pages['about'], pages['contact'] = render_about(lang), render_contact(lang)

    company_tokens = {
        'NAME_ZH': marker(['company', 'name_zh'], 'plain'), 'NAME_EN': marker(['company', 'name_en'], 'plain'),
        'TAX': marker(['company', 'tax_id'], 'plain'), 'EMAIL': marker(['company', 'email'], 'plain'),
        'POSTCODE': marker(['company', 'postcode'], 'plain'), 'ADDR_ZH': marker(['company', 'address_zh'], 'plain'),
        'LD_STREET': marker(['company', 'ld_street'], 'plain'), 'LD_DISTRICT': marker(['company', 'ld_district'], 'plain'),
        'LD_CITY': marker(['company', 'ld_city'], 'plain')}
    for key in ('tel1', 'tel2', 'fax'):
        company_tokens[key.upper()] = marker(['company', key], 'plain')
        company_tokens[key.upper() + '_INTL'] = marker(['company', key], 'international')
    company_tokens['ADDR_ZH_FULL'] = company_tokens['POSTCODE'] + ' ' + company_tokens['ADDR_ZH']
    address_en = marker(['company', 'address_en'], 'plain')
    company_tokens['ADDR_EN'] = address_en + ', Taiwan'
    company_tokens['ADDR_EN_FULL'] = address_en + ' ' + company_tokens['POSTCODE'] + ', Taiwan'
    def finish(html, *, page=False, key=''):
        html = _inert(html)
        for name, token in company_tokens.items():
            html = html.replace('%%' + name + '%%', token)
        for name, token in (('name_zh', company_tokens['NAME_ZH']), ('name_en', company_tokens['NAME_EN'])):
            html = html.replace(COMPANY[name], token)
        html = re.sub(r'%%([A-Za-z0-9_]+)%%', lambda m: '__STUDIO_' + m[1] + '__', html)
        # Renderers prepend relative asset prefixes; image fields resolve to
        # absolute public or authenticated staged-image URLs at request time.
        for token, field in fields.items():
            if field['mode'] == 'image':
                html = re.sub(r'(?:(?:\.\./)*assets/img/|(?:\.\./)*)' + re.escape(token), token, html)
        if page:
            base = ('/en/' if lang == 'en' else '/') + ('insights/' if key in ('articles', 'insights') else '')
            html = html.replace('<head>', f'<head><base href="{base}">', 1)
        return html
    return {'version': 2, 'lang': lang, 'fields': fields,
            'defaults': {'company': copy.deepcopy(original['company']), 'media': copy.deepcopy(original['media'])},
            'defaultCounts': {'swatches': len(original['stone']['zh']['swatches']),
                              'systems': len([item for item in original['epoxy']['zh']['series'] if item['id'] not in ('primer', 'body')])},
            'pages': {key: finish(value, page=True, key=key) for key, value in pages.items()},
            'fragments': {key: finish(value) for key, value in fragments.items()}}


def build_previews(output):
    output = Path(output)
    output.mkdir(exist_ok=True)
    for lang in ('zh', 'en'):
        bundle = compile_preview(lang)
        (output / f'templates_{lang}.json').write_text(json.dumps(bundle, ensure_ascii=False), encoding='utf-8')
        # Keep familiar paths useful for deployment debugging; the API fills
        # the matching JSON bundle to produce the actual draft preview.
        for key in ('home', 'waterproofing'):
            (output / f'{key}_{lang}.html').write_text(bundle['pages'][key], encoding='utf-8')
