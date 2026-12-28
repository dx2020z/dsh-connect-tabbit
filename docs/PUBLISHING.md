# 发布指南

从这台机器上的源码，到别人能一条命令装上的插件。按顺序做完，每一步都有可验证的产物。

- 目标一：GitHub 公开仓库
- 目标二：`dsh plugin add` 能装
- 目标三：收录进 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)（DSH 插件市场的上游列表）

---

## 0. 首次发布前要替换的两处

> **本仓库已完成第 1 项**（`REPLACE_ME` 已替换为 `dx2020z`）。这一节留给 fork 或改名后重新初始化的人。

| 占位符 | 在哪 | 怎么处理 |
|---|---|---|
| `REPLACE_ME` | `package.json`、`README.md`、`README.en.md`、`submit/*.yml` | 跑一次 `node scripts/set-repo.mjs <你的GitHub用户名>` |
| `assets/community-qr.png` | README 的「交流与反馈」一栏 | 群二维码 7 天过期，需定期更换；个人微信码不过期，作为兜底 |

一条命令搞定第一项：

```bash
node scripts/set-repo.mjs your-github-name
```

它会：把 `REPLACE_ME` 全部替换、把投稿文件重命名成 `submit/<owner>__dsh-connect-tabbit.yml`、并在结尾报告还剩什么问题。

> 仓库名建议就叫 `dsh-connect-tabbit`——`package.json` 的 `name` 与仓库名一致时，`dsh plugin add github:<owner>/<repo>` 最不容易出错。

---

## 1. 建 GitHub 仓库

```bash
git init
git add -A
git commit -m "feat: initial release v0.1.0"
git branch -M main
git remote add origin https://github.com/<owner>/dsh-connect-tabbit.git
git push -u origin main
```

推完去仓库设置里做三件事：

1. **Topics** 加 `dsh-plugin`（收录要求，CI 会查）。
2. Description 填一句和 `package.json` 里 `description` 一致的话。
3. 如果你要发 npm，确认 `package.json` 的 `repository.url` 指向这个仓库（收录后市场靠它把 npm 包和仓库对应起来；指向别处就不会关联）。

**仓库要满 1 天**才能被收录 CI 通过。这不是对质量的判断，只是过滤「提 PR 前几分钟才建的仓库」。刚建好就提交会被挡，几小时后自动达标。

`.gitignore` 已经排除了 `node_modules/`、`*.tgz`、`~/.dsh/tabbit-connect.json` 之类的敏感文件。**推之前请自己 `git status` 再看一眼，确认没有任何 cookie / token 被带上去。**

---

## 2. 本地验证

### 2.1 发布前自检

```bash
node scripts/check-secrets.mjs        # 凭证与隐私扫描（必跑）
node scripts/check-repo.mjs --allow-placeholder   # 占位符还没替换时先这么跑
node scripts/check-repo.mjs                       # 替换完占位符后必须全绿
```

**`check-secrets.mjs` 查的是"这个仓库能不能公开"**：JWT、cookie 里的 `token=`、真实邮箱、
`C:\Users\<你的名字>` 这类本机路径、Google userId 形态。任何一项命中都会以非零退出。

`--all` 参数连 **git 历史**一起扫——文件里删掉了不等于历史里没有，这一点最容易被忽略。

`check-repo.mjs` 查 42 项：`package.json` 的入口/图标/patch 文件是否真的存在、`files` 有没有漏掉入口（漏了用户装上就是坏的）、`lib/` 的相对 import 能不能解析、`locale` 中英 key 是否对齐、`locale` 声明的 `meta.detail` 文件存不存在、README 与 docs 里的相对链接和图片是否都存在、图片是不是真的位图（扩展名写 `.png` 实际是 SVG 会被市场退稿）、`submit/` 条目是否符合市场规则、`.gitignore` 有没有挡住凭据。

`--allow-placeholder` 只放行「占位符没替换」这一项，别的一律照样查。

### 2.2 语法与单元自测

```bash
node scripts/check-syntax.mjs
node scripts/selftest.mjs
node scripts/selftest-truncate.mjs
node scripts/selftest-capacity.mjs
node scripts/selftest-pool.mjs
node scripts/selftest-badge.mjs
node scripts/selftest-tier.mjs
```

纯逻辑测试不需要网络；带 `real` / `e2e` / `thinking-models` 字样的脚本会真的打 Tabbit 接口，需要本机有可用账号和代理。

### 2.3 从本地路径装进一个干净 profile

这一步是真正能发现安装问题的检查——`node_modules` 里已有依赖会掩盖掉 `dependencies` / `peerDependencies` 写错：

```bash
dsh plugin --profile verify add "file:<插件的绝对路径>"
```

装完启动那个 profile，确认：

- [ ] 模型选择器里出现 `Tabbit` provider
- [ ] 设置页里能看到 Tabbit 面板
- [ ] 选 `Default` 模型能正常回一句话（Default 免费不限量，不消耗额度）

### 2.4 从 GitHub 装一次

```bash
dsh plugin --profile verify2 add github:<owner>/dsh-connect-tabbit
```

源码安装会走一次构建授权（`allowBuilds`）。如果你的仓库没有构建脚本，这一步应该直接过；如果卡在构建授权上，说明得走 npm 或 Release tarball（见第 3、4 节）。

---

## 3. 打 Release

```bash
git tag v0.1.0
git push origin v0.1.0
```

在 GitHub 上基于这个 tag 建 Release，标题写 `v0.1.0`，正文直接贴 `CHANGELOG.md` 里 `[0.1.0]` 那一段。

**可选但推荐**：把预构建包挂上去，市场上会优先展示它，用户也就跳过构建授权：

```bash
npm pack
# 产出 dsh-connect-tabbit-0.1.0.tgz，上传到刚才的 Release
```

挂上之后，投稿条目里可以加一行（`latest/download/` 只在请求时解析 `latest`，文件名是照字面取的——**资产名带版本号时这个链接下次发版就会 404**）：

```yaml
# 写法一：资产名不带版本号
tarball: https://github.com/<owner>/dsh-connect-tabbit/releases/latest/download/dsh-connect-tabbit.tgz

# 写法二：钉住 tag，这里带版本号是正常写法
tarball: https://github.com/<owner>/dsh-connect-tabbit/releases/download/v0.1.0/dsh-connect-tabbit-0.1.0.tgz
```

---

## 4. 发 npm（可选）

发了 npm，市场能显示下载量；**不发也完全不影响收录**，用户照样能从 GitHub 装。

```bash
npm publish
```

新包名发布完不代表立刻能装。判断标准看产物不看提示：

```bash
npm view dsh-connect-tabbit dist-tags.latest   # 应该等于你的版本
npm view dsh-connect-tabbit dist.tarball       # 这个地址要能真的下载下来
```

有时首次发布只留下一个 `0.0.0-stage` 占位版，把同一版本再发一次才会挂上真正的版本。国内镜像（`registry.npmmirror.com`）可能长时间仍把那个空壳当 `latest`，导致装的时候报 `ERR_PNPM_TARBALL_EXTRACT … Invalid checksum`。遇到这种情况让它重新抓一次：

```bash
curl -X PUT https://registry.npmmirror.com/dsh-connect-tabbit/sync
```

---

## 5. 提交收录

仓库已经公开在 `dx2020z/dsh-connect-tabbit`，所以这一步的每个值都是确定的，不需要再替换。

**投稿只有一个文件。不要手改他们的 README**——那是脚本生成的，手改必然冲突。

### 5.1 在 GitHub 上操作

1. 打开 <https://github.com/awesome-dsh-plugin/awesome-dsh-plugin> → 点 **Fork**
2. 在你 fork 的仓库里点 **Add file → Create new file**
3. 文件名（含路径）逐字填：

   ```
   data/plugins/dx2020z__dsh-connect-tabbit.yml
   ```

4. 内容整段粘进去（就是 5.2，与本仓库 `submit/dx2020z__dsh-connect-tabbit.yml` 同一份）
5. **Commit changes**（提交到你 fork 的 main 即可）
6. 回到你 fork 的首页 → **Contribute → Open pull request**
7. 标题和正文用 5.3 那段

### 5.2 文件内容

```yaml
url: https://github.com/dx2020z/dsh-connect-tabbit
name: dx2020z/dsh-connect-tabbit
category: model
description:
  en: 'Relays Tabbit Browser built-in models into DeepSeek Harness: imports the local browser session, pools several accounts with automatic failover, and falls back to a free unlimited Default model.'
  zh: 把 Tabbit 浏览器内置的模型接进 DeepSeek Harness：导入本机浏览器登录态、多账号自动故障转移，并以免费不限量的 Default 模型兜底。
icon: https://raw.githubusercontent.com/dx2020z/dsh-connect-tabbit/main/icons/icon-128.png
```

**两个容易出错的点：**

- 文件名必须是 `dx2020z__dsh-connect-tabbit.yml`，**两个下划线**
- 不要加注释。YAML 里写什么就会变成条目数据，示例注释也会一起带进去

### 5.3 PR 标题与正文（直接复制）

**标题：**

```
Add dx2020z/dsh-connect-tabbit (model)
```

**正文：**

```markdown
Adds one entry for my own repository, `dx2020z/dsh-connect-tabbit` — a plugin that relays
Tabbit Browser's built-in models into DeepSeek Harness as a model provider.

**What it does**

- Imports the local Tabbit sign-in (CDP, offline DPAPI decrypt on Windows, or a pasted cookie)
- Keeps several accounts in a pool with automatic failover when one is rate-limited or expired
- Registers 36 models; the free `Default` model costs no quota and serves as a fallback
- Ships a settings page (Settings → Tabbit) for accounts and quota, per-model visibility,
  which context is sent, and a user-defined instruction

**Honest limitations** (documented in the README, not only here)

- No tool calling. Tabbit is an agent product that intercepts tool calls and returns an empty
  body; seven attempts at injecting a tool protocol were all refused. The plugin declares no
  tool support and raises a clear error instead of returning empty text.
- No image input.
- Upstream request body is capped at roughly 19 KB.
- Depends on Tabbit's undocumented endpoints, so an upstream update can break it. The README
  has a table of which upstream changes are fixable and which are not.

**Checklist**

- `dsh.bundle.patch` declared in `package.json`; `cordis.patch.yml` present — yes
- `dsh-plugin` topic on the repository — yes
- Repository created 2026-12-04; submitting after the one-day bar — yes
- One entry in this PR — yes
- Entry filename matches the slug derived from `url` — yes
- `icon` is a GitHub-hosted 128×128 PNG — yes

The plugin reverse-engineers Tabbit's private API, which may violate its terms of service.
The README and `docs/DISCLAIMER.md` state the account-ban risk explicitly; it is intended for
personal study and research use only.
```

### 5.4 可选：本地先跑一遍他们的校验

```bash
git clone https://github.com/awesome-dsh-plugin/awesome-dsh-plugin
cd awesome-dsh-plugin
cp /path/to/your.yml data/plugins/<owner>__dsh-connect-tabbit.yml
npm ci && node scripts/generate-readme.mjs
```

这条命令跑的就是 CI 那套条目校验，错了会非零退出并打印原因——文件名、`url` 形状、`category`、`description.en` 缺字段之类的问题，在你自己机器上就能看见。

### 会被自动检查的（红叉不经过人）

| 检查项 | 这个插件的情况 |
|---|---|
| 文件名 = `url` 推出的 slug | ✅ `<owner>__dsh-connect-tabbit.yml` |
| `url` 是 `https://github.com/owner/repo` | ✅ |
| `category` 在允许列表内 | ✅ `model` |
| `description.en` 非空且单行 | ✅ 已加引号（含 `: ` 必须引号） |
| `icon` / `tarball` 托管在 GitHub 且类型正确 | ✅ `icons/icon-128.png` 是位图 |
| `package.json` 声明 `dsh.bundle` | ✅ `./cordis.patch.yml` |
| 仓库满 1 天 | ⏳ 建库后等一天 |
| 一个 PR 最多 3 条 | ✅ 只有 1 条 |

### 由维护者人工读的

- **描述是否属实**——这是最容易被退回的一条。描述里写的每个能力，代码里都要能对上。
- **分类是否贴切**——选得不够准维护者会直接改，不会打回。
- **是不是占位/空壳仓库**——本插件有 16 个模块实现 + 36 个自测脚本（26 个完全离线，298 条断言）。
- **源码里有没有可疑东西**——凭据外传、混淆代码、异常安装期行为。

### 分类怎么选

本插件把 Tabbit 的模型接进 DSH 当 provider，核心行为是模型供给，所以 `model`。

允许的取值（不是固定集合，随分类体系演化）：

```
agi ui usage theme model identity session memory tools wsl browser vision
voice docs skill workflow git notify dev security remote market fun
```

---

## 6. 之后怎么发新版

1. 改 `package.json` 的 `version`（语义化版本）
2. 在 `CHANGELOG.md` 顶部加一节 `## [x.y.z] - YYYY-MM-DD`
3. `git tag vX.Y.Z && git push origin vX.Y.Z`
4. 建 Release；发了 npm 就 `npm publish`
5. 如果要更新在市场里的截图 / 条目信息，再提一个**只改自己条目**的 PR

### DSH 版本兼容范围

`package.json` 的 `engines.dsh` 和 peer `@deepseek-ai/dsh-llm` 用**一条宽带**：

```json
">=0.1.7-rc.1 <0.5.0-0"
```

## 为什么一条宽带就够（2026-12-28 修正，此前两版理解都错了）

宿主的安装期校验在 `dsh-app-boot` 的 plugin-compatibility：
`semver.satisfies(runtimeVersion, range, { includePrerelease: true })` ——
**带 includePrerelease**，预发布版本按普通比较参与所有比较符。所以：

- 宽带 `>=0.1.7-rc.1 <0.5.0-0` 对 `0.2.2-rc.5`、`0.3.0-rc.1`、`0.4.0-rc.1` 全部匹配，
  `0.5.0-rc.1` 被上界正确挡住（rc.1 > 0.5.0-0）。
- 第一版误解（逐 minor 分段）与第二版修正（仍分段+0.4 段）都是因为拿严格的
  node-semver 规则当尺子——尺子错了。`check-peer-range.cjs` 已改为与宿主对齐
  （`--strict` 可切严格模式对照），用错误尺子得出的「分段才能覆盖预发布」结论作废。
- 开放式 `>=x`（无上界）是另一回事：商店里 104 个这样写的插件没有任何保护，
  宿主升级出兼容性变化时第一个遭殃。宽带 + `-0` 上界是生态通行做法
  （workbuddy / doubao 同款）。

DSH 升 minor 时：`node scripts/check-peer-range.cjs <新版本>`，不匹配就把两条
范围的上界 `<0.5.0-0` 抬到 `<0.6.0-0`，改一处即可。

---

## 7. 收尾清单

原样贴进 issue 或 PR 描述里逐条打勾：

```markdown
- [ ] `node scripts/set-repo.mjs <owner>` 跑过，`package.json` 里没有 REPLACE_ME
- [ ] `assets/community-qr.png` 已换成真实二维码
- [ ] `node scripts/check-secrets.mjs --all` **全部通过**（含 git 历史）
- [ ] `node scripts/check-repo.mjs` **全部通过**（不加 `--allow-placeholder`）
- [ ] `git status` 里没有 cookie / token / `tabbit-connect.json`
- [ ] `node scripts/check-syntax.mjs` 通过
- [ ] 纯逻辑自测全部通过
- [ ] `dsh plugin --profile verify add file:<本地路径>` 装得上，模型选择器里有 Tabbit
- [ ] `dsh plugin --profile verify2 add github:<owner>/dsh-connect-tabbit` 装得上
- [ ] 仓库加了 `dsh-plugin` topic
- [ ] Release `v0.3.1` 已发布（当前版本）
- [ ] （可选）`npm view dsh-connect-tabbit dist.tarball` 能下载
- [ ] `data/plugins/<owner>__dsh-connect-tabbit.yml` 本地 `generate-readme.mjs` 校验通过
- [ ] PR 只加了这一个文件
```

---

## 8. 市场详情页的截图（可选）

市场（[dsh-market](https://github.com/dsh-market/dsh-market)）会展示 App Store 风格的截图。**在你自己的仓库里**、`package.json` 旁边放一个 `screenshots.json`：

```json
["assets/screenshot-1.png", "assets/screenshot-2.png"]
```

- 1–8 张，路径相对这个文件本身，不能以 `/` 开头、不能含 `..`
- 必须是 GitHub 托管的 https 链接或仓库内相对路径；第三方图床会被拒（隐私原因）
- 不声明也可以：市场会从 README 里自动抽取图片，声明只是让你能控制顺序和取舍

**本仓库目前没有 `screenshots.json`**——因为没有真实截图。等插件跑起来截了图（模型选择器里的 Tabbit 一行、设置页的账号池、思考链显示），放到 `assets/` 再建这个文件。放不存在的路径会让详情页报错，所以宁可不写。

---

## 9. 常见被退回的原因

| 现象 | 原因 |
|---|---|
| CI 红叉，说 manifest | 只声明了 `dsh.client`，没声明 `dsh.bundle`。本插件已声明 |
| CI 红叉，说仓库年龄 | 建库不到 1 天。等，别推空提交 |
| CI 红叉，README 不一致 | 你手改了生成的 README。只改 `data/plugins/` 下自己的 yml |
| 描述被打回 | 描述里写了代码里没有的能力。改那一行再推，不算拒绝 |
| YAML 解析失败 | 描述里有 `: `（冒号加空格）却没加引号 |
| 装了报 ERESOLVE | peer 范围没枚举预发布分支 |

被打了 `held: author` 标签不代表被拒——把修改推到同一分支，留**一条**评论说明改了什么就行，不用反复推送催。
