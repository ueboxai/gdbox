/**
 * 网页版的手机适配。只改导出用的临时副本，用户的项目不动。
 *
 * - 纹理：同时导出电脑和手机两套显卡压缩格式（S3TC/BPTC + ETC2/ASTC）。只有电脑那套时，
 *   3D 游戏的贴图在手机浏览器里显示不出来。2D 像素图本来就不压缩，不受影响。
 * - 触屏按键：手机上没有键盘，靠键盘玩的游戏打开就动不了。游戏跑起来后读它实际的按键绑定
 *   （InputMap，很多游戏是在代码里加的，project.godot 里没有），在画面上放方向键和按钮，
 *   按下时发出绑定的那个键，游戏代码不用改。没有自定义键盘绑定的游戏（鼠标、触屏操作）不加。
 *   只在手机浏览器里出现（Godot 的 web_android / web_ios 特性），电脑上打开看不到。
 * - 横屏：横版游戏在竖着的手机上盖一层提示，让人横过来。
 * - 全屏：右上角一个全屏按钮，点了藏起浏览器地址栏；横版游戏在 Android 上顺带转成横屏。
 *   浏览器不支持网页全屏（iPhone 的 Safari）时不出现。
 */

import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** project.godot 里某一节的内容（到下一个 [节] 为止） */
function sectionOf(text: string, name: string): string {
  const start = text.search(new RegExp(`^\\[${name}\\]\\s*$`, 'm'))
  if (start < 0) return ''
  const rest = text.slice(start).split(/\r?\n/).slice(1).join('\n')
  const next = rest.search(/^\[[^\]]+\]\s*$/m)
  return next < 0 ? rest : rest.slice(0, next)
}

/** 视口是横的（宽大于高）。没写就是 Godot 默认的 1152×648 */
export function isLandscape(projectGodot: string): boolean {
  const display = sectionOf(projectGodot, 'display')
  const width = Number(/^window\/size\/viewport_width=(\d+)/m.exec(display)?.[1] ?? 1152)
  const height = Number(/^window\/size\/viewport_height=(\d+)/m.exec(display)?.[1] ?? 648)
  return width > height
}

/** 在 project.godot 的某一节里设一个键；没有这一节就加在末尾 */
export function setSetting(text: string, section: string, key: string, value: string): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const header = lines.findIndex((l) => l.trim() === `[${section}]`)
  if (header < 0) {
    const body = text.replace(/\s*$/, '')
    return `${body}${eol}${eol}[${section}]${eol}${eol}${key}=${value}${eol}`
  }
  let end = lines.length
  for (let i = header + 1; i < lines.length; i++) {
    if (/^\[[^\]]+\]\s*$/.test(lines[i])) {
      end = i
      break
    }
    if (lines[i].startsWith(`${key}=`)) {
      lines[i] = `${key}=${value}`
      return lines.join(eol)
    }
  }
  // 插在这一节最后一个非空行后面
  let at = end
  while (at > header + 1 && !lines[at - 1].trim()) at--
  lines.splice(at, 0, `${key}=${value}`)
  return lines.join(eol)
}

const AUTOLOAD = 'GDBoxTouch'
const SCRIPT_DIR = 'addons/gdbox_web'
const SCRIPT = `${SCRIPT_DIR}/touch_controls.gd`

export function touchScript(options: { touchControls: boolean; landscape: boolean }): string {
  const config = JSON.stringify(options)
  return `extends CanvasLayer
## GDBox 发布试玩加的手机适配：触屏方向键和按键（按下时发出游戏绑定的键盘按键）、横屏提示。
## 只在手机浏览器里出现，只存在于发布用的导出里，项目里没有这个文件。

const CONFIG = ${config}
const MAX_BUTTONS = 4
## 方向键对应的键码：方向键和 WASD
const DIRECTION_KEYS = {
	"left": [KEY_LEFT, KEY_A],
	"right": [KEY_RIGHT, KEY_D],
	"up": [KEY_UP, KEY_W],
	"down": [KEY_DOWN, KEY_S],
}
## 方向键上的三角形画出来，不用字符：网页版的自带字体不一定有箭头，也没有中文
const ARROW_ANGLE = {"left": PI, "right": 0.0, "up": -PI / 2.0, "down": PI / 2.0}

var _radius := 0.0
var _dpad: Array[TouchScreenButton] = []
var _dpad_directions: Array[String] = []
var _buttons: Array[TouchScreenButton] = []
var _rotate: Control
var _fullscreen: TouchScreenButton
var _fullscreen_check := 0.0


func _ready() -> void:
	if not (OS.has_feature("web_android") or OS.has_feature("web_ios")):
		queue_free()
		return
	layer = 128
	process_mode = Node.PROCESS_MODE_ALWAYS
	if CONFIG.landscape:
		_rotate = _rotate_hint()
	get_viewport().size_changed.connect(_layout)
	if CONFIG.touchControls:
		# 很多游戏在主场景的 _ready 里才往 InputMap 加动作，等两帧再读
		await get_tree().process_frame
		await get_tree().process_frame
		_build_controls()
	if JavaScriptBridge.eval("!!document.fullscreenEnabled", true):
		_fullscreen = _fullscreen_button()
	if _rotate:
		# 横屏提示盖在按键上面
		move_child(_rotate, -1)
	_layout()
	get_tree().node_added.connect(_on_node_added)
	_stay_last.call_deferred()


func _process(delta: float) -> void:
	if _rotate:
		var size := DisplayServer.window_get_size()
		_rotate.visible = size.y > size.x
	# 问网页一次要过一趟 JS，不必每帧问
	if _fullscreen:
		_fullscreen_check -= delta
		if _fullscreen_check <= 0.0:
			_fullscreen_check = 0.5
			_fullscreen.visible = not JavaScriptBridge.eval("!!document.fullscreenElement", true)


## 手机上手指点在按钮上时，引擎还会把这次触摸转成一次鼠标点击（emulate_mouse_from_touch）。
## 按钮下面那块的鼠标事件拦下，免得按跳跃时游戏同时收到一次点在右下角的鼠标。
## 要先于游戏收到事件，所以这个节点始终排在根节点的最后（_input 从后往前派）
func _input(event: InputEvent) -> void:
	if event is InputEventMouse and event.device == InputEvent.DEVICE_ID_EMULATION:
		for button in _all_buttons():
			if button.visible and button.texture_normal and Rect2(button.position, button.texture_normal.get_size()).has_point(event.position):
				get_viewport().set_input_as_handled()
				return


func _all_buttons() -> Array[TouchScreenButton]:
	var all: Array[TouchScreenButton] = []
	all.append_array(_dpad)
	all.append_array(_buttons)
	if _fullscreen:
		all.append(_fullscreen)
	return all


func _stay_last() -> void:
	var root := get_tree().root
	if get_parent() == root and get_index() != root.get_child_count() - 1:
		root.move_child(self, -1)


func _on_node_added(node: Node) -> void:
	if node != self and node.get_parent() == get_tree().root:
		_stay_last.call_deferred()


## 全屏按钮：四个角的折线。浏览器只认「在点击事件里」发起的全屏，而 Godot 到下一帧才处理触摸，
## 到那时已经不算用户点击了（手机 Chrome 报 Permissions check failed）。所以按钮只管画，
## 真正的全屏由网页自己的 touchend 监听发起：按钮在画布上的位置每次布局时告诉网页。
const FULLSCREEN_JS = "(function () {" + \
	"var c = document.querySelector('canvas'); if (!c || window.__gdboxFsBound) return; window.__gdboxFsBound = true;" + \
	"c.addEventListener('touchend', function (e) {" + \
	"var r = window.__gdboxFs; if (!r || document.fullscreenElement) return;" + \
	"var b = c.getBoundingClientRect(), sx = c.width / b.width, sy = c.height / b.height;" + \
	"for (var i = 0; i < e.changedTouches.length; i++) { var t = e.changedTouches[i];" + \
	"var x = (t.clientX - b.left) * sx, y = (t.clientY - b.top) * sy;" + \
	"if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {" + \
	"document.documentElement.requestFullscreen().then(function () {" + \
	"if (r.landscape && screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {});" + \
	"}).catch(function () {}); break; } } }, true); })()"


func _fullscreen_button() -> TouchScreenButton:
	JavaScriptBridge.eval(FULLSCREEN_JS)
	var button := TouchScreenButton.new()
	var icon := Node2D.new()
	icon.draw.connect(func():
		var r := _radius * 0.32
		var l := r * 0.6
		var w := maxf(_radius * 0.08, 1.5)
		for corner in [Vector2(-1, -1), Vector2(1, -1), Vector2(1, 1), Vector2(-1, 1)]:
			var tip: Vector2 = corner * r
			icon.draw_polyline(PackedVector2Array([tip - Vector2(corner.x * l, 0), tip, tip - Vector2(0, corner.y * l)]), Color(1, 1, 1, 0.9), w))
	button.add_child(icon)
	add_child(button)
	return button



func _keys_of(action: StringName) -> Array[int]:
	var keys: Array[int] = []
	for event in InputMap.action_get_events(action):
		if event is InputEventKey:
			var key: int = event.physical_keycode if event.physical_keycode else event.keycode
			if key and not keys.has(key):
				keys.append(key)
	return keys


func _direction_of(key: int) -> String:
	for direction in DIRECTION_KEYS:
		if DIRECTION_KEYS[direction].has(key):
			return direction
	return ""


## 游戏自己的动作（ui_ 开头的是引擎自带的，跳过）：全是方向键的放进方向键，其余各给一个按钮
func _build_controls() -> void:
	var directions := {}
	var buttons := []
	for action in InputMap.get_actions():
		if String(action).begins_with("ui_"):
			continue
		var keys := _keys_of(action)
		if keys.is_empty():
			continue
		var other := keys.filter(func(k): return _direction_of(k) == "")
		if other.is_empty():
			for key in keys:
				var direction := _direction_of(key)
				if not directions.has(direction):
					directions[direction] = key
		elif buttons.size() < MAX_BUTTONS:
			buttons.append({"label": _label(String(action), buttons.size()), "key": other[0]})
	for direction in ["left", "right", "up", "down"]:
		if directions.has(direction):
			_dpad.append(_button(directions[direction], "", true, direction))
			_dpad_directions.append(direction)
	for item in buttons:
		_buttons.append(_button(item.key, item.label, false, ""))


## 按钮上的字：动作名是英文就用它，否则按位置叫 A、B、C、D
func _label(action: String, index: int) -> String:
	var text := action.replace("_", " ")
	for c in text:
		if c.unicode_at(0) > 126:
			return "ABCD"[index]
	return text.substr(0, 10)


func _button(key: int, text: String, passby: bool, direction: String) -> TouchScreenButton:
	var button := TouchScreenButton.new()
	button.passby_press = passby
	button.pressed.connect(_send.bind(key, true))
	button.released.connect(_send.bind(key, false))
	if direction:
		var arrow := Polygon2D.new()
		arrow.color = Color(1, 1, 1, 0.85)
		arrow.rotation = ARROW_ANGLE[direction]
		button.add_child(arrow)
	else:
		var label := Label.new()
		label.text = text
		label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
		label.add_theme_color_override("font_color", Color(1, 1, 1, 0.9))
		button.add_child(label)
	add_child(button)
	return button


func _send(key: int, pressed: bool) -> void:
	var event := InputEventKey.new()
	event.keycode = key as Key
	event.physical_keycode = key as Key
	event.pressed = pressed
	Input.parse_input_event(event)


func _circle(radius: float, alpha: float) -> ImageTexture:
	var size := maxi(int(radius * 2.0), 4)
	var image := Image.create_empty(size, size, false, Image.FORMAT_RGBA8)
	var center := Vector2(size, size) / 2.0
	for y in size:
		for x in size:
			var edge := clampf(size / 2.0 - Vector2(x + 0.5, y + 0.5).distance_to(center), 0.0, 1.0)
			image.set_pixel(x, y, Color(0, 0, 0, alpha * edge))
	return ImageTexture.create_from_image(image)


func _layout() -> void:
	var rect := get_viewport().get_visible_rect()
	_radius = minf(rect.size.x, rect.size.y) * 0.085
	var margin := _radius * 0.6
	if not _dpad.is_empty() or not _buttons.is_empty() or _fullscreen:
		var normal := _circle(_radius, 0.35)
		var pressed := _circle(_radius, 0.6)
		var pad := rect.position + Vector2(margin + _radius * 2.2, rect.size.y - margin - _radius * 2.2)
		var offsets := {"left": Vector2(-1, 0), "right": Vector2(1, 0), "up": Vector2(0, -1), "down": Vector2(0, 1)}
		for i in _dpad.size():
			_place(_dpad[i], pad + offsets[_dpad_directions[i]] * _radius * 1.15, normal, pressed)
		for i in _buttons.size():
			var column := i % 2
			var row := int(i / 2.0)
			var at := rect.position + rect.size - Vector2(margin + _radius * (1.0 + column * 2.4), margin + _radius * (1.0 + row * 2.4))
			_place(_buttons[i], at, normal, pressed)
	if _fullscreen:
		var small := _radius * 0.7
		_fullscreen.texture_normal = _circle(small, 0.35)
		_fullscreen.texture_pressed = _circle(small, 0.6)
		_fullscreen.position = rect.position + Vector2(rect.size.x - margin - small * 2.0, margin)
		var icon := _fullscreen.get_child(0) as Node2D
		icon.position = Vector2(small, small)
		icon.queue_redraw()
		# 按钮在画布像素里的位置，给网页的 touchend 监听判断点没点中
		var to_window := get_viewport().get_final_transform()
		var corner := to_window * _fullscreen.position
		var extent := to_window.basis_xform(Vector2(small, small) * 2.0)
		JavaScriptBridge.eval("window.__gdboxFs = {x: %f, y: %f, w: %f, h: %f, landscape: %s}" % [corner.x, corner.y, extent.x, extent.y, "true" if CONFIG.landscape else "false"])
	if _rotate:
		_rotate.size = rect.size
		_rotate.position = rect.position
		_rotate.queue_redraw()


func _place(button: TouchScreenButton, center: Vector2, normal: Texture2D, pressed: Texture2D) -> void:
	button.texture_normal = normal
	button.texture_pressed = pressed
	button.position = center - Vector2(_radius, _radius)
	var child := button.get_child(0)
	if child is Polygon2D:
		var r := _radius * 0.45
		child.position = Vector2(_radius, _radius)
		child.polygon = PackedVector2Array([Vector2(r, 0), Vector2(-r * 0.6, -r * 0.8), Vector2(-r * 0.6, r * 0.8)])
	else:
		var label := child as Label
		label.size = Vector2(_radius * 2.0, _radius * 2.0)
		label.add_theme_font_size_override("font_size", maxi(int(_radius * 0.55), 8))


## 竖着拿手机时盖住画面：画一部横放的手机，下面一行英文
func _rotate_hint() -> Control:
	var cover := ColorRect.new()
	cover.color = Color(0, 0, 0, 0.85)
	cover.mouse_filter = Control.MOUSE_FILTER_STOP
	cover.draw.connect(func():
		var c := cover.size / 2.0
		var unit := minf(cover.size.x, cover.size.y) * 0.12
		var phone := Rect2(c - Vector2(unit * 1.6, unit * 0.9), Vector2(unit * 3.2, unit * 1.8))
		cover.draw_rect(phone, Color.WHITE, false, maxf(unit * 0.12, 2.0))
		cover.draw_circle(Vector2(phone.end.x - unit * 0.3, c.y), unit * 0.1, Color.WHITE))
	var label := Label.new()
	label.text = "Rotate your phone"
	label.set_anchors_preset(Control.PRESET_FULL_RECT)
	label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	label.vertical_alignment = VERTICAL_ALIGNMENT_BOTTOM
	label.offset_bottom = -24
	cover.add_child(label)
	cover.visible = false
	add_child(cover)
	return cover
`
}

/**
 * 导出副本里不启用 GDBox Link 编辑器插件：Godot 在副本上导入、导出时会开编辑器，插件一连上盒子，
 * 盒子就把这个临时副本当成新工程登记进「我的项目」（autoRegister）。导出用不到它
 */
export function withoutLinkPlugin(projectGodot: string): string {
  return projectGodot.replace(
    /^(enabled=PackedStringArray\()([^)]*)(\))/m,
    (_, open: string, list: string, close: string) =>
      open +
      list
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item && !/addons\/gdbox_link\//.test(item))
        .join(', ') +
      close
  )
}

/** 改导出副本：打开手机纹理格式，加上全屏按钮、触屏按键和横屏提示的自动加载脚本 */
export async function adaptForMobile(
  copyDir: string,
  options: { touchControls: boolean }
): Promise<{ touchControls: boolean; landscape: boolean }> {
  const file = join(copyDir, 'project.godot')
  let text = await readFile(file, 'utf8')
  text = withoutLinkPlugin(text)
  text = setSetting(text, 'rendering', 'textures/vram_compression/import_etc2_astc', 'true')
  const landscape = isLandscape(text)
  // 全屏按钮人人都要，所以脚本总是加；触屏按键和横屏提示按配置开关
  await mkdir(join(copyDir, SCRIPT_DIR), { recursive: true })
  await writeFile(
    join(copyDir, SCRIPT),
    touchScript({ touchControls: options.touchControls, landscape }),
    'utf8'
  )
  text = setSetting(text, 'autoload', AUTOLOAD, `"*res://${SCRIPT}"`)
  await writeFile(file, text, 'utf8')
  return { touchControls: options.touchControls, landscape }
}
