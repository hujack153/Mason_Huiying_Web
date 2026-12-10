"""Local-only content editor. Run: python _build/studio.py"""
import argparse
import hashlib
import io
import json
import re
import shutil
import subprocess
from functools import lru_cache
import webbrowser
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.parse import unquote, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
UI = Path(__file__).with_name("studio")
DRAFT = ROOT / ".ai-local" / "studio-draft.json"
HOST = "127.0.0.1:8765"
ORIGIN = f"http://{HOST}"
LANGS = ("zh", "en")
SECTIONS = ("home", "waterproofing", "company", "media", "stone", "epoxy", "articles", "solutions")
MAX_REQUEST = 512 * 1024
DRAFT_LOCK = Lock()
DEMO_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'"
DEMO_FILES = {
    "/admin/demo/": ("index.html", "text/html; charset=utf-8"),
    "/admin/demo/index.html": ("index.html", "text/html; charset=utf-8"),
    "/admin/demo/demo.css": ("demo.css", "text/css; charset=utf-8"),
    "/admin/demo/demo.js": ("demo.js", "application/javascript; charset=utf-8"),
}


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


class ContentValidationError(ValueError):
    def __init__(self, message, field_path=None):
        super().__init__(message)
        self.field_path = field_path


def content_operation(payload):
    node = shutil.which("node")
    if not node:
        raise ValueError("本機工作台需要 Node.js，請安裝後重新啟動。")
    try:
        result = subprocess.run([node, str(ROOT / "cms-auth/local-content-cli.mjs")],
            input=json.dumps(payload, ensure_ascii=False), capture_output=True,
            text=True, encoding="utf-8", timeout=20, cwd=ROOT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if result.returncode:
            raise ValueError("內容檢查程式無法執行，請維護人員確認 Node.js 版本。")
        response = json.loads(result.stdout)
    except (OSError, subprocess.TimeoutExpired, json.JSONDecodeError) as error:
        raise ValueError("內容檢查暫時無法完成，請稍後重試。") from error
    if response.get("error"):
        raise ContentValidationError(response["error"], response.get("fieldPath"))
    return response


def validate(data, *, complete=False, sections=None):
    payload = {"data": data, "complete": complete}
    if sections is not None:
        payload["sections"] = list(sections)
    content_operation(payload)


@lru_cache(maxsize=2)
def preview_bundle(lang):
    from studio_preview import compile_preview
    return compile_preview(lang)


def preview(data, page, lang, entry=None):
    if lang not in LANGS:
        raise ValueError("請選擇預覽語言。")
    return content_operation({"data": data, "preview": {"page": page, "lang": lang, "entry": entry},
                              "bundle": preview_bundle(lang)})["html"]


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
        path = urlsplit(self.path).path
        if path == "/admin/demo" or path.startswith("/admin/demo/"):
            self.send_header("Content-Security-Policy", DEMO_CSP)
        elif path.startswith("/assets/"):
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
        if path in ("/admin", "/admin/", "/admin/demo"):
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Location", "/admin/demo/" if path == "/admin/demo" else "/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in DEMO_FILES:
            name, content_type = DEMO_FILES[path]
            file = UI / "demo" / name
            if not file.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            self.reply(file.read_bytes(), content_type)
            return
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
            self.json({"error": str(error), **({"fieldPath": error.field_path} if isinstance(error, ContentValidationError) and error.field_path else {})}, HTTPStatus.BAD_REQUEST)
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
            html = preview(data, payload.get("page"), lang, payload.get("entry"))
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
