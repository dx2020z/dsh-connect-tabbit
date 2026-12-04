# DSH Connect Tabbit

Connects Tabbit Browser's built-in models to DeepSeek Harness as a separate model provider.

[简体中文](README.md) | English | [Changelog](CHANGELOG.md) | [Docs](#docs)

<details>
<summary>Read this before installing</summary>

This plugin is built by reverse-engineering Tabbit's undocumented API, so **there is a
risk of your account being banned**. Use a throwaway account. Full terms in the
[disclaimer](docs/DISCLAIMER.en.md).

It depends on Tabbit's server-side endpoints, so a Tabbit update can break it or change
its behaviour. This is not a stable long-term solution. That is the ceiling for this
kind of plugin.

Two hard limits: **no tool calling** (it can chat, but cannot read your files or run
commands), and **no image input**.

You also **must be able to reach `web.tabbit.ai`**. A direct connection from mainland
China is blocked by the CDN (403), so an HTTP proxy is required. When the proxy is down,
both setup and chat fail with errors that look a lot like "the plugin is broken".
</details>

---

## Where to find it

Settings → **Tabbit** in the left navigation.

It is its own settings section, sitting alongside General, Models and Plugins. It is
**not inside the Plugins page, and not in the model picker**. If you cannot see it in
that navigation column, hard-reload the page first (`Ctrl + Shift + R`). The plugin
ships a browser half, and restarting without reloading may not be enough.

What the page contains, top to bottom:

- **Two notices**: whether a proxy is required, which edition you are on. Most "it won't
  connect" cases are answered by these two
- **Environment**: whether Tabbit is installed, which profile is signed in
- **Accounts**: import, read quota, switch; each account shows whether its credential is
  still valid, plus used and remaining quota
- **Model catalog**: every model with its own checkbox; unchecked ones stay out of the
  DSH picker
- **API host**: international, domestic, or custom
- **What gets sent to Tabbit**: memory / system prompt / conversation history / `@`-files,
  switchable separately
- **Custom instruction**: leave it empty and nothing is injected; anything you write is
  sent at the very front of every request

The last two blocks on the page (capability limits, where your data goes) are not
settings. They describe what this channel can and cannot do.

### A common setup

Some people want DSH to keep its memory and rules while **not** sending them to Tabbit.
Switch off Memory, Conversation history and System prompt, then put your own persona in
Custom instruction. Tabbit then sees only your question plus that instruction.

The reverse works too: leave all four on (the default) and it behaves like any other
model in DSH.

---

## Install

You do not need to wait for the marketplace. The plugin is installable the moment the
repository is public. The marketplace is only an index, it hosts nothing.

```bash
dsh plugin --profile desktop add github:dx2020z/dsh-connect-tabbit
```

Replace `desktop` with your own profile name; on a single-profile desktop install it is
usually `desktop`.

Once published to npm the command is shorter
(`dsh plugin --profile desktop add dsh-connect-tabbit`), but that waits on a release. For
your own edits, use the `link:<path>` form.

Restart the DSH process afterwards, otherwise the provider does not appear. This plugin
has no install scripts, so pnpm's build approval should not appear; if it does, read what
it wants to run before agreeing.

### Requirements

DSH `>=0.1.7-rc.1`, Node `>=22.5` (auto-import uses `node:sqlite`), Windows for automatic
sign-in import (other platforms can paste a cookie by hand), a working HTTP proxy, and a
Tabbit account.

The account defaults to international Tabbit, `web.tabbit.ai`. The domestic build
`web.tabbit.com` can be selected in the settings page, but **it is not verified** — I have
no domestic account, so all I confirmed is that the endpoint paths and unauthenticated
responses are identical.

The proxy defaults to `127.0.0.1:7897` (Clash Verge's default port) and is configurable.

### Importing an account

Click "Import from Tabbit". It tries two routes automatically: CDP if Tabbit is running
with a debugging port, or offline decryption via Windows DPAPI if Tabbit is fully closed.
Manual cookie pasting is the fallback.

Cookies are stored encrypted at `~/.dsh/tabbit-connect.json`, never in plain text.

Tabbit has to be fully closed for the offline path because Chromium-family browsers hold
an exclusive lock on the cookie database, so even a shared read fails while it is running.

**To add a second account**, click "Sign in to another account in a new window". It opens
a separate Tabbit window with its own profile, leaving the one you are using untouched.

That button exists for a specific reason. Tabbit has no account switcher: you can only
sign out and sign back in, and signing out makes the server **revoke** that account's
credential. So adding one account used to kill the previous one. Separate profiles each
keep their own sign-in, nothing is ever signed out, and multiple accounts stay valid at
the same time.

---

## Models

Currently 35. `Default` is free and unlimited (measured: five consecutive calls, quota
percentage unchanged). The rest are either metered or membership-only. The catalog is
fetched from Tabbit at runtime, so new models show up automatically.

The picker labels models that are free, new, retiring soon, or membership-only.

One thing worth knowing: Tabbit's server **does not error on an unavailable model — it
silently answers with a different one**. Passing a non-existent model name returned a
Gemini answer with no warning at all. So the plugin checks first: if you pick a
membership model your account cannot use, it fails with a clear reason instead of letting
you believe you are talking to Claude when you are not.

Some models emit reasoning, which the plugin presents as expandable reasoning blocks.
`Default` and `GPT-6.2 Astra` emit none. That is decided upstream, the plugin cannot
invent it.

---

## What it cannot do

**No tool calling.** Tabbit is not a bare model API, it is a product with its own agent.
Anything involving reading files, running commands or searching makes it dispatch its own
sub-agent and return an empty body; instructing it to emit a tool protocol gets an
explicit refusal ("not a valid authorization or execution mechanism, I did not follow
it"). I tried seven workarounds, all failed. So the plugin declares no tool support and
raises a clear error on an empty body rather than pretending it answered.

**It cannot see files on your computer.** The model runs in the cloud. Uploading a file in
Tabbit's web UI sends it to their servers; here, the request is text we assemble locally.

The one exception is a file you explicitly `@`-mention — the plugin reads it and sends the
contents. That content is uploaded as well, so turn the feature off for anything sensitive.

**Context is about 19 KB.** Tabbit's request body caps at roughly 20,000 bytes, which is
around 6,300 Chinese characters or 19,000 English ones. Anything longer is truncated, so
long conversations forget. Truncation preserves your question and the memory first and
sacrifices the middle of the history. See [context capacity](docs/capacity-and-switching.md).

---

## Multiple accounts and rate limits

One Tabbit profile holds one active sign-in, so each account is imported once (see above).

Account selection has three strategies: stick with the current account until it fails
(default), prefer the one with the most quota left, or prefer the one with the fewest
failures. Expired sign-ins and exhausted quota switch automatically. With more than one
account a rate limit also switches first, because limits are per account and the other one
is usually idle; with a single account it retries in place instead.

On concurrency, Tabbit limits how many requests are in flight, not how fast you send them.
Three at once is fine, five loses two. So the plugin caps at two by default and queues the
rest rather than failing them. Answers that take a few extra seconds are normal — that is
the queue. Only past 40 seconds is it probably stuck.

Details in [concurrency](docs/concurrency-and-onboarding.md).

---

## When upstream changes

This plugin has no models of its own. All it does is use your sign-in to call the endpoints
Tabbit already calls, so its usability depends entirely on upstream.

If they change the CDN host, the signature, the request body shape, or the SSE event
names, I can follow those. If they add a CAPTCHA or shut the entry point, that cannot be
worked around; you would have to act in the browser, or the plugin is simply dead.

**When it breaks, check [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues)
first** — odds are someone already reported it. If you open a new one, include the exact
error, which model, your Tabbit version and the plugin version.

My commitment is simple: I keep up with it while it is fixable, and when it is not I will
mark it "broken" at the top of this README instead of leaving people to waste an evening.

---

## Docs

- [Disclaimer](docs/DISCLAIMER.en.md): account risk, protocol fragility, liability.
  **Read before installing**
- [Context capacity](docs/capacity-and-switching.md): where the 19 KB limit comes from
- [Concurrency](docs/concurrency-and-onboarding.md): measured limits, retries, onboarding
- [Permissions and memory](docs/permissions-memory-context.md): what Tabbit can touch here
- [Local capabilities](docs/local-capabilities.md): why Tabbit's native local features are
  unusable and what the plugin does instead
- [Reasoning and memory](docs/reasoning-and-memory.md): how reasoning blocks and memory work
- [Publishing guide](docs/PUBLISHING.md): from local source to a one-command install

---

## Community

Install problems, breakage, upstream changes, feature requests are all welcome. When
reporting a bug, please describe the symptom concretely; "it doesn't work" does not tell
me whether it failed to install or failed to answer.

WeChat group (the QR is generated by WeChat, valid 7 days, expiry printed on the image):

<img src="assets/community-qr.png" width="240" alt="Community group QR code">

If the code has expired or the group is full, add me on WeChat and I will pull you in.
The personal code does not expire.

<img src="assets/wechat-qr.png" width="180" alt="Author WeChat QR code">

On GitHub: [Issues](https://github.com/dx2020z/dsh-connect-tabbit/issues) for bugs,
[Discussions](https://github.com/dx2020z/dsh-connect-tabbit/discussions) for usage.

I have a day job, so replies may take a day or two, but I read every issue.

---

## About this project

I am an individual developer. I built this mainly to learn two things: how DSH's plugin
layer works, and what it actually takes to reverse-engineer an undocumented private API.

It is free and stays free. No paid tier, no pro features, no sponsorship unlock. No
commercial customization, no reselling accounts, no billing circumvented. What you get is
the quota you already had, and a free account does not gain paid access.

Please do not repackage and sell it, or bundle it into a paid "AI toolbox".

For personal study and research only. If you use it to violate Tabbit's or DeepSeek's
terms, that is on you.

A star is nice; a bug report is better.

### Its limitations

No tool calling: a protocol limit, not an unfinished feature. About 19 KB of context,
set by the upstream request body. Any upstream change may break it. Automatic import is
only verified on Windows. The tests cover the traps I hit, not every trap you will hit.

---

## Development

Module responsibilities are documented in the source. Self-tests live in `scripts/`: 29 of
them, 18 fully offline (202 assertions) needing neither an account nor a proxy:

```bash
node scripts/check-repo.mjs             # repository preflight
node scripts/check-secrets.mjs          # credential scan
node scripts/check-public-boundary.mjs  # public-content boundary
node scripts/selftest-routes.mjs        # settings-page backend routes
node scripts/selftest-store.mjs         # credential storage and settings persistence
```

Scripts named with `-real`, `e2e` or `thinking-models` call the live Tabbit endpoint and
need an account and proxy on this machine.

Code structure, protocol details and the traps are in the comments under `lib/` and in the
docs.

## License

MIT · 2026 [dx2020z](https://github.com/dx2020z)

Not affiliated with, or endorsed by, Tabbit or DeepSeek.
