"""Build a single x64 offline installer from the tested GDBox workstation images."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

SETUP = Path(__file__).resolve().parent
APP = SETUP.parent
REPO = APP.parent.parent
IMAGES = {"desktop":"gdbox-cloud-desktop:workstation","worker":"gdbox-cloud-worker:dev",
          "web":"gdbox-web-builder:4.6.1"}


def prepare_images(directory):
    manifest = {}
    for name, source in IMAGES.items():
        ident = subprocess.check_output(["docker","image","inspect","--format","{{.Id}}",source],text=True).strip()
        tag = "gdbox-selfhost/" + name + ":" + ident.split(":")[1][:16]
        subprocess.run(["docker","tag",source,tag],check=True)
        manifest[name] = {"tag":tag, "id":ident}
    archive = directory / "desktop-images.tar.gz"
    record = directory / "image-build.json"
    if archive.is_file() and record.exists() and json.loads(record.read_text()) == manifest:
        return archive,manifest
    with tempfile.NamedTemporaryFile(dir=directory,delete=False) as out:
        partial = Path(out.name)
    try:
        with subprocess.Popen(["docker","image","save",*[m["tag"] for m in manifest.values()]],stdout=subprocess.PIPE) as proc:
            with gzip.open(partial,"wb",compresslevel=1) as out:
                shutil.copyfileobj(proc.stdout,out,4*1024**2)
            if proc.wait():
                raise RuntimeError("Docker image export failed")
        partial.replace(archive)
        record.write_text(json.dumps(manifest))
    finally:
        partial.unlink(missing_ok=True)
    return archive,manifest


def runtime(kit):
    if sys.platform != "win32" or sys.maxsize < 2**32:
        raise RuntimeError("Build with 64-bit Windows CPython")
    base = Path(sys.base_prefix)
    python = kit/"python"
    python.mkdir()
    version = f"python{sys.version_info.major}{sys.version_info.minor}"
    for filename in ["python.exe","pythonw.exe","python3.dll",version+".dll","LICENSE.txt",*[
            p.name for p in base.glob("vcruntime*.dll")]]:
        shutil.copy2(base/filename,python/filename)
    shutil.copytree(base/"DLLs",python/"DLLs",ignore=shutil.ignore_patterns("_test*","_tkinter*","tk86*","tcl86*","*.pdb"))
    with zipfile.ZipFile(python/(version+".zip"),"w",zipfile.ZIP_DEFLATED,compresslevel=3) as archive:
        for file in (base/"Lib").rglob("*.py"):
            parts=file.relative_to(base/"Lib").parts
            if not any(p in {"site-packages","__pycache__","test","tests","idlelib","tkinter","turtledemo","ensurepip","venv"} for p in parts):
                archive.write(file,"/".join(parts))
    (python/(version+"._pth")).write_text(version+".zip\n.\nDLLs\n..\n../app\n",encoding="ascii")
    subprocess.run([str(python/"python.exe"),"-c","import ssl,sqlite3,urllib.request,msvcrt"],check=True)
    node = shutil.which("node")
    shutil.copy2(node,kit/"node.exe")
    with (kit/"Node-LICENSE.txt").open("wb") as out:
        license_file = Path(node).parent/"LICENSE"
        if license_file.is_file():
            out.write(license_file.read_bytes())
        else:
            version = subprocess.check_output([node, "--version"], text=True).strip()
            with urllib.request.urlopen(f"https://raw.githubusercontent.com/nodejs/node/{version}/LICENSE", timeout=45) as response:
                out.write(response.read())


def build(args):
    directory=args.work.resolve()
    directory.mkdir(parents=True,exist_ok=True)
    images,manifest=prepare_images(directory)
    if args.images_only:
        return
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        kit=Path(tmp)
        runtime(kit)
        app=kit/"app"
        app.mkdir()
        for name in ("local.py","host.py","box_plan.py","desktop_host.py","playtests.py","library.py","index.html","library.html","launcher.html","workbench.css","chromium-seccomp.json","playtest_check.mjs"):
            shutil.copy2(APP/name,app/name)
        for name in ("theme.css","palette.generated.css"):
            shutil.copy2(REPO/"src/renderer/src/assets/styles"/name,app/name)
        # The broker resolves the seccomp policy relative to desktop_host.py.
        shutil.copy2(SETUP/"launch.py",kit/"launch.py")
        shutil.copy2(SETUP/"unlink.py",kit/"unlink.py")
        shutil.copy2(REPO/"LICENSE",kit/"LICENSE")
        shutil.copy2(REPO/"THIRD-PARTY-NOTICES.md",kit/"THIRD-PARTY-NOTICES.md")
        shutil.copytree(REPO/"licenses",kit/"licenses")
        (kit/"images.json").write_text(json.dumps(manifest))
        shutil.copytree(REPO/"node_modules/playwright-core",app/"node_modules/playwright-core",
                        ignore=shutil.ignore_patterns("node_modules",".local-browsers"))
        esbuild=REPO/"node_modules/.bin/esbuild.cmd"
        subprocess.run([str(esbuild),str(APP/"bot_mcp.mjs"),"--bundle","--platform=node","--format=cjs",
                        "--legal-comments=external","--outfile="+str(app/"bot_mcp.cjs")],cwd=REPO,check=True)
        output=args.output.resolve()
        output.parent.mkdir(parents=True,exist_ok=True)
        # Delete only files installed by this package, even with a custom destination.
        uninstall = directory/"remove-files.nsh"
        paths = sorted(kit.rglob("*"), key=lambda p:len(p.parts), reverse=True)
        uninstall.write_text("\n".join(('RMDir' if p.is_dir() else 'Delete /REBOOTOK') +
            ' "$INSTDIR\\' + str(p.relative_to(kit)).replace('$','$$') + '"' for p in paths), encoding="utf-8-sig")
        with args.gdbox_setup.open("rb") as binary:
            desktop_build = hashlib.file_digest(binary, "sha256").hexdigest()
        subprocess.run([str(args.nsis),"/INPUTCHARSET","UTF8","/DDESKTOP_BUILD="+desktop_build,
                        "/DOUTPUT="+str(output),"/DKIT="+str(kit),
                        "/DREMOVE="+str(uninstall),"/DIMAGES="+str(images),
                        "/DGDBOX_SETUP="+str(args.gdbox_setup.resolve()),str(SETUP/"installer.nsi")],check=True)
        print(output,flush=True)


if __name__ == "__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--work",type=Path,required=True)
    p.add_argument("--images-only",action="store_true")
    p.add_argument("--nsis",type=Path)
    p.add_argument("--gdbox-setup",type=Path)
    p.add_argument("--output",type=Path)
    a=p.parse_args()
    if not a.images_only and not (a.nsis and a.gdbox_setup and a.output):
        p.error("--nsis, --gdbox-setup, and --output are required")
    build(a)
