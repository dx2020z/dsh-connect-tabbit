# assets

README 里引用到的图片。两张二维码都是真实可用的，不放占位图。

| 文件 | 用途 | 会不会过期 |
|---|---|---|
| `community-qr.png` | README「交流与反馈」里的微信群二维码卡片 | **会，7 天** |
| `wechat-qr.png` | 作者个人微信二维码（群码过期 / 群满时的兜底入口） | 不会 |

## community-qr.png 需要定期更换

微信生成的群二维码**只有 7 天有效期**，到期日印在图片上。所以这个文件天然会过期，
这是它唯一需要长期维护的地方。

**换法**：微信里重新生成群二维码 → 保存图片 → 覆盖 `assets/community-qr.png` → 提交。

**注意格式**：微信保存出来的文件有时是 **JPEG 内容但扩展名 `.png`**。直接用会让
`scripts/check-repo.mjs` 报「扩展名与内容不符」，也会让部分 Markdown 渲染器显示不出来。
转一下：

```bash
python -c "from PIL import Image; Image.open('新图.png').convert('RGB').save('assets/community-qr.png','PNG',optimize=True)"
```

或者在提交前直接跑 `node scripts/check-repo.mjs`，它会替你抓出来。

**为什么还留着会过期的群码**：群是主要的交流场所，码过期是微信的机制，不是可以绕开的东西。
所以另外放了一张不过期的个人微信二维码兜底，并在 README 里写清楚了这个先后关系——
比假装群码永不过期、让人扫到失效码强。

## wechat-qr.png

个人微信二维码不过期，但**它会把你的微信号公开在仓库里**，任何人都能加。这是有意为之：
群码过期或群满时，这是唯一还能用的入口。

如果要换微信号，覆盖这个文件即可，记得新码也是白底黑码的正方形（README 里按 200px 宽显示）。
