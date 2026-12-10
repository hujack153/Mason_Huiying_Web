"""Local-only content editor. Run: python _build/studio.py"""
import argparse
import hashlib
import io
import json
import re
import webbrowser
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.parse import unquote, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from build_all import render_home, render_waterproofing
from content import fill, waterproofing_series

ROOT = Path(__file__).resolve().parent.parent
UI = Path(__file__).with_name("studio")
DRAFT = ROOT / ".ai-local" / "studio-draft.json"
HOST = "127.0.0.1:8765"
ORIGIN = f"http://{HOST}"
LANGS = ("zh", "en")
SECTIONS = ("home", "waterproofing", "company", "media", "stone", "epoxy", "articles", "solutions")
FIELDS = ("name", "tagline", "desc", "use")
ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MAX_REQUEST = 1024 * 1024
DRAFT_LOCK = Lock()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def version(value):
    return hashlib.sha256(json_bytes(value)).hexdigest()


def source():
    data = {"company": json.loads((ROOT / "content/company.json").read_text(encoding="utf-8"))}
    media = ROOT / "content/site-media.json"
    data["media"] = json.loads(media.read_text(encoding="utf-8")) if media.is_file() else {
        "home": {lang: {"hero": "/assets/img/photo/hero-2.jpg", "alt": ""} for lang in LANGS}}
    for kind in ("home", "waterproofing", "stone", "epoxy", "articles", "solutions"):
        data[kind] = {}
        for lang in LANGS:
            if kind in ("articles", "solutions"):
                data[kind][lang] = [
                    dict(json.loads(file.read_text(encoding="utf-8")), slug=file.stem)
                    for file in sorted((ROOT / "content" / lang / kind).glob("*.json"))]
            else:
                data[kind][lang] = json.loads((ROOT / "content" / lang / (kind + ".json")).read_text(encoding="utf-8"))
    return data


def content_files(data):
    files = {}
    for kind, value in data.items():
        if kind == "company":
            files["content/company.json"] = value
        elif kind == "media":
            files["content/site-media.json"] = value
        else:
            for lang in LANGS:
                if kind in ("articles", "solutions"):
                    for entry in value[lang]:
                        files[f"content/{lang}/{kind}/{entry['slug']}.json"] = entry
                else:
                    files[f"content/{lang}/{kind}.json"] = value[lang]
    return files


def saved_draft():
    if DRAFT.is_file():
        return json.loads(DRAFT.read_text(encoding="utf-8"))
    return None


def save_draft(value):
    DRAFT.parent.mkdir(exist_ok=True)
    ignore = DRAFT.parent / ".gitignore"
    if not ignore.exists():
        ignore.write_text("*\n", encoding="utf-8")
    temporary = None
    try:
        with NamedTemporaryFile(dir=DRAFT.parent, delete=False) as file:
            temporary = Path(file.name)
            file.write(json_bytes(value))
        temporary.replace(DRAFT)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def references():
    links = {}
    paths = list((ROOT / "content").rglob("*.json")) + list((ROOT / "_build").glob("*.py"))
    for path in paths:
        if path == Path(__file__):
            continue
        for code in set(re.findall(r"waterproofing(?:\.html)?#([a-z0-9-]+)", path.read_text(encoding="utf-8"))):
            links.setdefault(code, []).append(path.relative_to(ROOT).as_posix())
    return links


def valid_text(value):
    return isinstance(value, str) and len(value) <= 6000 and "\0" not in value


def validate_core(data, *, complete=False):
    def check(condition, message):
        if not condition:
            raise ValueError(message)

    check(isinstance(data, dict) and set(data) == {"home", "waterproofing"}, "草稿格式錯誤。")
    for kind in data.values():
        check(isinstance(kind, dict) and set(kind) == set(LANGS), "需要中文與英文兩份資料。")
    ids = {}
    archived = {}
    for lang in LANGS:
        home = data["home"][lang]
        check(isinstance(home, dict) and set(home) == {"h1", "lead"}, "首頁欄位格式錯誤。")
        check(all(valid_text(text) for text in home.values()), "首頁文字格式錯誤或過長。")
        if complete:
            check(all(text.strip() for text in home.values()), f"{lang} 的首頁主標與引言為必填。")
        catalog = data["waterproofing"][lang]
        check(isinstance(catalog, dict) and isinstance(catalog.get("series"), list), "產品清單格式錯誤。")
        ids[lang], archived[lang] = [], []
        for item in catalog["series"]:
            check(isinstance(item, dict), "產品欄位格式錯誤。")
            code = item.get("id")
            check(isinstance(code, str) and len(code) <= 64 and ID.fullmatch(code), "產品代號格式錯誤。")
            ids[lang].append(code)
            check(type(item.get("archived", False)) is bool, f"{code} 的上架狀態格式錯誤。")
            archived[lang].append(item.get("archived", False))
            check(all(valid_text(item.get(key)) for key in FIELDS), f"{code} 的產品文字格式錯誤。")
            check(isinstance(item.get("feat"), list) and all(map(valid_text, item["feat"])),
                  f"{code} 的特點格式錯誤。")
            check(isinstance(item.get("spec"), list) and all(
                isinstance(row, dict) and set(row) == {"k", "v"} and all(map(valid_text, row.values()))
                for row in item["spec"]
            ), f"{code} 的規格格式錯誤。")
            if complete and not item.get("archived", False):
                check(all(item[key].strip() for key in FIELDS), f"{code}（{lang}）請填寫名稱、小標、說明與適用部位。")
                check(all(row["k"].strip() and row["v"].strip() for row in item["spec"]),
                      f"{code}（{lang}）的每筆規格都需要項目與數值。")
        check(len(set(ids[lang])) == len(ids[lang]), "產品代號不可重複。")
    if complete:
        check(ids["zh"] == ids["en"], "中英文的產品代號與排序必須一致。")
        check(archived["zh"] == archived["en"], "中英文的上架狀態必須一致。")


def validate(data, *, complete=False, sections=None):
    if not isinstance(data, dict) or not {"home", "waterproofing"}.issubset(data) or not set(data).issubset(SECTIONS):
        raise ValueError("草稿格式錯誤。")
    validate_core({key: data[key] for key in ("home", "waterproofing")})
    chosen = set(sections if sections is not None else data) if complete else set()
    if not chosen.issubset(data):
        raise ValueError("請選擇有效的發布內容。")
    if "home" in chosen:
        for home in data["home"].values():
            if not all(value.strip() for value in home.values()):
                raise ValueError("請填寫首頁主標與引言。")
    if "waterproofing" in chosen:
        core = {"home": source()["home"], "waterproofing": data["waterproofing"]}
        validate_core(core, complete=True)
    def structured(value, depth=0):
        if depth > 15:
            raise ValueError("內容階層過深。")
        if isinstance(value, str):
            if not valid_text(value) or any(character in value for character in "<>"):
                raise ValueError("請使用一般文字填寫內容。")
        elif isinstance(value, list):
            if len(value) > 200:
                raise ValueError("清單項目過多。")
            for child in value:
                structured(child, depth + 1)
        elif isinstance(value, dict):
            for key, child in value.items():
                if key in ("__proto__", "constructor", "prototype"):
                    raise ValueError("欄位名稱不正確。")
                structured(child, depth + 1)
        elif value is not None and not isinstance(value, (bool, int, float)):
            raise ValueError("內容格式不正確。")
    for kind in set(data) - {"home", "waterproofing"}:
        structured(data[kind])
    for kind in ("articles", "solutions"):
        for entries in data.get(kind, {}).values():
            ids = [entry.get("slug", "") for entry in entries]
            if len(ids) != len(set(ids)) or not all(ID.fullmatch(code) for code in ids):
                raise ValueError("頁面代號不正確或重複。")


def preview(data, page, lang):
    count = sum(not item.get("archived", False) for item in data["waterproofing"]["zh"]["series"])
    if page == "home":
        html = render_home(lang, copy=data["home"][lang], media=data.get("media", {}).get("home", {}).get(lang))
    elif page == "waterproofing":
        html = render_waterproofing(lang, series=waterproofing_series(data["waterproofing"][lang]["series"]))
    else:
        raise ValueError("未知的預覽頁面。")
    base = "/" if lang == "zh" else "/en/"
    return fill(html, n_wp=count).replace("<head>", f'<head><base href="{base}">', 1)


def export(data, original, sections=None):
    sections = set(data if sections is None else sections)
    validate(data, complete=True, sections=sections)
    candidate = dict(original, **{key: data[key] for key in sections})
    before, after = content_files(original), content_files(candidate)
    output = io.BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        changed = False
        for path, value in after.items():
            if value != before.get(path):
                archive.writestr(path, json_bytes(value))
                changed = True
        removed = sorted(set(before) - set(after))
        if removed:
            archive.writestr("studio-deletions.json", json_bytes(removed))
            changed = True
        if not changed:
            raise ValueError("目前沒有可匯出的內容變更。")
    return output.getvalue()


class StudioHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if urlsplit(self.path).path.startswith("/assets/"):
            self.send_header("Content-Security-Policy", "script-src 'none'; object-src 'none'")
        super().end_headers()

    def reply(self, body, content_type, status=HTTPStatus.OK, *, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)

    def json(self, data, status=HTTPStatus.OK):
        self.reply(json_bytes(data), "application/json; charset=utf-8", status)

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        path = urlsplit(self.path).path
        if path == "/api/state":
            with DRAFT_LOCK:
                original = source()
                draft = saved_draft()
            self.json({
                "source": original,
                "baseline": version(original),
                "draft": draft,
                "revision": version(draft),
                "references": references(),
                "schemas": json.loads((ROOT / "cms-auth/content-schema.json").read_text(encoding="utf-8")),
            })
            return
        if path in ("/", "/index.html", "/studio.js", "/studio.css"):
            self.directory = str(UI)
        elif path.startswith("/assets/") or path == "/favicon.ico":
            directory = ROOT if path.startswith("/assets/") else ROOT / "static"
            allowed = ROOT / "assets" if path.startswith("/assets/") else directory
            candidate = (directory / unquote(path).lstrip("/")).resolve()
            if not candidate.is_relative_to(allowed) or not candidate.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            self.directory = str(directory)
        else:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        super().do_GET()

    def do_HEAD(self):
        self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)

    def do_POST(self):
        if self.headers.get("Host") != HOST or self.headers.get("Origin") != ORIGIN:
            self.json({"error": "此操作只接受本機編輯器送出的請求。"}, HTTPStatus.FORBIDDEN)
            return
        try:
            length = int(self.headers.get("Content-Length", 0))
            if self.headers.get_content_type() != "application/json" or not 0 < length <= MAX_REQUEST:
                raise ValueError("請求格式錯誤或草稿太大。")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ValueError("請求格式錯誤。")
            self.handle_action(urlsplit(self.path).path, payload)
        except (ValueError, TypeError) as error:
            self.json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except OSError:
            self.json({"error": "無法讀取或儲存本機草稿，請確認資料夾可寫入後再重試。"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def handle_action(self, path, payload):
        data = payload.get("data")
        if path == "/api/check":
            validate(data, complete=True, sections=payload.get("sections"))
            self.json({"valid": True})
            return
        if path == "/api/preview":
            validate(data)
            lang = payload.get("lang")
            if lang not in LANGS:
                raise ValueError("未知的語言。")
            html = preview(data, payload.get("page"), lang)
            self.reply(html.encode("utf-8"), "text/html; charset=utf-8")
            return
        if path not in ("/api/save", "/api/reconcile", "/api/discard", "/api/export"):
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        with DRAFT_LOCK:
            self.handle_draft_action(path, payload, data)

    def handle_draft_action(self, path, payload, data):
        original = source()
        baseline = version(original)
        draft = saved_draft()
        if payload.get("baseline") != baseline or payload.get("revision") != version(draft):
            self.json({"error": "來源或草稿已有更新。請重新載入編輯器確認內容。"}, HTTPStatus.CONFLICT)
            return
        if path == "/api/discard":
            DRAFT.unlink(missing_ok=True)
            self.json({"revision": version(None), "source": original, "baseline": baseline})
            return
        if path != "/api/reconcile" and draft and draft.get("baseline") != baseline:
            self.json({"error": "這份草稿使用較早的來源。請備份草稿後再重設。"}, HTTPStatus.CONFLICT)
            return
        if path in ("/api/save", "/api/reconcile"):
            validate(data)
            draft = {"baseline": baseline, "baseData": original, "data": data, "saved_at": datetime.now(timezone.utc).isoformat()}
            save_draft(draft)
            self.json({"revision": version(draft), "saved_at": draft["saved_at"]})
        else:
            if not draft or data != draft["data"]:
                raise ValueError("請先儲存目前的草稿。")
            self.reply(export(data, original, payload.get("sections")), "application/zip", filename="huiying-content.zip")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open", action="store_true", help="Open the studio in the default browser")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", 8765), StudioHandler) as server:
        print(f"Studio: {ORIGIN}", flush=True)
        if args.open:
            webbrowser.open(ORIGIN)
        server.serve_forever()
