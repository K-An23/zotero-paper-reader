# Zotero Paper Reader · 论文阅读助手 · v0.14.4

![Zotero Paper Reader 全文翻译界面](docs/images/reader-translation.png)

在 Zotero 的 PDF 阅读器内完成整篇翻译、结构化概述和选文问答。阅读、翻译与思考集中在同一个界面，支持 Markdown 及 KaTeX 公式排版。

**核心功能**

- 全文与批量翻译优先复用已解析的文档内容，直接接收 Markdown 译文。
- 跨版本保存和固定 AI 概述，支持手动编辑。概述请求的输出上限已提高，响应截断时会记录用量。
- 对话式精读，选中正文即可引用提问，回答流式显示。
- 支持 DeepSeek 官方 API 与已登录的 WorkBuddy CBC 两种模型通道。

## 界面预览

**全文翻译** · 左侧阅读 PDF 原文，右侧阅读排版后的中文译文与公式。

**论文概述** · 查看及固定概述版本，也可编辑源码。

*截图使用隔离的 Zotero 文库、自制示例 PDF 和预置演示结果。*

## 工作流程

```mermaid
flowchart LR
    A["Zotero 中的 PDF"] --> B{"所选模型通道"}
    B -->|"DeepSeek API"| C["OCR / 文件解析"]
    B -->|"CBC"| D["本地抽取文字"]
    C --> E["复用本地文档缓存"]
    D --> E
    E --> F{"阅读操作"}
    F --> G["全文翻译"]
    F --> H["版本化概述"]
    F --> I["选文与全文对话"]
    G --> J["阅读器侧栏"]
    H --> J
    I --> J
```


## 安装与选择模型

从 Zotero「工具 → 插件 → 从文件安装插件」打开 [Release](https://github.com/K-An23/zotero-paper-reader/releases) 中的 XPI。首次使用时打开 PDF，点击工具栏的「全文翻译 → 模型」。选择会立即保存，对后续单篇任务、批量任务和对话生效。已启动的任务继续使用原通道。

- **DeepSeek 官方 API** 为默认通道。输入官方 API Key 并保存，密钥保存在 Zotero 密码管理器中。首次处理文档时将完整 PDF 发给 [DeepSeek OCR](https://api-docs.deepseek.com/zh-cn/guides/ocr/)，后续复用逐页文字和坐标。每次生成仍会发送论文内容和按坐标裁剪的插图。OCR 和模型调用分别计费。
- **WorkBuddy CBC** 可选择 DeepSeek Flash 或 Pro。使用已登录的本机 CodeBuddy CLI，Windows 运行环境需要 `%USERPROFILE%\.local\node\node.exe` 和 `%USERPROFILE%\.local\codebuddy-cli\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy`。优先使用已有 OCR 文字，未识别过的论文由 Zotero 本地提取文本。请求只发文字，使用 CBC 额度，禁用工具与会话持久化，不会自动调用官方 API。扫描版、复杂公式或需要查看插图时建议选官方通道。

## 长文翻译与费用

DeepSeek 官方通道一次请求翻译整篇论文。全文翻译的 [输出上限](https://api-docs.deepseek.com/zh-cn/api/create-chat-completion/) 设为 384K（393,216 个 Token），输入与输出合计仍受模型上下文长度限制。费用按实际用量计算。若返回的译文被截断，插件会提示原因并停止，不会自动拆分或重试。

通过校验的 OCR 保存在本地，复用时无需重新上传 PDF。若 OCR 校验失败，插件会提示原因，并丢弃本次不完整的 OCR 结果。

翻译、概述和对话可改用 [Files API](https://api-docs.deepseek.com/zh-cn/guides/document_parsing/) 上传原 PDF。插件将文件有效期设为 1 小时。同一 PDF 和密钥可在重启后继续复用有效编号，最后 30 秒视为即将过期。已知有效编号时会跳过在线 OCR。若文档裁出的图片超过 DeepSeek 单次请求 600 张图片的上限，插件会自动切换为 `text_recognition` 纯文本解析（或仅发送已缓存的 OCR 文字）并在界面提示。余额不足、网络请求失败不会自动触发文件上传。

[OCR 和文件解析](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)分别按成功处理的页数计费。插件发现页面不完整时，服务端可能已经计入 OCR 费用。复用有效文件编号免重复解析费，仍会按整份文档实际进入上下文的输入及生成的输出计费。截断前生成的内容和重试请求也可能产生费用。

## 批量处理

在文库用 Ctrl 或 Shift 选中多个论文条目或 PDF 附件，右键选择「DeepSeek · 批量翻译」或「DeepSeek · 批量生成概述」。菜单空间不足时可在 Zotero 的扩展菜单中查找。批量调用会使用当前模型及其费用或额度。

按顺序处理，每个父条目选择一个首选 PDF。需要处理同一条目的多个附件时可直接选中附件。自动跳过重复附件、没有 PDF 的条目、已有完整当前格式译文或已有 AI 概述的对应任务。单篇失败时继续处理下一篇，结束后显示统计。可再次右键选择「停止批量任务」，当前论文完成后停止。

## 阅读与编辑

- **翻译**　未翻译论文在「翻译」页中央点击「点击翻译」，完成后直接展示译文正文并隐藏按钮。拖动鼠标选中译文，按 Ctrl+C（macOS 为 ⌘C）复制选中的文字。翻译要求保留正文、公式、编号、引文和相关脚注，跳过图表内容及出版信息。打开已有结果不调用模型。
- **概述**　点击「生成 AI 概述」或「重新生成 AI 概述」。每次生成和手动保存都会新增一个版本。下拉列表按时间倒序排列，标明 AI 生成或手动编辑。选择旧版本可临时查看，点击「固定展示」可记住当前版本。「跟随最新」恢复默认行为。编辑任一版本都会另存，不覆盖原稿。
- **对话**　直接提问，或在 PDF 中选中文字后点击「询问 DeepSeek」。发送前可移除引用。只选中文字不会发送请求。按 Enter 发送、Shift + Enter 换行（生成期间可按 Esc 或点击停止按钮中断），回答按流式增量实时排版；只有选文时也可直接点击发送按钮请求解释。每轮带上本篇论文和最近八轮对话。清空对话只删除本地记录。
- **网页条目**　双击网页条目可生成并打开本地「网页 PDF」。优先使用网页快照，否则加载原链接。按住 Alt 双击可在浏览器打开原网页。

## 本地数据

在「模型」页点击「打开本地数据目录」。Windows 版默认使用 `D:\zotero_data\deepseek-pdf-reader\<Zotero 配置目录名>\`，D 盘不存在时，以及其他操作系统，使用 Zotero 数据目录。以下文件以明文保存在本机，请按需备份并注意访问权限。

| 目录 | 内容 |
| --- | --- |
| `deepseek-pdf-ocr` | 按 PDF 内容哈希保存的逐页 OCR 原文、版面与坐标 |
| `deepseek-pdf-files` | 临时文件编号和到期时间，按 PDF 哈希与密钥指纹区分，过期后下次读取时清除 |
| `deepseek-pdf-text` | CBC 模式通过 Zotero 提取的本地正文 |
| `deepseek-pdf-translations` | 按 PDF 内容哈希保存的译文 |
| `deepseek-pdf-overviews` | 按库和附件标识分目录保存的时间戳 Markdown 历史及固定展示设置 |
| `deepseek-pdf-chats` | 按附件和内容哈希保存的问答与引用 |
| `error.log` | 脱敏后的后台错误与自动降级记录（JSON Lines，含时间、环节、HTTP 状态、`request_id` 与原因，自动滚动保留最新 256 KiB 内记录，可在「模型」页点击「查看错误日志」打开） |

从 0.10.0 升级时，若尚未迁移，请先关闭 Zotero，把配置目录里的同名数据文件夹复制到上述数据目录并保留文件修改时间。旧版 `.ai.md` 和 `.md` 分别作为 AI 和手动版本读取。此插件自行保存的数据不会随 Zotero 自动同步。

运行 `node --test tests/ocr.test.cjs` 可离线验证缓存、批量、版本、选文和模型路由。

## 目录结构

| 文件或目录 | 职责 |
| --- | --- |
| `manifest.json` | Zotero 插件元数据 |
| `bootstrap.js` | 阅读器界面、数据缓存、模型调用和批量处理 |
| `vendor/` | Markdown 与公式渲染库及其许可证 |
| `tests/` | 离线回归测试 |

## 从源码打包

在仓库根目录用 PowerShell 执行以下命令，再安装生成的 XPI。渲染库及其许可文件已随源码提供。

```powershell
Compress-Archive -LiteralPath manifest.json,bootstrap.js,LICENSE,vendor -DestinationPath plugin.zip -Force
Copy-Item -LiteralPath plugin.zip -Destination zotero-paper-reader.xpi -Force
```

## 许可证

插件原创代码采用 [PolyForm Noncommercial License 1.0.0](LICENSE)。
随附的 KaTeX 和 markdown-it 适用各自的 MIT 许可证，全文见 vendor 目录。

## Agent CLI

在项目根目录使用 Node.js 22.13+。查询本地译文缓存。用 ZIAN_READER_DIR 指定包含 deepseek-pdf-translations 的配置目录，或在 Zotero 数据目录中自动查找唯一的日常配置。read 明确请求译文内容，支持重定向保存。状态不代表 Zotero 正在运行。

```text
node agent-cli.cjs --help
node agent-cli.cjs status
```

可用命令为 `status | list | read KEY`。成功输出 JSON，帮助输出文本。退出码 0 表示成功，1 表示运行失败，2 表示参数错误。
