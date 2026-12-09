# prompts

这里放的是**我们读完官方指南之后自己写的规则清单**，不是官方原文。

## 为什么不是原文

MiniMax 的 H3 仓库（`MiniMax-AI/MiniMax-H3`）根目录没有 LICENSE 文件，Hugging Face 上的
模型卡写的是 `license: other`（MiniMax-H3 自定义许可）。所以**不复制原文进这个 MIT 包**，
只写摘要 + 指路。要逐字看原文，走下面的链接。

对比：生图插件的 `prompts/` 里存了 Qwen-Image 的改写 SYSTEM_PROMPT 原文，那是 Apache-2.0，
可以带出处复制。两份文件的处理不同，原因就在这里。

## 来源

- Ref2VA 格式指南（官方）
  https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md
- 基础模式指南（T2VA / I2VA / FL2VA / L2VA）
  https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md
- 提示词写作 skill（含 `references/base-en.txt`、`references/ref-en.txt`）
  https://github.com/MiniMax-AI/MiniMax-H3/blob/main/skills/h3-prompt-writing/SKILL.md

## 什么时候更新

引擎（tela）升级大版本、或官方指南改版时重读一遍，把差异补进 `h3-ref2va-rules.md`。
插件不自动读取这些文件；它们给 agent 看，也给以后改提示词的人看。
