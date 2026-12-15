# stConnectAgent 项目交接文档

> 最后更新：2026-12-16 · 当前阶段：**P1 核心、DSH 进程内插件（`dsh.bundle` + 侧边栏配对凭据面板 + GitHub 地址一键安装）、移动端 ST 全屏面板修复、可选 ST 服务端插件（SSH 隧道/反代）及全部 47 项自动化验证已完成，待真实酒馆与 DSH 桌面端实机验收**

本文档面向接手实机验收或后续 P2 开发的工程师或 Agent，汇总仓库当前完整结构、实测环境基线、核心架构决策、已解决的坑与 API 契约。完整产品设计见 [DESIGN.md](./DESIGN.md)，快速安装与 P0 验证指南见 [README.md](./README.md)。

---

## 1. 项目定位与当前状态

**stConnectAgent** 为 SillyTavern 提供「魔法棒 → 改卡 Agent」扩展：玩家在游玩时可携带筛选后的聊天上下文与当前角色卡，驱动 DeepSeek Harness（`dsh`）与 ECC（Elegant Character Card）仓库完成定位、多轮改稿、差异预览，并支持「仅此聊天（新分支继承）」「更新原卡」「另存为新卡」「导出文件」及撤销。

- **当前仓库状态**（基于 `main`，已配置 GitHub 单仓直装）：
  - **未改动**：`probes/` 保持完全原样，17 项 P0 辅助测试继续作为回归基线；未写入用户本机真实 SillyTavern 目录、未启用 `enableServerPlugins`、未改动真实 `~/.dsh`。
  - **零外部 npm 依赖**：全部 Node.js 与浏览器端代码均基于 Node.js 24 ESM 内置模块与原生 Web API（`dsh` 运行时可选注入 `@deepseek-ai/cordis` / `@deepseek-ai/schemastery`）。
- **已交付模块**：
  1. **本机核心桥接层（[`bridge/`](./bridge/index.mjs)）**：loopback 监听、精确多来源 CORS、`timingSafeEqual` Bearer 校验、`X-STCA-User-Scope` 归属隔离、私有状态库、无损 PNG 块保真、ECC 双阶段差分与保护拦截、受限只读仓库浏览、独立 `dsh` 模式 A/B/C 与权限闸门。
  2. **DSH 进程内插件（[`dsh-plugin/`](./dsh-plugin/index.mjs)，推荐，零第二实例）**：标准 `dsh.bundle`（根目录 [`package.json`](./package.json) 声明 `dsh.bundle.patch` 与 `./locale/*.json` 元数据），直接宿主在已运行的 DeepSeek Harness Desktop 或 `dsh web` 进程内，支持 DSH 插件面板 / `dsh plugin add` 粘贴 GitHub 仓库地址直接安装，并通过 Cordis 服务驱动会话并复用已有模型与会话列表。
  3. **可选 SillyTavern 服务端插件（[`st-server-plugin/`](./st-server-plugin/index.mjs)）**：托管受限 `ssh -N -L` 端口转发与 `/api/plugins/st-connect-agent/v1/*` 同源反代（需用户在 ST `config.yaml` 中开启 `enableServerPlugins: true`）。
  4. **SillyTavern UI 扩展与安装/启动脚本**：根 [`manifest.json`](./manifest.json)（与根 `package.json` 共用同一 GitHub 仓库地址一键安装）、[`extension/`](./extension/index.js)（支持直连与 ST 服务端插件双模式）、[`scripts/`](./scripts/install-extension.mjs) 三套安装器与 [`Start-Bridge.cmd`](./Start-Bridge.cmd)。
  5. **自动化测试套件（[`test/`](./test/bridge-core.test.mjs)）**：覆盖核心、ECC、PNG、权限闸门、进程内 DSH 插件、ST Server Plugin + SSH 转发与扩展逻辑，实机驱动 `dsh 0.3.0-rc.2` 双集成测试全通过。

---

## 2. 仓库结构速览

| 路径 | 用途 |
| --- | --- |
| [DESIGN.md](./DESIGN.md) | 系统设计文档（入口流程、分支继承语义、进程内插件/SSH/独立桥接架构、ECC/dsh/ST 安全边界） |
| [README.md](./README.md) | P1 安装启动指引（DSH 插件、ST 扩展、可选 ST Server Plugin、独立桥接回退）与 P0 验证入口 |
| [HANDOFF.md](./HANDOFF.md) | 本交接文档 |
| [.gitignore](./.gitignore) | 忽略 `P0-*.json`、`dist/`、`node_modules/`、`*.log`、`*.tgz`、`pair-token`、`st-server-plugin/config.json` 等 |
| [package.json](./package.json) | `dsh-st-connect-agent` 根清单（声明 `dsh.bundle`、`./locale/*.json`、`files` 白名单与 `npm test`） |
| [locale/en.json](./locale/en.json) / [locale/zh.json](./locale/zh.json) | DSH 插件管理器展示用中英文标题与简介元数据 |
| [manifest.json](./manifest.json) | 根目录 ST 扩展清单（指向 `extension/index.js` 与 `extension/style.css`，支持 ST Git URL 直接安装） |
| [Start-Bridge.cmd](./Start-Bridge.cmd) | Windows 独立桥接守护进程启动入口（无插件回退方案） |
| [P0-Windows.cmd](./P0-Windows.cmd) | Windows P0 双击总入口（运行 ECC + Explorer + ST + dsh 探针） |
| [Open-Repository.cmd](./Open-Repository.cmd) | 根据完整 `jobId` 直接用 Windows 资源管理器打开对应任务仓库 |
| [dsh-plugin/index.mjs](./dsh-plugin/index.mjs) | DSH Cordis 插件入口（导出 `name`、`inject`、`Config` Schemastery schema、仅 owner 可访问的 `/api/st-connect-agent/pairing` 路由与 `ctx.effect` 启停） |
| [dsh-plugin/adapter.mjs](./dsh-plugin/adapter.mjs) | `InProcessDshAdapter`、私有 `pair-token` 自动生成/读取、`resolvePluginConfig`、`startPluginBridge` |
| [dsh-plugin/client.js](./dsh-plugin/client.js) | 零构建 DSH Web/Desktop 前端扩展（注册左侧栏 `sidebar.panellist`「改卡 Agent」入口，展示状态并一键复制 `pair-token` 与桥接地址） |
| [dsh-plugin/cordis.patch.yml](./dsh-plugin/cordis.patch.yml) | Bundle 默认 patch 层（注入 `sessionController` 与 `permissionPresets`） |
| [st-server-plugin/index.mjs](./st-server-plugin/index.mjs) | ST 服务端插件入口（`info`/`init`/`exit`、`/status`、`/tunnel/reconnect`、`/v1/*` 同源反代） |
| [st-server-plugin/tunnel.mjs](./st-server-plugin/tunnel.mjs) | OpenSSH `ssh -N -L` 隧道托管（参数防注入校验、指数退避重连、进程清理） |
| [bridge/index.mjs](./bridge/index.mjs) | 独立桥接守护进程入口（TTY 一次性配对凭据、非致命 ECC 自检、`dsh` 托管与优雅退出） |
| [bridge/config.mjs](./bridge/config.mjs) | 环境变量与 CLI 参数解析（`STCA_PORT`、`STCA_ORIGINS`、`STCA_JOBS_ROOT`、`STCA_STATE_ROOT` 等） |
| [bridge/security.mjs](./bridge/security.mjs) | `Host` / 精确 `Origin` / CORS PNA / Bearer `timingSafeEqual` / 消息四字段投影 / 日志脱敏 |
| [bridge/store.mjs](./bridge/store.mjs) | `JobStore`（私有 `stateRoot/jobs/<jobId>/`，原子写与 `0o600`/`0o700`、并发事件追加、审计日志） |
| [bridge/png.mjs](./bridge/png.mjs) | 无损 PNG 拆包/重建（保留非卡 `tEXt` 块与原封面字节，严格校验 `zlib.crc32`） |
| [bridge/repository.mjs](./bridge/repository.mjs) | 包装 P0 目录解析；逐段 `lstat` 符号链接拒绝、UTF-8 分页读、树哈希扫描、确认删库 |
| [bridge/ecc.mjs](./bridge/ecc.mjs) | 包装 P0 ECC 启动器；惰性解析 ECC 路径（缺省时不阻断桥接启动），无 shell 固定参数调用 `info`/`repo`/`build`/`lint`/`validate` |
| [bridge/diff.mjs](./bridge/diff.mjs) | Stage-1 无改动分类 + Stage-2 差异、8 字段白名单、`extensions/`/`AGENTS.md`/可执行宏拦截 |
| [bridge/skills.mjs](./bridge/skills.mjs) | 按任务复制完整白名单技能目录（含 `references/`，排除 `cfbed-file-hosting`）并生成隔离 `AGENTS.md` |
| [bridge/dsh.mjs](./bridge/dsh.mjs) | `discoverDshRuntime` 与独立桥接 `DshClient`（Mode A `self-hosted` / B `desktop-capture` / C `external`） |
| [bridge/runner.mjs](./bridge/runner.mjs) | 会话调度、强制权限降级闸门、`session/wait` 轮询、`turn/end` 校验与 `stca-chat-rule` 解析 |
| [bridge/server.mjs](./bridge/server.mjs) | `/v1/*` HTTP API 服务与 P0 `/v1/explorer/open` 兼容路由 |
| [extension/index.js](./extension/index.js) | ST 扩展主控（单例、`#extensionsMenu` 去重挂载、事件监听、分支注入同步、直连/代理双模式） |
| [extension/manifest.json](./extension/manifest.json) | `extension/` 独立复制安装清单（含 `onEnable`/`onDisable` 钩子） |
| [extension/package.json](./extension/package.json) | 仅声明 `{ "type": "module" }` 供 `node --test` 导入（`install-extension.mjs` 复制时过滤） |
| [extension/style.css](./extension/style.css) | `.stca-` 样式（继承 ST CSS 变量，移动端 `<= 768px` 全屏适配） |
| [extension/lib/api.js](./extension/lib/api.js) | `createBridgeApi`（支持回环直连与 `/api/plugins/<id>` 同源代理，含手机冻结提示） |
| [extension/lib/context.js](./extension/lib/context.js) | 能力探测、四字段消息投影（`TavernHelper` 缺失降级原生 `context.chat`）、世界书与 PNG 导出 |
| [extension/lib/chat-rule.js](./extension/lib/chat-rule.js) | 「仅此聊天」快照写入、`POST /api/chats/get` 强制回读与失败回滚、按聊天隔离撤销、注入切换 |
| [extension/lib/card-apply.js](./extension/lib/card-apply.js) | 冲突检查、`POST /api/characters/merge-attributes` 局部更新原卡与回读、单次撤销、无 `preserved_name` 另存新卡 |
| [extension/lib/clipboard.js](./extension/lib/clipboard.js) | 纯文本复制与受限环境手动全选兜底 |
| [extension/lib/ui.js](./extension/lib/ui.js) | 纯 DOM / `textContent` 四页工作台（「对话」「改动」「仓库」「历史任务」）与连接预设 |
| [scripts/install-extension.mjs](./scripts/install-extension.mjs) | 安装 ST 扩展（支持 `--scope global` 与 `--scope user --user <handle>`、`--copy`/`--link`/`--uninstall`） |
| [scripts/install-server-plugin.mjs](./scripts/install-server-plugin.mjs) | 安装可选 ST 服务端插件至 `<ST>/plugins/st-connect-agent` |
| [scripts/install-dsh-plugin.mjs](./scripts/install-dsh-plugin.mjs) | 安装 DSH 插件（`--home-patch` 维护 `$DSH_HOME/cordis.patch.yml` fenced 块、`--profile web`、`--dry-run`） |
| [test/bridge-core.test.mjs](./test/bridge-core.test.mjs) | Bridge 核心、PNG、CORS/安全、两阶段差分与真实 ECC HTTP 生命周期测试（7 项） |
| [test/dsh-unit.test.mjs](./test/dsh-unit.test.mjs) | 模拟 `dsh` HTTP RPC、Mode C 401 重连、权限闸门拒绝、技能隔离与 `stca-chat-rule` 单测（4 项） |
| [test/dsh-integration.test.mjs](./test/dsh-integration.test.mjs) | 真实 `dsh 0.3.0-rc.2` Mode A 自托管端到端集成测试（1 项） |
| [test/dsh-plugin.test.mjs](./test/dsh-plugin.test.mjs) | `dsh-plugin` 配置合并、`pair-token`、缺失 ECC 启动、`/api/st-connect-agent/pairing`、`client.js` 侧栏注册、进程内适配器与 HTTP 单测（8 项） |
| [test/dsh-plugin-integration.test.mjs](./test/dsh-plugin-integration.test.mjs) | 真实 `dsh 0.3.0-rc.2` 通过 `--home-patch` 与 Git 仓库 `dsh.bundle` 安装加载进程内插件及前端 bundle / pairing 端到端测试（2 项） |
| [test/st-server-plugin.test.mjs](./test/st-server-plugin.test.mjs) | ST 服务端插件配置校验、直连/预解析体反代、真实 TCP SSH 转发器测试（3 项） |
| [test/extension.test.mjs](./test/extension.test.mjs) | 扩展上下文投影、A/B/C/D/E 分支回读回滚、`merge-attributes`、另存新卡、代理模式及移动端 CSS 回归单测（5 项） |
| [probes/](./probes/ecc/README.md) | P0 探针与样本（**未改动**；含 ECC/Explorer 17 项单测与 ST 静态/隔离探针） |

---

## 3. 已完成验证与测试基线（2026-12-15）

### 双端实测版本基线

| 组件 | Windows 端实测环境 | Android / Termux 端实测环境 |
| --- | --- | --- |
| SillyTavern | `1.19.1`（`82b64a45c`），端口 `8000`，`enableServerPlugins: false` | `1.19.1`（`82b64a45c`），端口 `8000` |
| 酒馆助手 (`JS-Slash-Runner`) | `4.13.0`（已启用，SHA-256 与手机端一致） | `4.13.0`（已启用） |
| ECC fork ([KelliCelia56/elegant-character-card](https://github.com/KelliCelia56/elegant-character-card)) | 包版本 `0.1.9` / `--version` `0.1.0`，Node `v24.15.0` | 同款 `dist/cli/index.js` SHA-256，Termux Node `v24.23.0` |
| DeepSeek Harness (`dsh`) | 桌面端 `0.3.0-rc.2`（Electron `44.11.5` / Node `v24.22.3`；`@deepseek-ai/cordis 4.2.0`、`@deepseek-ai/schemastery 3.20.0`） | 独立 `dsh web 0.3.0-rc.2`（脱壳常驻 `127.0.0.1:3080`，`u:r:ksu:s0`） |

### 已通过的自动化与基线验证

- **完整自动化测试（设置 `STCA_DSH_DESKTOP_EXE` 启用真实 `dsh 0.3.0-rc.2` 后运行 `npm test`）**：**47/47 PASS（0 失败，0 跳过）**
  - P0 辅助单元测试（`probes/explorer/explorer.test.mjs`、`probes/ecc/launcher.test.mjs`）：**17/17 PASS**
  - Bridge 核心与真实 ECC HTTP 生命周期（`test/bridge-core.test.mjs`）：**7/7 PASS**
  - `dsh` 协议、权限闸门、技能隔离与建议解析（`test/dsh-unit.test.mjs`）：**4/4 PASS**
  - Mode A 真实 `dsh 0.3.0-rc.2` + ECC 集成（`test/dsh-integration.test.mjs`）：**1/1 PASS**
  - DSH 进程内插件单测（`test/dsh-plugin.test.mjs`）：**8/8 PASS**（含缺失 ECC 启动、`/api/st-connect-agent/pairing` 与 `client.js` 侧栏注册）
  - **真实 `dsh 0.3.0-rc.2` 进程内插件端到端集成（`test/dsh-plugin-integration.test.mjs`）**：**2/2 PASS**（覆盖 `--home-patch` 改卡/降权/越界拒写，以及通过 Git 仓库安装 `dsh.bundle`、拉取 `/plugins/.../client.js`、鉴权读取 `/api/st-connect-agent/pairing` 并无 ECC 启动）
  - ST Server Plugin 与 SSH 转发器测试（`test/st-server-plugin.test.mjs`）：**3/3 PASS**
  - SillyTavern 扩展核心、代理模式与移动端 CSS 回归单测（`test/extension.test.mjs`）：**5/5 PASS**
- **默认 `npm test`（未设置 `STCA_DSH_DESKTOP_EXE`）**：**44 PASS、0 FAIL、3 SKIP**（三项真实 DSH 集成测试按预期跳过）。
- **语法与安装脚本冒烟检查**：`node --check` 三个入口（`dsh-plugin/index.mjs`、`st-server-plugin/index.mjs`、`extension/index.js`）通过；三套安装器在临时模拟目录完成安装与 `--uninstall` 清理验证。
- **SillyTavern 静态与隔离探针（`node probes/st/probe.mjs`）**：12 组已审阅函数 SHA-256 全匹配；A/B/C/D/E 分支隔离与 `injectPrompts` 切换通过；复现宿主 3 条边界行为。
- **Android P0 基线（此前实机通过）**：`u:r:ksu:s0` 域下原生 `fs.link()`、`node:sqlite`、不带 `--test-storage` 的 `probe.mjs --with-ecc` 及 `127.0.0.1:3080` `/connect` 均通过。

---

## 4. 关键架构结论与避坑清单（接手必读）

### 4.1 架构选择：进程内 DSH 插件 vs 独立桥接回退
- **首选进程内 `dsh-plugin`（`dsh.bundle`）**：挂载进你正在使用的 DSH Desktop（`desktop` profile）或 `dsh web`（`web` profile），**不启动第二个 DSH 实例**，不需要捕获桌面端隐藏的 stdout `?token=` 或 DPAPI 文件，改卡会话直接可见于当前 DSH 侧边栏。
- **为何插件仍自建监听 `127.0.0.1:17381`（不挂 `ctx.webServer`）**：`dsh-desktop-host` 默认用 `--port 0` 随机端口且前端通信受 Trust Fence 保护。插件用 `node:http` 固定监听 `127.0.0.1:17381`（并在 `ctx.effect` 卸载时关闭），既同进程零冗余实例，又为同机浏览器与跨机 SSH 端口转发提供确定端口。
- **`pair-token` 管理**：由于桌面 GUI 双击启动无可见 stdout，[`ensurePairToken`](./dsh-plugin/adapter.mjs) 按 `config.pairToken` → `STCA_PAIR_TOKEN` → `<stateRoot>/pair-token`（`STCA_PAIR_TOKEN_FILE` 可覆盖）优先级解析；不存在时自动生成 32 字节 `base64url` 凭据并以 `0o600` 原子写入私有 `stateRoot`，**日志仅打印文件路径，绝不打印凭据内容**。
- **`desktop` profile 安装限制**：`dsh plugin --profile desktop` 被 CLI 硬编码拒绝（`profile "desktop" is managed exclusively by the Electron application`）。桌面端须通过内置插件 UI（粘贴 GitHub 仓库地址或本机绝对路径，底层读根 `package.json` 的 `dsh.bundle` 与 `locale/*.json`）安装，或由 [`scripts/install-dsh-plugin.mjs`](./scripts/install-dsh-plugin.mjs) `--home-patch` 写入所有 profile 共享的 `$DSH_HOME/cordis.patch.yml`（需重启桌面端生效）。
- **缺失 ECC 时允许启动**：[`bridge/ecc.mjs`](./bridge/ecc.mjs) 已改为惰性解析 ECC 可执行入口（不再在 `createEccRunner()` 默认参数中提前抛错），因此新用户在尚未安装 ECC 时也能先完成 GitHub 插件安装并启动桥接（`/v1/health` 返回 `eccVersion: null`），等实际发起任务前再安装 ECC 即可。
- **无插件回退（[`bridge/dsh.mjs`](./bridge/dsh.mjs)）**：保留 `self-hosted`（Mode A，`ELECTRON_RUN_AS_NODE=1`）、`desktop-capture`（Mode B，stdout / DPAPI）与 `external`（Mode C，复用独立 `dsh web`）三种模式及 [`Start-Bridge.cmd`](./Start-Bridge.cmd)。

### 4.2 `dsh 0.3.0-rc.2` 进程内 Cordis 与 RPC 实测坑点
1. **无 `Peer` 强绑定但必传 `AbortSignal`**：已核实 `ctx.sessionController`、`ctx.permissionPresets`、`ctx.modelController` 在进程内不依赖网关 `Peer` 对象，但 `sessionController` 的 `prompt` / `wait` / `events` / `projections` / `state` 均调用 `signal.throwIfAborted()`，**必须传入 `AbortSignal`**（`wait` 需设为 `timeoutMs + 10000`）。
2. **`permissionPresets` 方法名差异**：进程内服务切权限的方法是 **`ctx.permissionPresets.setPreset(request)`**（而非 `set`），且 `catalog()` 不接收参数；HTTP RPC 侧 `permissionPresets/catalog` 与 `models/catalog` 在 `rc.2` 若传 `{}` 会返回 `gateway/arguments-invalid`，[`DshClient`](./bridge/dsh.mjs) 已内置以 `args: {}` 自动重试。
3. **`session/selectModel` 副作用**：`0.3.0-rc.2` 的 `session/selectModel` 会异步调用 `agentDefaultModel.saveSelection()` 修改全局默认模型，因此 [`InProcessDshAdapter`](./dsh-plugin/adapter.mjs) 保持 `mode: 'in-process'`，[`runner.mjs`](./bridge/runner.mjs) 对任何非 `self-hosted` 模式均返回 `sharedInstanceWarning: true` 并在 UI 提示。
4. **`session/follow` 走 WS mux，改用 HTTP `session/wait`**：`/api/remote.mux` WebSocket 每个 API Peer 仅限 1 条且断开即同步吊销 Cookie。桥接统一用 HTTP `session/wait`（支持 `afterSeq`）+ `session/events`（参数为 `address` / `throughSeq` / `beforeSeq` / `maxMessages`，**无 `afterSeq`**）。
5. **`ctx.effect` 与跨站 CORS**：`ctx.effect` 回调必须同步返回异步清理函数；Chromium 从 `http://localhost:8000` 访问 `http://127.0.0.1:17381` 会带 `Sec-Fetch-Site: cross-site`，因此不能全局拒绝 `cross-site`，应以精确 `Origin` + `Host` + `Bearer` 鉴权（并响应 `Access-Control-Allow-Private-Network: true`）。
6. **`TEMP`/`TMP` 不得包含任务工作区**：实测 `dsh-fs-sandbox` 在 `workspace-write` 下允许写入平台临时目录（`TEMP`/`TMP`）。测试与部署时工作区必须位于 `TEMP`/`TMP` 之外，否则 `../outside.md` 等越界写会被临时目录白名单放行。
7. **上下文投喂与命令行限制**：[`runner.mjs`](./bridge/runner.mjs) 仅首轮默认附带卡片与四字段聊天摘录，后续轮次默认不重复发送；禁止向 `dsh web` 传 `--profile desktop`。

### 4.3 可选 ST Server Plugin 与 SSH 隧道（[`st-server-plugin/`](./st-server-plugin/index.mjs)）
- **为什么不自建 sshd**：浏览器的沙箱无法连原生 SSH；在插件内嵌 JS sshd 需引入第三方依赖并自担鉴权攻击面。正确做法是复用宿主机 OpenSSH Server（或受限 `permitopen="127.0.0.1:17381"` 的 `DSH-Go-SSH`，无远端 shell），由 ST Server Plugin 在 ST 的 Node.js 进程内通过 `ssh -N -L 127.0.0.1:<localPort>:127.0.0.1:<remotePort>` 建立纯端口转发。
- **三大反代边界已处理**：
  1. **强制 `Host` 重写**：SSH 本地临时端口与 `17381` 不同，而 `bridge/security.mjs` 严格校验 `Host === '127.0.0.1:' + server.address().port`，原生 `fetch` 禁止修改 `Host`，因此反代使用 `node:http` `http.request` 显式写入 `host: '127.0.0.1:' + remotePort`。
  2. **同源 GET 补 `Origin`**：浏览器发往同源 `/api/plugins/...` 的 GET 请求不带 `Origin`，反代自动补全 `req.headers.origin || forwardOrigin || 'http://127.0.0.1:8000'`。
  3. **兼容 Express 预解析请求体**：同时支持流式原始请求体与被 Express `json()` 中间件提前消费的 `req.body`。
- **SSH 安全约束**：禁止透传密码（强制 `BatchMode=yes`）；`sshHost`/`sshUser` 禁止前导 `-`、空白与控制字符；`StrictHostKeyChecking` 仅允许 `yes`（默认）或 `accept-new`；需用户在 ST `config.yaml` 手动设置 `enableServerPlugins: true`。

### 4.4 安全红线（已全部落实到代码）
1. **强制权限降级**：`session/create` 固定传 `agentPreset: 'standard'`；首轮 `session/prompt` 前、切换权限后或重连后，仅允许 `read-only` / `workspace-write`，强制走 `permissionPresets/catalog` + `permissionPresets/set` + `session/projections` 回读校验 `values.permissions.currentValue`，不一致则拒绝发消息。
2. **工作区与读取边界**：`dsh-sandbox-windows-acl` 只限写删不限读，`dsh-api-workspace-files` 也可读工作区外文件；因此仓库浏览经 [`bridge/repository.mjs`](./bridge/repository.mjs) 逐段 `lstat` 与 `realpath` 限制，内部 `AGENTS.md`/`.agents/**` 哈希记录在 `internalFiles` 中防篡改。
3. **ST 消息四字段投影**：[`extension/lib/context.js`](./extension/lib/context.js) 与 [`bridge/security.mjs`](./bridge/security.mjs) 双端投影至 `{ message_id, name, role, message }`，剥离 `swipes`、`data` 与 `extra.reasoning`。
4. **DOM XSS 防护**：[`extension/lib/ui.js`](./extension/lib/ui.js) 全部通过 `textContent` 与 DOM 节点构建渲染，禁止拼接 `innerHTML`。

### 4.5 ECC Fork 特性与写回保护
- **版本探测**：包版本为 `0.1.9`，`ecc --version` 仍输出 `0.1.0`，[`bridge/ecc.mjs`](./bridge/ecc.mjs) 不拒绝 `0.1.0`。
- **两阶段差分（[`bridge/diff.mjs`](./bridge/diff.mjs)）**：
  - Stage-1 区分有意修复（空 `extensions.world` 自动回填）、预期归一化（`spec`、`contributors`、`avatar: "none"` 等）与已知丢失（V2 `data.group_only_greetings`、未注册 `data.*`），存在丢失即设 `wholeCardReplacementBlocked: true`。
  - Stage-2 仅开放 8 个纯文本白名单字段（`description`、`personality`、`scenario`、`first_mes`、`mes_example`、`creator_notes`、`system_prompt`、`post_history_instructions`；改 `first_mes` 附带不改当前第 0 楼提示）。拦截 `extensions/` 下 `.js`/`.json`/`.yaml`、`_metadata.yaml`、`character.png`、`AGENTS.md`/`.agents/**` 篡改、未授权字段与新增可执行宏（保留 `{{char}}`/`{{user}}`）。
- **无损导出（[`bridge/png.mjs`](./bridge/png.mjs)）**：基于私有 `source.png` 的非卡块字节与 `sourceCard` 仅合并已选允许字段，不以 ECC 重建整卡覆盖原卡，生成 PNG 后再用 `ecc validate` 校验。

### 4.6 Android / Termux 运行态差异
- **SELinux 域**：Termux App 进程（`u:r:untrusted_app_27`）内 `fs.link()` 会报 `EACCES`；脱壳守护进程（`u:r:ksu:s0`）下 `fs.link()` 与原生存储直接通过。`dsh 0.3.0-rc.2` 亦提供 `@deepseek-ai/dsh-session-persistence-sqlite`（配合 `node:sqlite`）作为非 `ksu` 域候选。
- **路径映射与文件管理器**：通过 `STCA_ANDROID_STORAGE_ROOT` 映射 bind mount（如 `~/sdcard/...`）回 `content://com.android.externalstorage.documents/...`；直达仅支持 `com.google.android.documentsui` 与 Material Files (`me.zhanghai.android.files`)，**MT 管理器 (`bin.mt.plus`) 与小米文件管理未声明标准目录 Intent**，前端始终保留「复制仓库路径」兜底。
- **保活与网络**：HyperOS 退后台可能通过 `do_freezer_trap` 冻结进程（[`extension/lib/api.js`](./extension/lib/api.js) 已带冻结恢复提示）；Termux 下需保留 `repatch.cjs` 与 `no_proxy=127.0.0.1,localhost`，并禁止与 root 模式混用改变目录属主。

### 4.7 SillyTavern `1.19.1` 与扩展安装细节
- **Git URL 安装 vs 脚本安装**：仓库根目录 [`manifest.json`](./manifest.json)（`js: "extension/index.js"`）支持在酒馆 **Extensions → Install extension** 粘贴仓库 Git URL 安装；本地脚本安装 [`scripts/install-extension.mjs`](./scripts/install-extension.mjs) 支持 `--scope global`（`public/scripts/extensions/third-party/stConnectAgent`）与 `--scope user --user <handle>`（`data/<handle>/extensions/stConnectAgent`）。
- **SillyTavern 移动端全屏面板修复**：ST `1.19.1` 的 `public/style.css` 对 `html` 设置了 `-webkit-transform: translateZ(0)`，使 `html` 成为 `position: fixed` 的包含块；移动端 `<= 768px` 时 `html` 高度可坍缩为 `0`，导致未显式设置 `height` 的 `inset: 0` 固定层压扁至 `2px`。[`extension/style.css`](./extension/style.css) 现已显式声明 `height: 100vh; height: 100dvh; bottom: auto; z-index: 30001;`。
- **魔法棒去重与降级**：[`extension/index.js`](./extension/index.js) 在 `#extensionsMenu` 仅挂载唯一 `#stca-wand-menu-item` 并通过 `onEnable`/`onDisable` 清理；缺失 `TavernHelper` 时自动降级至 `context.chat` 与 `context.setExtensionPrompt`。
- **原卡写回与聊天分支回读**：
  - 「仅此聊天」写入 `chatMetadata.stConnectAgent`（不存 `jobId`/`sessionId`/密钥/路径），调用 `saveMetadata()` 后强制 `POST /api/chats/get` 回读校验 `integrity` / `revision` / `enabled` / `text`，失败自动回滚内存状态（[`extension/lib/chat-rule.js`](./extension/lib/chat-rule.js)）。
  - 「更新原卡」使用 ST `1.19.1` 现役的 **`POST /api/characters/merge-attributes`**（不传 `extensions.tavern_helper`，规避 `forceReload()`）并调用 `POST /api/characters/get` 回读目标与非目标字段；「另存为新卡」调用 `POST /api/characters/import` 且严格省略 `preserved_name`（[`extension/lib/card-apply.js`](./extension/lib/card-apply.js)）。

### 4.8 HTTP 接口契约速查（桥接 `/v1/*` 与 ST 服务端插件）
- **通用请求头**：`Authorization: Bearer <token>`（服务端插件配好 `pairTokenFile` 时前端可省略）、`X-STCA-User-Scope: <userScope>`（除 `POST /v1/explorer/open` 严格单键 `{ jobId }` `<= 512 B` 外，其余 per-job 接口均校验归属）。
- **核心桥接路由（[`bridge/server.mjs`](./bridge/server.mjs)）**：
  - `GET /v1/health`、`GET /v1/models`
  - `POST /v1/jobs`（`{ pngBase64, owner, contextMessages, worldbooks: [] }`）、`GET /v1/jobs`、`GET /v1/jobs/:jobId`、`DELETE /v1/jobs/:jobId?deleteRepo=true&confirmJobId=<jobId>`
  - `POST /v1/jobs/:jobId/chat/send`、`POST /v1/jobs/:jobId/chat/wait`、`GET /v1/jobs/:jobId/chat/events`、`POST /v1/jobs/:jobId/chat/cancel`、`POST /v1/jobs/:jobId/chat/model`
  - `GET /v1/jobs/:jobId/repo/tree`、`GET /v1/jobs/:jobId/repo/file`、`POST /v1/explorer/open`
  - `GET /v1/jobs/:jobId/diff`、`POST /v1/jobs/:jobId/diff/refresh`、`POST /v1/jobs/:jobId/export`（校验 `expectedTreeDigest`）、`POST /v1/jobs/:jobId/audit`
- **ST 服务端插件路由（[`st-server-plugin/index.mjs`](./st-server-plugin/index.mjs)，挂载于 `/api/plugins/st-connect-agent`）**：
  - `GET /status`（返回 `{ ok, mode, targetPort, localPort, hasServerToken, ssh }`）
  - `POST /tunnel/reconnect`
  - `ALL /v1/*`（同源反代至本机或 SSH 本地转发端口）

---

## 5. 待验证项与已知未决问题

1. **DSH Desktop GUI 实机点击安装验收**：在桌面端内置插件面板输入 `https://github.com/KelliCelia56/stConnectAgent`（`dsh plugin --profile web add` 已实机验证，Desktop 面板 UI 点击安装待人工确认），核实中英文元数据展示、`pair-token` 生成及改卡会话在侧边栏实时可见。
2. **SillyTavern 真实浏览器端到端验收**：魔法棒挂载与启停去重、A/B/C/D/E 分支在真实生成提示词中的注入次数与正文、`saveMetadata()` 回读、`merge-attributes` 原卡写回与撤销、另存新卡隔离及推送远端后的 Git URL 一键安装。
3. **跨机真实 SSH 联调**：开启 `enableServerPlugins: true` 后实测 `st-server-plugin` 配合真实 OpenSSH / `DSH-Go-SSH`（`permitopen="127.0.0.1:17381"`）连接、断线自动退避重连与大 PNG 上传转发。
4. **共存插件实测**：检查本机 ST 第三方扩展（如 `LittleWhiteBox`、`ST-Prompt-Template`、`cocktail`）及 `dsh` 已装插件（如 `dsh-easyrewrite`、`ds-harness-remote`）对默认预设与提示词体积的影响。
5. **独立桥接 Mode B 与 Windows 资源管理器窗口检查**：实机验证重定向启动桌面端捕获 stdout / DPAPI `desktop-login.json`；`probes/windows/window.mjs` 在部分 Win11 标签页场景仍可能返回 `needs-visual-check`。
6. **Android 专项验收**：手机端 `dsh` 插件或 Mode C 桥接联调、MT 管理器直开 `_metadata.yaml`/显式 `.Main` Intent、非 root 域 `dsh-session-persistence-sqlite` 实测、HyperOS 后台冻结恢复提示。

---

## 6. 常用安装与验证命令速查（均使用占位路径）

### 自动化测试（Windows PowerShell / POSIX）
```powershell
# 1. 运行默认套件（44 PASS + 3 SKIP）
npm test

# 2. 启用真实桌面端内置 dsh 0.3.0-rc.2 运行全量 47 项（0 SKIP）
$env:STCA_DSH_DESKTOP_EXE = '<你的 DeepSeek Harness 目录>\DeepSeek Harness.exe'
npm test

# 3. 仅检查本机 ST 1.19.1 静态接口与隔离 VM（需 ST 运行在 127.0.0.1:8000）
node probes\st\probe.mjs
```

### 安装 DSH 进程内插件、ST 扩展与可选 ST 服务端插件
```powershell
# 1. DSH 桌面端共享层注入（写入 $DSH_HOME/cordis.patch.yml；先 --dry-run 预览）
node scripts\install-dsh-plugin.mjs --home-patch --port 17381 --dry-run
node scripts\install-dsh-plugin.mjs --home-patch --port 17381
# 卸载：node scripts\install-dsh-plugin.mjs --home-patch --uninstall

# 2. 独立 dsh web profile 挂载（非桌面端）
dsh plugin --profile web add link:<本仓库绝对路径>

# 3. 安装 ST UI 扩展（--scope user 或 --scope global；或在酒馆直接用 Git URL 安装）
node scripts\install-extension.mjs --st-dir "<你的 SillyTavern 目录>" --scope user --copy
# 卸载：node scripts\install-extension.mjs --st-dir "<你的 SillyTavern 目录>" --scope user --uninstall

# 4. （可选）安装 ST 服务端插件（需在 ST config.yaml 设 enableServerPlugins: true）
node scripts\install-server-plugin.mjs --st-dir "<你的 SillyTavern 目录>" --copy
# 卸载：node scripts\install-server-plugin.mjs --st-dir "<你的 SillyTavern 目录>" --uninstall

# 5. 无插件回退：启动独立桥接守护进程
.\Start-Bridge.cmd
```

### ST Server Plugin 跨机 SSH 环境变量示例
```bash
STCA_PROXY_MODE=ssh \
STCA_SSH_HOST=<pc-ssh-alias-or-host> \
STCA_SSH_USER=<ssh-user> \
STCA_REMOTE_PORT=17381 \
STCA_PAIR_TOKEN_FILE=<本机保存的 pair-token 路径> \
node server.js
```

### P0 探针速查（Windows / Android）
```powershell
# Windows P0 总控
$env:P0_DSH_DESKTOP_EXE = '<你的 DeepSeek Harness 目录>\DeepSeek Harness.exe'
$env:P0_ECC_SKILL = '<你的 skills 目录>\ecc-cli'
node probes\windows\run.mjs --open
```
```bash
# Android / Termux（u:r:ksu:s0 下跑 dsh + ECC 与目录 URI 预览）
P0_ECC_SKILL=<你的共享存储路径>/.agents/skills/ecc-cli \
  no_proxy=127.0.0.1,localhost \
  node probes/dsh/probe.mjs --with-ecc

STCA_ANDROID_STORAGE_ROOT=<你的绑定挂载根目录> \
STCA_ANDROID_FILE_MANAGER=me.zhanghai.android.files \
  node probes/explorer/run.mjs --root <你的 jobs 目录> <jobId>
```

---

## 7. 交接后推荐执行顺序

1. **保持 `origin/main` 同步**：后续变更完成后先跑全量 `npm test` 并推送至 `https://github.com/KelliCelia56/stConnectAgent`（Public）。
2. **本机实机联调（同机零第二实例链路）**：在 DSH Desktop 插件面板与 ST 扩展面板粘贴 GitHub 仓库地址安装，按第 5 节完成浏览器端到端验收。
3. **可选跨机 SSH 联调**：在需要手机/另一台机器访问时开启 ST `enableServerPlugins: true` 并验证 `st-server-plugin` 的 `ssh -N -L` 断线恢复。
4. **后续 P2 扩展方向**：参考 [DESIGN.md §5](./DESIGN.md#5-首版范围和验收顺序) 推进开场白、独立文件导出、按需联网、角色专属世界书条目及（可选）DSH 前端插件设置页查看/轮换 `pair-token`。

---

## 8. 仓库协作与安全卫生

- **严禁入库内容**：任何启动 token、`pair-token`、API Key、Cookie、`.dsh-web-url`、`st-server-plugin/config.json`、真实角色卡 PNG/聊天记录，以及 `P0-*.json`、`*.tgz`、`dist/`、`node_modules/`（均已写入 `.gitignore`）。
- **文档路径规范**：所有公开文档与脚本示例统一使用通用占位路径，不写入个人用户名、设备序列号或内网/组网 IP。
- **双端同步提醒**：Android 设备上若保留本地副本，推送远端后记得同步拉取，避免双端脚本漂移。
