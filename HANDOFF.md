# stConnectAgent 项目交接文档

> 最后更新：2026-12-15 · 当前阶段：**P0 接入验证已完成，P1 尚未开工**

本文档面向接手 P1 正式开发的工程师或 Agent，汇总仓库结构、双端验证基线、关键架构决策、已踩过的坑与推荐开发顺序。完整产品与接口设计见 [DESIGN.md](./DESIGN.md)，本地验证入口说明见 [README.md](./README.md)。

---

## 1. 项目定位与当前状态

**stConnectAgent** 旨在为 SillyTavern 提供「魔法棒 → 改卡 Agent」扩展：玩家在游玩时可携带筛选后的聊天上下文与当前角色卡，通过本机 Node.js 桥接服务驱动 `dsh`（DeepSeek Harness）与 ECC（Elegant Character Card）仓库完成定位、多轮改稿、差异预览，并支持「仅此聊天（新分支继承）」「更新原卡」「另存为新卡」「导出文件」及撤销。

- **已完成**：P0 全部验证工具、双端环境基线摸底、ECC 拆包重建边界核对、Windows 桌面端内置 `dsh 0.3.0-rc.2` 隔离联调、Android/Termux `dsh 0.3.0-rc.2` 原生存储与 `3080 /connect` 验证、`permissionPresets/set` RPC 契约实测、ST `1.19.1` 静态与分支隔离验证。
- **尚未开工**：SillyTavern 浏览器 UI 扩展、常驻本机桥接守护进程、任务状态持久化、`chatMetadata` 真实写回与端到端浏览器验收。

---

## 2. 仓库结构速览

| 路径 | 用途 |
| --- | --- |
| [DESIGN.md](./DESIGN.md) | 系统设计文档（入口流程、分支继承语义、双端选型、ECC/dsh/ST 接入与安全边界） |
| [README.md](./README.md) | Windows / Android P0 验证入口与测试报告解读 |
| [HANDOFF.md](./HANDOFF.md) | 本交接文档 |
| [.gitignore](./.gitignore) | 忽略本地产物 `P0-*.json`、`dist/`、`node_modules/`、`*.log` 等 |
| [P0-Windows.cmd](./P0-Windows.cmd) | Windows 双击总入口（运行 ECC + Explorer + ST + dsh 探针） |
| [Open-Repository.cmd](./Open-Repository.cmd) | 根据完整 `jobId` 直接用 Windows 资源管理器打开对应任务仓库 |
| [probes/ecc/](./probes/ecc/README.md) | ECC 启动器（支持 `.npmrc` / `PATH` / 环境变量发现）、合成测试卡与 17 步拆包重建探针 |
| [probes/dsh/](./probes/dsh/README.md) | `dsh` HTTP RPC 客户端、本地模拟 Messages 服务、隔离实例与 `--with-ecc` 联调探针 |
| [probes/explorer/](./probes/explorer/README.md) | 本机回环目录服务（多精确 Origin 校验 + Bearer 配对码 + Windows/Android 目录定位） |
| [probes/st/](./probes/st/README.md) | SillyTavern `1.19.1` 与酒馆助手 `4.13.0` 公开脚本 SHA-256 校验与分支/注射 VM 隔离测试 |
| [probes/windows/](./probes/windows/run.mjs) | Windows P0 总控脚本、Shell 窗口校验器，以及随包合成仓库样本 `sample/jobs/` |

---

## 3. 已完成验证与测试基线（2026-12-15）

### 双端实测版本基线

| 组件 | Windows 端实测环境 | Android / Termux 端实测环境 |
| --- | --- | --- |
| SillyTavern | `1.19.1`（`82b64a45c`），端口 `8000` | `1.19.1`（`82b64a45c`），端口 `8000` |
| 酒馆助手 (`JS-Slash-Runner`) | `4.13.0`（已启用，SHA-256 与手机端一致） | `4.13.0`（已启用） |
| ECC fork ([KelliCelia56/elegant-character-card](https://github.com/KelliCelia56/elegant-character-card)) | 包版本 `0.1.9` / `--version` `0.1.0`，Node `v24.15.0` | 同款 `dist/cli/index.js` SHA-256，Termux Node `v24.23.0` |
| DeepSeek Harness (`dsh`) | 桌面端 `0.3.0-rc.2`（Electron `44.11.5` / Node `v24.22.3`）；全局 npm 可能为旧版 `0.1.0-rc.6` | 独立 `dsh web 0.3.0-rc.2`（脱壳常驻 `127.0.0.1:3080`，`u:r:ksu:s0`） |

### 已通过的验证矩阵

- **辅助单元测试 (`node --test probes/explorer/explorer.test.mjs probes/ecc/launcher.test.mjs`)**：**17/17 PASS**（Windows `.npmrc` `prefix` 解析、`PATH` 推导、拒绝 `.cmd`/`.ps1`、`STCA_ANDROID_STORAGE_ROOT` 路径映射、`STCA_ANDROID_FILE_MANAGER` 包名校验、多精确 loopback Origin）。
- **ECC 自动发现与 17 步拆包重建**：Windows 未设 `ECC_CLI_JS` 自动定位全局注册的 ECC fork 并通过 17 步测试（含中文/空格/`&` 路径）；随包 Android 正斜杠 `_metadata.yaml` 在 Windows 上 `lint` / `validate` / `build` 全通过。
- **Windows `dsh-native` & `dsh-ecc`**：通过 `P0_DSH_DESKTOP_EXE` 以 `ELECTRON_RUN_AS_NODE=1` 拉起桌面端内置 `dsh 0.3.0-rc.2`，**无需 `--test-storage`**，原生 `link()`、技能读取、`write`/`edit`、越界写拒绝、`pwsh` Windows ACL 沙箱 (`local output marker verified`)、主动 `cancel` 与 ECC 核验全通过。
- **权限切换 RPC 实测**：在默认 `danger-full-access` 下建会话后，实测通过 `permissionPresets/catalog`、`permissionPresets/set({ sessionId, preset: 'workspace-write' })` 与 `session/projections` 回读确认切换生效。
- **SillyTavern 静态与隔离探针 (`probes/st/probe.mjs`)**：12 组已审阅函数 SHA-256 全匹配；A/B/C/D/E 分支隔离与 `injectPrompts` 切换通过；复现 3 条关键宿主行为（见第 4 节）。
- **Android 实机探针**：`u:r:ksu:s0` 域下原生 `fs.link()`、`node:sqlite`、不带 `--test-storage` 的 `probe.mjs --with-ecc` 均通过；`127.0.0.1:3080` 实测 `GET /connect` 认证通过（不读取任何用户会话）。

---

## 4. 关键架构结论与避坑清单（接手必读）

### 4.1 `dsh` 三种接入模式与桌面端现状
- **桌面端现状**：`dsh-desktop-host` 默认以 `--port 0` 启动并通过私有 IPC Cookie 认证；UI **隐藏**了 `Settings → Remote connection`（二维码/token 入口），日志也不落盘 `?token=`。但 `dsh-web-app` 保持 `printUrl: true`，`DeepSeek Harness.exe` 启动时仍向 **stdout** 输出 `dsh web: http://127.0.0.1:<port>/?token=...`（双击启动时 stdout 被丢弃，只有由启动器重定向 stdout 才能捕获，例如使用 DPAPI 加密保存凭据的启动器方案）。
- **三种模式**：
  1. **Windows 默认推荐（自托管 `dsh web`）**：桥接服务以 `ELECTRON_RUN_AS_NODE=1` 复用桌面端内置 `0.3.0-rc.2`（或升级后的 CLI）监听回环随机端口，免重启桌面端，可叠加 `--patch` 注入专用预设、`customSkillDirs` 与 SQLite 持久化，且避免与桌面端并发写同一会话。
  2. **桌面端启动器捕获 stdout**：由桥接/启动器拉起 `DeepSeek Harness.exe` 捕获 stdout 启动链接，适合希望改卡会话在桌面端同步可见的场景。
  3. **复用独立 `dsh web`（Android 默认）**：复用 `127.0.0.1:3080`，从 `~/.dsh-web-url`（`600` 权限）或配对流程获取启动 token。

### 4.2 插件自维护对话页与 SSH 定位
- **同机无需 SSH**：在 SillyTavern 面板内自维护对话页时，由本机桥接服务通过 `dsh` HTTP RPC 驱动即可：
  - **已实测**：`session/create({ cwd, agentPreset })`、`permissionPresets/catalog`、`permissionPresets/set`、`session/projections`、`session/prompt`、`session/wait`、`session/events`、`session/cancel`。
  - **已核对 `0.3.0-rc.2` 源码接口、待联调实测**：`session/selectModel({ sessionId, provider, model, reasoningEffort })`（逐会话改模型与思考强度）及 `session/follow`（增量流订阅）。
- **SSH 仅用于跨机**：例如手机 ST 连接 PC 端 `dsh` 时走 SSH 端口转发隧道（如受限 `permitopen="127.0.0.1:3080"`）。不建议走 SSH exec + `dsh-sdk-jsonrpc-server`（stdio），因为它会另起新进程、无法附着桌面端会话，且在 `0.3.0-rc.2` 中缺少 `agentPreset`、`session/selectModel` 和 `session/cancel`。

### 4.3 认证、Trust Fence 与连接生命周期
- `dsh-client-connection`（`api-request-trust.ts`）强制校验 `Host`/`Origin` 同 authority 并拒绝 `sec-fetch-site: cross-site`，因此**酒馆前端扩展绝不能直连 `127.0.0.1:3080`**，必须通过本机桥接服务转发。
- `GET /connect?token=...&interactions=none` 返回的 `apiPeers` 仅存于 `dsh` 内存（重启即失）；若连 `/api/remote.mux` WebSocket，每个 API Peer 仅限 1 条（重复 409），断连时**同步撤销** Cookie。桥接层应优先以 HTTP 轮询/短连接或做好断连自动重连 `/connect` + `afterSeq` 续传。

### 4.4 安全红线（必须落实到代码）
1. **强制权限降级**：双端用户的 `cordis.patch.yml` 均可能默认配置 `permission.defaultPreset: danger-full-access`（`approval: never`），手机端还可能配置了自定义的 `agent-preset-registry.selectedDefault`（如 `st-preset`）。而 `session/create` 不带权限参数。桥接服务必须在 `session/create` 时**显式传 `agentPreset: 'standard'`**，并在首轮 `session/prompt` 前**强制调用 `permissionPresets/set` 切为 `workspace-write`（或 `read-only`）并用 `session/projections` 回读确认**。
2. **Windows ACL 边界**：`dsh-sandbox-windows-acl`（`WRITE_RESTRICTED`）**只限制写入和删除，不限制读取**（且会为工作区附加 `workspaceWriteSid` ACE）。同时 `dsh-api-workspace-files` 的 `read` 允许读取工作区外路径，因此上下文投喂与前端仓库预览必须由桥接层做路径白名单与字段投影。
3. **ST 消息脱敏**：`getChatMessages(..., { include_swipes: false })` 实测仍可能带出候选回复、变量与推理字段，必须严格投影到 `message_id`、`name`、`role`、`message` 四字段并在发送前提供用户预览。

### 4.5 ECC Fork 特性与写回保护
- **包版本 vs CLI 输出**：`package.json` 为 `0.1.9`，但 `ecc --version` 仍输出 `0.1.0`，能力探测勿直接拒绝 `0.1.0`。
- **无改动对比三分类**：
  1. *有意修复*：在 `extensions.world` 为空时，新版本 ECC 会自动填充 `world_book.name`（供酒馆助手/MVU 识别主世界书）。
  2. *已知丢失*：`CharacterCardV2DataSchema` 未声明 `group_only_greetings`，V2 卡拆包重建后会被 Zod strip 为 `[]`；未注册 `data` 字段（如 `data.p0_extra`）会丢失。
  3. *预期归一化*：`spec`/`spec_version`/`create_date`/`contributors`/`avatar: "none"`/`talkativeness`/`fav`/`creatorcomment` 及世界书条目默认键；`other.extensions` 中的未知扩展键会透传。
- **脚本目录拆分**：新版 ECC 已将 `tavern_helper` 脚本拆分为 `extensions/` 下的 YAML 元数据 + JS 内容文件，首版纯文本保护须拦截 `extensions/` 下全部 `.js` / `.json` / `.yaml` 变更。
- **双阶段合并**：任何情况下禁止用 ECC 重建的整卡直接覆盖原卡；须先做「原输入 vs 无改动构建」与「无改动构建 vs 改后构建」两层对比。

### 4.6 Android / Termux 运行态差异
- **SELinux 域差异**：在 Termux App 进程（`u:r:untrusted_app_27`）内 `fs.link()` 会报 `EACCES`；在脱壳守护进程（`u:r:ksu:s0`）中 `fs.link()` 与原生存储可直接通过。`dsh 0.3.0-rc.2` 也已提供 `@deepseek-ai/dsh-session-persistence-sqlite`（配合 `node:sqlite`）作为非 `ksu` 域的持久化候选。
- **双路径映射**：`u:r:ksu:s0` 下无权直读 `/storage/emulated/0/...`，通常通过 bind mount（如 `~/sdcard/...`）访问，需配置 `STCA_ANDROID_STORAGE_ROOT` 才能正确映射回 `content://com.android.externalstorage.documents/...` URI。
- **文件管理器实测**：`com.google.android.documentsui` 与 Material Files (`me.zhanghai.android.files`) 声明了 `vnd.android.document/directory`（可由 `STCA_ANDROID_FILE_MANAGER` 直达）；**MT 管理器 (`bin.mt.plus`) 与小米文件管理未声明标准目录 Intent**，不会出现在选择器中，应始终保留「复制仓库路径」兜底。
- **进程稳定与网络**：HyperOS 会在退后台后通过 `do_freezer_trap` 冻结 Termux/ST 进程；Termux 环境下须保留 `repatch.cjs`（`flock` 降级）与 `no_proxy=127.0.0.1,localhost`，并禁止与 root 模式混用导致目录属主变成 `root:root`。

### 4.7 SillyTavern 与 Skills 注意事项
- **原卡局部写回**：完整提交 `extensions.tavern_helper` 会触发酒馆助手 `forceReload()`；纯文本单字段修改（如 `description`）优先评估 ST 原生 `POST /api/characters/edit-attribute`。
- **保存回读**：`saveMetadata()` 在服务端失败时仍可能 resolve，写入后必须回读服务端聊天身份、修订号与快照。
- **Origins 与自更新**：桥接服务默认白名单应同时包含精确的 `http://127.0.0.1:8000` 与 `http://localhost:8000`；ST 启动脚本（如 `UpdateAndStart.bat`）会自动 `git pull`，扩展初始化应做能力自检。
- **Skills 完整挂载**：`dsh-skill-filesystem` 会向上查找最近 `.git` 祖先目录作为 `projectRoot`，且技能常包含 `references/`、`scripts/`、`assets/`；应挂载或复制完整白名单技能目录，默认排除外传图床类技能（如 `cfbed-file-hosting`）与无 `SKILL.md` 的目录，并在任务目录放入独立 `AGENTS.md` 防止上级工作区规则污染。

---

## 5. 待验证项与已知未决问题

1. **Windows 资源管理器窗口核验**：`probes/windows/window.mjs` 在部分 Windows 11 场景下仍可能返回 `needs-visual-check`（需目视核对或改用更可靠的窗口句柄/UI Automation 探测）。
2. **桌面端接入链路联调**：模式 A（`ELECTRON_RUN_AS_NODE` 自托管）与模式 B（启动器重定向 stdout 捕获 token）的完整桥接服务实机切换。
3. **`dsh` 待实测接口**：`session/selectModel` 切换思考强度、`session/follow` 事件流及 `dsh-easyrewrite` / `dsh-preset-enhance` 共存时对系统提示词和预设的实际影响。
4. **SillyTavern 真实浏览器端到端验收**：魔法棒菜单挂载与去重、A/B/C/D/E 聊天分支在真实生成提示词中的注入结果、`edit-attribute` 与 `saveMetadata()` 真实回读、原卡撤销与新卡另存隔离。
5. **Android 专项验收**：MT 管理器直接打开 `_metadata.yaml` 或显式 `.Main` Intent 实机测试、非 root 域切换 `dsh-session-persistence-sqlite` 实测、HyperOS 冻结恢复提示。

---

## 6. 常用验证命令速查

### Windows PowerShell
```powershell
# 1. 单元测试（17 项）
node --test probes/explorer/explorer.test.mjs probes/ecc/launcher.test.mjs

# 2. ST 静态与分支隔离探针（需启动 127.0.0.1:8000）
node probes/st/probe.mjs

# 3. 检查现有 3080 状态
node probes/dsh/probe.mjs --live

# 4. 运行完整 Windows P0（自动发现全局 ECC，复用桌面端内置 dsh 0.3.0-rc.2）
$env:P0_DSH_DESKTOP_EXE = 'D:\DeepSeek Harness\DeepSeek Harness.exe'
$env:P0_ECC_SKILL = 'D:\charactercards\.agents\skills\ecc-cli'
node probes/windows/run.mjs --open
```

### Android / Termux
```bash
# 1. 单元测试与 ECC 拆包重建
node --test probes/explorer/explorer.test.mjs probes/ecc/launcher.test.mjs
node probes/ecc/run.mjs

# 2. 脱离 Termux 进程树环境（如 u:r:ksu:s0）下跑 dsh + ECC 原生存储联调
P0_ECC_SKILL=/data/data/com.termux/files/home/sdcard/charactercards/.agents/skills/ecc-cli \
  no_proxy=127.0.0.1,localhost \
  node probes/dsh/probe.mjs --with-ecc

# 3. 绑定挂载目录的 URI 解析预览
STCA_ANDROID_STORAGE_ROOT=/data/data/com.termux/files/home/sdcard \
STCA_ANDROID_FILE_MANAGER=me.zhanghai.android.files \
  node probes/explorer/run.mjs --root /data/data/com.termux/files/home/sdcard/charactercards/stConnectAgent/jobs <jobId>
```

---

## 7. P1 推荐开工顺序

1. **本机桥接守护进程骨架**：整合任务目录管理 (`jobs/<jobId>/<cardDir>`)、任务归属持久化、多精确 loopback Origin 与配对凭据校验、以及仓库内受限只读浏览接口。
2. **`dsh` 会话托管与安全闸门**：实现模式 A/B/C 接入、`/connect` 断连重连、显式 `agentPreset`、首轮强制 `permissionPresets/set` + `session/projections` 校验、`session/selectModel` 与 `afterSeq` 事件转发。
3. **ECC 流水线与差分保护**：封装基线无改动构建 → 改后校验构建 → 双阶段差异对比 → `extensions/` 脚本拦截 → 原卡字段合并与差异结构化输出。
4. **SillyTavern 扩展壳与四页 UI**：挂载魔法棒 `#extensionsMenu` 去重入口、消息四字段脱敏预览、构建「对话」「改动」「仓库」「历史任务」面板，支持任务 ID 复制与断点恢复。
5. **应用与撤销闭环**：「仅此聊天」快照 + `saveMetadata()` 回读 + `CHAT_CHANGED` 注入切换；「更新原卡」(`edit-attribute` 评估)、「另存为新卡」与「导出文件」；写后回读核验与单次撤销。
6. **双端集成验收**：对照 [DESIGN.md §5](./DESIGN.md#5-首版范围和验收顺序) 完成桌面浏览器、Android 手机与真实生成链路的全部验收用例。

---

## 8. 仓库协作与安全卫生

- **严禁入库内容**：任何启动 token、API Key、Cookie、`.dsh-web-url`、真实角色卡 PNG/聊天记录，以及本地生成的 `P0-*.json` 报告或打包压缩包 `dist/`（均已在 `.gitignore` 中排除）。
- **文档路径规范**：所有公开文档与脚本示例统一使用通用占位路径，不写入个人用户名、设备序列号或内网/组网 IP。
- **双端同步提醒**：Android 设备上若保留本地测试副本，推送远端后请记得按需 `git pull` 或同步，避免双端脚本漂移。
