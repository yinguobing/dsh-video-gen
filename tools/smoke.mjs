/**
 * 不用 DSH 也能验宿主半边：把 apply() 挂到一个假 ctx 上，直接调路由。
 * 真实引擎、真实落盘、真实 ffmpeg——只是没有浏览器。
 *
 *   node tools/smoke.mjs
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { apply } from '../index.js'

const routes = new Map()
const tools = new Map()

const ctx = {
  effect: fn => fn(),
  connection: { fetch: { register: spec => { routes.set(spec.path, spec) } } },
  // rewrite 路由是 ctx.inject(['sessionController']) 注入进来的；假 ctx 也得有。
  // 真调 prompt 会唤醒 agent，冒烟测试不测这条。
  inject: (names, fn) => fn({
    effect: ctx.effect,
    connection: ctx.connection,
    sessionController: { prompt: async () => { throw new Error('smoke 不测 rewrite') } },
  }),
  tools: { register: spec => { tools.set(spec.name, spec) } },
}

const outputDir = await mkdtemp(join(tmpdir(), 'vt-smoke-'))
apply(ctx, {
  serverUrl: 'http://127.0.0.1:8801',
  outputDir,
  serverBin: '',
})

const hit = async (path, body) => {
  const spec = routes.get(path.split('?')[0])
  if (spec === undefined) throw new Error(`no route ${path}`)
  const request = new Request(`http://localhost${path}`, {
    method: spec.methods[0],
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
  const response = await spec.fetch(request)
  const payload = await response.json()
  return { status: response.status, payload }
}

// 唯一 session：真正生效的 outputDir 来自 ~/.config/dsh-video-gen.json，不是这里传的 tmpdir，
// 复用同一个 session 名会让多次运行读到彼此的历史记录。
const session = `smoke-${Date.now()}`
const q = `?session=${session}`

console.log('routes:', [...routes.keys()].join(' '))
console.log('tools:', [...tools.keys()].join(' '))

const first = await hit(`/api/videoGen.state${q}`)
console.log('state:', JSON.stringify(first.payload.draft), 'server:', first.payload.server.status)

const set = await hit(`/api/videoGen.draft${q}`, { prompt: 'A black cat with one white glove walks a wet tram track at dusk', duration: 3, steps: 4 })
console.log('draft ->', JSON.stringify(set.payload.draft))

const go = await hit(`/api/videoGen.generate${q}`, {})
console.log('generate ->', go.status, go.payload.state?.running?.id ?? 'no run')

let last = -1
for (let i = 0; i < 240; i += 1) {
  await new Promise(resolve => setTimeout(resolve, 1500))
  const { payload } = await hit(`/api/videoGen.state${q}`)
  const running = payload.running
  if (running === undefined) {
    console.log('settled. library:', payload.library.length, payload.notice === undefined ? '' : JSON.stringify(payload.notice))
    const item = payload.library[0]
    if (item === undefined) { console.log('no clip'); break }
    console.log('clip:', item.id, `${item.width}x${item.height}`, `${item.seconds}s`, 'poster:', item.poster !== undefined)
    const media = await hit(`/api/videoGen.media?id=${item.id}`)
    console.log('media:', media.status, media.payload.mime, Math.round((media.payload.b64?.length ?? 0) * 0.75), 'bytes')
    const poster = await hit(`/api/videoGen.poster?id=${item.id}`)
    console.log('poster:', poster.status, poster.payload.mime, Math.round((poster.payload.b64?.length ?? 0) * 0.75), 'bytes')
    break
  }
  if (running.progress !== last) {
    last = running.progress
    console.log(`  ${running.progress}%`)
  }
}
console.log('output dir:', outputDir)

// ---------------------------------------------------------------- 工具路径
// agent 走的是工具，不是路由；两条路都得通，而且返回结构必须能被 output.schema 接受。

const tool = name => {
  const spec = tools.get(name)
  if (spec === undefined) throw new Error(`no tool ${name}`)
  return spec
}

const exec = { sessionId: session }

const imported = await tool('video_import').execute(
  { path: new URL('../test/fixtures/sample.png', import.meta.url).pathname }, exec,
)
console.log('tool video_import ->', JSON.stringify(imported))

const drafted = await tool('video_set_params').execute({
  prompt: 'Animate <Picture 1>: the cat blinks, ears twitch in the wind',
  refs: [imported.id],
  duration: 3,
  steps: 4,
  ratio: '1:1',
}, exec)
console.log('tool video_set_params -> refs:', drafted.refs.length, 'ratio:', drafted.ratio)

const generated = await tool('video_generate').execute({
  subject_definitions: '<Subject 1>: the black cat from <Picture 1>.',
  summary: '[reference generation] Close portrait, the cat blinks.',
  detailed_description: 'Static camera, shallow depth of field, the cat in <Picture 1> blinks twice as wind moves its ears.',
  overall_soundscape: 'Quiet street room tone.',
  non_diegetic_music: 'N/A',
}, exec)
console.log('tool video_generate ->', JSON.stringify(generated))

const schema = tool('video_generate').output.schema
const extra = Object.keys(generated).filter(key => !(key in schema.properties))
if (extra.length > 0) throw new Error(`tool result has fields the schema rejects: ${extra.join(',')}`)
for (const key of schema.required) {
  if (!(key in generated)) throw new Error(`tool result is missing required field ${key}`)
}
const nulls = Object.entries(generated).filter(([, value]) => value === null).map(([key]) => key)
if (nulls.length > 0) throw new Error(`tool result has null fields (illegal in lossless JSON): ${nulls.join(',')}`)
console.log('schema ok')

const after = await hit(`/api/videoGen.state${q}`)
console.log('library after tools:', after.payload.library.length,
  after.payload.library.map(item => `${item.media} ${item.width}x${item.height} ${item.seconds}s`).join(' | '))

// 插件里挂着心跳定时器，不清掉事件循环就不会空，脚本会一直挂着不退出。
process.exit(0)
