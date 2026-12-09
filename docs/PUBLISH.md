# 发版

和 `dsh-image-gen` 走同一条路：GitHub Actions + npm trusted publishing（OIDC）。
没有 token，没有 2FA 验证码，npm 自动给 provenance。

## 一次性准备

1. 建仓库 `github.com/yinguobing/dsh-video-gen`（公开），把本仓库推上去
2. npm 上这个包 Settings → **Trusted publishing** → GitHub Actions，填：
   - 组织/用户：`yinguobing`
   - 仓库：`dsh-video-gen`
   - 工作流文件名：`publish.yml`
3. 不需要在 npm 建 token。

## 每次发版

```bash
npm test                      # 17 个测试必须全绿
npm pack --dry-run            # 看一眼 files 里该有的都在（lib/ 和 client.js 最容易漏）
# 改 package.json 的 version
git commit -am "0.1.1"
git tag v0.1.1 && git push --tags
```

推 tag 会触发 `.github/workflows/publish.yml`：先跑测试，查到这版已发布就跳过（幂等），
否则 `npm publish --access public`。

## 发完要做的三件事

1. `npm view @yinguobing/dsh-video-gen version` 确认 dist-tags.latest 到位
2. 在干净 profile 里真装一遍：`dsh plugin --profile pubtest add @yinguobing/dsh-video-gen`，
   然后 `dsh plugin --profile pubtest dump-config` 里能看到 `# == @yinguobing/dsh-video-gen`
3. 索引里加一行（在你的 `dsh-plugins` 仓库的 `plugins.txt`），
   让 `dsh.yinguobing.cn/index.json` 带上它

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
