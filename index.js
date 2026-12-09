/**
 * Host half of the video workbench bundle.
 *
 * Owns the per-session draft (shared with the Client panel and with tools),
 * submits render jobs to a local `tela serve`, tracks them, and keeps finished
 * clips on disk so the panel can play them later.
 *
 * Engine: sfumato tela (MiniMax-H3). The HTTP surface we rely on is small and
 * async: POST /v1/videos -> GET /v1/videos/{id} -> GET /v1/videos/{id}/content.
 */
import { spawn } from 'node:child_process'
import { closeSync, openSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

import {
  DEFAULT_DRAFT, SECTIONS, buildPrompt, coerceParam, forceAudioProblem, framesOf, mediaKindOf, mimeOf, sizeOf, translateRefs,
} from './lib/pure.js'

export const name = 'video-gen'
export const inject = ['tools', 'connection']

const MAX_JOBS = 120
const POLL_MS = 1500
/** 一条 5 秒片在 3090 上量级是分钟；给足余量，但必须有上限。 */
const JOB_TIMEOUT_MS = 40 * 60 * 1000

export function apply(ctx, config = {}) {
  // 机器相关的路径不适合写进随仓库发布的 patch：允许 ~/.config 覆盖它。
  const localConfig = (() => {
    try {
      return JSON.parse(readFileSync(join(homedir(), '.config', 'dsh-video-gen.json'), 'utf8'))
    } catch {
      return {}
    }
  })()
  const setting = key => localConfig[key] ?? config[key]

  const base = String(setting('serverUrl') ?? 'http://127.0.0.1:8801').replace(/\/+$/, '')
  const outputDir = String(setting('outputDir') ?? join(process.cwd(), 'out', 'tela-video'))
  const ffmpegBin = String(setting('ffmpegBin') ?? 'ffmpeg')

  const serverBin = String(setting('serverBin') ?? '')
  const serverArgs = Array.isArray(setting('serverArgs')) ? setting('serverArgs').map(String) : []
  const autoStart = setting('autoStart') === true

  // ---------------------------------------------------------------- 服务进程

  let child
  const server = { status: 'stopped', pid: undefined, error: undefined, version: undefined, own: false }
  /** 我们自己的进程 id：插件记着句柄，或从 pid 文件认领回来的。 */
  let ownedPid
  const pidFile = join(outputDir, 'tela-serve.pid')

  /** starting 的起始时间：谁也没在等的那条路径要靠它落 error，不然 starting 是单向门。 */
  let startingSince = 0
  let startingWaiter = false
  const WAIT_TIMEOUT_MS = 180_000

  const setServer = (status, patch = {}) => {
    if (status === 'starting' && server.status !== 'starting') startingSince = Date.now()
    if (status !== 'starting') startingSince = 0
    server.status = status
    server.pid = patch.pid
    server.error = patch.error
    if (patch.version !== undefined) server.version = patch.version
  }

  const ping = async () => {
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2500) })
      if (!response.ok) return null
      return await response.json()
    } catch {
      return null
    }
  }

  const waitReady = async (timeoutMs = 180_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (child !== undefined && child.exitCode !== null) return false
      const health = await ping()
      if (health?.ready === true) {
        server.version = health.version
        return true
      }
      await new Promise(resolve => setTimeout(resolve, 700))
    }
    return false
  }

  const startServer = async () => {
    try {
      return await startServerInner()
    } catch (error) {
      setServer('error', { error: `启动失败：${String(error?.message ?? error)}` })
      return server
    }
  }

  const startServerInner = async () => {
    const health = await ping()
    if (health?.ready === true) {
      setServer('ready', { pid: child?.pid ?? ownedPid, version: health.version })
      return server
    }
    if (serverBin === '') {
      setServer('error', { error: '未配置 serverBin：需要自己启动 tela serve，或填上 serverBin 让面板代劳' })
      return server
    }
    if (child !== undefined && child.exitCode === null) {
      setServer('starting', { pid: child.pid })
      /* 重复点启动会走到这里：不能设完 starting 就撒手——补一个等待者，只有一个人等。 */
      if (!startingWaiter) {
        startingWaiter = true
        void waitReady(WAIT_TIMEOUT_MS).then(ready => {
          startingWaiter = false
          if (ready) {
            setServer('ready', { pid: child?.pid ?? ownedPid, version: server.version })
          } else if (server.status === 'starting') {
            setServer('error', {
              pid: child?.pid ?? ownedPid,
              error: '启动超时，权重可能没加载完；看 tela-serve.log',
            })
          }
        })
      }
      return server
    }
    // 服务日志是唯一现场：起不来的时候没有它就只剩一句「启动超时」。
    let logFd
    try {
      logFd = openSync(join(outputDir, 'tela-serve.log'), 'a')
    } catch {
      logFd = undefined
    }
    await mkdir(outputDir, { recursive: true })
    const spawned = spawn(serverBin, serverArgs, {
      stdio: logFd === undefined ? 'ignore' : ['ignore', logFd, logFd],
      detached: false,
    })
    if (logFd !== undefined) closeSync(logFd)
    if (spawned.pid !== undefined) {
      ownedPid = spawned.pid
      void writeFile(pidFile, String(spawned.pid)).catch(() => {})
    }
    child = spawned
    setServer('starting', { pid: spawned.pid })
    spawned.once('exit', (code, signal) => {
      void rm(pidFile, { force: true }).catch(() => {})
      failRunning(`服务已退出（code ${code ?? signal}）`)
      if (child === spawned) {
        child = undefined
        ownedPid = undefined
        setServer(server.status === 'stopping' ? 'stopped' : 'error', {
          error: server.status === 'stopping' ? undefined : `进程退出（code ${code ?? signal}）`,
        })
      }
    })
    spawned.once('error', error => {
      if (child === spawned) child = undefined
      setServer('error', { error: String(error?.message ?? error) })
    })
    const ready = await waitReady()
    if (ready) setServer('ready', { pid: spawned.pid, version: server.version })
    else if (server.status === 'starting') setServer('error', { pid: spawned.pid, error: '启动超时，权重可能没加载完；看 tela-serve.log' })
    return server
  }

  /** 插件重载后句柄已丢，从 pid 文件把它认领回来，还能停掉。 */
  const adoptPid = async () => {
    if (ownedPid !== undefined) return ownedPid
    if (serverBin === '') return undefined
    let pid
    try {
      pid = Number((await readFile(pidFile, 'utf8')).trim())
    } catch {
      return undefined
    }
    if (!Number.isInteger(pid) || pid <= 0) return undefined
    try {
      // 核对命令行，避免 pid 被系统复用后误杀别人的进程
      const cmdline = await readFile(`/proc/${pid}/cmdline`, 'utf8')
      if (!cmdline.includes('tela')) return undefined
      process.kill(pid, 0)
      ownedPid = pid
      return pid
    } catch {
      return undefined
    }
  }

  const killPid = async pid => {
    setServer('stopping', { pid })
    try { process.kill(pid, 'SIGTERM') } catch { /* 已经没了 */ }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      try { process.kill(pid, 0) } catch { break }
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    try { process.kill(pid, 'SIGKILL') } catch { /* 已经没了 */ }
    void rm(pidFile, { force: true }).catch(() => {})
    ownedPid = undefined
  }

  const stopServer = async () => {
    if (child !== undefined && child.exitCode === null) {
      await killPid(child.pid)
      child = undefined
    } else {
      const pid = await adoptPid()
      if (pid !== undefined) await killPid(pid)
    }
    // 杀掉正在渲染的进程是唯一的「中止」手段：tela 的 DELETE 对 in_progress 回 409。
    failRunning('服务被停掉了，这一镜没跑完')
    setServer((await ping()) === null ? 'stopped' : 'ready')
    return server
  }

  /** 心跳：别人起的服务随时可能死，死了面板还写着「停止服务」就没救了。 */
  const heartbeat = async () => {
    /* stopping 还在等人退出，跳过；starting 不许跳——跳过它，唯一能推进状态的东西就停摆了。 */
    if (server.status === 'stopping') return
    const health = await ping()
    if (health?.ready === true) {
      if (server.status !== 'ready') setServer('ready', { pid: child?.pid ?? ownedPid, version: health.version })
      else server.version = health.version
      return
    }
    if (server.status === 'starting') {
      /* 进程还在但迟迟不 ready：等满了就落 error，别永远「启动中」 */
      if (startingSince !== 0 && Date.now() - startingSince > WAIT_TIMEOUT_MS) {
        setServer('error', {
          pid: child?.pid ?? ownedPid,
          error: '启动超时，权重可能没加载完；看 tela-serve.log',
        })
      }
      return
    }
    if (server.status !== 'ready') return
    setServer(child !== undefined && child.exitCode === null ? 'starting' : 'error', {
      error: child !== undefined && child.exitCode === null ? undefined : '服务已无响应：进程不在了，或端口没人听',
    })
  }

  ctx.effect(() => () => {
    if (child !== undefined && child.exitCode === null) child.kill('SIGTERM')
  }, 'video-gen: reap tela serve')

  ctx.effect(() => {
    const timer = setInterval(() => { void heartbeat() }, 5_000)
    return () => clearInterval(timer)
  }, 'video-gen: heartbeat')

  void (async () => {
    const health = await ping()
    if (health?.ready === true) setServer('ready', { pid: undefined, version: health.version })
    else if (autoStart) await startServer()
    else setServer('stopped')
  })()

  // ---------------------------------------------------------------- 会话状态

  /** sessionId -> { draft, library } */
  const sessions = new Map()

  const stateOf = sessionId => {
    let entry = sessions.get(sessionId)
    if (entry === undefined) {
      entry = { draft: { ...DEFAULT_DRAFT }, library: [] }
      sessions.set(sessionId, entry)
    }
    return entry
  }

  const stateFile = join(outputDir, 'studio-state.json')
  let saveTimer

  const save = () => {
    if (saveTimer !== undefined) return
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      const payload = { version: 1, sessions: {} }
      for (const [id, entry] of sessions) {
        payload.sessions[id] = {
          draft: entry.draft,
          draftBy: entry.draftBy,
          promptBy: entry.promptBy,
          library: entry.library,
        }
      }
      void mkdir(outputDir, { recursive: true })
        .then(() => writeFile(stateFile, JSON.stringify(payload)))
        .catch(() => {})
    }, 400)
    saveTimer.unref?.()
  }

  /** 草稿里指向不存在素材的 id 必须清掉，否则 canSend 永久 false。 */
  const pruneRefs = entry => {
    if (!Array.isArray(entry.draft?.refs)) return
    const known = new Set(entry.library.map(item => item.id))
    entry.draft.refs = entry.draft.refs.filter(id => known.has(id))
  }

  const hydrate = async () => {
    try {
      const parsed = JSON.parse(await readFile(stateFile, 'utf8'))
      for (const [id, entry] of Object.entries(parsed?.sessions ?? {})) {
        const library = Array.isArray(entry.library) ? entry.library.slice(0, MAX_JOBS) : []
        const restored = { ...DEFAULT_DRAFT, ...(entry.draft ?? {}) }
        if (restored.sections !== null && typeof restored.sections !== 'object') restored.sections = null
        // 老条目没有 hasAudio（这个字段是后来加的），补测一次并落盘：
        // 缺它的后果是「用素材原声」被误判成不可用，而那条视频明明有声音。
        let backfilled = false
        for (const item of library) {
          if (item.media !== 'video' || item.hasAudio !== undefined) continue
          item.hasAudio = await probeHasAudio(join(outputDir, item.path))
          backfilled = true
        }
        sessions.set(id, {
          draft: restored,
          draftBy: entry.draftBy ?? 'human',
          promptBy: entry.promptBy ?? entry.draftBy ?? 'human',
          library,
        })
        pruneRefs(sessions.get(id))
        if (backfilled) save()
      }
    } catch {
      // 首次运行、文件缺失或损坏都按空状态开始。
    }
  }

  const itemId = seed => `vid_${createHash('sha1').update(String(seed)).digest('hex').slice(0, 12)}`

  const libraryEntry = id => {
    for (const entry of sessions.values()) {
      const item = entry.library.find(candidate => candidate.id === id)
      if (item !== undefined) return { item, state: entry }
    }
    return undefined
  }

  // ---------------------------------------------------------------- 引擎

  const call = async (path, init = {}) => {
    let response
    try {
      response = await fetch(`${base}${path}`, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
        // 进程卡死时连接会一直挂着：轮询必须能失败，而不是无限等。
        signal: init.signal ?? AbortSignal.timeout(30_000),
      })
    } catch (cause) {
      const unreachable = new Error(
        `连不上 tela serve（${base}）：${cause?.message ?? cause}。`
        + '引擎要先安装并启动，见插件的 docs/ENGINE.md；面板上的「启动服务」需要配置 serverBin。',
      )
      unreachable.status = 502
      throw unreachable
    }
    const text = await response.text()
    let payload
    try {
      payload = text === '' ? {} : JSON.parse(text)
    } catch {
      payload = { raw: text }
    }
    if (!response.ok) {
      const detail = payload?.error?.message ?? payload?.error ?? text.slice(0, 300)
      const upstream = new Error(`tela ${response.status}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`)
      upstream.status = 502
      throw upstream
    }
    return payload
  }

  /** 视频字节不走 call()：这里要的是原始字节，不是 JSON。 */
  const fetchContent = async jobId => {
    const response = await fetch(`${base}/v1/videos/${encodeURIComponent(jobId)}/content`, {
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) throw new Error(`取片失败：HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  }

  // ---------------------------------------------------------------- ffmpeg

  const runFfmpeg = args => new Promise(resolve => {
    let settled = false
    const done = value => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let proc
    try {
      proc = spawn(ffmpegBin, args, { stdio: 'ignore' })
    } catch {
      done(null)
      return
    }
    proc.once('error', () => done(null))
    proc.once('exit', code => done(code === 0 ? true : null))
    setTimeout(() => { try { proc.kill('SIGKILL') } catch { /* 已经没了 */ } done(null) }, 60_000).unref?.()
  })

  /** 库网格要的是帧，不是播放器：抽第一帧存成小 jpg，切片时不用解整条视频。 */
  const makePoster = async (absVideo, name) => {
    const rel = join('posters', `${name}.jpg`)
    await mkdir(join(outputDir, 'posters'), { recursive: true })
    const ok = await runFfmpeg([
      '-v', 'error', '-y', '-ss', '0.2', '-i', absVideo,
      '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', join(outputDir, rel),
    ])
    return ok === true ? rel : undefined
  }

  const probeHasAudio = async absVideo => {
    const out = await new Promise(resolve => {
      const proc = spawn('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', absVideo],
        { stdio: ['ignore', 'pipe', 'ignore'] })
      let text = ''
      proc.stdout.on('data', chunk => { text += chunk })
      proc.once('error', () => resolve(false))
      proc.once('exit', () => resolve(text.trim() !== ''))
    })
    return out
  }

  const probeVideo = async absVideo => {
    const out = await new Promise(resolve => {
      const proc = spawn('ffprobe', [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,nb_frames,duration', '-of', 'json', absVideo,
      ], { stdio: ['ignore', 'pipe', 'ignore'] })
      let text = ''
      proc.stdout.on('data', chunk => { text += chunk })
      proc.once('error', () => resolve(null))
      proc.once('exit', () => {
        try {
          const parsed = JSON.parse(text)
          const stream = parsed?.streams?.[0] ?? {}
          const duration = Number(stream.duration ?? parsed?.format?.duration ?? 0)
          resolve({
            width: Number(stream.width ?? 0),
            height: Number(stream.height ?? 0),
            frames: Number(stream.nb_frames ?? Math.round(duration * 24)),
            seconds: Math.round(duration * 100) / 100,
          })
        } catch {
          resolve(null)
        }
      })
    })
    return out
  }

  const imageSize = bytes => {
    // PNG
    if (bytes[0] === 0x89 && bytes[1] === 0x50) {
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
    }
    // JPEG：扫到 SOFn
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let i = 2
      while (i < bytes.length - 9) {
        if (bytes[i] !== 0xff) { i += 1; continue }
        const marker = bytes[i + 1]
        const length = bytes.readUInt16BE(i + 2)
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) }
        }
        i += 2 + length
      }
    }
    return { width: 0, height: 0 }
  }

  // ---------------------------------------------------------------- 作业

  const runs = new Map()

  const runningJob = sessionId => {
    const run = runs.get(sessionId)
    if (run === undefined) return null
    const value = { id: run.id, who: run.who, status: run.status, createdAt: run.createdAt, params: run.params }
    if (run.prompt !== '') value.prompt = run.prompt
    if (typeof run.progress === 'number') value.progress = run.progress
    if (typeof run.frames === 'number') value.frames = run.frames
    if (typeof run.error === 'string') value.error = run.error
    return value
  }

  /** 「失败」不等于「还在跑」：留 15 秒让面板读到原因，然后消失，下一次提交放行。 */
  const failRun = (sessionId, run, reason) => {
    run.status = 'failed'
    run.error = String(reason ?? 'unknown')
    delete run.progress
    setTimeout(() => { if (runs.get(sessionId) === run) runs.delete(sessionId) }, 15_000)
  }

  const failRunning = reason => {
    for (const [sessionId, run] of runs) failRun(sessionId, run, reason)
  }

  /** 一张卡：全局同一时刻只允许一个作业。 */
  const busyElsewhere = sessionId => {
    for (const [id, run] of runs) {
      if (id !== sessionId && run.status !== 'failed') return id
    }
    return undefined
  }

  const noticeFor = sessionId => {
    const run = runs.get(sessionId)
    if (run !== undefined && run.status === 'failed' && typeof run.error === 'string') {
      return { level: 'error', source: 'job', text: `这一镜没出成：${run.error}` }
    }
    if (server.status === 'error' && typeof server.error === 'string' && server.error !== '') {
      return { level: 'error', source: 'server', text: server.error }
    }
    return undefined
  }

  const track = async (sessionId, run) => {
    const entry = stateOf(sessionId)
    const deadline = Date.now() + JOB_TIMEOUT_MS
    const startedAt = Date.now()
    while (Date.now() < deadline) {
      let job
      try {
        job = await call(`/v1/videos/${encodeURIComponent(run.id)}`)
      } catch (error) {
        failRun(sessionId, run, error?.message ?? error)
        return run
      }
      if (typeof job.progress === 'number') run.progress = job.progress
      if (job.status === 'completed') {
        try {
          await mkdir(outputDir, { recursive: true })
          const stamp = new Date(run.createdAt).toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const tag = String(run.id).replace(/[^a-z0-9]/gi, '').slice(-8)
          const name = `${stamp}-${run.who}-${tag}`
          const rel = `${name}.mp4`
          const buffer = await fetchContent(run.id)
          await writeFile(join(outputDir, rel), buffer)
          const poster = await makePoster(join(outputDir, rel), name)
          const item = {
            id: itemId(run.id),
            kind: 'generated',
            media: 'video',
            path: rel,
            width: Number(job.width ?? run.params.width ?? 0),
            height: Number(job.height ?? run.params.height ?? 0),
            frames: Number(job.frames ?? run.params.frames ?? 0),
            seconds: Number(job.seconds ?? 0),
            prompt: run.prompt,
            params: run.params,
            refs: [...run.refs],
            who: run.who,
            createdAt: run.createdAt,
            wallMs: Number(job.tela?.wall_ms ?? Date.now() - startedAt),
            // 引擎在 generate/forced 下都会写音轨；none 才是静音
            hasAudio: run.params.audio !== 'none',
          }
          if (poster !== undefined) item.poster = poster
          run.item = item
          run.status = 'completed'
          delete run.progress
          entry.library.unshift(item)
          if (entry.library.length > MAX_JOBS) {
            entry.library.length = MAX_JOBS
            pruneRefs(entry)
          }
        } catch (error) {
          failRun(sessionId, run, `片子渲染完了，但落盘失败：${String(error?.message ?? error)}`)
          return run
        }
        runs.delete(sessionId)
        save()
        return run
      }
      if (job.status === 'failed' || job.status === 'cancelled') {
        failRun(sessionId, run, job.error?.message ?? job.error?.code ?? job.status)
        void call(`/v1/videos/${encodeURIComponent(run.id)}`, { method: 'DELETE' }).catch(() => {})
        save()
        return run
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS))
    }
    failRun(sessionId, run, `等太久了（${Math.round(JOB_TIMEOUT_MS / 60000)} 分钟）还没出完`)
    return run
  }

  /**
   * 把一镜提交给引擎并**立刻**返回：跟踪在后台跑。
   * 面板的 HTTP 请求不能挂着等三分钟（连接层有自己的超时），
   * 而工具需要结果，所以两条路共用 run.promise。
   */
  /** mode：面板当前的形态（'free' 只用 prompt，'pro' 只用六段）。不传就走老规则。 */
  const start = async (sessionId, who, overrides, mode) => {
    const entry = stateOf(sessionId)
    const draft = { ...entry.draft, ...(overrides ?? {}) }
    const prompt = buildPrompt(draft, mode)
    if (prompt === '') {
      throw new Error(mode === 'pro' ? '专业模式里还没有任何内容' : mode === 'free' ? '提示词是空的' : 'prompt is empty')
    }
    const previous = runs.get(sessionId)
    if (previous !== undefined) {
      if (previous.status !== 'failed') throw new Error('上一镜还在跑')
      runs.delete(sessionId)
    }
    const elsewhere = busyElsewhere(sessionId)
    if (elsewhere !== undefined) {
      throw new Error(`引擎正在给另一个会话出片（${elsewhere.slice(0, 8)}…）。一张卡同时只跑一个作业，等它出完再提。`)
    }
    const duration = coerceParam('duration', draft.duration)
    const steps = coerceParam('steps', draft.steps)
    const seed = coerceParam('seed', draft.seed)
    const audio = coerceParam('audio', draft.audio)
    const ratio = String(draft.ratio ?? 'auto')
    const frames = framesOf(duration)
    const size = sizeOf(ratio)

    const refIds = (Array.isArray(draft.refs) ? draft.refs : []).filter(id => libraryEntry(id) !== undefined)
    const refItems = refIds.map(id => libraryEntry(id).item)
    if (audio === 'forced') {
      const problem = forceAudioProblem(refItems)
      if (problem !== null) {
        throw new Error(`声音选了「用素材原声」，但${problem}。换成「生成声音」或「静音」，或者把素材行改成只有一条带声音的视频。`)
      }
    }
    const refs = refIds.map(id => {
      const { item } = libraryEntry(id)
      const abs = join(outputDir, item.path)
      // 图片参考按 0.92mp 送，让引擎自己裁剪；视频/音频整条送。
      return item.media === 'image' ? `${abs}:0.92mp` : abs
    })
    const kinds = refIds.map(id => libraryEntry(id).item.media === 'image' ? 'image'
      : libraryEntry(id).item.media === 'audio' ? 'audio' : 'video')

    const body = {
      prompt: translateRefs(prompt, kinds),
      frames,
      steps,
      seed,
      audio,
    }
    if (size !== null) {
      body.width = size.width
      body.height = size.height
    }
    if (refs.length > 0) body.refs = refs

    const accepted = await call('/v1/videos', { method: 'POST', body: JSON.stringify(body) })
    if (typeof accepted.id !== 'string') throw new Error('tela returned no job id')
    const run = {
      id: accepted.id,
      who,
      status: 'queued',
      /* 记录也要按形态走：它既是历史里那条提示词，也是事后的回填来源。 */
      prompt: buildPrompt(draft, mode),
      refs: refIds,
      createdAt: Date.now(),
      progress: 0,
      params: {
        duration, frames, steps, seed, audio,
        width: size?.width ?? 0,
        height: size?.height ?? 0,
        ratio,
        sections: draft.sections ?? null,
      },
    }
    runs.set(sessionId, run)
    run.promise = track(sessionId, run)
    return run
  }

  const submit = async (sessionId, who, overrides, mode) => {
    const run = await start(sessionId, who, overrides, mode)
    return run.promise ?? run
  }

  const merge = (sessionId, patch, by = 'human') => {
    const entry = stateOf(sessionId)
    const next = { ...entry.draft }
    for (const field of Object.keys(DEFAULT_DRAFT)) {
      const value = patch[field]
      if (value === undefined || value === null) continue
      if (field === 'refs') {
        if (!Array.isArray(value)) continue
        const known = new Set(entry.library.map(item => item.id))
        next.refs = value.map(String).filter(id => known.has(id))
        continue
      }
      if (field === 'edited') {
        /* 手改标记：只认已知段名，去重。coerceParam 不认识它，必须在这里消化掉。 */
        if (!Array.isArray(value)) continue
        const known = new Set(SECTIONS.map(item => item.id))
        next.edited = [...new Set(value.map(String).filter(id => known.has(id)))]
        continue
      }
      if (field === 'prompt') { next.prompt = String(value); continue }
      if (field === 'sections') {
        if (typeof value !== 'object') { next.sections = null; continue }
        const sections = {}
        for (const { id } of SECTIONS) {
          const text = String(value[id] ?? '').trim()
          if (text !== '') sections[id] = text
        }
        next.sections = Object.keys(sections).length === 0 ? null : sections
        continue
      }
      next[field] = coerceParam(field, value)
    }
    entry.draft = next
    entry.draftBy = by
    if (Object.prototype.hasOwnProperty.call(patch, 'prompt')) entry.promptBy = by
    if (Object.prototype.hasOwnProperty.call(patch, 'sections')) entry.promptBy = by
    save()
    return next
  }

  // ---------------------------------------------------------------- 视图

  const view = sessionId => {
    const entry = stateOf(sessionId)
    const run = runs.get(sessionId)
    const running = run !== null && run !== undefined && run.status !== 'failed' ? run : undefined
    const value = {
      draft: entry.draft,
      draftBy: entry.draftBy ?? 'human',
      promptBy: entry.promptBy ?? entry.draftBy ?? 'human',
      library: entry.library.map(item => {
        const cell = {
          id: item.id,
          kind: item.kind,
          media: item.media ?? 'video',
          width: item.width,
          height: item.height,
          frames: item.frames ?? 0,
          seconds: item.seconds ?? 0,
          createdAt: item.createdAt,
        }
        if (item.poster !== undefined) cell.poster = item.poster
        if (typeof item.prompt === 'string' && item.prompt !== '') cell.prompt = item.prompt
        if (item.hasAudio === true) cell.hasAudio = true
        if (item.who != null) cell.who = item.who
        if (item.params != null) cell.params = item.params
        if (Array.isArray(item.refs) && item.refs.length > 0) cell.refs = item.refs
        return cell
      }),
      server: {
        status: server.status,
        pid: server.pid ?? ownedPid ?? null,
        error: server.error ?? null,
        own: ownedPid !== undefined || child !== undefined,
        version: server.version ?? null,
        url: base,
      },
    }
    if (running !== undefined) {
      const job = runningJob(sessionId)
      if (job !== null) value.running = job
    }
    const notice = noticeFor(sessionId)
    if (notice !== undefined) value.notice = notice
    return value
  }

  // ---------------------------------------------------------------- 路由

  const json = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })

  // routeOn 收一个 ctx：注入出来的 scope 也有 connection，rewrite 那条路由要挂在它上面。
  const routeOn = (cx, path, methods, handler) => {
    cx.effect(() => cx.connection.fetch.register({
      path,
      methods,
      requestBody: 'buffered',
      fetch: async request => {
        try {
          const url = new URL(request.url)
          const body = methods.includes('POST') ? await request.json().catch(() => ({})) : {}
          return json(await handler({ url, body }))
        } catch (error) {
          // 引擎连不上不是「请求写错了」：5xx 让客户端和日志能区分。
          const status = Number.isInteger(error?.status) ? error.status : 400
          return json({ error: String(error?.message ?? error) }, status)
        }
      },
    }), `video-gen: ${path}`)
  }
  const route = (path, methods, handler) => routeOn(ctx, path, methods, handler)

  const sessionFrom = url => url.searchParams.get('session') ?? 'default'

  const MEDIA_LABEL_TEXT = { image: '图片', video: '视频', audio: '音频' }
  const AUDIO_TEXT = { generate: '生成声音', forced: '用素材原声', none: '静音' }

  const said = (item, bytes) => {
    if (item.media === 'video') return 'video/mp4'
    if (item.media === 'audio') return 'audio/wav'
    const mime = mimeOf(bytes)
    return mime === 'application/octet-stream' ? 'image/png' : mime
  }

  const importFile = async (sessionId, bytes, ext) => {
    const entry = stateOf(sessionId)
    const media = mediaKindOf(bytes, ext)
    const name = createHash('sha1').update(bytes).digest('hex').slice(0, 16)
    const safeExt = String(ext).toLowerCase().replace('jpeg', 'jpg')
    const id = itemId(`import:${name}`)
    // 同一个文件导入两次是常事：id 由内容决定，不查重会压两条同 id 条目。
    const existing = entry.library.find(item => item.id === id)
    if (existing !== undefined) return existing
    await mkdir(join(outputDir, 'library'), { recursive: true })
    const rel = join('library', `${name}.${safeExt}`)
    await writeFile(join(outputDir, rel), bytes)
    const item = {
      id,
      kind: 'imported',
      media,
      path: rel,
      width: 0,
      height: 0,
      frames: 0,
      seconds: 0,
      createdAt: Date.now(),
    }
    if (media === 'image') {
      const size = imageSize(bytes)
      item.width = size.width
      item.height = size.height
    } else if (media === 'video') {
      const meta = await probeVideo(join(outputDir, rel))
      if (meta !== null) {
        item.width = meta.width
        item.height = meta.height
        item.frames = meta.frames
        item.seconds = meta.seconds
      }
      item.hasAudio = await probeHasAudio(join(outputDir, rel))
      const poster = await makePoster(join(outputDir, rel), name)
      if (poster !== undefined) item.poster = poster
    }
    entry.library.unshift(item)
    save()
    return item
  }

  route('/api/videoGen.state', ['GET'], ({ url }) => view(sessionFrom(url)))

  route('/api/videoGen.draft', ['POST'], ({ url, body }) => {
    const sessionId = sessionFrom(url)
    merge(sessionId, body ?? {}, 'human')
    return view(sessionId)
  })

  route('/api/videoGen.generate', ['POST'], async ({ url, body }) => {
    const sessionId = sessionFrom(url)
    // 面板的生成按钮也在写草稿：人和 AI 共用一份参数。
    if (body != null && typeof body === 'object' && Object.keys(body).length > 0) merge(sessionId, body, 'human')
    // 形态只在客户端存在过，于是出现过「默认形态写的新话被旧六段顶掉」：这里把它传下去。
    const mode = body?.mode === 'free' || body?.mode === 'pro' ? body.mode : undefined
    await start(sessionId, 'human', {}, mode)
    return { state: view(sessionId) }
  })

  route('/api/videoGen.server', ['POST'], async ({ body }) => {
    const action = String(body?.action ?? '')
    if (action === 'start') await startServer()
    else if (action === 'stop') await stopServer()
    else if (action === 'free') {
      try { await call('/free', { method: 'POST' }) } catch { /* 引擎没跑就没什么好释放的 */ }
    }
    return { server: view('default').server }
  })

  // 面板上的「＋」：图片/视频/音频直接从磁盘选，走 data URL 进来。
  // 12 MB 以上是另一条路（video_import 工具，走磁盘路径，不经 base64）。
  route('/api/videoGen.import', ['POST'], async ({ url, body }) => {
    const sessionId = sessionFrom(url)
    const dataUrl = String(body?.dataUrl ?? '')
    const match = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
    if (match == null) throw new Error('只接受 base64 的 data URL')
    const bytes = Buffer.from(match[2], 'base64')
    if (bytes.length > 24 * 1024 * 1024) throw new Error('文件不能超过 24 MB；更大的视频用 video_import 导入（走磁盘路径）')
    const ext = {
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
      'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
      'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mpeg': 'mp3',
      'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a',
    }[match[1].toLowerCase()] ?? 'bin'
    const item = await importFile(sessionId, bytes, ext)
    return { item: { id: item.id, media: item.media }, state: view(sessionId) }
  })

  /**
   * 「AI 改写」：不在这条路由里调模型，而是往会话里排一个回合——
   * 和用户在输入框里打字发送是同一个入口，agent 因此被唤醒。
   * 改写规则在 prompts/h3-ref2va-rules.md，写回走 video_set_params。
   */
  ctx.inject(['sessionController'], scoped => {
    routeOn(scoped, '/api/videoGen.rewrite', ['POST'], async ({ url, body }) => {
      const sessionId = sessionFrom(url)
      const entry = stateOf(sessionId)
      const draft = entry.draft ?? {}
      const prompt = String(draft.prompt ?? '').trim()
      const field = String(body?.field ?? '')
      const intent = String(body?.intent ?? '').trim()
      const section = SECTIONS.find(one => one.id === field)
      if (section === undefined && prompt === '') throw new Error('这一个还没有内容，没有可生成的对象')

      const materials = (Array.isArray(draft.refs) ? draft.refs : [])
        .map(id => libraryEntry(id)?.item)
        .filter(Boolean)
        .map((item, index) => {
          const kind = MEDIA_LABEL_TEXT[item.media] ?? item.media
          const size = item.media === 'video'
            ? `${item.seconds ? `${Math.round(item.seconds * 10) / 10} 秒` : ''}${item.hasAudio === true ? '，带声音' : ''}`
            : `${item.width}×${item.height}`
          return `@${index + 1} ${kind} ${size}`.trim()
        })

      const currentSections = draft.sections ?? {}
      const sectionLines = SECTIONS.map(one => `- ${one.label}（${one.id}）：${String(currentSections[one.id] ?? '（空）')}`)
      /** 一段一个 field：只重写这一段，其余五段原样。 */
      const oneSection = section === undefined ? null : [
        `（面板上的「✦」：改这一段 ${section.id} / ${section.label}）`,
        `用户对这一段的要求（中文）：${intent === '' ? '（没写要求，按规范改善这一段）' : intent}`,
        `整体描述：${prompt}`,
        '',
        '做法：读下面的当前六段，只改 ' + section.id + ' 这一段，其余五段一个字都不许动。',
        '规则见 prompts/h3-ref2va-rules.md：正文写英文（台词、歌词、画面文字除外）；',
        section.id === 'summary' ? 'summary 以方括号任务类型开头；' : '',
        section.id === 'retention_analysis' ? '保真用固定词表（fully_preserved / partially_preserved / attribute_transfer / weak_reference）；' : '',
        section.id === 'detailed_description' ? '按播放顺序逐镜写，描述的时长要和请求的时长一致；' : '',
        '',
        '当前六段：',
        ...sectionLines,
        '',
        '素材行：' + (materials.length === 0 ? '（空，纯文生视频）' : materials.join('；')),
        `目标：${draft.duration} 秒 / ${draft.ratio === 'auto' ? '随素材' : draft.ratio} / ${AUDIO_TEXT[draft.audio] ?? draft.audio}`,
        '',
        '写回时用 video_set_params，sections 必须是**六段全部**（六个键都要带上）：',
        '它的 sections 是整体替换，只传一个键会把另外五段抹掉。',
        '另外五段的内容逐字照抄当前值，只把 ' + section.id + ' 换成改写后的英文。',
        '不要改其它参数，不要解释改写理由。',
      ].filter(line => line !== '').join('\n')
      const text = oneSection ?? [
        '（面板上的「AI 填充」按钮）',
        '把用户的想法整理成 Ref2VA 的六段，覆盖草稿里现有的六段。',
        '规则见 prompts/h3-ref2va-rules.md：六段顺序固定；正文写英文（台词、歌词、画面文字除外）；',
        'summary 以方括号任务类型开头；保真用固定词表；detailed_description 按播放顺序逐镜写；',
        '描述的时长要和请求的时长一致。',
        '',
        '用户的描述：',
        `- ${prompt}`,
        `- 素材行：${materials.length === 0 ? '（空，纯文生视频）' : materials.join('；')}`,
        `- 目标：${draft.duration} 秒 / ${draft.ratio === 'auto' ? '随素材' : draft.ratio} / ${AUDIO_TEXT[draft.audio] ?? draft.audio}`,
        '',
        '改写后用 video_set_params 把 sections 写回草稿（六个键：subject_definitions / summary / '
        + 'retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）。',
        '不要改其它参数，不要解释改写理由。',
      ].join('\n')

      await scoped.sessionController.prompt({
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, AbortSignal.timeout(15_000))
      return { queued: true }
    })
  })

  /** 只允许读 outputDir 里面的文件：state 是本地文件，但没必要给它一个越界的口子。 */
  const insideOutput = rel => {
    const root = resolve(outputDir)
    const abs = resolve(join(root, String(rel)))
    if (abs !== root && !abs.startsWith(root + sep)) throw new Error('路径越界')
    return abs
  }

  route('/api/videoGen.media', ['GET'], async ({ url }) => {
    const id = url.searchParams.get('id') ?? ''
    const hit = libraryEntry(id)
    if (hit === undefined) throw new Error(`素材 ${id} 已经不在了`)
    const bytes = await readFile(insideOutput(hit.item.path))
    return {
      id,
      media: hit.item.media ?? 'video',
      mime: said(hit.item, bytes),
      b64: bytes.toString('base64'),
    }
  })

  route('/api/videoGen.poster', ['GET'], async ({ url }) => {
    const id = url.searchParams.get('id') ?? ''
    const hit = libraryEntry(id)
    if (hit === undefined || hit.item.poster === undefined) throw new Error('no poster')
    const bytes = await readFile(insideOutput(hit.item.poster))
    return { id, mime: 'image/jpeg', b64: bytes.toString('base64') }
  })


  // ---------------------------------------------------------------- 工具

  const describe = result => {
    const value = {
      status: result.status,
      id: result.id,
      frames: result.params?.frames ?? 0,
      duration: result.params?.duration ?? 0,
      steps: result.params?.steps ?? 0,
      wallMs: result.wallMs ?? 0,
    }
    if (typeof result.error === 'string') value.error = result.error
    return value
  }

  const resultSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      status: { type: 'string' },
      id: { type: 'string' },
      frames: { type: 'number' },
      duration: { type: 'number' },
      steps: { type: 'number' },
      wallMs: { type: 'number' },
      error: { type: 'string' },
    },
    required: ['status', 'id'],
  }

  const renderResult = (args, value) => [{
    type: 'text',
    text: value.error !== undefined
      ? `failed: ${value.error}`
      : `${value.duration}s / ${value.frames} frames / ${value.steps} steps in ${Math.round(value.wallMs / 1000)}s -> ${value.id}`,
  }]

  const numeric = {
    duration: { type: 'number', description: '3 or 5: clip length in seconds (73 or 124 frames at 24 fps).' },
    steps: { type: 'number', description: 'Sampling steps: 4 (AnyFlow2 basis, fastest) or 8 (more detail).' },
    seed: { type: 'number', description: 'Seed; -1 picks a random one.' },
    ratio: { type: 'string', description: '16:9, 9:16, 1:1, or auto to follow the reference media.' },
  }

  /** 官方指南要求六段正文写英文（台词/画面文字除外），字段说明里直接写清楚。 */
  const SECTION_HINTS = {
    subject_definitions: 'One line per tracked reference: what its label denotes, its role, and the features to follow.',
    summary: 'One short English paragraph, opening with a bracketed task type such as [reference generation].',
    retention_analysis: 'One line per label, using the fixed markers fully_preserved / partially_preserved / attribute_transfer / weak_reference (audio: fully_copy / partially_copy / reference / weak_reference).',
    detailed_description: 'The body: shot by shot, in playback order. 350-500 English words for generation tasks.',
    overall_soundscape: 'Ambience and physical sound across the whole clip.',
    non_diegetic_music: 'Audience-only score, or N/A.',
  }
  const sectionParams = Object.fromEntries(
    SECTIONS.map(section => [section.id, {
      type: 'string',
      description: `Six-section prompt part (${section.id}). Write it in English. ${SECTION_HINTS[section.id] ?? ''}`.trim(),
    }]),
  )

  ctx.tools.register({
    name: 'video_import',
    description:
      'Import a local video, image or audio file into the video workbench library so it can be used as a reference. '
      + 'Returns the new library id; pass that id in refs to video_generate or video_set_params.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { path: { type: 'string', description: 'Absolute path to an mp4/mov/webm/png/jpg/wav file.' } },
      required: ['path'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { id: { type: 'string' }, media: { type: 'string' } },
        required: ['id', 'media'],
      },
      render: (args, value) => [{ type: 'text', text: `imported ${value.id} (${value.media})` }],
    },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const source = String(args?.path ?? '')
      if (source === '') throw new Error('path is empty')
      const bytes = await readFile(source)
      const item = await importFile(sessionId, bytes, source.split('.').pop() ?? 'mp4')
      return { id: item.id, media: item.media }
    },
  })

  ctx.tools.register({
    name: 'video_generate',
    description:
      'Render a clip with the local tela engine (MiniMax-H3 Ref2VA) using the session draft, optionally overriding fields for this call only. '
      + 'Requires a running `tela serve` at the configured serverUrl. A 3s clip takes about a minute on an RTX 3090; a 5s clip takes several. '
      + 'Pass refs with library ids (see video_history): images become <Picture n>, videos <Video n>, audio <Audio n>, '
      + 'and @1 @2 in the prompt are rewritten to match. '
      + 'For character work prefer the six section fields (subject_definitions / summary / retention_analysis / detailed_description / '
      + 'overall_soundscape / non_diegetic_music): a one-line prompt on Ref2VA tends to copy the reference verbatim. '
      + 'Write the six sections in English (only dialogue, lyrics and on-screen text stay in their original language); '
      + 'start summary with a bracketed task type like [reference generation]; '
      + 'use the fixed retention markers (fully_preserved / partially_preserved / attribute_transfer / weak_reference; '
      + 'audio: fully_copy / partially_copy / reference / weak_reference); keep the described duration equal to the requested one; '
      + 'detailed_description should be 350-500 words for generation tasks. See prompts/h3-ref2va-rules.md.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: 'Free-form prompt; used directly when no section fields are given.' },
        ...sectionParams,
        ...numeric,
        audio: { type: 'string', description: 'generate, forced (keep the guide video soundtrack), or none.' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Library ids to use as reference media for this call only.' },
      },
    },
    output: { schema: resultSchema, render: renderResult },
    async execute(args, exec) {
      const sessionId = sessionOf(exec)
      const { prompt, subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music, ...rest } = args ?? {}
      const sections = {
        subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music,
      }
      const hasSections = Object.values(sections).some(value => typeof value === 'string' && value.trim() !== '')
      const overrides = { ...rest }
      if (typeof prompt === 'string' && prompt !== '') overrides.prompt = prompt
      if (hasSections) overrides.sections = sections
      const run = await submit(sessionId, 'ai', overrides)
      const value = {
        status: run.status,
        id: run.item?.id ?? String(run.id),
        frames: run.params.frames,
        duration: run.params.duration,
        steps: run.params.steps,
        wallMs: run.item?.wallMs ?? 0,
      }
      if (typeof run.error === 'string') value.error = run.error
      return value
    },
  })

  ctx.tools.register({
    name: 'video_set_params',
    description:
      'Change the shared video draft. The human sees every change in the workbench panel, and their next Generate click uses it. '
      + 'refs is the list of library ids used as reference media; an empty list means text-only generation. '
      + 'Sections are the six Ref2VA parts; pass an empty object to fall back to the free-form prompt.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        prompt: { type: 'string' },
        ...numeric,
        audio: { type: 'string' },
        refs: { type: 'array', items: { type: 'string' }, description: 'Replace the draft reference list with these library ids; [] clears it.' },
        sections: { type: 'object', additionalProperties: true, description: 'Six-section prompt object; {} clears it.' },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => [{ type: 'text', text: `draft: ${JSON.stringify(value)}` }],
    },
    async execute(args, exec) {
      return merge(sessionOf(exec), args ?? {}, 'ai')
    },
  })

  ctx.tools.register({
    name: 'video_history',
    description:
      'Read the shared video workbench state: the draft, the library entries (newest first) and the engine status. '
      + 'Use the ids you get here as refs for video_generate or video_set_params. '
      + 'Works without the engine running; it reads the plugin state only.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          draft: { type: 'object', additionalProperties: true },
          draftBy: { type: 'string' },
          promptBy: { type: 'string' },
          server: { type: 'object', additionalProperties: true },
          running: { type: 'object', additionalProperties: true },
          notice: { type: 'object', additionalProperties: true },
          library: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
        required: ['draft', 'library'],
      },
      render: (args, value) => [{
        type: 'text',
        text: `draft ${JSON.stringify(value.draft)}\n`
          + (value.notice == null ? '' : `notice ${value.notice.text}\n`)
          + value.library
            .map(item => `${item.id} ${item.media} ${item.width}x${item.height} ${item.seconds}s ${(item.prompt ?? (item.kind === 'imported' ? '（导入的素材）' : '')).slice(0, 60)}`.trimEnd())
            .join('\n'),
      }],
    },
    async execute(args, exec) {
      return view(sessionOf(exec))
    },
  })

  void hydrate()
  void adoptPid()
}

/**
 * 工具的 exec 里带着它所属的会话：**必须拿到**。
 * 拿不到就退回 'default' 会让 agent 出的片子和面板的库变成两个桶——
 * 面板永远显示「还没有片子」，而盘上明明躺着三条。
 */
const sessionOf = exec => {
  const value = exec?.agent?.session?.id ?? exec?.sessionId ?? exec?.session?.id
  if (typeof value === 'string' && value !== '') return value
  throw new Error('this tool needs an owning session')
}
