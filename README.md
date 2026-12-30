# 校园志愿服务工作台

开源 AI 技术实践期末项目，**路径 B**。面向需要查活动、报名和核对时长的学生，提供普通网页操作，也支持用一句中文请求完成多步操作。

## 单文件网页版

下载仓库中的 [docs/index.html](docs/index.html)，双击即可打开。这个文件包含界面、业务逻辑和 SQLite WebAssembly，发给其他人后可直接查询活动、确认报名、统计和下载 CSV。各浏览器分别保存自己的演示报名；支持存储的浏览器刷新后可继续查看。

运行 Agent 时，展开「配置云模型」，填写自己的 API Key 并保存。预填的是 [DeepSeek](https://api-docs.deepseek.com/) 的 OpenAI 兼容地址和 `deepseek-flash` 模型，也可使用支持 Tool Calling 和浏览器跨域请求的其他兼容服务。请求及执行结果会发送到所配服务。密钥只存于当前页面的内存，刷新就清除。网页文件使用虚构活动数据。

修改源码后，运行 `npm.cmd ci` 和 `npm.cmd run build:web` 重新生成单文件。运行已生成的 HTML 无需安装依赖。下面的 Node.js / Ollama 版本仍可按原流程启动。

## 业务功能

| 用户操作 | Agent 工具 | 业务结果 |
| --- | --- | --- |
| 按时间、关键词、类别和空位筛选 | `search_events` | 返回按时间排序的活动、地点、名额 |
| 选择活动并发起报名 | `prepare_registration` | 返回有效期 5 分钟的确认卡 |
| 确认报名或放弃 | 由网页提交 | 确认后写入 SQLite，重复确认返回原结果 |
| 打开「我的记录」 | `list_registrations` | 查询已确认的报名 |
| 查看已完成志愿时长 | `summarize_hours` | 汇总明细、日期区间和总分钟数 |
| 下载时长明细 | `export_hours_csv` | 生成下载入口，可用 Excel 打开 |

活动、地点和历史时长均为项目内置的虚构样例。程序按北京时间生成最近一个从明天起的周末活动，并构造相对上一自然周的已完成记录。报名状态持久化到本机 SQLite。已报名的活动不会自动计入服务时长。

## 技术栈

- **模型和推理**：Qwen3.5 4B，Ollama 本地 `/api/chat`，原生 Function Tool Calling。
- **Agent**：Node.js 自编排，读取模型返回的 `tool_calls`，验证参数并执行本地业务函数，回传工具结果。工具调用过程通过逐行 JSON 在网页展示。
- **业务和界面**：Node.js HTTP、内置 SQLite、原生 HTML/CSS/JavaScript。普通功能和 Agent 共享同一业务模块。本项目使用本地函数作为工具。
- **依赖**：Node.js 24 或更新版本，Ollama 0.30 或更新版本，Edge / Chrome。默认模型约 3.3 GB。Node.js 服务无第三方运行依赖，网页文件由 esbuild 和 sql.js 打包。

## 在 Windows 上启动

1. 安装 [Node.js](https://nodejs.org/zh-cn/download) 和 [Ollama](https://ollama.com/download/windows)，安装后重新打开 PowerShell。启动 Ollama 应用。
2. 在 PowerShell 执行以下命令。

```powershell
git clone https://github.com/3ek1E/campus-volunteer-agent.git
cd campus-volunteer-agent
Copy-Item .env.example .env
ollama pull qwen3.5:4b
npm.cmd start
```

已下载仓库或解压源码时，从项目根目录执行后三行即可。打开 **<http://127.0.0.1:8787>**。首次调用可能需要加载模型。演示前可用 `ollama list` 确认模型已下载，并先查询一次活动预热。模型下载完成后，网页和默认推理可在本机离线运行。

`.env.example` 包含 `OLLAMA_URL`、`OLLAMA_MODEL` 和 `PORT`。默认使用回环地址与本地模型，无需 API Key。端口被占用时可修改 `.env` 中的 `PORT`，随后按终端显示的地址访问。SQLite 由 Node.js 提供，部分版本启动时会提示实验性功能。

### 演示话术

1. **找个周末有空位的图书馆活动，帮我报名最早的一场。** 展开查询和确认卡工具日志，点击确认后到「我的记录」核对。
2. **统计我上周的志愿时长，再生成 CSV。** 核对两条记录，总计 210 分钟，再下载文件。
3. **这个周末有哪些绿色校园活动？** 检查活动时间和剩余名额。
4. **查看我已经确认的志愿活动报名。** 检查数据库里的报名记录。

演示第 1 条前可用独立数据库保留现有练习数据。按 `Ctrl+C` 停止已有服务，在同一终端执行以下命令。数据库文件保存在 `var/`，会被 Git 忽略。

```powershell
$env:DB_PATH = "var/demo-$((Get-Date).ToString('yyyyMMdd-HHmmss')).sqlite"
npm.cmd start
```

### 常见情况

| 情况 | 处理方式 |
| --- | --- |
| Ollama 无法连接 | 从开始菜单启动 Ollama，或在另一个 PowerShell 执行 `ollama serve`。普通业务页面可继续使用 |
| 模型未找到 | 执行 `ollama pull qwen3.5:4b`，核对 `.env` 中的模型名 |
| 活动满员、重复或时间冲突 | 查看确认卡消息，改选可报名活动 |
| 确认卡过期 | 放弃过期卡，然后重新发起报名 |
| 没有搜索结果 | 放宽类别、名称或空位条件 |

## 关键代码和验证

- `src/business-core.js` 的 `search`、`propose`、`resolve` 实现查找、预览与事务提交。Node.js 和单文件网页版共用该模块。确认时重新校验名额、时间冲突及重复报名。
- `src/browser.js` 在文件版接管业务请求。`src/browser-model.js` 通过浏览器连接 OpenAI 兼容的云模型。
- `src/agent.js` 的 `runAgent` 维护消息和工具循环。报名草稿只能指向本轮查到的活动，确认令牌由服务端生成，仅交给前端。
- `src/server.js` 的 `streamAgent` 把实际工具执行过程逐条传到网页，`public/app.js` 显示参数与工具结果。
- `npm.cmd test` 覆盖重复确认、重复报名、满员、放弃、过期以及时长统计与 CSV 的一致性。

## 相对课堂 Demo 的改动

| 课堂实验 | 参考了什么 | 本项目的改动 |
| --- | --- | --- |
| **demo_1** | 用网页提供模型能力 | 用原生 HTML、CSS 和 JavaScript 实现活动广场和「我的记录」。筛选活动、手动报名、统计时长和下载 CSV 都可以直接在页面完成。 |
| **demo_2 / 实验 10** | 定义工具、执行 `tool_calls`，把结果交回模型 | 实现活动查询、生成报名确认卡、查询报名、统计时长、生成 CSV 下载入口五个业务工具。用户可以让 Agent 查找周末有余量的图书馆活动，再为最早一场生成确认卡。网页可展开查看每次调用的参数和实际结果。 |
| **demo_3** | 用环境变量管理模型配置与密钥 | Node.js 版用 `.env` 配置本机 Ollama。单文件网页版可在页面连接支持工具调用的云模型，API Key 只保留在当前页面会话中。 |

报名确认是这次增加的业务环节。Agent 生成确认卡后，用户在页面核对活动并点击确认。业务层在 SQLite 事务中重新检查名额、时间冲突和重复报名，再写入记录。网页手动报名也走同一套规则。

交付时增加了可转发的单文件网页版。`docs/index.html` 内嵌界面和 SQLite WebAssembly，可以直接打开，普通功能可离线使用。Node.js 版和文件版复用同一个业务模块。

参考资料见[课程仓库](https://gitcode.com/nicezack/ai-opensource-practice-course)、[课堂工具调用实验](https://gitcode.com/nicezack/ai-opensource-practice-course/tree/main/demo_2/ollama_lab)、[Ollama Tool Calling 文档](https://docs.ollama.com/capabilities/tool-calling)和[Qwen3.5 模型说明](https://ollama.com/library/qwen3.5)。使用 OpenAI Codex 协助构建、检查项目并整理演示材料。

## 使用范围

应用用于校园公益流程教学，采用单人本机演示模式。样例无需上传手机号、学号、成绩或校内真实活动数据。确认仅在本机记账，CSV 由用户点击下载。实际校内使用需要接入经授权的活动来源、身份认证和服务时长审核。
