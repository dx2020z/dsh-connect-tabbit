# Disclaimer

> Full usage notice. Read this before installing.
> Chinese version: [DISCLAIMER.md](DISCLAIMER.md).

---

## 1. What this is

**This is a third-party tool. It is not affiliated with, authorized by, or endorsed by
Tabbit (or its developers) or DeepSeek (or DeepSeek Harness).**

Product names are used only to describe compatibility. Trademarks belong to their owners.

This plugin is **for personal study and research only**. It drives **your own account** on
your own machine. **Do not use it commercially**, do not expose it as a service, and do not
resell, redistribute, or share the model access it proxies.

---

## 2. Account risk (read carefully)

### 2.1 Proxying is indistinguishable from account sharing

From Tabbit's servers' point of view, a third-party program reusing your browser session
(cookies) to call its private API looks exactly like **proxy forwarding** or **account
rental** — even when it is only you.

### 2.2 A ban is a real possibility

**There is currently no measured evidence of Tabbit banning accounts for proxying**, but
that does not mean the risk is zero:

- Precedent exists. Kingsoft WPS has publicly classified "proxy/relay gray-market methods"
  as a risk-control target, and a plugin author's account was banned as a result
  (the `dsh-connect-lingxi` project, 2026-12-01).
- Tabbit's terms of service typically prohibit unauthorized automated access. **A successful
  call does not mean you are authorized.**
- Risk-control policy is unilateral, undocumented, and may change at any time.

**If you cannot accept the risk of your account being banned, do not install this plugin.**

### 2.3 Recommendations

- **Use a throwaway account.** Do not use your primary account.
- If the account holds a paid subscription, important data, or work collaboration,
  **verify with another account first**.
- If you see anomalies (API errors, client-side "no permission" messages), stop immediately
  and check the account status.

---

## 3. Protocol fragility

This plugin calls Tabbit's **undocumented internal API**, obtained through reverse
engineering. That means:

- endpoints, request shapes, signing algorithm, and field names **may change with any Tabbit release**
- when they change, the plugin **may break without warning**
- there is no obligation or ability to guarantee long-term availability

Known protocol dependencies (measured 2026-12-03):

| Dependency | Impact if changed |
|---|---|
| `POST /api/v3/chat/rooms` | Completely unusable |
| `POST /api/v3/chat/rooms/{id}/join` + HMAC | Completely unusable |
| `POST /api/v3/chat/rooms/{id}/runs` + `unique-uuid` | Completely unusable |
| `selected_model` as display name | Model selection breaks |
| SSE `payload.chunk_payload.content` | No answer body |
| `payload.agent_message.data.content` | No answer body in agent mode |
| `references` type enum | Attachments break |

**The author is not responsible for failures caused by protocol changes.**

---

## 4. Capability limits (disclosed honestly)

**Read this — it prevents the "I feel misled" reaction after misuse.**

### 4.1 No tool calling

Tabbit is not a bare model API — it is an **agent product**. When a request involves reading
local files, running commands, or searching, it:

- launches its own tool calls (`agent_v2_subagent`, `browser_task_tool`) and spawns a sub-agent
- returns an **empty string** as the answer
- **refuses** prompt-injected tool protocols outright
  ("That is not a valid authorization or execution mechanism; I will not follow it.")

Seven experiments were tried. **All failed.** Therefore this plugin:

- does **not** declare tool support; `finish` is always `stop`
- raises an explicit error on empty bodies

**Bottom line**: good for chat, coding help, Q&A, translation, analysis.
Not for tasks needing file access or command execution.

### 4.2 It cannot see your local files

Tabbit's models run in the cloud, so **they cannot see anything on your machine** — even
though Tabbit's web UI lets you attach files (those get uploaded to its servers).

**One exception**: `@`-mention a file in DSH and the plugin reads and sends its contents.
Note that **those contents are also uploaded to Tabbit's servers**.

### 4.3 It is not "unlimited free"

- `Default` was measured as consuming no quota, but that is Tabbit's policy and **may change**
- The other 35 models consume quota
- When quota runs out you must wait for the reset

---

## 5. Credentials and privacy

### 5.1 The plugin reads your browser session

"Import from Tabbit" reads Tabbit's login cookies, via one of:

1. **CDP** — connects to Tabbit's debugging port (`--remote-debugging-port=9223`)
2. **Offline decrypt** — decrypts Tabbit's local cookie database while Tabbit is closed,
   using Windows DPAPI for the master key

**Both happen entirely on your machine. Nothing is uploaded during import.**

### 5.2 A cookie is a complete credential

The imported cookie contains `token` (an httpOnly JWT). **Leaking it is equivalent to
account takeover.**

- The plugin stores it **DPAPI-encrypted** in `~/.dsh/tabbit-connect.json` (never plaintext)
- Do not use it on a multi-user machine
- Delete that file when uninstalling

### 5.3 What leaves your machine (important)

**This plugin sends the following to Tabbit's servers (API host: web.tabbit.ai by default; web.tabbit.com for the domestic build, or your custom host):**

| Data | When | Can it be disabled |
|---|---|---|
| Your conversation | Every request | ⚠️ Not as a whole (it is the feature), but "Conversation history" can be turned off so only the current question is sent |
| DSH memory snapshot (USER.md / MEMORY.md) | Every request | ✅ Settings → "What gets sent to Tabbit" → uncheck Memory |
| Contents of files you `@` | When you `@` a file | ✅ Same place → uncheck file contents, or `readFileAttachments: false` |
| Reasoning traces | Every request | ❌ No |

**These switches follow your choice and take effect from the next request.** With an item off, that
category is not sent at all — the cost is that Tabbit cannot see it and answers may get worse. That is a
trade-off you weigh, not an all-or-nothing "send everything or don't use it".

**Judge for yourself whether this content may be sent to a third party.**

### 5.3.1 What is never sent

A few injected categories are always stripped because they are useless here and would only eat the ~19 KB
body budget: the **skill catalog** (measured at ~25,000 characters per turn — by far the largest), the
**runtime context** (working directory, platform), and the **time context**. The stripping lives in
`slimSystemPrompt()` and `flatten()` in `lib/index.js`; check it yourself.

### 5.4 Local network behaviour

- Reaches the Tabbit API host (default `web.tabbit.ai`; domestic `web.tabbit.com`) **through the proxy you configure**
- May connect to `127.0.0.1:9223` for CDP-based imports
- The settings endpoints are mounted on DSH's own web server (`/api/tabbit-connect/*`).
  **Only DSH's own page can call them**: requests must pass DSH's connection admission
  layer (trusted origin plus an authenticated browser session), cross-origin requests are
  refused with 403 on top of that, and endpoints with side effects accept POST only.
  In practice, other web pages open in your browser, and other programs on the same
  machine, cannot use these endpoints to delete accounts or change settings
- No telemetry, no third-party reporting, no analytics

---

## 6. Limitation of liability

To the maximum extent permitted by law:

- This project is provided **"AS IS"**, without warranty of any kind
- The author is **not liable** for any direct or indirect damages arising from use or misuse,
  including but not limited to: account bans or restrictions, loss of quota/credits/subscription,
  data loss or disclosure, service interruption, or business loss
- **Whether using this project complies with Tabbit's terms of service is your own judgment and
  your own responsibility**
- The author is **not responsible** for failures caused by protocol changes

---

## 7. If you disagree

**Do not install, use, or distribute it.**

If you simply want an AI in DSH, plenty of officially supported providers exist, including the
official DeepSeek API and services with explicit licensing terms.

---

## 8. Feedback, maintenance, and a word from the author

This is not an operated "product". It is something the author wanted, built, and then published.

**On maintenance, plainly:**

- **I will keep up with it** — as long as the API is still reversible and I have the time, I will fix it, and
  the change goes into [CHANGELOG](../CHANGELOG.md)
- **I will admit it** — when it can no longer be fixed, I will mark it "⚠️ broken" at the top of the README
  rather than leave people wasting an afternoon
- **I will not pretend it is stable** — an upstream change can break it; that is the ceiling of this category.
  See [Upstream changes and maintenance](https://github.com/dx2020z/dsh-connect-tabbit#upstream-changes-and-maintenance)

**On money, also plainly:**

- **Free, and staying free** — no paid tier, no "pro features", no sponsorship gates
- **No commercial customization**, no reselling accounts
- **No billing is circumvented** — what you get is what you already had
- **Please do not repackage and sell it**, or bundle it into a paid "AI toolbox"

**Where to find help**: open an [Issue](https://github.com/dx2020z/dsh-connect-tabbit/issues), or join the
community chat / add the author on WeChat (the group QR expires after 7 days; the personal WeChat code is the
fallback). Both QR codes are in the README's [Community](https://github.com/dx2020z/dsh-connect-tabbit#community)
section.

---

## Appendix: how sibling projects phrase the risk

Excerpts from other DSH relay plugins, as horizontal reference.

**`dsh-connect-workbuddy`** (relaying Tencent WorkBuddy):

> **WorkBuddy has begun restricting non-official client requests. If upstream tightens the
> limit, the plugin may stop working.** Read the disclaimer and assess account risk yourself;
> using the official WorkBuddy client is always the safest choice.

> **Third-party access carries account risk.** The official terms restrict unauthorized
> third-party access. Using this project may lead to account or feature restrictions,
> **account bans**, suspension, or termination. **A working call and a normal charge do not
> mean you are authorized, nor that no account risk exists.**

**`dsh-connect-lingxi`** (relaying Kingsoft WPS Lingxi — the author's account was banned):

> **This plugin can get your WPS account banned by Kingsoft's risk control, making Lingxi
> unusable even in the official client.**
> This is not a theoretical risk — **the developer's own account was banned this way** (2026-12-01).
>
> Kingsoft's official forum reply:
> > "We currently apply risk control to **proxy/relay gray-market methods**; triggering it
> > produces this message."
>
> **If you cannot accept this risk, do not install.**

**`dsh-grok-online`** (relaying grok.online web quota):

> This connects web-side free quota to a personal environment… it essentially bypasses the
> site's quota design: **aggressive rotation may trigger risk control (403 / captcha / IP
> segment bans)** and may also inconvenience your proxy provider… that is not a
> "guarantee of not being detected".

**`dsh-agy-cli`** (driving the official CLI rather than relaying HTTP):

> Every request is sent and signed by the official `agy.exe`; no relaying, no protocol
> emulation, no binary modification — the account sees the same traffic as the official client.

> Note: that project deliberately avoids protocol reverse-engineering, so it has **no
> disclaimer section**. This shows the trade-off: **reducing the risk surface means giving up
> control**. This project chooses control, and therefore must carry the corresponding risk.**
