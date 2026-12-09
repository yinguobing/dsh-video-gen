# 发版

GitHub Actions + npm trusted publishing（OIDC），没有长期 token，npm 自动给 provenance。

> **第一次发布必须手工做一次。** npm 的 Trusted publishing 配置页挂在**包自己的** Settings 上，
> 包不在 registry 上就没有那个页面，OIDC 发布一个全新的包会失败（npm 官方 issue
> [#1926](https://github.com/npm/documentation/issues/1926)，2026-09 仍未关闭）。
> 顺序错了会在 CI 里卡在 401/404，而不是在你自己的机器上。

## 一次性准备

### 1. 仓库

推到 `github.com/yinguobing/dsh-video-gen`（公开）。发布分支是 `main`。

### 2. 首次手工发布（只有这一次）

```bash
npm login                      # 浏览器/2FA
npm test                       # 22 个测试必须全绿
npm pack --dry-run             # 看一眼清单：client.js / index.js / lib / locale / prompts 都在
npm publish --access public    # 会要 2FA 验证码
```

发完确认：

```bash
npm view @yinguobing/dsh-video-gen version
```

### 3. 配 Trusted publishing

包存在之后才能配。两种写法：

**命令行**（npm ≥ 11.15，本机 11.16 可用）：

```bash
npm trust github @yinguobing/dsh-video-gen \
  --repo yinguobing/dsh-video-gen \
  --file publish.yml \
  --allow-publish
```

**网页**：包页面 → Settings → Trusted publishing → GitHub Actions，填
`yinguobing` / `dsh-video-gen` / `publish.yml`，允许 `npm publish`。

⚠️ 新配的 trusted publisher **48 小时内没有一次真实发布验证就会失效**（2026-10 起），
失效后只能删掉重建。所以：**先准备好 tag，再去配**，别提前几天配好放着。

## 每次发版

```bash
git switch public-snapshot          # 这条跟踪 origin/main，是要发出去的那条
npm test
npm pack --dry-run
# 改 package.json 的 version
git commit -am "0.1.1"
git push origin public-snapshot:main
git tag v0.1.1 && git push origin v0.1.1
```

推 tag 会触发 `.github/workflows/publish.yml`：先跑测试，查到这版已发布就跳过（幂等），
否则 `npm publish --access public`。

> **两条分支的分工**：`master` 是本地完整开发史（含 `design/` 的过程稿，那些从不外发）；
> `public-snapshot` 是发出去的干净线，跟踪 `origin/main`。日常开发在 `master`，
> 发版时把树同步到 `public-snapshot` 再打 tag。

## 发完要做的三件事

1. `npm view @yinguobing/dsh-video-gen version` 确认 dist-tags.latest 到位
2. 在干净 profile 里真装一遍：

   ```bash
   dsh plugin --profile pubtest add @yinguobing/dsh-video-gen
   dsh --profile pubtest --dump-config | grep -A2 dsh-video-gen
   ```

   要看到 `# == @yinguobing/dsh-video-gen` 和 `- id: video-gen`。
   注意是 `dsh --dump-config`，**不是** `dsh plugin ... dump-config`——后者会把 dump-config
   当 pnpm 子命令转发，报 `Command "dump-config" not found`。
3. 索引里加一行（`dsh-plugins` 仓库的 `plugins.txt`），让 `dsh.yinguobing.cn/index.json` 带上它

## 发错了怎么办

**不要 unpublish**（版本号不能复用，已经装过的用户会被打断）。用 `npm deprecate`：

```bash
npm deprecate @yinguobing/dsh-video-gen@0.1.1 "缺少 lib/，装不上，请用 0.1.2"
```

## 版本号怎么走

- 修 bug：`0.1.x`
- 加档位/加工具：`0.2.0`
- 换引擎参数语义（比如档位定义变了）：`0.3.0`，并在 README 的「升级注意」里写明

## 注意

插件不打包 tela，也不打包权重。用户装完插件仍然要自己部署引擎（docs/ENGINE.md）。
`engines.dsh` 是安装前的硬闸，改 DSH 兼容范围时记得同步。
