# gdbox-relay — 远程控制中转

GDBox 桌面端和手机都主动连到这里，中转按主机 id 把两边的帧对上。帧在两端用配对链接里的密钥
加密（AES-256-GCM，密钥在链接 `#` 后面，浏览器不会发给服务器），中转只看得到密文。

English TL;DR: a WebSocket relay for GDBox remote access. Desktop and phone both connect out;
frames are end-to-end encrypted with a key that never reaches the relay. Configure with
`RELAY_AUTH_URL` (validate the host's key against an HTTP endpoint) or `RELAY_SHARED_SECRET`.

## 运行

```bash
cd packages/relay
pnpm install
pnpm build
RELAY_SHARED_SECRET=换成一串随机字符 PORT=8790 pnpm start
```

| 变量                  | 默认        | 作用                                             |
| --------------------- | ----------- | ------------------------------------------------ |
| `PORT`                | `8790`      | 监听端口                                         |
| `HOST`                | `127.0.0.1` | 监听地址。放在反向代理（负责 HTTPS）后面         |
| `RELAY_AUTH_URL`      |             | 拿主机的 key 当 Bearer 去 GET 这个地址，200 放行 |
| `RELAY_SHARED_SECRET` |             | 自建时用：主机的 key 必须等于它                  |
| `RELAY_MAX_HOSTS`     | `3`         | 每个账号（同一把 key）最多几台主机在线           |
| `RELAY_MAX_CLIENTS`   | `10`        | 每台主机最多几个手机同时连                       |

`RELAY_AUTH_URL` 和 `RELAY_SHARED_SECRET` 必须填一个。

## 反向代理

把 `/relay/` 整段转给中转，WebSocket 要放行升级：

```nginx
location /relay/ {
  proxy_pass http://127.0.0.1:8790;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_read_timeout 3600s;
}
```

## 桌面端

设置 → 远程控制 → 中转：开「通过中转连接」。用官方中转时需要已连接 Box Plan；
用自建中转时填地址（如 `https://relay.example.com`）和 `RELAY_SHARED_SECRET` 的值。
