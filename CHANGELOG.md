# 更新日志

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.3.1] - 2026-12-26

修复**启动阻塞事故**：0.3.0 在插件激活阶段发网络请求（带逐账号健康检查的模型目录
刷新），代理一抖就是 15s × 账号数的串行超时，把 DSH 宿主启动的 60 秒预算吃光
（实测 5 次 `host.start.failed`）；且传输层故障把所有账号冷却 30 分钟，
错误伪装成「没有可用账号」，引导用户去排查账号而非代理。

### 修复（启动与网络彻底解耦）

- **激活阶段零网络请求**：模型目录延后 5 秒再拉（计时器 `unref`，插件卸载时清理）。
  旧实现 `apply()` 里直接 `void refreshModels()` → `withFailover`（默认 `healthCheck=true`
  → `pickHealthy` 串行探测最多 5 个账号，每个一次 CONNECT 超时 15 秒）。
- **公开端点不再探活**：模型目录是公开端点（任意 cookie 甚至空 cookie 都能拿到），
  旧实现却走带健康检查的换号路径。现在启动走「轻量直连」：不经账号池、不做健康
  检查、**单次请求**（启动期网络请求总数 = 1，不随账号数增长），CONNECT ≤2s、
  整请求 ≤3s 硬预算；失败保留磁盘缓存，5 分钟内不重试。手动刷新 / 切域名也改走
  `healthCheck:false`。零账号用户现在也能拉到模型目录（dummy 会话）。
- **三段超时全部有界且可取消**（`lib/tabbit-client.js`）：
  - TLS 握手加 10s 超时 —— 旧代码 CONNECT 通了但 TLS 卡住会**永久挂起**
    （`request()` 与 `chat()` 的 SSE 路径都是；SSE 的响应超时逻辑不变）；
  - 响应超时改为 **reject** —— 旧代码 `setTimeout(res, timeoutMs)` 用 resolve，
    超时后走「响应格式异常（无头部结束标记）」分支掩盖真实原因，且定时器泄漏 60 秒；
  - 任何一段失败都会 destroy 底层 socket。

### 修复（错误分类：网络故障 ≠ 账号故障）

- **传输层错误单独标记**：新增 `transportError()` / `isTransportError()`。
  连接建立失败（代理不通 / TLS / 连接拒绝）→ 账号池**立即放弃整轮探测**、
  绝不冷却账号、不记 failCount，抛「网络不可用（代理/连接问题）……请检查代理配置」，
  不再伪装成「没有可用账号（全部禁用/冷却/…）」。
- **响应级超时不判死整轮**：连接通但响应慢 → 不冷却、不标 transportDown，
  换下一个账号继续探（别的账号可能正常）。
- **`isTransportError` 对带 HTTP status 的错误一律不判传输层**：部分错误文案会嵌入
  上游响应原文，网关 5xx 正文里的「超时/代理」字样不能把限流/额度错误洗白。
- 探测加总预算（默认 8s）与单次探测超时（8s），预算耗尽即停；
  quota-first 选号的探额度也改用 8s 短超时。
- **有意保留**：探测遇到**非传输层**的账号维度失败（如额度接口瞬时 5xx）仍冷却
  30 分钟（与 0.3.0 一致，避免反复撞同一个坏账号）。

### 新增

- 环境变量 `TABBIT_PROXY_HOST` / `TABBIT_PROXY_PORT` **显式覆盖**设置页的代理配置
  （无人值守 / 便携环境用；不设则行为与原来完全一致）。
- 新增自测 `scripts/selftest-startup-budget.mjs`（16 条，完全离线）：本地 mock CONNECT
  代理 + 现场自签证书，行为级验证三段超时、传输层故障不冷却、响应超时可换号、
  轻量拉取端到端「TCP 连接数 = 1」，静态断言钉住启动路径形态。

### 兼容性

- `engines.dsh` 与 peer `@deepseek-ai/dsh-llm` 改为一条宽带
  `>=0.1.7-rc.1 <0.5.0-0`：DSH 0.2.x / 0.3.x / 0.4.x（含各自 rc）都能安装。
  触发背景：0.4.0-rc.1 的宿主以 engines 范围拒绝安装已发布的 0.3.0。
  根因修正：宿主的安装期校验带 `includePrerelease: true`
  （`dsh-app-boot` 的 plugin-compatibility，读宿主源码确认）——预发布按普通
  比较参与匹配，一条宽带即全覆盖；本插件此前的「逐 minor 分段」与
  `check-peer-range` 工具都按严格 node-semver 实现，尺子与宿主不一致。
  `check-peer-range.cjs` 已改为对齐宿主语义（`--strict` 可切严格对照），
  宽区间已逐版本验证：`0.1.7-rc.1`、`0.2.2-rc.5`、`0.3.0-rc.1`、`0.3.5`、
  `0.4.0-rc.1`、`0.4.5` 匹配；`0.5.0-rc.1` 正确拒绝。
  **0.3.x / 0.4.x 只保证能装，运行时未实测**——代码层面已做防御（`connection`
  可选读取、`locale` 软依赖）；若运行异常，请提 issue 并注明 DSH 版本。

## [0.3.0] - 2026-12-22

适配 **Tabbit Browser 2.0.50.0**（多 profile 登录）与未来模型改名。

### 新增

- **多 profile 导入**：Tabbit 2.0 起同一台机器可以登录多个账号
  （独立 Chromium profile：`Default` / `Profile 1` / …，各带自己的 cookie 与区域）。
  设置页的「环境检测」会列出每个 profile 的登录标识（邮箱/手机脱敏串）与区域，
  导入时可以选择导入哪一个。
  - `cookie-import.js`：`findProfile(root, name)` 新增可选的 profile 参数；
    新增 `listProfiles(root)`、`hostForProfile(root, profile)`。
  - `/import` 接受 `{ profile }`。
  - 账号对象新增 `profile`（来源 profile）与 `host`（该账号的 API 域名）。
  - 自动恢复（登录态失效后重读浏览器）也按 profile 逐个尝试，不再只读 Default。
- **模型稳定 id**：DSH 选择器里的模型 id 改用 Tabbit 的 `model_key`
  （`mdl_xxxxxxxx`），而不是 `display_name`。
  背景：Tabbit 2.0.50 把 `Claude-Sonnet-5.5` 改名成 `Claude Sonnet 5.5`（连字符变空格），
  用 display_name 当 id 会让已选中的模型突然失效。
  - 新增导出 `modelKeyOf(m) = m?.key || m?.id`。
  - 发出的 `selected_model` 仍然用当前 display_name（`wireModel`）。
  - 旧的 `hiddenModels`（存的是 display_name）启动时自动迁移到 key 并落盘。
  - **旧会话兼容**：新增 `findModel(models, id)` —— 先精确匹配 key / id / name，再按
    归一化名字匹配（去符号、小写；只有唯一命中才认）。升级前 DSH 会话里存的旧
    display_name（如 `Claude-Sonnet-5.5`）仍能找到改名后的模型。
  - 兼容旧调用方传 display_name（resolveModel / stream / `/test` / `/toggle-model` 都走 `findModel`）。
  - 不指定 profile 时按 profile 逐个尝试：只登录了 Profile 1（Default 没登录）也能导入，
    并把实际读到的 profile 记进账号，供自动恢复时精确匹配。

### 兼容性（新旧版本都可用）

- **`connection` 从硬注入改为可选读取**：`ctx.inject(['connection','webServer'], cb)` 的
  `connection` 是硬依赖 —— Cordis 在服务缺失时不激活回调（实测：只有 `webServer` 的上下文里
  `cb` 根本不执行），老版本 DSH 没有 `connection` 服务会让整个设置页 404。
  现在只 inject `webServer`，用 `scoped.get('connection')` 按请求读取；没有该服务时
  自动回退到同源校验，该服务后加载出来后自动恢复走宿主准入层。
- **客户端的 `locale` 从硬注入改为软依赖**：`inject: ['slots']`，locale 用
  `ctx.get('locale')` 读取；没有则嵌套 `ctx.inject(['locale'])` 等它出现；都没有时
  退回内置中文，设置页照样渲染（不会整个消失）。
- **未指定 profile 的自动回退**：`importFromTabbit` 不传 `profile` 时按 Default → Profile N
  依次解密，取第一个能读出有效登录态的 profile（解决「只有 Profile 1 已登录、Default 未登录」
  时旧前端只发 `{}` 导不进来的问题）。返回结果带实际 `profile` 名。

### 修复

- **`client.js` 访问未注入的 `locale`**：`inject: ['slots']` 而 apply 里直接访问 `ctx.locale`，
  Cordis 4.1 抛 `cannot get property "locale" without inject`，文案注册永远失败、
  降级回内置中文。改为软依赖读取（见下面「兼容性」），不改 inject 列表：避免旧宿主
  没有 locale 服务时整个设置页消失。
- **CDP 读 cookie 的域名过滤漏 `.com`**：只匹配 `tabbit.ai`，读不到国内版
  （`web.tabbit.com` / `skills.tabbit-ai.com`）的 cookie。已扩到 `.ai` / `.com` / `tabbit-ai.com`。
- **环境检测的账号名读的是占位**：`Preferences.account_info[].email` 实际是 `xxx@tab.com`
  占位；改读 `Local State` 的 `profile.info_cache[..].tabbit_account_menu_info.login_contact`
  （真实的脱敏邮箱/手机），并带上 `region`。
- **`x-req-ctx` 旧版本指纹**：删掉了写死的 `1.24.11(10124011)`。
  实测服务端不校验这个头（带/不带/乱填，`/proxy/v1/model_config/models` 都 200）。
- **`defaultProfileRoots` 重复项**：`Tabbit\User Data` 在数组里出现两次，
  `listProfiles()` 会返回重复 profile（设置页 `<select>` 重复 option / React key 冲突）。
- **`hostForProfile` 的 host 推断**：`importFromTabbit` 的**离线路径**不传 host 时按
  profile 的 `tabbit.profile.region` 推断（intl → `web.tabbit.ai`，cn → `web.tabbit.com`）；
  CDP 路径不读 profile/region，走 CDP 时 host 仍按 cookie 所在域推断。自动恢复也因此
  不再错用全局 host。
- **指定 profile 时跳过 CDP**：CDP 的 `Network.getAllCookies` 读的是当前实例的 profile，
  与 `profile` 参数无关 —— 选了 Profile 1 却先走 CDP 会导入成 Default。现在指定 profile
  时只走离线解密；profile 名也校验 `Default|Profile N`（防 `../` 越出 User Data 根）。
- 新增账号字段（本次引入 `account.host` / `account.profile` 时踩到并修正的坑）：
  - `/import` 存 `effectiveHost`（`body.host || imp.host || apiHost()`）—— 若像最初那样
    只存 `normalizeHost(body.host) || null`，选 cn 的 Profile 1 时 body 只有 `{profile}`，
    会话会回落到全局 `.ai` 域名，导入显示有效、一聊天 401。
  - `/set-host` 不清空 `account.host`：来源域是账号的固有属性（cn 的 token 只对
    `.com` 有效），清掉会让 cn 账号永久失效。全局切换只影响没有来源域的账号。
  - `/login-window` 存入账号的 host 与探测时用的 host 统一。
  - 前端「接口域名」区文案说明：profile 账号用自己的来源域。

### 测试

- 新增 `scripts/selftest-profiles-and-modelkeys.mjs`（15 条）：
  - profile 枚举 / 指定 / 不传时回退 / 不存在；region → host 推断；
  - modelKeyOf 优先 key、改名后仍能定位；
  - guard 复核抓到的 5 个回归点（defaultProfileRoots 去重、listProfiles 去重、
    `/import` 存 effectiveHost、persistApiHost 不清 account.host、hiddenModels 迁移落盘）。
- 变异测试：改回 `modelKeyOf` 返回 id → 红 1；`findProfile` 忽略 name → 红 2；
  改回 `/import` 存 null host 或 persistApiHost 清 host → 各红 1。

### 文档与素材

- **微信群二维码更新**（旧码 12-10 过期 → 新码 12-29 到期，`assets/community-qr.png`）。
- 模型数量同步：`README.md` / `README.en.md` / `docs/DETAIL.md` / `docs/PUBLISHING.md`
  写「35 个 / 17 + 17」→「36 个 / 17 + 18」；`docs/DISCLAIMER*.md` 的「其余 33 个」→「35 个」。
- `README*` 新增多 profile 导入说明（「导入账号」「想加第二个账号」两节）；
  `docs/concurrency-and-onboarding.md` 的「能否识别多账号」一节更新为 Tabbit 2.0
  的 profile 信息（`login_contact` / `region` / 可选 profile 导入）。
- 修正 `README*` 里过时的自测数字：「29 个脚本 / 18 个离线 / 202 条断言」→
  「35 个 / 25 个离线 / 279 条断言」（实测）。

### 已知未修（沿用 0.2.2 的清单，未在本次范围内）

- `lib/store.js` 解密失败时 `__loadError` 无人消费，`saveStore` 会覆盖原密文。
- `/state` 调的 `windowState()` 会 taskkill 进程树（只读语义下杀进程）。
- `installExitHandlers` 从未被调用。
- `onRetryNotice` / `onAttachmentNotice` 从未被赋值；`final.note` 没被读出到输出。
- `selftest-badge` / `selftest-reasoning` 仍复制生产逻辑。
- `lib/shim.js` 死代码。

### 环境备注

- 本次开发时用户的 Tabbit cookie 已过期（12-17），所以需要真实账号的测试
  （`selftest-pool` / `selftest-tier` / `selftest-concurrency` / `selftest-adapter-flow` /
  `selftest-badge`）失败是**环境原因**（401），不是回归。
- DSH 桌面版仍是 2.0.24-next（核心 0.2.2-rc.5）；12-20 的 2.0.29 升级因 7-Zip 解压
  失败（exit code 2）没有装上。

## [0.2.2] - 2026-12-10

> ⚠️ **0.2.1 是坏的，请直接用 0.2.2。**
> 0.2.1 里 `ctx.inject(['webServer'])` 漏写了 `connection`，而在注入作用域外访问
> `ctx.connection` 会抛错（不是返回 undefined），导致 `/api/tabbit-connect/*`
> **所有接口 500**，设置页整页打不开。0.2.2 修好了它。

### 修复（严重）

- **`inject` 漏写 `connection` 导致设置页全部 500**：改成
  `ctx.inject(['connection', 'webServer'])`，并从 `scoped` 取服务、包 try/catch。
  在作用域外访问注入服务是**抛错**而不是返回 `undefined`，这一点写错时表现是
  「整页 500」而不是「降级」。
  → 新增回归断言：**必须检查 `inject` 列表本身**。0.2.1 的
  `selftest-route-guards` 只有 8 条、且断言的是 `Reflect.get(ctx,'connection')`
  ——而坏代码正好长这样，静态正则把 bug 当成了正确答案。现在 17 条，
  对 0.2.1 那份代码跑会红 5 条。

- **换号判据把单账号用户打进 30 分钟冷却**（0.2.1 引入的回归）：
  判据从 `candidates.length > 1` 改成 `shouldSwitchAccount(candidates, current?.id)` 时，
  没处理 `currentId === undefined`。而 `AccountPool.activeId` 初始就是 `null`，
  `rebuild()` 只在「active 仍存在」时才赋值，所以 **DSH 每次重启后的第一个请求**
  都是这个状态 → 单账号被误判成「有别的号可换」→ 走 withFailover →
  `markFailure` 把唯一的号冷却，而冷却后的错误不是限流形状，
  `retryOnRateLimit` 直接放弃重试。
  现在：`!currentId` 时要求 `list.length > 1` 才换号。

- **四个端点「缺字段就按默认值执行」**（静默做错事）：
  | 端点 | 原行为（实测） | 现在 |
  |---|---|---|
  | `/set-models {}` | 隐藏配置 10→0 被清空 | 需 `visible` 为 boolean |
  | `/set-custom-prompt {text:12345}` | 已存指令被删 | 需 `text` 为字符串 |
  | `/toggle {id}`（缺 enabled） | 账号被**停用** | 需 `enabled` 为 boolean |
  | `/set-host {}` | 域名静默重置回默认 | 需 `host` 为字符串 |

  根因是 `readJson` 的 `catch { return {} }`——把所有「缺字段」退化成「用默认值」。
  现在解析失败直接抛 400；非对象（数组/字符串）也拒；并加了 64 KB 请求体上限
  （原来 `for await` 无上限，本机进程可撑爆内存）。
  外层 `catch` 改为尊重 `e.status`，否则 400 会被报成 500。

### 修复（数据安全）

- **`userId` 缺失时按它去重会连带删号**：三处账号去重都写
  `filter(a => a.userId !== incoming.userId)`。当 `incoming.userId` 是 `undefined` 时，
  `a.userId !== undefined` 对所有「也没有 userId」的账号都成立为真 → 把它们一起删掉。
  已抽成 `upsertAccount()`，三处统一调用。

### 测试

- **`selftest-account-safety` 从「假测试」改为绑生产代码**：原先自己写了一份
  `function upsert(...)` 复制逻辑，改坏 `lib/index.js` 它照样全绿。
  现在 import 生产的 `upsertAccount` / `shouldSwitchAccount`，15 条用例。
  变异测试验证：把去重改回毁数据写法 → 红；把换号判据改回不处理 `undefined` → 红 2 条。
- `selftest-route-guards` 8 → 17 条，新增：`inject` 列表断言、四个端点的入参校验、
  `readJson` 不再吞异常、请求体上限、`catch` 尊重 `status`。

### 已知未修（记录在案，下个版本处理）

- `selftest-badge.mjs` / `selftest-reasoning.mjs` 同样在测试里复制了生产逻辑（`badgeOf`、
  `slimSystemPrompt`），对生产代码零约束。
- `installExitHandlers` 从未被调用（注释里说的「DSH 退出时兜底关窗」不存在），
  DSH 被强杀时隔离 profile 的 Tabbit 进程会残留。
- `lib/store.js` 解密失败时 `__loadError` 无人消费，下一次 `saveStore` 会覆盖原密文
  → 账号永久丢失。
- `/state` 是只读端点，但它调用的 `windowState()` 在「看不到窗口」时会 taskkill
  整棵进程树——只读语义下杀进程。
- `onRetryNotice` / `onAttachmentNotice` 从未被赋值，所以「正在重试」「已读取附件」
  的提示永远不会显示；`final.note`（超时截断说明）也没有被读出到输出。
- `lib/shim.js` 全文件无引用（7.4 KB 死代码，仍随包发布）。

## [0.2.1] - 2026-12-09

### 安全

- **设置页接口接入 DSH 宿主准入层**：路由前面加了
  `Reflect.get(ctx, 'connection').requestRejection(req)`。
  原来只靠 `isSameOrigin`（比较 `Origin.host === Host`），而这两个请求头
  都由调用方自己填——本机任意进程伪造一致的值即可通过
  （实测：把两者都写成 `attacker.example`，请求照样返回 200）。
  宿主准入层会额外要求「已认证的 live Peer」，伪造不了。
  `isSameOrigin` 保留作兜底（旧版 DSH 没有 `connection` 服务时仍有保护）
- 取 `connection` 服务必须用 `Reflect.get(ctx, 'connection')`：DSH 的 `ctx`
  是带解析逻辑的代理，直接写 `ctx.connection` 拿不到（官方内置插件同样这么取）

### 修复

- **`/remove` 静默成功**：原来不校验 `body.id`，`a.id !== undefined` 恒为真，
  于是一个账号都不会删，接口却照样返回 `{ ok: true }`，界面显示「已删除」。
  实测 `POST {}` 返回 200 而数据没变。现在：id 缺失 → 400；
  id 不存在 → 404；成功时回显 `removed` 便于排查

### 测试

- 新增 `scripts/selftest-route-guards.mjs`（8 条），锁住上面两道闸。
  两个变异测试验证过：删掉准入层 → 2 条红；删掉 id 校验 → 1 条红

### 文档

- `docs/DISCLAIMER.md` / `DISCLAIMER.en.md` 的「本地网络行为」一节改为与现状一致：
  设置页接口要过 DSH 宿主的连接准入层，跨源再拦一道 403。
  原文只说「只接受同源请求」，那道闸是可以被伪造请求头绕过的，描述已不完整。
  英文版此前**整段缺失**这条说明，一并补上

## [0.2.0] - 2026-12-09

### 新增

- **账号窗口开关**：设置页每个账号多两个按钮「浏览器里打开 / 关闭窗口」，
  用该账号自己的 profile 打开一个独立的 Tabbit 窗口。DSH 退出时自动关闭，
  并清掉残余进程（实测：打开后有可见窗口；关窗后该 profile 进程数为 0）
- **本轮过程可见**：回复前会说明这一轮实际发生了什么——分了几段、每段调了什么工具、
  联网搜索了几次。Tabbit 是 agent 产品，遇到要查资料的问题会在一次请求里反复
  「思考 → 联网搜索 → 再思考」，这些过程通过 API 原本完全看不到，
  用户只能看到一个凭空出现的答案
- **账号名可编辑**：多账号时默认 label 是 userId 前缀（形如「账号 `<前 8 位>`」），
  根本认不出是哪个号

### 修复

- **`tool_started` 读错字段**：代码读 `payload.tool_name`，而真实帧里没有这个字段
  （实测值为 `undefined`），工具名实际在 `payload.tool_call_name` 与
  `payload.chunk_payload.tool_call_name`。写错时该分支是死代码——永远拿不到工具名
  却也不报错，表现为「联网搜索 N 次」静默消失
- **同一工具调用被重复计数**：同一个调用会从 `message_tool_calls`
  （`tool_calls[].id`）和 `tool_started`（`tool_call_id`）两条路各上报一次，
  两者 id 相同（实测 `call_14f4d078…`）。简单按 id 去重不够——无名帧与有 id 帧
  到达顺序颠倒时会重复计数或误吞。现在改为「id 与无名帧互相配对」，两种顺序都算对
- **出错轮次丢失过程信息**：原先只在 `run_completed` 时收尾，`run_error` 与超时
  两条路径都不收尾，导致 trace 为空。而**恰恰是出问题的那一轮**，
  「它查了什么」最有用。现在三条路径都会收尾

### 测试

- 新增 `scripts/selftest-trace-capture.mjs`（14 条）。它**直接 import 生产代码**的
  `createTraceCollector`，而不是在测试里复制一份逻辑。
  上一版就是复制品：把生产代码改回 bug 后测试仍然全绿，等于没有回归保护
- trace 采集逻辑抽成 `createTraceCollector` + `consumeEvent`，
  让「从帧到采集器」的字段映射也留在生产代码里（字段名正是出过 bug 的地方）
- 新增 `selftest-browser-window.mjs`、`selftest-trace.mjs`、
  `selftest-meta-detect.mjs`、`_account.mjs`

### 开发工具

- `scripts/check-peer-range.cjs` 不再依赖 `semver` 包：改为内置极简实现
  （含 `^` / `~` 展开），并先用 **26 条**已知答案自检比较器，再拿去校验。
  原来 `semver` 缺失时它 exit 2「验证没有执行」，而 PUBLISHING.md 把这一步
  当作 DSH 升级时唯一的范围校验——一个跑不起来的校验等于没有校验
- `scripts/check-repo.mjs` 新增一条检查：**被 import 的本地模块必须已被 git 跟踪**。
  原来它用 `exists()` 只看磁盘，于是「`lib/index.js` import 了一个还没 `git add`
  的新文件」这种状态本地全绿、`npm pack` 也正常，但别人用
  `dsh plugin add github:` 装会直接 `ERR_MODULE_NOT_FOUND`（ESM 链接阶段失败，
  `apply()` 不执行，插件整个不生效）。2026-12-09 真实出现过，靠人工才发现
- `scripts/check-secrets.mjs` 现在**同时扫描未跟踪的新文件**。原来只扫
  `git ls-files`，于是「刚写进工作区还没提交」的文件完全不在扫描范围内——
  而发布前正在写的新文件恰恰最容易带着不该公开的内容
- `scripts/check-public-boundary.mjs` 同样补上了未跟踪文件。
  `check-secrets` 修了而这条没跟上，等于同一类漏网换个检查还会漏
- `scripts/check-secrets.mjs` 新增「真实 userId 前缀」规则（`账号 <8位hex>`）

### 死代码清理

- **`meta-detect` 此前是死代码**：`lib/meta-detect.js` 配了 13 条测试、进了 npm 包，
  但 `lib/index.js` 从未引用它，运行时一次都不会执行。现在接进输出路径：
  当回答里出现「上下文被省略」「我不是那个 agent」这类**提示词腔**时，
  在 reasoning 块里如实提示一句。
  顺带修了一个会暴露给用户的显示问题——`soundsMeta` 返回的是正则对象，
  直接插进文案会渲染成 `/上下文\s*(被|...)/` 这种机器码，现改为只判断命中与否

### 文档

- README 补「关掉开关之后，Tabbit 仍然记得你」：四个开关管的是**插件往外发什么**，
  不是 **Tabbit 记得什么**。关掉后 Tabbit 账号自己的记忆与个性化照旧生效，
  因为那些存在账号里，每次请求由它自己带上
- README 里的真实姓名换成 `dx2020z`

### 移除

- `chat()` 的 `onEvent` 回调参数。它从未接上任何调用方（全仓库零处传入），
  而它想提供的「进度提示」现在由 trace 以更可靠、且有测试覆盖的方式给出。
  留着会让后来人以为进度提示已经实现

### 已知未处理

- **git 历史里仍有真实姓名**：`Copyright (c) 2026 <姓名>` 这句曾出现在 README，
  已从工作区与后续版本移除，但历史提交 `5b8249d` / `69baf30` / `f3f3c4c` 里还在，
  且这些提交已在公开仓库的历史中。**修工作区不等于修历史**；
  清理历史需要 `git filter-repo` 重写并强推，属破坏性操作，未在本版本执行

## [0.1.0] - 2026-12-03

首个版本。

### 新增

- **隔离登录窗口**：设置页「用新窗口登录另一个账号」。开一个独立的 Tabbit 实例
  （`--user-data-dir`）让你登录，**全程不需要「退出登录」**——这是 Tabbit 没有切换账号
  功能、只能退出重登、而退出会吊销 token 的唯一解法。实测：两个隔离实例可同时运行、
  互不干扰、主实例不受影响；关闭后缓存自动清理，profile 只占 26 MB（主 profile 是 1.2 GB）。
  **每次点击都开全新 profile**（互不干扰），不会复用已登录的那个——复用会逼用户
  「退出登录」来换号，恰好吊销刚导入的账号
- **导入即验证凭证**：导入后立刻发一次建房间请求（**不消耗额度**，但会在你的 Tabbit
  里留一个空房间），当场告诉你「凭证有效」还是「已被服务端吊销」，而不是等你发消息才发现。
  设置页另有「验证全部账号」，逐个问服务端并显示每个号的凭证状态与验证时间
- **模型目录磁盘缓存 + 腰斩保护**：启动时先用上次成功的目录，刷新失败不再清空列表
  （原来一次瞬时 429 就能让模型选择器空掉）；新目录数量不到上次一半时判为上游异常、拒绝覆盖
- **限流先换号**：429 时先在账号池里换下一个号（限流是账号维度，另一个号通常没被限流），
  **但只在池里还有别的可用账号时才换**；单账号用户仍走原地退避重试（8/16/32 秒），
  不会被自己的 429 打进 30 分钟冷却
- **接口域名可切换**：设置页里可选国际版 `web.tabbit.ai` / 国内版 `web.tabbit.com` / 自定义域名。
  实测两者对 `POST /api/v3/chat/rooms` 的未登录响应逐字相同（`401 {"message":"请先登录"}`），
  所以协议大概率通用；但作者没有国内版账号，因此国内版标为「未实测」
- **上下文注入开关**：设置页里逐项决定「发什么内容给 Tabbit」——记忆快照 / 系统提示词 /
  对话历史 / `@` 文件内容，默认全开（= 原有行为）。关掉记忆就不再外发，
  代价是 Tabbit 看不到你的记忆。技能目录、运行时上下文、时间上下文始终不发（对 Tabbit 无用）
- **模型显示开关**：设置页里每个模型一个勾，不勾的不进 DSH 的模型选择器（当前 35 个模型里有 17 个
  `premium_only`，没开会员的人不必让它们一直占位置）。另有「隐藏全部需会员的」「全部显示」两个批量动作
- **模型目录**：把 Tabbit 的模型接入 DSH，注册为 `tabbit` provider
- **一键导入登录态**：三条路径（CDP / 离线 DPAPI 解密 / 手动粘贴），cookie 用 DPAPI 加密存储
- **多账号池**：`sticky` / `quota-first` / `balanced` 三种选号策略，遇登录失效或额度耗尽自动换号
- **额度查询**：每个账号的已用百分比、会员等级、到期时间
- **模型迭代感知**：自动识别新增模型、即将下线（`sunset_soon`）、权限变化，并在选择器里显示标签
- **会员等级识别**：自动判断当前账号能否使用 premium 模型，不能时明确提示原因
- **思考链**：部分模型的 reasoning 内容以 DSH reasoning 块呈现
- **文件附件**：`@` 提及的文件由插件读出内容后发给 Tabbit
- **并发闸门**：默认限 2 个并发请求，超出排队而非失败
- **限流重试**：被限流后按 8/16/32 秒退避重试，最多 3 次
- **环境检测**：识别本机是否安装 Tabbit、是否已登录，给出针对性引导

### 发布相关

- **`docs/PUBLISHING.md`**：从本机源码到别人一条命令装上的完整流程（GitHub / Release / npm / 市场投稿）
- **`scripts/check-repo.mjs`**：发布前自检——入口文件是否齐全、`files` 有没有漏、Markdown 有没有裂链、图片是不是真位图、市场条目是否合规
- **`scripts/set-repo.mjs`**：一次性把 `dx2020z` 换成真实的 GitHub 主人与仓库名
- **`submit/<owner>__dsh-connect-tabbit.yml`**：插件市场的投稿条目（无注释，可直接复制）
- **双语 README**：`README.md`（中文为主）+ `README.en.md`，含风险提示、上游失效模式表、
  交流与反馈（群二维码 + 个人微信兜底）、非商业声明
- **免责声明双语版**：`docs/DISCLAIMER.md` / `DISCLAIMER.en.md`，含数据外发清单与维护承诺

### 修复

发布前修复的问题：

- **登录失效时只抛上游原始报错** → 用户在 Tabbit 里退出登录后，DSH 里只会看到
  `建房间失败（HTTP 401）：{"message": "LOGIN_INVALIDATED"}`，既不知道原因也不知道怎么办。
  现在翻译成可操作提示（去「设置 → Tabbit」重新导入），错误对象带 `status: 401`
  让账号池能判定"该换号"，设置页对应账号显示「登录态失效，需要重新导入」

- **设置页的 HTTP 接口可被陌生网页调用** → 路由没有跨源校验，也不检查请求方法。
  你在浏览器里打开的任何网页都能 `fetch` 到 `http://127.0.0.1:<port>/api/tabbit-connect/remove`，
  用 `Content-Type: text/plain` 发 POST 还能绕过 CORS 预检，从而删账号、切换接口域名。
  现在加了两道闸：跨源一律 403（`sec-fetch-site` + `Origin`/`Host` 比对），
  有副作用的端点只收 POST（GET 返回 405）
- **装完没有设置入口** → 后端只注册了 `/api/tabbit-connect/*` 路由，没有任何界面，
  使用者无法导入账号、切号或查看额度。补上浏览器半 `lib/client.js`，
  注册 `settings.section` + `settings.section.icon`，入口在 **设置 → Tabbit**
- **设置页所有接口 404（后端路由一个都没注册上）** → `ctx.inject(['webServer'], (web) => …)`
  回调拿到的是**作用域 ctx**，不是 webserver 服务实例，`web.register(...)` 必然抛 `TypeError`，
  异常被延迟执行吞掉，从外面看就是"插件正常但设置页连不上"。
  改为 `scoped.webServer.register(...)`，并新增 `scripts/selftest-routes.mjs` 钉住这个回归
- **主按钮白底白字** → 品牌色在深色主题下接近白色，配 `color: #fff` 就看不见字了。
  所有按钮改成透明底 + 描边，主按钮只换描边和文字颜色
- **额度显示会读成"还剩"** → 上游 `usagePercent` 是**已用**百分比，原来只写「额度 92.18%」，
  被读成"还剩 92%"正好反了。改成「已用 92.18% · 剩余 7.82%"两个都写
- **所有设置重启后归零** → `saveStore()` 只持久化 `accounts` 一个字段，后来新增的模型开关、
  上下文开关、自定义指令、接口域名**从未写盘**。进程内看着正常，重启全部悄悄恢复默认——
  其中上下文开关丢失意味着记忆重新开始外发。已改成持久化全部字段，并新增
  `scripts/selftest-store.mjs`（9 项）钉住这条
- **DPAPI 把明文塞进命令行** → 整份账号数组的 base64 拼在 `powershell -Command` 参数里，
  同机进程可见，且账号一多会撞 Windows 32767 字符命令行上限导致保存失败。
  改成脚本走 stdin 传入，命令行里只剩 `-Command -`
- **`check-peer-range.cjs` 缺 semver 时静默"通过"** → 它被 PUBLISHING 当作 DSH 升级的唯一校验手段，
  跳过却返回 0 会让自动化误以为检查过了。改成缺依赖时返回 2 并说明原因
- **文档错误**：早期一版把"记忆快照"列为已剔除项并称"不外发"，与代码（记忆默认保留并发送）相反；
  同批还有 `docs/DETAIL.md` 说"不支持文件输入"，与 `@` 文件能力矛盾。均已改正
- **README 引用了仓库里不存在的 `.bat`** → 「Tabbit 未以调试端口启动」的 FAQ 让用户去桌面找一个
  从来没有的启动脚本。改成可直接粘贴的命令行，并提示"完全退出 Tabbit 走离线解密更省事"
- **代理隧道 15 秒定时器未清理** → 会掐断 SSE 长连接，导致长回答"300 秒超时"
- **截断把用户提问砍掉** → 模型看不到问题，返回空内容
- **`agentMode=true` 时正文读取位置错误** → 有回答却返回空
- **超时后不重试另一种模式** → 把可能成功的路径堵死
- **并发闸门计数错误** → 并发峰值超过限制

### 已知限制

- **不支持工具调用**：Tabbit 是 agent 产品，会截走工具调用并返回空正文
- **不支持图片输入**：以占位符代替
- **上下文约 19 KB**：Tabbit 请求体上限实测约 20,000 字节
- **自动导入仅 Windows**：依赖 DPAPI
- **需要 HTTP 代理**：直连 Tabbit API 会被 CDN 403

### 已知问题

- 部分模型的 reasoning 内容会混入"工具参数生成中"等内部事件文本
- 超时返回的部分结果，DSH 侧可能当作完整内容使用
- 长对话中截断会丢失中间历史（19 KB 限制的必然代价）
