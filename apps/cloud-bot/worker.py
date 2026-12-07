"""Single-job Godot runner. Its only persistent mount belongs to one bot."""
import base64
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
import fcntl
import source_store as store

ROOT = Path("/workspace")
TOOLS = Path(__file__).resolve().parent
SCENE = '''[gd_scene format=3]

[node name="Main" type="Node2D"]

[node name="Title" type="Label" parent="."]
offset_left = 42.0
offset_top = 80.0
theme_override_font_sizes/font_size = 32
text = "GDBox"
'''
PROJECT = '''config_version=5
[application]
config/name="GDBox"
run/main_scene="res://main.tscn"
[display]
window/size/viewport_width=640
window/size/viewport_height=360
[rendering]
renderer/rendering_method="gl_compatibility"
'''
EXTENSIONS = {".gd", ".tscn", ".tres", ".gdshader", ".gdshaderinc", ".godot", ".json", ".cfg", ".txt"}


def source_path(base, name):
    path = PurePosixPath(name)
    if (not name or path.is_absolute() or "\\" in name or ":" in name
            or str(path) != name or any(p.startswith(".") for p in path.parts)
            or path.suffix.lower() not in EXTENSIONS or len(name) > 240):
        raise ValueError("无效的工程文件路径")
    dest = base.joinpath(*path.parts)
    if any(p.is_symlink() for p in [dest, *dest.parents] if p != base and base in p.parents):
        raise ValueError("工程文件不能是符号链接")
    return dest


def initialize():
    current = ROOT / "current"
    if current.exists():
        return current.resolve(strict=True)
    versions = ROOT / "versions"
    versions.mkdir(exist_ok=True)
    first = Path(tempfile.mkdtemp(dir=versions))
    (first / "project.godot").write_text(PROJECT, encoding="utf-8")
    (first / "main.tscn").write_text(SCENE, encoding="utf-8")
    publish(first)
    return first


def publish(directory):
    if directory.parent != ROOT / "versions":
        raise ValueError("无效的工程版本")
    link = ROOT / ("link-" + uuid.uuid4().hex)
    link.symlink_to(directory)
    link.replace(ROOT / "current")


def sources(project):
    result = {}
    total = 0
    for folder, dirs, names in os.walk(project):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not (Path(folder)/d).is_symlink())
        for name in sorted(names):
            p = Path(folder) / name
            if name.startswith(".") or p.is_symlink() or p.suffix.lower() not in EXTENSIONS:
                continue
            total += p.stat().st_size
            if total > 160_000 or len(result) >= 100:
                raise ValueError("工程超过首版模型上下文上限（100 个文本文件、160 KB）")
            result[p.relative_to(project).as_posix()] = p.read_text(encoding="utf-8-sig")
    return result


def execute(command, folder, required=None):
    with tempfile.TemporaryFile() as output:
        p = subprocess.run(command, cwd=folder, stdout=output, stderr=subprocess.STDOUT, timeout=65)
        output.seek(0)
        data = output.read(500_001)
    if len(data) > 500_000:
        raise ValueError("Godot 日志超限")
    log = data.decode("utf-8", "replace")
    if p.returncode or re.search(r"^(?:SCRIPT ERROR:|ERROR:|GDBOX_FATAL|GDBOX_LOADFAIL)", log, re.M) or (required and required not in log):
        raise ValueError("Godot 检查失败\n" + log[-5000:])
    return log


def verify(project, screenshot):
    binary = os.environ.get("GODOT", "godot")
    base = [binary, "--path", str(project), "--audio-driver", "Dummy"]
    execute(base + ["--headless", "--editor", "--import"], project)
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        scripts = []
        for folder, dirs, names in os.walk(project):
            dirs[:] = [d for d in dirs if not d.startswith(".") and not (Path(folder)/d).is_symlink()]
            for name in names:
                script = Path(folder)/name
                if name.endswith(".gd") and not script.is_symlink():
                    scripts.append("res://" + script.relative_to(project).as_posix())
        if scripts:
            listing = temp / "scripts.txt"
            listing.write_text("\n".join(scripts), encoding="utf-8")
            execute(base + ["--headless", "--script", str(TOOLS / "gdbox_load_check.gd"),
                            "--", "--gdbox-list=" + str(listing)], project, "GDBOX_LOADCHECK")
        png = temp / "frame.png"
        config = {"seconds": 0.5, "fps": 30, "full_viewport": True}
        if screenshot:
            config["screenshots"] = [{"at": 0.3, "path": str(png)}]
        configfile = temp / "run.json"
        configfile.write_text(json.dumps(config), encoding="utf-8")
        flags = ["--rendering-method", "gl_compatibility"] if screenshot else ["--headless"]
        prefix = ["xvfb-run", "-a"] if screenshot and sys.platform.startswith("linux") else []
        log = execute(prefix + base + flags + ["--fixed-fps", "30", "--script", str(TOOLS / "gdbox_run.gd"),
                                "--", "--gdbox-config=" + str(configfile)], project, "GDBOX_END")
        result = {"log": log[-4000:]}
        if screenshot:
            if not png.is_file() or png.stat().st_size > 4_000_000:
                raise ValueError("Godot 未生成可传输的截图")
            image = png.read_bytes()
            if not image.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("截图格式错误")
            result["image"] = base64.b64encode(image).decode("ascii")
        return result


MAX_ARCHIVE = 8 * 1024 * 1024


def import_project(project, encoded):
    raw = base64.b64decode(encoded, validate=True)
    if len(raw) > MAX_ARCHIVE:
        raise ValueError("ZIP 超过 8 MiB")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries = [e for e in archive.infolist() if not e.is_dir()]
        roots = [PurePosixPath(e.filename).parent for e in entries
                 if PurePosixPath(e.filename).name == "project.godot"
                 and not any(p.startswith(".") for p in PurePosixPath(e.filename).parts)]
        if len(roots) != 1 or len(entries) > 2048 or sum(e.file_size for e in entries) > 48 * 1024 ** 2:
            raise ValueError("ZIP 需包含一个 project.godot，最多 2048 个文件，解压后不超过 48 MiB")
        for entry in entries:
            path = PurePosixPath(entry.filename)
            if (path.is_absolute() or ".." in path.parts or "\\" in entry.filename or ":" in entry.filename
                    or (entry.external_attr >> 16) & 0o170000 == 0o120000):
                raise ValueError("ZIP 含无效路径或符号链接")
            if not path.is_relative_to(roots[0]):
                continue
            rel = path.relative_to(roots[0])
            if any(p.startswith(".") for p in rel.parts):
                continue
            dest = project.joinpath(*rel.parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out)


def export_project(project):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        for folder, dirs, names in os.walk(project):
            dirs[:] = [d for d in dirs if not d.startswith(".") and not (Path(folder)/d).is_symlink()]
            for name in names:
                path = Path(folder) / name
                if not name.startswith(".") and path.is_file() and not path.is_symlink():
                    archive.write(path, path.relative_to(project))
    if data.tell() > MAX_ARCHIVE:
        raise ValueError("导出文件超过 8 MiB")
    return {"archive": base64.b64encode(data.getvalue()).decode("ascii")}


def run(job):
    with (ROOT / "source.lock").open("a+") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        store.initialize(initialize)
        return run_locked(job)


def run_locked(job):
    current = store.LIVE
    action = job["action"]
    if action == "prepare":
        if not store.timeline():
            store.checkpoint("初始工程")
        return {"path":str(current)}
    receipt = ROOT/("receipt-" + str(uuid.UUID(job["id"])) + ".json") if job.get("id") else None
    if receipt and receipt.is_file():
        saved = json.loads(receipt.read_text())
        if "pending" not in saved:
            return saved
        actual = store.tree_hash(current)
        if actual == saved["target"]:
            store.checkpoint(action,saved.get("ancestors"))
            store.atomic_json(receipt,saved["result"])
            return saved["result"]
        if actual != saved["base"]:
            raise ValueError("上次任务中断后工程又被修改；已停止重放，请检查源码历史")
    before = store.checkpoint("桌面保存")
    snapshot = store.HISTORY/before
    if action == "checkpoint":
        return {"revision":before}
    if action == "history":
        rows = store.timeline()
        return {"reply":"最近源码版本（最新在前）\n" + "\n".join(r["revision"][:12]+"  "+r["reason"] for r in reversed(rows))}
    if action == "context":
        return {"files": sources(snapshot), "revision":before}
    if action == "export":
        return export_project(snapshot)
    if action not in {"check","screenshot","edit","title","import","undo","restore"}:
        raise ValueError("未知任务类型")
    if job.get("expectedRevision") and job["expectedRevision"] != before:
        raise ValueError("生成修改时工程已改变，请重新提交")
    changes = action in {"edit","title","import","undo","restore"}
    project = Path(tempfile.mkdtemp(dir=store.WORK if changes else "/tmp"))
    try:
        edits = {}
        ancestors = None
        if action == "import":
            import_project(project, job["archive"])
        else:
            source = snapshot
            if action == "undo":
                rows = store.timeline()
                prior = rows[-1].get("ancestors",[r["revision"] for r in rows[:-1]])
                prior = [r for r in prior if (store.HISTORY/r).is_dir()]
                if not prior:
                    raise ValueError("没有更早的源码版本")
                source = store.HISTORY/prior[-1]
                ancestors = prior[:-1]
            elif action == "restore":
                source = store.resolve_version(job["revision"])
            store.copy_source(source,project)
        if action in {"edit", "title"}:
            edits = job.get("files", {})
            if action == "title":
                original = (project / "main.tscn").read_text(encoding="utf-8")
                title = str(job["title"]).strip()
                if not title or len(title) > 120:
                    raise ValueError("标题长度必须在 1–120 字之间")
                body, count = re.subn(r'^text = ".*"$', lambda _: "text = " + json.dumps(title, ensure_ascii=False),
                                      original, count=1, flags=re.M)
                if not count:
                    raise ValueError("主场景没有可修改的标题，请使用自然语言编辑")
                edits = {"main.tscn": body}
            if not isinstance(edits, dict) or not edits or len(edits) > 32:
                raise ValueError("单次修改须包含 1–32 个文件")
            for name, body in edits.items():
                dest = source_path(project, name)
                if not isinstance(body, str) or len(body.encode()) > 120_000:
                    raise ValueError("文件内容无效或超过长度限制")
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(body, encoding="utf-8")
        if action in {"restore","undo"}:
            # Editor import may create .uid or .import files. Validate a separate copy
            # so restoring a checkpoint reproduces its exact saved source bytes.
            with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
                store.copy_source(project,Path(tmp))
                result = verify(Path(tmp),False)
        else:
            result = verify(project, action in {"screenshot", "title"} or job.get("screenshot") is True)
        result["revision"] = before
        if changes:
            result["changed"] = sorted(edits)
            shutil.rmtree(project/".godot",ignore_errors=True)
            target = store.tree_hash(project)
            result["revision"] = target
            if target != before:
                for name in store.IGNORE:
                    meta = current/name
                    if meta.is_symlink():
                        raise ValueError("工程元数据不能是链接")
                    if meta.is_dir():
                        shutil.copytree(meta,project/name,symlinks=True)
                    elif meta.exists():
                        shutil.copy2(meta,project/name)
                store.atomic_json(receipt,{"pending":True,"target":target,"base":before,"result":result,"ancestors":ancestors})
                store.exchange(project,before)
                store.checkpoint({"undo":"撤销源码","restore":"恢复源码","import":"导入工程"}.get(action,"Bot 修改"),ancestors)
            store.atomic_json(receipt,result)
        return result
    finally:
        if project.exists():
            shutil.rmtree(project, ignore_errors=True)


if __name__ == "__main__":
    try:
        print(json.dumps({"ok": True, **run(json.load(sys.stdin))}, ensure_ascii=True))
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)[:5500]}, ensure_ascii=True))
        sys.exit(1)
