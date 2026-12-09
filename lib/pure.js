/**
 * Pure helpers for the video workbench. No I/O, no DOM, no engine calls:
 * everything here is cheap to unit-test, and half of the bugs in the image
 * plugin lived in exactly this kind of function.
 */

/** tela wants 17k+5 frames; 24 fps is the engine's default. */
export const FPS = 24

export const DURATIONS = [
  { id: 3, frames: 73, label: '3 秒' },
  { id: 5, frames: 124, label: '5 秒' },
]

export const STEPS = [4, 8]

/** 0.92 MP is tela's default canvas; multiples of 32 per the CLI contract. */
export const RATIOS = [
  { id: '16:9', width: 1312, height: 736 },
  { id: '9:16', width: 736, height: 1312 },
  { id: '1:1', width: 960, height: 960 },
]

export const AUDIO = ['generate', 'forced', 'none']

/**
 * The six sections Ref2VA expects, in the order the official prompt-writing
 * guide documents them. An empty section is dropped rather than emitted blank.
 */
export const SECTIONS = [
  { id: 'subject_definitions', label: '主体定义' },
  { id: 'summary', label: '一句话概要' },
  { id: 'retention_analysis', label: '保真要求' },
  { id: 'detailed_description', label: '镜头描述' },
  { id: 'overall_soundscape', label: '环境声' },
  { id: 'non_diegetic_music', label: '配乐' },
]

export const DEFAULT_DRAFT = {
  prompt: '',
  /** 六段式；null 表示直接用 prompt 自由文本。 */
  sections: null,
  /** 手改过的段名。存在草稿里，刷新之后"哪几段是我写的"还在。 */
  edited: [],
  refs: [],
  ratio: '16:9',
  duration: 3,
  steps: 4,
  seed: 0,
  audio: 'generate',
}

const KINDS = new Set(['image', 'video', 'audio'])

export const framesOf = duration => {
  const hit = DURATIONS.find(item => item.id === Number(duration))
  return hit === undefined ? DURATIONS[0].frames : hit.frames
}

export const sizeOf = ratio => {
  const hit = RATIOS.find(item => item.id === ratio)
  return hit === undefined ? null : { width: hit.width, height: hit.height }
}

/**
 * Map `@n` references onto the engine's typed placeholders.
 *
 * `@n` counts positions in the material row (1-based), and each position has a
 * kind. H3 numbers pictures, videos and audio tracks *separately*, so a row of
 * [image, video, image] is <Picture 1>, <Video 1>, <Picture 2>.
 */
export const translateRefs = (prompt, kinds = []) => {
  const counters = { image: 0, video: 0, audio: 0 }
  const label = { image: 'Picture', video: 'Video', audio: 'Audio' }
  const slots = kinds.map(kind => {
    const safe = KINDS.has(kind) ? kind : 'image'
    counters[safe] += 1
    return `<${label[safe]} ${counters[safe]}>`
  })
  return String(prompt ?? '').replace(/@(\d+)/g, (whole, digits) => {
    const index = Number(digits) - 1
    return slots[index] ?? whole
  })
}

/**
 * Assemble the submit text.
 *
 * `mode` 是面板上那个形态，必须由调用方明确传：'free' 只用 prompt，'pro' 只用六段。
 * 不传（agent 的工具调用、`view()` 之类的展示）沿用老规则——有六段就用六段。
 *
 * 为什么要这个参数：形态以前只在客户端存在，服务端永远"有六段就用六段"。于是
 * 用户在默认形态写了一句新话、六段还留在草稿里时，提交上来的还是旧六段，而且不报错。
 */
export const buildPrompt = (draft, mode) => {
  const prompt = String(draft?.prompt ?? '').trim()
  const sections = draft?.sections
  if (mode === 'free') return prompt
  const hasSections = sections != null && typeof sections === 'object'
  if (mode === 'pro') {
    if (!hasSections) return ''
    const only = []
    for (const { id } of SECTIONS) {
      const text = String(sections[id] ?? '').trim()
      if (text !== '') only.push(`${id}:\n${text}`)
    }
    return only.join('\n\n')
  }
  if (!hasSections) return prompt
  const blocks = []
  for (const { id } of SECTIONS) {
    const text = String(sections[id] ?? '').trim()
    if (text === '') continue
    blocks.push(`${id}:\n${text}`)
  }
  return blocks.length === 0 ? prompt : blocks.join('\n\n')
}

export const clampText = (value, max = 4000) => String(value ?? '').slice(0, max)

/**
 * 「用素材原声」只有一个前提：素材里**恰好一条**带声音的东西。
 * 引擎是把那一条的音轨原封不动搬过去，没有就抄不到，两条就不知道该抄哪条。
 * 这两种情况它都会 400，但报错写得像在骂人——在这里先说清楚。
 */
export const forceAudioProblem = refs => {
  const list = Array.isArray(refs) ? refs : []
  const candidates = list.filter(item => item?.media === 'audio' || (item?.media === 'video' && item?.hasAudio === true))
  if (list.length === 0) return '素材行是空的'
  if (candidates.length === 0) return '素材里没有带声音的那一条'
  if (candidates.length > 1) return `素材里有 ${candidates.length} 条带声音，引擎只能抄一条`
  return null
}

/**
 * Validate one draft field. Throws instead of storing NaN/undefined: a value
 * that silently becomes garbage only fails much later, inside the engine.
 */
export const coerceParam = (field, value) => {
  if (field === 'duration') {
    const n = Number(value)
    if (!DURATIONS.some(item => item.id === n)) throw new Error(`duration must be one of ${DURATIONS.map(d => d.id).join('/')}`)
    return n
  }
  if (field === 'steps') {
    const n = Number(value)
    if (!STEPS.includes(n)) throw new Error(`steps must be one of ${STEPS.join('/')}`)
    return n
  }
  if (field === 'seed') {
    const n = Number(value)
    // tela: -1 = 随机 32 位种子
    if (!Number.isInteger(n) || n < -1 || n > 4294967295) throw new Error('seed must be an integer >= -1')
    return n
  }
  if (field === 'ratio') {
    const text = String(value ?? '')
    if (text !== 'auto' && !RATIOS.some(item => item.id === text)) {
      throw new Error(`ratio must be auto or one of ${RATIOS.map(r => r.id).join('/')}`)
    }
    return text
  }
  if (field === 'audio') {
    const text = String(value ?? '')
    if (!AUDIO.includes(text)) throw new Error(`audio must be one of ${AUDIO.join('/')}`)
    return text
  }
  throw new Error(`unknown field ${field}`)
}

const MIME = [
  [[0x89, 0x50, 0x4e, 0x47], 'image/png'],
  [[0xff, 0xd8, 0xff], 'image/jpeg'],
]

/** Sniff a still image so imported posters and refs get the right mime. */
export const mimeOf = bytes => {
  for (const [magic, mime] of MIME) {
    if (magic.every((byte, index) => bytes[index] === byte)) return mime
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp'
  return 'application/octet-stream'
}

/** ftyp（mp4/mov）或 webm 的魔数，用于导入时判断素材类型。 */
export const mediaKindOf = (bytes, ext = '') => {
  const suffix = String(ext).toLowerCase().replace('jpeg', 'jpg')
  if (['png', 'jpg', 'webp'].includes(suffix)) return 'image'
  if (['mp4', 'mov', 'webm', 'mkv'].includes(suffix)) return 'video'
  if (['wav', 'mp3', 'flac', 'ogg', 'm4a'].includes(suffix)) return 'audio'
  if (bytes.length > 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'video'
  return mimeOf(bytes) === 'application/octet-stream' ? 'video' : 'image'
}

/** @n autocomplete: matches after whitespace, start of text, or CJK. */
export const detectAt = (value, caret) => {
  const upto = String(value ?? '').slice(0, caret)
  const match = /(^|[^A-Za-z_])(@\d*)$/.exec(upto)
  if (match == null) return null
  return { start: caret - match[2].length, query: match[2] }
}

/**
 * 素材行里删掉第 index 位（0-based）之后，提示词里的 @n 要跟着重排：
 * 被删的那个 token 消失，编号更大的整体减一。不重排的话，剩下的 @2 指向的就是
 * 一个已经不存在的素材，而界面显示的是「@1」——界面和提交内容从此对不上。
 */
export const renumber = (value, index) => {
  const drop = index + 1
  return String(value ?? '').replace(/@(\d+)/g, (whole, digits) => {
    const n = Number(digits)
    if (n === drop) return '\u0000'
    return n > drop ? `@${n - 1}` : whole
  }).replace(/[ \t]*\u0000[ \t]*/g, match => (match.startsWith(' ') ? ' ' : '')).replace(/[ \t]{2,}/g, ' ').trim()
}

/** 把素材行里第 index 位换成 @n 需要删掉的字符数（含一个前导空格）。 */
export const dropRef = (value, index) => {
  const text = String(value ?? '')
  const token = `@${index}`
  const at = text.indexOf(token)
  if (at === -1) return text
  const before = text.slice(0, at)
  const after = text.slice(at + token.length).replace(/^[ \t]+/, '')
  return before.endsWith(' ') || before === '' ? before + after : `${before} ${after}`.trimEnd()
}
