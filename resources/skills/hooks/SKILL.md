---
name: hooks
description: Writes and edits GDBox hooks — small scripts registered in hooks.json that run before or after the assistant's tool calls and can approve, block, ask, rewrite arguments or add a note. Use when the user wants something to happen automatically every time the assistant does a certain kind of action, says things like "以后改文件前先 p4 edit"、"这个目录别让它碰"、"Sandbox 里的改动不用问我"、"它老是不说话，几步不汇报就提醒它"、"帮我写个 hook", or asks why a hook blocked a call. Do not use for one-off actions the user wants done right now, for Godot editor scripts or plugins, or for skills that teach the assistant a procedure.
---

# Hook

Hook 是用户自己的一条命令，盒子在固定时机替用户跑它。它能批准、拦下、强制确认、改参数，或者补一句话给你。

## Quick Start

1. 问清楚两件事：**什么时机**（哪类工具调用之前 / 之后），**做什么**（拦、放、问、改、提醒）。
2. 决定放哪：
   - 只跟这个工程有关、要分享给同事 → 工程 `<工程根>/.gdbox/hooks.json`，脚本放 `<工程根>/.gdbox/hooks/`。
   - 跟人走、所有工程都要 → 个人 `%APPDATA%\GDBox\hooks.json`（macOS：`~/Library/Application Support/GDBox/hooks.json`），脚本放同目录的 `hooks/`。
3. 用 `write_local_file` 写脚本；`hooks.json` 已存在就先 `read_local_file` 再 `edit_local_file`，不要整份覆盖掉别人的 hook。
4. 按下面「验证」测一遍，再告诉用户写了什么、什么时候会触发、怎么关。

## hooks.json

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "write_local_file|edit_local_file",
        "hooks": [
          { "type": "command", "command": "python .gdbox/hooks/p4_checkout.py", "timeout": 60, "failClosed": true }
        ]
      }
    ]
  }
}
```

- 工具事件：`PreToolUse`（工具执行前）、`PostToolUse`（成功后）、`PostToolUseFailure`（执行了但失败后）。
- 会话事件（不写 `matcher`）：`UserPromptSubmit`（用户每发一条消息、每次插话）、`SessionStart`（新会话第一条消息前）、`Stop`（一轮要结束时）。
- `matcher`：工具名正则，**匹配整个名字**。`editor_play` 只匹配它自己，要匹配所有 `editor_` 开头的工具就写 `editor_.*`。不写或写 `*` 是全部工具。
- `command`：交给系统 shell（Windows 是 cmd）。工程 hook 的工作目录是工程根，个人 hook 是 `%APPDATA%\GDBox`。
- `timeout`：秒，默认 60。
- `failClosed`：hook 自己崩了、超时时是否拦下这一步。签出、禁写这类规则写 `true`；提醒、记日志写 `false` 或不写。

工程里的 hook 第一次运行前，盒子会请用户确认信任这个工程，你不用替用户去点。

## 脚本怎么写

默认用 Python。先 `run_shell_command("python --version")` 确认有；没有就改写成 PowerShell，命令写 `powershell -NoProfile -ExecutionPolicy Bypass -File .gdbox/hooks/x.ps1`。

**输入**：标准输入里一个 JSON。

| 字段 | 内容 |
|---|---|
| `hook_event_name` | `PreToolUse` / `PostToolUse` / `PostToolUseFailure` |
| `tool_name`、`tool_input`、`tool_use_id` | 这次调用的工具、参数、编号 |
| `tool_response` | `PostToolUse`：`{ "text": ..., "truncated": ... }` |
| `error` | `PostToolUseFailure`：失败信息 |
| `affected_paths` | `PreToolUse`：这次会写的磁盘文件。`write_local_file` / `edit_local_file` 是它的 `path`（绝对路径）；别的工具算不出来就没有这个字段 |
| `prompt` | `UserPromptSubmit`：用户发的这条消息 |
| `stop_hook_active`、`last_assistant_message` | `Stop`：上一次续跑是不是 Stop hook 要求的；你最后说的话 |
| `assistant_text` | 发起这批调用的那条消息里你写的正文，没写为空串 |
| `batch_id` | 同一条消息里的几次调用共用一个 |
| `session_id`、`cwd`、`permission_mode` | 会话、工作目录、审批档位（`default` / `acceptEdits` / `bypassPermissions` / `plan`） |

环境变量 `GDBOX_PROJECT_DIR` 是工程根。

**输出**：

- 退出码 0、什么都不打印：放行，照常走审批。
- 退出码 2：拦下（`PreToolUse`），标准错误的内容就是给你的原因。`Post*` 里退出码 2 只把标准错误交给你。
- 退出码 0 并打印 JSON：

```json
{ "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow",
    "permissionDecisionReason": "Sandbox 目录不用问",
    "updatedInput": { "path": "D:/Game/sandbox/a.gd", "content": "..." } } }
```

`permissionDecision`：`allow` 不弹确认，`deny` 拦下，`ask` 一定弹确认。`updatedInput` 替换**整个**参数对象，要带上所有字段。`Post*` 事件用 `"additionalContext": "..."` 补一句话给你。

会话事件：

- `UserPromptSubmit`：退出码 2 或 `{"decision": "block", "reason": "..."}` 拦下这条消息；打印纯文本或 `additionalContext` 就是补给你的话。
- `SessionStart`：打印纯文本或 `additionalContext` 补话。退出码 2 拦不了什么，只显示给用户。
- `Stop`：`{"decision": "block", "reason": "..."}` 不让这一轮结束，`reason` 交给你接着干。`stop_hook_active` 为 `true` 时说明已经续过一次，脚本要据此放行，否则会一直续下去。

**日志写到标准错误**。标准输出只能是 JSON 或空，打了别的会被当成 hook 出错。

## 例子

### 改文件前先 P4 签出

```python
import json, subprocess, sys
call = json.load(sys.stdin)
path = (call.get("tool_input") or {}).get("path")
if not path:
    sys.exit(0)
done = subprocess.run(["p4", "edit", path], capture_output=True, text=True)
if done.returncode != 0 and "not on client" not in done.stderr:
    print(f"p4 edit 失败：{done.stderr.strip()}", file=sys.stderr)
    sys.exit(2)
```

matcher 写 `write_local_file|edit_local_file`，`failClosed: true`。

### 某个目录要先问、某个目录不用问

```python
import json, sys
call = json.load(sys.stdin)
path = str((call.get("tool_input") or {}).get("path", "")).replace("\\", "/")
def decide(decision, reason):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
        "permissionDecision": decision, "permissionDecisionReason": reason}}, ensure_ascii=False))
if path.endswith("/project.godot"):
    decide("ask", "改 project.godot 要先确认")
elif "/sandbox/" in path:
    decide("allow", "Sandbox 目录不用问")
```

### 连续几批调用不说话就提醒汇报

```python
import json, os, sys, tempfile
call = json.load(sys.stdin)
state = os.path.join(tempfile.gettempdir(), f"gdbox-silent-{call['session_id']}.json")
seen = json.load(open(state)) if os.path.exists(state) else {"batches": [], "silent": 0}
if call["batch_id"] in seen["batches"]:
    sys.exit(0)
seen["batches"] = (seen["batches"] + [call["batch_id"]])[-50:]
seen["silent"] = 0 if call["assistant_text"].strip() else seen["silent"] + 1
json.dump(seen, open(state, "w"))
if seen["silent"] >= 5:
    seen["silent"] = 0
    json.dump(seen, open(state, "w"))
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse",
        "additionalContext": "你已经连续几步只调工具没说话。先用一两句告诉用户查到了什么、接下来做什么。"}},
        ensure_ascii=False))
```

挂在 `PostToolUse`，不写 matcher。同一批并行调用会各跑一次，所以按 `batch_id` 去重。阈值 5 跟用户确认，这是他的偏好。

## 验证

写完不能只说「写好了」。

1. 用 `run_shell_command` 喂一份假输入跑脚本，看退出码和输出对不对：`echo {"tool_name":"edit_local_file","tool_input":{"path":"D:/Game/project.godot"},"batch_id":"b1","assistant_text":"","session_id":"t"} | python .gdbox/hooks/x.py`。拦、放、问三种情况各喂一次。
2. 告诉用户下一次哪个动作会触发它，请用户看一眼对话里有没有出现 hook 那一行。你自己调一次被 matcher 命中的工具也能验证，但只在这次调用本来就该做时才调。

## Constraints

- **波及面**：个人 hook 影响这个用户的所有会话；工程 hook 会跟着仓库影响整个团队。写工程 hook 前跟用户确认要不要分享给团队。
- 先轻后重：能用 `ask` 解决的不用 `deny`；能拦下让你自己改参数的，不用 `updatedInput` 悄悄改。
- 不要在 hook 里做耗时很长的事：每次匹配的工具调用都要等它跑完。
- `hooks.json` 写坏了，那几条不生效，别的照常；改完用 `read_local_file` 读回来确认是合法 JSON。

## Failure Handling

- 用户说「hook 把我拦了」：读 `hooks.json` 找到对应脚本，读脚本，告诉用户是哪条规则、原因是什么，问要不要改规则。不要绕开它换个工具做同一件事。
- hook 报「标准输出不是 JSON」：脚本往标准输出打了日志，改成写标准错误。
- hook 超时：调大 `timeout`，或者把慢的部分移出 hook。

## Escalation

hook 只能挂在上面六个事件上。用户要的时机不在其中（例如「每隔十分钟」），告诉用户 hook 做不到，换成定时任务或写成技能。
