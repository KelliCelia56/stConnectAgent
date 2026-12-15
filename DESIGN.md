# stConnectAgent 设计方案

2026-12-15 · P0 双端基础验证已完成，尚未安装酒馆扩展

**首要部署环境为 Windows 本机。** SillyTavern、dsh、ECC 和桥接服务运行在同一台电脑上。用户点击「在资源管理器中打开」时，在这台电脑上直接打开对应的 ECC 角色目录。Android / Termux 保留为另一种本机部署方式。查看 [P0 验证记录和 Windows 入口](./README.md)。

在 SillyTavern 游玩过程中，从**魔法棒 → 改卡 Agent** 打开独立的改卡对话。Agent 根据选定的聊天内容和 ECC 仓库定位问题、修改草稿。用户可以继续追改、仅应用到此聊天、保存角色卡或撤销。改卡指令、工具日志和讨论不进入剧情记录。

## 1. 入口与操作流程

### 魔法棒菜单

在酒馆现有的魔法棒菜单中注册一项「改卡 Agent」，不在输入框旁新增按钮。针对 ST 1.19.1，等魔法棒菜单初始化后，在 `#extensionsMenu` 中挂载带唯一 ID 的菜单项，沿用酒馆样式。重复初始化时只保留一项，停用时卸载菜单项及监听器。

点击后打开可收起的面板，手机上可全屏查看。顶部显示当前角色、聊天名、上下文截止楼层、任务状态和可复制的任务 ID。面板提供「对话」「改动」「仓库」「历史任务」四个页面。收起不取消任务，再次打开时恢复当前聊天的任务。没有选中角色时仍能查看历史任务和仓库。

### 一次改卡示例

> 她刚跟我坦白了身份，下一轮又把我当陌生人。帮我找出原因，保留她对其他人的戒心。

1. 用户选择「不附聊天」「最近 20 条可见消息」或「指定楼层」，提交前可预览、删减。20 条是建议初值。
2. Agent 先定位矛盾。例如角色描述写着“永不信任任何人”，世界书也重复了该约束，最近剧情却只改变了她和玩家的关系。按字段、条目编号和消息楼层列出依据，缺少证据时标为推测。
3. 面板分别展示两项建议。**仅此聊天**记住“已经向玩家坦白”，**保存到角色卡**将绝对约束改为“默认戒备，可随剧情建立信任”。新开的独立聊天不应继承这次坦白。若真正控制行为的是存档变量，提示需要单独处理，首版不代改。
4. 用户可以追问“再含蓄一点”，在同一草稿上迭代。「改动」按字段展示原文、改文、理由、影响范围和检查结果。用户可以只看分析、应用聊天补充、保存角色卡、导出文件或丢弃草稿。
5. 应用后保留当前聊天和旧消息。切换角色、手动编辑卡片或刷新页面时，保留草稿，禁止将旧任务自动套用到新目标。

## 2. 作用范围与保存方式

### 仅此聊天（新分支继承）

“仅此聊天”持久保存在这份聊天中，刷新页面、退出后重进仍有效。**分支在创建时复制来源聊天当时已应用的设置，此后各自独立。** 复制时点按分支实际创建时间判断，与选择在哪一楼分叉无关。未应用的草稿不参与继承。

| 操作顺序 | 应有结果 |
| --- | --- |
| 主聊天 A 尚未修改，先从 A 创建 B | A、B 都没有补充规则 |
| 在 A 应用规则 v1 | A 使用 v1，B 保持原状 |
| 从 A 的较早楼层新建 C | C 继承 v1，即使所选楼层早于修改 |
| A 改为 v2，再从 A 创建 D | A 和 D 使用 v2，C 保留 v1，B 仍无补充 |
| C 改为 v3，再从 C 创建 E | C 和 E 使用 v3，A、B、D 均不变 |
| A 撤销或关闭补充规则 | 只改变 A，已有分支均不变。之后新建分支继承 A 当时的状态 |
| 同一角色另开独立聊天 | 从角色卡的基础设定开始，不继承 A 的聊天补充 |

**实现依据。** 本机 ST 1.19.1 的 `createBranch` 为新聊天分配独立的 `integrity`，并将新元数据交给 `saveChat`。保存时会合并来源聊天的 `chat_metadata`，消息则按所选楼层截取。可利用酒馆原生保存机制复制本扩展的数据，无需遍历、修改之前的分支。

- 在 `chatMetadata.stConnectAgent` 下保存独立、可序列化的快照，包含格式版本、当前修订号、启用状态和规则正文。每次应用生成新快照，调用 `saveMetadata()` 后回读服务端的聊天身份、修订号和快照。该函数可能吞掉写入错误，不能只检查内存值或 Promise 是否完成。保存完成才提示“已应用”。只记录已应用的内容，不写入任务 ID、dsh 会话、密钥或本地路径。
- 快照本身足够恢复规则，不能只存指向父聊天最新状态的引用。切换聊天时先撤销旧注入，再重新获取当前元数据，按快照启用规则。无快照即无补充，禁止从父聊天动态补取。分支修改、关闭和撤销只写自身。撤销记录按聊天隔离。
- 分支不接管来源聊天的运行中任务或草稿。需要继续编辑时从分支自己的快照新建任务。删除本地仓库或清理任务历史不应破坏已保存的聊天补充。
- 首版用 `injectPrompts` 实现文本补充，面板展示实际注入内容。补充规则不能保证覆盖矛盾的硬规则，也不能替代 MVU 存档迁移。对无法局部生效的改动，提示更换保存方式。

### 保存到角色卡

永久修改和另存为新卡共用**一次编辑、校验、差异预览和候选版本**。不用重新调用 Agent。点击「保存到角色卡」后选择写入目标，确认页显示原卡、目标卡和影响范围。

| 保存目标 | 提交动作 | 对现有聊天的影响 |
| --- | --- | --- |
| 更新原卡 | 备份受影响字段，按原头像文件名定位并写回，保留原卡身份 | 所有使用该原卡的聊天和已有分支后续生成都可能受影响，历史消息不改写。可撤销本次字段修改 |
| 另存为新卡 | 允许填写新卡名，由同一候选版本构建并作为独立角色导入，验证获得全新头像文件名 | 原卡、原聊天和分支不变。默认留在原聊天，不自动迁移存档，可选择打开新卡 |
| 导出文件 | 从同一候选版本导出 PNG 或 JSON，不导入酒馆 | 不改变酒馆中的任何卡片或聊天 |

“已有分支不受影响”适用于**仅此聊天**的修改。更新原卡会改变共享的基础设定。需要保留旧卡行为时选「另存为新卡」。写入原卡和另存新卡时，默认不把当前剧情、聊天补充和存档数据写入卡片。修改开场白主要影响新开局，首版不重写当前聊天的第 0 楼。

## 3. 本机环境与技术选型

以下版本来自 Windows 本机与 Android / Termux 双端实测环境。P0 仅使用合成卡、合成聊天和本地模拟模型，未读取私人角色或会话，未调用远程模型。

| 组件 | 双端实测依据 | 建议职责 |
| --- | --- | --- |
| SillyTavern 1.19.1，`82b64a45c`，端口 8000 | Windows 与 Termux `/version`、`/script.js`、`/scripts/st-context.js` 和 `/scripts/events.js` 哈希一致；两端 `enableServerPlugins: false`；Windows `UpdateAndStart.bat` 启动前执行 `git pull --rebase --autostash` | 标准 UI 扩展读取上下文、导出卡片，展示差异并在用户确认后回写 |
| 酒馆助手 4.13.0 | 两端 `JS-Slash-Runner/manifest.json` 与 `dist/index.js` SHA-256 一致且均已启用 | 读取消息、角色和世界书绑定，提供聊天提示词注入及部分编辑接口；被禁用时须降级至原生 ST API |
| ECC fork（`https://github.com/KelliCelia56/elegant-character-card.git`） | Windows（Node `24.15.0`，`npm link` 全局注册在 `.npmrc` 自定义前缀）与 Termux（Node `24.23.0`）的 `dist/cli/index.js` 哈希一致；包版本 `0.1.9`，`--version` 输出 `0.1.0` | 桥接服务仅监听回环地址，负责工作区、ECC、任务记录、校验、差异计算和资源管理器定位 |
| dsh `0.3.0-rc.2` | Windows 桌面端（Electron `44.11.5`，Node `24.22.3`）内置 `0.3.0-rc.2`（全局 npm 缺失或为旧版 `0.1.0-rc.6` 时可复用桌面端内置包）；Termux 运行独立 `dsh web 0.3.0-rc.2`（`u:r:ksu:s0`）。`dsh-client-connection` 实施来源信任边界，拒绝跨站浏览器直连 | 执行多轮改稿、技能选择与可选搜索，通过本机桥接服务以 HTTP RPC 驱动，与酒馆剧情生成模型分开 |

```text
同机推荐（零第二实例）：
SillyTavern UI 扩展  ⇄  127.0.0.1:17381 (dsh-plugin 进程内桥接)  ⇄  宿主 dsh Cordis 服务

跨机 / SSH 场景（可选 ST Server Plugin）：
SillyTavern UI 扩展  ⇄  ST Server Plugin (/api/plugins/st-connect-agent)  ⇄  ssh -N -L  ⇄  DSH 插件 (127.0.0.1:17381)

无插件回退：
SillyTavern UI 扩展  ⇄  独立 Node.js 桥接 (bridge/index.mjs)  ⇄  dsh（Mode A/B/C）
```

Windows 优先推荐在已有 DSH 进程内加载 `dsh-plugin`（标准 `dsh.bundle`）：无需另起第二个 `dsh` 实例或捕获桌面端 stdout token，且会话直接出现在当前 DSH 侧边栏；插件仍只监听 `127.0.0.1:17381`，在进程内强制 `agentPreset: 'standard'` 与 `permissionPresets` 降级，并负责 ECC 仓库与 Explorer 定位。跨机部署时由可选 ST Server Plugin 托管受限 `ssh -N -L` 端口转发与同源反代（`enableServerPlugins: true`）。独立桥接服务保留作为无需修改 DSH 配置时的回退方案。打开仓库时，扩展只提交任务 ID，桥接层不代管酒馆账号，也不直接改酒馆数据目录。

P1 联调须核实共存插件影响：两端 SillyTavern 常驻第三方扩展（如 `LittleWhiteBox`、`ST-Prompt-Template`、`cocktail` 等），两端 dsh 也安装了 `dsh-easyrewrite`、`dsh-preset-enhance`、`ds-harness-remote` 等插件，建立测试会话前应确认其对默认预设与提示词体积的影响。

## 4. 从快照到应用

### A. 取得当前状态

- 使用 `SillyTavern.getContext()` 获取当前目标。以酒馆用户范围、角色头像文件名、聊天 ID 绑定任务，额外记录聊天的 `integrity`（如有）、聊天补充修订号、卡片内容摘要和已选消息摘要。显示名可能重复，`characterId` 只是数组下标。群聊和未选择角色时，首版禁用写回。
- 在酒馆端通过已登录的 `POST /api/characters/export` 获取 PNG。若编辑器有未保存的更改，先提示保存或重取快照。导出接口会过滤部分私有字段，另存回写所需的原始字段和绑定关系作为撤销依据。
- 使用 `getChatMessages` 读取所选的可见消息和当前选中的回复版本。只提取 `message_id`、`name`、`role`、`message` 四个字段。已验证 `include_swipes: false` 仍可能返回候选回复、变量或推理数据，禁止透传整条消息对象。上下文过长时先显示裁剪范围。
- 分开记录卡内 `character_book`、角色主书和附加书、聊天绑定书。用 `getCharWorldbookNames`、`getChatWorldbookName` 查询关联，必要时按需读条目。仅凭绑定不能断定某条目在上轮实际触发。全局书和共享书默认只读。若酒馆助手未安装或被禁用，扩展应降级为原生 `SillyTavern.getContext()` + `/api/characters/*` + 原生提示词注入接口，并屏蔽依赖助手的扩展字段写回。
- 由于 ST 启动脚本（如 `UpdateAndStart.bat`）可能自动 `git pull` 更新酒馆，扩展启动时应校验 ST 与酒馆助手关键接口特征，不匹配时降级只读预览。

### B. 任务 ID 与仓库浏览

每次新建任务，桥接服务先分配唯一的 `jobId`，再启动 ECC。任务 ID 在追改、断线重连、失败重试和服务重启后保持不变，与酒馆聊天 ID、dsh 的 `sessionId` 分开管理。新任务分配新 ID。

- 在面板顶部、任务详情、历史任务列表和错误提示旁提供「复制任务 ID」。即使界面缩写，复制内容也必须是完整的纯文本 ID，不含标签、链接或空格。成功显示反馈，剪贴板不可用时展示可全选和长按复制的完整 ID。
- 历史任务支持粘贴完整 ID 定位任务、查看状态和打开仓库。凭 ID 查看仍需校验当前用户权限。追改和重新应用还需核对原卡及原聊天。
- 仓库保存在用户可见的本机目录。Windows 默认使用 `%USERPROFILE%\charactercards\stConnectAgent\jobs`，可用 `STCA_JOBS_ROOT` 指向实际工作区（例如自定义盘符目录）。Android 逻辑共享路径为 `/storage/emulated/0/charactercards/stConnectAgent/jobs`；由于脱离 Termux 的 `u:r:ksu:s0` daemon 无权直读 FUSE `/storage/emulated/0`，实际常经 bind mount 挂载至 `~/sdcard/charactercards/...`，桥接服务通过 `STCA_ANDROID_STORAGE_ROOT` 维护“daemon 路径 ↔ 逻辑共享路径”的双向映射。服务在每个任务的独立空目录运行 `ecc repo`，记录 ECC 实际生成的目录名，即使角色同名也不会合并或覆盖。

```text
%USERPROFILE%\charactercards\stConnectAgent\jobs\
└── <jobId>/
    └── <ECC 生成的角色目录>/
        ├── _metadata.yaml
        ├── character.png
        ├── message/
        ├── world_book/
        ├── extensions/
        └── docs/
```

页面提供「在资源管理器中打开」和「在扩展中查看」两个入口，指向同一份实际仓库。另有「复制仓库路径」。

| 入口 | 用户体验 | 实现约束 |
| --- | --- | --- |
| Windows 资源管理器（主要场景） | 直接进入含 `_metadata.yaml` 的角色目录，能立即查看 `description.md` 和 `message` 等文件 | 本机桥接服务核对任务和根目录，使用独立参数启动 `%SystemRoot%\explorer.exe`。支持空格、中文、同名卡。`Shell.Application` 窗口校验需兼容 `LocationURL` 与大小写归一；部分 Windows 11 标签页场景仍需目视确认 |
| Android 文件管理器 | 定位到本任务的角色目录（或引导直达/复制路径） | 实测仅 `com.google.android.documentsui` 与 Material Files (`me.zhanghai.android.files`) 声明 `vnd.android.document/directory`，可通过 `STCA_ANDROID_FILE_MANAGER` 指定包名直达；**MT 管理器 (`bin.mt.plus`) 与小米文件管理未声明标准目录 Intent**，不会出现在选择器中，对 MT 场景提供“复制仓库路径”及后续可选的直开 `_metadata.yaml`/显式 `.Main` Intent 适配 |
| 在扩展中查看 | 「仓库」页显示目录树、路径导航、修改标记和刷新按钮。可预览 YAML、Markdown、JSON、脚本文本和底图，切换到对应差异 | 首版只读。按需加载目录和文件，长文本分页。脚本和 HTML 仅显示源码，不执行仓库内容 |

P0 已实现 `POST /v1/explorer/open`，默认使用 `127.0.0.1:17381`。允许配置多个精确的本机酒馆来源（同时覆盖 `http://127.0.0.1:8000` 与 `http://localhost:8000`，拒绝其它来源），正文只有 `jobId`。P0 通过唯一任务子目录和 `_metadata.yaml` 识别仓库，找不到或存在多个候选时停止。P1 还需持久化任务归属和 ECC 实际目录，重新打开时核对两者。操作成功返回 `launch-requested`，仅表示进程已启动。Windows 复测程序另行检查目标窗口。

桥接服务从已授权的任务 ID 解析根目录，仅允许读取该仓库内的相对路径。拒绝绝对路径、越界路径和跳出仓库的符号链接。打开资源管理器的操作只接受任务 ID，不接收任意路径或命令。尚未生成仓库时说明准备进度，任务失败仍可查看已生成的文件。

仓库可在任务结束后继续查看。外部编辑后，刷新时标出变化，应用前再次检查文件摘要。若预览后内容已变化，重新构建、校验并展示差异。清理历史和删除仓库分开操作，删除仓库需明确确认。共享存储中的卡片可能被其他有存储权限的应用读取。原始快照、任务历史和认证材料保存在工作区外的当前用户私有目录。聊天摘录单独传给会话，不写入仓库。

### C. 使用 ECC 拆包和验证

```text
ecc info <导出的PNG>
ecc repo <导出的PNG>
ecc build <仓库> -f json -o <基线名>
              ↓ dsh 编辑草稿
ecc validate <仓库>
ecc lint <仓库>
ecc build <仓库> -f json -o <候选名>
ecc validate <候选名>.json
```

Windows 优先通过 `ECC_CLI_JS` 指定 fork（`https://github.com/KelliCelia56/elegant-character-card.git`）的 `dist/cli/index.js`，由 Node.js 直接执行；未显式设置时，按环境变量、`USERPROFILE/.npmrc` 与 `PATH` 命中目录中的 `node_modules` 自动发现，全程禁用 shell，不调用 `.cmd`/`.ps1` 包装器。也可配置原生 `ECC_BIN`。桥接服务使用固定的可执行文件和参数数组调用 ECC，`-o` 使用不带扩展名的基名。不要先运行 `ecc extract`。需要 PNG 时保留原底图另行构建。独立世界书后续走 `ecc world-book` 子命令。Android 生成的正斜杠 `_metadata.yaml` 已实测可在 Windows 上通过 `lint` / `validate` / `build`。

**先做一次无改动构建。** 以未编辑仓库构建出的 JSON 为基线，与修改后的同格式 JSON 比较，再将差异映射回酒馆原始对象。双阶段对比须区分三类变化：
1. **有意修复与预期归一化**：例如新版本 ECC 在 `extensions.world` 为空时有意填充 `world_book.name`（供酒馆助手/MVU 识别主世界书），以及 `tavernExport.ts` 产生的 `spec`、`create_date`、`contributors`、`avatar: "none"`、`talkativeness`、`fav`、`creatorcomment` 和条目默认字段。
2. **已知无损透传边界**：`other.extensions` 未识别键（如 `cfSortKey`）会透传，但 V2 schema 解析时未声明的 `data.group_only_greetings`、`data.p0_extra` 仍会丢失。
3. **禁止整卡覆盖**：若无改动构建损失有意义信息，标明风险并禁用整卡替换。只改描述等纯文本字段时，从文件提取变更合并到原始对象或走局部更新接口，保持头像、收藏、标签、脚本、未知扩展和无关世界书条目原样不变。此外新版 ECC 已将 `tavern_helper` 脚本拆分为 `extensions/` 下的 YAML 元数据与 JS 内容文件，首版保护必须拦截 `extensions/` 下所有脚本子目录及 `.js` / `.json` / `.yaml` 变更。

### D. 接入 dsh 0.3.0-rc.2、权限控制与技能

#### 1. 三种接入模式与桌面端现状

实测桌面端 `DeepSeek Harness`（`0.3.0-rc.2`）默认以 `--port 0` 启动并通过私有 IPC Cookie 认证，UI 隐藏 `Settings → Remote connection`，日志文件不写 `?token=`，但开启了 `printUrl: true`——启动时会向 **stdout** 输出 `dsh web: http://127.0.0.1:<port>/?token=...`（双击或 `--updated` 启动时 stdout 被丢弃；本机 `Start-DSHDesktopForSSH.ps1` 即通过重定向 stdout 捕获并使用 Windows DPAPI 保存 `desktop-login.json`）。因此设计上按场景提供三种接入模式：

| 接入模式 | 适用场景 | 凭据与运行机制 | 优缺点 |
| --- | --- | --- | --- |
| **A · 桥接自托管 `dsh web`（Windows 默认推荐）** | 桌面端已运行或全局 CLI 为旧版 `0.1.0-rc.6` | 桥接服务以 `ELECTRON_RUN_AS_NODE=1` 拉起桌面端内置 `0.3.0-rc.2`（或升级后的 CLI）监听回环随机端口，仅进程内持有启动 token | **免重启桌面端**，可用 `--patch` 注入专用预设、`customSkillDirs` 与 SQLite 持久化；与桌面端各自管理会话，避免并发写冲突 |
| **B · 启动器捕获桌面端 stdout** | 希望改卡对话同步出现在桌面端窗口 | 由桥接/启动器拉起 `DeepSeek Harness.exe`（可匹配任意 `127.0.0.1:<port>` 回环端口，或配合固定端口如 `3080`），拦截 stdout token 或读取 DPAPI `desktop-login.json` | 共享桌面端模型池与会话列表；若桌面端已在无捕获状态下运行，须先重启才能取到 token |
| **C · 复用独立 `dsh web`（Android 默认）** | Termux 脱壳守护进程或桌面独立 `dsh web` | 复用 `127.0.0.1:3080`，从 `~/.dsh-web-url`（权限 `600`）读取或扫码/粘贴输入 | 与 Termux 现网一致，内存零额外常驻进程；`dsh` 重启后 token 失效需重读 |

#### 2. 插件自维护对话页与 SSH 方案定位

在 SillyTavern 扩展页面内**自行维护改卡对话页**时，直接由**本机桥接服务调用 `dsh` HTTP RPC** 即可，**同机无需绕道 SSH**：
- **HTTP RPC 控制面已完整覆盖单会话调参**：
  - **已于 Windows 实测**：`session/create({ cwd, agentPreset })`（显式指定预设如 `'standard'`，避开手机端 `st-preset` 等用户自定义默认预设）、`permissionPresets/catalog` + `permissionPresets/set({ sessionId, preset })` + `session/projections({ sessionId })`（逐会话切换权限预设并回读核验）、`session/prompt`、`session/wait`、`session/events`、`session/cancel`。
  - **已核对 `0.3.0-rc.2` 源码接口、待联调实测**：`session/selectModel({ sessionId, provider, model, reasoningEffort })`（逐会话切换模型与思考强度，不改全局默认）与 `session/follow`（增量流订阅）。
- **SSH 的定位**：仅作为**跨机部署**（例如手机浏览器操作 PC 端 `dsh`）的可选加密传输隧道。本机 `DSH-Go-SSH` 配置的是受限回环端口转发（`permitopen="127.0.0.1:3080"`），禁用 shell 且 `sshd` 默认停止；若改走 SSH exec 调用 `dsh-sdk-jsonrpc-server`（stdio），不仅无法附着已运行桌面端的内存会话，该协议在 `0.3.0-rc.2` 中也缺少 `agentPreset` 指定、`session/selectModel` 与 `session/cancel`，因此不作为同机首选方案。

#### 3. 会话认证、权限强制降级与平台运行态

- **认证与连接生命周期**：`GET /connect?token=...&interactions=none` 换取签名 `dsh-auth-*` Cookie。`apiPeers` 仅存服务端内存（`dsh` 重启或重载即清空）；若升级 `/api/remote.mux` WebSocket，每个 API Peer 仅限 1 条（重复返回 `409`），且断开时**同步撤销**该 Cookie。桥接层不依赖长连 mux 保活 Cookie，或断连后自动重新 `/connect` 并以 `afterSeq` 续传 `session/events`。令牌与 Cookie 仅由桥接进程管理，不发给酒馆，不写入日志。
- **强制权限降级（P0 安全前提）**：实测 Windows 与手机端用户的 `cordis.patch.yml` 均将 `permission.defaultPreset` 设为 `danger-full-access`（`approval: never`），而 `session/create` 不含权限字段。桥接服务必须在**创建会话后、首次 `session/prompt` 前**强制调用 `permissionPresets/set` 将该会话设为 `workspace-write`（或只读分析时设为 `read-only`），并调用 `session/projections` 确认 `values.permissions.currentValue` 生效后才允许继续。
- **行为核验**：以 `afterSeq` 拉取增量输出，`timeout` 继续等待，`input-required` 提示用户。`idle` 后必须再核对本轮 `turn/end` 的 `reason.kind === 'completed'`、实际文件差异和 ECC 校验结果，绝不自动批准权限请求。同一草稿追改复用会话，换卡、换聊天或新任务新建会话；取消后保留草稿，禁止自动应用。
- **Skills 完整挂载与隔离**：Windows 工作区技能位于自定义目录（如 `D:\charactercards\.agents\skills\`），Termux 位于共享存储 `.agents/skills/`。注意 `dsh-skill-filesystem` 会向上查找最近 `.git` 祖先目录作为 `projectRoot`，且很多技能依赖 `references/`、`scripts/`、`assets/` 子目录。桥接层不可只复制单个 `SKILL.md`，应通过 `customSkillDirs` 挂载白名单完整技能目录，或按任务复制完整技能文件夹；默认排除 `cfbed-file-hosting`（外传托管）与不含 `SKILL.md` 的目录，并在任务目录放置独立 `AGENTS.md`（或隔断 `.git` 祖先发现）防止上级工作区规则误触发。
- **Windows 与 Android 隔离/运行差异**：
  - **Windows**：实测 `dsh-sandbox-windows-acl` 对 `pwsh` 生效（`local output marker verified`）且 JSONL 原生 `link()` 正常。但 `WRITE_RESTRICTED` **仅限制写入与删除，不限制读取**（且会为工作区添加 `workspaceWriteSid` ACE），因此读取隔离与脱敏仍由桥接层控制上下文投喂；对 `dsh-api-workspace-files` 的只读能力也须经路径白名单收敛后暴露给前端。
  - **Android / Termux**：从 Termux App 进程启动处于 `u:r:untrusted_app_27` 域会被拒绝 `link()`（`EACCES`），而在脱壳守护进程 `u:r:ksu:s0` 域下原生 `link()` 与 `--with-ecc` 实测可直接通过，且 `0.3.0-rc.2` 已提供 `@deepseek-ai/dsh-session-persistence-sqlite`（配合 Termux `node:sqlite`）。另须注意 Termux 环境依赖 `repatch.cjs`（`flock` 降级无锁）、回环请求清除代理（`no_proxy=127.0.0.1,localhost`）、禁止与 root 模式混用导致文件属主变 `root:root`，以及后台切出后 ST/本地服务可能被 HyperOS `do_freezer_trap` 冻结，前端应提示断连恢复。

### E. 预览、应用与撤销

1. 服务独立读取真实文件差异与构建结果，生成按字段和条目展示的补丁。首版只开放描述等已验证的纯文本，拒绝越界路径、脚本（含 `extensions/` 下已拆分的 YAML/JS/JSON）、可执行宏和未授权字段。警告可查看，校验错误阻止应用。
2. 确认前重新读取目标及其版本。换卡、换聊天时挂起，手动改过目标字段时显示冲突。仅新增聊天时提示上下文变旧，可按原快照继续或让 Agent 补读。生成过程中可以准备草稿，写回等生成结束再核对。
3. 选择「仅此聊天」时，按第 2 节保存快照、注册和清理提示词。更新原卡时，单字段纯文本（如 `description`）优先评估 ST 原生 `POST /api/characters/edit-attribute`（仅传 `avatar_url`、`ch_name`、`field`、`value`，不提交 `extensions.tavern_helper`，规避酒馆助手 `forceReload()`）；复杂多字段写回才使用酒馆助手修改接口并在开放前用测试卡检查渲染与脚本状态。
4. 另存为新卡时，调用酒馆新增角色的导入流程，省略用于覆盖的 `preserved_name`。核对返回的角色文件名、角色列表和原卡摘要。重名时使用独立文件名，导入中断先检查是否已经创建，避免重复导入。若要修改共享世界书，先复制再绑定到新卡，避免写回原书。
5. 写后重新读取，核对目标字段、非目标字段和当前聊天。请求中断时先核对实际状态再决定是否重试。撤销时检查当前值仍等于上次写入值，只恢复该次变更。跨角色卡和世界书的修改需要分别备份、逐项验证和失败恢复。

## 5. 首版范围和验收顺序

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| 0 · 验证接入 | 合成测试卡、ECC、dsh 0.3.0-rc.2、Windows/Android 探针与权限 RPC 验证 | 基础双端验证已完成（ECC 拆包重建与差异边界、Windows 资源管理器定位、Windows 桌面端内置 dsh 隔离联调与 permissionPresets/set、Android u:r:ksu:s0 原生存储与 3080 /connect、ST 1.19.1 静态/分支隔离）；待浏览器实机验收与桌面端实机认证联调 |
| 1 · 单聊改卡 | 魔法棒入口、上下文选择、对话与差异、任务 ID、仓库浏览、聊天补充、原卡更新、新卡另存及撤销 | 通过下列首版验收用例 |
| 2 · 扩展创作 | 开场白、独立文件导出、按需联网、角色专属世界书条目 | 显示来源和生效范围，验证当前绑定书与导出卡内容的关系 |
| 3 · 复杂卡 | 正则、脚本、MVU 存档迁移、群聊选角 | 分开审查代码和数据，备份存档并用真实测试聊天检查回滚 |

### 首版验收用例

- **魔法棒**　重载、停用再启用后，菜单中只有一个「改卡 Agent」。输入栏没有额外按钮。收起、重开面板能恢复任务。
- **聊天分支**　按第 2 节 A 至 E 的顺序创建并重开各聊天，在实际生成提示词中验证规则内容和注入次数。覆盖从旧楼层分叉、分支再分叉、撤销、独立新聊天和清理本地任务，确保不串用规则。
- **两个保存目标**　用同一份候选改稿分别测试更新原卡和另存为新卡。前者保留角色身份并能撤销，后者新增独立角色。验证同名卡、旧聊天、旧分支和共享书的影响范围。
- **仓库**　Windows 资源管理器和扩展页打开同一个实际目录，验证任务 ID、中文与空格、同名卡和重启后再次打开。另测 Android 目录处理。外部改动后扩展可刷新，旧预览无法直接提交。对不支持目录直达的设备另测路径复制和手动定位。
- **任务 ID**　运行中、失败后和重连后都能复制完整 ID，并从历史任务定位同一条记录。禁用剪贴板写入时仍可手动复制。

桥接服务仅允许预期酒馆来源，配合本地配对凭据、请求大小限制、固定任务路径和临时缓存清理。卡片、剧情和网页都作为待分析材料处理，不能据此扩大工具权限。即便两个服务都在本机，dsh 配置的远程模型仍可能收到所读卡片和聊天内容，提交前要明示。本地任务清理和 dsh 会话留存分别管理。

## 参考资料

- [酒馆助手向其他扩展提供接口](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/基本用法/开发其他插件时使用.html) 与 [SillyTavern UI 扩展指南](https://sillytavern.wiki/for-contributors/writing-extensions/)。
- [获取角色卡](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/功能详情/角色卡/获取角色卡.html)、[修改角色卡](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/功能详情/角色卡/修改角色卡.html)、[获取消息](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/功能详情/楼层消息/获取消息.html)、[世界书绑定](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/功能详情/世界书/获取世界书.html) 与 [提示词注入](https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/功能详情/注入提示词.html)。
- SillyTavern 1.19.1 的[魔法棒菜单](https://github.com/SillyTavern/SillyTavern/blob/1.19.1/public/scripts/templates/wandMenu.html)、[创建聊天分支](https://github.com/SillyTavern/SillyTavern/blob/1.19.1/public/scripts/bookmarks.js)和[保存聊天](https://github.com/SillyTavern/SillyTavern/blob/1.19.1/public/script.js)实现。
- Android [通过系统文件选择器访问文档和目录](https://developer.android.com/training/data-storage/shared/documents-files)说明了初始目录的指定方式，具体文件管理器能否直接打开目标目录需要实机验证。
- [SillyTavern 1.19.1 角色接口源码](https://github.com/SillyTavern/SillyTavern/blob/1.19.1/src/endpoints/characters.js) 的角色保存和导出逻辑。
- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 与 [deepseek-harness-for-codex](https://github.com/Seann0824/deepseek-harness-for-codex)。参考后者的可见任务、复用会话、取消与独立验收设计。其 README 默认依赖版本为 `0.1.0-rc.6`，接口以本机版本为准。
- 本机 `ecc-cli/SKILL.md`、`tavern-card-builder/SKILL.md`、`sillytavern-extension-dev/SKILL.md`、`sillytavern-api-reference/SKILL.md`，以及本机 dsh 安装包的 `docs/subsystems/skills.zh.md`、`dsh-host-authentication-token/src/browser-auth.ts`、`dsh-api-session-controller/src/types.ts`、`dsh-sandbox-local/src/index.ts`。
