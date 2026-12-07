"""Build a single-threaded Web release in an offline, read-only project container."""
import base64
import io
import json
from pathlib import Path
import shutil
import re
import sys
import zipfile

from worker import execute

PRESET = '''[preset.0]
name="GDBox Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter=""
[preset.0.options]
custom_template/release="/opt/gdbox/web_nothreads_release.zip"
variant/thread_support=false
variant/extensions_support=false
progressive_web_app/enabled=false
'''


def build():
    revision = json.load(sys.stdin).get("revision","")
    if not re.fullmatch("[a-f0-9]{64}",revision):
        raise ValueError("缺少已保存的源码版本")
    source = Path("/workspace/source-history") / revision
    project = Path("/tmp/project")
    def excluded(directory, names):
        paths = [Path(directory) / name for name in names if not name.startswith(".")]
        for path in paths:
            if path.is_symlink():
                raise ValueError("工程含符号链接：" + path.name)
            if path.suffix.lower() in {".cs", ".csproj", ".gdextension"}:
                raise ValueError("当前网页试玩支持 GDScript；请移除或替换 " + path.name)
        return [name for name in names if name.startswith(".") or name == "export_presets.cfg"]

    shutil.copytree(source, project, ignore=excluded)
    (project / "export_presets.cfg").write_text(PRESET)
    out = Path("/tmp/release")
    out.mkdir()
    execute(["godot", "--headless", "--import"], project)
    execute(["godot", "--headless", "--export-release", "GDBox Web", str(out / "index.html")], project)
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED, compresslevel=2) as archive:
        for asset in out.iterdir():
            if asset.is_file() and not asset.is_symlink():
                archive.write(asset, asset.name)
    return base64.b64encode(data.getvalue()).decode("ascii")


if __name__ == "__main__":
    try:
        print(json.dumps({"ok": True, "archive": build()}))
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)[:5000]}))
        sys.exit(1)
