import Gio from 'gi://Gio'
import GLib from 'gi://GLib'
import St from 'gi://St'
import Clutter from 'gi://Clutter'
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js'
import * as Main from 'resource:///org/gnome/shell/ui/main.js'
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js'
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js'

export default class GDBoxDesktop extends Extension {
  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- GNOME Shell loads plain JavaScript.
  enable() {
    this.button = new PanelMenu.Button(0, 'GDBox')
    this.button.add_child(new St.Label({ text: 'GDBox', y_align: Clutter.ActorAlign.CENTER }))
    if (GLib.getenv('GDBOX_WORKSTATION') === '1') {
      for (const id of ['gdbox.desktop', 'godot.desktop', 'blender.desktop']) {
        const app = Gio.DesktopAppInfo.new(id)
        if (!app) continue
        // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- GNOME Shell loads plain JavaScript.
        const launch = () => {
          Main.overview.hide()
          app.launch([], global.create_app_launch_context(0, -1))
        }
        this.button.menu.addAction(app.get_name(), launch)
        if (id === 'gdbox.desktop')
          Main.layoutManager.connectObject('startup-complete', launch, this.button)
      }
      this.button.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem())
    }
    for (const [label, path] of [
      ['打开工程', '/workspace/current'],
      ['打开桌面文件', GLib.get_home_dir() + '/Desktop']
    ]) {
      const item = new PopupMenu.PopupMenuItem(label)
      item.connect('activate', () => {
        if (GLib.file_test(path, GLib.FileTest.IS_DIR))
          Gio.Subprocess.new(['nautilus', path], Gio.SubprocessFlags.NONE)
        else Main.notify('GDBox', '工程准备中，请先在 Bot 对话里运行「/检查」。')
      })
      this.button.menu.addMenuItem(item)
    }
    Main.panel.addToStatusArea(this.uuid, this.button, 1, 'left')
    const iface =
      '<node><interface name="org.gdbox.Desktop"><method name="ListWindows"><arg type="as" direction="out"/></method><method name="InputFocus"><arg type="s" direction="out"/></method><method name="PointerForInput"><arg type="s" direction="in"/><arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="b" direction="in"/><arg type="b" direction="out"/></method><method name="CopyForInput"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="b" direction="out"/></method></interface></node>'
    this.api = Gio.DBusExportedObject.wrapJSObject(iface, {
      InputFocus: () => {
        const win = global.display.focus_window
        if (!win || Main.overview.visible || Main.modalCount > 0) return '{}'
        const rect = win.get_frame_rect()
        return JSON.stringify({
          app: win.get_wm_class(),
          title: win.get_title(),
          id: String(win.get_id()),
          rect: [rect.x, rect.y, rect.width, rect.height],
          stage: [global.stage.width, global.stage.height],
          panel: Main.layoutManager.panelBox.height
        })
      },
      PointerForInput: (id, x, y, click) => {
        const win = global.display.focus_window
        if (!win || String(win.get_id()) !== id || Main.overview.visible || Main.modalCount > 0)
          return false
        const windowActor = win.get_compositor_private()
        let actor = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, x, y)
        while (actor && actor !== windowActor) actor = actor.get_parent()
        if (!actor || y < Main.layoutManager.panelBox.height) return false
        this.pointer ??= global.stage.context
          .get_backend()
          .get_default_seat()
          .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE)
        if (click) {
          const [px, py] = global.get_pointer()
          if (Math.abs(px - x) > 2 || Math.abs(py - y) > 2)
            throw new Error(`桌面指针位于 (${px}, ${py})，目标为 (${x}, ${y})`)
          this.pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED)
          this.pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED)
        } else {
          global.stage.context.get_backend().get_default_seat().warp_pointer(x, y)
        }
        return true
      },
      CopyForInput: (id, text) => {
        if (
          !global.display.focus_window ||
          String(global.display.focus_window.get_id()) !== id ||
          Main.overview.visible ||
          Main.modalCount > 0 ||
          !text.length ||
          text.length > 4000
        )
          return false
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text)
        return true
      },
      ListWindows: () =>
        global
          .get_window_actors()
          .map((actor) => actor.meta_window)
          .filter((win) => !win.is_skip_taskbar())
          .map((win) => [win.get_wm_class(), win.get_title()].filter(Boolean).join(' '))
    })
    this.api.export(Gio.DBus.session, '/org/gdbox/Desktop')
    GLib.file_set_contents(
      GLib.build_filenamev([GLib.get_user_runtime_dir(), 'gnome-display.json']),
      JSON.stringify({
        DISPLAY: GLib.getenv('DISPLAY'),
        WAYLAND_DISPLAY: GLib.getenv('WAYLAND_DISPLAY')
      })
    )
  }

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- GNOME Shell lifecycle method.
  disable() {
    this.api?.unexport()
    this.button?.destroy()
    this.pointer = null
    this.api = null
    this.button = null
  }
}
