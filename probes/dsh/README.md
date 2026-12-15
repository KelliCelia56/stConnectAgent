# P0 · dsh 协议、技能与文件权限

在项目根目录用 Node.js 24 运行。`--live` 使用 Node 内置模块，找不到本地 dsh 安装包时仍可检查现有服务。运行独立实例要求 `0.3.0` 及以上版本的 `@deepseek-ai/dsh`（若全局 npm 为旧版，可通过 `P0_DSH_DESKTOP_EXE` 复用 Windows 桌面端内置包）。

## Windows PowerShell

```powershell
node .\probes\dsh\probe.mjs --live

# 方式 A：复用桌面端内置 dsh 0.3.0-rc.2（推荐，当全局 npm 为旧版时）
$env:P0_DSH_DESKTOP_EXE = 'D:\DeepSeek Harness\DeepSeek Harness.exe'
$env:P0_ECC_SKILL = 'D:\charactercards\.agents\skills\ecc-cli'
$env:ELECTRON_RUN_AS_NODE = '1'
& $env:P0_DSH_DESKTOP_EXE .\probes\dsh\probe.mjs --with-ecc

# 方式 B：通过总入口自动切换桌面端内置运行时（无需手动设 ELECTRON_RUN_AS_NODE）
$env:P0_DSH_DESKTOP_EXE = 'D:\DeepSeek Harness\DeepSeek Harness.exe'
$env:P0_ECC_SKILL = 'D:\charactercards\.agents\skills\ecc-cli'
node .\probes\windows\run.mjs --open
```

自动查找会结合 `P0_DSH_PACKAGE`、Electron 内置资源目录、`npm_config_prefix` / `NPM_CONFIG_PREFIX`、`.npmrc` `prefix`、`%APPDATA%\npm`、`PATH` 中含 `dsh.cmd` 的目录、Node 目录及 Termux 的 `$PREFIX/lib/node_modules/@deepseek-ai/dsh`，并优先选择 `>=0.3.0` 版本（若仅找到旧版则快速失败提示）。`P0_ECC_SKILL` 指向目录时，探针会递归复制整个技能目录（包含 `references/` 等附件）。

## 检查模式

| 命令 | 验证内容 | 双端实测结果 |
| --- | --- | --- |
| `node probes/dsh/probe.mjs --live` | 只检查现有 `127.0.0.1:3080` 的匿名访问。若显式提供了环境变量 `P0_DSH_TOKEN`，再走一次 `/connect`，不创建任务 | Windows 匿名 HTTP 401（无用户 token 跳过 `/connect`）；Android 匿名 401 + 实测 `/connect` 通过 |
| `node probes/dsh/probe.mjs` | 用 `>=0.3.0` 安装包在临时目录运行原生 Web 实例，模型由本机固定响应代替 | Windows 桌面端 `0.3.0-rc.2` 原生存储直接通过；Android `u:r:ksu:s0` 原生存储直接通过（仅 Termux App 进程内受限于 `EACCES` 才需 `--test-storage`） |
| `node probes/dsh/probe.mjs --with-ecc` | 在随包合成仓库的临时副本上运行真实 dsh 写入、追改和中止，再用真实 ECC 校验与重建 | Windows（`pwsh` Windows ACL 沙箱 `local output marker verified`）与 Android `u:r:ksu:s0`（无沙箱拒绝 bash）均通过 |

## 结果解释

- 临时实例调用真实 `GET /connect`，通过独立 Cookie 发出 HTTP RPC。实际测过 `session/create`、`skills/list`、`session/prompt`、`session/wait`、`session/events` 和 `session/cancel`。请求及响应格式可参见 [client.mjs](./client.mjs)。
- 在本机，任务目录下的 `.agents/skills` 包含一个合成技能和从指定共享目录复制的 `ecc-cli/SKILL.md`。dsh 的技能工具成功读取两份正文。本项验证的是按任务准备技能副本。跨组件模式同样由探针单独启动 ECC。
- 本地模型按固定顺序要求 dsh 用 `write` 创建 `message/0.md`，然后在同一会话用 `edit` 追改。脚本逐次检查实际文件内容及 `afterSeq` 增量输出。它验证的是工具和协议行为，不评估模型的自主决策或文案质量。
- 同一进程中，在测试目录内向工作区外的兄弟路径写入被 `workspace-write` 拒绝。无副作用的 shell 命令也被拒绝，原因是本机没有可用的 dsh 命令沙箱。建议由受控桥接服务执行 ECC，Agent 只使用限定的文件工具。这里没有验证读取隔离，也不应据此开放整个设备的文件访问。
- 第四轮暂停本地模型回复，实测 `wait` 超时后调用 `cancel`，模型 HTTP 连接随之关闭，最终事件为 `turn/end` 的 `aborted`。
- 本机还另外验证了 `permissionPresets/catalog`、`permissionPresets/set` 与 `session/projections` RPC，确认在默认 `danger-full-access` 下可将单会话切换并锁定为 `workspace-write`。
- `wait.reason === "idle"` 只能说明会话空闲。原 Termux 进程测试日志写入失败时同样返回了 `idle`。桥接服务还要核对本轮 `turn/end` 的 `reason.kind === "completed"`、实际文件差异和 ECC 校验结果。

## dsh → ECC

`--with-ecc` 要求真实的 `ecc-cli/SKILL.md`，可通过 `P0_ECC_SKILL` 提供。ECC 使用[共享启动器](../ecc/launcher.mjs)定位本机安装，Windows 如需指定 fork，可将 `ECC_CLI_JS` 设为其 `dist/cli/index.js` 的绝对路径。可与 `--test-storage` 组合验证临时测试存储。

脚本从 `probes/windows/sample/jobs` 发现唯一随包合成仓库并复制到临时任务目录。真实 dsh 读取技能并对副本的 `message/0.md` 执行 `write` 和 `edit`。每一轮及中止后，探针都核对文件树与内容。ECC 从仓库上一级执行基线和候选的 `lint`、`validate`、`build -f json`，并校验两个导出的 JSON。忽略每次构建生成的 `create_date` 后，整个 JSON 的差异只允许出现在 `first_mes` 和 `data.first_mes`，二者都须对应追改后的开场白。最后核对随包源仓库的文件树和内容。

随包样本的 `_metadata.yaml` 使用正斜杠记录相对于任务目录的路径。Android 实测可直接构建。Windows 对这些元数据路径的兼容性仍待实测，探针按原样复制，路径解析失败时会显示 ECC 的校验或构建错误。

## 隔离和限制

脚本只在临时目录写合成材料，子进程使用单独环境、假密钥和回环地址的 [Messages 测试服务](./fixture.mjs)，关闭遥测，不继承真实模型配置。正常完成和断言失败都会关闭自建进程、清理临时目录。不会启动、停止或修改现有 3080 服务。令牌仅从环境或自建实例输出中读取，不要写入源码、文档、命令参数或截图。

[test-storage.mjs](./test-storage.mjs) 对新建临时目录中的会话文件使用 `COPYFILE_EXCL`，保证测试不会覆盖已存在的目标。复制缺少原生硬链接的原子发布和崩溃恢复语义，**仅限单进程测试，不能用于生产**。没有修改全局 dsh 安装包或用户已有的 Termux 修复脚本。当前执行环境的硬链接失败不能证明外部运行的 3080 服务同样失败。正式接入前仍须在实际服务环境中验证认证、原生日志落盘和会话恢复。
