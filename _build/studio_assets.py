"""Prepare the online studio using the public site's own page templates."""
import hashlib
import json
import shutil
from pathlib import Path

from studio import source, references
from studio_preview import build_previews


def build_studio(output):
    root = Path(__file__).resolve().parent.parent
    admin = Path(output) / "admin"
    shutil.copy2(admin / "index.html", admin / "classic.html")
    for name in ("index.html", "studio.js", "studio.css", "login.js"):
        shutil.copy2(root / "_build" / "studio" / name, admin / name)
    demo = root / "_build" / "studio" / "demo"
    if demo.is_dir():
        shutil.copytree(demo, admin / "demo", dirs_exist_ok=True)
    preview = admin / "preview"
    build_previews(preview)
    canonical = json.dumps(source(), sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    manifest = {"baseline": hashlib.sha256(canonical.encode("utf-8")).hexdigest(), "references": references()}
    (admin / "deployment.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
