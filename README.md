# 墨韵双译 · FolioBilingual

温润纸感书刊风的中英文双语对照 PDF 阅读器，集 **高清流畅 PDF 渲染、权威词典优先划词查译、形态词形智能解析、段落与全文双语对照、生词本与间隔闪卡复习、自定义多协议 LLM 与 WebDAV 同步** 于一体。

---

## 核心特性

### 1. 书刊级 PDF 双语阅读工作台
- **大文件流式按需渲染**：基于 `pdfjs-dist` 实现虚拟化分页与按需文本提取，数百页英文教材/论文也能秒开，支持原生 PDF 目录（Outline）跳转与阅读进度自动记忆。
- **精准坐标划词 & 局部缩放**：
  - 鼠标置于 PDF 阅读区时，支持 `Ctrl / Cmd + 滚轮` 仅缩放 PDF 页面（不影响整个网页布局），并围绕光标位置锚定缩放。
  - 支持「划词 / 双击查词」与「悬停查词」两种模式，高亮框与提交词精确对齐。
- **双栏对照 / 逐段穿插 / 纯原文视图**：
  - 右侧支持长段落原文「展开原文 / 收起原文」切换。
  - 点击右侧任意段落，左侧 PDF 自动平滑滚动并精准定位、高亮对应段落位置。
  - 支持单段一键翻译、单页批量翻译以及可随时暂停/续译的全文流式翻译。
- **三套阅读主题**：浅色纸本（Light）、护眼米黄（Sepia）、深夜墨黑（Dark）。

### 2. 权威词典优先 + 词形变化智能识别
- **双引擎可配置**：默认「权威词典优先」（英汉双语词典 + 柯林斯 + Free Dictionary API），响应迅速、提供多词性释义、英美双音标、原声发音与考纲词频标签（CET4/CET6/考研/IELTS/TOEFL/GRE），并支持按需点击「结合本句 AI 精讲」；也可在设置中切换为「AI 语境解析优先」。
- **词形变化与原形智能区分**：
  - 自动区分 **原形词**（如 `run`）、**纯屈折变形**（如 `inquiries`、`went`、`children`）与 **兼具独立词条身份的派生/分词词**（如 `embarrassed`、`licensed`、`interested`、`running`）。
  - 独立词条默认保留自身完整释义并支持直接收藏；纯变形词自动补全原形词形变化表，并支持一键「收藏原形」或「或存原词」（完整保留 PDF 原句语境）。
  - 词卡内点击任意词形或「查看原形」可原位切换查阅，并一键返回原文所选词。

### 3. 生词本与闪卡复习
- 支持按掌握度（未掌握 / 学习中 / 已掌握）、标签、来源文档筛选检索。
- 每条生词记录保留多词性权威释义、词形变化、原句语境与页码，点击来源可直跳回 PDF 对应页与对应段落。
- 内置翻面闪卡复习模式，支持快捷键操作与发音朗读。

### 4. 多协议自定义 LLM 与数据同步
- **灵活模型接入**：既可使用服务端环境变量配置的内置 Gemini/Gemma 引擎，也可在前端设置中自由配置多套自定义提供商，支持：
  - OpenAI Chat Completions (`/chat/completions`)
  - OpenAI Responses API (`/responses`)
  - Anthropic Messages API (`/messages`)
  - Google Gemini REST API (`:generateContent`)
  - 支持拉取模型列表、自定义请求头、自定义请求体 JSON 合并及一键连通性测试。
- **隐私优先存储 & 同步**：
  - PDF 文件与段落缓存保存在浏览器 `IndexedDB`，生词本、译文缓存与偏好设置保存在 `localStorage`。
  - 支持 **WebDAV 网盘同步**（如坚果云、Nextcloud、Alist 等，含自动同步开关）以及 **JSON 备份导入/导出**。
  - 设置页提供带二次确认的「危险操作区域」，支持一键清空本地数据并保留基础配置。

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 前端框架 | React 19 + TypeScript + Vite 8 + Tailwind CSS 4 |
| PDF 引擎 | `pdfjs-dist`（渲染与精确字形坐标提取）+ `pdf-lib`（示例文档生成） |
| 后端服务 | Node.js + Express 4（静态资源托管、词典聚合缓存、LLM 代理、WebDAV 代理） |
| AI SDK | `@google/genai`（内置引擎）+ 原生 `fetch` 多协议适配 |
| 本地持久化 | 浏览器 `IndexedDB` + `localStorage` |

---

## 快速开始（本地开发）

### 环境要求
- **Node.js**：推荐 `v22.18+`（原生支持直接运行 `server.ts`）；若使用 `Node.js 20.x`，开发与生产均可通过 `tsx` 运行。
- **包管理器**：`npm`、`pnpm` 或 `bun`。

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量（可选）

复制环境变量模板：

```bash
cp .env.example .env
```

编辑 `.env`：

```env
# 可选：若启用内置 Gemini/Gemma 翻译引擎则填写；若仅使用前端自定义 LLM 提供商可留空
GEMINI_API_KEY="your_gemini_api_key"

# 可选：服务监听端口，默认 3000
PORT=3000
```

> **提示**：不配置 `GEMINI_API_KEY` 依然可以正常启动并使用全部阅读、权威词典查词、生词本与 WebDAV 功能；段落翻译与 AI 精讲可在「设置 → AI 翻译模型」中配置任意自定义 LLM 提供商。

### 3. 启动开发服务器

```bash
npm run dev
```

启动后访问：`http://localhost:3000`

### 4. 类型检查与生产构建

```bash
# TypeScript 静态类型检查
npm run lint

# 构建前端静态资源至 dist/
npm run build

# 以生产模式启动服务
NODE_ENV=production npm start
```

---

## 项目目录结构

```text
.
├── server.ts                  # Express 后端入口（开发态挂载 Vite，生产态托管 dist/）
├── index.html                 # HTML 入口与字体/主题元数据
├── vite.config.ts             # Vite 构建配置
├── package.json               # 依赖与脚本定义
├── .env.example               # 环境变量模板
├── DEPLOYMENT.md              # 自托管服务器部署文档
└── src/
    ├── App.tsx                # 主应用状态、文档管理、划词与双栏联动
    ├── types.ts               # 核心 TypeScript 类型定义
    ├── index.css              # 全局样式与浅色/米黄/深色三套主题变量
    ├── lib/
    │   ├── api.ts             # 后端 API 与 Free Dictionary 直连封装
    │   ├── pdfEngine.ts       # PDF 加载、分页提取、目录解析与示例文档构建
    │   ├── pdfGlyphMap.ts     # PDF 精确字形坐标映射与划词选区计算
    │   ├── pronunciation.ts   # 发音音频播放与浏览器语音兜底
    │   ├── storage.ts         # localStorage 与 IndexedDB 持久化管理
    │   └── wordAtPoint.ts     # 悬停取词工具
    └── components/
        ├── VirtualizedPdfViewer.tsx # 虚拟化 PDF 滚动容器、局部缩放与段落定位
        ├── PdfPageCanvas.tsx        # 单页 Canvas 渲染、字形划词与段落高亮层
        ├── BilingualColumn.tsx      # 右侧双语对照 / 穿插栏、段落展开与点击联动
        ├── SelectionPopover.tsx     # 划词词卡、多词性释义与词形变化面板
        ├── VocabularyView.tsx       # 生词本管理与原句回跳
        ├── FlashcardView.tsx        # 闪卡复习模式
        ├── SyncSettingsView.tsx     # 偏好设置、WebDAV 同步与危险操作区
        └── LlmSettingsSection.tsx   # 内置模型与多协议自定义 LLM 配置
```

---

## 后端 API 一览

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/health` | 健康检查接口，返回 `{"ok": true}` |
| `POST /api/dictionary/lookup` | 权威双语词典查询与词形/原形自动解析（含服务端内存缓存） |
| `POST /api/translate/word` | 单词/短语语境解析（支持内置引擎与自定义提供商） |
| `POST /api/translate/paragraphs` | 段落批量翻译（单次 1–20 段） |
| `POST /api/llm/models` | 拉取内置或自定义提供商的可用模型列表 |
| `POST /api/llm/test` | 测试内置或自定义 LLM 连通性与延迟 |
| `POST /api/webdav/test` | 测试 WebDAV 服务器连接与认证 |
| `POST /api/webdav/push` | 推送同步数据包至 WebDAV |
| `POST /api/webdav/pull` | 从 WebDAV 拉取同步数据包 |

---

## 部署到自己的服务器

详细的 Linux 服务器部署（PM2 / systemd）、Docker / Docker Compose、Nginx / Caddy HTTPS 反向代理及网络与安全注意事项，请查看 **[DEPLOYMENT.md](./DEPLOYMENT.md)**。
