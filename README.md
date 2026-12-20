# stConnectAgent · P0 & P1 使用与验证指南

**目标平台是 Windows 本机。** 酒馆、dsh、ECC 和本机桥接守护进程都在同一台电脑上运行（Android / Termux 保留为另一条本机部署路径）。详见 [设计文档](./DESIGN.md) 与 [交接文档](./HANDOFF.md)。

## 快速安装与启动（推荐：进程内 DSH 插件 + ST 扩展）

本仓库同时作为标准 `dsh.bundle`（根目录 `package.json`）与 SillyTavern 扩展（根目录 `manifest.json`）发布，**DeepSeek Harness 与 SillyTavern 共用同一个 GitHub 仓库地址**：

```text
https://github.com/KelliCelia56/stConnectAgent
```

### 方式 1（推荐）：GitHub 地址一键安装（进程内 DSH 插件，不另起第二个 DSH 实例）

1. **安装 DeepSeek Harness 插件**（需本机已安装 `git` 且能访问 GitHub；**不要**粘贴带 `/tree/main/...` 的网页子目录链接）：
   - **桌面端（DSH Desktop）**：打开 **插件 → 添加插件**，粘贴 `https://github.com/KelliCelia56/stConnectAgent` 点击安装并重启桌面端（若已开启插件热重载则会即时生效）。
   - **独立 `dsh web`（`web` profile）**：
     ```sh
     dsh plugin --profile web add https://github.com/KelliCelia56/stConnectAgent
     ```
   - **更新说明**：DSH `0.3.0-rc.4`（及 `0.3.0-rc.2`）对普通 GitHub 地址安装的插件不提供内置版本列表或一键更新，升级时请先卸载再重新安装。
   - **本地开发 / 离线备选**：
     ```powershell
     # 桌面端共享层注入（写入 $DSH_HOME/cordis.patch.yml；预览：--dry-run；卸载：--uninstall）
     node scripts\install-dsh-plugin.mjs --home-patch --port 17381
     # 或在独立 web profile 中链接本地仓库：
     dsh plugin --profile web add link:<本仓库绝对路径>
     ```
2. **获取配对凭据（`pair-token`）**：
   - 在 DSH 左侧导航栏打开「改卡 Agent」，点击「复制配对信息」。这会一起复制当前实例的桥接地址和配对凭据。请只粘贴到自己的酒馆。DSH 网页登录链接另有用途，请勿粘贴到插件。
   - **本地文件路径备选**：插件只监听回环地址，首次启动后自动生成 32 字节随机配对凭据并写入私有状态目录（日志仅打印文件路径，不打印凭据内容）：
     - Windows：`%LOCALAPPDATA%\stConnectAgent\pair-token`
     - Linux / Android：`~/.local/state/stConnectAgent/pair-token`（或 `$XDG_STATE_HOME/stConnectAgent/pair-token`）
   - 也可以在 DSH 插件配置的 `pairToken` 或环境变量 `STCA_PAIR_TOKEN` 中显式指定固定凭据。
3. **安装 SillyTavern UI 扩展**：
   - **Git URL 一键安装**：打开酒馆 **Extensions → Install extension**，粘贴同一个地址 `https://github.com/KelliCelia56/stConnectAgent` 并安装。若已安装，请在「管理扩展程序」中更新现有扩展，刷新酒馆页面。在「魔法棒 → 改卡 Agent → 连接设置」粘贴配对信息，核对桥接地址后点「连接」。手机禁止读取剪贴板时，可长按输入框粘贴。
   - **本地脚本安装备选**（支持 `--scope global` 与 `--scope user --user default-user`）：
     ```powershell
     node scripts\install-extension.mjs --st-dir "<SillyTavern 根目录>" --scope user --copy
     # 卸载：node scripts\install-extension.mjs --st-dir "<SillyTavern 根目录>" --scope user --uninstall
     ```
4. **前置依赖（ECC 与技能）**：
   - 发起实际改卡任务前，请在本机安装 ECC fork（`https://github.com/KelliCelia56/elegant-character-card`），并按需准备 `ecc-cli` 技能目录（可通过 DSH 插件配置 `skillsDir` 或环境变量 `STCA_SKILLS_DIR` 指定）。
   - 未安装 ECC 时插件仍可正常启动（`/v1/health` 返回 `eccVersion: null`），安装好 ECC 后即可直接创建改卡任务。
5. **（可选）跨机 / SSH 隧道接入（ST Server Plugin）**：
   - 同机使用直接连 `http://127.0.0.1:17381` 即可。若需跨机或由酒馆服务端托管 `ssh -N -L` 端口转发与同源反代：
     1. 安装服务端插件：
        ```powershell
        node scripts\install-server-plugin.mjs --st-dir "<SillyTavern 根目录>" --copy
        ```
     2. 在 SillyTavern 的 `config.yaml` 中设置 `enableServerPlugins: true`，并按需通过环境变量（`STCA_PROXY_MODE=ssh`、`STCA_SSH_HOST`、`STCA_SSH_USER`、`STCA_PAIR_TOKEN_FILE` 等）或插件目录 `config.json` 配置 SSH 目标后重启酒馆。
     3. 在改卡面板「连接设置」切换至 **ST 服务端插件 / SSH（`/api/plugins/st-connect-agent`）**。

### TauriTavern 安装与使用（扩展 0.2.4）

本扩展支持 **[TauriTavern](https://github.com/Darkatse/TauriTavern)**（Windows / macOS / Linux / Android / iOS）：

1. **安装扩展**：
   - **Git URL 一键安装**：在 TauriTavern 的扩展管理中添加 `https://github.com/KelliCelia56/stConnectAgent` 并启用。
   - **本地脚本安装备选**（默认安装至 `<TauriTavern 数据目录>/default-user/extensions/stConnectAgent`，也支持 `--scope global` 安装至 `extensions/third-party/stConnectAgent`）：
     ```powershell
     node scripts\install-extension.mjs --tauritavern-data "<TauriTavern 数据目录>" --copy
     # 卸载：node scripts\install-extension.mjs --tauritavern-data "<TauriTavern 数据目录>" --uninstall
     ```
2. **更新 DSH 插件**：从 `0.1.5` 升级时请同步更新/重装 DSH 侧插件（`0.1.6`），新版本默认放行 TauriTavern 各平台来源：
   - `http://tauri.localhost`（Windows / Android）
   - `https://tauri.localhost`
   - `tauri://localhost`（macOS / Linux / iOS / HarmonyOS）
3. **Android / iOS 传输与端点授权**：
   - TauriTavern Android 正式版默认禁止 WebView 明文直连回环地址（`usesCleartextTraffic=false`）。扩展检测到直连失败后，会自动改走 TauriTavern 内置的同源 `/proxy/`（经原生客户端直连 `http://127.0.0.1:<port>`，并携带 `X-STCA-Origin` 供桥接校验来源）。
   - 首次通过 `/proxy/` 连接时，TauriTavern 会弹出一次原生端点授权提示，点击「信任并连接」即可；若取消或拒绝，扩展会给出明确提示。
4. **已知限制**：
   - TauriTavern 不运行 SillyTavern 的 Node.js 后端插件，因此不支持 `st-server-plugin`（SSH 隧道反代）；连接设置中会自动隐藏该入口。
   - Android 系统返回键会优先关闭扩展内抽屉或收起面板，不会直接退出底层聊天。

### Android、Termux 与 Ubuntu 容器（DSH 插件 0.1.6）

在需要使用的 DSH 实例里安装插件，打开「改卡 Agent」查看实际的任务目录、桥接地址和配对凭据。插件需要 DSH `>=0.3.0-rc.1 <0.4.0-0`（已验证兼容至 **`0.3.0-rc.4`**，包括 Windows 桌面端、Termux 与 Ubuntu PRoot）。旧版 `0.2.1-rc.2` 缺少会话等待和权限设置接口。

- **Termux** 默认依次检查 `/storage/emulated/0`、`$HOME/sdcard`、`$HOME/storage/shared`、`/sdcard`，在可用根目录下使用 `charactercards/stConnectAgent/jobs`。遇到 `EACCES`、`ENOTCONN` 等访问错误时会尝试下一个路径。共享存储都不可用时使用 `$HOME/charactercards/stConnectAgent/jobs`。主目录中已有任务时优先继续使用它。插件不会移动已有任务或更改系统挂载。
- **Ubuntu / PRoot** 在 Android 环境下也会识别 Termux 的 `/data/data/com.termux/files/home/sdcard` 挂载，跳过容器内权限为 000 的空占位目录。已有主目录任务时继续使用主目录。使用主目录时可以在酒馆内浏览仓库，系统文件管理器可能无法直接打开它。
- **路径别名** 支持 `/storage/emulated/0`、`/sdcard`、`~/sdcard` 和 `~/storage/shared`。例如显式指定的 `/storage/emulated/0/卡片/任务` 不可用时，插件可以用已挂载的 `~/sdcard/卡片/任务`，保留子目录，并同步转换技能路径。酒馆中复制仓库路径时显示 Android 共享路径。DSH 自己的普通会话仍需要原工作区路径可访问。
- **指定位置** 可以在 DSH 配置里设置 `jobsRoot`，或在启动 DSH 的环境中设置 `STCA_JOBS_ROOT`。自定义挂载根目录可用 `androidStorageRoot` 或 `STCA_ANDROID_STORAGE_ROOT`。显式路径及其等价别名都不可用时会报错，避免把任务写到无关目录。修正后重启对应实例。凭据和原始快照仍由私有的 `stateRoot` 管理。
- **同时运行多个实例** 时，进程内插件从 `17381` 开始尝试空闲端口，最多到 `17390`。可以用插件配置 `port` 或环境变量 `STCA_PORT` 固定端口。同一主目录下的不同实例如需隔离凭据和历史，请分别设置 `stateRoot` 或 `STCA_STATE_ROOT`。切换实例时请一起更新酒馆中的地址和凭据。

### 使用聊天界面（酒馆扩展 0.2.4）

打开单人聊天，在魔法棒中选择「改卡 Agent」。首次使用时，点击顶部的连接状态或「更多选项 → 连接设置」完成配对。在 DSH 里点「复制配对信息」，再回到酒馆点「粘贴」和「连接」。浏览器限制读取剪贴板时，可长按输入框粘贴。使用 ST 服务端插件或独立桥接时，可展开「桥接地址」手动填写地址与凭据（服务端插件已配置凭据时可留空）。切换实例前先核对端口，验证失败会保留上一次成功的连接配置。

- **选择改卡仓库并同步为 DSH 工作区**：在 DSH 侧栏「改卡 Agent」或酒馆「更多选项 → 改卡仓库」中，可从已有 DSH 工作区切换、选择文件夹或填写自定义绝对路径（支持 `~/...`）。所选目录会立即同步注册为 DSH 工作区，后续新建改卡会话将直接归入该工作区，不再进入「未分组」；切换目录后，已有历史任务仍可正常打开。

1. 在底部输入改卡要求。点击回形针选择最近消息、指定楼层或不附聊天。首次发送前可以逐条检查、移除摘录。确认后会自动创建独立任务，后续追问沿用该任务。要换一批摘录，请新建对话。
2. 默认允许 Agent 在任务仓库内改稿，也可切换为「只读分析」。桌面端 Enter 发送，Shift+Enter 换行。生成时点击停止可中止本轮。点击回复旁的复制按钮可复制原文。
3. 点击回复下方的「查看改动」，检查差异并勾选字段，再确认更新原卡、另存为新卡或导出。只想影响当前聊天时，在「更多选项 → 仅此聊天」中编辑和应用补充规则。仓库浏览和连接设置也在此菜单。
4. 桌面端可以拖动面板左边缘调整宽度，或点击全屏。手机端默认全屏。向上阅读旧消息时，可以用向下箭头回到最新消息。

配对凭据、未发送的草稿和各聊天对应的任务 ID 保存在当前标签页的会话存储中。刷新页面后重新打开面板会尝试恢复。关闭标签页后可能需要重新配对，再从左上角「历史对话」打开以前的任务。不同角色和分支的任务分开管理。

### 方式 2（无插件回退）：独立桥接守护进程

不安装 DSH 插件时，仍可双击 **`Start-Bridge.cmd`** 或运行 `node bridge\index.mjs`（需 Node.js 24，零第三方 npm 依赖；交互式终端未设 `STCA_PAIR_TOKEN` 时会在启动时打印一次性配对凭据）。

### 运行全套自动化测试

```powershell
npm test
# 若需同时运行真实 dsh 0.3.x（如 0.3.0-rc.4）集成测试（独立实例 + 进程内插件），请设置 STCA_DSH_DESKTOP_EXE 或 STCA_DSH_PACKAGE
```

## 在 Windows 上运行 P0 基线验证

1. 克隆本仓库或将压缩包完整解压到可写目录。在当前登录用户的桌面运行，建议使用 Node.js 24。无需在此项目运行 `npm install`。
2. 双击 **`P0-Windows.cmd`**。脚本用合成卡测试 ECC，随后通过本机回环接口要求资源管理器打开刚生成的角色仓库。它还会检查本机酒馆、dsh 和隔离会话。测试不会导入或改写你的角色、聊天或酒馆配置。
3. 目标窗口应直接显示 `P0 星图馆` 下的 `_metadata.yaml`、`description.md` 和 `message` 等内容。打开 `description.md` 应看见“守馆人每逢周五闭馆。”。记下终端显示的完整任务 ID。下次双击 **`Open-Repository.cmd`** 并粘贴该 ID，可再次打开同一份本机仓库，无需常驻服务。

每次完整验证会新建两个同名的合成测试任务，保存在 `%USERPROFILE%\charactercards\stConnectAgent\jobs\`，不会覆盖旧目录。脚本在解压目录写入带时间戳的 `P0-*.json` 报告。报告含本机测试结果及可能带路径的诊断，分享前可以检查内容。

**如果只想验证 Windows 资源管理器**，可在解压目录运行以下 PowerShell 命令。它打开随包附带的真实 ECC 合成样本，无需启动 ST、dsh 或安装 ECC。完整验证在找不到 ECC 时也会用这个样本继续测试打开操作，并单独标记 ECC 失败。随包样本位于安装目录下的 `probes\windows\sample\jobs`，不属于本机新建的任务列表。

```powershell
node .\probes\windows\run.mjs --sample-only --open
```

### 自定义本机路径

完整验证支持自动发现 `.npmrc` `prefix`、`PATH` 与常规 npm 安装位置上的 ECC fork（`https://github.com/KelliCelia56/elegant-character-card.git`）。若本机全局 `@deepseek-ai/dsh` 为旧版（如 `0.1.0-rc.6`），可通过 `P0_DSH_DESKTOP_EXE` 指定桌面端 `DeepSeek Harness.exe` 来以 `ELECTRON_RUN_AS_NODE=1` 运行其内置的 `0.3.0-rc.2` 隔离实例。按实际情况设置以下变量后从同一 PowerShell 窗口启动脚本：

```powershell
$env:STCA_JOBS_ROOT = 'D:\charactercards\stConnectAgent\jobs'
# 未注册到全局路径时再显式指定 ECC_CLI_JS
# $env:ECC_CLI_JS = 'C:\Tools\elegant-character-card\dist\cli\index.js'
$env:P0_ECC_SKILL = 'D:\charactercards\.agents\skills\ecc-cli'
$env:P0_DSH_DESKTOP_EXE = 'D:\DeepSeek Harness\DeepSeek Harness.exe'
.\P0-Windows.cmd
```

`STCA_JOBS_ROOT` 指向包含一批任务的 `jobs` 目录。只有当前终端设置了变量时，重新打开仓库也要从该终端运行 `.\Open-Repository.cmd`。若未单独指定技能，总入口会在 `jobs` 上两级目录下查找 `.agents\skills\ecc-cli\SKILL.md`。缺少技能时仍可检查基础会话，会明确跳过跨组件验证。

### 如何读报告

- `explorer-routing` 表示本机 HTTP 请求能否通过授权并定位到正确目录。`launch-requested` 只说明系统收到了打开请求。另一个检查 `explorer-window` 使用 Windows Shell 查询是否存在路径匹配的窗口。无法确认时记录 `needs-visual-check`，请查看实际窗口。不会记录其他窗口的名称或路径。
- `st-static-and-isolated` 读取酒馆公开资源，用经过摘要校验的函数在内存中测试。当前匹配 ST 1.19.1 和酒馆助手 4.13.0。其他版本触发复核，不能据此断言插件不兼容。浏览器交互和真实写入列为未测。
- `dsh-live-connection-only` 只检查现有 3080。匿名 401 表示需要认证。仅在已设置本机环境变量 `P0_DSH_TOKEN` 时验证 `/connect`，不读取已有会话。请勿将令牌写进脚本或发送给他人。
- `dsh-native` 在随机本机端口启动独立 dsh，临时目录和本地模拟模型与用户配置分开。具备 ECC 和技能时，再做技能读取、两轮开场白改稿、取消、文件差异和 ECC 重建验证。默认不启用测试存储。
- `FAIL` 表示探针失败，`PARTIAL` 表示只有部分证据。重点查看每一项的范围和诊断。即使所有脚本按预期执行，也还需要正式扩展的浏览器验收。

## 已取得的验证结果

已完成 Windows 11（Node.js 24.15.0 + 桌面端内置 `dsh 0.3.0-rc.2`）与 Android / Termux（Node.js 24.23.0 + 独立 `dsh web 0.3.0-rc.2`）双端 P0 验证：

| 验证 | 已取得的证据 | 边界或风险 |
| --- | --- | --- |
| [资源管理器](./probes/explorer/README.md)及 [ECC 启动器](./probes/ecc/README.md) | 17 项自动测试通过。Windows `.npmrc`/`PATH` 自动发现、`--open` 与 `--open --direct`、`LocationURL` 校验和多来源白名单均已验证 | Windows 11 部分场景 `Shell.Application` 返回 `needs-visual-check`；Android MT 管理器未声明标准目录 Intent，直达支持 `documentsui`/Material Files |
| [ECC 拆包与重建](./probes/ecc/result.json) | 双端均通过 17 次 CLI 调用（15 成功、2 预期拒绝），Windows 含中文/空格/`&` 路径及随包正斜杠 `_metadata.yaml` 均通过 | 无改动对比须区分有意修复（`extensions.world`）、V2 字段丢失（`group_only_greetings`、`p0_extra`）及预期归一化，不能直接整卡替换 |
| [酒馆分支](./probes/st/README.md) | 双端 ST `1.19.1`（`82b64a45c`）与酒馆助手 `4.13.0` 哈希一致；Windows 实测 12 组函数通过静态与分支隔离验证 | 仅向模型提交筛选过的消息字段。保存需回读确认；单字段纯文本优先评估 `edit-attribute`；真实浏览器写入与生成待测 |
| [dsh 和 ECC 联调](./probes/dsh/README.md) | Windows 桌面端内置 `0.3.0-rc.2`（含 `pwsh` Windows ACL 沙箱与 `permissionPresets/set` RPC）及 Android `u:r:ksu:s0` 原生存储均通过 `--with-ecc`；Android `3080` `/connect` 通过 | Windows 桌面端默认不暴露启动 token（须经启动器捕获 stdout 或自托管实例），当前桌面端 `3080` 认证与浏览器真实联调待测 |

P0 的测试卡不会交给远程模型。正式使用时，仍需在发送前预览所选聊天及卡片内容。
