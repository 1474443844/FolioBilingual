# 部署文档 · FolioBilingual 自托管指南

本文档介绍如何将 **墨韵双译 · FolioBilingual** 部署到你自己的 Linux 云服务器、VPS 或 Docker 环境中。

---

## 一、架构与运行特性说明

在开始部署前，建议了解本应用的运行机制：

1. **单服务前后端一体架构**：
   - 前端经 `npm run build` 编译为纯静态文件输出至 `dist/`。
   - 后端 `server.ts`（Express）在 `NODE_ENV=production` 时会自动托管 `dist/` 静态资源并处理所有 `/api/*` 代理接口，仅需对外暴露 **1 个端口**（默认 `3000`）。
2. **无需数据库**：
   - PDF 文件二进制与提取段落存储在用户浏览器的 `IndexedDB`，生词本、翻译缓存及偏好设置存储在 `localStorage`。
   - 跨设备同步通过应用内置的 **WebDAV** 或 **JSON 导入导出** 完成，服务端无状态、内存占用低，重启不会丢失用户数据。
3. **关于大模型 API（内置 vs 自定义）**：
   - **内置引擎**：由服务端环境变量 `GEMINI_API_KEY` 驱动（调用 Google Gemini API）。只要服务器配置了该环境变量且能访问 `generativelanguage.googleapis.com`，自部署后**仍可正常使用**。
   - **自定义提供商**：若不配置 `GEMINI_API_KEY` 或服务器无法直连 Google，完全可以留空不配，直接在网页「设置 → AI 翻译模型」中配置任意 OpenAI 兼容（如 DeepSeek、通义千问、OpenRouter、硅基流动等）、Anthropic 或 Gemini 代理接口。
   - **权威词典查词**：依赖服务端出网访问公共词典接口（`dict.youdao.com`、`api.dictionaryapi.dev`），**不需要任何大模型 Key**。

---

## 二、环境要求

- **操作系统**：Linux（Ubuntu / Debian / CentOS 等）、macOS 或支持 Docker 的环境
- **Node.js**：
  - 推荐 **`Node.js 22.18+`**（支持 `node server.ts` 原生运行 TypeScript）
  - 若使用 **`Node.js 20.x`**，启动命令请改用 `npx tsx server.ts`（`tsx` 已包含在依赖中）
- **内存建议**：构建阶段（`vite build`）建议至少 `1 GB` 可用内存；运行时常驻内存约 `80–150 MB`

---

## 三、环境变量说明

在项目根目录创建 `.env` 文件（可从 `.env.example` 复制）：

```env
# 生产环境标识（必填，开启后才会托管 dist/ 静态构建产物）
NODE_ENV=production

# 服务监听端口（默认 3000）
PORT=3000

# 可选：内置 Gemini/Gemma 模型 API Key
# 不使用内置模型（仅用前端自定义 LLM）时可省略或留空
GEMINI_API_KEY=

# 可选：是否允许自定义 LLM 提供商使用本机/内网代理（如 http://127.0.0.1:7890 或 socks5h://127.0.0.1:1080）
# 默认关闭以保护云端多租户安全；个人自部署环境如需走本地代理客户端，可设为 true
ALLOW_LOCAL_PROXY=false
```

> **安全提醒**：请勿将包含真实 `GEMINI_API_KEY` 的 `.env` 文件提交到公开代码仓库。

---

## 四、部署方式一：Linux 服务器直接部署（PM2）

适合常规 VPS / 云服务器部署。

### 1. 获取代码并安装依赖

```bash
git clone <你的仓库地址> folio-bilingual
cd folio-bilingual

# 安装依赖（注意：若通过 tsx 运行或需要现场构建，请不要加 --omit=dev）
# 项目包含 bun.lock，也可直接使用 `bun install`（更快且锁定依赖版本）
npm install
```

### 2. 配置环境变量

```bash
cp .env.example .env
nano .env
```

至少确认包含：

```env
NODE_ENV=production
PORT=3000
# GEMINI_API_KEY=你的密钥（可选）
```

### 3. 构建前端产物

```bash
npm run build
```

构建成功后，根目录下会生成 `dist/` 目录。

### 4. 使用 PM2 守护进程运行

```bash
# 若尚未安装 PM2
npm install -g pm2

# Node.js 22.18+ 启动方式
NODE_ENV=production pm2 start server.ts --name folio-bilingual --interpreter node

# 若服务器是 Node.js 20.x，请改用以下启动命令：
# NODE_ENV=production pm2 start "npx tsx server.ts" --name folio-bilingual

# 保存进程列表并设置开机自启
pm2 save
pm2 startup
```

### 5. 验证服务状态

```bash
curl http://127.0.0.1:3000/api/health
# 预期返回：{"ok":true}
```

### 日常更新与重启

```bash
git pull
npm install
npm run build
pm2 restart folio-bilingual
```

---

## 五、部署方式二：systemd 服务部署

如果不希望引入 PM2，可直接使用 Linux 原生 `systemd` 管理。

创建 `/etc/systemd/system/folio-bilingual.service`：

```ini
[Unit]
Description=FolioBilingual PDF Reader
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/folio-bilingual
Environment=NODE_ENV=production
Environment=PORT=3000
EnvironmentFile=-/opt/folio-bilingual/.env
# Node.js 22.18+ 可直接用 /usr/bin/node server.ts；Node 20 请改为 /opt/folio-bilingual/node_modules/.bin/tsx server.ts
ExecStart=/usr/bin/node /opt/folio-bilingual/server.ts
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

启用并启动服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now folio-bilingual
sudo systemctl status folio-bilingual
```

---

## 六、部署方式三：Docker / Docker Compose 部署

### 1. 在项目根目录创建 `Dockerfile`

```dockerfile
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* bun.lock* ./
RUN npm install

COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.ts"]
```

### 2. 创建 `docker-compose.yml`

```yaml
services:
  folio-bilingual:
    build: .
    container_name: folio-bilingual
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      NODE_ENV: production
      PORT: 3000
      # 可选：按需注入，或在同级 .env 文件中设置
      GEMINI_API_KEY: ${GEMINI_API_KEY:-}
```

### 3. 启动容器

```bash
docker compose up -d --build
docker compose logs -f
```

---

## 七、反向代理与 HTTPS 配置

强烈建议通过 **Nginx** 或 **Caddy** 暴露公网 HTTPS 访问（HTTPS 可确保浏览器剪贴板复制、发音播放、PWA/存储配额及自定义 API 密钥传输更安全）。

### Nginx 示例配置

```nginx
server {
    listen 80;
    server_name read.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name read.example.com;

    ssl_certificate     /etc/letsencrypt/live/read.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/read.example.com/privkey.pem;

    # 允许上传较大的 WebDAV 同步 JSON 包（与后端 express.json 6mb 对齐）
    client_max_body_size 10m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 大段落批量翻译时大模型响应可能较慢，适当调大超时时间
        proxy_connect_timeout 30s;
        proxy_send_timeout 180s;
        proxy_read_timeout 180s;
    }
}
```

### Caddy 示例配置（自动申请 SSL 证书）

```caddyfile
read.example.com {
    reverse_proxy 127.0.0.1:3000 {
        transport http {
            read_timeout 180s
        }
    }
}
```

---

## 八、网络与安全注意事项

1. **SSRF 内网地址保护（重要）**：
   - 出于公网部署安全考虑，`server.ts` 中的 `validatePublicHttpUrl` 默认会拦截指向 `localhost`、`.local`、`.internal` 以及私有内网网段（`10.x`、`172.16-31.x`、`192.168.x`、`127.x`）的自定义 LLM 地址和 WebDAV 地址。
   - 若你在**局域网/内网**自建了 Ollama、vLLM、One-API 或本地 Nextcloud 并希望连接，请通过带公网解析的域名代理访问；或者在确认仅限受信任个人使用后，自行按需调整 `server.ts` 中的 `validatePublicHttpUrl` 策略。
2. **自定义提供商 API Key 存储说明**：
   - 前端配置的自定义 LLM API Key 与 WebDAV 密码保存在浏览器本地 `localStorage` 中，仅在发起翻译或同步请求时通过 HTTPS 经由后端代理转发至目标接口，服务端**不落盘**存储用户密钥。
   - 若面向公网开放且不想被他人消耗你服务端配置的 `GEMINI_API_KEY`，建议：
     - 方案 A：在 Nginx / Caddy 层为站点增加 **Basic Auth** 或 **Authelia / Cloudflare Access** 访问鉴权；
     - 方案 B：服务端不设置 `GEMINI_API_KEY`，由使用者各自在前端填写自己的自定义 LLM Key。
3. **出网域名清单**：
   - 权威词典查询：`dict.youdao.com`、`api.dictionaryapi.dev`
   - 内置 Gemini 引擎（可选）：`generativelanguage.googleapis.com`
   - 用户自行配置的第三方 LLM / WebDAV 域名

---

## 九、常见问题排查（FAQ）

### 1. 启动后页面空白或提示 `Cannot find module 'vite'`
请检查是否设置了 `NODE_ENV=production` 且已执行 `npm run build`。只有在 `NODE_ENV=production` 时后端才会托管 `dist/`，否则会尝试加载开发依赖 `vite`。

### 2. Node.js 报错 `Unknown file extension ".ts"`
说明当前服务器 Node.js 版本低于 `22.18`（或未开启 TypeScript 原生支持）。请升级至 Node.js 22.18+，或使用以下命令启动：
```bash
NODE_ENV=production npx tsx server.ts
```

### 3. 批量翻译长段落时返回 `504 Gateway Time-out`
请检查 Nginx / 负载均衡 / Cloudflare 等反向代理的 `proxy_read_timeout`，建议调大至 `180s` 以上。

### 4. 配置自定义 LLM / WebDAV 时提示「不允许连接私有网络或保留 IP 地址」
这是后端内置的 SSRF 防护拦截了内网 IP 或 `localhost`，请参考上文「八、网络与安全注意事项」第 1 条处理。

### 5. 换浏览器或清理缓存后，导入的 PDF 和生词本还在吗？
PDF 文件与生词本默认保存在当前浏览器本地。如需跨设备使用或防丢失，建议在「设置 → 本地与 WebDAV」中配置 WebDAV 自动同步，或定期点击导出 JSON 备份。
