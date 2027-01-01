"""做图像搜索的安装包：16 位的 SigLIP 2 权重 + 免安装的 Python 运行环境。只支持 Windows x64。

先用 scripts/install-asset-search.ps1 在本机装好源环境，再运行：
  <源环境的 python> -I scripts/build-asset-search-pack.py <Python 官方 embed zip> <VC CRT 目录> <输出目录>

输出目录里的文件原样传到 <下载地址>/asset-search/<版本>/，files.json 的内容写进
src/main/sqliteDataBase/services/visualPackFiles.ts。
"""
import hashlib
import json
import os
import shutil
import sys
import zipfile
from pathlib import Path

import torch
from safetensors import safe_open
from safetensors.torch import save_file

EMBED_SHA256 = "4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3"  # 3.12.10 amd64
WEIGHTS_SHA256 = "fa34f822f016dbb167d8d0e3a8af99b5e199aa28573360d4295252b9ec418e2a"
REVISION = "787800c8990e6f058423089178e718139608408c"
CONFIGS = ("config.json", "preprocessor_config.json", "tokenizer.json",
           "tokenizer_config.json", "special_tokens_map.json")
NOTICE = f"""google/siglip2-large-patch16-256, revision {REVISION}
Copyright Google LLC. Licensed under the Apache License, Version 2.0.
Modified: weights converted from 32-bit to 16-bit floating point.
"""
CRT = ("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll")
# 编译 C++ 扩展才用得到的头文件和导入库、别的虚拟环境留下的启动钩子
SKIP_DIRS = {"__pycache__", "torch/include", "torch/bin", "torch/share", "_distutils_hack", "setuptools",
             "sentencepiece", "sentencepiece.libs"}
SKIP_FILES = {"_virtualenv.py", "_virtualenv.pth", "distutils-precedence.pth"}


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def expect(path, digest):
    if sha256(path) != digest:
        raise SystemExit(f"{path} 和预期的文件不一致")


def add(archive, name, data):
    # 时间写死，同样的输入做出来的包每次都一样
    info = zipfile.ZipInfo(name, (2020, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    archive.writestr(info, data, compresslevel=9)


def build_model(snapshot, out):
    expect(snapshot / "model.safetensors", WEIGHTS_SHA256)
    out.mkdir(parents=True, exist_ok=True)
    with safe_open(snapshot / "model.safetensors", "pt") as source:
        tensors = {}
        for key in source.keys():
            value = source.get_tensor(key)
            half = value.half() if value.is_floating_point() else value
            if not torch.isfinite(half).all():
                raise SystemExit(f"{key} 转成 16 位后溢出")
            tensors[key] = half
        save_file(tensors, out / "model.safetensors", metadata=source.metadata() or {"format": "pt"})
    for name in CONFIGS:
        shutil.copyfile(snapshot / name, out / name)
    # Apache 2.0 要求：带上许可证，并写明改过什么
    license_text = (Path(__file__).parent.parent / "LICENSE").read_text(encoding="utf-8")
    (out / "LICENSE").write_text(license_text, encoding="utf-8", newline="\n")
    (out / "NOTICE").write_text(NOTICE, encoding="utf-8", newline="\n")


def build_runtime(embed, crt, packages, target):
    expect(embed, EMBED_SHA256)
    with zipfile.ZipFile(target, "w") as archive:
        with zipfile.ZipFile(embed) as python:
            for name in sorted(python.namelist()):
                if name.endswith("._pth"):
                    add(archive, name, "python312.zip\n.\nsite-packages\n")
                elif Path(name).name.lower() not in CRT:
                    add(archive, name, python.read(name))
        for name in CRT:
            add(archive, name, (crt / name).read_bytes())
        for folder, dirs, files in os.walk(packages):
            here = Path(folder).relative_to(packages).as_posix()
            dirs[:] = sorted(d for d in dirs
                             if d not in SKIP_DIRS and f"{here}/{d}".removeprefix("./") not in SKIP_DIRS)
            for name in sorted(files):
                if name.endswith((".lib", ".pyc")) or name in SKIP_FILES:
                    continue
                path = f"{here}/{name}".removeprefix("./")
                add(archive, f"site-packages/{path}", (Path(folder) / name).read_bytes())


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    embed, crt, out = map(Path, sys.argv[1:4])
    packages = Path(sys.prefix) / "Lib" / "site-packages"
    cache = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface")) / "hub"
    snapshot = cache / "models--google--siglip2-large-patch16-256" / "snapshots" / REVISION
    build_model(snapshot, out / "model")
    build_runtime(embed, crt, packages, out / "runtime.zip")
    files = [{"path": p.relative_to(out).as_posix(), "size": p.stat().st_size, "sha256": sha256(p)}
             for p in sorted(out.rglob("*")) if p.is_file() and p.name != "files.json"]
    with zipfile.ZipFile(out / "runtime.zip") as archive:
        unpacked = sum(entry.file_size for entry in archive.infolist())
    report = json.dumps({"files": files, "unpackedBytes": unpacked}, indent=2)
    (out / "files.json").write_text(report, encoding="utf-8")
    print(report)


main()
