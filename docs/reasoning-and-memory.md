# 思考链与记忆保留（2026-12-03 追加）

> 你提的两个需求都实现了：① 能看到模型的思考过程 ② 保留记忆但剔除用不到的工具能力。

---

## 一、思考链：确实是插件的问题，已修

### 之前的状况

你在 DSH 里看不到任何思考内容。原因很简单：**插件把思考收集了，但从来没发给 DSH。**

`tabbit-client.js` 里有：
```js
if (cp.reasoning_content) { result.thinking += cp.reasoning_content; }
```

但 `index.js` 的 `stream()` 只 yield 了：
```js
block-start(text) → text-delta → block-end → usage → finish
```
**完全没有 reasoning 块。**

### 实测：Tabbit 确实会返回思考

| 模型 | 思考长度 |
|---|---|
| `Default` | 0 字（不输出思考） |
| `Claude-Sonnet-5` | **648 字** |
| `Kimi-K3` | 12 字 |
| `DeepSeek-V4.1-Flash` | **961 字** |
| `GPT-6.2 Astra` | 0 字（不输出思考） |

**注意：不是所有模型都输出思考。** `Default` 和 `GPT-6.2 Astra` 就是 0 字。

### 已修：发出 reasoning 块

```js
// 有思考才发，没有就跳过（不发空的 reasoning 块）
if (final.thinking && final.thinking.trim()) {
  yield { type: 'block-start', index: 0, blockType: 'reasoning' };
  for (const piece of splitForStreaming(final.thinking)) {
    yield { type: 'reasoning-delta', index: 0, text: piece };
  }
  yield { type: 'block-end', index: 0, block: { type: 'reasoning', text: final.thinking } };
}
// 正文块 index 顺延
```

DSH 的 `BlockAssembler` 支持 `reasoning` 类型（源码确认）：
```js
case "reasoning": return { type: "reasoning", text: partial.text };
```

**效果**：用 `Claude-Sonnet-5` / `DeepSeek-V4.1-Flash` / `Kimi-K3` 时，你会在 DSH 里看到可展开的思考过程。用 `Default` / `GPT-6.2 Astra` 时没有（因为上游本来就不输出）。

---

## 二、记忆保留：改成"只剔除工具能力"

### 你之前的要求

> 还要让他能够去看到我这个记忆预先大概的部分，只是一些和他无关、用不到的那些能力工具的话，那就不给他看

### 之前的错误做法

我第一版 `slimSystemPrompt` 把 `# Memory` 整段也剔除了 —— **这是错的**，记忆正是你希望它知道的。

### 现在的规则

| 段落类型 | 处理 | 理由 |
|---|---|---|
| `# Available tools` | ❌ 剔除 | Tabbit 调不了，只会引发身份困惑 |
| `# Task board` / 看板纪律 | ❌ 剔除 | 同上 |
| `# Skills` / 技能目录 | ❌ 剔除 | 同上 |
| `# Runtime context` | ❌ 剔除 | 工作目录、平台等，Tabbit 不需要 |
| `# Instructions`（工具使用说明） | ❌ 剔除 | 同上 |
| `mnemon` 工具描述 | ❌ 剔除 | 是工具，不是记忆内容 |
| **`# Memory` / USER.md / MEMORY.md** | ✅ **保留** | **用户明确要求让 Tabbit 知道** |
| 基础人格（"You are an AI agent..."） | ✅ 保留 | 定义角色 |

### 实测效果

原始 405 字符 → 精简后 125 字符：

```
You are an AI agent running inside DeepSeek Harness.

# Memory
USER.md:
- 用户最稀缺的是注意力时间
MEMORY.md:
- 禁止图快而敷衍
- 用户的核心变现卡点：不敢卖自己
```

工具清单、看板纪律、技能目录全部剔除，**记忆完整保留**。

### 为什么这很重要

之前把工具清单塞进去，Tabbit 看到"你有 taskboard_list 工具"会：
1. 澄清"我不是那个 agent"（你截图遇到的就是这个）
2. 或者把整段当成"注入内容"提醒你

现在只给它看"你是谁、你的偏好是什么"，它就能**自然地以助手身份帮你**，不用花篇幅澄清身份。

---

## 三、影响范围

**你的第三个要求：「只针对这个插件有效，其他的不影响」**

✅ **天然满足**。`slimSystemPrompt()` 只在 `flatten()` 里调用，而 `flatten()` 只在这个插件的 `stream()` 里用。

- DSH 的 system prompt 本身**没有修改**（它还是完整的）
- 只对「发给 Tabbit 的那一份副本」做精简
- 用 workbuddy / DeepSeek 官方等其他 provider 时，拿到的是**原始完整 prompt**，完全不受影响

---

## 四、测试

100 项全部通过（11 个脚本）。

新增两个：
- `selftest-reasoning.mjs`（12 项）：reasoning 块输出、记忆保留、工具剔除
- `selftest-thinking-models.mjs`：实测哪些模型输出思考

---

## 五、你需要知道的限制

| 项 | 说明 |
|---|---|
| `Default` 不输出思考 | 上游本身没有 reasoning_content，插件无法凭空生成 |
| `GPT-6.2 Astra` 不输出思考 | 同上 |
| 思考是"一次到达"的 | Tabbit 的 SSE 是整段返回，所以思考也是一次性给出，不是逐字涌现 |
| 记忆是"快照" | 发的是发起请求那一刻的 MEMORY.md/USER.md 内容，中途更新要等下一轮 |

---

## 六、重启后应该看到什么

1. **用 `Claude-Sonnet-5` 或 `DeepSeek-V4.1-Flash`**：DSH 里能看到可展开的思考块
2. **用 `Default`**：没有思考块（正常，上游不输出）
3. **问"你知道我哪些记忆"**：Tabbit 能说出你的记忆内容（因为 MEMORY.md 被保留了）
4. **不会再说"我不是 DSH"**：工具清单已被剔除，减少身份困惑
