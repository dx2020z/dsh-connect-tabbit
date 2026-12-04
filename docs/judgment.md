# 该如何看待这个插件（判断与取舍）

> 这份文档回答三个具体问题：① 压缩是否只影响 Tabbit 通道 ② 切模型会不会出 bug
> ③ 这个插件到底值不值得留。基于实测，不是推测。

---

## 一、压缩是不是只影响 Tabbit？

**是的，只影响 Tabbit 通道。** 这是 DSH 的机制决定的，不是插件自己控制的。

DSH 的压缩（`dsh-compaction-basic`）在每次请求前这样算：

```js
async compactPressure(agent, header, signal, requireBelowThreshold) {
  const target = header.config;              // ← 当前路由的 provider/model
  const info = await this.ctx.llm.resolveModelInfo(target.provider, target.model);
  const spec = resolveCompactSpec(policy, info.context.contextWindow, ...);
```

关键：`target = header.config` —— 压缩用的是**当前这次请求要用的那个模型**，
然后调**它自己**的 `resolveModel` 拿 `contextWindow`。

所以：

| 你在用什么 | 用什么 contextWindow 算阈值 | 受本插件影响？ |
|---|---|---|
| `tabbit/Default` | 我声明的 26000 | ✅ 是（阈值 17600） |
| `tabbit/Kimi-K2.6` | 我声明的 26000 | ✅ 是 |
| `workbuddy-global/deepseek-v4.1-flash` | workbuddy 自己声明的（96 万） | ❌ 否 |
| `deepseek/deepseek-chat` | DeepSeek 官方 adapter 声明的 | ❌ 否 |

**结论：你担心的“压缩会不会影响其他任务”——不会。** 每条通道各算各的。

---

## 二、切模型会不会出 bug？

### 2.1 你遇到的那次报错，是什么

```
Cannot switch to tabbit/Kimi-K2.6: context compaction failed:
no safe compaction range can reduce context below threshold
(36863 estimated tokens >= threshold 30464)
```

拆开看：

1. 你从 `Default` 切到 `Kimi-K2.6` → DSH 要先做一次压缩检查（切换时必须清出空间）
2. 用当时的容量声明算阈值：`threshold = 30464`
3. 历史估算 36863 tokens > 30464 → 尝试压缩
4. **压缩不掉**（`selectCompactableRange` 返回 null，因为可压缩区间不够）
5. 报错，并且**保留原模型不回退**

这是 DSH 的**保护机制**，不是崩溃。它宁愿不切，也不把你的一半历史悄悄丢掉。

### 2.2 为什么会“压缩不掉”

因为旧的容量声明是错的（我曾写 `contextWindow: 128000, maxTokens: 32000`）：
- `messageBudget = 96000`，`threshold = 76800`
- 但 Tabbit 真实上限只有 2 万字符
- 于是 DSH 认为「还有 7 万多 token 空间」，一直不压缩，直到真的塞不下

### 2.3 已修复

改成 `contextWindow: 26000, maxTokens: 4000`：
- `messageBudget = 22000`，`threshold = 17600`
- **低于 Tabbit 的 2 万字符上限**，留 2400 字符余量

这样 DSH 会在历史还没撑爆之前就开始压缩，不会再走到「压缩不掉」那一步。

### 2.4 那反过来呢？从 Tabbit 切走会不会影响别的？

**不会。** 见第一节：压缩按目标模型算。

但有一个**真实的注意点**：切模型时 DSH 会用**目标模型**的窗口来判断
「当前历史放不放得下」。如果你在 Tabbit 里聊了很长一段（比如 30 万 token 的历史，
不可能，因为 Tabbit 只吃 2 万字），切到小窗口模型会失败。反之：

- **Tabbit → 大窗口模型（workbuddy 96 万）**：历史很短，随便切 ✓
- **大窗口模型 → Tabbit（2.6 万）**：如果历史很长，会触发压缩检查；
  压缩不掉就报同样的错，并**保留原模型**

**所以规则是**：**从大窗口切到 Tabbit 前，如果历史很长，先开个新对话。**
这不是 bug，是物理约束——你不能把 10 万字历史塞进只吃 2 万字的通道。

### 2.5 各种切换场景的预判

| 场景 | 结果 | 说明 |
|---|---|---|
| Tabbit 内部换模型（Default ↔ Kimi） | ✅ 正常 | 容量声明相同，阈值一致 |
| Tabbit → workbuddy / DeepSeek | ✅ 正常 | 目标窗口更大，历史肯定放得下 |
| workbuddy / DeepSeek → Tabbit（历史短） | ✅ 正常 | 2 万字以内没问题 |
| workbuddy / DeepSeek → Tabbit（历史长） | ⚠️ 可能报压缩错误 | **新开对话即可** |
| 任意 → 任意（历史已超目标窗口） | ⚠️ 同上 | 这是 DSH 的通用行为，非本插件特有 |

---

## 三、这个插件到底值不值得留

### 3.1 诚实的成本收益

**得到什么：**

| 好处 | 实际价值 | 说明 |
|---|---|---|
| 会员期内免费用旗舰模型 | **中高** | Claude-Opus-5.5 / GPT-6.2 Astra / Kimi-K3.1-Pro，实测路由正确 |
| `Default` 不扣额度 | **中** | 长期兜底，实测 5 次调用额度不变 |
| 在 DSH 里用 Tabbit 模型 | **低** | 和切浏览器窗口差不多 |
| 复用 DSH 上下文（记忆/技能/项目） | **中** | 这是唯一比网页版强的地方 |
| 多账号 | **低**（对你） | 你说过不需要 |

**付出什么：**

| 成本 | 严重度 | 说明 |
|---|---|---|
| **上下文只有 2 万字** | **高** | 长对话必断，必须频繁开新会话 |
| **封号风险** | 中 | 未证实，但同类已有先例 |
| **不能调工具/读文件/看图** | 高 | 只能聊天 |
| **需要梯子** | 中 | 国际版必须走代理 |
| **协议可能失效** | 中 | 逆向所得，改版即挂 |
| **每次重启要重新加载** | 低 | 插件机制 |

### 3.2 我的判断

**值得留，但要摆正定位。**

它是「**会员期内的免费旗舰模型聊天通道**」，不是「主力生产力通道」。

具体说：

- ✅ **会员期内（你现在到 12-05）**：值得用。免费调 Claude-Opus / GPT-6.2 聊天，
  这是真实价值，这些模型平时要花不少钱。
- ⚠️ **会员过期后**：只剩 18 个免费模型（Default + 17 个 free_metered），
  价值下降，但 Default 不扣额度，当兜底还行。
- ❌ **永远不要指望**：让它干活、读文件、写代码到磁盘、长对话。

### 3.3 什么时候该卸载

- 你发现**封号了**
- Tabbit 改版导致**持续失效**，且我不再维护
- 你**不再需要**免费模型兜底

### 3.4 关于“agy 路线”的对比

你提到 agy 走 CLI 直通、风险低。这个判断**部分成立**：

| | Tabbit 反代（本插件） | agy 路线 |
|---|---|---|
| 拿到的模型 | Tabbit 的 35 个（含旗舰） | agy 自己的（Gemini 系） |
| 风险 | 中（协议逆向） | 低（官方 CLI） |
| 需要什么 | Tabbit 账号 + 梯子 | 装 agy CLI + 登录 |
| 能否干活 | ❌ | ✅（它有工具） |

**它们不是替代关系。** agy 拿不到 Tabbit 的 Claude/GPT/Kimi；
Tabbit 插件也做不到 agy 的工具能力。**如果要“能干活”，agy 更合适；
如果要“免费旗舰模型聊天”，本插件更合适。**

---

## 四、你现在该做什么

1. **重启 DSH**（配置项变更需要重新加载，`contextWindowTokens` 才会生效）
2. **重启后先测**：在 Tabbit 通道里发一句话，确认正常
3. **试一次切模型**：从 Default 切到 Kimi-K2.6，看是否还报压缩错误
   - 如果还报，说明历史太长 → 新开对话再试
4. **12-05 会员到期后**，观察模型列表里 16 个 premium 模型是否被标注为不可用

---

## 五、已知未验证项（诚实标注）

| 项 | 状态 |
|---|---|
| 会员过期后的真实行为 | 未验证（还没到期），逻辑已写但没实测 |
| 国内版（tabbit.com）是否可用 | 未验证，代码硬编码 `web.tabbit.ai` |
| 多账号并发是否触发风控 | 未验证 |
| Tabbit 改版后的协议兼容 | 未知，无法预测 |
| 长对话压缩后的实际体验 | 未验证，需真实使用观察 |

这些我不会假装已经验证过。
