# 视频生成 · dsh-video-gen

DeepSeek Harness 的本地出片工作台。引擎是 [sfumato tela](https://github.com/sfumato-ai/tela)
（MiniMax-H3），一个会话里人和 agent 共用**一份参数草稿**和**一个素材库**：

- 你改提示词、时长、步数、画幅，面板立刻变；agent 改的时候也一样
- 谁出片，片子都进同一个库；库里的素材可以再拿去当下一镜的参考
- 3 秒一镜在 RTX 3090 上约一分钟

## 装

```bash
# 1. 本机先有 tela 和权重，能跑 `tela doctor`
#    见 docs/ENGINE.md（版本、权重、许可证都在里面）

# 2. 装插件
dsh plugin add @yinguobing/dsh-video-gen

# 3. 写配置（机器相关的路径不要写进仓库）
cat > ~/.config/dsh-video-gen.json <<'JSON'
{
  "serverUrl": "http://127.0.0.1:8801",
  "outputDir": "/home/you/out/tela-video",
  "serverBin": "tela",
  "serverArgs": [
    "serve",
    "--checkpoint", "minimax-h3-ref2va-int4.safetensors",
    "--lora", "anyflow2_h3_ref2va_33b_4step_bf16.safetensors:1.0:branch",
    "--port", "8801",
    "--quant", "dit=w4a8",
    "--vram-budget", "24gb"
  ]
}
JSON
```

`serverBin` 留空也能用：面板就连一个你自己起的 `tela serve`，只是不能在面板里启停它。

## 面板

右侧栏「视频生成」。

- **台口**左端是服务戳，文字永远是动作：写着「停止服务」就是在跑
- **档位**只有四行：时长（3 秒 / 5 秒）、步数（4 / 8）、画幅、声音
- **提示词**框里用 `@1 @2` 指代素材行里的条目；素材行的编号就是 `@n`
- **六段式**开关：Ref2VA 的官方结构（主体定义 / 概要 / 保真要求 / 镜头描述 / 环境声 / 配乐）。
  一句话的提示词在 Ref2VA 上很容易变成「把参考视频抄一遍」，六段式是解药
- **库**里点缩略图看片，点右上角 `+` 把它加进素材行

## 工具

| 工具 | 干什么 |
|---|---|
| `video_generate` | 用草稿出一镜，可按次覆盖字段；可只给六段字段 |
| `video_set_params` | 改共享草稿，人立刻看到 |
| `video_history` | 读草稿 + 库 + 服务状态，拿库 id 当 refs |
| `video_import` | 把磁盘上的视频/图片/音频导进库，当素材用 |

agent 侧的一镜长这样：

```js
video_import({ path: '/path/to/cat_sheet.png' })
video_set_params({ prompt: '…', refs: ['<id>'], duration: 3, steps: 4, ratio: '9:16' })
video_generate({
  subject_definitions: '<Subject 1>: the black cat from <Picture 1>, left eye amber, right eye ice blue.',
  summary: '[reference generation] Handheld vertical shot, the cat walks toward the camera.',
  detailed_description: '…',
  overall_soundscape: 'Wet street, distant tram.',
  non_diegetic_music: 'N/A'
})
```

## 已知限制（都是引擎的，不是插件的）

| 限制 | 后果 | 插件怎么办 |
|---|---|---|
| `DELETE /v1/videos/{id}` 对正在跑的作业回 409 | 不能取消渲染 | 不做假的取消键；「停服务中止」是唯一手段，代价写在提示里 |
| `/content` 不支持 Range | 大文件不能拖进度条 | 片子走 base64 进页面，甜点尺寸是 3 秒（约 2 MB） |
| 进度百分比不匀速 | ETA 不准 | 面板只显示百分比和已用时间，不编 ETA |
| 一张卡只能跑一个作业 | 并发会 OOM | 全局单飞锁；别的会话在跑时明确报错 |
| 引擎按文件路径读素材 | 只能本机 | `serverUrl` 连远程 tela 时 refs 会失效（画面仍可出，素材不行） |

## 成本（RTX 3090 24G，INT4/w4a8，0.92 MP）

| 时长 | 步数 | 墙钟 | 文件 |
|---|---|---|---|
| 3 秒（73 帧） | 4（AnyFlow2） | **62 s** | 2.0 MB |
| 3 秒 | 8 | **110 s** | 2.3 MB |
| 5 秒（124 帧） | 4 | **120 s** | 2.6 MB |

**步数约 ×1.75，时长约 ×1.9**（都是实测，不是推算）。所以单位是「一个 3 秒镜头」，
长片靠剪，不靠一条跑完；5 秒唯一的用处是让一个动作走完。

## 测试

```bash
npm test                  # 16 个纯函数 + 契约测试，不需要引擎
node tools/smoke.mjs      # 真引擎端到端（会真出一镜，约 2 分钟）
node tools/render-check.mjs   # 面板的无浏览器渲染自检
```

`tools/smoke.mjs` 把一个假 ctx 挂到 `apply()` 上，直接调路由和工具，
验的是「宿主说它做了什么」；契约测试验的是「面板说的和宿主说的是不是同一件事」。

## 许可

插件 MIT。tela 从 v0.5.2 起是 **BSL 1.1**：个人非商用、学术、财务规模低于 100 万美元免费用。
插件不重分发 tela，你自己机器上的使用请照它的条款。
