import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DURATIONS, RATIOS, SECTIONS, buildPrompt, coerceParam, detectAt, dropRef, forceAudioProblem,
  framesOf, mediaKindOf, mimeOf, renumber, sizeOf, translateRefs,
} from '../lib/pure.js'

test('duration maps to a 17k+5 frame count at 24 fps', () => {
  assert.equal(framesOf(3), 73)
  assert.equal(framesOf(5), 124)
  assert.equal(framesOf('3'), 73)
  // 未知时长回落到最短一档，而不是 NaN
  assert.equal(framesOf(99), 73)
  for (const { frames } of DURATIONS) assert.equal((frames - 5) % 17, 0)
})

test('ratio presets stay inside 0.92 MP and on the 32 px grid', () => {
  for (const { id, width, height } of RATIOS) {
    const box = sizeOf(id)
    assert.deepEqual(box, { width, height })
    assert.equal(width % 32, 0, `${id} width`)
    assert.equal(height % 32, 0, `${id} height`)
    assert.ok(Math.abs((width * height) / 921_600 - 1) < 0.1, `${id} off 0.92 MP`)
  }
  assert.equal(sizeOf('auto'), null)
  assert.equal(sizeOf('nonsense'), null)
})

test('@n becomes a typed placeholder numbered per kind', () => {
  assert.equal(
    translateRefs('换掉 @1 的衣服，镜头跟住 @2，声音用 @3', ['image', 'video', 'audio']),
    '换掉 <Picture 1> 的衣服，镜头跟住 <Video 1>，声音用 <Audio 1>',
  )
  // 同类要接着编号
  assert.equal(
    translateRefs('@1 和 @2', ['image', 'image']),
    '<Picture 1> 和 <Picture 2>',
  )
  // 越界的 @ 原样保留：让引擎报错，别悄悄吞掉
  assert.equal(translateRefs('@7', ['image']), '@7')
  assert.equal(translateRefs('no refs', []), 'no refs')
})

test('six sections beat the free-form prompt', () => {
  const draft = {
    prompt: '一句话',
    sections: { summary: '一句话概要', detailed_description: '镜头描述', non_diegetic_music: '' },
  }
  const text = buildPrompt(draft)
  assert.ok(text.startsWith('summary:\n一句话概要'))
  assert.ok(text.includes('detailed_description:\n镜头描述'))
  // 空段不输出
  assert.ok(!text.includes('non_diegetic_music'))
  // 没有段落就退回自由文本
  assert.equal(buildPrompt({ prompt: ' 一句话 ', sections: null }), '一句话')
  assert.equal(buildPrompt({ prompt: 'x', sections: {} }), 'x')
})

test('mode 决定交哪一份，不靠"有六段就用六段"猜', () => {
  const draft = {
    prompt: '新写的一句话',
    sections: { summary: '旧概要', detailed_description: '旧镜头' },
  }
  // 默认形态：只交 prompt。以前这里是六段，于是新写的话被旧六段顶掉，还不报错。
  assert.equal(buildPrompt(draft, 'free'), '新写的一句话')
  // 专业形态：只交六段，顺序按官方键序
  assert.equal(buildPrompt(draft, 'pro'), 'summary:\n旧概要\n\ndetailed_description:\n旧镜头')
  // 专业形态但什么都没有 → 空串，让 start() 报一句人话
  assert.equal(buildPrompt({ prompt: '只写了想法', sections: null }, 'pro'), '')
  // 不传 mode 时保持老行为（agent 的工具调用、view() 的展示）
  assert.ok(buildPrompt(draft).startsWith('summary:\n旧概要'))
})

test('section order matches the official guide', () => {
  assert.deepEqual(SECTIONS.map(item => item.id), [
    'subject_definitions', 'summary', 'retention_analysis',
    'detailed_description', 'overall_soundscape', 'non_diegetic_music',
  ])
})

test('coerceParam refuses garbage instead of storing it', () => {
  assert.equal(coerceParam('duration', 5), 5)
  assert.equal(coerceParam('steps', '8'), 8)
  assert.equal(coerceParam('seed', -1), -1)
  assert.equal(coerceParam('audio', 'forced'), 'forced')
  assert.equal(coerceParam('ratio', 'auto'), 'auto')
  assert.throws(() => coerceParam('duration', 4))
  assert.throws(() => coerceParam('steps', 6))
  assert.throws(() => coerceParam('seed', -2))
  assert.throws(() => coerceParam('seed', 1.5))
  assert.throws(() => coerceParam('audio', 'loud'))
  assert.throws(() => coerceParam('ratio', '4:3'))
  assert.throws(() => coerceParam('batch', 1))
})

test('@ detection works right after CJK and punctuation', () => {
  assert.equal(detectAt('一只黑猫@', 5)?.start, 4)
  assert.equal(detectAt('一只黑猫 @1', 7)?.start, 5)
  assert.equal(detectAt('@', 1)?.start, 0)
  assert.equal(detectAt('mail a@b', 8), null)
  assert.equal(detectAt('一只猫在跑', 5), null)
})

test('removing a material renumbers the remaining tokens', () => {
  assert.equal(renumber('一只黑猫 @1 站在 @2 旁边', 0), '一只黑猫 站在 @1 旁边')
  assert.equal(renumber('@1 and @2', 1), '@1 and')
  assert.equal(renumber('@2 和 @3', 0), '@1 和 @2')
  assert.equal(renumber('没有 token', 0), '没有 token')
})

test('dropping a token does not leave double spaces', () => {
  assert.equal(dropRef('一只猫 @1 在跑', 1), '一只猫 在跑')
  assert.equal(dropRef('@1 在跑', 1), '在跑')
})

test('media sniffing decides the material kind', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(mimeOf(png), 'image/png')
  assert.equal(mediaKindOf(png, 'png'), 'image')
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  assert.equal(mimeOf(jpeg), 'image/jpeg')
  const mp4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0])
  assert.equal(mediaKindOf(mp4, 'mp4'), 'video')
  assert.equal(mediaKindOf(Buffer.alloc(4), 'wav'), 'audio')
  // 扩展名不认识时靠魔数
  assert.equal(mediaKindOf(mp4, 'bin'), 'video')
})

test('原声只在「恰好一条带声音」时可用', () => {
  const image = { media: 'image' }
  const silent = { media: 'video', hasAudio: false }
  const loud = { media: 'video', hasAudio: true }
  const track = { media: 'audio' }

  assert.equal(forceAudioProblem([]), '素材行是空的')
  assert.equal(forceAudioProblem(undefined), '素材行是空的')
  assert.match(forceAudioProblem([image]), /没有带声音/)
  assert.match(forceAudioProblem([silent]), /没有带声音/)
  assert.equal(forceAudioProblem([loud]), null)
  assert.equal(forceAudioProblem([track]), null)
  // 图片不参与计数：一张图 + 一条带声视频，仍然只有一条音轨可抄
  assert.equal(forceAudioProblem([image, loud]), null)
  assert.match(forceAudioProblem([loud, track]), /2 条带声音/)
  // 一条带声 + 一条静音视频：仍然只有一条音轨可抄，不拦
  assert.equal(forceAudioProblem([loud, silent]), null)
})
