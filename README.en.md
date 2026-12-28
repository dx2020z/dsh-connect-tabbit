# DSH Connect Tabbit

Connects Tabbit Browser's built-in models to DeepSeek Harness as a separate model channel.

[简体中文](README.md) | English | [Changelog](CHANGELOG.md) | [Docs](#docs)

<details>
<summary>Read this before installing</summary>

This plugin is built by reverse-engineering Tabbit's undocumented API, so **there is a
risk of your account being banned**. Use a throwaway account, not one tied to a paid
subscription or important data. Full terms in the [disclaimer](docs/DISCLAIMER.en.md).

It depends on Tabbit's server-side endpoints, so a Tabbit update can break it or change
its behaviour. This is not a stable long-term solution. That is the ceiling for this kind
of plugin.

Two hard limits: **no tool calling** (it can chat, but cannot read your files or run
commands), and **no image input**.

You also **must be able to reach `web.tabbit.ai`**. A direct connection from mainland
China is blocked by the CDN (403), so an HTTP proxy is required. When the proxy is down,
both setup and chat fail with errors that look a lot like "the plugin is broken". Check
the proxy first; it is usually not the plugin.

</details>

---

## What this is

DSH's model picker gains a Tabbit channel with 36 models available right now.

`Default` is free and unlimited: five consecutive calls left the quota percentage
unchanged, so it works as a long-term fallback.

It solves this problem: when every other provider is unavailable (quota exhausted,
membership expired, network blocked), you still have a usable text channel for coding
help, Q&A, translation, editing and analysis.

It does not solve agent tasks that need local file access, command execution or browser
control. This channel cannot do those.

---

## Before you start

### What you need

- DSH `>=0.1.7-rc.1` (upper bound `<0.5.0-0`; 0.3.x / 0.4.x untested at runtime, see [Supported DSH versions](#supported-dsh-versions))
- Node `>=22.5` (auto-import uses `node:sqlite`)
- Windows for automatic sign-in import (DPAPI); other platforms can paste a cookie by hand
- A working HTTP proxy (Tabbit's endpoints are not directly reachable)
- Tabbit Browser and an account

### No Tabbit account yet

Then you need to register one, otherwise there is no session for the plugin to import.

There is a difference worth spelling out: **registering directly on the site gives you no
membership**, so you are limited to the free standard model and the 18
membership-only models stay out of reach.

Registering through an invite link, then completing one conversation on desktop, gives
**both sides 3 days of Pro**. During those three days all 36 models work, including the
ones that normally require a paid plan.

The author's invite link: **<https://web.tabbit.ai/activity/invite/E04F4092>**

I measured this myself, and it is the account I use. Going through this link costs you
nothing extra. Tabbit simply rewards the inviter with a few days of membership. You spend
the same time registering and both sides end up with a few free days. Skip this section if
you already have an account.

> The link points at international Tabbit, which is what this plugin connects to by default.

---

## Install

You do not need to wait for the marketplace. The plugin is installable the moment the
repository is public. The marketplace is only an index; it hosts nothing, and installs
still pull from GitHub or npm.

There are four ways to install it, ordered by convenience. The first is recommended and
needs no command line.

### Option 1: a few clicks in the UI (recommended)

In DSH, open **Plugins** in the sidebar, click **Add plugin** in the top right, and paste:

```
github:dx2020z/dsh-connect-tabbit
```

Then click **Install**. pnpm's output streams while it runs, and you are offered
**Enable now** when it finishes.

This route means no command to remember and no profile name to look up, and any failure is
reported right there in the UI. Restart DSH afterwards, see "After installing" below.

### Option 2: command line, from GitHub

If you prefer a terminal:

```bash
dsh plugin --profile desktop add github:dx2020z/dsh-connect-tabbit
```

Replace `desktop` with your own profile name; on a single-profile desktop install it is
usually `desktop`. For the Web build it is `web`, and for a TUI setup whatever that profile
is called.

### Option 3: from npm (available after the first publish)

```bash
dsh plugin --profile desktop add dsh-connect-tabbit
```

The shortest command, but it needs the package to be on npm first. **It is not published
yet**, so this route does not work today. I will say so in
[Releases](https://github.com/dx2020z/dsh-connect-tabbit/releases) when it does.

### Option 4: from source

If you want to read the code or change it:

```bash
git clone https://github.com/dx2020z/dsh-connect-tabbit.git
cd dsh-connect-tabbit
dsh plugin --profile desktop add link:<absolute path to the cloned directory>
```

`link:` creates a symlink, so source edits take effect after a DSH restart without
reinstalling. Good for tinkering.

You can also use **Code → Download ZIP** on the GitHub page and install the extracted
directory with the same `link:` command.

### After installing

**You must restart the DSH process** before the Tabbit channel shows up in the model picker.

This plugin has no install scripts, so pnpm's build approval should not appear. If it does,
read what it wants to run before agreeing. It is usually a pending approval left by a
different plugin in the same profile, not this one.

If the entry is still missing afterwards, see
[Using it → Where the settings page is](#where-the-settings-page-is).

### If the install fails

**`Cannot access GitHub`, or a timeout**: the network cannot reach GitHub. DSH offers to
switch to a mainland China mirror; alternatively, use a proxy and retry.

**`ERR_PNPM_IGNORED_BUILDS`**: almost always a pending build script left by a *different*
plugin in the profile. pnpm re-validates the whole dependency tree on every `add`. Approve
those scripts on the Plugins page, or deal with that plugin first.

**Installed but no Tabbit anywhere**: DSH was not restarted, or the browser page was not
reloaded. Do both.

**`ERESOLVE` version conflict**: your DSH version is outside the supported range; see
[Supported DSH versions](#supported-dsh-versions).

### Proxy

The default is `127.0.0.1:7897` (Clash Verge's default port), configurable in the settings
page. The proxy is a hard requirement, not an optimization. Without it nothing works.

Environment variables `TABBIT_PROXY_HOST` / `TABBIT_PROXY_PORT` explicitly override the
settings page (for unattended or portable setups).

With a dead proxy (0.3.1+): startup does not stall (activation makes zero network
requests; the model catalog is refreshed a few seconds later from the disk cache),
accounts are **not** mistakenly cooled down (network failure is not account failure),
and the error points to "check the proxy settings" instead of "no available account".

---

## Using it

### Where the settings page is

Settings panel → **Tabbit** in the left navigation.

It is its own settings section, sitting alongside General, Models and Plugins. It is **not
inside the Plugins page, and not in the model picker**. If you cannot see it in that
navigation column, hard-reload the page first (`Ctrl + Shift + R`). The plugin ships a
browser half, and restarting without reloading may not be enough.

### What is on that page

Top to bottom, roughly:

- Two notices: whether a proxy is required, which edition you are on. Most "it won't
  connect" answers live here
- Environment: whether Tabbit is installed, which profile is signed in, what to do next
- Accounts: import, read quota, switch; each account shows whether its credential is still
  valid, plus used and remaining quota
- Model catalog: every model with its own checkbox; unchecked ones stay out of the DSH
  picker, one click hides all membership-only models
- API host: international, domestic, or custom
- What gets sent to Tabbit: memory / system prompt / conversation history / `@`-files,
  switchable separately
- Custom instruction: leave it empty and nothing is injected; anything you write is sent at
  the very front of every request

The last two blocks (capability limits, where your data goes) are not settings. They
describe where this channel's boundaries are.

### Importing an account

Click "Import from Tabbit". It tries two routes automatically: CDP if Tabbit is running
with a debugging port, or offline decryption via Windows DPAPI if Tabbit is fully closed.
Manual cookie pasting is the fallback.

**Tabbit 2.0 can sign in several accounts** (as separate Chromium profiles: `Default`,
`Profile 1`…, each with its own sign-in and region). The Environment section lists every
signed-in profile with its account label (masked email/phone) and region (`intl` / `cn`);
each profile maps to one imported account. Pick a profile under "Profile to import" before
importing — a `cn` account automatically uses `web.tabbit.com`.

Cookies are stored encrypted at `~/.dsh/tabbit-connect.json`, never in plain text. The
import also asks the server once whether the credential is actually still valid, so you
never end up believing an import succeeded when the ticket was already dead.

Tabbit has to be fully closed for the offline path because Chromium-family browsers hold an
exclusive lock on the cookie database, so even a shared read fails while it is running.

### Adding a second account

**With Tabbit 2.0**: sign in to a second account in Tabbit (switch profile), then select
that profile under "Profile to import" and import it.

**Older Tabbit** (single-account): click "Sign in to another account in a new window".
It opens a separate Tabbit window with its own profile, leaving the one you are using untouched.

That button exists for a specific reason. Older Tabbit has no account switcher: you can
only sign out and sign back in, and signing out makes the server **revoke** that account's
credential. So adding one account used to kill the previous one. Separate profiles each keep
their own sign-in, nothing is ever signed out, and multiple accounts stay valid at the
same time.

### A common setup

Some people want DSH to keep its memory and rules while **not** sending them to Tabbit.
Switch off Memory, Conversation history and System prompt, then put your own persona in
Custom instruction. Tabbit then sees only your question plus that instruction, and none of
DSH's memory gets through.

The reverse works too: leave all four on (the default) and it behaves like any other model
in DSH.

### Turning the switches off does not make Tabbit forget you

This is easy to misunderstand. **The four switches control what the plugin sends, not what
Tabbit remembers.**

Measured: with all four off, the plugin's entire outgoing content was the single word
"hello", and it still answered "hello, <my name>". The name, persona and preferences you set in
Tabbit's web UI live **in that account**; every request carries them automatically. The
plugin can neither see nor control them.

I also tried passing `personalization: false` and similar fields when creating a session —
the server returns 200 but **it has no effect in practice**, and there is no endpoint I
could find that turns personalization off.

So the real boundary is:

| Content | With the switches off |
|---|---|
| DSH memory, system prompt, conversation history | Not sent |
| Tabbit's own memory and personalization | **Still applies** |

Clearing the latter means going to Tabbit's web settings. That is account-level.

---

## Models

36 at the moment, in three tiers: one free unlimited (`Default`), 17 metered, 18
membership-only. The catalog is fetched from Tabbit at runtime, so new models appear
automatically without waiting for a plugin update.

The picker labels each model as free, new, retiring soon, or membership-only. There is one
more check: if the model you picked is not usable by the current account (expired
membership, for example), the plugin says so directly instead of letting you silently
receive an answer from a different model.

On reasoning: some models emit their thinking, which the plugin presents as expandable
reasoning blocks. `Default` and `GPT-6.2 Astra` emit none. That is decided upstream, the
plugin cannot invent it.

**One request can contain several rounds, though.** Tabbit is an agent product: for a
question that needs research it loops through think → web search → think → search again
before producing the final answer. That is visible in the web UI, but over the API only
the final text comes through complete.

The plugin now reports what actually happened in the round:

```
This round took 3 segments:
  segment 1 → web search
  segment 2 → web search
  segment 3 → answered directly
2 web searches in total.
(Tabbit did these itself; the specific search content is not visible here.)
```

**What you get**: how many searches, which tools, how many segments.
**What you do not**: the actual queries and pages fetched — upstream never puts them in
the event stream. To see the full process, use "Open in browser" and look at that
account's web UI.

See [reasoning and memory](docs/reasoning-and-memory.md).

One trap worth calling out separately: Tabbit's server **does not error on an unavailable
model, it silently answers with a different one**. Passing a non-existent model name
returned a Gemini answer with no warning. So the plugin blocks first, rather than letting
you believe you are talking to Claude when you are not.

---

## What it cannot do

**No tool calling.** Tabbit is not a bare model API; it is a product with its own agent.
Anything involving reading files, running commands or searching makes it dispatch its own
sub-agent and return an empty body. Instructing it to emit a tool protocol gets an explicit
refusal ("not a valid authorization or execution mechanism, I did not follow it"). I tried
seven workarounds; all failed.

So the plugin declares no tool support, and raises a clear error on an empty body rather
than pretending it answered. This channel suits chatting, coding help, Q&A, translation and
analysis; it does not suit tasks that need to touch your machine.

**It cannot see files on your computer.** The model runs in the cloud. Uploading a file in
Tabbit's web UI sends it to their servers; here, the request is text we assemble locally.

The one exception is a file you explicitly `@`-mention: the plugin reads it and sends the
contents. That content is uploaded as well, so turn the feature off in settings for
anything sensitive.

**Context is about 19 KB.** Tabbit's request body caps at roughly 20,000 bytes, around
6,300 Chinese characters or 19,000 English ones. Anything longer is truncated, so long
conversations forget. Truncation preserves your question and the memory first and
sacrifices the middle of the history. See [context capacity](docs/capacity-and-switching.md).

**Mermaid diagrams and HTML pages show up as plain code.** That is not the plugin — it
passes Tabbit's text through unchanged. DSH's renderer simply has neither capability: it
ships no mermaid library, and it does not render raw HTML as a page (it shows the source,
which is the safe default).

Tables and maths are fine: they render as real tables and KaTeX. Measured — when Tabbit
wrote `$O(n^2)$`, DSH displayed it correctly.

To see mermaid or HTML actually rendered, use "Open in browser" and look at that account's
web UI, which renders everything.

---

## Multiple accounts and rate limits

One Tabbit profile holds one active sign-in, so each account is imported once (see above).

Account selection has three strategies: stick with the current account until it fails
(default), prefer the one with the most quota left, or prefer the one with the fewest
failures. Expired sign-ins and exhausted quota switch automatically. With more than one
account a rate limit also switches first, because limits are per account and the other one
is usually idle; with a single account it retries in place instead.

On concurrency, Tabbit limits how many requests are in flight, not how fast you send them.
Three at once is fine; five loses two. So the plugin caps at two by default and queues the
rest rather than failing them. Answers taking a few extra seconds is normal. That is the
queue. Only past 40 seconds is it probably stuck.

Details in [concurrency](docs/concurrency-and-onboarding.md).

---

## Supported DSH versions

Declared range `>=0.1.7-rc.1 <0.5.0-0`, verified against `0.2.2-rc.5`. Everything in
0.3.x / 0.4.x (rcs included) is installable — verified version by version with
`check-peer-range` under **the host's real matching semantics**: the host's
install-time check (`dsh-app-boot` plugin-compatibility) runs with
`includePrerelease: true`, so one wide range covers every prerelease and release in
the interval (same approach as workbuddy and other leading plugins).

When DSH ships 0.5, bump the upper bound to `<0.6.0-0` and that's it. The bound only
keeps out prereleases of the next, not-yet-adapted minor.

**0.3.x / 0.4.x are guaranteed installable, not runtime-tested** — the code carries
defensive measures (`connection` read as an optional service, `locale` as a soft
dependency); if anything misbehaves, file an issue with your DSH version.

---

## Configuration

Change these in DSH → Settings → Plugins → DSH Connect Tabbit. The ones you are likely to
touch:

`proxyHost` and `proxyPort` are the proxy address and port, defaulting to `127.0.0.1:7897`.
`strategy` is the account-selection strategy, default `sticky`. `defaultModel` defaults to
`Default`. `maxConcurrentRequests` caps concurrency at 2. `rateLimitRetries` defaults to 3.
`timeoutSeconds` is the per-request timeout, default 300. `readFileAttachments` controls
whether `@`-mentioned files are read, on by default.

There is also `contextWindowTokens`, default `200000`, and **you should not lower it**.
DSH's compaction threshold is
`min(contextWindow × 0.8, contextWindow − maxTokens − 65536)`. A window that is too small
makes the result negative, so every request triggers compaction and then fails. The plugin
has a guard that clamps it, but if you edited the config yourself, restoring the default is
the fix.

Full configuration notes are in [context capacity](docs/capacity-and-switching.md).

---

## FAQ

Cannot find the Tabbit settings page: hard-reload first (`Ctrl + Shift + R`), confirm you
restarted DSH, confirm the plugin is enabled. If all three are true and it is still
missing, open the Plugins page and look for the `dsh-connect-tabbit` card; the same panel
is mounted there.

No Tabbit channel in the model picker: check the plugin is enabled, restart DSH, and look
at the plugin log for errors.

"No Tabbit account imported yet": open Settings → Tabbit and click "Import from Tabbit".

"Sign-in expired" or `LOGIN_INVALIDATED`: you signed out in Tabbit Browser, or the cookie
was rotated. Sign in again, then re-import from the settings page. If you have several
accounts, just switch to one that still works.

"Tabbit was not started with a debugging port": launch Tabbit with a debugging port, or
more simply, fully close Tabbit and use the offline decrypt path, which does not need one.

"Tabbit returned an empty body": the most common failure shape; the plugin includes a
diagnosis. Usually Tabbit decided this request needed its own agent to do the work. Rephrase
or try another model.

"No safe compaction range": do not lower `contextWindowTokens`; restore the default
`200000`.

Answers get cut off, or it forgets earlier turns: the 19 KB hard limit. Start a new
conversation, or put the important details in the most recent turns.

macOS / Linux: automatic import is Windows-only (DPAPI). Other platforms can use the manual
cookie path: copy the full `Cookie` header from the browser dev tools.

---

## When upstream changes

This plugin has no models of its own. All it does is use your sign-in to call the endpoints
Tabbit already calls, so its usability depends entirely on upstream.

If they change the CDN host, the signature, the request body shape, or the SSE event names, I
can follow those. If they add a CAPTCHA or shut the entry point, that cannot be worked
around: you would have to act in the browser, or the plugin is simply dead.

**When it breaks, check [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues)
first**. Odds are someone already reported it. If you open a new one, include the exact
error, which model, your Tabbit version and the plugin version.

My commitment is simple: I keep up with it while it is fixable, and when it is not I mark it
"broken" at the top of this README instead of leaving people to waste an evening.

---

## What is planned next

This plugin keeps being worked on. Things already verified as doable and queued:

Short term: get around the context limit by uploading through the official document
attachment path. Right now history that does not fit in 19 KB is simply dropped; attachments
would carry the whole history. The technical path is mapped out. What remains is
implementation and verification.

Medium term: re-test tool calling. I tried seven variations earlier and all failed, but that
batch was designed wrong: I left `agent_mode` on, which means letting Tabbit execute the
tools itself, so of course it intercepted them. Two sibling projects do the opposite:
explicitly disable the built-in agent and have the model emit calls through a text
protocol, and they claim it works. Worth redoing properly; if it holds, this channel gains
a whole new capability.

Long term: catalog, quota and concurrency tracking upstream adjustments. There is no finish
line for this kind of plugin. Upstream moves and it has to move with it.

Ideas and bug reports are welcome any time. This project will keep being maintained; there
is no "author walked away and the plugin rotted" scenario here. If that day ever comes I
will say so explicitly.

---

## Docs

- [Disclaimer](docs/DISCLAIMER.en.md): account risk, protocol fragility, liability.
  **Read before installing**
- [Context capacity](docs/capacity-and-switching.md): where the 19 KB limit comes from, and
  the compaction threshold
- [Concurrency](docs/concurrency-and-onboarding.md): measured limits, retries, onboarding
- [Permissions and memory](docs/permissions-memory-context.md): what Tabbit can touch here
- [Local capabilities](docs/local-capabilities.md): why Tabbit's native local features are
  unusable and what the plugin does instead
- [Reasoning and memory](docs/reasoning-and-memory.md): how reasoning blocks and memory work
- [Publishing guide](docs/PUBLISHING.md): from local source to a one-command install

---

## Community

Install problems, breakage, upstream changes, feature requests are all welcome. When
reporting a bug, describe the symptom concretely. "It doesn't work" does not tell me whether
it failed to install or failed to answer.

WeChat group (the QR is generated by WeChat, valid 7 days, expiry printed on the image):

<img src="assets/community-qr.png" width="240" alt="Community group QR code">

If the code has expired or the group is full, add me on WeChat and I will pull you in. The
personal code does not expire, so that entry point stays valid.

<img src="assets/wechat-qr.png" width="180" alt="Author WeChat QR code">

On GitHub: [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues) for bugs,
[Discussions](https://github.com/dx2020z/dsh-connect-tabbit/discussions) for usage.

I have a day job, so replies may take a day or two, but I read every issue.

---

## About this project

I am an individual developer. I built this mainly to learn two things: how DSH's plugin
layer works, and what it actually takes to reverse-engineer an undocumented private API.

Most of what I work on is DSH tooling and skills; this plugin is one piece of it. If you
find it useful, a star is enough. Not for vanity. It tells me someone is still using it,
which is what keeps me working on it. A bug report is worth more than a star.

It is free and stays free. No paid tier, no pro features, no sponsorship unlock. No
commercial customization, no reselling accounts, no billing circumvented: what you get is
the quota you already had, and a free account does not gain paid access.

Please do not repackage and sell it, or bundle it into a paid "AI toolbox".

For personal study and research only. If you use it to violate Tabbit's or DeepSeek's terms,
that is on you.

### Its limitations

No tool calling: a protocol limit, not an unfinished feature. About 19 KB of context, set by
the upstream request body. Any upstream change may break it. Automatic import is only
verified on Windows. The tests cover the traps I hit, not every trap you will hit.

---

## Development

Module responsibilities are documented in the source. Self-tests live in `scripts/`: 36 of
them, 26 fully offline (298 assertions) needing neither an account nor a proxy:

```bash
node scripts/check-repo.mjs             # repository preflight
node scripts/check-secrets.mjs          # credential scan
node scripts/check-public-boundary.mjs  # public-content boundary
node scripts/selftest-routes.mjs        # settings-page backend routes
node scripts/selftest-store.mjs         # credential storage and settings persistence
```

The other 10 read a real account or call the live Tabbit endpoint (not all have a `-real`-style
name: `selftest-tier`, `selftest-pool`, `selftest-badge`, `selftest-coherence`,
`selftest-capacity`, `selftest-agentmode`, `selftest-adapter-flow`, `selftest-concurrency`,
`selftest-thinking-models`, `selftest`) and need a working account and proxy on this machine.

Code structure, protocol details and the traps are in the comments under `lib/` and in the
docs.

## License

MIT · 2026 [dx2020z](https://github.com/dx2020z)

Not affiliated with, or endorsed by, Tabbit or DeepSeek.
