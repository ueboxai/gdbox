@tool
extends RefCounted

## 用户改了什么：给撤销记录里的每一步编一个不会再用第二次的号。
##
## Godot 只给「第几步」和版本号，撤销之后再改，这两个都会和被撤掉的那一步重复，
## 拿去比「演示前后多了哪些」会漏掉或认错。所以在每次提交时自己记号，重做回来的还是原来的号。
## 切换场景前后的步骤都留着，不会把另一个场景以前的改动当成新的。

var _manager
## 当前场景的撤销历史编号，没有场景返回 -1
var _current_history: Callable
## 历史编号 → {"actions": 从旧到新的每一步, "current": 做到第几步, "version": 版本号}
var _histories := {}
var _last_id := 0


func _init(manager, current_history: Callable) -> void:
	_manager = manager
	_current_history = current_history
	_manager.history_changed.connect(_sync.bind(true))
	_manager.version_changed.connect(_sync.bind(false))
	_sync(false)


## 切到的场景里已有的步骤先登记成旧的。插件装上之前就有的没有号，不会报出去
func scene_changed(_root = null) -> void:
	_sync(false)


## 还生效的步骤，从旧到新。撤销掉的不算
func entries(limit: int) -> Array:
	var all := []
	for seen in _histories.values():
		for action in seen.actions.slice(0, seen.current + 1):
			if action.id:
				all.append(action)
	all.sort_custom(func(a, b): return a.id < b.id)
	return all.slice(-limit).map(func(action): return {"id": str(action.id), "title": action.title})


## 信号不说是哪个历史变了，所以见过的都对一遍。committed 为真是提交或清空，为假是撤销或重做
func _sync(committed: bool) -> void:
	var ids := [EditorUndoRedoManager.GLOBAL_HISTORY]
	ids.append_array(_histories.keys())
	var scene: int = _current_history.call()
	if scene >= 0:
		ids.append(scene)
	var done := {}
	for id in ids:
		if not done.has(id):
			done[id] = true
			_sync_history(id, committed)


func _sync_history(id: int, committed: bool) -> void:
	var undo_redo: UndoRedo = _manager.get_history_undo_redo(id)
	# 场景关掉后历史就没了，记下的步骤照样算数
	if undo_redo == null:
		return
	var count := undo_redo.get_history_count()
	var current := undo_redo.get_current_action()
	var version := undo_redo.get_version()
	var seen: Dictionary = _histories.get(id, {})
	var actions: Array = seen.get("actions", [])
	# 连着拖一个数值会并进上一步，版本号不变，不算新的一步
	if committed and count > 0 and version > seen.get("version", 0):
		actions = actions.slice(0, seen.get("current", -1) + 1)
		_last_id = maxi(_last_id + 1, int(Time.get_unix_time_from_system() * 1000.0))
		actions.append({"id": _last_id, "title": undo_redo.get_action_name(current)})
	# 撤销步数到上限时从最旧的丢起；多出来的是插件装上之前就有的
	actions = actions.slice(maxi(0, actions.size() - count))
	while actions.size() < count:
		actions.push_front({"id": 0, "title": ""})
	_histories[id] = {"actions": actions, "current": current, "version": version}
