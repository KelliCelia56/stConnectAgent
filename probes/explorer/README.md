# 资源管理器 P0 验证

Windows 本机使用 `%USERPROFILE%\charactercards\stConnectAgent\jobs\<任务 ID>\<ECC 角色目录>`。在登录用户的桌面会话运行。双击根目录的 `Open-Repository.cmd`，粘贴完整 ID 后会直接启动资源管理器。也支持命令行指定一次性的仓库根目录。

```powershell
node .\probes\explorer\run.mjs --root 'D:\charactercards\stConnectAgent\jobs' '<实际任务ID>' --open --direct
```

## 各入口

- 默认只定位目录并以真实回环请求验证桥接路由，不启动应用。加 `--open` 才发起系统打开请求。`--open --direct` 跳过 HTTP，适用于手动按 ID 打开。
- `node probes/explorer/run.mjs --serve` 在当前 Windows 桌面监听 `127.0.0.1:17381`。仅用于提前联调浏览器入口，正常 P0 检查无需单独启动。默认允许的来源是 `http://127.0.0.1:8000`，可用 `--origin` 指定单个或逗号分隔的多个精确来源（如 `http://127.0.0.1:8000,http://localhost:8000`）。终端显示临时配对码，关闭进程后失效。
- 请求为 `POST /v1/explorer/open`，使用 `Authorization: Bearer <配对码>`、`Content-Type: application/json` 和正文 `{"jobId":"完整任务ID"}`。该服务不接收自定义路径、程序或命令。P0 面向本机单用户，P1 接入酒馆前还需对任务归属作校验。
- 安卓下默认使用共享存储。若仓库位于 Termux bind mount 目录（如 `/data/data/com.termux/files/home/sdcard/...`），需设置 `STCA_ANDROID_STORAGE_ROOT=/data/data/com.termux/files/home/sdcard` 将其映射回 `primary:` 文档 URI；可选设置 `STCA_ANDROID_FILE_MANAGER=<包名>`（如 `me.zhanghai.android.files`）指定处理 `vnd.android.document/directory` 的文件管理器。实测显示 `com.google.android.documentsui` 与 Material Files (`me.zhanghai.android.files`) 声明了该目录 Intent，而 MT 管理器 (`bin.mt.plus`) 与小米文件管理未声明，因此不会出现在标准目录选择器中。

## 判断标准

同一个任务下只接受一个直接含 `_metadata.yaml` 的角色目录，拒绝缺失、歧义和符号链接。Windows 直接执行 `%SystemRoot%\explorer.exe`，目标目录作为单个参数，禁用 shell。打开路径与用户控制的命令分离，支持中文和空格。

[本机测试输出](./result.json) 中的 Windows 路径只是启动参数预览。[自动测试](./explorer.test.mjs) 用本地临时目录和真实 HTTP 验证目录解析、请求授权与错误处理。可在项目根目录运行 `node --test probes/explorer/explorer.test.mjs probes/ecc/launcher.test.mjs`。Windows 主入口会额外检查实际桌面是否存在目标目录窗口。
