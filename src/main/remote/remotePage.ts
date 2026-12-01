/**
 * 手机上打开的远程控制页面。整页一个文件，由 remoteServer 直接回给浏览器 ——
 * 不进渲染层的构建，也不加打包配置。
 *
 * 所有外来文字一律走 textContent，不拼 innerHTML。
 */

export const REMOTE_PAGE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>GDBox</title>
<style>
:root {
  --bg: #f6f6f7; --panel: #ffffff; --text: #1d1d1f; --muted: #6e6e73; --border: #e3e3e6;
  --accent: #3a6df0; --accent-text: #ffffff; --danger: #d33a3a; --user: #e8eefc;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161618; --panel: #1f1f22; --text: #f2f2f3; --muted: #9a9aa0; --border: #2e2e33;
    --accent: #5b86ff; --accent-text: #ffffff; --danger: #ff6b6b; --user: #26304a;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--text);
  font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
button { font: inherit; border: 1px solid var(--border); background: var(--panel); color: var(--text);
  border-radius: 10px; padding: 8px 14px; cursor: pointer; }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
button.danger { color: var(--danger); }
button:disabled { opacity: .5; }
input, textarea { font: inherit; color: var(--text); background: var(--panel); border: 1px solid var(--border);
  border-radius: 10px; padding: 10px 12px; width: 100%; }
header { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 10px;
  padding: 10px 14px; background: var(--panel); border-bottom: 1px solid var(--border); }
header h1 { flex: 1; font-size: 16px; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
main { padding: 12px 14px 120px; max-width: 760px; margin: 0 auto; }
.center { max-width: 360px; margin: 18vh auto 0; display: flex; flex-direction: column; gap: 12px; padding: 0 16px; }
.error { color: var(--danger); min-height: 1.5em; }
.chat-item { display: block; width: 100%; text-align: left; margin-bottom: 8px; padding: 12px 14px; }
.chat-item .meta, .msg .meta { color: var(--muted); font-size: 12px; }
.chat-item .preview { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msg { margin: 10px 0; padding: 10px 12px; border-radius: 12px; background: var(--panel);
  border: 1px solid var(--border); white-space: pre-wrap; word-break: break-word; }
.msg.user { background: var(--user); margin-left: 12%; }
.tools { color: var(--muted); font-size: 12px; margin-top: 6px; }
.card { margin: 10px 0; padding: 12px; border-radius: 12px; border: 1px solid var(--accent); background: var(--panel); }
.card .row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; }
.option.selected { border-color: var(--accent); color: var(--accent); }
footer { position: fixed; left: 0; right: 0; bottom: 0; padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  background: var(--panel); border-top: 1px solid var(--border); display: flex; gap: 8px; }
footer textarea { resize: none; height: 44px; }
.hidden { display: none !important; }
</style>
</head>
<body>
<div id="app"></div>
<script>
(function () {
  var zh = /^zh/i.test(navigator.language || '');
  var T = zh ? {
    pair: '配对', code: '配对码', invalid: '配对码不对或已过期', locked: '尝试次数太多，稍后再试',
    chats: '对话', empty: '没有对话', back: '返回', stop: '停止', send: '发送', placeholder: '输入消息',
    approve: '批准', always: '本次对话都批准', reject: '拒绝', submit: '提交', skip: '跳过',
    readOnly: '这台设备只能查看', failed: '操作失败', running: '运行中', offline: '连接断开，正在重连',
    approval: '需要审批', question: '需要回答'
  } : {
    pair: 'Pair', code: 'Pairing code', invalid: 'Code is wrong or expired', locked: 'Too many attempts. Try again later',
    chats: 'Chats', empty: 'No chats', back: 'Back', stop: 'Stop', send: 'Send', placeholder: 'Message',
    approve: 'Approve', always: 'Approve for this chat', reject: 'Reject', submit: 'Submit', skip: 'Skip',
    readOnly: 'This device is view-only', failed: 'Action failed', running: 'Running', offline: 'Disconnected. Reconnecting',
    approval: 'Approval needed', question: 'Question'
  };
  var KEY = 'gdbox-remote-token';
  var app = document.getElementById('app');
  var state = { token: localStorage.getItem(KEY) || '', scope: 'read', chatId: '', live: '', liveTools: [],
    pending: [], ws: null, retry: 0, reloadTimer: 0 };

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'class') node.className = attrs[k];
      else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
      else node.setAttribute(k, attrs[k]);
    }
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }
  function clear() { while (app.firstChild) app.removeChild(app.firstChild); }
  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: Object.assign({ 'Content-Type': 'application/json' },
        state.token ? { Authorization: 'Bearer ' + state.token } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      if (res.status === 401 && path !== '/rc/pair') { logout(); throw new Error('unauthorized'); }
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) { var e = new Error(data.error || String(res.status)); e.status = res.status; throw e; }
        return data;
      });
    });
  }
  function logout() { localStorage.removeItem(KEY); state.token = ''; if (state.ws) state.ws.close(); showPair(''); }
  function deviceName() {
    var ua = navigator.userAgent;
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/iPad/.test(ua)) return 'iPad';
    if (/Android/.test(ua)) return 'Android';
    if (/Mac/.test(ua)) return 'Mac';
    if (/Windows/.test(ua)) return 'Windows';
    return 'Browser';
  }
  function time(ms) { return ms ? new Date(ms).toLocaleString() : ''; }

  function showPair(code) {
    clear();
    var input = el('input', { placeholder: T.code, autocomplete: 'off', autocapitalize: 'characters' });
    input.value = code || '';
    var error = el('div', { class: 'error' });
    var button = el('button', { class: 'primary', text: T.pair, onclick: function () {
      button.disabled = true;
      api('POST', '/rc/pair', { code: input.value, name: deviceName() }).then(function (data) {
        state.token = data.token; localStorage.setItem(KEY, data.token); start();
      }).catch(function (e) {
        error.textContent = e.status === 429 ? T.locked : T.invalid; button.disabled = false;
      });
    } });
    app.appendChild(el('div', { class: 'center' }, [el('h2', { text: 'GDBox' }), input, button, error]));
    if (code) button.click();
  }

  function showList() {
    state.chatId = ''; state.pending = [];
    api('GET', '/rc/chats').then(function (data) {
      if (state.chatId) return;
      clear();
      app.appendChild(el('header', null, [el('h1', { text: T.chats })]));
      var main = el('main');
      if (!data.chats.length) main.appendChild(el('p', { class: 'meta', text: T.empty }));
      data.chats.forEach(function (chat) {
        main.appendChild(el('button', { class: 'chat-item', onclick: function () { openChat(chat.id, chat.title); } }, [
          el('div', { text: chat.title }),
          chat.preview ? el('div', { class: 'preview', text: chat.preview }) : null,
          el('div', { class: 'meta', text: [chat.project, time(chat.updatedAt)].filter(Boolean).join(' · ') })
        ]));
      });
      app.appendChild(main);
    }).catch(function () {});
  }

  function openChat(id, title) {
    state.chatId = id; state.title = title || ''; state.live = ''; state.liveTools = [];
    loadChat();
  }

  function loadChat() {
    var id = state.chatId;
    api('GET', '/rc/chats/' + encodeURIComponent(id)).then(function (data) {
      if (state.chatId !== id) return;
      state.messages = data.messages; state.pending = data.pending || [];
      var last = data.messages[data.messages.length - 1];
      if (last && last.status !== 'typing') { state.live = ''; state.liveTools = []; }
      renderChat();
    }).catch(function () {});
  }

  function act(path, body, button) {
    if (button) button.disabled = true;
    return api('POST', '/rc/chats/' + encodeURIComponent(state.chatId) + path, body).catch(function (e) {
      alert(e.status === 403 ? T.readOnly : T.failed + (e.message ? ': ' + e.message : ''));
      if (button) button.disabled = false;
      throw e;
    });
  }

  function approvalCard(item) {
    var row = el('div', { class: 'row' }, [
      el('button', { class: 'primary', text: T.approve, onclick: function (e) { act('/approval', { toolCallId: item.toolCallId, verdict: 'approve' }, e.target); } }),
      item.allowAlways ? el('button', { text: T.always, onclick: function (e) { act('/approval', { toolCallId: item.toolCallId, verdict: 'always' }, e.target); } }) : null,
      el('button', { class: 'danger', text: T.reject, onclick: function (e) { act('/approval', { toolCallId: item.toolCallId, verdict: 'reject' }, e.target); } })
    ]);
    return el('div', { class: 'card' }, [
      el('div', { class: 'meta', text: T.approval }),
      el('div', { text: item.toolName + (item.risk ? ' · ' + item.risk : '') }),
      state.scope === 'operate' ? row : null
    ]);
  }

  function questionCard(item) {
    var picked = item.questions.map(function () { return []; });
    var card = el('div', { class: 'card' }, [el('div', { class: 'meta', text: T.question })]);
    item.questions.forEach(function (q, qi) {
      card.appendChild(el('div', { text: q.question }));
      var row = el('div', { class: 'row' });
      q.options.forEach(function (option) {
        var b = el('button', { class: 'option', text: option.label, onclick: function () {
          var list = picked[qi], at = list.indexOf(option.label);
          if (q.multiSelect) { if (at >= 0) list.splice(at, 1); else list.push(option.label); }
          else picked[qi] = at >= 0 ? [] : [option.label];
          Array.prototype.forEach.call(row.children, function (child) {
            child.classList.toggle('selected', picked[qi].indexOf(child.textContent) >= 0);
          });
        } });
        row.appendChild(b);
      });
      card.appendChild(row);
    });
    if (state.scope === 'operate') {
      card.appendChild(el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: T.submit, onclick: function (e) {
          act('/question', { toolCallId: item.toolCallId, action: 'accept',
            answers: picked.map(function (p) { return p.join('、'); }) }, e.target);
        } }),
        el('button', { text: T.skip, onclick: function (e) { act('/question', { toolCallId: item.toolCallId, action: 'decline' }, e.target); } })
      ]));
    }
    return card;
  }

  function renderChat() {
    clear();
    var running = state.live || state.liveTools.length || (state.messages || []).some(function (m) { return m.status === 'typing'; });
    var stop = el('button', { class: 'danger', text: T.stop, onclick: function (e) { act('/stop', {}, e.target); } });
    if (!running || state.scope !== 'operate') stop.classList.add('hidden');
    app.appendChild(el('header', null, [
      el('button', { text: T.back, onclick: showList }), el('h1', { text: state.title }), stop
    ]));
    var main = el('main');
    (state.messages || []).forEach(function (m) {
      if (!m.text && !m.tools.length && m.status !== 'typing') return;
      main.appendChild(el('div', { class: 'msg ' + m.role }, [
        document.createTextNode(m.text || (m.status === 'typing' ? T.running : '')),
        m.tools.length ? el('div', { class: 'tools', text: m.tools.join(' · ') }) : null
      ]));
    });
    if (state.live || state.liveTools.length) {
      main.appendChild(el('div', { class: 'msg assistant' }, [
        document.createTextNode(state.live || T.running),
        state.liveTools.length ? el('div', { class: 'tools', text: state.liveTools.join(' · ') }) : null
      ]));
    }
    state.pending.forEach(function (item) {
      main.appendChild(item.type === 'approval' ? approvalCard(item) : questionCard(item));
    });
    app.appendChild(main);
    if (state.scope === 'operate') {
      var input = el('textarea', { placeholder: T.placeholder });
      var send = el('button', { class: 'primary', text: T.send, onclick: function () {
        var text = input.value.trim(); if (!text) return;
        act('/send', { text: text }, send).then(function () {
          state.messages.push({ id: 'local', role: 'user', text: text, tools: [] });
          state.live = ''; state.liveTools = []; renderChat();
        });
      } });
      app.appendChild(el('footer', null, [input, send]));
    }
    window.scrollTo(0, document.body.scrollHeight);
  }

  function onEvent(event) {
    if (event.type === 'ready') { state.scope = event.scope; state.retry = 0; return; }
    if (!state.chatId) { if (event.type === 'done' || event.type === 'released') showList(); return; }
    if (event.chatId !== state.chatId) return;
    if (event.type === 'started') { state.live = ''; state.liveTools = []; }
    else if (event.type === 'text') state.live += event.text;
    else if (event.type === 'tool') state.liveTools.push(event.toolName);
    else if (event.type === 'approval' || event.type === 'question') {
      state.pending = state.pending.filter(function (p) { return p.toolCallId !== event.toolCallId; }).concat([event]);
    } else if (event.type === 'approval-settled' || event.type === 'question-settled') {
      state.pending = state.pending.filter(function (p) { return p.toolCallId !== event.toolCallId; });
    } else if (event.type === 'done' || event.type === 'stopped' || event.type === 'error' || event.type === 'released') {
      clearTimeout(state.reloadTimer);
      // 桌面端每 2 秒落一次盘，等它写完再读
      state.reloadTimer = setTimeout(loadChat, 2500);
      return;
    } else return;
    renderChat();
  }

  function connect() {
    var ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/rc/events');
    state.ws = ws;
    ws.onopen = function () { ws.send(JSON.stringify({ type: 'auth', token: state.token })); };
    ws.onmessage = function (e) { try { onEvent(JSON.parse(e.data)); } catch (err) {} };
    ws.onclose = function (e) {
      if (e.code === 4003) { logout(); return; }
      if (!state.token) return;
      state.retry = Math.min(state.retry + 1, 6);
      setTimeout(connect, 1000 * state.retry);
    };
  }

  function start() {
    api('GET', '/rc/me').then(function (me) { state.scope = me.scope; connect(); showList(); }).catch(function () {});
  }

  var params = new URLSearchParams(location.search);
  var code = params.get('code');
  if (code) history.replaceState(null, '', location.pathname);
  if (code || !state.token) showPair(code || ''); else start();
})();
</script>
</body>
</html>
`
