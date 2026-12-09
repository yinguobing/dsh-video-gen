# 引擎：tela（MiniMax-H3）

插件只做两件事：调度引擎、把片子接进工作台。引擎本身要你自己装。

## 装

```bash
# 预编译包（Linux/Windows，sm_86 / sm_89 / sm_120 多架构 fatbin）
curl -fsSL https://raw.githubusercontent.com/sfumato-ai/tela/main/install.sh | sh
tela doctor
```

手工装的话从 [releases](https://github.com/sfumato-ai/tela/releases) 拿对应 CUDA 的包：
`tela-linux-x86_64-cu134.tar.gz`（驱动 R580+）或 `-cu128`（R570+），解压到 `~/.local`。
**`bin/` 和 `lib/` 要一起换**，只换二进制会 ABI 不匹配。

## 权重

tela 会同时找 `$TELA_MODELS`（默认 `~/.tela/models`，可写）和 `~/ComfyUI/models`（只读回退），
所以 ComfyUI 那套 DiT/VAE 可以直接用。这个插件默认用：

```
~/.tela/models/diffusion_models/minimax-h3-ref2va-int4.safetensors     11.8 GB  Ref2VA INT4
~/ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors  27 GB
~/ComfyUI/models/vae/minimax_h3_video_vae_{fp16,int8_convrot}.safetensors
~/.tela/models/loras/anyflow2_h3_ref2va_33b_4step_bf16.safetensors     2.8 GB  4 步基座 LoRA
```

```bash
hf download sfumato-ai/AnyFlow2-H3-safetensors anyflow2_h3_ref2va_33b_4step_bf16.safetensors \
  --local-dir ~/.tela/models/loras
```

## 为什么用 4 步 + AnyFlow2

| 配置 | 3 秒一镜 | 说明 |
|---|---|---|
| 引擎默认（Pika 6 步阶梯） | 70 s | LoRA 没装时就是这个 |
| **AnyFlow2 4 步** | **62 s** | 更快，细节反而更好（有对照帧） |
| AnyFlow2 8 步 | 110 s | 要更多细节时的档 |
| 20 步 euler（无 LoRA） | 191 s | 慢 3 倍；不适合试探构图 |

LoRA 的 `:fold` 只能配 INT8/BF16 底模；**INT4 底模必须 `:branch`**。

## serve 的参数

```
tela serve \
  --checkpoint minimax-h3-ref2va-int4.safetensors \
  --lora anyflow2_h3_ref2va_33b_4step_bf16.safetensors:1.0:branch \
  --port 8801 --quant dit=w4a8 --vram-budget 24gb
```

- `--vram-budget` 是硬上限：超了就降级搬运，而不是分配失败直接崩
- 冷启动约 6–8 秒；`qwen3vl` 前缀缓存会让同一提示词的第二次更快
- 服务日志落在 `outputDir/tela-serve.log`——起不来时唯一的现场

## 插件依赖的 HTTP 面

| 端点 | 用途 |
|---|---|
| `GET /health` | 心跳、`ready`、版本、VRAM |
| `POST /v1/videos` | 提交作业，202 + `{id}` |
| `GET /v1/videos/{id}` | `status` / `progress` 0–100 / `elapsed_s` / `error` / `tela{*_ms}` |
| `GET /v1/videos/{id}/content` | mp4 字节 |
| `DELETE /v1/videos/{id}` | 删作业（**in_progress 时 409**，所以不能当取消用） |
| `POST /free` | 释放显存 |

## 许可证

tela **v0.5.2 起改为 BSL 1.1**：个人非商用、学术与非营利研究、财务规模（营收/募资/年度预算
取最大）低于 100 万美元的实体免费。之前的版本是 Sfumato Source-Available Community License。
自己用之前读一遍，商用之前读两遍。

## 改完代码怎么生效（踩过的坑）

**`client.js` 和 `index.js` 的重载机制不一样：**

- `client.js` —— 浏览器端，热更新。刷新面板就是新代码
- `index.js` —— 跑在 DSH 服务器进程里。**刷新页面没用**，必须重载插件

症状：改了 `index.js` 之后界面是新的、行为是旧的。2026-12-09 就栽过一次——状态机的死锁修好了，
面板还是永久显示「启动中」，因为服务器跑的是旧模块，`heartbeat` 那处修复根本没加载。

重载方式（不重启 `dsh web`、不断会话）：用插件管理器把 `include:video-gen` 关掉再打开，
`apply()` 会重跑一遍。

⚠️ **重载会顺带杀掉 tela**：`ctx.effect` 的清理函数会 `child.kill('SIGTERM')`。
重载后要在面板上重按「启动服务」，等权重加载（约 90 秒）。
