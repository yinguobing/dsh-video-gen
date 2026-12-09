/**
 * 客户端半边的无浏览器自检：把 bundle 挂到假 ctx 上，注册出来的面板组件
 * 用 react-dom/server 真渲染一遍。能抓语法错、运行时错、hook 顺序错，
 * 抓不到的只有「长得不好看」。
 *
 *   node tools/render-check.mjs
 */
import { createRequire } from 'node:module'

/**
 * React 不在任何可解析的位置（宿主的 web 前端是打包好的），
 * 所以需要一份临时的：npm i --prefix /tmp/reactprobe react react-dom
 * 找不到就跳过，不让自检本身变成负担。
 */
const REACT_ROOT = process.env.REACT_ROOT ?? '/tmp/reactprobe/node_modules/'
let React
let ReactDOMServer
try {
  const localRequire = createRequire(REACT_ROOT)
  React = localRequire('react')
  ReactDOMServer = localRequire('react-dom/server')
} catch {
  console.log('skip: react not installed at', REACT_ROOT)
  process.exit(0)
}

const registrations = []
const tabs = []
let bundle

const load = spec => { bundle = spec }

globalThis.window = { __ModuleLoader__: { load } }
globalThis.fetch = async () => { throw new Error('offline: no fetch during render') }

const requireStub = id => {
  if (id === 'react') return React
  throw new Error(`unexpected require('${id}')`)
}

await import('../client.js')
if (bundle === undefined) throw new Error('client bundle did not call __ModuleLoader__.load')
if (bundle.id !== '@yinguobing/dsh-video-gen') throw new Error(`unexpected bundle id ${bundle.id}`)

const module = bundle.factory(requireStub)

const ctx = {
  effect: fn => fn(),
  sidebarRight: { openTab: () => {} },
  sidebarRightTabs: { register: spec => tabs.push(spec) },
  slots: {
    inject: (name, fn) => fn(),
    register: (spec, component) => {
      registrations.push({ name: spec.name, key: spec.key, id: spec.id, component })
      return component
    },
  },
}

module.apply(ctx)
console.log('tabs:', tabs.map(tab => tab.id).join(' '))
console.log('slots:', registrations.map(entry => entry.name).join(' '))

const pane = registrations.find(entry => entry.name === 'sidebar.right.pane.tab')
if (pane === undefined) throw new Error('pane component not registered')

const html = ReactDOMServer.renderToStaticMarkup(React.createElement(pane.component, { sessionId: 'render-check' }))
console.log('rendered bytes:', html.length)
// <style> 必须真的被渲染出来：CSS 写了却没挂到 DOM 上，界面会静悄悄退回浏览器默认样式
if (!html.includes('<style>') || !html.includes('--vt-paper')) throw new Error('panel renders without its stylesheet')
const marks = ['vt-host', 'vt-head', 'vt-go', 'vt-body', 'vt-stage', '出片', '时长', '步数', '画幅', '声音']
for (const mark of marks) {
  if (!html.includes(mark)) throw new Error(`render is missing "${mark}"`)
}
console.log('ok:', marks.join(' '))
