/**
 * 验证 P0：提交时 mode 决定交哪一份。
 * 真引擎、真出片：草稿里同时有 prompt 和六段，用 mode:'free' 提交，
 * 出来的那条应当记的是 prompt，而不是六段。
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const routes = new Map()
const ctx = {
  effect: fn => fn(),
  connection: { fetch: { register: spec => { routes.set(spec.path, spec) } } },
  tools: { register: () => {} },
  inject: (names, fn) => fn({
    effect: ctx.effect,
    connection: ctx.connection,
    sessionController: { prompt: async () => {} },
  }),
}

const outputDir = await mkdtemp(join(tmpdir(), 'vt-mode-'))
apply(ctx, { serverUrl: 'http://127.0.0.1:8801', outputDir, serverBin: '' })

const hit = async (path, body) => {
  const spec = routes.get(path.split('?')[0])
  const request = new Request(`http://localhost${path}`, {
    method: spec.methods[0],
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
  const response = await spec.fetch(request)
  return { status: response.status, payload: await response.json() }
}

const q = `?session=mode-check-${Date.now()}`
const SENTINEL = 'SENTINEL-FREE-MODE a cat sits on a wet kerb'

const set = await hit(`/api/videoGen.draft${q}`, {
  prompt: SENTINEL,
  sections: { summary: '[reference generation] SHOULD-NOT-APPEAR', detailed_description: 'SHOULD-NOT-APPEAR either' },
  duration: 3, steps: 4, ratio: '1:1', refs: [],
})
console.log('draft:', JSON.stringify({ prompt: set.payload.draft.prompt.slice(0, 30), sections: Object.keys(set.payload.draft.sections ?? {}) }))

const go = await hit(`/api/videoGen.generate${q}`, { mode: 'free' })
console.log('generate:', go.status, go.payload.state?.running?.id ?? 'no run')

for (let i = 0; i < 200; i += 1) {
  await new Promise(r => setTimeout(r, 1500))
  const { payload } = await hit(`/api/videoGen.state${q}`)
  if (payload.running === undefined) {
    const item = payload.library[0]
    const sent = String(item?.prompt ?? '')
    console.log('library 条数:', payload.library.length, ' draft.prompt:', JSON.stringify(String(payload.draft?.prompt ?? '').slice(0, 30)))
    console.log('item:', JSON.stringify({ id: item?.id, createdAt: item?.createdAt, prompt: String(item?.prompt ?? '').slice(0, 40) }))
    console.log('--- 引擎实际收到的 ---')
    console.log(sent.slice(0, 120))
    const ok = sent.includes('SENTINEL-FREE-MODE') && !sent.includes('SHOULD-NOT-APPEAR')
    console.log(ok ? 'PASS 交的是 prompt' : 'FAIL 交错了')
    process.exit(ok ? 0 : 1)
  }
}
console.log('TIMEOUT')
process.exit(1)
