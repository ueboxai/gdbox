"""Build with the official Godot 4.6.1 release template; retain only the Web binary."""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
URL = "https://github.com/godotengine/godot-builds/releases/download/4.6.1-stable/Godot_v4.6.1-stable_export_templates.tpz"
DIGEST = "565e7f86067175b76e953223c5dc84179709e2417b1aece8d6cfcca8baa91bc6"

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--template", type=Path, help="Pre-extracted official web_nothreads_release.zip")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temporary:
        base = Path(temporary)
        ctx = base / "context"
        ctx.mkdir()
        dest = ctx / "web_nothreads_release.zip"
        if args.template:
            shutil.copyfile(args.template, dest)
        else:
            bundle = base / "templates.tpz"
            with urllib.request.urlopen(URL, timeout=90) as response, bundle.open("wb") as f:
                shutil.copyfileobj(response, f)
            with zipfile.ZipFile(bundle) as archive:
                dest.write_bytes(archive.read("templates/web_nothreads_release.zip"))
        if hashlib.sha256(dest.read_bytes()).hexdigest() != DIGEST:
            raise ValueError("Web 模板校验失败")
        shutil.copyfile(ROOT / "web_build.py", ctx / "web_build.py")
        (ctx / "Dockerfile").write_text(
            "FROM gdbox-cloud-worker:dev\n"
            "RUN godot --version | grep '^4.6.1.stable'\n"
            "COPY web_nothreads_release.zip web_build.py /opt/gdbox/\n"
            'ENTRYPOINT ["python3","/opt/gdbox/web_build.py"]\n'
        )
        subprocess.run(["docker", "build", "-t", "gdbox-web-builder:4.6.1", str(ctx)], check=True)


if __name__ == "__main__":
    main()
