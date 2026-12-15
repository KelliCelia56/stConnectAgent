# stConnectAgent · P0 接入验证

**目标平台是 Windows 本机。** 酒馆、dsh、ECC 和用于打开目录的服务都在同一台电脑上运行。这里交付的是 P0 验证工具，尚未安装魔法棒菜单或实现正式改卡面板。详见 [设计文档](./DESIGN.md)。

## 在 Windows 上验证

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
