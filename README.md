# DSH Connect Tabbit

> 把 **Tabbit 浏览器**的内置模型接入 **DeepSeek Harness（DSH）**，作为一条独立的模型渠道。

<p align="center">
  <img src="icons/icon-128.png" width="96" alt="DSH Connect Tabbit">
</p>

<p align="center">
  <a href="https://github.com/dx2020z/dsh-connect-tabbit/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/dx2020z/dsh-connect-tabbit?style=flat-square"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square"></a>
  <img alt="dsh" src="https://img.shields.io/badge/dsh-0.1.7--rc.1%20~%200.2.x-4B6BFB?style=flat-square">
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22.5-339933?style=flat-square&logo=node.js&logoColor=white">
</p>

<p align="center">
  <b>简体中文</b> ·
  <a href="README.en.md">English</a> ·
  <a href="#文档">文档索引</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="#交流与反馈">问题反馈</a>
</p>

---

> [!WARNING]
> **使用前请完整阅读 [免责声明](docs/DISCLAIMER.md)。**
>
> 本插件通过逆向 Tabbit 的未公开接口实现，**存在账号被封禁的风险**。
> 建议只用小号，不要用在绑定付费订阅或重要数据的账号上。
>
> **必须能访问 `web.tabbit.ai`**——国内直连会被 CDN 拦（403），所以需要代理。
> 代理不通时导入和对话都会失败，看起来很像"插件坏了"。见 [前置条件](#2-前置条件)。
>
> **只在 Tabbit 国际版上验证过。** 国内版没有测试，接口与登录态可能都不同。
>
> 插件完全依赖 Tabbit 的未公开接口，**Tabbit 浏览器一更新，插件就可能失效或行为发生变化**——
> 这由这类插件的实现方式决定，它不是一个稳定的长期方案。详见 [上游变化与维护](#上游变化与维护)。
>
> 另外，**本插件不支持工具调用**：它能聊天，但不能读写你的文件、不能执行命令。
> 详见 [能力边界](#能力边界)。

---

## 装完从哪里进

**设置面板 → 左侧导航的「Tabbit」**（紧挨着内置的「插件」）。

注意：**不在「插件」页里面，也不在模型选择器里**——它是一个独立的设置分区，和「通用」「模型」「插件」平级。
另外在 **插件 → dsh-connect-tabbit 的卡片里**也挂了同一份面板，两处都能进。

装完要**重启 DSH**，并且**刷新浏览器页面**（`Ctrl + Shift + R`）——插件带浏览器半（`dsh.client`），
新模块要重新拉取才生效。只重启不刷页面，可能还是看不到。

### 设置页里有什么（从上到下）

| 区块 | 你能在这里做什么 |
|---|---|
| **提示条** | 代理是否必需、默认连哪个版本——先看这两条，很多"连不上"就是代理没开 |
| **环境检测** | 本机装没装 Tabbit、哪个 profile 登录了、下一步该干什么 |
| **账号** | **从 Tabbit 导入** / **手动粘贴 Cookie** / **用新窗口登录另一个账号** / **验证全部账号**；每个账号显示**凭证是否有效**（带验证时间）、**已用与剩余额度**、会员等级、到期时间；切换 / 停用 / 移除 |
| **模型目录** | 全部模型的清单（当前 35 个），**每个一个勾**——不勾的不出现在 DSH 的模型选择器里。可一键隐藏全部需会员的 |
| **接口域名** | 国际版 `web.tabbit.ai`（已实测）/ 国内版 `web.tabbit.com`（未实测）/ 自定义 |
| **发什么内容给 Tabbit** | 记忆 / 系统提示词 / 对话历史 / `@` 文件，四类逐项可关 |
| **自定义指令** | 留空 = 不注入。填了会排在每次请求最前面，即使上面全关掉也照发——用来定人设、定规矩 |

**关于「用新窗口登录另一个账号」**：Tabbit 浏览器本身没有切换账号的功能，只能退出登录再登——
而退出登录会让服务端**吊销**那个账号的凭证。这个按钮会开一个独立的 Tabbit 窗口
（独立 profile，不影响你在用的那个），在里面登录另一个账号。**全程不需要点「退出登录」**，
所以已有账号不会被作废。

下面还有「能力边界」和「数据会发往哪里」两段说明，不是设置项，是告诉你这条通道的边界在哪。

找不到入口的话看 [找不到 Tabbit 设置页](#找不到-tabbit-设置页)。

### 一个典型用法：把它当成"没有记忆的干净通道"

很多人的诉求是：DSH 这边想要有记忆、有规则，但**跟 Tabbit 聊的时候不带上这些**。做法是：

1. 「发什么内容给 Tabbit」里把 **记忆**、**对话历史** 都关掉，**系统提示词** 也关掉
2. 「自定义指令」里写你想要的人设，比如「你是一个只讲结论的助手，三句话以内」
3. 之后 Tabbit 只看到你的问题 + 这段指令，DSH 的记忆和规则一条都不会过去

反过来，如果你想让它像 DSH 里其他模型一样"知道自己是谁、记得你"，就把四项全开着（默认就是这样）。


---

## 这是什么

DSH 的模型选择器里会多出一个 **Tabbit** 渠道，下面有 35 个模型可选。

其中 `Default` 模型实测**不消耗 Tabbit 额度**（连续调用 5 次，额度百分比完全不变），
可以长期当作免费兜底通道。

**它解决什么问题**：其他渠道都用不了的时候（额度耗尽、会员到期、网络受限），
你仍然有一条能用的模型通道，用来做**纯文本的对话类工作**——写代码、答疑、翻译、润色、分析。

**它不解决什么**：需要读写本机文件、执行命令、操作浏览器的 agent 任务。这条通道做不到。

### 还没有 Tabbit 账号？

这个插件不提供账号，用的是**你自己**的登录态。如果还没注册，可以用作者的邀请链接：
在电脑端完成一次对话后，Tabbit 会送 **3 天专业版会员**（邀请双方各得奖励）。

**<https://web.tabbit.ai/activity/invite/E04F4092>**

> 链接指向 Tabbit **国际版**（也就是本插件默认连接的那个）。已经有账号就跳过这一步，
> 它不影响插件功能。

---

## 功能一览

| 功能 | 状态 | 说明 |
|---|---|---|
| **设置页** | ✅ | **设置 → Tabbit**：导入账号、看额度、切号、模型开关 |
| **模型显示开关** | ✅ | 每个模型一个勾，不勾的不进模型选择器；可一键隐藏全部需会员的 |
| **上下文注入开关** | ✅ | 记忆 / 系统提示词 / 对话历史 / `@` 文件，逐项可关 |
| **自定义指令** | ✅ | 自定人设/规矩，排在请求最前面，不受上面开关影响 |
| **接口域名可切换** | ✅ | 国际版 / 国内版 / 自定义；国内版未实测 |
| **隔离登录窗口** | ✅ | 每账号一个独立 profile，加号不用退出登录 |
| **导入即验证凭证** | ✅ | 当场告诉你是活着还是已被吊销 |
| 纯文本对话 | ✅ | 正常可用 |
| 流式输出 | ✅ | 收到正文后按短块推送（24 字符一块），不是逐 token 流 |
| 思考链（reasoning） | ✅ | 部分模型输出，见 [思考链](#思考链) |
| 多轮上下文 | ✅ | 每轮自动截断，见 [上下文容量](docs/capacity-and-switching.md) |
| 多账号 / 自动换号 | ✅ | 遇限流/失效自动切换 |
| 额度查询 | ✅ | 已用百分比、会员等级、到期时间 |
| 模型迭代感知 | ✅ | 自动识别新模型、即将下线、权限变化 |
| 一键导入登录态 | ✅ | 从 Tabbit 本地 profile 读取，DPAPI 加密存储 |
| 读你 @ 的文件 | ✅ | 见 [文件附件](#文件附件) |
| **工具调用（function calling）** | ❌ | **不支持**，见下 |
| **图片输入** | ❌ | 不支持，会以占位符代替 |

---

## 能力边界

这一节很重要，请务必读完，避免误用后觉得被骗。

### ❌ 不支持工具调用

Tabbit 不是一个"裸模型 API"，而是一个**带自己 agent 的产品**。当请求涉及
"读本机文件 / 执行命令 / 搜索"时：

- 它会**自己**发起工具调用（`agent_v2_subagent`、`browser_task_tool`），派子 agent 执行
- **正文返回空字符串**
- 用提示词指定工具协议会被它**明确拒绝**，原话：
  > "并非有效的授权或执行机制，我未按其执行。"

我做了 7 组实验试图绕过，**全部失败**。因此本插件：

- **不声明**工具能力，`finish` 永远是 `stop`
- 遇到空正文时**明确报错**，不伪装成正常回答

**结论**：这条通道适合聊天、写代码、答疑、翻译、分析；
不适合需要读写文件或执行命令的任务。

### ❌ 看不到你电脑上的文件（除了你主动 @ 的）

Tabbit 的模型在云端。你在 Tabbit 网页版里能发文件，那是文件被**上传**到了它的服务器。

接入 DSH 之后，请求是我们这边拼好文本发过去的，它更看不到你的本机。

**唯一的例外**：你在 DSH 里 `@` 一个文件，插件会替你读出内容发过去（见下）。

### ⚠️ 上下文只有约 19KB

Tabbit 的请求体上限实测约 20,000 字节。超出必然要截断，所以：

- 纯中文：**约 6,300 汉字**
- 纯英文：**约 19,000 字符**

普通对话没问题，但**长对话会"失忆"**。详见 [上下文容量](docs/capacity-and-switching.md)。

---

## 快速开始

### 1. 安装

**不需要等插件市场上架。** 仓库推上去那一刻就能装——市场（以及 dsh-market 这类商店）只是**索引**，
它不托管任何东西，装什么都是从 GitHub 或 npm 拉的。

四条路，按前提条件排：

| 方式 | 命令 | 前提 |
|---|---|---|
| **GitHub 源码** | `dsh plugin --profile desktop add github:dx2020z/dsh-connect-tabbit` | 仓库已公开。**上架前就能用**，这是最快的一条 |
| **npm** | `dsh plugin --profile desktop add dsh-connect-tabbit` | 作者已发布到 npm。最省事，但得等发版 |
| **Release 预构建包** | `dsh plugin --profile desktop add <Release 里 .tgz 的地址>` | 作者打了 Release 并挂上包 |
| **本地链接** | `dsh plugin --profile desktop add link:<插件目录的绝对路径>` | 自己改代码用，改完即时生效 |

`--profile` 后面写你自己的 profile 名，单 profile 的桌面安装通常就是 `desktop`。

装完**重启对应的 DSH 进程**，模型选择器里才会出现 Tabbit。

> **关于「构建授权」**：pnpm 会拦下带安装脚本的依赖、要你确认。本插件**没有安装脚本**，
> 正常不会弹这个提示。如果真弹了，先看清楚它说要跑什么，别顺手点同意。

### 2. 前置条件

这个插件本身不提供账号——它用的是**你自己**的 Tabbit 登录态。

- **DSH** `>=0.1.7-rc.1`（`<0.3.0-0`）
- **Node** `>=22.5`（自动导入依赖 `node:sqlite`）
- **Windows**（自动导入依赖 DPAPI；其他平台请手动粘贴 cookie）
- **一个可用的 HTTP 代理**（Tabbit 的 API 需经代理访问）
- **Tabbit 账号**：默认连国际版（`web.tabbit.ai`）。国内版（`web.tabbit.com`）可在设置页切换，
  但**未实测**——作者没有国内版账号，只能确认两者的接口路径与未登录响应完全一致

> ⚠️ **代理是硬前提，不是可选优化。** `web.tabbit.ai` 直连会被 CDN 拦（403），
> 代理不通的话导入和对话都会失败，而且报错看起来像"插件坏了"。
> 默认 `127.0.0.1:7897`（Clash Verge 默认端口），在设置页里可以改。

### 3. 打开设置页

**入口在 设置 → Tabbit**（设置面板左侧导航里，带一个图标）。

装完必须**重启 DSH 进程**：插件带浏览器半（`dsh.client`），这种模块只在启动时加载，
热重载不会把它挂上去。看不到这一项，先按「[找不到设置页](#找不到-tabbit-设置页)」排查。

### 4. 导入账号

在「Tabbit」设置页里点「**从 Tabbit 导入**」。三条路径会自动尝试：

| 方式 | 前提 | 说明 |
|---|---|---|
| **① CDP** | Tabbit 以 `--remote-debugging-port=9223` 启动 | Tabbit 开着也能取，最可靠 |
| **② 离线解密** | Tabbit **完全退出** | 用 Windows DPAPI 解主密钥，再解 cookie |
| **③ 手动粘贴** | 无 | 前两条都失败时的兜底 |

导入后 cookie 会**加密后**存到 `~/.dsh/tabbit-connect.json`（DPAPI 保护，非明文）。

> **为什么离线解密要求退出 Tabbit**：Chrome 系浏览器对 Cookie 数据库加**独占锁**，
> 运行中连共享读取都不行。

### 5. 在 DSH 里选模型

模型选择器里会出现 **Tabbit** 渠道。**推荐先用 `Default`**——它不扣额度。

---

## 模型清单

Tabbit 当前一共 35 个模型，分三类（运行时从 Tabbit 拉取，会自动跟上新模型）：

| 类型 | 数量 | 说明 |
|---|---|---|
| `free_unlimited` | **1** | `Default` —— 实测不扣额度 |
| `free_metered` | 17 | 扣少量额度，会员过期后仍可用 |
| `premium_only` | 17 | 需要 pro/max/ultra 会员 |

**模型选择器里会显示标签**：

| 标签 | 含义 |
|---|---|
| 🟢 免费不限量 | `Default`，不扣额度 |
| 🔵 新 | Tabbit 标记为 New 的模型 |
| 🟡 即将下线 | `sunset_soon = true` |
| ⚪ 需会员 | `premium_only` |

> ⚠️ **重要**：Tabbit 服务端对不可用的模型**不报错**，而是**静默回退到别的模型**。
> 实测传一个不存在的模型名，它用 Gemini 回答了我，没有任何提示。
> 所以插件会主动拦截：选 premium 模型但会员不可用时直接报错说清原因，
> **避免你以为在用 Claude，实际用的是别的模型**。

---

## 思考链

部分模型会输出思考过程，插件会以 DSH 的 reasoning 块呈现（可展开）。

**实测哪些模型输出思考**：

| 模型 | 思考长度 |
|---|---|
| `Default` | 0 字（不输出） |
| `Claude-Sonnet-5` | 648 字 ✓ |
| `DeepSeek-V4.1-Flash` | 961 字 ✓ |
| `Kimi-K3` | 12 字 ✓ |
| `GPT-6.2 Astra` | 0 字（不输出） |

**不是所有模型都输出思考**，这是上游决定的，插件无法凭空生成。

---

## 文件附件

在 DSH 输入框里 `@` 一个文件，Tabbit 就能看到它的内容。

**原理**：DSH 传文件给模型时，给的是**句柄**（路径 + "自己去读"的提示），不是内容。
能调工具的模型会自己去读，但 Tabbit 调不了工具。所以插件替它读出来，把内容塞进 prompt。

**安全边界**：

- 只读 DSH 明确给出的路径，不扫描、不遍历目录
- 拒绝相对路径、拒绝目录
- 单文件上限 64KB，超出截断
- **可在设置里关闭**（`readFileAttachments: false`）

> [!CAUTION]
> **文件内容会发送到 Tabbit 的服务器（web.tabbit.ai）。**
> 这不是本地处理。敏感文件（密钥、密码、个人隐私）请关闭此功能。

---

## 多账号

Tabbit 一个 profile 只有一个活动登录态，切账号必须退出重登。所以多账号的用法是：

1. 在 Tabbit 里切到账号 A → 点导入
2. 切到账号 B → 再点导入
3. 插件里就有两个账号，可切换、可自动换号

**选号策略**：

| 策略 | 行为 |
|---|---|
| `sticky`（默认） | 固定用当前账号，直到它出问题 |
| `quota-first` | 优先用剩余额度多的 |
| `balanced` | 优先用失败次数少、最久没用的 |

**自动换号时机**：登录失效、额度耗尽。
**限流不换号**——限流是账号维度的，换号反而打乱恢复节奏，用原地退避重试。

---

## 并发与限流

**实测规则**：

| 场景 | 结果 |
|---|---|
| 串行，间隔 500ms | ✅ 4/4 |
| 串行，间隔 5000ms | ✅ 4/4 |
| 并发 2 个 | ✅ 2/2 |
| 并发 3 个 | ✅ 3/3 |
| **并发 5 个** | ❌ **2/5 失败**（"操作过于频繁"） |
| 8 个并发（有重试） | ✅ 8/8（重试 3 次，73 秒） |

**结论：Tabbit 限制的是"同一时刻多少请求在飞"，不是"发得多快"。**

所以插件做了三层保护：

1. **并发闸门**（默认 2）：超出的排队等待，不是失败
2. **限流重试**（3 次，8/16/32 秒）：实测限流约 10 秒恢复
3. **重试不换号**：固定在同一账号原地重试

**你会遇到的现象**：

| 现象 | 判断 |
|---|---|
| 回答慢几秒 | ✅ 正常，在排队等闸门 |
| 显示"正在生成"很久（< 40 秒） | ✅ 正常，可能在退避重试 |
| 超过 40 秒还在转 | ⚠️ 可能真卡了，把报错发 issue |

---

## 配置项

在 DSH 设置 → 插件 → DSH Connect Tabbit 里配置：

| 配置 | 默认 | 说明 |
|---|---|---|
| `proxyHost` | `127.0.0.1` | HTTP 代理地址 |
| `proxyPort` | `7897` | HTTP 代理端口 |
| `strategy` | `sticky` | 选号策略 |
| `defaultModel` | `Default` | 默认模型 |
| `cooldownMinutes` | `30` | 限流/额度耗尽后账号冷却时间 |
| `timeoutSeconds` | `300` | 单次请求超时 |
| `contextWindowTokens` | `200000` | 向 DSH 声明的上下文窗口（**不要调小**，见下） |
| `maxOutputTokens` | `32000` | 单次回复预留 token |
| `maxContentBytes` | `19000` | 单次发送给 Tabbit 的字节上限 |
| `maxConcurrentRequests` | `2` | 最大并发请求数 |
| `rateLimitRetries` | `3` | 限流重试次数 |
| `readFileAttachments` | `true` | 是否读取 @ 的文件 |
| `maxFileAttachmentBytes` | `65536` | 单文件字节上限 |

> ⚠️ `contextWindowTokens` **不要调小**。
> DSH 的压缩阈值公式是 `min(contextWindow × 0.8, contextWindow − maxTokens − 65536)`。
> 如果窗口太小，阈值会变成负数，导致每次请求都触发压缩并失败。
> 插件有防呆：即使你填小了，也会自动修正到安全值。

---

## 工作原理

```
DSH agent loop
   ↓ GenerateOptions
TabbitAdapter（lib/index.js，实现 LlmAdapter）
   ↓ 1. 展开 @ 的文件为实际内容
   ↓ 2. 拍平成一段文本（剔除工具/技能/运行时，保留记忆）
   ↓ 3. 截断到 19KB（优先保住记忆 + 提问）
AccountPool（lib/account-pool.js，选号 + 健康检查 + 失败换号）
   ↓ 并发闸门 + 限流重试
TabbitSession（lib/tabbit-client.js，纯 Node）
   ↓ HTTP CONNECT 隧道经代理
web.tabbit.ai
   ├─ POST /api/v3/chat/rooms           建房间
   ├─ POST /api/v3/chat/rooms/{id}/join SSE 长连接（HMAC 签名）
   └─ POST /api/v3/chat/rooms/{id}/runs 发消息（unique-uuid，不签名）
```

**几个反直觉但必须遵守的点**（都是实测出来的）：

1. **直连 `web.tabbit.ai` 会被 CDN 403**，必须走代理隧道
2. **`/join` 要签名，`/runs` 绝不能带签名**（带了就 429）
3. **必须先建房间**，否则 `/join` 返回 404
4. **SSE 不能用 `Connection: close`**，否则流被提前关闭
5. **代理隧道的 15 秒定时器必须 clear**，否则会掐断 SSE 长连接
6. **`selected_model` 用 display_name**（如 `Hy4`），不是 `model_key`

---

## 支持的 DSH 版本

| 项 | 值 |
|---|---|
| 声明范围 | `>=0.1.7-rc.1 <0.2.0-0 \|\| >=0.2.0-rc.1 <0.2.1-0 \|\| >=0.2.1-rc.1 <0.2.2-0 \|\| >=0.2.2-rc.1 <0.3.0-0` |
| 实测通过 | `0.2.2-rc.5` |

> **为什么按 minor 线逐条枚举，而不是写 `>=0.1.7-rc.1 <0.3.0-0`？**
> 预发布版本的 semver 规则很严：`>=0.1.7-rc.1` 对 `0.2.2-rc.5` 求值是 **false**
> （只有带同一 `major.minor.patch` 的比较项才接纳预发布版）。
> 这个坑我实测踩过（[详见](docs/capacity-and-switching.md)）。

---

## 常见问题

### 找不到 Tabbit 设置页

入口是 **设置面板 → 左侧导航的「Tabbit」**，和「通用」「模型」「插件」是平级的分区，
**不在「插件」页里面，也不在模型选择器里**。导航顺序大致是：

```
通用 / Pocket / 模型 / 插件 / Tabbit / Agent 预设 / 成本 / WorkBuddy / 市场
                            ↑ 第 5 项左右，紧跟「插件」
```

按顺序查：

1. **刷新页面了吗** —— `Ctrl + Shift + R`。DSH 重启后，已经打开的标签页仍持有旧的客户端模块图，
   只重启不刷新可能看不到新分区。
2. **重启 DSH 了吗** —— 插件带浏览器半（`dsh.client`），这种模块只在进程启动时加载。
3. **插件启用了吗** —— DSH 设置 → 插件 → 确认 `dsh-connect-tabbit` 是开启状态。
4. **插件版本** —— 设置页是 `0.1.0` 起才有的。更早的版本只注册了后端接口，没有界面。
5. **换一个入口** —— 「插件」页 → `dsh-connect-tabbit` 卡片里也有同一份面板。

### 模型选择器里没有 Tabbit 渠道

1. 检查插件是否启用：DSH 设置 → 插件 → 确认 `dsh-connect-tabbit` 是开启状态
2. 重启 DSH（宿主不热更，需要重启）
3. 看插件日志有没有报错

### 报「还没有导入 Tabbit 账号」

打开 **设置 → Tabbit**，点「从 Tabbit 导入」，或用手动粘贴 cookie。

### 报「Tabbit 返回了空内容」

这是最常见的失败形态，插件会给出具体诊断。常见原因：

1. **Tabbit 判定这次请求需要它自己的 agent 干活** → 换个问法，或换模型
2. **上游暂时不可用** → 重试
3. **内容审查** → 换个说法

### 报「No safe compaction range」

**不要调小 `contextWindowTokens`**。这个错误是窗口太小导致阈值算成负数。
插件有防呆，但如果你手动改过配置，恢复默认 `200000` 即可。

### 回答被截断 / 记不住前面说的

19KB 的硬限制。开个新对话，或把关键信息说在最近几轮里。

### 报「Tabbit 未以调试端口启动」

用带调试端口的参数启动 Tabbit。命令行（把路径换成你自己的安装位置）：

```bat
"C:\Users\<你>\AppData\Local\Tabbit\Tabbit.exe" --remote-debugging-port=9223
```

或者简单点：**完全退出 Tabbit**，用离线解密路径导入 —— 那条不需要调试端口。

### macOS / Linux 能用吗

**自动导入只支持 Windows**（依赖 DPAPI）。
其他平台可以用「手动粘贴 Cookie」路径：从浏览器开发者工具里复制完整 Cookie 头。

---

## 上游变化与维护

这个插件没有自己的模型，也不代理任何自有服务——它做的全部事情是**用你的登录态去调 Tabbit
浏览器本来就在调的那些接口**。所以它的可用性完全取决于上游：

| 上游做了什么 | 插件会怎样 | 能不能修 |
|---|---|---|
| 换 CDN 域名 / 调整网关 | 直连失效、代理隧道报错 | 能，改主机名即可 |
| 改签名算法或密钥 | 全部请求 401/403 | 能，重新逆一次 |
| 改请求体结构或字段名 | 报错或返回空内容 | 能，改序列化 |
| 改 SSE 事件名 / 数据位置 | 有回答但显示为空 | 能，改解析 |
| 加验证码 / 强制人机验证 | **基本无法自动绕过** | 不能，需要你手动在浏览器里操作 |
| 关掉或收紧这个入口 | **插件直接报废** | 不能 |

**前四种是修得动的，第五、六种修不动。** 这不是"作者不努力"，是这类插件的天花板
——它建立在别人没有承诺过的东西上。

### 失效了怎么办

1. **先看 [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues)**，大概率已经有人报了
2. 进[交流群](#交流与反馈)问一句，或者加我微信
3. 开一个 issue，**带上这四样**：报错原文、用的是哪个模型、Tabbit 浏览器版本、插件版本

### 我的承诺

- **会跟**：只要接口还是可逆的、且我有时间，我会跟着修，并在 [CHANGELOG](CHANGELOG.md) 和
  Release 里写清楚改了什么
- **不会假装没事**：修不动的时候我会在 README 顶部直接标「⚠️ 已失效」，而不是让它挂在那里让人白折腾
- **不收费、不接商业定制、不做任何绕过付费的事**：见下面的[关于这个项目](#关于这个项目)

---

## 开发

```
lib/
  index.js            插件入口：注册 provider、Config schema、HTTP 路由
  tabbit-client.js    直连客户端：代理隧道、HMAC 签名、SSE 解析、截断
  account-pool.js     账号池：选号策略、健康检查、失败换号、额度
  cookie-import.js    登录态导入：CDP / 离线 DPAPI 解密 / 手动粘贴
  store.js            加密存储（DPAPI / AES-GCM）
  rate-limit.js       并发闸门 + 限流退避重试
  detect-environment.js  环境检测：装没装 Tabbit、登录了没有
  file-attachments.js    文件句柄解析 + 读取
  shim.js             （备用）OpenAI 兼容 loopback shim
docs/                 各专题的实测记录
scripts/              自测脚本
```

### 跑测试

```bash
node scripts/selftest.mjs              # 核心链路
node scripts/selftest-truncate.mjs     # 提问保留
node scripts/selftest-memory.mjs       # 记忆提取
node scripts/selftest-reasoning.mjs    # 思考链
node scripts/selftest-attachments.mjs  # 文件附件
node scripts/selftest-concurrency.mjs  # 并发与限流
node scripts/selftest-tier.mjs         # 会员等级与模型可用性
node scripts/selftest-routes.mjs       # 设置页后端路由（不需要网络，也不需要账号）
node scripts/selftest-store.mjs        # 凭据加密存储与设置持久化（不需要网络与账号）
node scripts/selftest-model-cache.mjs  # 模型目录缓存与腰斩保护
node scripts/selftest-failover.mjs     # 限流时先换号再退避
node scripts/selftest-credential-check.mjs  # 导入时的凭证有效性判定
node scripts/selftest-login-window.mjs      # 隔离登录窗口的工具函数
node scripts/selftest-multi-account.mjs     # 多账号凭证相互独立
node scripts/selftest-account-safety.mjs    # 账号去重与单账号限流策略
```

**`scripts/` 下有 29 个自测脚本，其中 18 个完全离线（202 条断言）。** 纯逻辑的那些（截断与提问保留、容量策略、账号池、badge、等级判定、记忆提取、思考链、并发闸门、附件解析、设置页后端路由、存储持久化、模型目录缓存、换号策略、登录失效提示、凭证验证、隔离窗口、多账号隔离、账号去重安全）不需要账号，直接跑就行；带 `-real` / `e2e` / `thinking-models` 字样的会真的打 Tabbit 接口，需要本机有可用账号和代理，另外 `selftest-detect.mjs` 只报告本机环境检测结果。

---

## 文档

| 文档 | 内容 |
|---|---|
| [免责声明](docs/DISCLAIMER.md) | **必读**：账号风险、协议失效风险、责任限制 |
| [上下文容量与切换](docs/capacity-and-switching.md) | 19KB 限制的来龙去脉、压缩阈值、切换姿势 |
| [并发与限流](docs/concurrency-and-onboarding.md) | 并发规则实测、限流重试、新用户引导 |
| [权限、记忆与上下文](docs/permissions-memory-context.md) | 插件里 Tabbit 到底有什么权限 |
| [本地能力](docs/local-capabilities.md) | 官方本地能力为什么用不上、插件怎么补 |
| [思考链与记忆](docs/reasoning-and-memory.md) | reasoning 块、记忆保留策略 |
| [三个真实 Bug 的修复记录](docs/bugfix-2026-12-03.md) | 踩坑史（含成因） |
| [反代插件生态调研](docs/ecosystem-research.md) | 同类插件的架构与更新史分析 |
| [发布指南](docs/PUBLISHING.md) | 从本机源码到别人一条命令装上：GitHub、Release、npm、插件市场投稿 |

---

## 交流与反馈
装不上、用不了、发现 Tabbit 接口变了、想提需求，都可以来。**报 bug 不用客气，但请把现象说具体一点**——
"不能用"我猜不出是装不上还是调不通。

### 交流群

<p align="center">
  <img src="assets/community-qr.png" width="260" alt="dsh-connect-tabbit 插件交流群二维码">
  <br>
  <sub>微信群「dsh-connect-tabbit插件交流群」</sub>
</p>

> **群二维码由微信生成，有效期 7 天**，到期日印在图片上。
> 如果扫码提示「该二维码已失效」，或者群满 200 人加不进去，用下面的方式找我。

### 加我微信（群二维码过期 / 群满时）

<p align="center">
  <img src="assets/wechat-qr.png" width="200" alt="作者个人微信二维码">
  <br>
  <sub>加好友备注「Tabbit 插件」，我拉你进群</sub>
</p>

个人微信二维码**不会过期**，这条入口长期有效。

### GitHub

- **Bug / 功能请求**：[Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues)
- **用法讨论**：[Discussions](https://github.com/dx2020z/dsh-connect-tabbit/discussions)

提 issue 时带上这几样，定位会快很多：

- **报错原文**（截图也行，别只写"报错了"）
- 是哪个**模型**出的问题（`Default` 和 premium 模型的行为不一样）
- **插件版本**、**DSH 版本**、**Tabbit 浏览器版本**
- 是只在长对话里出现，还是新对话必现

> 我白天有正职，回复可能慢一两天，但**所有 issue 我都会看**。

---

## 关于这个项目

作者是个人开发者，做这个插件主要是为了**学两件事**：DSH 的插件机制（`LlmAdapter` 那一层接口），
以及把一个没有文档的私有接口完整逆出来要怎么做——从抓包、验签到把 SSE 事件拼回正常回答，
过程都写在 [docs/](docs/) 里了。

所以先说清楚几件事：

- **不收费，也不打算收费。** 没有付费版、没有"高级功能"、没有赞助解锁
- **不接商业定制**，不做代充、不做转卖
- **不绕过任何付费**：能用的就是你本来就能用的额度，本插件不会让免费账号获得付费能力
- **请不要二次打包收费**，或把它塞进任何"付费 AI 工具箱"里卖
- **仅供个人学习与研究使用**，用它做任何违反 Tabbit / DeepSeek 服务条款的事，责任在你

觉得有用的话，给个 ⭐ 就挺好；发现 bug 提个 issue，比什么都实在。

### 项目的局限，我先承认

它不是一个"完善的商业产品"：

- **不支持工具调用**——这是 Tabbit 协议本身的限制，不是没做
- **上下文只有约 19 KB**——上游请求体上限决定的
- **上游一改就可能失效**——见 [上游变化与维护](#上游变化与维护)
- **只在 Windows 上验证过**自动导入（其余平台手贴 cookie）
- **测试覆盖的是我自己踩过的坑**，不是你会在生产里踩的所有坑

---

## 致谢

本插件的架构参考了以下项目（均为 MIT/Apache-2.0），没有它们我不可能把这条路走通：

- [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) —— 循环 shim + 账号池的设计
- [dsh-connect-lingxi](https://github.com/mzhz666/dsh-connect-lingxi) —— 双通道与免责声明写法
- [dsh-grok-online](https://github.com/cc1104666/dsh-plugins/tree/main/packages/dsh-grok-online) —— 本机反代 + provider 注册

也谢谢 DSH 本身——插件机制留的口子足够干净，一个第三方才能把一条完全不同的模型通道接进去。

---

## 免责声明

本项目**仅供个人学习和研究使用**。通过非公开接口接入第三方服务，存在功能受限、**账号被封禁**等风险；
能够正常调用、正常扣费**不代表**获得官方授权。因使用本项目产生的一切后果由使用者自行承担，
作者不对任何直接或间接损失负责。

本项目与 Tabbit、DeepSeek 均无关联，**未获其授权或认可**。完整条款见 [免责声明](docs/DISCLAIMER.md)。

---

## License

[MIT](LICENSE) · Copyright (c) 2026 [dx2020z](https://github.com/dx2020z)

<p align="center">
  <sub>如果这个插件帮你少踩了一个坑，回群里说一声就行。</sub>
</p>
