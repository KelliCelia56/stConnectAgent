# stConnectAgent 项目交接文档

> 最后更新：2026-12-20 · 当前版本：**DSH 插件 / 桥接 `0.1.5` · SillyTavern 扩展 `0.2.3`** · 当前阶段：**完成旧版配对兼容层清理、自主选择改卡仓库并同步为 DSH 工作区（会话不再归入「未分组」）、全量 70 项自动化验证与跨端升级基线**

本文档面向接手后续维护或 P2 开发的工程师或 Agent，汇总仓库当前完整结构、架构结论、实测基线、安全边界与 HTTP/宿主接口契约。完整产品设计见 [DESIGN.md](./DESIGN.md)，安装与使用指南见 [README.md](./README.md)。

---

## 1. 项目定位与当前状态

**stConnectAgent** 为 SillyTavern 提供「魔法棒 → 改卡 Agent」扩展：玩家在游玩时可携带筛选后的聊天上下文与当前角色卡，驱动 DeepSeek Harness（`dsh`）与 ECC（Elegant Character Card）仓库完成定位、多轮改稿、差异预览，并支持「仅此聊天（新分支继承）」「更新原卡」「另存为新卡」「导出文件」及撤销。

- **零外部 npm 依赖**：全部 Node.js 与浏览器端代码基于 Node.js 24 ESM 内置模块与原生 Web API（`dsh` 运行时可选注入 `@deepseek-ai/cordis` / `@deepseek-ai/schemastery`，DSH 前端经典脚本仅 `require('react')`）。
- **核心里程碑（至 `0.1.5` / `0.2.3`）**：
  - `0.1.1`（`4c37d66`）：DSH 侧栏「改卡 Agent」配对面板、`GET /api/st-connect-agent/pairing` 与 ST 移动端全屏面板修复。
  - `0.1.2`–`0.1.4` / `0.2.0`–`0.2.2`：一键 `STCA1:` 配对码、多实例自动端口探测（`17381–17390`）、Android / Termux / Ubuntu PRoot 共享存储发现与路径别名映射、重构 ST 对话抽屉 UI（`session.js` / `transcript.js` / `context-picker.js` / `tools.js`）。
  - **`0.1.5` / `0.2.3`（当前基线）**：
    - 移除 DSH 侧栏「分开复制（兼容旧版酒馆插件）」卡片；更新 ST 扩展与 README 文案为面向 ST 服务端插件 / 独立桥接的手动配置说明（保留 `parsePairing()` 兼容能力）。
    - 新增共享工作区管理器 [`bridge/workspace.mjs`](./bridge/workspace.mjs) 与 `GET/POST /v1/workspace`、DSH 宿主 `/api/st-connect-agent/workspace` 与 `/api/st-connect-agent/directory` 路由。
    - 支持在 **DSH 侧栏「改卡 Agent」**（已有 DSH 工作区列表、桌面端原生文件夹选择 / Web 端在线目录浏览与新建文件夹、手动路径、恢复默认）和 **SillyTavern「更多选项 → 改卡仓库」** 中自主选择改卡仓库总目录。
    - 所选目录立即同步注册为 DSH 工作区；创建改卡会话改用 `session/create({ workspaceId, agentPreset: 'standard' })`（不与 `cwd` 同时传递），使所有改卡会话归入该工作区，**不再落入「未分组」**；每个任务 `meta.json` 记录 `jobsRoot`（及 Android `androidStorageRoot`），切换仓库后历史任务仍可正常读取、审阅差异、打开文件管理器与删除。
- **未改动**：`probes/` 与 `st-server-plugin/` 保持稳定原样（`st-server-plugin` 已通过 `/^\/v1(?:\/|$)/` 自动反代 `/v1/workspace`）。
- **npm 发布准备状态**：`package.json` 保留 `"name": "dsh-st-connect-agent"` 与 `"private": true`，暂未创建根目录 `LICENSE`。

---

## 2. 仓库结构速览

| 路径 | 用途 |
| --- | --- |
| [DESIGN.md](./DESIGN.md) | 系统设计文档（入口流程、分支继承语义、架构与安全边界） |
| [README.md](./README.md) | 安装启动、多实例/Android 说明、改卡仓库选择与 P0 验证指引 |
| [HANDOFF.md](./HANDOFF.md) | 本交接文档 |
| [package.json](./package.json) | `dsh-st-connect-agent` `0.1.5` 根清单（`dsh.bundle`、`dsh.client`、`./client`、`./locale/*.json`、`files` 白名单、`npm test`） |
| [manifest.json](./manifest.json) | 根目录 ST 扩展清单（`0.2.3`，指向 `extension/index.js` 与 `extension/style.css`） |
| [extension/manifest.json](./extension/manifest.json) | `extension/` 独立复制安装清单（`0.2.3`） |
| [locale/en.json](./locale/en.json) / [locale/zh.json](./locale/zh.json) | DSH 插件管理器中英文元数据 |
| [dsh-plugin/index.mjs](./dsh-plugin/index.mjs) | Cordis 插件入口（`pairing`、`workspace`、`directory` 仅 owner 路由与 `ctx.effect` 启停） |
| [dsh-plugin/adapter.mjs](./dsh-plugin/adapter.mjs) | `InProcessDshAdapter`（含可选 `workspaceRegistry` / `workspaceController` / `directoryPicker` 封装）、`pair-token` 持久化、自动端口探测（`17381–17390`） |
| [dsh-plugin/client.js](./dsh-plugin/client.js) | 零构建 DSH 侧栏模块（`STCA1:` 一键复制 + 改卡仓库选择与 DSH 工作区同步卡片 + 原生/浏览文件夹选择） |
| [dsh-plugin/cordis.patch.yml](./dsh-plugin/cordis.patch.yml) | Bundle 默认 patch 层（注入 `sessionController` 与 `permissionPresets`） |
| [bridge/workspace.mjs](./bridge/workspace.mjs) | 共享改卡仓库管理器（`workspace.json` 私有持久化、双向包含安全校验、Android 别名解析、DSH 工作区同步、历史任务 `jobsRoot` 解析） |
| [bridge/storage.mjs](./bridge/storage.mjs) | Android / Termux / Ubuntu PRoot 共享存储探测与双向路径别名转换 |
| [bridge/config.mjs](./bridge/config.mjs) | 环境变量与 CLI 参数解析 |
| [bridge/security.mjs](./bridge/security.mjs) | `Host` / 精确 `Origin` / CORS PNA / Bearer `timingSafeEqual` / 四字段投影 / 脱敏 |
| [bridge/store.mjs](./bridge/store.mjs) | `JobStore`（私有 `stateRoot/jobs/<jobId>/` 与 `workspace.json`，原子写 `0o600`/`0o700`） |
| [bridge/png.mjs](./bridge/png.mjs) | 无损 PNG 拆包/重建与 `zlib.crc32` 校验 |
| [bridge/repository.mjs](./bridge/repository.mjs) | 逐段 `lstat` 符号链接拒绝、UTF-8 分页读、树哈希扫描与确认删库 |
| [bridge/ecc.mjs](./bridge/ecc.mjs) | 惰性解析 ECC 启动器，无 shell 固定参数调用 |
| [bridge/diff.mjs](./bridge/diff.mjs) | Stage-1 差异分类 + Stage-2 8 字段白名单与保护拦截 |
| [bridge/skills.mjs](./bridge/skills.mjs) | 按任务复制白名单技能并生成隔离 `AGENTS.md` |
| [bridge/dsh.mjs](./bridge/dsh.mjs) | `discoverDshRuntime` 与独立桥接 `DshClient`（含 `workspace/create` RPC 封装） |
| [bridge/runner.mjs](./bridge/runner.mjs) | 会话创建（优先 `workspaceId`）、权限降级闸门、首轮相对仓库路径范围提示、`session/wait` 轮询 |
| [bridge/server.mjs](./bridge/server.mjs) | `/v1/*` HTTP API 服务（`version: '0.1.5'`，含 `/v1/workspace` 与按任务 `jobsRoot` 解析） |
| [bridge/index.mjs](./bridge/index.mjs) | 独立桥接守护进程入口（初始化 `workspace` 并挂载到 runner/server） |
| [st-server-plugin/index.mjs](./st-server-plugin/index.mjs) | 可选 ST 服务端插件（受限 `ssh -N -L` 端口转发与 `/v1/*` 同源反代） |
| [extension/index.js](./extension/index.js) | ST 扩展主控（连接管理、`workspaceCache`、事件监听与动作绑定） |
| [extension/lib/api.js](./extension/lib/api.js) | `createBridgeApi`（直连 / 同源代理、Unicode `userScope` 编码、`getWorkspace`/`setWorkspace`） |
| [extension/lib/ui.js](./extension/lib/ui.js) | 聊天主面板与抽屉调度（含「更多选项 → 改卡仓库」） |
| [extension/lib/tools.js](./extension/lib/tools.js) | 连接设置、改卡仓库、仅此聊天、差异审阅、仓库浏览与历史对话视图 |
| [extension/lib/session.js](./extension/lib/session.js) | 按角色/聊天隔离的会话状态、草稿与轮询控制器 |
| [extension/lib/transcript.js](./extension/lib/transcript.js) | 消息按 `seq` 排序、工具调用折叠与回复展示 |
| [extension/lib/context-picker.js](./extension/lib/context-picker.js) | 发送前聊天摘录预览与确认 |
| [extension/lib/context.js](./extension/lib/context.js) | 能力探测、四字段消息投影、世界书与 PNG 导出 |
| [extension/lib/chat-rule.js](./extension/lib/chat-rule.js) | 「仅此聊天」写入、`POST /api/chats/get` 回读与回滚 |
| [extension/lib/card-apply.js](./extension/lib/card-apply.js) | 冲突检查、`merge-attributes` 写回回读、撤销与另存新卡 |
| [extension/lib/clipboard.js](./extension/lib/clipboard.js) | 纯文本复制与手动全选兜底 |
| [extension/style.css](./extension/style.css) | `.stca-` 样式（移动端 `100vh`/`100dvh` 全屏、`z-index: 30001`） |
| [scripts/](./scripts/install-dsh-plugin.mjs) | `install-dsh-plugin.mjs`、`install-extension.mjs`、`install-server-plugin.mjs` |
| [test/](./test/bridge-core.test.mjs) | 全量自动化测试套件（70 项，含 3 项真实 `dsh 0.3.0-rc.2` 集成测试） |
| [probes/](./probes/ecc/README.md) | P0 探针与回归基线（17 项单测） |

---

## 3. 已完成验证与测试基线（2026-12-20）

- **全量自动化测试**（设置 `STCA_DSH_DESKTOP_EXE` 启用真实 `dsh 0.3.0-rc.2` 运行 `npm test`）：**70/70 PASS（0 失败，0 跳过）**
  - P0 辅助单测（`probes/explorer/explorer.test.mjs`、`probes/ecc/launcher.test.mjs`）：17 项
  - Bridge 核心与工作区 API 生命周期（`test/bridge-core.test.mjs`）：8 项（含 `GET/POST /v1/workspace`、重置、`workspace.json` 持久化、双向包含路径拒收与切换仓库后旧任务读写/审阅/打开/删库）
  - 会话状态与消息展示（`test/chat-session.test.mjs`）：6 项
  - `dsh` 协议与工作区会话单测（`test/dsh-unit.test.mjs`）：5 项（含 `workspace/create` + `session/create({ workspaceId })` 不传 `cwd`、首轮仓库相对路径提示）
  - 真实 `dsh 0.3.0-rc.2` Mode A 集成（`test/dsh-integration.test.mjs`）：1 项（验证 `storages/workspace.json` 的 `tables.workspaces` 注册了 `jobsRoot` 且 `sessionIds` 含改卡会话、`workspace-write` 越界拒写）
  - DSH 进程内插件单测（`test/dsh-plugin.test.mjs`）：15 项（含 `workspaceRegistry`/`workspaceController`/`directoryPicker` 适配、3 个仅 owner 路由注册与销毁、`client.js` 移除旧版分开复制卡片并渲染工作区卡片）
  - 真实 `dsh 0.3.0-rc.2` 进程内插件集成（`test/dsh-plugin-integration.test.mjs`）：2 项（验证 `--home-patch` 会话归组进工作区、Git `dsh.bundle` 安装与 `/api/st-connect-agent/workspace` 切换注册第二工作区）
  - SillyTavern 扩展单测（`test/extension.test.mjs`）：13 项（含更新后文案、`getWorkspace`/`setWorkspace` 与改卡仓库抽屉切换/应用/重置）
  - ST 服务端插件与 SSH 转发单测（`test/st-server-plugin.test.mjs`）：3 项
- **语法检查与打包校验**：`dsh-plugin/index.mjs`、`dsh-plugin/client.js`、`bridge/workspace.mjs`、`extension/index.js` 语法通过；`npm pack --dry-run` 仅打入 **24 个文件**（`48.1 kB` 压缩 / `156.4 kB` 解压），包含 `bridge/workspace.mjs`，不含 `extension/`、`st-server-plugin/`、`test/`、`HANDOFF.md`。

---

## 4. 关键架构结论与 `dsh 0.3.0-rc.2` 避坑清单

1. **DSH 工作区精确匹配与会话归组**：
   - `dsh-workspace` 校验 `realpath(session.cwd) === workspace.path`（**严格相等**，不匹配子目录）。
   - `sessionController.create(request)` 接收 **`workspaceId` 或 `cwd`，二者不可同传**；传 `workspaceId` 时自动设置 `cwd = workspace.path` 并调用 `workspace.attachSession(sessionId)`，从而保证会话归入该工作区而非「未分组」。
   - `workspaceRegistry.create(path)` 遇重复路径会抛错，进程内适配器必须先调 `resolveByPath(path)` 实现幂等。
   - `workspace.json` 存储结构为 `{ unit, global, tables: { workspaces: { <id>: { path, title, sessionIds, ... } } } }`。
   - 因会话 `cwd` 指向所选改卡仓库总目录 `W`，而每张卡的 ECC 仓库位于 `W/<jobId>/<cardName>`，[`bridge/runner.mjs`](./bridge/runner.mjs) 会在首轮提示中显式标注 `repoRelPath` 并要求 Agent 先读 `<repoRelPath>/AGENTS.md` 且仅修改该目标仓库目录。
   - 每个任务创建时将 `jobsRoot`（及 Android `androidStorageRoot`）写入 `meta.json`，确保用户切换活跃仓库后旧任务仍可正常访问与管理。
2. **目录选择服务（`ctx.directoryPicker`）**：
   - 保持为可选服务（`ctx.get?.('directoryPicker') ?? ctx.directoryPicker`），不写入顶层必填 `inject`。
   - Desktop 端暴露 `kind === 'native'`（`pick(signal)`）；Web/Android 端暴露 `kind === 'browse'`（`list(path?, signal)` 与 `createDirectory(path, name)`）。
3. **宿主仅 Owner 路由**：
   - `/api/st-connect-agent/pairing`（`GET`）
   - `/api/st-connect-agent/workspace`（`GET` / `POST`）
   - `/api/st-connect-agent/directory`（`POST`: `pick` / `list` / `mkdir`）
   - 全部通过 `ctx.connection.fetch.register` 注册（默认仅 `owner` 可访问，返回 `Cache-Control: no-store`）。
4. **前端零构建规范**：[`dsh-plugin/client.js`](./dsh-plugin/client.js) 禁止在 `window.__ModuleLoader__.load({ ... });` 外出现顶层 `import`/`export`/`const`/`let`，仅 `require('react')`。
5. **Android / Termux / Ubuntu PRoot**：
   - 共享存储自动发现与 `/storage/emulated/0` ↔ `~/sdcard` 别名双向转换由 [`bridge/storage.mjs`](./bridge/storage.mjs) 负责。
   - 多实例默认从 `17381` 自动探测至 `17390`，不再需要在启动脚本中硬编码 `STCA_PORT=17382`。
   - `pair-token` 与 `workspace.json` 保存在私有 `stateRoot`（`0o600`），与共享存储隔离。
6. **其他安全与兼容红线**：保持 `agentPreset: 'standard'`、强制权限降级回读校验、ST 消息四字段投影、纯 `textContent` DOM 构建、无损 PNG 导出与 `merge-attributes` 局部写回回读；`TEMP`/`TMP` 不得包含工作区。

---

## 5. HTTP 接口契约速查

- **桥接 `/v1/*`（[`bridge/server.mjs`](./bridge/server.mjs)）**：
  - `GET /v1/health`（返回 `version: '0.1.5'`、`jobsRoot`、`workspace`、`eccVersion`、`dsh`）
  - `GET /v1/workspace`、`POST /v1/workspace`（`{ path }` 或 `{ reset: true }`）
  - `GET /v1/models`
  - `POST /v1/jobs`、`GET /v1/jobs`、`GET /v1/jobs/:jobId`、`DELETE /v1/jobs/:jobId?deleteRepo=true&confirmJobId=<jobId>`
  - `POST /v1/jobs/:jobId/chat/{send,wait,cancel,model}`、`GET /v1/jobs/:jobId/chat/events`
  - `GET /v1/jobs/:jobId/repo/{tree,file}`、`POST /v1/explorer/open`
  - `GET /v1/jobs/:jobId/diff`、`POST /v1/jobs/:jobId/diff/refresh`、`POST /v1/jobs/:jobId/export`、`POST /v1/jobs/:jobId/audit`
- **ST 服务端插件（`/api/plugins/st-connect-agent`）**：`GET /status`、`POST /tunnel/reconnect`、`ALL /v1/*`
- **DSH 宿主路由（`/api/st-connect-agent/*`，仅 `owner`）**：`GET /pairing`、`GET|POST /workspace`、`POST /directory`

---

## 6. 常用测试与安装命令（占位路径）

```powershell
# 默认测试（跳过 3 项真实 DSH 集成测试）
npm test

# 启用真实 DSH 0.3.0-rc.2 运行全量 70 项（0 跳过）
$env:STCA_DSH_DESKTOP_EXE = '<你的 DeepSeek Harness 目录>\DeepSeek Harness.exe'
npm test

# 打包清单校验
npm pack --dry-run
```

---

## 7. 仓库协作与安全卫生

- **严禁入库**：任何启动 token、`pair-token`、API Key、Cookie、`.dsh-web-url`、`st-server-plugin/config.json`、`workspace.json`、真实角色卡 PNG/聊天记录及 `P0-*.json`。
- **文档路径规范**：统一使用通用占位路径，不写入个人用户名、设备序列号或内网/组网 IP。
- **双端同步提醒**：推送 `origin/main` 后同步更新电脑与手机端的 DSH 插件与 SillyTavern 扩展。
