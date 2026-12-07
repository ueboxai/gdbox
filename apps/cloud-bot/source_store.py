"""Version the saved Godot sources. The editor always opens the same real directory."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import time

ROOT = Path("/workspace")
WORK = Path("/home/bot/.gdbox-work")
LIVE = WORK / "project"
HISTORY = ROOT / "source-history"
IGNORE = {".git", ".godot"}
LIMIT = 20


def atomic_json(path, data):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as f:
        json.dump(data, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,path)


def tree_hash(folder):
    h = hashlib.sha256()
    for base, dirs, files in os.walk(folder):
        dirs[:] = sorted(n for n in dirs if n not in IGNORE)
        for name in sorted(dirs + [f for f in files if f not in IGNORE]):
            path = Path(base)/name
            mode = path.lstat().st_mode
            if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                raise ValueError("工程含不支持的链接或特殊文件：" + name)
            h.update(path.relative_to(folder).as_posix().encode() + b"\0")
            if stat.S_ISREG(mode):
                with path.open("rb") as f:
                    h.update(b"F" + stream_hash(f))
            else:
                h.update(b"D")
    return h.hexdigest()


def stream_hash(file):
    digest = hashlib.sha256()
    for block in iter(lambda:file.read(1024*1024),b""):
        digest.update(block)
    return digest.digest()


def copy_source(source, dest):
    shutil.copytree(source,dest,dirs_exist_ok=True,symlinks=True,ignore=shutil.ignore_patterns(*IGNORE))


def initialize(initializer):
    link = ROOT/"current"
    if LIVE.is_symlink():
        raise ValueError("工程目录不能是符号链接")
    if not LIVE.exists():
        if link.is_symlink() and Path(os.readlink(link)) == LIVE:
            saved = timeline()
            if not saved or not (HISTORY/saved[-1]["revision"]).is_dir():
                raise ValueError("桌面工程卷缺失，找不到可恢复的源码记录")
            legacy = HISTORY/saved[-1]["revision"]
        else:
            legacy = initializer()
            if not legacy.is_relative_to(ROOT/"versions"):
                raise ValueError("旧工程路径无效")
        with tempfile.TemporaryDirectory(dir=WORK) as tmp:
            staged = Path(tmp)/"project"
            shutil.copytree(legacy, staged, symlinks=True)
            tree_hash(staged)
            staged.rename(LIVE)
    if not (LIVE/"project.godot").is_file():
        raise ValueError("当前目录缺少 project.godot")
    if not link.is_symlink() or Path(os.readlink(link)) != LIVE:
        temp = ROOT/"link-shared-project"
        temp.unlink(missing_ok=True)
        temp.symlink_to(LIVE)
        os.replace(temp,link)
    HISTORY.mkdir(exist_ok=True)


def timeline():
    file = HISTORY/"history.json"
    return json.loads(file.read_text()) if file.exists() else []


def checkpoint(reason, ancestors=None):
    revision = tree_hash(LIVE)
    dest = HISTORY/revision
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=HISTORY) as tmp:
            staged = Path(tmp)/"source"
            copy_source(LIVE,staged)
            if tree_hash(staged) != revision or tree_hash(LIVE) != revision:
                raise ValueError("工程在保存中，请保存完成后再试")
            staged.rename(dest)
    rows = timeline()
    if not rows or rows[-1]["revision"] != revision:
        if ancestors is None:
            ancestors = (rows[-1].get("ancestors",[r["revision"] for r in rows[:-1]])+[rows[-1]["revision"]]) if rows else []
        rows.append({"revision":revision,"time":int(time.time()),"reason":reason,"ancestors":ancestors[-(LIMIT-1):]})
        rows = rows[-LIMIT:]
        atomic_json(HISTORY/"history.json",rows)
        active = {r["revision"] for r in rows}
        for sub in HISTORY.iterdir():
            if re.fullmatch("[0-9a-f]{64}",sub.name) and sub.name not in active:
                shutil.rmtree(sub)
    return revision


def resolve_version(prefix):
    if not re.fullmatch("[a-f0-9]{8,64}",prefix):
        raise ValueError("请输入源码历史中的版本号")
    choices = {row["revision"] for row in timeline() if row["revision"].startswith(prefix)}
    if len(choices)!=1:
        raise ValueError("源码版本不存在或编号不唯一")
    return HISTORY/choices.pop()


def exchange(staged, expected):
    if tree_hash(LIVE) != expected:
        raise ValueError("Godot 已保存新改动，本次操作未覆盖它，请重新检查")
    # Both directories live in the same named volume. Readers always see a complete tree.
    libc = ctypes.CDLL(None,use_errno=True)
    if libc.renameat2(-100,os.fsencode(staged),-100,os.fsencode(LIVE),2):
        raise OSError(ctypes.get_errno(),"无法原子切换当前工程")
    if tree_hash(staged) != expected:
        # Preserve a save racing with the exchange alongside the new revision.
        rescue = WORK/("concurrent-save-"+str(time.time_ns()))
        staged.rename(rescue)
        raise ValueError("检测到同时保存；已保留两份工程：" + str(rescue))
