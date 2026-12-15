# ScholarPilot 开发指南

[返回项目首页](../README.md) · [工作台源码](../react-apple-pro/src) · [网关接口](../vendor/nanobot/nanobot/webui) · [科研扩展](../research_ext/research_ext)

下文的 PowerShell 命令均从仓库根目录运行。先按 [Windows 安装步骤](../README.md#快速启动) 建立 `.venv` 并安装两个 Python 包。

## 启动与调试

```powershell
.\启动助手.bat -Check
```

`-Check` 会完成启动并校验连接，跳过自动打开浏览器。首次运行时，[初始化脚本](../scripts/init_local.py) 会在本机生成独立访问凭据。已有配置会保留。看到 `"workspace_verified": true` 表示入口和 API 对应同一工作区。

| 地址 | 用途 |
| --- | --- |
| `http://127.0.0.1:8765/` | 网关提供的工作台，同时处理 HTTP 和 WebSocket |
| `http://127.0.0.1:5175/` | Vite 开发服务，修改前端时自动刷新 |
| `http://127.0.0.1:4175/` | Vite 生产包预览 |
| `http://127.0.0.1:8780/` | Docker 默认映射端口 |

保留网关运行。在第一个终端启动 Vite。

```powershell
npm.cmd --prefix react-apple-pro run dev
```

在第二个终端用本机凭据打开开发页。脚本会核对网关身份、WebSocket 端口和项目目录。

```powershell
.\.venv\Scripts\python.exe .\react-apple-pro\scripts\open_frontend.py --frontend-url http://127.0.0.1:5175/
```

- 前端由 [Vite](../react-apple-pro/vite.config.ts) 转发 `/api`、`/webui`、`/auth`。运行 `npm.cmd --prefix react-apple-pro run preview` 时，将上面的前端端口改为 `4175`。
- 用 `.\启动助手.bat -Rebuild` 强制重新构建，并把页面同步到 `vendor/nanobot/nanobot/web/dist/`。此目录为构建产物。
- 改动 Python 代码后，运行 `.\停止助手.bat`，再运行 `.\启动助手.bat`。多个副本共用 8765 端口时，请先关闭原先运行的实例。
- 改动前端依赖后，用 `npm.cmd --prefix react-apple-pro ci` 按锁文件重新安装。

## 绘图环境

可编辑导出和 SVG 布局检查会调用本机浏览器。Windows 默认可使用已安装的 Edge 或 Chrome，也可以安装 Playwright 自带的 Chromium。

```powershell
.\.venv\Scripts\python.exe -m playwright install chromium
```

参考图库单独下载。下面的命令会获取索引、分词器和语义检索模型，需要访问上游 GitHub 资源。只用基础索引时可省略 `--semantic`。下载完成后，重启网关。

```powershell
.\.venv\Scripts\python.exe .\scripts\prepare_figure_gallery.py --root .\research-data\figure-gallery --semantic
```

图库代码来源及固定版本见 [UPSTREAM_LICENSE.txt](../research_ext/research_ext/figures/UPSTREAM_LICENSE.txt)。使用参考图片前请查看[上游图片说明](https://github.com/qwdwqfwq/topconf-paper-figure-gallery/blob/ad9e7e31b43a4ba0d1fdee389f4345528d640052/IMAGES_POLICY.md)。

## 测试

### 前端

```powershell
npm.cmd --prefix react-apple-pro run typecheck
npm.cmd --prefix react-apple-pro test
npm.cmd --prefix react-apple-pro run build
```

### 后端

测试使用临时工作区和模拟模型响应，无需真实的服务商密钥。请先准备 Node.js 与绘图浏览器。

```powershell
.\.venv\Scripts\python.exe -m pip install "pytest>=9,<10" "pytest-asyncio>=1.3,<2" "aiohttp>=3.9,<4"
Push-Location .\vendor\nanobot
try {
    ..\..\.venv\Scripts\python.exe -m pytest -q tests/webui tests/utils/test_native_file_picker.py
} finally {
    Pop-Location
}
```

[工作台测试](../vendor/nanobot/tests/webui) 覆盖论文库、翻译、知识页、科研绘图、配置与访问模式等模块。模型服务的可用性和生成质量需要在接入自己的服务后另行验证。

## 本机数据与备份

Windows 版默认把运行数据放在 `research-data/`。首次配置会记录工作区的绝对路径，迁移电脑后请核对 `agents.defaults.workspace` 和已绑定的项目目录。

| 位置 | 内容 |
| --- | --- |
| `config.json` | 网关凭据、模型与工具设置 |
| `agent-workspace/` | 初始工作区、记忆、技能与定时任务 |
| `library/` | 论文原件、版本与索引 |
| `research-wiki/` | 知识页、来源记录和历史版本 |
| `figure-gallery/` | 参考图库索引及缓存 |
| `sessions/`、`webui/` | 对话与工作台状态 |

备份前先停止网关，保存完整的 `research-data/` 及另外绑定的项目目录。浏览器本地保存的设置需要单独处理。Docker 使用自己的命名卷，`docker compose down -v` 会删除该卷。

请勿提交真实配置、访问链接、日志、用户 PDF 或对话记录。提交前可运行 `git diff --cached --name-only` 核对文件清单。
