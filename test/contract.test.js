/**
 * 契约测试：界面写的和服务端写的必须对得上。
 *
 * 生图插件的经验——这类 bug 最多（CSS 用 aria-selected、JSX 给 data-on；
 * 路由名两边各写一遍却没人核对），而且跑得比人眼快得多。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { renumber as pureRenumber } from '../lib/pure.js'

const DIR = dirname(fileURLToPath(import.meta.url))
const HOST = readFileSync(join(DIR, '..', 'index.js'), 'utf8')
const CLIENT = readFileSync(join(DIR, '..', 'client.js'), 'utf8')

const uniq = list => [...new Set(list)]

// 路由可能挂在 ctx 上（route）也可能挂在注入出来的 scope 上（routeOn），两种都要认
const hostRoutes = uniq([...HOST.matchAll(/(?:route\(|routeOn\([^,]+,\s*)'\/api\/videoGen\.([A-Za-z]+)'/g)].map(m => m[1]))
const clientRoutes = uniq([...CLIENT.matchAll(/videoGen\.([A-Za-z]+)/g)].map(m => m[1]))

test('面板调用的每个路由都在宿主注册了', () => {
  for (const name of clientRoutes) {
    assert.ok(hostRoutes.includes(name), `client calls videoGen.${name} but host has no such route`)
  }
})

test('宿主注册的每个路由都有人用（没有死路由）', () => {
  for (const name of hostRoutes) {
    assert.ok(clientRoutes.includes(name), `host exposes videoGen.${name} but the panel never calls it`)
  }
})

test('CSS 里用到的 data-* 属性，JSX 里真的发出去了', () => {
  const css = CLIENT.slice(CLIENT.indexOf('const CSS = `'), CLIENT.indexOf('function Chips'))
  const inCss = uniq([...css.matchAll(/\[(data-[a-z-]+)=/g)].map(m => m[1]))
  const inJsx = uniq([...CLIENT.matchAll(/'(data-[a-z-]+)':/g)].map(m => m[1]))
  assert.ok(inCss.length > 0, 'no data-* selectors found — did the CSS move?')
  for (const name of inCss) {
    assert.ok(inJsx.includes(name), `CSS styles [${name}] but no element sets it`)
  }
})

test('JSX 里的每个 vt- 类都有样式', () => {
  const css = CLIENT.slice(CLIENT.indexOf('const CSS = `'), CLIENT.indexOf('function Chips'))
  const styled = new Set([...css.matchAll(/\.(vt-[a-z-]+)/g)].map(m => m[1]))
  const used = uniq([...CLIENT.matchAll(/className: '([^']+)'/g)]
    .flatMap(m => m[1].split(/\s+/))
    .filter(name => name.startsWith('vt-')))
  assert.ok(used.length > 5, 'class scan found almost nothing — did the markup change shape?')
  for (const name of used) {
    assert.ok(styled.has(name), `.${name} is rendered but has no rule`)
  }
})

test('光标可点的东西都给了 pointer（有样式没行为的反面）', () => {
  const css = CLIENT.slice(CLIENT.indexOf('const CSS = `'), CLIENT.indexOf('function Chips'))
  for (const block of css.split('}')) {
    if (!block.includes('cursor:pointer')) continue
    const selector = block.split('{')[0].trim()
    const names = [...selector.matchAll(/\.(vt-[a-z-]+)/g)].map(m => m[1])
    if (names.length === 0) continue
    // 类名靠前缀包含会骗人（.vt-cell ⊂ .vt-cellwrap），用词边界比
    for (const name of names) {
      const pattern = new RegExp(`className: '[^']*${name}(?![a-z-])`)
      assert.ok(pattern.test(CLIENT), `.${name} has cursor:pointer but is never rendered`)
    }
  }
})

test('样式表真的挂到了 DOM 上', () => {
  // CSS 写了却没渲染 = 界面静悄悄退回浏览器默认样式。这个 bug 已经出过一次。
  assert.ok(/h\('style', null, CSS\)/.test(CLIENT), 'the CSS string is defined but never rendered')
})

test('工具返回的结构不许带 null（output.schema 会拒）', () => {
  // 可选字段必须省略，不能写成 null。这条只查最容易被写成 null 的两处。
  const valueBlocks = HOST.slice(HOST.indexOf('const value = {'), HOST.indexOf('return value'))
  assert.ok(!/:\s*null/.test(valueBlocks), 'tool result builds a null field; omit it instead')
})

test('客户端那份 renumber 与 lib/pure.js 行为一致', () => {
  // 客户端 bundle 不能 import，所以这段逻辑在两边各有一份。
  // 只改一边就会让「界面上的 @n」和「提交给引擎的 @n」对不上——
  // 这种错在界面上看不出来，只能靠这条测试盯着。
  const from = CLIENT.indexOf('const renumber = ')
  const to = CLIENT.indexOf('const dropRef = ')
  assert.ok(from > 0 && to > from, 'client no longer defines renumber before dropRef; update this test')
  const source = CLIENT.slice(from, to)
  const clientRenumber = new Function(`${source}\nreturn renumber`)()
  const cases = [
    ['一只黑猫 @1 站在 @2 旁边', 0],
    ['@1 and @2', 1],
    ['@2 和 @3', 0],
    ['没有 token', 0],
    ['@1 @2 @3', 2],
    ['', 0],
  ]
  for (const [text, index] of cases) {
    assert.equal(clientRenumber(text, index), pureRenumber(text, index), `diverged on ${JSON.stringify(text)} index ${index}`)
  }
})

test('六段↔一句话 的互转是幂等的（不能越切越多前缀）', () => {
  const from = CLIENT.indexOf('const stripLabel = ')
  const to = CLIENT.indexOf('const joinSections = ')
  assert.ok(from > 0 && to > from, 'stripLabel moved; update this test')
  const source = CLIENT.slice(from, to)
  const labels = ['主体定义', '概要', '保真要求', '镜头描述', '环境声', '配乐']
  const stripLabel = new Function('SECTIONS', `${source}\nreturn stripLabel`)(labels.map((label, i) => [`s${i}`, label]))
  assert.equal(stripLabel('概要：一句话'), '一句话')
  // 历史污染：连环前缀要一次剥干净
  assert.equal(stripLabel('概要：概要：概要：几句话'), '几句话')
  assert.equal(stripLabel('镜头描述：概要：混着'), '混着')
  assert.equal(stripLabel('没有前缀'), '没有前缀')
  assert.equal(stripLabel(''), '')
})

test('单段转回一句话时不带段名前缀（引擎不认中文段名）', () => {
  const from = CLIENT.indexOf('const joinSections = ')
  const to = CLIENT.indexOf('const sectionCount = ')
  assert.ok(from > 0 && to > from, 'joinSections moved; update this test')
  const labels = ['主体定义', '概要', '保真要求', '镜头描述', '环境声', '配乐']
  const SECTIONS = labels.map((label, i) => [`s${i}`, label])
  const make = sections => {
    // 把真实的 joinSections 源码接到测试提供的 stripLabel / SECTIONS / sections 上
    const source = CLIENT.slice(CLIENT.indexOf('const stripLabel = '), to)
    const factory = new Function('SECTIONS', 'sections', `${source}\nreturn joinSections()`)
    return factory(SECTIONS, sections)
  }
  // 用真实的 stripLabel 需要它也在 slice 里；这里 slice 已包含
  assert.equal(make({ s1: '一句话' }), '一句话')
  assert.equal(make({ s1: '概要：一句话' }), '一句话')
  assert.equal(make({ s1: '概要', s3: '镜头' }), '概要：概要\n\n镜头描述：镜头')
})
