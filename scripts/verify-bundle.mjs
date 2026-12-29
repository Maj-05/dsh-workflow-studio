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
