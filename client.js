window.__ModuleLoader__.load({
  id: '@yinguobing/dsh-video-gen',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'dsh-video-gen/tab'
    const TAB_KIND = 'videoGen'
    const API = 'api/'

    const DURATIONS = [[3, '3 秒'], [5, '5 秒']]
    const STEPS = [[4, '4 步'], [8, '8 步']]
    const RATIOS = [['16:9', '16:9'], ['9:16', '竖屏'], ['1:1', '方形'], ['auto', '随素材']]
    const AUDIO = [['generate', '生成声音'], ['forced', '用素材原声'], ['none', '静音']]
    /* 六段正文按官方要求写英文（只有台词/画面文字保留原语言）。
       占位符给英文示例，比"机位、光线、动作"这种中文提示更能暗示该写什么。 */
    const SECTION_HINTS = {
      subject_definitions: '<Subject 1> is the black cat in <Picture 1>; keep its coat and eyes.',
      summary: '[reference generation] A handheld vertical shot of the cat on a wet kerb.',
      retention_analysis: '<Subject 1> — fully_preserved; <Video 1> — weak_reference.',
      detailed_description: '0–1.5s the cat looks down; 1.5–3s a tram passes; slow push in.',
      overall_soundscape: 'Rain on the pavement, a tram passing, distant traffic.',
      non_diegetic_music: 'N/A',
    }
    const SECTIONS = [
      ['subject_definitions', '主体定义'],
      ['summary', '概要'],
      ['retention_analysis', '保真要求'],
      ['detailed_description', '镜头描述'],
      ['overall_soundscape', '环境声'],
      ['non_diegetic_music', '配乐'],
    ]
    /* 空舞台上的三个起步样例：点一下只填进提示词，不直接出片——
       一镜一分钟，误触的代价太大。 */
    const STARTERS = [
      '一只黑猫坐在雨后的街边路缘上，电车从它身后开过去',
      '把 @1 里的人换到夜里亮着灯的便利店门口',
      '慢镜头：水洼里的倒影先碎，再聚回一只猫',
    ]
    const MEDIA_LABEL = { image: '图', video: '视', audio: '音' }
    const MEDIA_WORD = { image: '图', video: '视频', audio: '音频' }

    /**
     * 实测成本（3090 / INT4 / w4a8 / 0.92 MP / AnyFlow2）：
     * 3 秒 4 步 62 s · 3 秒 8 步 110 s · 5 秒 4 步 120 s。
     * 步数约 ×1.75，时长约 ×1.9——不是线性，也不是平方那么陡。
     */
    const estimate = (duration, steps) => {
      const seconds = (steps >= 8 ? 108 : 62) * (duration >= 5 ? 1.9 : 1)
      return seconds < 100 ? '约 1 分钟' : seconds < 170 ? '约 2 分钟' : seconds < 260 ? '约 4 分钟' : '约 6 分钟'
    }

    const ENTER = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform ?? '') ? '⌘↵' : 'Ctrl+↵'

    const call = async (path, init) => {
      const response = await fetch(`${API}${path}`, {
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        ...init,
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
      return payload
    }

    const decode = payload => {
      const binary = atob(payload.b64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      return new Blob([bytes], { type: payload.mime ?? 'application/octet-stream' })
    }

    /* 片子比图大一个量级：解出来的 blob URL 必须有上限并显式回收，
       否则一晚上几十条片子会把标签页撑到几个 G。 */
    /** 两个取字节的路由写成常量，契约测试才能静态核对（模板拼串它读不出来）。 */
    const MEDIA_ROUTE = { media: 'videoGen.media', poster: 'videoGen.poster' }

    /* 片子和海报要分开算：海报是 11 KB 的小图、每格都要，条数会到 120；
       片子是 2–3 MB、同时只看一条。放在同一个上限里，库一变大就开始互相回收。 */
    const CACHE_MAX = { media: 3, poster: 240 }
    const mediaCache = new Map()
    const remember = (key, url) => {
      const kind = key.startsWith('poster:') ? 'poster' : 'media'
      mediaCache.set(key, url)
      let count = 0
      for (const existing of mediaCache.keys()) {
        if (existing.startsWith(`${kind}:`)) count += 1
      }
      while (count > CACHE_MAX[kind]) {
        const oldest = [...mediaCache.keys()].find(existing => existing.startsWith(`${kind}:`))
        const stale = mediaCache.get(oldest)
        mediaCache.delete(oldest)
        count -= 1
        try { URL.revokeObjectURL(stale) } catch { /* 已经回收了 */ }
      }
    }

    /** 命中缓存时挪到队尾：淘汰按插入序扫，不 touch 就会先把还在用的挤掉。 */
    const touch = (key, url) => {
      mediaCache.delete(key)
      mediaCache.set(key, url)
    }

    function useMedia(id, route) {
      const key = `${route}:${id}`
      const [src, setSrc] = React.useState(() => mediaCache.get(key) ?? null)
      React.useEffect(() => {
        if (id == null) { setSrc(null); return undefined }
        const cached = mediaCache.get(key)
        if (cached !== undefined) { touch(key, cached); setSrc(cached); return undefined }
        /* 换 id 时先清空：不清的话新的一次请求回来之前，屏幕上挂的还是上一版。 */
        setSrc(null)
        let alive = true
        void (async () => {
          try {
            const payload = await call(`${MEDIA_ROUTE[route]}?id=${encodeURIComponent(id)}`)
            const url = URL.createObjectURL(decode(payload))
            remember(key, url)
            if (alive) setSrc(url)
          } catch {
            if (alive) setSrc(null)
          }
        })()
        return () => { alive = false }
      }, [key, id, route])
      return src
    }

    const secs = value => (typeof value === 'number' ? `${Math.round(value * 10) / 10}s` : '')
    const ratioOf = (width, height) => (width > 0 && height > 0
      ? (width > height ? '16:9' : width === height ? '1:1' : '9:16')
      : null)

    /* ── 语言 ────────────────────────────────────────────────────────
       纸（文字）与台面（画面）两分，方角，hairline 当结构线；
       楷体只写"人说的话"（提示词、题跋、等待、空态），其余全部黑体；
       全面板唯一自定的颜色是那盏橄榄色：只在"正在出片"时出现。 */
    const CSS = `
      .vt-host { box-sizing:border-box; container-type:inline-size; height:100%; min-height:0; overflow:hidden;
        --vt-paper: var(--dsw-alias-bg-layer-1, #171a18);
        --vt-sheet: color-mix(in srgb, var(--vt-paper) 94%, var(--vt-ink) 6%);
        --vt-matte: color-mix(in srgb, var(--vt-paper) 93%, #000);
        --vt-ink: var(--dsw-alias-label-primary, #e9ece5);
        --vt-ink2: var(--dsw-alias-label-secondary, #c3cac2);
        --vt-muted: var(--dsw-alias-label-tertiary, #8c968e);
        --vt-hairline: var(--dsw-alias-border-l2, rgba(127,127,127,.24));
        --vt-rule: var(--dsw-alias-border-l1, rgba(127,127,127,.12));
        --vt-wash: var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.1));
        --vt-eye: color-mix(in srgb, #aeb968 58%, var(--vt-ink));
        --vt-alarm: var(--dsw-alias-state-error-primary, #c77255);
        --vt-frame: #050606;
        --vt-lift: rgba(0,0,0,.45);
        /* 字号阶梯：中文可见文字不得小于 12px，唯一的例外是英文键（等宽标签）。 */
        --vt-t-body: 16px;
        --vt-t-read: 14px;
        --vt-t-label: 13px;
        --vt-t-meta: 12px;
        --vt-t-key: 11.5px;
        --vt-f: "HarmonyOS Sans SC", "Microsoft YaHei UI", "Noto Sans CJK SC", system-ui, sans-serif;
        --vt-k: "LXGW WenKai", "霞鹜文楷", "AR PL UMing CN", serif;
      }
      .vt-panel { height:100%; display:grid; grid-template-rows:32px minmax(0,1fr); min-height:0;
        background:var(--vt-paper); color:var(--vt-ink); font:12px/1.5 var(--vt-f); }
      .vt-panel * { box-sizing:border-box; }
      /* 焦点圈只留给"靠键盘才能操作"的东西。文字输入框用光标表达焦点，
         再套一层 2px 近白描边在 overflow 里会被裁成一条假白线。 */
      .vt-panel :where(button, a, [role="button"]):focus-visible {
        outline:2px solid var(--vt-ink); outline-offset:1px;
      }
      .vt-panel :where(textarea, input):focus-visible { outline:none; }
      /* 这些按钮在 overflow:hidden 的行里，外扩的 outline 会被裁成半截，用内阴影代替。
         实底按钮（生成）用纸色画内圈，不然圈和底同色等于没有。 */
      .vt-go:focus-visible { outline:none; box-shadow:inset 0 0 0 2px var(--vt-paper); }
      .vt-clear:focus-visible, .vt-th:focus-visible { outline:none; box-shadow:inset 0 0 0 2px var(--vt-ink); }

      /* ── 台口：机器怎么样（左），能不能动它（右） ───────────── */
      .vt-head { display:flex; align-items:center; gap:7px; height:32px; padding:0 12px;
        border-bottom:1px solid var(--vt-hairline); }
      .vt-led { width:6px; height:6px; flex:0 0 auto; border-radius:50%; background:var(--vt-muted); }
      .vt-led[data-s="ready"] { background:var(--vt-eye); }
      .vt-led[data-s="starting"] { background:var(--vt-eye); animation:vt-pulse 1.2s steps(2,end) infinite; }
      .vt-led[data-s="error"] { background:var(--vt-alarm); }
      .vt-led[data-s="stopped"] { background:transparent; box-shadow:inset 0 0 0 1px var(--vt-muted); }
      @keyframes vt-pulse { 50% { opacity:.25 } }
      .vt-state { font:400 12.5px/1.3 var(--vt-f); white-space:nowrap; flex:0 0 auto; }
      .vt-engine { font:300 12px/1.3 var(--vt-f); color:var(--vt-muted); white-space:nowrap;
        overflow:hidden; text-overflow:ellipsis; min-width:0; }
      .vt-power { margin-left:auto; flex:0 0 auto; height:22px; padding:0 2px; border:0; background:transparent;
        color:var(--vt-ink2); font:400 12.5px/1.3 var(--vt-f); cursor:pointer; white-space:nowrap;
        text-decoration:underline; text-underline-offset:4px; text-decoration-thickness:1px;
        text-decoration-color:transparent; }
      .vt-power:hover:not([disabled]) { color:var(--vt-ink); text-decoration-color:currentColor; }
      .vt-power[data-em="1"] { padding:0 9px; border:1px solid var(--vt-hairline); color:var(--vt-ink);
        text-decoration:none; }
      .vt-power[data-s="error"] { color:var(--vt-alarm); }
      .vt-power[disabled] { color:var(--vt-muted); cursor:default; text-decoration:none; }

      /* ── 主体：舞台吃剩余高度 ───────────────────────────────── */
      .vt-body { min-height:0; display:flex; flex-direction:column; padding:12px 14px 10px; gap:12px; }
      .vt-main { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; gap:12px; }
      .vt-stage { flex:1 1 auto; min-height:420px; container-type:size; position:relative;
        display:flex; align-items:center; justify-content:center; }
      .vt-frame { position:relative; height:auto; max-width:100%; max-height:100%;
        width:min(100%, calc(100cqh * var(--vt-ar, 1))); aspect-ratio:var(--vt-ar, 1);
        background:var(--vt-frame); outline:1px solid var(--vt-hairline); outline-offset:-1px;
        box-shadow:inset 0 0 0 1px var(--vt-rule), 0 18px 44px var(--vt-lift); }
      .vt-stage[data-ratio="1:1"] .vt-frame { --vt-ar:1; }
      .vt-stage[data-ratio="9:16"] .vt-frame { --vt-ar:9/16; }
      .vt-stage[data-ratio="16:9"] .vt-frame { --vt-ar:16/9; }
      .vt-frame video, .vt-frame img { position:absolute; inset:0; width:100%; height:100%;
        object-fit:contain; display:block; background:var(--vt-frame); }
      .vt-dim { position:absolute; left:10px; top:10px; background:rgba(0,0,0,.62); color:#dfe4dd;
        padding:3px 6px; font:400 10.5px/1 var(--vt-f); font-variant-numeric:tabular-nums; }
      .vt-progress { position:absolute; inset:0; background:var(--vt-paper); display:flex; flex-direction:column;
        align-items:center; justify-content:center; gap:12px; }
      .vt-stage[data-run="1"] .vt-frame { outline-color:transparent; box-shadow:none; background:transparent; }
      .vt-pct { display:flex; align-items:baseline; font-size:64px; line-height:1; font-weight:200;
        letter-spacing:-.03em; color:var(--vt-ink); font-variant-numeric:tabular-nums; }
      .vt-pct i { font-style:normal; font-size:20px; font-weight:300; color:var(--vt-muted);
        margin-left:4px; letter-spacing:0; }
      .vt-wait { font:300 var(--vt-t-label)/1 var(--vt-f); color:var(--vt-muted); font-variant-numeric:tabular-nums; }
      .vt-progress { gap:12px; }
      .vt-empty { position:absolute; inset:0; display:flex; flex-direction:column; justify-content:center;
        gap:8px; padding:0 22px; background:var(--vt-matte); }
      .vt-lead { margin:0; font:400 var(--vt-t-body)/1.65 var(--vt-k); color:var(--vt-ink); }
      .vt-starts { display:flex; flex-direction:column; gap:1px; }
      .vt-start { border:0; background:transparent; padding:0; text-align:left; cursor:pointer;
        font:400 var(--vt-t-label)/1.85 var(--vt-k); color:var(--vt-ink2); }
      .vt-start:hover { color:var(--vt-ink); text-decoration:underline; text-underline-offset:3px; }

      /* ── 写作面：两种形态 ───────────────────────────────────── */
      .vt-compose { position:relative; flex:0 1 auto; width:100%; max-width:720px; margin:0 auto;
        height:340px; min-height:150px;
        background:var(--vt-sheet); border:1px solid var(--vt-hairline); padding:7px 12px 8px;
        display:flex; flex-direction:column; }
      .vt-modebar { display:flex; align-items:center; gap:12px; height:24px; flex:0 0 auto; }
      .vt-procol { display:flex; flex-direction:column; flex:0 0 auto; }
      .vt-hand { flex:0 0 auto; font:400 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted); opacity:.8; }
      .vt-editact { flex:0 0 auto; height:20px; padding:0 2px; border:0; background:transparent;
        color:var(--vt-muted); font:400 var(--vt-t-label)/1 var(--vt-f); cursor:pointer; }
      .vt-editact:hover { color:var(--vt-ink); }
      .vt-secedit { display:block; width:100%; min-height:56px; resize:none; overflow:hidden;
        padding:0; border:0; background:transparent; color:var(--vt-ink); outline:none;
        font:400 12.5px/1.6 var(--vt-k); }
      @keyframes vt-breathe { 50% { opacity:.4 } }
      .vt-mstate { margin-left:auto; font:400 10.5px/1 var(--vt-f); color:var(--vt-muted);
        font-variant-numeric:tabular-nums; white-space:nowrap; }
      .vt-mstate b { font-weight:500; color:var(--vt-ink2); }
      .vt-writepad { position:relative; flex:1 1 auto; min-height:0; display:flex; flex-direction:column; }
      .vt-cbody { flex:1 1 auto; min-height:0; overflow-y:auto; display:flex; flex-direction:column; }
      .vt-clear { margin-left:auto; flex:0 0 auto; height:24px; padding:0 2px; border:0;
        background:transparent; color:var(--vt-muted); font:300 var(--vt-t-meta)/1 var(--vt-f);
        cursor:pointer; }
      .vt-clear:hover { color:var(--vt-ink); }
      .vt-cbody::-webkit-scrollbar { width:6px; }
      .vt-cbody::-webkit-scrollbar-thumb { background:var(--vt-hairline); }
      .vt-ta { display:block; flex:0 0 auto; width:100%; min-height:128px; resize:none; overflow:hidden; padding:4px 0 0; border:0;
        background:transparent; color:var(--vt-ink); outline:none;
        font:400 var(--vt-t-body)/1.6 var(--vt-k); }
      .vt-ta::placeholder { color:var(--vt-muted); }
      .vt-secs { display:flex; flex-direction:column; }
      .vt-sec { flex:0 0 auto; border-top:1px solid var(--vt-rule); }
      .vt-sec:first-child { border-top:0; }
      .vt-schead { display:flex; align-items:baseline; gap:8px; width:100%; padding:6px 0; border:0;
        background:transparent; text-align:left; cursor:pointer; }
      .vt-key { font:400 var(--vt-t-key)/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; color:var(--vt-muted);
        flex:0 0 auto; }
      .vt-name { font:400 var(--vt-t-label)/1.4 var(--vt-f); color:var(--vt-ink2); white-space:nowrap; flex:0 0 auto; }
      .vt-flag { font:400 var(--vt-t-meta)/1.3 var(--vt-f); color:var(--vt-muted); flex:0 0 auto; }
      .vt-sec[data-missing="1"] .vt-flag { color:var(--vt-alarm); }
      .vt-prev { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis;
        white-space:nowrap; font:400 var(--vt-t-meta)/1.4 var(--vt-k); color:var(--vt-muted); text-align:left;
        padding-left:10px; margin-right:8px; }
      .vt-wc { flex:0 0 auto; margin-left:auto; font:300 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted);
        font-variant-numeric:tabular-nums; }
      .vt-wc[data-warn="1"] { color:var(--vt-alarm); }
      .vt-secbody { display:block; width:100%; min-height:56px; resize:none; overflow:hidden;
        margin:0 0 8px; padding:7px 9px; border:1px solid var(--vt-hairline); background:transparent;
        color:var(--vt-ink); outline:none; font:400 var(--vt-t-read)/1.6 var(--vt-k); }
      .vt-sec[data-open="0"] .vt-secbody { display:none; }
      .vt-sec[data-open="0"] .vt-prev { display:block; }
      .vt-sec[data-open="1"] .vt-prev { display:none; }
      .vt-transfer { display:flex; flex-direction:column; gap:10px; padding:10px 0 4px; }
      .vt-te { margin:0; font:400 var(--vt-t-meta)/1.5 var(--vt-f); color:var(--vt-muted); }
      .vt-te b { font-weight:500; color:var(--vt-ink2); }
      .vt-teactrow { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .vt-teact { border:1px solid var(--vt-hairline); background:transparent; color:var(--vt-ink2);
        font:400 var(--vt-t-label)/1 var(--vt-f); padding:7px 11px; cursor:pointer; }
      .vt-teact:hover { border-color:var(--vt-ink2); color:var(--vt-ink); }
      .vt-teact[data-main="1"] { background:var(--vt-ink); border-color:var(--vt-ink); color:var(--vt-paper); }
      .vt-missing { margin:6px 0 0; font:400 var(--vt-t-meta)/1.5 var(--vt-f); color:var(--vt-alarm); }

      /* ── 专业形态 ───────────────────────────────────────────── */
      .vt-mstate + .vt-entry { margin-left:0; }
      .vt-pform { font:400 11.5px/1 var(--vt-f); color:var(--vt-ink2); letter-spacing:.04em; }
      .vt-idea { display:flex; flex-direction:column; gap:6px; margin:2px 0 8px; padding:8px 10px;
        border:1px solid var(--vt-rule); }
      .vt-ideata { display:block; width:100%; min-height:44px; resize:none; overflow:hidden;
        padding:0; border:0; background:transparent; color:var(--vt-ink); outline:none;
        font:400 var(--vt-t-body)/1.6 var(--vt-k); }
      .vt-ideata::placeholder { color:var(--vt-muted); }
      .vt-idealine { display:flex; align-items:center; justify-content:flex-end; gap:8px; }
      .vt-ideabusy { display:flex; align-items:center; gap:5px; font:400 var(--vt-t-meta)/1 var(--vt-f);
        color:var(--vt-muted); }
      .vt-secread { font:400 var(--vt-t-read)/1.6 var(--vt-k); color:var(--vt-ink); white-space:pre-wrap;
        user-select:text; cursor:text; }
      .vt-spark { flex:0 0 auto; width:22px; height:20px; margin-left:2px; padding:0; border:0;
        background:transparent; color:var(--vt-muted); font:400 var(--vt-t-label)/1 var(--vt-f); cursor:pointer; }
      .vt-spark:hover:not([disabled]) { color:var(--vt-ink); }
      .vt-spark[disabled] { opacity:.35; cursor:default; }
      .vt-working { display:flex; align-items:center; gap:6px; margin:0 0 6px;
        font:400 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted); }
      .vt-req { margin:6px 0 0; font:300 var(--vt-t-meta)/1.5 var(--vt-f); color:var(--vt-muted); }
      .vt-intent { display:flex; align-items:center; gap:8px; margin-top:8px; padding-top:8px;
        border-top:1px dashed var(--vt-hairline); }
      .vt-intentlabel { flex:0 0 auto; font:400 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted); }
      .vt-intentinput { flex:1 1 auto; min-width:0; height:28px; padding:0 8px; border:0;
        border-bottom:1px solid var(--vt-hairline); background:transparent; color:var(--vt-ink);
        font:400 var(--vt-t-label)/1.5 var(--vt-k); outline:none; }
      .vt-intentinput::placeholder { color:var(--vt-muted); }
      .vt-intentgo { flex:0 0 auto; height:26px; padding:0 10px; border:0; background:var(--vt-ink);
        color:var(--vt-paper); font:500 var(--vt-t-label)/1 var(--vt-f); cursor:pointer; }
      .vt-intentgo[disabled] { background:transparent; border:1px solid var(--vt-hairline);
        color:var(--vt-muted); cursor:default; }

      /* ── 素材行（只放缩略图；空的时候整行不渲染） ───────────── */
      .vt-mats { flex:0 0 auto; display:flex; align-items:center; gap:6px; flex-wrap:nowrap;
        overflow:hidden; margin-top:10px; padding-top:12px; height:58px; }
      .vt-th { position:relative; width:44px; height:44px; flex:0 0 auto; border:1px solid var(--vt-hairline);
        background:var(--vt-frame); padding:0; cursor:pointer; overflow:hidden; }
      .vt-th img, .vt-th video { width:100%; height:100%; object-fit:cover; display:block; }
      .vt-th .vt-no { position:absolute; left:0; top:0; padding:1px 3px; background:var(--vt-ink);
        color:var(--vt-paper); font:500 9px/1.2 var(--vt-f); font-variant-numeric:tabular-nums; }
      .vt-x { position:absolute; right:0; top:0; width:14px; height:14px; padding:0; border:0;
        background:rgba(0,0,0,.66); color:#fff; font:400 12px/1 var(--vt-f); cursor:pointer; opacity:0; }
      .vt-th:hover .vt-x, .vt-x:focus-visible { opacity:1; }
      @media (hover:none) { .vt-x { opacity:1 } }

      /* ── 三栏控制条：＋@ ｜ 读数 ｜ 生成 ───────────────────── */
      .vt-control { flex:0 0 auto; display:grid; grid-template-columns:1fr auto 1fr;
        align-items:center; gap:10px; padding-top:8px; }
      .vt-ctladd { display:flex; align-items:center; gap:6px; justify-self:start; }
      .vt-ctlsep { width:1px; height:16px; background:var(--vt-hairline); margin:0 4px; }
      /* 两个形态共用同一个盒子：宽度写死，切换时 ＋ @ 一动不动 */
      .vt-modeswitch { width:68px; height:34px; padding:0; border:0; background:transparent;
        color:var(--vt-muted); font:400 var(--vt-t-label)/1 var(--vt-f); white-space:nowrap; cursor:pointer; }
      .vt-modeswitch:hover { color:var(--vt-ink); }
      .vt-add, .vt-at { width:36px; height:36px; padding:0; border:1px dashed var(--vt-hairline);
        background:transparent; color:var(--vt-muted); font:400 17px/1 var(--vt-f); cursor:pointer; }
      .vt-at { border-style:solid; font-size:15px; }
      .vt-add:hover, .vt-at:hover { border-color:var(--vt-ink2); color:var(--vt-ink); }
      .vt-ctlreadwrap { position:relative; justify-self:center; }
      .vt-ctlread { border:0; background:transparent; padding:0; cursor:pointer;
        color:var(--vt-ink2); font:400 var(--vt-t-label)/1 var(--vt-f); white-space:nowrap;
        font-variant-numeric:tabular-nums; }
      .vt-ctlread i { font-style:normal; color:var(--vt-muted); padding-left:3px; }
      .vt-ctlread:hover:not([disabled]) { color:var(--vt-ink); }
      .vt-ctlread[disabled] { color:var(--vt-muted); opacity:.55; cursor:default; }
      .vt-ctlgo { justify-self:end; display:flex; align-items:center; gap:8px; }
      .vt-unsub { font:300 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted); white-space:nowrap; }
      .vt-go { height:34px; min-width:80px; padding:0 14px; border:0;
        background:var(--vt-ink); color:var(--vt-paper);
        font:500 var(--vt-t-label)/1 var(--vt-f); white-space:nowrap; cursor:pointer; }
      .vt-go:hover:not([disabled]) { opacity:.88; }
      .vt-go[disabled] { background:transparent; border:1px solid var(--vt-hairline);
        color:var(--vt-muted); cursor:default; }

      /* ── 胶片条：这一镜的尝试 ─────────────────────────────── */
      .vt-strip { flex:0 0 auto; height:74px; display:flex; align-items:flex-start;
        padding-top:8px; border-top:1px solid var(--vt-rule); }
      .vt-striphead { display:flex; align-items:center; gap:6px; min-width:0; overflow:hidden;
        white-space:nowrap; }
      .vt-striphead .vt-striplabel { font:400 10.5px/1.2 var(--vt-f); color:var(--vt-muted); }
      .vt-stripcount { font:300 10px/1.2 var(--vt-f); color:var(--vt-muted);
        font-variant-numeric:tabular-nums; }
      .vt-cells { display:flex; align-items:flex-end; gap:8px; min-height:0; }
      .vt-cellwrap { display:flex; flex-direction:column; }
      .vt-cell { position:relative; height:66px; min-width:62px; border:1px solid var(--vt-hairline);
        background:var(--vt-frame); padding:0; cursor:pointer; overflow:hidden; }
      .vt-cell img { width:100%; height:100%; object-fit:cover; display:block; opacity:.82; }
      .vt-cell[data-on="1"] { border-color:var(--vt-ink); box-shadow:inset 0 0 0 1px var(--vt-ink); }
      .vt-cell[data-on="1"] img { opacity:1; }
      .vt-cell .vt-no { position:absolute; left:0; top:0; padding:1px 4px; background:var(--vt-ink);
        color:var(--vt-paper); font:500 9px/1.2 var(--vt-f); font-variant-numeric:tabular-nums; }
      .vt-dur { position:absolute; right:0; bottom:0; padding:1px 4px; background:rgba(0,0,0,.62);
        color:#e7ebe4; font:400 var(--vt-t-meta)/1.2 var(--vt-f); font-variant-numeric:tabular-nums; white-space:nowrap; }
      .vt-cap { margin-top:4px; font-size:9px; line-height:1.25; color:var(--vt-muted); text-align:center;
        font-variant-numeric:tabular-nums; white-space:nowrap; }
      .vt-glass { position:relative; width:52px; height:66px; border:1px dashed var(--vt-hairline); display:flex;
        flex-direction:column; align-items:center; justify-content:center; gap:4px; color:var(--vt-muted); }
      .vt-glass .vt-p { display:flex; align-items:center; gap:3px; font:400 var(--vt-t-meta)/1 var(--vt-f); }
      .vt-glass .vt-s { font:500 var(--vt-t-label)/1 var(--vt-f); color:var(--vt-ink2); font-variant-numeric:tabular-nums; }
      .vt-pulse { width:5px; height:5px; border-radius:50%; background:var(--vt-eye);
        animation:vt-p 1.4s ease-in-out infinite; }
      @keyframes vt-p { 50% { opacity:.25 } }
      .vt-err { margin:0; font:400 var(--vt-t-meta)/1.5 var(--vt-f); color:var(--vt-alarm); }

      /* ── 浮层：放大 / 库 picker / 参数 / 撤销 ─────────────── */
      .vt-veil { position:fixed; inset:0; background:rgba(0,0,0,.62); display:flex; align-items:center;
        justify-content:center; z-index:60; }
      .vt-zoom { position:relative; display:flex; flex-direction:column; align-items:center;
        max-width:calc(100vw - 120px);
        max-height:calc(100vh - 100px); background:var(--vt-sheet); outline:1px solid var(--vt-hairline);
        box-shadow:0 30px 70px rgba(0,0,0,.6); }
      .vt-zoom img, .vt-zoom video { display:block; max-width:calc(100vw - 120px); max-height:62vh;
        object-fit:contain; background:var(--vt-frame); }
      .vt-vprompt, .vt-vwarn, .vt-vacts { max-width:560px; }
      .vt-vinfo { display:flex; flex-direction:column; align-items:flex-start; gap:8px;
        padding:12px 14px 14px; width:100%; max-width:560px; }
      .vt-vprompt { margin:0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3;
        overflow:hidden; white-space:pre-wrap; font:400 var(--vt-t-label)/1.7 var(--vt-k); color:var(--vt-muted); }
      .vt-vwarn { margin:0; font:400 var(--vt-t-meta)/1.5 var(--vt-f); color:var(--vt-alarm); }
      .vt-vacts { display:flex; align-items:center; gap:8px; }
      .vt-zx { position:absolute; right:-14px; top:-14px; width:28px; height:28px; border:0;
        background:var(--vt-ink); color:var(--vt-paper); font:400 14px/1 var(--vt-f); cursor:pointer; }
      .vt-picker { width:520px; max-height:calc(100vh - 160px); overflow:auto; background:var(--vt-sheet);
        border:1px solid var(--vt-hairline); box-shadow:0 30px 70px rgba(0,0,0,.5); }
      .vt-phead { display:flex; align-items:baseline; gap:8px; padding:12px 14px;
        border-bottom:1px solid var(--vt-rule); }
      .vt-ptitle { font:500 var(--vt-t-label)/1 var(--vt-f); color:var(--vt-ink2); }
      .vt-pcount { margin-left:auto; font:300 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted); }
      .vt-pgrid { display:grid; grid-template-columns:repeat(auto-fill, minmax(84px, 1fr)); gap:6px;
        padding:12px; }
      .vt-pitem { display:flex; flex-direction:column; gap:4px; border:1px solid transparent;
        background:transparent; padding:0; cursor:pointer; text-align:left; color:var(--vt-muted); }
      .vt-pitem:hover { border-color:var(--vt-hairline); }
      .vt-pitem[data-on="1"] { border-color:var(--vt-ink); box-shadow:inset 0 0 0 1px var(--vt-ink); }
      .vt-pitem img, .vt-pitem video { width:100%; aspect-ratio:1/1; object-fit:cover; display:block;
        background:var(--vt-frame); }
      .vt-pitem span { font:300 var(--vt-t-meta)/1.3 var(--vt-f); font-variant-numeric:tabular-nums; }
      .vt-pitem[data-in="1"] span { color:var(--vt-ink2); }
      .vt-pop { position:absolute; left:0; bottom:calc(100% + 8px); width:300px; background:var(--vt-sheet);
        border:1px solid var(--vt-hairline); box-shadow:0 18px 44px rgba(0,0,0,.4); z-index:30;
        padding:8px 12px 10px; }
      .vt-pop[data-open="0"] { display:none; }
      .vt-dial { display:flex; align-items:center; gap:10px; padding:4px 0; border-top:1px solid var(--vt-rule); }
      .vt-dial:first-child { border-top:0; }
      .vt-k { width:38px; flex:0 0 auto; font:400 var(--vt-t-meta)/1 var(--vt-f); color:var(--vt-muted);
        white-space:nowrap; }
      .vt-chips { display:flex; gap:4px; flex-wrap:wrap; }
      .vt-chip { height:24px; padding:0 9px; border:1px solid var(--vt-hairline); background:transparent;
        color:var(--vt-ink2); font:400 12.5px/1 var(--vt-f); cursor:pointer;
        font-variant-numeric:tabular-nums; }
      .vt-chip[data-on="1"] { background:var(--vt-ink); border-color:var(--vt-ink); color:var(--vt-paper); }
      .vt-chip:hover:not([data-on="1"]):not([disabled]) { border-color:var(--vt-muted); color:var(--vt-ink); }
      .vt-chip[disabled] { opacity:.42; cursor:default; }
      .vt-toast { position:fixed; left:50%; bottom:26px; transform:translateX(-50%); display:flex;
        align-items:center; gap:12px; background:var(--vt-ink); color:var(--vt-paper); padding:9px 14px;
        font:400 var(--vt-t-label)/1 var(--vt-f); z-index:70; box-shadow:0 10px 30px rgba(0,0,0,.35); }
      .vt-toast button { border:0; background:transparent; color:inherit; font:500 var(--vt-t-label)/1 var(--vt-f);
        text-decoration:underline; text-underline-offset:3px; cursor:pointer; padding:0; }

      @container (max-width:520px) {
        .vt-engine { display:none; }
        .vt-body { padding:10px; gap:10px; }
        .vt-stage { min-height:320px; }
        .vt-key { display:none; }
        .vt-dim { font-size:9.5px; }
      }
    `

    function Chips({ label, options, value, onChange, title, isDisabled }) {
      return h('div', { className: 'vt-dial' },
        h('span', { className: 'vt-k' }, label),
        h('div', { className: 'vt-chips' }, options.map(([id, text]) => {
          const off = isDisabled?.(id) === true
          return h('button', {
            key: String(id), type: 'button', className: 'vt-chip',
            title: title?.(id) ?? undefined,
            disabled: off,
            'data-on': String(value) === String(id) ? '1' : '0',
            onClick: () => { if (!off) onChange(id) },
          }, text)
        })))
    }

    function Thumb({ item, fallback }) {
      const poster = useMedia(item.media === 'image' ? null : item.id, 'poster')
      const full = useMedia(item.media === 'image' ? item.id : null, 'media')
      if (item.media === 'image') return full === null ? h('i', null, fallback) : h('img', { src: full, alt: '' })
      return poster === null ? h('i', null, fallback) : h('img', { src: poster, alt: '' })
    }
    function StageMedia({ item }) {
      const poster = useMedia(item.media === 'video' ? item.id : null, 'poster')
      const blob = useMedia(item.id, 'media')
      if (item.media === 'image') return h('img', { src: blob ?? undefined, alt: '' })
      return h('video', {
        src: blob ?? undefined, poster: poster ?? undefined,
        controls: true, preload: 'metadata', playsInline: true, loop: true,
      })
    }

    function ZoomMedia({ item }) {
      const blob = useMedia(item.id, 'media')
      if (item.media === 'video') {
        return h('video', { src: blob ?? undefined, controls: true, autoPlay: true, playsInline: true })
      }
      return h('img', { src: blob ?? undefined, alt: '' })
    }

    function Workbench({ sessionId }) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [rewriting, setRewriting] = React.useState(false)
      const [composer, setComposer] = React.useState('free')
      /** 六段里只有 summary 和 detailed_description 默认展开，其余折成一行。 */
      const [open, setOpen] = React.useState({ summary: true, detailed_description: true })
      /** 专业形态：正在改哪一段、那次的要求、在跑的重写 */
      const [intentFor, setIntentFor] = React.useState(null)
      const [intentText, setIntentText] = React.useState('')
      const [working, setWorking] = React.useState(null)
      const [lastIntent, setLastIntent] = React.useState({})
      /** 手改：哪一段正开着编辑框、那一段的临时文本、哪几段是人改过的 */
      const [editing, setEditing] = React.useState(null)
      const [editText, setEditText] = React.useState('')
      const rewriteSnap = React.useRef(null)
      const [currentId, setCurrentId] = React.useState(null)
      const [viewing, setViewing] = React.useState(null)
      const [picking, setPicking] = React.useState(false)
      /** 行内 @：记住刚敲下那个 @ 的位置，选完把它替换掉——不然会拼成 @@3。 */
      const atAnchor = React.useRef(null)
      const [pickIndex, setPickIndex] = React.useState(0)
      const [paramsOpen, setParamsOpen] = React.useState(false)
      const [toast, setToast] = React.useState(null)
      const [importing, setImporting] = React.useState(false)
      /** 出片时秒数要一秒一跳：轮询 1.5s 一次，光靠它会跳字。 */
      const [, setTick] = React.useState(0)
      /** 打字时本地值优先：服务器回包慢的时候不能吃掉字符。 */
      const [local, setLocal] = React.useState(null)
      const taRef = React.useRef(null)
      const timer = React.useRef(null)
      const pending = React.useRef(null)
      const rewriteTimer = React.useRef(null)
      const toastTimer = React.useRef(null)
      const fileRef = React.useRef(null)
      const rootRef = React.useRef(null)
      const stageBoxRef = React.useRef(null)
      /** 改写轮询要读最新的 state；以前这里写的是没声明过的 stateRef。 */
      const stateRef = React.useRef(null)
      /** @ 插到哪个框：最后聚焦的那个（提示词或某一段）。 */
      const fieldRef = React.useRef(null)
      const fieldEls = React.useRef({})
      /** 参数弹窗：点外面要收，所以要知道它自己的边界。 */
      const readwrapRef = React.useRef(null)
      const composerInited = React.useRef(false)

      const refresh = React.useCallback(async () => {
        try {
          setState(await call(`videoGen.state?session=${encodeURIComponent(sessionId)}`))
        } catch (cause) {
          setError(String(cause?.message ?? cause))
        }
      }, [sessionId])

      React.useEffect(() => { void refresh() }, [refresh])

      const running = state?.running
      React.useEffect(() => {
        const clock = setInterval(() => { void refresh() }, running ? 1500 : 6000)
        return () => clearInterval(clock)
      }, [refresh, running])

      React.useEffect(() => {
        if (running === undefined) return undefined
        const beat = setInterval(() => { setTick(value => value + 1) }, 1000)
        return () => clearInterval(beat)
      }, [running])

      React.useEffect(() => { stateRef.current = state }, [state])

      const draft = state?.draft ?? {
        prompt: '', sections: null, refs: [], ratio: '16:9', duration: 3, steps: 4, seed: 0, audio: 'generate',
      }
      const library = state?.library ?? []

      /** 手改过的段存在草稿里（draft.edited），刷新后不丢。定义必须排在 draft 之后。 */
      const handEdited = React.useMemo(
        () => new Set(Array.isArray(draft.edited) ? draft.edited : []),
        [draft.edited],
      )
      const byId = React.useMemo(() => new Map(library.map(item => [item.id, item])), [library])
      const refs = (draft.refs ?? []).map(id => byId.get(id)).filter(Boolean)

      /**
       * 两个 patch 同时飞，回来的顺序不一定和发出去的一样，晚到的会把新的盖掉。
       * 串行排队（保证服务端按顺序落），再比序号（保证界面只吃最新那份回包）。
       */
      const seqRef = React.useRef(0)
      const chainRef = React.useRef(Promise.resolve())

      const flush = React.useCallback(async () => {
        const patch = pending.current
        pending.current = null
        if (patch === null) return
        const mine = (seqRef.current += 1)
        const run = chainRef.current.then(async () => {
          try {
            const next = await call(`videoGen.draft?session=${encodeURIComponent(sessionId)}`, {
              method: 'POST', body: JSON.stringify(patch),
            })
            if (mine === seqRef.current) setState(next)
          } catch (cause) {
            setError(String(cause?.message ?? cause))
          }
        })
        chainRef.current = run.catch(() => {})
        await run
      }, [sessionId])

      /** 打字时只改本地、350ms 后合并成一次请求：每敲一个字就往返一次会丢字符。 */
      const queue = React.useCallback(patch => {
        pending.current = { ...(pending.current ?? {}), ...patch }
        setLocal(value => ({ ...(value ?? {}), ...patch }))
        if (timer.current !== null) clearTimeout(timer.current)
        timer.current = setTimeout(() => { timer.current = null; void flush() }, 350)
      }, [flush])

      const patchNow = React.useCallback(async patch => {
        if (timer.current !== null) { clearTimeout(timer.current); timer.current = null }
        pending.current = { ...(pending.current ?? {}), ...patch }
        await flush()
      }, [flush])

      /** 服务器的值变了（比如 agent 改了提示词），本地就不再抢。 */
      React.useEffect(() => {
        if (local === null || pending.current !== null || timer.current !== null) return
        if (local.prompt !== undefined && local.prompt !== draft.prompt) setLocal(null)
        if (local.sections !== undefined && local.sections !== draft.sections) setLocal(null)
      }, [draft.prompt, draft.sections, local])

      const prompt = local?.prompt ?? draft.prompt
      const sections = local?.sections ?? draft.sections

      const sectionText = id => String(sections?.[id] ?? '')
      const nameOf = id => (SECTIONS.find(([key]) => key === id) ?? [, id])[1]
      const filled = SECTIONS.filter(([id]) => sectionText(id).trim() !== '').length

      /** 第一次拿到草稿时才决定停在哪种形态：有六段就模板，否则自由撰写。 */
      React.useEffect(() => {
        if (composerInited.current || state === null) return
        composerInited.current = true
        setComposer(filled > 0 ? 'pro' : 'free')
      }, [state, filled])

      React.useEffect(() => {
        if (toast === null) return undefined
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => { setToast(null); toastTimer.current = null }, 8000)
        return () => { if (toastTimer.current !== null) clearTimeout(toastTimer.current) }
      }, [toast])


      /** 参数弹窗：点它自己以外的地方就收（input 也收，不然选完还挂着）。 */
      React.useEffect(() => {
        if (running !== undefined) setParamsOpen(false)
      }, [running])

      /** 自由撰写的框跟着内容长高；滚的是 .vt-cbody，不是框自己。 */
      React.useEffect(() => {
        const el = taRef.current
        if (el === null || composer !== 'free') return
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
      }, [prompt, composer, state])

      React.useEffect(() => {
        if (!paramsOpen) return undefined
        const onDown = event => {
          if (readwrapRef.current?.contains(event.target)) return
          setParamsOpen(false)
        }
        document.addEventListener('pointerdown', onDown, true)
        return () => document.removeEventListener('pointerdown', onDown, true)
      }, [paramsOpen])

      const showToast = (text, undo) => setToast({ text, undo })

      /** 清空提示词：只清这一个值，不动六段；8 秒内可撤销（撤销比确认管用）。 */
      const clearPrompt = () => {
        const before = String(prompt ?? '')
        if (before.trim() === '') return
        setLocal(null)
        void patchNow({ prompt: '' })
        showToast('已清空', () => { void patchNow({ prompt: before }); setToast(null) })
      }

      const generate = async () => {
        setError(null)
        setBusy(true)
        if (timer.current !== null) { clearTimeout(timer.current); timer.current = null }
        /** 点下去就地进进度态：等回包（哪怕只有 200ms）会先闪一帧空舞台。 */
        const optimistic = { id: 'optimistic', who: 'you', createdAt: Date.now(), progress: 0 }
        setState(prev => (prev === null ? prev : { ...prev, running: optimistic }))
        setParamsOpen(false)
        try {
          await flush()
          /* flush 的回包没有 running，会把它盖掉，这里再压一次 */
          setState(prev => (prev === null ? prev : { ...prev, running: prev.running ?? optimistic }))
          const payload = await call(`videoGen.generate?session=${encodeURIComponent(sessionId)}`, {
            method: 'POST', body: JSON.stringify({ mode: composer }),
          })
          setState(payload?.state ?? payload)
          setLocal(null)
          requestAnimationFrame(() => { stageBoxRef.current?.focus() })
        } catch (cause) {
          setState(prev => (prev === null ? prev : { ...prev, running: undefined }))
          setError(String(cause?.message ?? cause))
        } finally {
          setBusy(false)
        }
      }

      const act = async action => {
        setError(null)
        setBusy(true)
        try {
          await call('videoGen.server', { method: 'POST', body: JSON.stringify({ action }) })
        } catch (cause) {
          setError(String(cause?.message ?? cause))
        } finally {
          setBusy(false)
          void refresh()
        }
      }

      const onImportFile = event => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file == null) return
        if (file.size > 24 * 1024 * 1024) {
          setError(`「${file.name}」有 ${Math.round(file.size / 1048576)} MB，超过 24 MB。这么大的视频让我用 video_import 导入。`)
          return
        }
        setError(null)
        setImporting(true)
        const reader = new FileReader()
        reader.onerror = () => { setImporting(false); setError('读不了这个文件') }
        reader.onload = async () => {
          try {
            const next = await call(`videoGen.import?session=${encodeURIComponent(sessionId)}`, {
              method: 'POST', body: JSON.stringify({ dataUrl: String(reader.result), name: file.name }),
            })
            setState(next.state)
            const id = next.item?.id
            if (id !== undefined) {
              await patchNow({ refs: [...(draft.refs ?? []), id] })
              setCurrentId(id)
            }
          } catch (cause) {
            setError(`导入失败：${String(cause?.message ?? cause)}`)
          } finally {
            setImporting(false)
          }
        }
        reader.readAsDataURL(file)
      }

      const addRef = item => {
        if (refs.some(ref => ref.id === item.id)) return
        setLocal(null)
        void patchNow({ refs: [...(draft.refs ?? []), item.id] })
      }

      /** 移出一条素材：提示词和六段里的 @n 一起重排，给一次撤销。 */
      const renumber = (value, index) => String(value ?? '').replace(/@(\d+)/g, (whole, digits) => {
        const n = Number(digits)
        if (n === index + 1) return '\u0000'
        return n > index + 1 ? `@${n - 1}` : whole
      }).replace(/[ \t]*\u0000[ \t]*/g, match => (match.startsWith(' ') ? ' ' : ''))
        .replace(/[ \t]{2,}/g, ' ').trim()

      const dropRef = index => {
        const before = {
          refs: [...(draft.refs ?? [])],
          prompt: String(prompt ?? ''),
          sections: { ...(sections ?? {}) },
        }
        const next = [...before.refs]
        next.splice(index, 1)
        const promptNext = renumber(before.prompt, index)
        const secNext = {}
        for (const [id] of SECTIONS) {
          const raw = before.sections[id]
          if (raw === undefined) continue
          const value = renumber(raw, index)
          if (value !== '') secNext[id] = value
        }
        setLocal(null)
        void patchNow({ refs: next, prompt: promptNext, sections: secNext })
        showToast(`已移除 @${index + 1}，序号已重排`, () => {
          void patchNow(before)
          setToast(null)
        })
      }

      /** 库里挑一条：先把行内那个 @ 换成选区，再插 @n（insertToken 会用它替换选区）。 */
      const pickItem = item => {
        const key = fieldRef.current ?? 'prompt'
        const el = fieldEls.current[key]
        const anchor = atAnchor.current
        atAnchor.current = null
        if (anchor !== null && el != null && String(el.value ?? '')[anchor] === '@') {
          el.setSelectionRange(anchor, anchor + 1)
        }
        insertToken(ensureRef(item))
      }

      const closePick = () => { atAnchor.current = null; setPicking(false) }

      React.useEffect(() => {
        if (!picking && viewing === null && !paramsOpen) return undefined
        const onKey = event => {
          if (event.key === 'Escape') { closePick(); setViewing(null); setParamsOpen(false); return }
          if (!picking) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const max = Math.max(library.length - 1, 0)
            setPickIndex(i => {
              const n = i + (event.key === 'ArrowDown' ? 1 : -1)
              return n < 0 ? max : n > max ? 0 : n
            })
            return
          }
          if (event.key === 'Enter') {
            const item = library[pickIndex]
            if (item === undefined) return
            event.preventDefault()
            pickItem(item)
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [picking, viewing, paramsOpen, library, pickIndex, pickItem])

      const insertToken = n => {
        const target = fieldRef.current
        const key = target === null ? 'prompt' : target
        const [kind, id] = key.split(':')
        const el = fieldEls.current[key]
        const token = `@${n}`
        if (kind === 'prompt') {
          const value = String(prompt ?? '')
          const start = el?.selectionStart ?? value.length
          const end = el?.selectionEnd ?? start
          const next = value.slice(0, start) + token + ' ' + value.slice(end)
          queue({ prompt: next })
          setPicking(false)
          requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length + 1, start + token.length + 1) })
          return
        }
        const value = sectionText(id)
        const start = el?.selectionStart ?? value.length
        const end = el?.selectionEnd ?? start
        const next = value.slice(0, start) + token + ' ' + value.slice(end)
        queue({ sections: { ...(sections ?? {}), [id]: next } })
        setPicking(false)
        setOpen(value => ({ ...value, [id]: true }))
        requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + token.length + 1, start + token.length + 1) })
      }

      const ensureRef = item => {
        const at = refs.findIndex(ref => ref.id === item.id)
        if (at >= 0) return at + 1
        void patchNow({ refs: [...(draft.refs ?? []), item.id] })
        return (draft.refs ?? []).length + 1
      }

      const onPrompt = event => {
        const value = event.target.value
        queue({ prompt: value })
        if (picking) return
        const caret = event.target.selectionStart ?? value.length
        if (value[caret - 1] !== '@') return
        atAnchor.current = caret - 1
        setPickIndex(0)
        setPicking(true)
      }

      const onSection = (id, text) => {
        const next = { ...(sections ?? {}) }
        if (text.trim() === '') delete next[id]
        else next[id] = text
        queue({ sections: next })
      }

      const stripLabel = value => {
        let text = String(value ?? '').trim()
        for (let guard = 0; guard < 8; guard += 1) {
          const hit = SECTIONS.find(([, label]) => text.startsWith(`${label}：`))
          if (hit === undefined) break
          text = text.slice(hit[1].length + 1).trim()
        }
        return text
      }

      const joinSections = () => {
        const filledList = SECTIONS.filter(([id]) => String(sections?.[id] ?? '').trim() !== '')
        if (filledList.length === 1) return stripLabel(sections[filledList[0][0]])
        return filledList
          .map(([id, label]) => `${label}：${stripLabel(sections[id])}`)
          .join('\n\n')
      }

      const sectionCount = filled

      /** 手改一段：进编辑态时把 ✦ 意图行收掉（两个入口同时开着会打架）。 */
      const beginEdit = id => {
        setIntentFor(null)
        setEditing(id)
        setEditText(sectionText(id))
        setOpen(value => ({ ...value, [id]: true }))
      }
      /** 完成 / 失焦都走这里：六段全量提交（sections 是整体替换，只交一段会抹掉其余五段）。 */
      const finishEdit = id => {
        if (editing !== id) return
        const next = { ...(sections ?? {}) }
        const text = String(editText ?? '').trim()
        if (text === '') delete next[id]
        else next[id] = text
        setEditing(null)
        const marks = [...new Set([...handEdited, id])]
        setLocal(null)
        void patchNow({ sections: next, edited: marks })
      }

      React.useEffect(() => {
        const el = fieldEls.current.idea
        if (el == null) return
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
      }, [prompt, composer])

      React.useEffect(() => {
        if (editing === null) return
        const el = fieldEls.current[`edit:${editing}`]
        if (el == null) return
        el.style.height = 'auto'
        el.style.height = `${el.scrollHeight + 2}px`
      }, [editing, editText])

      /** 只改这一段：把中文要求交出去，轮询等它回填，回填后 8 秒可撤销。 */
      const submitIntent = async id => {
        if (working !== null) return
        const intent = intentText.trim()
        if (intent === '') return
        rewriteSnap.current = { before: { ...(sections ?? {}) }, intent }
        setIntentFor(null)
        setIntentText('')
        setWorking(id)
        setError(null)
        try {
          await call(`videoGen.rewrite?session=${encodeURIComponent(sessionId)}`, {
            method: 'POST', body: JSON.stringify({ field: id, intent }),
          })
        } catch (cause) {
          setWorking(null)
          setError(`交给 AI 失败：${String(cause?.message ?? cause)}`)
        }
      }

      React.useEffect(() => {
        if (working === null) return undefined
        const snap = rewriteSnap.current ?? { before: {}, intent: '' }
        const started = Date.now()
        const clock = setInterval(async () => {
          await refresh()
          const next = stateRef.current?.draft?.sections ?? {}
          const changed = String(next[working] ?? '') !== String(snap.before[working] ?? '')
          if (!changed && Date.now() - started < 90_000) return
          clearInterval(clock)
          setWorking(null)
          if (!changed) {
            setError('等了 90 秒还没回填；可以再点一次 ✦ 或者自己用 agent 改。')
            return
          }
          setLastIntent(value => ({ ...value, [working]: snap.intent }))
          void patchNow({ edited: [...handEdited].filter(name => name !== working) })
          showToast(`已重写 ${nameOf(working)}`, () => {
            void patchNow({ sections: snap.before })
            setToast(null)
          })
        }, 1500)
        return () => clearInterval(clock)
      }, [working, refresh, patchNow])

      const startRewrite = async () => {
        if (rewriting) return
        if (String(prompt ?? '').trim() === '') { setError('还没写想法，先写一句再交给 AI'); return }
        setError(null)
        setRewriting(true)
        try {
          await call(`videoGen.rewrite?session=${encodeURIComponent(sessionId)}`, { method: 'POST', body: '{}' })
        } catch (cause) {
          setRewriting(false)
          setError(`交给 AI 失败：${String(cause?.message ?? cause)}`)
          return
        }
        const started = Date.now()
        if (rewriteTimer.current !== null) clearInterval(rewriteTimer.current)
        rewriteTimer.current = setInterval(async () => {
          await refresh()
          const next = stateRef.current?.draft?.sections ?? null
          const done = next !== null && Object.keys(next).length > 0
          if (done || Date.now() - started > 120000) {
            clearInterval(rewriteTimer.current)
            rewriteTimer.current = null
            setRewriting(false)
            if (done) {
              setComposer('pro')
              setLocal(null)
            } else {
              setError('等了 2 分钟还没回填，AI 可能没在改；可以再点一次，或者自己填。')
            }
          }
        }, 1500)
      }

      React.useEffect(() => () => {
        if (rewriteTimer.current !== null) clearInterval(rewriteTimer.current)
        if (timer.current !== null) clearTimeout(timer.current)
        if (toastTimer.current !== null) clearTimeout(toastTimer.current)
      }, [])

      const hasSound = item => item.media === 'audio' || (item.media === 'video' && item.hasAudio === true)
      const soundCount = refs.filter(hasSound).length
      const canForce = soundCount === 1
      const forceBad = draft.audio === 'forced' && !canForce

      const ratioWord = draft.ratio === '9:16' ? '竖屏' : draft.ratio === '1:1' ? '方形'
        : draft.ratio === 'auto' ? '随素材' : '横屏'
      const audioWord = draft.audio === 'none' ? '静音' : draft.audio === 'forced' ? '素材原声' : '生成声音'
      const dialSummary = `${draft.duration} 秒 · ${draft.ratio} · ${draft.steps} 步 · ${audioWord}`

      const hasWrite = composer === 'pro' ? filled > 0 : String(prompt ?? '').trim() !== ''
      const canSend = hasWrite && !busy && running === undefined && !forceBad

      const notice = error ?? state?.notice?.text ?? null
      const server = state?.server ?? {}
      const sState = server.status ?? 'stopped'
      const own = server.own !== false
      const powerText = sState === 'ready'
        ? '停止服务'
        : sState === 'starting' ? '启动中'
          : sState === 'stopping' ? '停止中'
            : sState === 'error' ? '重试启动' : '启动服务'
      const powerDisabled = busy || sState === 'starting' || sState === 'stopping' || (sState === 'ready' && !own)

      /** 胶片条：同一镜的尝试，按时间升序；导入的东西不算版本。 */
      const versions = React.useMemo(
        () => library.filter(item => item.kind === 'generated').slice().reverse(),
        [library],
      )
      const stageItem = (currentId !== null ? byId.get(currentId) : null) ?? versions[versions.length - 1] ?? null
      /* 画框跟"要做成什么比例"走；片子本身的比例只用来判断要不要提示画框不一致 */
      const draftRatio = draft.ratio === '9:16' ? '9:16' : draft.ratio === '1:1' ? '1:1'
        : draft.ratio === '16:9' ? '16:9'
          : (stageItem !== null ? (ratioOf(stageItem.width, stageItem.height) ?? '16:9') : '16:9')
      const runParams = running?.params ?? {}
      const runRatio = ratioOf(runParams.width, runParams.height)
        ?? (runParams.ratio === '9:16' ? '9:16' : runParams.ratio === '1:1' ? '1:1' : '16:9')
      const stageRatio = running !== undefined ? runRatio : draftRatio
      const elapsed = running?.createdAt != null ? Math.round((Date.now() - running.createdAt) / 1000) : 0
      /** 草稿和某一版是不是同一份：没记录下来的字段（老条目）不参与比较，免得永远判脏 */
      const draftDiffers = item => {
        if (item === undefined || item === null) return false
        const params = item.params ?? {}
        const promptSame = String(draft.prompt ?? '').trim() === String(item.prompt ?? '').trim()
        /* 逐键按 trim 比：JSON.stringify 对键序和空白敏感，多一个换行就永远显示「未提交」。 */
        const sectionsSame = params.sections === undefined
          ? true
          : SECTIONS.every(([id]) => String((draft.sections ?? {})[id] ?? '').trim()
            === String((params.sections ?? {})[id] ?? '').trim())
        const refsSame = params.refs === undefined
          ? true
          : (draft.refs ?? []).join() === (params.refs ?? []).join()
        const paramsSame = ['duration', 'steps', 'ratio', 'audio']
          .every(key => params[key] === undefined || String(params[key]) === String(draft[key]))
        return !(promptSame && sectionsSame && refsSame && paramsSame)
      }
      /**
       * "未提交" = 有东西可交 且 和台上那一版不一致。
       * 只满足一半就不亮：没东西可交却写"未提交"，和灰掉的生成键自相矛盾。
       */
      const writable = composer === 'pro' ? filled > 0 : String(prompt ?? '').trim() !== ''
      const draftDirty = writable && (stageItem === null ? true : draftDiffers(stageItem))

      const takeRatio = stageItem === null ? null : ratioOf(stageItem.width, stageItem.height)
      const dimText = stageItem === null ? ''
        : takeRatio === stageRatio
          ? `${stageItem.width}×${stageItem.height} · ${(stageItem.seconds ?? 0).toFixed(2)}s`
          : `画框 ${stageRatio} · 当前成片 ${stageItem.width}×${stageItem.height}`

      /** 草稿比例一变，如果台上的片子和它不一致，就自动换一张同比例的（没有就保留，角标说明） */
      React.useEffect(() => {
        if (stageItem === null) return
        if (ratioOf(stageItem.width, stageItem.height) === draftRatio) return
        const match = versions.filter(item => ratioOf(item.width, item.height) === draftRatio)
        if (match.length === 0) return
        setCurrentId(match[match.length - 1].id)
      }, [draftRatio, stageItem, versions])

      const switchVersion = item => {
        setCurrentId(item.id)
        const params = item.params ?? {}
        setLocal(null)
        void patchNow({
          prompt: item.prompt ?? '',
          sections: params.sections ?? {},
          refs: params.refs ?? draft.refs ?? [],
          ratio: params.ratio ?? draft.ratio,
          duration: params.duration ?? draft.duration,
          steps: params.steps ?? draft.steps,
          audio: params.audio ?? draft.audio,
        })
      }

      const requiredOf = ([id, , need]) => need === 'always' || (need === 'refs' && refs.length > 0)
      const missing = SECTIONS.filter(([id, , need]) => requiredOf([id, '', need]) && sectionText(id).trim() === '')
      const wo = text => (String(text).trim().match(/[A-Za-z0-9<>_/@#.:-]+/g) ?? []).length
      const ch = text => String(text).replace(/\s/g, '').length

      const onKeyDown = event => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          if (canSend) void generate()
        }
      }

      /* 两个形态编辑的是同一个值（draft.prompt）：这里写什么，专业模式那块就是什么。 */
      const freeBody = h('textarea', {
        className: 'vt-ta', ref: node => { taRef.current = node; fieldEls.current.prompt = node },
        value: prompt,
        placeholder: '输入任意想法开始创作',
        onFocus: () => { fieldRef.current = 'prompt' },
        onChange: onPrompt, onKeyDown,
      })

      const proBody = h('div', { className: 'vt-procol' },
        h('div', { className: 'vt-idea' },
          h('textarea', {
            className: 'vt-ideata',
            ref: node => { fieldEls.current.prompt = node; fieldEls.current.idea = node },
            value: prompt,
            placeholder: '输入任意想法开始创作',
            onFocus: () => { fieldRef.current = 'prompt' },
            onChange: onPrompt,
            onKeyDown,
          }),
          h('div', { className: 'vt-idealine' },
            rewriting ? h('span', { className: 'vt-ideabusy' }, h('span', { className: 'vt-pulse' }), 'AI 正在生成…') : null,
            h('button', {
              type: 'button', className: 'vt-intentgo',
              disabled: String(prompt ?? '').trim() === '' || rewriting,
              onClick: () => { void startRewrite() },
            }, 'AI 填充'))),
        h('div', { className: 'vt-secs' },
          SECTIONS.map(([id, name, need]) => {
            const text = sectionText(id)
            const isOpen = open[id] === true
            const isMissing = requiredOf([id, name, need]) && text.trim() === ''
            const isWorking = working === id
            const isEditing = editing === id
            const body = isOpen
              ? h('div', { className: 'vt-secbody', key: 'b' },
                isWorking
                  ? h('div', { className: 'vt-working' },
                    h('span', { className: 'vt-pulse' }),
                    h('span', null, `正在重写 ${name}…`))
                  : null,
                isEditing
                  ? h('textarea', {
                    className: 'vt-secedit',
                    ref: node => { fieldEls.current[`edit:${id}`] = node },
                    value: editText,
                    placeholder: SECTION_HINTS[id] ?? '',
                    onChange: event => setEditText(event.target.value),
                    onBlur: () => finishEdit(id),
                    onKeyDown: event => {
                      if (event.key === 'Escape') { event.preventDefault(); finishEdit(id) }
                    },
                  })
                  : h('div', { className: 'vt-secread' }, text === '' ? '（空）' : text),
                lastIntent[id] === undefined
                  ? null
                  : h('p', { className: 'vt-req' }, `上次：${lastIntent[id]}`),
                intentFor === id
                  ? h('div', { className: 'vt-intent' },
                    h('span', { className: 'vt-intentlabel' },
                      text === '' ? '想写成什么？' : '想怎么改这一段？'),
                    h('input', {
                      className: 'vt-intentinput',
                      value: intentText,
                      autoFocus: true,
                      placeholder: '用中文说，比如：更冷一点，傍晚的感觉更重',
                      onChange: event => setIntentText(event.target.value),
                      onKeyDown: event => {
                        if (event.key === 'Enter') { event.preventDefault(); void submitIntent(id) }
                        if (event.key === 'Escape') setIntentFor(null)
                      },
                    }),
                    h('button', {
                      type: 'button', className: 'vt-intentgo',
                      disabled: intentText.trim() === '' || working !== null,
                      onClick: () => void submitIntent(id),
                    }, '改'))
                  : null)
              : null
            return h('div', {
              key: id, className: 'vt-sec',
              'data-open': isOpen ? '1' : '0',
              'data-missing': isMissing ? '1' : '0',
            },
            h('button', {
              type: 'button', className: 'vt-schead',
              onClick: () => setOpen(value => ({ ...value, [id]: !isOpen })),
            },
            h('span', { className: 'vt-key' }, id),
            h('span', { className: 'vt-name' }, name),
            handEdited.has(id) ? h('span', { className: 'vt-hand' }, '手改') : null,
            isMissing ? h('span', { className: 'vt-flag' }, '必填') : null,
            !isOpen ? h('span', { className: 'vt-prev' }, text.replace(/\s+/g, ' ').slice(0, 72) || '（空）') : null,
            h('span', {
              className: 'vt-wc',
              'data-warn': id === 'detailed_description' && (wo(text) < 350 || wo(text) > 500) ? '1' : '0',
            }, id === 'detailed_description' ? `${wo(text)} 词` : `${ch(text)} 字`),
            h('button', {
              type: 'button', className: 'vt-spark',
              title: `让 AI 改这一段（${name}）`,
              disabled: String(prompt ?? '').trim() === '',
              onClick: event => {
                event.stopPropagation()
                setEditing(null)
                setIntentFor(intentFor === id ? null : id)
                setIntentText('')
                setOpen(value => ({ ...value, [id]: true }))
              },
            }, '✦'),
            h('button', {
              type: 'button', className: 'vt-editact',
              title: isEditing ? '写回草稿' : '直接改这段英文',
              onClick: event => {
                event.stopPropagation()
                if (isEditing) finishEdit(id)
                else beginEdit(id)
              },
            }, isEditing ? '完成' : '编辑')),
            body)
          }),
          missing.length > 0 ? h('p', { className: 'vt-missing' }, `还差 ${missing.map(([, name]) => name).join('、')}`) : null))

      const hasText = String(prompt ?? '').trim() !== ''
      const mats = refs.length === 0 && !hasText ? null : h('div', { className: 'vt-mats' },
        refs.map((item, index) => h('button', {
          key: item.id, type: 'button', className: 'vt-th', title: '点开看大图',
          onClick: () => setViewing(item.id),
        },
        h(Thumb, { item, fallback: MEDIA_LABEL[item.media] ?? '?' }),
        h('button', {
          type: 'button', className: 'vt-x', 'aria-label': '移出素材',
          onClick: event => { event.stopPropagation(); dropRef(index) },
        }, '×'))),
        hasText
          ? h('button', {
            type: 'button', className: 'vt-clear', title: '清空这段话（8 秒内可撤销）',
            onClick: clearPrompt,
          }, '清空')
          : null)

      const dials = h('div', { className: 'vt-pop', 'data-open': paramsOpen ? '1' : '0' },
        h(Chips, {
          label: '时长', options: DURATIONS, value: draft.duration,
          onChange: id => void patchNow({ duration: id }),
          title: id => (id === 5 ? '124 帧，约是 3 秒的 1.9 倍' : '73 帧'),
        }),
        h(Chips, {
          label: '步数', options: STEPS, value: draft.steps,
          onChange: id => void patchNow({ steps: id }),
          title: id => (id === 8 ? '细节更多，时间约 ×1.75' : 'AnyFlow2 4 步基座，最快'),
        }),
        h(Chips, {
          label: '画幅', options: RATIOS, value: draft.ratio,
          onChange: id => void patchNow({ ratio: id }),
          title: id => (id === 'auto' ? '跟着素材走' : id === '9:16' ? '竖屏 736×1312' : id === '1:1' ? '方形 960×960' : '横屏 1312×736'),
        }),
        h(Chips, {
          label: '声音', options: AUDIO, value: draft.audio,
          onChange: id => void patchNow({ audio: id }),
          title: id => (id === 'generate' ? '由模型生成环境声与配乐'
            : id === 'none' ? '不带音轨'
              : canForce ? '复制素材那条的原音轨' : `需要素材里恰好一条带声音的视频或音频；现在 ${soundCount} 条`),
          isDisabled: id => id === 'forced' && !canForce,
        }))

      const power = h('button', {
        type: 'button', className: 'vt-power', 'data-s': sState,
        'data-em': sState === 'ready' ? '0' : '1',
        disabled: powerDisabled,
        title: sState === 'ready'
          ? (own ? '停掉 tela serve（正在渲染的片子会中断）' : '这个服务不是插件启动的，停不掉')
          : (server.error ?? server.url ?? ''),
        onClick: () => void act(sState === 'ready' ? 'stop' : 'start'),
      }, powerText)

      const headEl = h('div', { className: 'vt-head' },
        h('i', { className: 'vt-led', 'data-s': sState }),
        h('span', { className: 'vt-state' }, {
          ready: '就绪', starting: '启动中', stopping: '停止中', error: '异常', stopped: '已停止',
        }[sState] ?? '已停止'),
        h('span', { className: 'vt-engine', title: server.url ?? '' }, 'tela'),
        power)

      const stageEl = h('div', {
        className: 'vt-stage', 'data-ratio': stageRatio,
        'data-run': running !== undefined ? '1' : '0',
        ref: stageBoxRef, tabIndex: -1, role: 'status',
      },
      h('div', { className: 'vt-frame' },
        running !== undefined
          /* 出片期间画面就是进度：不画横条（引擎的进度在时间上不均匀），不给 ETA */
          ? h('div', { className: 'vt-progress' },
            h('div', { className: 'vt-pct' },
              h('span', null, String(Math.round(running.progress ?? 0))),
              h('i', null, '%')),
            h('div', { className: 'vt-wait' }, `已等 ${elapsed} 秒`))
          : stageItem === null
            ? h('div', { className: 'vt-empty' },
              h('p', { className: 'vt-lead' }, '还没有片子。写一句，出第一镜。'),
              h('div', { className: 'vt-starts' }, STARTERS.map(text => h('button', {
                key: text, type: 'button', className: 'vt-start',
                onClick: () => {
                  queue({ prompt: text })
                  setComposer('free')
                  requestAnimationFrame(() => { taRef.current?.focus() })
                },
              }, text))))
            : h(StageMedia, { key: stageItem.id, item: stageItem }),
        null))

      const control = h('div', { className: 'vt-control' },
        h('div', { className: 'vt-ctladd' },
          h('button', {
            type: 'button', className: 'vt-add', disabled: importing,
            title: '导入图片 / 视频 / 音频（24 MB 以内）',
            onClick: () => fileRef.current?.click(),
          }, importing ? '…' : '＋'),
          h('button', {
            type: 'button', className: 'vt-at', title: '从库里挑素材，插到光标处',
            onClick: () => setPicking(true),
          }, '@'),
          h('span', { className: 'vt-ctlsep' }),
          h('button', {
            type: 'button', className: 'vt-modeswitch',
            onClick: () => setComposer(composer === 'pro' ? 'free' : 'pro'),
          }, composer === 'pro' ? '返回' : '专业模式')),
        h('div', { className: 'vt-ctlreadwrap', ref: readwrapRef },
          h('button', {
            type: 'button', className: 'vt-ctlread',
            disabled: running !== undefined,
            title: running !== undefined
              ? '出片中，参数锁在正在跑的这一版；跑完再改'
              : '改时长 / 步数 / 画幅 / 声音',
            onClick: () => setParamsOpen(value => !value),
          }, dialSummary, h('i', null, '▾')),
          dials),
        h('div', { className: 'vt-ctlgo' },
          draftDirty ? h('span', { className: 'vt-unsub' }, '未提交') : null,
          h('button', {
          type: 'button', className: 'vt-go',
          disabled: !canSend,
          title: running !== undefined ? '出片：上一镜还在跑，等它出完'
            : forceBad ? '出片：先把声音那一行收拾好'
              : canSend ? `出片（${ENTER}）` : '出片：先写点东西',
          onClick: () => void generate(),
          }, running !== undefined ? '出片中' : '生成')))

      const composeEl = h('div', { className: 'vt-compose' },
        h('div', { className: 'vt-writepad' },
          h('div', { className: 'vt-cbody' }, composer === 'pro' ? proBody : freeBody)),
        mats,
        control)

      const stripEl = h('div', { className: 'vt-strip' },
        h('div', { className: 'vt-cells' },
          versions.map((item, index) => h('button', {
            key: item.id, type: 'button', className: 'vt-cell',
            'data-on': stageItem?.id === item.id ? '1' : '0',
            title: '看这一版（不会动正在写的内容）',
            onClick: () => setViewing(item.id),
          },
          h(Thumb, { item, fallback: '?' }),
          h('span', { className: 'vt-dur' }, `${(item.seconds ?? 0).toFixed(2)}s`))),
          running === undefined ? null : h('div', { className: 'vt-glass' },
            h('div', { className: 'vt-p' }, h('span', { className: 'vt-pulse' }), h('span', null, '在跑')),
            h('div', { className: 'vt-s' }, `${elapsed} 秒`))))

      const viewItem = viewing !== null ? byId.get(viewing) : undefined
      const zoomEl = viewItem !== undefined
        ? h('div', {
          className: 'vt-veil',
          onClick: event => { if (event.target === event.currentTarget) setViewing(null) },
        },
        h('div', { className: 'vt-zoom' },
          h(ZoomMedia, { item: viewItem }),
          h('div', { className: 'vt-vinfo' },
            h('p', {
              className: 'vt-vprompt',
              title: String(viewItem.prompt ?? ''),
            }, String(viewItem.prompt ?? '').trim() === '' ? '（这一版没存提示词）' : viewItem.prompt),
            draftDiffers(viewItem)
              ? h('p', { className: 'vt-vwarn' }, '当前草稿有未提交的改动，继续编辑会替换它')
              : null,
            h('div', { className: 'vt-vacts' },
              h('button', {
                type: 'button', className: 'vt-teact', 'data-main': '1',
                onClick: () => { switchVersion(viewItem); setViewing(null) },
              }, '继续编辑'),
              h('button', {
                type: 'button', className: 'vt-teact',
                onClick: () => setViewing(null),
              }, '关闭'))),
          h('button', { type: 'button', className: 'vt-zx', onClick: () => setViewing(null) }, '×')))
        : null

      const pickerEl = picking
        ? h('div', {
          className: 'vt-veil',
          onClick: event => { if (event.target === event.currentTarget) closePick() },
        },
        h('div', { className: 'vt-picker' },
          h('div', { className: 'vt-phead' },
            h('span', { className: 'vt-ptitle' }, '从库里挑'),
            h('span', { className: 'vt-pcount' }, `${library.length} 条 · 插到光标处`)),
          h('div', { className: 'vt-pgrid' }, library.map((item, index) => h('button', {
            key: item.id, type: 'button', className: 'vt-pitem',
            'data-in': refs.some(ref => ref.id === item.id) ? '1' : '0',
            'data-on': index === pickIndex ? '1' : '0',
            onMouseEnter: () => setPickIndex(index),
            onClick: () => pickItem(item),
          },
          h(Thumb, { item, fallback: '?' }),
          h('span', null, item.media === 'video'
            ? `${item.width}×${item.height} · ${(item.seconds ?? 0).toFixed(2)}s`
            : `${item.width}×${item.height}`))))))
        : null

      const toastEl = toast === null
        ? null
        : h('div', { className: 'vt-toast' },
          h('span', null, toast.text),
          toast.undo === undefined ? null : h('button', { type: 'button', onClick: toast.undo }, '撤销'))

      const bodyEl = h('div', { className: 'vt-body' },
        notice !== null ? h('p', { className: 'vt-err', role: 'status' }, notice) : null,
        h('div', { className: 'vt-main' }, stageEl, composeEl, stripEl))

      return h('div', { className: 'vt-host', ref: rootRef },
        h('style', null, CSS),
        h('input', {
          ref: fileRef, type: 'file', style: { display: 'none' },
          accept: 'image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,audio/wav,audio/mpeg,audio/flac,audio/ogg',
          onChange: onImportFile,
        }),
        h('div', { className: 'vt-panel' }, headEl, bodyEl),
        zoomEl,
        pickerEl,
        toastEl)
    }

    return {
      inject: ['slots', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID, kind: TAB_KIND, title: () => '视频生成',
          guide: [{ id: 'video-gen', order: 130, title: () => '视频生成' }],
        }), 'video-gen: tab type')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab', key: TAB_ID }, Workbench,
        )), 'video-gen: tab body')

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: TAB_ID },
          () => h('span', { style: { paddingInlineEnd: '22px' } }, '视频生成'),
        )), 'video-gen: tab title')

        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
          { name: 'conversation.session.header.actions', id: 'video-gen.open', order: 130 },
          () => h('button', {
            type: 'button', title: '视频生成',
            style: {
              border: '1px solid rgba(127,127,127,.3)', background: 'transparent', color: 'inherit',
              borderRadius: 6, padding: '3px 8px', font: 'inherit', cursor: 'pointer',
            },
            onClick: () => ctx.sidebarRight.openTab(TAB_KIND),
          }, '视频生成'),
        )), 'video-gen: opener')
      },
    }
  },
})
