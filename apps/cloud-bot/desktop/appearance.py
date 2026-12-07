"""Install GDBox's native desktop defaults once per home, preserving previous settings."""
from configparser import RawConfigParser
from pathlib import Path
import re
import shutil

ASSETS = Path("/opt/gdbox/appearance")
WALLPAPER = str(ASSETS / "wallpaper.png")


def apply():
    home = Path.home()
    state = home / ".config/gdbox/appearance-v1"
    marker = state / "installed"
    if marker.exists():
        return
    state.mkdir(parents=True, exist_ok=True)

    def target(relative):
        path = home / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        backup = state / "previous" / relative
        if path.is_file() and not backup.exists():
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, backup)
        return path

    def settings(relative, section, values):
        path = target(relative)
        ini = RawConfigParser(strict=False, delimiters=("=",))
        ini.optionxform = str
        ini.read(path)
        if not ini.has_section(section):
            ini.add_section(section)
        for key, value in values.items():
            ini.set(section, key, value)
        with path.open("w") as stream:
            ini.write(stream, space_around_delimiters=False)

    settings(".config/lxsession/LXDE/desktop.conf", "GTK", {
        "sNet/ThemeName": "Arc-Dark", "sNet/IconThemeName": "Adwaita",
        "sGtk/FontName": "Sans 10",
    })
    settings(".config/pcmanfm/LXDE/desktop-items-0.conf", "*", {
        "wallpaper": WALLPAPER, "wallpaper_mode": "crop", "wallpaper_common": "1",
        "desktop_fg": "#edf2f1", "desktop_bg": "#111d24", "desktop_font": "Sans 10",
        "show_trash": "0", "show_mounts": "0", "show_documents": "0",
    })
    rc = target(".config/openbox/lxde-rc.xml")
    source = rc if rc.exists() else Path("/etc/xdg/openbox/LXDE/rc.xml")
    rc.write_text(re.sub(r"(<theme>\s*<name>)[^<]+", r"\g<1>GDBox", source.read_text(), count=1))
    for panel in ("panel", "dock"):
        shutil.copyfile(ASSETS / panel, target(".config/lxpanel/LXDE/panels/" + panel))

    # Replace only the three shortcuts previously generated verbatim by the guest.
    for name, title, command, icon in (
        ("browser", "浏览器", "firefox-esr", "firefox-esr"),
        ("files", "文件", "pcmanfm", "system-file-manager"),
        ("terminal", "终端", "lxterminal", "utilities-terminal"),
    ):
        relative = "Desktop/" + name + ".desktop"
        shortcut = home / relative
        original = f"[Desktop Entry]\nType=Application\nName={title}\nExec={command}\nIcon={icon}\n"
        if shortcut.is_file() and not shortcut.is_symlink() and shortcut.read_text(errors="replace") == original:
            target(relative).unlink()
    marker.touch()


if __name__ == "__main__":
    apply()
