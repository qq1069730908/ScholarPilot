<div align="center">

<img src="docs/images/scholarpilot.svg" width="74" alt="ScholarPilot">

# ScholarPilot

**在本机读论文、核对原文、整理知识，画出研究思路。**

A local research workspace for reading papers, tracing evidence and creating editable figures.

[![MIT](https://img.shields.io/badge/License-MIT-16794c?style=flat-square)](LICENSE)
[![React](https://img.shields.io/badge/React-19-126a8a?style=flat-square)](react-apple-pro)
[![Python](https://img.shields.io/badge/Python-3.12%20%7C%203.13-346792?style=flat-square)](research_ext)
[![Docker](https://img.shields.io/badge/Docker-Compose-226deb?style=flat-square)](compose.yaml)

[快速启动](#快速启动)　·　[试读一篇论文](#试读一篇论文)　·　[科研绘图](#科研绘图)　·　[开发指南](docs/development.md)　·　[开源致谢](#开源致谢)

</div>

![ScholarPilot 对照阅读器。左侧显示论文的实验设计和图表，右侧是带原文页码的中文问答。](docs/images/reader.png)

<p align="center"><sub>对照阅读器实机截图　·　论文与问答均为预先准备的合成示例　·　<a href="docs/examples/screening-example.pdf">查看这份单页 PDF</a></sub></p>

读到「提升了 1.8 个百分点」，你可能还想知道两组实验用了多少样本、测试集是否相同。ScholarPilot 把 **PDF、译文、批注和带页码的回答** 放在同一个窗口。点回答下方的页码，就能回到原文核对数字。

| 研究任务 | 在工作台里可以做什么 |
| --- | --- |
| 精读论文 | 管理 PDF 与版本，选中段落提问，切换双语对照，回到引用页。 |
| 整理知识 | 把论文和对话整理为 Markdown 知识页，查看来源、概念关系和历史版本。 |
| 推进课题 | 在项目中保留方案、待验证想法和实验记录，用日历安排后续任务。 |
| 制作插图 | 从论文提取绘图提纲，修改草稿，参考已有图片的风格，导出可编辑文件。 |

## 快速启动

仓库包含 React 工作台、Python 网关和科研扩展。模型由你自行配置。**只导入和浏览示例 PDF 可以先跳过模型设置。**

### Windows 本机运行

准备 Git、Python 3.13 和 Node.js 24，使用 PowerShell 执行以下命令。使用 Python 3.12 时，把 `-3.13` 换成 `-3.12` 即可。

```powershell
git clone https://github.com/qq1069730908/ScholarPilot.git
cd ScholarPilot
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .\vendor\nanobot -e ".\research_ext[figures]"
.\启动助手.bat
```

首次启动会安装前端依赖、构建页面、创建本机配置，然后在浏览器打开工作台。以后双击 **启动助手.bat** 即可。默认地址为 `http://127.0.0.1:8765/`。关闭网页后后台仍会运行，双击 **停止助手.bat** 可停止服务。

<details>
<summary><strong>使用 Docker Compose 运行</strong></summary>

克隆仓库后，在项目根目录执行以下命令。第一次构建会下载浏览器和参考图库索引，需要能访问上游资源。

```sh
docker compose up -d --build --wait
docker compose exec -T scholarpilot python /opt/scholarpilot/scholarpilot.py url 8780
```

在本机浏览器中打开第二条命令输出的链接。该链接含有本机登录凭据，请勿转发。Windows 用户也可以先启动 Docker Desktop，再双击 **启动Docker.bat**。

默认端口为 `127.0.0.1:8780`。使用 `docker compose down` 停止，数据保存在独立的 `scholarpilot-data` 卷中。容器和 Windows 本机版各自维护数据。

</details>

### 连接模型

1. 打开 **设置 → 模型与服务商**，选择服务商，填写模型名和自己的 API Key。使用兼容接口时，按服务商提供的地址填写。
2. 在对话框底部切换访问模式、模型和思考强度。可用选项取决于所选模型。
3. 在论文阅读器切到 **译文**，点击服务商图标打开 **翻译接口**。可沿用主接口、选用已保存的预设，或单独填写翻译 API。

> [!IMPORTANT]
> 论文、对话和配置保存在本机。使用远程模型时，相关文本或图片会发送给所选服务商，可能产生费用。处理未公开资料前，请核对服务商和对话框中的访问模式。选择完全访问时，工具可能操作工作区以外的文件。

## 试读一篇论文

![ScholarPilot 工作台，包含项目、日历、论文库、知识页、绘图入口和对话工具栏。](docs/images/workbench.png)

1. 进入 **论文库**，导入仓库中的 [screening-example.pdf](docs/examples/screening-example.pdf)。
2. 打开论文，展开对照视图，切到 **对话**。连接模型后，可以问「两组分别用了多少条伪标签？哪些条件保持不变？请标出原文页码。」
3. 点回答中的 **原文第 1 页**，核对 *Study design* 和图 1。合成示例中，筛选前有 240 条伪标签，筛选后保留 132 条，两组都用同一批 120 篇摘要评估。

想继续比较其他论文时，可以把值得保留的讨论存到知识页，再从来源和关联概念回到各篇材料。

## 科研绘图

![科研绘图工作台，提供论文总览图、方法架构图、流程图、实验结果图和自定义图五个入口。](docs/images/figures.png)

从 **科研绘图 → 新建论文图稿** 上传 PDF，选择图的用途，检查提纲中的模块、连接关系和实验数字，再生成图稿。需要继续排版时，可在 **可编辑导出** 中查看可用的 SVG、draw.io、PPTX 或 VSDX 文件。

- **参考图分析** 需要能读取图片的视觉模型。生成位图还需在 **设置 → 搜索与生成** 配置图像生成服务。
- **可编辑导出** 使用浏览器排版。Windows 可使用 Edge 或 Chrome。[开发指南](docs/development.md#绘图环境) 中提供了浏览器安装和参考图库准备命令。
- **投稿前** 请复核标签、坐标、数字和箭头方向。不同软件的字体和排版可能有差异。

## 源码导航

| 目录 | 主要内容 |
| --- | --- |
| [react-apple-pro/src](react-apple-pro/src) | React、TypeScript 工作台，含对话、阅读器、知识页与绘图界面 |
| [vendor/nanobot/nanobot](vendor/nanobot/nanobot) | 基于 nanobot 扩展的网关、模型接入、工具执行和 [工作台接口](vendor/nanobot/nanobot/webui) |
| [research_ext/research_ext](research_ext/research_ext) | [课题工具](research_ext/research_ext/tools)、[知识库](research_ext/research_ext/wiki)、[绘图与导出](research_ext/research_ext/figures) |
| [templates](templates) · [scripts](scripts) | 课题模板、首次配置、图库准备与启动辅助脚本 |

修改代码前可查看 [开发、测试与数据目录说明](docs/development.md)。遇到问题欢迎 [提交 Issue](https://github.com/qq1069730908/ScholarPilot/issues)，请先遮住访问链接、密钥和论文内容。

## 开源致谢

ScholarPilot 自有代码使用 [MIT 许可证](LICENSE)。项目在以下开源工作的基础上开发，保留了各自的版权和许可声明。

| 项目 | 在 ScholarPilot 中的用途 | 许可 |
| --- | --- | --- |
| [HKUDS/nanobot](https://github.com/HKUDS/nanobot) | 智能体、模型调用、消息通道和网关 | [MIT](vendor/nanobot/LICENSE) · [第三方声明](vendor/nanobot/THIRD_PARTY_NOTICES.md) |
| [MinhMPA/llm-wiki](https://github.com/MinhMPA/llm-wiki) | Markdown 知识库模板与校验脚本 | [MIT](research_ext/research_ext/wiki/upstream/LICENSE) |
| [Top-Conf Figure Gallery](https://github.com/qwdwqfwq/topconf-paper-figure-gallery) | 参考图检索、提示词、重建与可编辑导出 | [MIT](research_ext/research_ext/figures/UPSTREAM_LICENSE.txt) |

界面使用 [ChillRound 字体](react-apple-pro/public/fonts/ChillRound-LICENSE.txt) 与 [Lobe Icons 服务商图标](react-apple-pro/public/licenses/provider-icons-NOTICE.txt)。品牌标识归各自所有者。参考图库中的论文图片由原作者或出版方保留权利，本仓库未打包这些图片。
