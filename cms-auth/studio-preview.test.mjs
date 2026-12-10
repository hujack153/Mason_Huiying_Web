import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {setup} from "./test-fixture.mjs";
import {validate} from "./content-model.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const bundledPython = join(process.env.USERPROFILE || "", ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe");
const python = process.env.PYTHON || (existsSync(bundledPython) ? bundledPython : process.platform === "win32" ? "python" : "python3");

test("every editable page previews current company drafts with inert public templates", async () => {
  const app = setup();
  try {
    await app.login();
    const data = (await (await app.request("/admin/api/state")).json()).source;
    const oldCompany = structuredClone(data.company);
    data.company.name_zh = "預覽專用草稿公司";
    data.company.tel1 = "02-99998888";
    data.company.address_zh = "預覽測試地址";
    const sourceHead = app.fixture.head;
    let count = 0;
    for (const lang of ["zh", "en"]) {
      for (const page of ["home", "waterproofing", "stone", "epoxy", "articles", "solutions", "about", "contact", "insights"]) {
        const entries = ["articles", "solutions"].includes(page) ? data[page][lang].map(item => item.slug) : [undefined];
        for (const entry of entries) {
          const response = await app.request("/admin/api/preview", {data: {data, page, lang, entry}});
          assert.equal(response.status, 200, `${page}/${lang}/${entry}`);
          assert.match(response.headers.get("Content-Security-Policy"), /script-src 'none'/);
          const html = await response.text();
          assert(html.includes(data.company.name_zh), page);
          assert(/02-99998888|\+886-2-99998888/.test(html), page);
          assert(!html.includes(oldCompany.tel1), page);
          assert(!html.includes(oldCompany.address_zh), page);
          assert(!html.includes(oldCompany.name_zh), page);
          assert(!/__STUDIO_/.test(html), page);
          assert(!/<script\b|<form\b|\bon(?:click|load|error)=/i.test(html), page);
          assert(!/<a\b[^>]*href="(?!#)/i.test(html), page);
          assert.match(html, /assets\/css\/site\.css/);
          count++;
        }
      }
    }
    assert.equal(count, 30);
    assert.equal(app.fixture.head, sourceHead);
    assert.equal(app.fixture.writes.length, 0, "Preview must never save or publish");
  } finally { app.restore(); }
});

test("normal comparison symbols and HTML-looking text remain escaped in structured previews", async () => {
  const app = setup();
  try {
    await app.login();
    const data = (await (await app.request("/admin/api/state")).json()).source;
    const text = '濕度 < 10% 且 > 2% <script>previewInjected</script> "安全"';
    data.epoxy.zh.series[0].spec[0].v = text;
    data.stone.zh.products[0].desc = text;
    data.articles.zh[0].sections[0].h = text;
    data.solutions.zh[0].sections[0].p = [text];
    validate(data);
    for (const page of ["epoxy", "stone", "articles", "solutions"]) {
      const entry = ["articles", "solutions"].includes(page) ? data[page].zh[0].slug : undefined;
      const response = await app.request("/admin/api/preview", {data: {data, page, lang: "zh", entry}});
      assert.equal(response.status, 200);
      const html = await response.text();
      assert(html.includes("&lt; 10%"), page);
      assert(html.includes("&lt;script&gt;previewInjected&lt;/script&gt;"), page);
      assert(!html.includes("<script>previewInjected"), page);
    }
    data.epoxy.zh.series[0].spec[0].v = null;
    const invalid = await app.request("/admin/api/check", {data: {data, sections: ["epoxy"]}});
    assert.equal(invalid.status, 400);
    const error = await invalid.json();
    assert.deepEqual(error.fieldPath, ["epoxy", "zh", "series", 0, "spec", 0, "v"]);
    assert.match(error.error, /環氧地坪.*中文.*規格數值/);
  } finally { app.restore(); }
});

test("draft preview supports repeated content and staged images without exposing executable links", async () => {
  const app = setup();
  try {
    await app.login();
    const data = (await (await app.request("/admin/api/state")).json()).source;
    const entry = data.solutions.zh[0];
    entry.photo = "uploads/" + "a".repeat(32) + ".png";
    entry.sections = [{h: "自訂草稿標題", p: ["第一段", "第二段"], list: ["第一點", "第二點"],
      table: {head: ["項目", "數值"], rows: [{cells: ["濕度", "< 10%"]}]},
      link: {text: "草稿連結", href: "https://example.com/"}}];
    const response = await app.request("/admin/api/preview", {data: {data, page: "solutions", entry: entry.slug, lang: "zh"}});
    assert.equal(response.status, 200);
    const html = await response.text();
    for (const text of ["自訂草稿標題", "第一段", "第二段", "第一點", "第二點", "&lt; 10%", "草稿連結"]) assert(html.includes(text), text);
    assert(html.includes("/admin/api/media?path=%2Fassets%2Fimg%2Fuploads%2F"));
    assert(!html.includes('href="https://example.com/"'));
    entry.photo = "https://example.com/tracker.png";
    assert.equal((await app.request("/admin/api/preview", {data: {data, page: "solutions", entry: entry.slug, lang: "zh"}})).status, 400);
  } finally { app.restore(); }
});

test("local editor uses the same validator and public rendering escapes ordinary specification text", () => {
  const code = `
import sys, json, copy
sys.path.insert(0, '_build')
import studio
from content import inline, _spec, _sections
from build_all2 import render_epoxy
from build_all3 import render_article
data=studio.source()
data['company']['email']='not-an-email'
try:
    studio.validate(data, complete=True, sections=['company'])
    raise AssertionError('Invalid local email was accepted')
except studio.ContentValidationError as error:
    assert error.field_path == ['company','email']
data=studio.source()
studio.validate(data, complete=True)
before=copy.deepcopy(data)
data['company']['email']='preview@example.com'
assert len(studio.export(data,before,['company'])) > 0
uploaded='/assets/img/uploads/' + 'a'*32 + '.png'
data['media']['home']['zh']['hero']=uploaded
local_preview=studio.preview(data,'home','zh')
assert uploaded in local_preview and '/admin/api/media?path=' not in local_preview
text='<script>publicInjected</script> 濕度 < 10%'
data['epoxy']['zh']['series'][0]['spec'][0]['v']=text
studio.validate(data)
epoxy=inline(data['epoxy']['zh'])
epoxy['series']=[dict(item,spec=_spec(item['spec'])) for item in epoxy['series']]
epoxy['faq']=[(item['q'],item['a']) for item in epoxy['faq']]
html=render_epoxy('zh',data=epoxy)
assert '<script>publicInjected' not in html and '&lt;script&gt;publicInjected&lt;/script&gt;' in html
article=copy.deepcopy(data['articles']['zh'][0])
article['sections'][0]['h']=text
article=inline(article)
article['sections']=_sections(article['sections'])
html=render_article('zh',article,0,[article])
assert '<script>publicInjected' not in html and '&lt;script&gt;publicInjected&lt;/script&gt;' in html
print(json.dumps({'sameValidator':True,'publicEscaping':True}))
`;
  const result = execFileSync(python, ["-B", "-c", code], {cwd: root, encoding: "utf8", windowsHide: true});
  assert.deepEqual(JSON.parse(result), {sameValidator: true, publicEscaping: true});
});

test("local practice routes whitelist three assets, block other hosts and return to the local workspace", () => {
  const code = `
import sys,json,io
sys.path.insert(0,'_build')
import studio
class QuietHandler(studio.StudioHandler):
    def log_message(self,*args):
        pass
    def send_response(self,status,message=None):
        self.status=int(status)
    def send_header(self,name,value):
        self.output_headers[name]=value
    def flush_headers(self):
        self._headers_buffer=[]
def request(path,host=studio.HOST):
    handler=object.__new__(QuietHandler)
    handler.path=path
    handler.headers={'Host':host}
    handler.output_headers={}
    handler.wfile=io.BytesIO()
    handler.command='GET'
    handler.request_version='HTTP/1.1'
    handler._headers_buffer=[]
    handler.do_GET()
    return handler.status,handler.output_headers,handler.wfile.getvalue()
if True:
    for path,(name,mime) in studio.DEMO_FILES.items():
        status,headers,body=request(path)
        assert status==200,(path,status)
        assert headers['Content-Type']==mime
        assert body==(studio.UI/'demo'/name).read_bytes()
        assert "connect-src 'none'" in headers['Content-Security-Policy']
        assert "form-action 'none'" in headers['Content-Security-Policy']
        assert headers['X-Content-Type-Options']=='nosniff'
    for path in ('/admin/demo/private.json','/admin/demo/../studio.py','/admin/demo/%2e%2e/studio.py','/admin/demo/subfolder/'):
        assert request(path)[0]==404,path
    assert request('/admin/demo/','untrusted.example')[0]==403
    for path in ('/admin','/admin/'):
        status,headers,body=request(path)
        assert status==303 and headers['Location']=='/' and not body
    status,headers,body=request('/admin/demo')
    assert status==303 and headers['Location']=='/admin/demo/'
    print(json.dumps({'assets':3,'hostRestricted':True,'returnToLocal':True}))
`;
  const result = execFileSync(python, ["-B", "-c", code], {cwd: root, encoding: "utf8", windowsHide: true});
  assert.deepEqual(JSON.parse(result), {assets: 3, hostRestricted: true, returnToLocal: true});
});
