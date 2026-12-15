# 资金雷达 · A Stock Radar

本机运行的 A 股研究台，提供市场总览、板块云图、短线股池、个股分时与 K 线、F10、自选监控、盘前研报、盘后复盘、回测和模拟交易。

## 快速启动

Windows 10/11 x64：从 [Releases](https://github.com/szneilsun/a-stock-radar/releases) 下载 Windows EXE，双击自动打开浏览器，无需命令行或 Python。关闭网页后服务仍在运行。右键任务栏通知区域的雷达图标，选择「打开资金雷达」或「停止服务并退出」。数据目录为 `%LOCALAPPDATA%\AStockRadar`，可通过 `RADAR_DATA` 覆盖。

### 从源码启动

需要 Python 3.9 或更高版本，无需安装第三方 Python 包。在仓库根目录运行：

```sh
python3 -B server.py
```

打开 [资金雷达](http://127.0.0.1:8765/)。macOS 也可双击 `启动资金雷达.command`。首次启动需要联网同步行情，按 Ctrl+C 停止服务。

服务仅监听本机。默认数据目录为 `.local/`，可用 `RADAR_DATA` 指定其他目录。不要提交本地数据或访问凭据。沪深 A 股支持本地量价公式（待核验），与授权原始指标分开计算，导入组优先。全市场 GS 需补齐历史库，详见使用说明。

源码服务可用 `RADAR_BIND` 指定监听地址、用 `RADAR_ALLOWED_HOSTS` 配置精确的 `Host:port` 白名单；未设置时仍仅监听 `127.0.0.1`。这不是登录认证或加密，公网部署前必须另行配置 HTTPS 和访问控制。

[使用说明](使用说明.md) · [数据接入](数据接入.md) · [发布说明](发布说明.md)

## macOS 与版本发布

Mac 用户从 Releases 下载对应的 `macOS-arm64.dmg`（Apple 芯片）或 `macOS-x64.dmg`（Intel），双击打开磁盘映像，将 AStockRadar.app 拖到 Applications，推出磁盘映像后从「应用程序」启动。应用未经 Apple 公证。默认数据目录为 `~/Library/Application Support/AStockRadar`。

发布时更新 `VERSION` 和 `发布说明.md`，提交后推送与版本一致的 `vX.Y.Z` 标签。GitHub Actions 在 Windows 和两种 Mac 架构上并行构建并测试，全部通过才会创建包含三个包和校验文件的 Release。手动运行工作流只构建、不发布。
