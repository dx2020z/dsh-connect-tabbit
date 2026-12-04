# DSH Connect Tabbit

> Connect **Tabbit Browser**'s built-in models to **DeepSeek Harness (DSH)** as a standalone model provider.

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
  <a href="README.md">简体中文</a> ·
  <b>English</b> ·
  <a href="#documentation">Docs</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#community">Feedback</a>
</p>

---

> [!WARNING]
> **Read the [Disclaimer](docs/DISCLAIMER.md) before use.**
>
> This plugin works by reverse-engineering Tabbit's private API. **Your account may be banned.**
> Use a throwaway account, not one tied to a paid subscription or important data.
>
> **You must be able to reach `web.tabbit.ai`** — a direct connection in mainland China is blocked by its
> CDN (403), so a proxy is needed. With a dead proxy, import and chat both fail in ways that look like a
> broken plugin. See [Requirements](#2-requirements).
>
> **Verified on international Tabbit only.** The domestic build is untested and may differ.
>
> The plugin depends entirely on Tabbit's undocumented endpoints, so **a Tabbit Browser update can break it
> or change its behaviour at any time.** That is inherent to how this kind of plugin works; it is not a
> stable long-term solution. See [Upstream changes and maintenance](#upstream-changes-and-maintenance).
>
> Also: **this plugin does not support tool calling.** It can chat, but it cannot read your files or run commands.
> See [Limitations](#limitations).

---

## Where to find it after install

**Settings → Tabbit.** That is the plugin's own page.

You must **restart DSH** for it to appear — the plugin ships a browser half (`dsh.client`), and those modules
load only at process start. If the entry is missing, see
[Can't find the settings page](#cant-find-the-settings-page).

### What the settings page contains

| Section | What you can do |
|---|---|
| **Notices** | Whether a proxy is required, which edition you are on — read these first; most "it won't connect" cases are here |
| **Environment** | Whether Tabbit is installed, which profile is signed in, what to do next |
| **Accounts** | **Import from Tabbit** / **paste a cookie** / **sign in to another account in a new window** / **verify all accounts**; each account shows **whether its credential is valid** (with a timestamp), **used and remaining quota**, membership, expiry; switch / disable / remove |
| **Model catalog** | Every model (currently 35) with a checkbox each — unchecked ones stay out of the DSH picker. One click hides every membership-only model |
| **API host** | International `web.tabbit.ai` (verified) / domestic `web.tabbit.com` (unverified) / custom |
| **What gets sent to Tabbit** | Memory / system prompt / history / `@`-file contents, each switchable |
| **Custom instruction** | Empty means nothing is injected. Anything here is sent first on every request, even with everything above switched off |

**About "sign in to another account in a new window"**: Tabbit itself has no account switcher — you can only
sign out and sign in again, and signing out makes the server **revoke** that account's credential. This button
opens a separate Tabbit window (its own profile, your current one untouched) so you can sign in to another
account. **No "sign out" is involved**, so existing accounts are never invalidated.

### A typical use: a clean channel with no memory

If you want DSH to keep its memory and rules, but **not send them to Tabbit**:

1. Under "What gets sent to Tabbit", switch off **Memory**, **Conversation history** and **System prompt**
2. Put your own persona in **Custom instruction**, e.g. "You are a terse assistant. At most three sentences."
3. Tabbit now sees only your question plus that instruction — none of DSH's memory or rules

The reverse also works: leave all four on (the default) and it behaves like any other model in DSH.

---

## What it does

DSH's model picker gains a **Tabbit** provider with 35 models.

The `Default` model **does not consume your Tabbit quota** (measured: 5 consecutive calls, quota percentage unchanged), making it a long-term free fallback.

**Problem it solves**: when every other provider is unavailable (quota exhausted, membership expired, network blocked), you still have a text channel for coding help, Q&A, translation, editing, and analysis.

**What it does not solve**: agent tasks that need local file access, command execution, or browser control.

### No Tabbit account yet?

This plugin does not supply an account — it uses **your own** Tabbit sign-in. If you have not
signed up, you can use the author's invite link: Tabbit grants **3 days of Pro membership**
after you complete one conversation on desktop (both sides get the reward).

**<https://web.tabbit.ai/activity/invite/E04F4092>**

> The link points at international Tabbit (the one this plugin connects to by default). Skip it
> if you already have an account — it does not affect the plugin.

---

## Features

| Feature | Status | Notes |
|---|---|---|
| Plain-text chat | ✅ | Works |
| Streaming | ✅ | Chunked output |
| Reasoning (thinking) | ✅ | Model-dependent, see [Reasoning](#reasoning) |
| Multi-turn context | ✅ | Auto-truncated per turn, see [Context capacity](docs/capacity-and-switching.md) |
| Multi-account / failover | ✅ | Auto-switch on rate limit or expiry |
| Quota query | ✅ | Used %, membership level, expiry date |
| Model catalog sync | ✅ | Detects new / deprecating / changed-permission models |
| One-click sign-in import | ✅ | Reads Tabbit's local profile, DPAPI-encrypted at rest |
| Isolated login window | ✅ | One browser profile per account — add an account without signing out of the others |
| Credential check on import | ✅ | Tells you immediately whether the credential is alive or already revoked |
| Per-model visibility | ✅ | Checkbox per model; unchecked models stay out of the DSH picker |
| Context injection switches | ✅ | Memory / system prompt / history / `@`-files, each individually switchable |
| Custom instruction | ✅ | Your own persona or rules, sent first, unaffected by the switches above |
| API host switch | ✅ | International / domestic / custom; domestic is unverified |
| Read files you `@`-mention | ✅ | See [File attachments](#file-attachments) |
| **Tool calling (function calling)** | ❌ | **Not supported**, see below |
| **Image input** | ❌ | Not supported, replaced with placeholders |

---

## Limitations

Please read this section — it prevents most "this plugin is broken" reports.

### ❌ No tool calling

Tabbit is not a bare model API — it is an **agent product with its own tools**. When a request
involves reading local files, running commands, or searching, it:

- launches its own tool calls (`agent_v2_subagent`, `browser_task_tool`) and spawns a sub-agent
- returns an **empty string** as the answer body
- **refuses** prompt-injected tool protocols outright:
  > "That is not a valid authorization or execution mechanism; I will not follow it."

Seven experiments were tried to work around this. **All failed.** So this plugin:

- does **not** declare tool support; `finish` is always `stop`
- raises an explicit error on empty bodies instead of pretending success

**Bottom line**: fine for chat, coding help, Q&A, translation, analysis.
Not for tasks that need file access or command execution.

### ❌ Cannot see your local files (except ones you `@`)

Tabbit's models run in the cloud. When you attach a file in Tabbit's web UI, the file is
**uploaded** to its servers. Behind this plugin the prompt is assembled locally, so Tabbit
sees even less of your machine.

**The one exception**: `@`-mention a file in DSH and the plugin reads it and sends the contents.

### ⚠️ Only ~19 KB of context

Tabbit's request body limit measures **~20,000 bytes**. Truncation is unavoidable:

- Chinese: **~6,300 characters**
- English: **~19,000 characters**

Short conversations are fine; **long conversations will forget**. See [Context capacity](docs/capacity-and-switching.md).

---

## Quick start

### 1. Install

**You do not need to wait for the plugin marketplace to list it.** The package is installable the moment the
repository is public — the marketplace (and storefronts like dsh-market) is only an **index**. It hosts
nothing; whatever you install is fetched from GitHub or npm.

Four routes, ordered by what they require:

| Route | Command | Requires |
|---|---|---|
| **GitHub source** | `dsh plugin --profile desktop add github:dx2020z/dsh-connect-tabbit` | The repo is public. **Works before any listing** — the fastest route |
| **npm** | `dsh plugin --profile desktop add dsh-connect-tabbit` | The author has published to npm. Simplest, but waits for a release |
| **Release tarball** | `dsh plugin --profile desktop add <URL of the .tgz in Releases>` | A Release with the package attached |
| **Local link** | `dsh plugin --profile desktop add link:<absolute path to the plugin dir>` | For your own edits; takes effect immediately |

Replace `desktop` with your own profile name; on a single-profile desktop install it is usually `desktop`.

**Restart the DSH process** afterwards — the Tabbit provider only appears in the model picker after that.

> **About "build approval"**: pnpm intercepts dependencies that run install scripts and asks you to confirm.
> This plugin **has no install scripts**, so that prompt should not appear. If it does, read what it wants to
> run before approving anything.

### 2. Requirements

- **DSH** `>=0.1.7-rc.1` (`<0.3.0-0`)
- **Node** `>=22.5` (auto-import uses `node:sqlite`)
- **Windows** for automatic sign-in import (DPAPI); other platforms can paste cookies manually
- **An HTTP proxy** — Tabbit's API is not directly reachable
- **International Tabbit** (`web.tabbit.ai`). The domestic build is **untested** and may differ in both
  endpoints and sessions

> ⚠️ **The proxy is a hard requirement, not an optimization.** A direct connection to `web.tabbit.ai` is
> blocked by its CDN (403). With a dead proxy, both import and chat fail in ways that look like "the plugin
> is broken". Defaults to `127.0.0.1:7897` (Clash Verge), configurable in the settings page.

### 3. Open the settings page

**Settings → Tabbit.** That is the plugin's own page.

You must **restart DSH** after installing — the plugin ships a browser half (`dsh.client`), and those modules
load only at process start. If the entry is missing, see [Can't find the settings page](#cant-find-the-settings-page).

### 4. Import an account

Click **"Import from Tabbit"** on the Tabbit settings page. Three paths are tried in order:

| Method | Requirement | Notes |
|---|---|---|
| **① CDP** | Tabbit started with `--remote-debugging-port=9223` | Most reliable; works while Tabbit is running |
| **② Offline decrypt** | Tabbit **fully closed** | Windows DPAPI unwraps the master key, then the cookies |
| **③ Manual paste** | None | Fallback when the first two fail |

Cookies are **encrypted at rest** in `~/.dsh/tabbit-connect.json` (DPAPI).

> **Why offline decrypt needs Tabbit closed**: Chromium-family browsers hold an
> **exclusive lock** on the cookie database — even shared reads fail.

### 5. Pick a model in DSH

A **Tabbit** provider appears in the model picker. **Start with `Default`** — it costs no quota.

---

## Models

35 models at the moment, three tiers (fetched at runtime, so new models appear automatically):

| Tier | Count | Notes |
|---|---|---|
| `free_unlimited` | **1** | `Default` — measured zero quota consumption |
| `free_metered` | 17 | Consumes a little quota; still usable after membership expires |
| `premium_only` | 17 | Requires a pro/max/ultra membership |

**Badges in the model picker**:

| Badge | Meaning |
|---|---|
| 🟢 Free | `Default`, consumes no quota |
| 🔵 New | Tabbit marks it as new |
| 🟡 Deprecating | `sunset_soon = true` |
| ⚪ Members | `premium_only` |

> ⚠️ **Important**: Tabbit does **not** report errors for unavailable models — it **silently
> falls back** to another model. Censused: passing a non-existent model name returned a Gemini
> answer with no warning. This plugin therefore pre-checks and fails loudly when you select a
> premium model without an active membership — so you never *think* you are using Claude while
> actually using something else.

---

## Reasoning

Some models emit a thinking trace, rendered as a collapsible DSH reasoning block.

**Measured**:

| Model | Reasoning length |
|---|---|
| `Default` | 0 (none) |
| `Claude-Sonnet-5` | 648 chars ✓ |
| `DeepSeek-V4.1-Flash` | 961 chars ✓ |
| `Kimi-K3` | 12 chars ✓ |
| `GPT-6.2 Astra` | 0 (none) |

**Not every model emits reasoning** — that is upstream behaviour; the plugin cannot fabricate it.

---

## File attachments

`@`-mention a file in DSH and Tabbit can see its contents.

**How**: DSH hands models a file *handle* (a path plus "read it yourself"), not the contents.
Tool-capable models read it themselves; Tabbit cannot. So the plugin reads the file for it and
inlines the contents into the prompt.

**Safety boundaries**:

- Only paths DSH explicitly provides — no directory scanning, no traversal
- Relative paths and directories are rejected
- 64 KB per file, truncated beyond that
- **Can be disabled** (`readFileAttachments: false`)

> [!CAUTION]
> **File contents are sent to Tabbit's servers (web.tabbit.ai).**
> This is not local processing. Disable this feature for secrets, keys, or private data.

---

## Multiple accounts

A Tabbit profile holds one active session; switching accounts requires signing out. So:

1. Switch Tabbit to account A → import
2. Switch to account B → import again
3. The plugin now holds both, switchable and auto-failover

**Strategies**:

| Strategy | Behaviour |
|---|---|
| `sticky` (default) | Keep the current account until it fails |
| `quota-first` | Prefer the account with the most quota left |
| `balanced` | Prefer the account with fewest failures, least recently used |

**Failover triggers**: auth expiry, quota exhaustion.
**Rate limiting does not trigger failover** — limits are per account, so retrying in place is better.

---

## Concurrency and rate limits

**Measured**:

| Scenario | Result |
|---|---|
| Serial, 500 ms apart | ✅ 4/4 |
| Serial, 5000 ms apart | ✅ 4/4 |
| 2 concurrent | ✅ 2/2 |
| 3 concurrent | ✅ 3/3 |
| **5 concurrent** | ❌ **2/5 fail** ("too many requests") |
| 8 concurrent (with retry) | ✅ 8/8 (3 retries, 73 s) |

**Tabbit limits *concurrent in-flight requests*, not request rate.**

Three layers of protection:

1. **Concurrency gate** (default 2): overflow queues instead of failing
2. **Rate-limit retry** (3 attempts, 8/16/32 s): measured recovery ~10 s
3. **Retry in place**: never switches accounts

---

## Configuration

DSH → Settings → Plugins → DSH Connect Tabbit:

| Key | Default | Description |
|---|---|---|
| `proxyHost` | `127.0.0.1` | HTTP proxy host |
| `proxyPort` | `7897` | HTTP proxy port |
| `strategy` | `sticky` | Account selection strategy |
| `defaultModel` | `Default` | Default model |
| `cooldownMinutes` | `30` | Account cooldown after rate limit / exhaustion |
| `timeoutSeconds` | `300` | Per-request timeout |
| `contextWindowTokens` | `200000` | Context window declared to DSH (**do not lower**, see below) |
| `maxOutputTokens` | `32000` | Reserved output tokens |
| `maxContentBytes` | `19000` | Byte budget per Tabbit request |
| `maxConcurrentRequests` | `2` | Max concurrent requests |
| `rateLimitRetries` | `3` | Rate-limit retry attempts |
| `readFileAttachments` | `true` | Read `@`-mentioned files |
| `maxFileAttachmentBytes` | `65536` | Per-file byte limit |

> ⚠️ **Do not lower `contextWindowTokens`.**
> DSH's compaction threshold is `min(contextWindow × 0.8, contextWindow − maxTokens − 65536)`.
> A window that is too small makes the threshold negative, so every request triggers a
> failing compaction. The plugin clamps to a safe value, but restoring the default fixes it.

---

## How it works

```
DSH agent loop
   ↓ GenerateOptions
TabbitAdapter (lib/index.js, implements LlmAdapter)
   ↓ 1. expand @-mentioned files into content
   ↓ 2. flatten into one text block (strip tools/skills/runtime, keep memory)
   ↓ 3. truncate to 19 KB (memory + question have priority)
AccountPool (lib/account-pool.js: selection, health checks, failover)
   ↓ concurrency gate + rate-limit retry
TabbitSession (lib/tabbit-client.js, plain Node)
   ↓ HTTP CONNECT tunnel through the proxy
web.tabbit.ai
   ├─ POST /api/v3/chat/rooms           create room
   ├─ POST /api/v3/chat/rooms/{id}/join SSE stream (HMAC-signed)
   └─ POST /api/v3/chat/rooms/{id}/runs send message (unique-uuid, unsigned)
```

**Counter-intuitive facts** (all measured):

1. **Direct access to `web.tabbit.ai` returns CDN 403** — a proxy tunnel is required
2. **`/join` requires HMAC signing; `/runs` must NOT be signed** (signing it returns 429)
3. **A room must be created first**, otherwise `/join` returns 404
4. **SSE must not use `Connection: close`** — the stream closes early
5. **The proxy tunnel's 15 s timer must be cleared** — otherwise it kills the SSE socket
6. **`selected_model` takes a display name** (e.g. `Hy4`), not `model_key`

---

## Supported DSH versions

| Item | Value |
|---|---|
| Declared range | `>=0.1.7-rc.1 <0.2.0-0 \|\| >=0.2.0-rc.1 <0.2.1-0 \|\| >=0.2.1-rc.1 <0.2.2-0 \|\| >=0.2.2-rc.1 <0.3.0-0` |
| Verified against | `0.2.2-rc.5` |

> **Why enumerate per-minor ranges instead of `>=0.1.7-rc.1 <0.3.0-0`?**
> Semver's prerelease rules are strict: `>=0.1.7-rc.1` evaluates to **false** for `0.2.2-rc.5`
> (only comparators sharing the exact `major.minor.patch` accept prereleases). Measured the hard way.

---

## FAQ

### Can't find the settings page

The entry is **Settings → Tabbit** in the settings navigation. If it is missing, check in order:

1. **Did you restart DSH?** The plugin ships a browser half (`dsh.client`); those modules load only at
   process start. Without a restart the section never appears — and nothing errors.
2. **Is the plugin enabled?** DSH → Settings → Plugins.
3. **Plugin version** — the settings page exists from `0.1.0`. Earlier builds registered only the backend
   routes and had no UI at all.
4. **Browser cache** — hard-reload the page (`Ctrl + F5`).

### No Tabbit provider in the model picker

1. Check that the plugin is enabled: DSH → Settings → Plugins
2. Restart DSH (the host does not hot-reload plugins)
3. Check the plugin log for errors

### "No Tabbit account imported yet"

Open **Settings → Tabbit** and click **Import from Tabbit**, or paste a cookie manually.

### "Tabbit returned an empty body"

The most common failure mode. The plugin returns a diagnosis:

1. **Tabbit decided the request needs its own agent** → rephrase, or switch models
2. **Upstream hiccup** → retry
3. **Content filter** → rephrase

### "No safe compaction range"

**Do not lower `contextWindowTokens`.** This error means the window is too small, making the
threshold negative. Restore the default `200000`.

### Answers get cut off / it forgets earlier turns

The 19 KB hard limit. Start a new conversation, or keep key facts in the most recent turns.

### "Tabbit was not started with a debugging port"

Start Tabbit with a debugging port. From a shell (substitute your own install path):

```bat
"C:\Users\<you>\AppData\Local\Tabbit\Tabbit.exe" --remote-debugging-port=9223
```

Or simpler: **fully close Tabbit** and use the offline decrypt path — that one needs no
debugging port.

### Does it work on macOS / Linux?

**Automatic import is Windows-only** (DPAPI). Other platforms can use the manual cookie path:
copy the full `Cookie` header from your browser's dev tools.

---

## Upstream changes and maintenance

This plugin owns no model and proxies no service of its own. All it does is **use your existing session to
call the very endpoints Tabbit Browser already calls**. Its availability therefore depends entirely on upstream:

| What upstream does | What happens here | Fixable? |
|---|---|---|
| Moves the CDN / gateway | Direct calls fail, tunnel errors | Yes — change the host |
| Changes the signing scheme or key | Every request 401/403 | Yes — re-derive it |
| Changes the request body shape | Errors, or empty responses | Yes — reserialize |
| Renames SSE events or moves the payload | Answer arrives but renders empty | Yes — fix the parser |
| Adds a CAPTCHA / human check | **Cannot be automated around** | No — you would have to solve it in the browser |
| Removes or locks down the entry point | **The plugin is dead** | No |

**The first four are fixable. The last two are not.** That is not a question of effort — it is the ceiling of
this whole category of plugin, because it is built on something nobody promised to keep stable.

### When it breaks

1. **Check [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues) first** — odds are someone already reported it
2. Ask in the [community chat](#community), or add me on WeChat
3. Open an issue and include: **the exact error text**, which model, your Tabbit Browser version, and the plugin version

### What I commit to

- **I will keep up with it** — as long as the API is still reversible and I have the time, I will fix it and
  document the change in [CHANGELOG](CHANGELOG.md) and the release notes
- **I will not pretend it still works** — if it cannot be fixed, I will mark it "⚠️ broken" at the top of this
  README instead of leaving people to waste an afternoon on it
- **No paywall, no commercial customization, no circumventing paid features** — see [About this project](#about-this-project)

---

## Development

```
lib/
  index.js              entry: provider registration, Config schema, HTTP routes
  tabbit-client.js      client: proxy tunnel, HMAC signing, SSE parsing, truncation
  account-pool.js       account pool: strategies, health checks, failover, quota
  cookie-import.js      sign-in import: CDP / offline DPAPI / manual paste
  store.js              encrypted storage (DPAPI / AES-GCM)
  rate-limit.js         concurrency gate + rate-limit backoff
  detect-environment.js environment detection: installed? signed in?
  file-attachments.js   file handle parsing + reading
  shim.js               (unused) OpenAI-compatible loopback shim
docs/                   topic-by-topic measurements
scripts/                self-tests
```

### Running tests

```bash
node scripts/selftest.mjs              # core paths
node scripts/selftest-truncate.mjs     # question preservation
node scripts/selftest-memory.mjs       # memory extraction
node scripts/selftest-reasoning.mjs    # reasoning blocks
node scripts/selftest-attachments.mjs  # file attachments
node scripts/selftest-concurrency.mjs  # concurrency and rate limits
node scripts/selftest-tier.mjs         # membership tiers and availability
```

**There are 20 self-test scripts under `scripts/`.** The pure-logic ones (truncation and question preservation, capacity policy, account pool, badges, tier detection, memory extraction, reasoning, concurrency gate, attachment parsing, settings-page backend routes) need no account; run them directly. The ones named with `-real` / `e2e` / `thinking-models` call the live Tabbit endpoint and need a working account plus proxy, and `selftest-detect.mjs` only reports local environment detection.

---

## Documentation

| Document | Contents |
|---|---|
| [Disclaimer](docs/DISCLAIMER.md) | **Required reading**: account risk, protocol fragility, liability |
| [Context capacity](docs/capacity-and-switching.md) | Where the 19 KB limit comes from, compaction thresholds |
| [Concurrency](docs/concurrency-and-onboarding.md) | Rate-limit rules, retries, onboarding |
| [Permissions & memory](docs/permissions-memory-context.md) | What Tabbit can and cannot do here |
| [Local capabilities](docs/local-capabilities.md) | Why Tabbit's native local features are unusable |
| [Reasoning & memory](docs/reasoning-and-memory.md) | Reasoning blocks, memory retention |
| [Bug-fix log](docs/bugfix-2026-12-03.md) | Three real bugs and their root causes |
| [Ecosystem research](docs/ecosystem-research.md) | How sibling plugins are built and maintained |
| [Publishing guide](docs/PUBLISHING.md) | From local source to a one-command install: GitHub, Release, npm, market submission |

---

## Community

Install problems, breakage, "the API changed", feature requests — all welcome. **Please be specific about the
symptom**; "it doesn't work" does not tell me whether it failed to install or failed to answer.

### Community chat (WeChat, Chinese)

<p align="center">
  <img src="assets/community-qr.png" width="260" alt="dsh-connect-tabbit community group QR code">
  <br>
  <sub>WeChat group: dsh-connect-tabbit 插件交流群</sub>
</p>

> **The group QR is generated by WeChat and expires after 7 days** — the expiry date is printed on the image.
> If it says "this QR code has expired", or the group is full (200 members), use the option below.

### Add me on WeChat (expired or full group)

<p align="center">
  <img src="assets/wechat-qr.png" width="200" alt="Author WeChat QR code">
  <br>
  <sub>Say "Tabbit plugin" when adding, and I'll pull you into the group</sub>
</p>

The personal WeChat QR **does not expire**, so this entry point stays valid.

### GitHub

- **Bugs / feature requests**: [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues)
- **Usage discussion**: [Discussions](https://github.com/dx2020z/dsh-connect-tabbit/discussions)

When opening an issue, include:

- **The exact error text** (a screenshot is fine — not just "it errored")
- Which **model** was involved (`Default` and premium models behave differently)
- **Plugin version**, **DSH version**, **Tabbit Browser version**
- Whether it only happens in long conversations, or in a fresh one too

> I have a day job, so replies may take a day or two — but **I read every issue**.

---

## About this project

I am an individual developer. I built this mainly to **learn two things**: how DSH's plugin layer
(`LlmAdapter`) works, and what it actually takes to reverse-engineer an undocumented private API — from
capturing traffic and verifying the signature to stitching SSE events back into a coherent answer. The whole
process is written up in [docs/](docs/).

So, up front:

- **It is free, and it will stay free.** No paid tier, no "pro features", no sponsorship-gated functionality
- **No commercial customization**, no reselling accounts
- **It circumvents no billing**: what you get is the quota you already had; a free account does not gain paid access
- **Please do not repackage it and sell it**, or bundle it into a paid "AI toolbox"
- **For personal study and research use only.** If you use it to violate Tabbit's or DeepSeek's terms, that is on you

If it helps, a ⭐ is nice; a bug report is better.

### Its shortcomings, stated plainly

This is not a polished commercial product:

- **No tool calling** — a limitation of Tabbit's protocol, not an unfinished feature
- **Only ~19 KB of context** — set by the upstream request body limit
- **Any upstream change may break it** — see [Upstream changes and maintenance](#upstream-changes-and-maintenance)
- **Automatic import is only verified on Windows** (other platforms paste cookies by hand)
- **The tests cover the traps I hit**, not every trap you will hit in production

---

## Acknowledgements

Architecture informed by these projects (MIT / Apache-2.0) — none of this would have worked without them:

- [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) — loopback shim + account pool
- [dsh-connect-lingxi](https://github.com/mzhz666/dsh-connect-lingxi) — dual-channel design and disclaimer wording
- [dsh-grok-online](https://github.com/cc1104666/dsh-plugins/tree/main/packages/dsh-grok-online) — local relay + provider registration

And thanks to DSH itself — the plugin seam is clean enough that a third party can plug in a completely
different model channel.

---

## Disclaimer

This project is **for personal study and research use only**. Connecting to a third-party service through a
non-public API carries the risk of reduced functionality and **account suspension**; working normally and
being billed normally **does not** mean you have official authorization. You bear all consequences of using
this project; the author is not liable for any direct or indirect loss.

Not affiliated with, or endorsed by, Tabbit or DeepSeek. Full terms in the [Disclaimer](docs/DISCLAIMER.md).

---

## License

[MIT](LICENSE) · Copyright (c) 2026 [dx2020z](https://github.com/dx2020z)

<p align="center">
  <sub>If this plugin saved you an afternoon, say so in the group.</sub>
</p>
