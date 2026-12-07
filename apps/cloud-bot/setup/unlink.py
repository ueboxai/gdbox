"""Remove only this installation's GDBox registration; retain workspaces and projects."""
import json
import os
from pathlib import Path

from launch import MCP_ID, atomic_write, stop_idle_host


def unlink(kit, profile):
    path = profile / "mcp.json"
    if path.is_file():
        document = json.loads(path.read_text(encoding="utf-8-sig"))
        servers = document.get("mcpServers", {})
        item = servers.get(MCP_ID)
        if isinstance(item, dict) and item.get("command") == str(kit/"node.exe") and item.get("args", [])[:1] == [str(kit/"app/bot_mcp.cjs")]:
            del servers[MCP_ID]
            atomic_write(path, json.dumps(document, ensure_ascii=False, indent=2))
    launcher = profile/"cloud-bot/bots.html"
    if launcher.is_file() and "<!-- gdbox-selfhost-launcher -->" in launcher.read_text(encoding="utf8"):
        launcher.with_name("selfhost.json").unlink(missing_ok=True)
        backups = sorted(launcher.parent.glob("bots-*.html"), key=lambda p:p.stat().st_mtime, reverse=True)
        if backups:
            atomic_write(launcher, backups[0].read_text(encoding="utf8"))
        else:
            launcher.unlink()


if __name__ == "__main__":
    kit = Path(__file__).resolve().parent
    stop_idle_host(Path(os.environ["LOCALAPPDATA"])/"GDBoxBot/data")
    unlink(kit, Path(os.environ["APPDATA"])/"GDBox")
