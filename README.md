# 资金雷达 · A Stock Radar

本机运行的 A 股研究台，提供市场总览、板块云图、短线股池、个股分时与 K 线、F10、自选监控、盘前研报、盘后复盘、回测和模拟交易。

## 快速启动

Windows 10/11 x64：从 [Releases](https://github.com/szneilsun/a-stock-radar/releases) 下载 Windows EXE，双击后保留控制台窗口，浏览器会自动打开。无需安装 Python。数据目录为 `%LOCALAPPDATA%\AStockRadar`，可通过 `RADAR_DATA` 覆盖。

### 从源码启动

需要 Python 3.9 或更高版本，无需安装第三方 Python 包。在仓库根目录运行：

```sh
python3 -B server.py
```

打开 [资金雷达](http://127.0.0.1:8765/)。macOS 也可双击 `启动资金雷达.command`。首次启动需要联网同步行情，按 Ctrl+C 停止服务。

服务仅监听本机。默认数据目录为 `.local/`，可用 `RADAR_DATA` 指定其他目录。不要提交本地数据或访问凭据。暗盘和决策先锋需自行接入授权原始数据，未接入时留空。

[使用说明](使用说明.md) · [数据接入](数据接入.md) · [发布说明](发布说明.md)
