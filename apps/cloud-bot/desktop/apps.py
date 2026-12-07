"""Small desktop operations, always executed as the normal desktop user."""
from pathlib import Path
import json
import os
import re
import subprocess
import sys
import tempfile
import time

os.environ.update(DISPLAY=":1", XDG_RUNTIME_DIR="/tmp/gdbox-desktop",
                  DBUS_SESSION_BUS_ADDRESS="unix:path=/tmp/gdbox-desktop/bus")
gnome = os.environ.get("GDBOX_DESKTOP_SESSION") == "gnome"
if gnome:
    os.sched_setaffinity(0, sorted(os.sched_getaffinity(0))[:2])
    display_file = Path(os.environ["XDG_RUNTIME_DIR"]) / "gnome-display.json"
    if display_file.exists():
        displays = json.loads(display_file.read_text())
        os.environ.update({k: displays[k] for k in ("DISPLAY", "WAYLAND_DISPLAY") if displays.get(k)})
    os.environ.update(XDG_CURRENT_DESKTOP="GNOME", XDG_SESSION_TYPE="wayland",
                      WAYLAND_DISPLAY="wayland-gdbox", MOZ_ENABLE_WAYLAND="1")


def open_windows():
    if gnome:
        from gi.repository import Gio
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        result = bus.call_sync("org.gnome.Shell", "/org/gdbox/Desktop", "org.gdbox.Desktop",
                               "ListWindows", None, None, Gio.DBusCallFlags.NONE, 3000, None)
        return result.unpack()[0]
    root = subprocess.check_output(["xprop", "-root", "_NET_CLIENT_LIST"], text=True)
    names = []
    for window in re.findall(r"0x[0-9a-fA-F]+", root):
        data = subprocess.run(["xprop", "-id", window, "WM_CLASS", "_NET_WM_NAME"],
                              capture_output=True, text=True, errors="replace").stdout
        if any(x in data.lower() for x in ("lxpanel", "pcmanfm", "lxsession")):
            continue
        names.append(" ".join(re.findall(r'"([^"]+)"', data)))
    return names


def open_app(package):
    if os.environ.get("GDBOX_WORKSTATION") == "1" and package in {"gdbox", "godot", "blender"}:
        files = [f"/usr/share/applications/{package}.desktop"]
    else:
        files = subprocess.check_output(["dpkg-query", "-L", package], text=True).splitlines()
    entries = [f for f in files if f.startswith("/usr/share/applications/") and f.endswith(".desktop")]
    if not entries:
        raise ValueError(package + " 没有图形启动项")
    def compact(value):
        return re.sub(r"[^a-z0-9]", "", value.lower())

    wanted = compact(package.removesuffix("-esr"))
    entries.sort(key=lambda p: (not compact(Path(p).stem).endswith(wanted), len(p)))
    app_id = Path(entries[0]).stem.split(".")[-1]

    class_match = re.search(r"^StartupWMClass=(.+)$", Path(entries[0]).read_text(), re.MULTILINE)
    declared_class = compact(class_match[1]) if class_match else None

    def matches(window):
        app_class = compact(window.split(" ", 1)[0])
        return app_class == declared_class or app_class.endswith(compact(app_id)) or app_class.endswith(wanted)

    previous = set(open_windows())
    for window in previous:
        if matches(window):
            return "桌面窗口已存在：" + window
    entry = Path(entries[0])
    with tempfile.TemporaryDirectory() as scratch:
        if gnome:
            # Use the packaged Exec command with the guest display. A D-Bus activated
            # service can start without a visible window outside a full login session.
            from gi.repository import GLib
            launcher = GLib.KeyFile()
            launcher.load_from_file(str(entry), GLib.KeyFileFlags.KEEP_TRANSLATIONS)
            if "DBusActivatable" in launcher.get_keys("Desktop Entry")[0] and launcher.get_boolean("Desktop Entry", "DBusActivatable"):
                launcher.set_boolean("Desktop Entry", "DBusActivatable", False)
                entry = Path(scratch) / entry.name
                launcher.save_to_file(str(entry))
        subprocess.run(["gio", "launch", str(entry)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(40):
        windows = open_windows()
        shown = [w for w in windows if matches(w) or (not declared_class and w not in previous)]
        if shown:
            return "桌面已打开：" + "、".join(shown)
        time.sleep(.25)
    return "已请求打开 " + package + "；未确认窗口出现"


def send_input(kind, target, value):
    if not gnome:
        raise ValueError("键鼠操作需要 GNOME 工作台")
    from gi.repository import Gio, GLib
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)

    def shell_call(method, args=None):
        result = bus.call_sync("org.gnome.Shell", "/org/gdbox/Desktop", "org.gdbox.Desktop",
                               method, args, None, Gio.DBusCallFlags.NONE, 2000, None)
        return result.unpack()[0]

    first = json.loads(shell_call("InputFocus"))
    app = (first.get("app") or "").lower()
    aliases = {"gdbox": {"godot-box"}, "godot": {"godot", "org.godotengine.editor", "org.godotengine.projectmanager"},
               "文本编辑器": {"org.gnome.texteditor"}, "blender": {"blender"}}
    if not app or app not in aliases.get(target.lower(), {target.lower()}):
        raise ValueError("前台窗口不匹配，当前是 " + (app or "桌面") + "；请先切换到 " + target)

    def xdo(*args):
        return subprocess.check_output(["xdotool", *args], env=dict(os.environ, DISPLAY=":1"),
                                       timeout=8, text=True).strip()

    def same_window():
        if json.loads(shell_call("InputFocus")).get("id") != first["id"]:
            raise ValueError("前台窗口已切换，请重新查看桌面")

    if kind == "click":
        x, y = map(int, value.split(","))
        width, height = map(int, xdo("getdisplaygeometry").split())
        # The nested compositor is centered in the fixed-size capture window.
        stage_w, stage_h = first["stage"]
        x -= (width - stage_w) // 2
        y -= (height - stage_h) // 2
        left, top, w, h = first["rect"]
        if not (max(0, left) <= x < min(stage_w, left+w) and max(first["panel"], top, 0) <= y < min(stage_h, top+h)):
            raise ValueError("点击位置超出目标窗口")
        for click in (False, True):
            if not shell_call("PointerForInput", GLib.Variant("(siib)", (first["id"], x, y, click))):
                raise ValueError("指针位置或目标窗口已变化，请重新查看桌面")
            if not click:
                time.sleep(.18)
    else:
        if kind == "paste":
            if not shell_call("CopyForInput", GLib.Variant("(ss)", (first["id"], value))):
                raise ValueError("目标窗口无法接收文本")
            value = "ctrl+v"
        same_window()
        xdo("key", "--clearmodifiers", value)
    time.sleep(.35)
    after = json.loads(shell_call("InputFocus"))
    print("已向 " + first["app"] + " 发送操作；当前窗口：" + (after.get("title") or "桌面"))


if __name__ == "__main__":
    kind = sys.argv[1]
    if kind in {"click", "key", "paste"}:
        send_input(kind, sys.argv[2], sys.argv[3])
    elif kind == "open":
        print(open_app(sys.argv[2]))
    elif kind == "windows":
        print("\n".join(open_windows()))
    elif kind == "browse":
        subprocess.Popen(["firefox-esr", "--new-tab", sys.argv[2]], start_new_session=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(60):
            browsers = [w for w in open_windows() if "firefox" in w.lower()]
            if browsers:
                print("已将网址交给 Firefox：" + sys.argv[2] + "\n已看到窗口：" + "、".join(browsers))
                break
            time.sleep(.25)
        else:
            raise ValueError("已请求启动 Firefox，未检测到浏览器窗口")
    elif kind == "open_file":
        path = Path.home() / "Desktop" / sys.argv[2]
        if path.is_symlink() or not path.is_file():
            raise ValueError("桌面文件不存在")
        subprocess.run(["gio", "open", str(path)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        print("已请求打开桌面文件：" + path.name)
    elif kind == "screen":
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "screen.png"
            subprocess.run(["scrot", "-o", str(target)], env=dict(os.environ, DISPLAY=":1"), check=True)
            sys.stdout.buffer.write(target.read_bytes())
    elif kind == "note":
        dest = Path.home() / "Desktop" / sys.argv[2]
        if dest.is_symlink():
            raise ValueError("文件是符号链接")
        if dest.exists() and dest.read_text(encoding="utf-8") != sys.argv[3]:
            raise ValueError("桌面已有同名文档，请使用新文件名")
        dest.write_text(sys.argv[3], encoding="utf-8")
        print("已保存到桌面：" + dest.name)
