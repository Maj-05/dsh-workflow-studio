import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import vm from 'node:vm'

const root = resolve(process.argv[2])
const manifest = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'))
await access(resolve(root, manifest.dsh.bundle.patch))
const hostEntry = await import(pathToFileURL(resolve(root, manifest.exports['.'])).href)
assert.equal(typeof hostEntry.apply, 'function')

const registered = new Map()
let factory
let savedFlow
const sandbox = {
  window: { __ModuleLoader__: { load(module) { factory = module.factory } } },
  localStorage: { getItem: key => key === 'ws.flow' && savedFlow ? JSON.stringify(savedFlow) : null },
}
const React = {
  createElement: (tag, props, ...children) => ({ tag, props, children }),
  useEffect() {},
  useMemo: calculate => calculate(),
  useRef: current => ({ current }),
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
}
const clientPath = resolve(root, manifest.exports['./client'])
vm.runInNewContext(await readFile(clientPath, 'utf8'), sandbox, { filename: clientPath })
assert.equal(typeof factory, 'function')
factory(name => {
  assert.equal(name, 'react')
  return React
}).apply({
  effect() {},
  locale: { bind: () => key => key },
  slots: {
    inject(_name, mount) { mount() },
    register(slot, component) { registered.set(slot.name, component) },
  },
})

function scriptFrom(node) {
  if (node?.tag === 'pre' && typeof node.children[0] === 'string') return node.children[0]
  for (const child of Array.isArray(node) ? node : node?.children || []) {
    const script = scriptFrom(child)
    if (script) return script
  }
}

const panel = registered.get('main')
assert.equal(typeof panel, 'function', 'the packaged client should register a main panel')
assert.match(scriptFrom(panel()) || '', /await agent\(/, 'the default panel should render a compiled script')

savedFlow = {
  name: 'bundle smoke test',
  nodes: [
    { id: 'batch', type: 'parallel' },
    { id: 'first', type: 'agent', prompt: 'alpha' },
    { id: 'second', type: 'agent', prompt: 'beta' },
  ],
  edges: [{ from: 'batch', to: 'first' }, { from: 'batch', to: 'second' }],
}
const script = scriptFrom(panel())
assert.match(script || '', /await parallel\(/)
const calls = []
const AsyncFunction = (async () => {}).constructor
await new AsyncFunction('agent', 'parallel', script)(
  async prompt => { calls.push(prompt) },
  tasks => Promise.all(tasks.map(run => run())),
)
assert.deepEqual(calls.sort(), ['alpha', 'beta'])
console.log('Packed panel opened and each parallel child ran exactly once.')

for (const value of [false, 0, '', null]) {
  savedFlow = { name: 'return value', nodes: [{ id: 'ret', type: 'return', value }], edges: [] }
  const source = scriptFrom(panel())
  assert.equal(await new AsyncFunction(source)(), value)
}

// Exercise the file input registered by the actual client, without running imports.
function findInput(node) {
  if (node?.props?.type === 'file') return node.props.onChange
  for (const child of Array.isArray(node) ? node : node?.children || []) {
    const found = findInput(child)
    if (found) return found
  }
}
let confirms = 0
sandbox.window.confirm = () => { confirms++; return false }
const upload = findInput(panel())
const file = async data => upload({ target: {
  files: [{ text: async () => JSON.stringify(data) }], isConnected: true,
} })
const edge = { from: 'a', to: 'b' }
const flow = { name: 'sample', nodes: [{ id: 'a', type: 'log' }, { id: 'b', type: 'return' }], edges: [edge] }
for (const patch of [
  { version: 2 }, { nodes: [null] }, { nodes: Array(2).fill(flow.nodes[0]), edges: [] },
  { edges: [edge, edge] }, { edges: [{ from: 'x', to: 'a' }] },
  { edges: [edge, { from: 'b', to: 'a' }] },
]) {
  await file({ ...flow, ...patch })
  assert.equal(confirms, 0)
}
await file(flow)
await file({ version: 1, ...flow })
assert.equal(confirms, 2)

// Re-render the packaged panel with persistent hooks. Keep effects disabled
// so these synthetic edits cannot touch browser storage.
const slots = []
let cursor
React.useState = initial => {
  const i = cursor++
  if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
  return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
}
React.useRef = current => React.useState({ current })[0]
function render() {
  cursor = 0
  return panel()
}
function findButton(node, label) {
  if (node?.tag === 'button' && node.children[0] === label) return node.props
  for (const child of Array.isArray(node) ? node : node?.children || []) {
    const match = findButton(child, label)
    if (match) return match
  }
}
const button = label => findButton(render(), label)
function click(label) {
  const action = button(label)
  assert.ok(action && !action.disabled, label)
  action.onClick()
}
savedFlow = flow
assert.ok(button('撤销').disabled)
click('删除此节点')
assert.doesNotMatch(scriptFrom(render()), /log\("a"\)/)
click('撤销')
assert.match(scriptFrom(render()), /log\("a"\)/)
click('重做')
click('撤销')
click('删除此节点')
assert.ok(button('重做').disabled)
await findInput(render())({ target: { files: [{ text: async () => JSON.stringify(flow) }], isConnected: true } })
assert.ok(!button('撤销').disabled)
sandbox.window.confirm = () => true
await findInput(render())({ target: { files: [{ text: async () => JSON.stringify(flow) }], isConnected: true } })
assert.ok(button('撤销').disabled && button('重做').disabled)
for (let i = 0; i < 26; i++) {
  click('日志')
  click('删除此节点')
}
for (let i = 0; i < 50; i++) click('撤销')
assert.ok(button('撤销').disabled)
console.log('Panel undo, redo, import boundary and 50-step limit passed.')

// A legacy draft with a Return edge stays editable. Selecting the diagnostic
// must leave the graph and the empty undo stack intact.
slots.length = 0
savedFlow = { ...flow, edges: [{ from: 'b', to: 'a' }] }
click('选中 b · return')
assert.ok(button('撤销').disabled)
assert.ok(button('复制脚本').disabled)
click('删除此节点')
assert.match(scriptFrom(render()), /log\("a"\)/)
assert.ok(!button('复制脚本').disabled)
click('撤销')
assert.ok(button('选中 b · return'))
console.log('Diagnostic selection and undo passed.')
