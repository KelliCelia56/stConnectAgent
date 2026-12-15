# P0 · ECC 拆包与重建

## Windows 本机运行

需要 Node.js 22.12 或更高版本，以及 `ecc-cli` 指定的 ECC fork，其依赖应已安装、`dist/cli/index.js` 应已构建。进入 stConnectAgent 项目根目录，在 PowerShell 中执行。把示例路径替换成你电脑上的路径。

```powershell
$env:ECC_CLI_JS = 'C:\Tools\elegant-character-card\dist\cli\index.js'
$env:STCA_JOBS_ROOT = Join-Path $HOME 'charactercards\stConnectAgent\jobs'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
node $env:ECC_CLI_JS --version
$report = node .\probes\ecc\run.mjs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'ECC 探针运行失败' }
$report | Select-Object ok, jobId, repository
Invoke-Item -LiteralPath $report.repository
```

`STCA_JOBS_ROOT` 的示例值也是 Windows 默认目录。设置后，ECC 和资源管理器验证脚本会使用同一个根目录。要将合成仓库保存在其他位置，例如 D 盘，请在运行前改成 `$env:STCA_JOBS_ROOT = 'D:\角色卡\stConnectAgent\jobs'`。也可以传 `--root <jobs目录>` 单独覆盖这一次测试的根目录。

ECC 启动方式按下列顺序选择。

1. 推荐显式设置 `ECC_CLI_JS`，使用当前 Node 的 `process.execPath` 直接启动该绝对路径下的入口脚本。项目路径、卡名和参数分别传入，兼容中文和空格。
2. 如有独立的原生可执行文件，先清除 `ECC_CLI_JS`，再设置 `$env:ECC_BIN = 'C:\Tools\ecc.exe'`。Windows 下仅接受现有的绝对 `.exe` 路径。全程禁用 shell，不调用 npm 的 `.cmd` 包装器。
3. 两项均未设置时，Windows 依次查找项目目录、`npm_config_prefix` / `NPM_CONFIG_PREFIX`、`.npmrc`（如 `USERPROFILE\.npmrc`）中配置的安全 `prefix`、`%APPDATA%\npm`、`PATH` 中含 `ecc.cmd`/`ecc.ps1` 的目录及 Node 安装目录下的 `node_modules\elegant-character-card`。只采用包名、入口和所需子命令文件均匹配的安装。上游包与 fork 可能同名，使用明确的 `ECC_CLI_JS` 可避免版本混淆。无法定位时退出，不自动下载或安装。

在 cmd.exe 中，可用 `set "ECC_CLI_JS=C:\Tools\elegant-character-card\dist\cli\index.js"` 后运行 `node probes\ecc\run.mjs`。已有本机 ECC 环境配置后，也可从项目根目录运行 `P0-Windows.cmd`，它会在 ECC 验证成功时尝试打开本次生成的仓库。

每次运行生成两个唯一的合成任务目录，保留文件以便后续验证。命令向标准输出写入 JSON，同时在主任务目录保存 `report.json`。在 Windows 资源管理器地址栏粘贴 `repository` 的实际路径，可直接检查 `description.md`。使用 `jobId` 可定位同一任务。脚本不连接模型或酒馆，不读写用户原有卡片。

断言失败或子进程意外失败时命令非零退出。`ok` 表示测试按预期完成，`edgeCase.rejectWholeCardReplacement` 单独标记是否观察到会影响整卡替换的内容变化。

## Android 与测试范围

在 Termux 中从项目根目录运行 `node probes/ecc/run.mjs`，默认使用本机 `ecc` 包装器和 `/storage/emulated/0/charactercards/stConnectAgent/jobs/`。同样支持 `ECC_CLI_JS`、`ECC_BIN`、`STCA_JOBS_ROOT` 和 `--root`。

`node --test probes/ecc/launcher.test.mjs` 运行 10 项测试，覆盖 Windows 入口参数、原生可执行文件、包装脚本拒绝、UNC 路径、`.npmrc` 前缀解析、`PATH` 推导、npm 安装查找和 Termux 启动方式。Windows 本机（含中文、空格与 `&` 路径）及 Android 均已完成 17 次真实 CLI 调用验证，并确认随包正斜杠 `_metadata.yaml` 样本可在 Windows 上正常 `lint`、`validate` 与 `build`。

## 2026-12-15 Android 实测结果

[完整测试记录](./result.json)包含 17 次真实 CLI 调用，其中 15 次成功，2 次按预期拒绝无效输入。测试使用 Termux Node.js 24.23.0 与本机 ECC 包装器，CLI 版本号为 0.1.0。

- 主任务 `p0-ecc-hT84jQ` 的角色目录是 `P0 星图馆`，路径含空格与中文。从该目录打开 `description.md` 可见“守馆人每逢周五闭馆。”。
- 输入为独立构造的 V2 PNG。按 `info → repo` 拆包后，无改动构建两次。ECC 将规范升级至 V3，添加贡献者、空群聊开场白、世界书默认值与条目文件名。每次构建重新生成顶层 `create_date`，排除此时间后两次生成的 JSON 完全一致。
- 如期将周三改为周五。仓库通过 `validate` 与 `lint`，重新生成的 JSON、带 `ccv3` 和 `chara` 双标记的 PNG 均通过 `validate`。相对无改动基线，除生成时间外仅 `description` 与 `data.description` 两处值变化。卡面剥离卡片元数据后的所有字节保持一致，包含一段无关的 PNG 文本。原始 PNG 和另一同名任务中的文件未被修改。
- 缺少角色名的测试卡被 `validate` 拒绝，重复世界书编号的测试卡被 `lint` 拒绝。

## 为什么还需要写回保护

同名对照任务 `p0-ecc-dbpc2Q` 的另一张 V2 测试卡未经编辑就出现以下差异，生成结果仍通过 `validate`。

| 字段 | 输入 | 重建 |
| --- | --- | --- |
| `data.extensions.world` | 空字符串 | 自动绑定到“P0 检索簿” |
| `data.group_only_greetings` | 一条群聊开场白 | 空数组 |
| `data.p0_extra` | 测试用额外字段 | 被移除 |
| `data.extensions.p0_unknown` | 嵌套的自定义扩展字段 | 保留 |

因此应分别对比“原始输入与未编辑构建”和“未编辑构建与改动后构建”。前者用于识别字段丢失和绑定变化，后者用于提取用户要求的修改。若原始字段发生非预期变化，不应直接用重建结果覆盖或另存整卡。仅修改描述时，应把通过检查的描述补丁合并到重新读取的原卡对象中，再核对其他字段。

这些结果覆盖合成样本、真实共享路径和本地 CLI。尚未测试实际酒馆写回、复杂脚本卡或 PC 文件管理器的打开交互。
