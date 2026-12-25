import test from 'node:test'
import assert from 'node:assert/strict'
import { compile } from '../src/compiler.js'

test('线性 pipeline 编译为 agent 调用', () => {
  const r = compile({
    name: 'review',
    nodes: [
      { id: 'a', type: 'agent', prompt: '审查 A 文件' },
      { id: 'b', type: 'agent', prompt: '审查 B 文件' },
      { id: 'ret', type: 'return', value: { ok: true } },
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'ret' }],
  })
  assert.equal(r.ok, true)
  assert.match(r.script, /await agent\("审查 A 文件"\)/)
  assert.match(r.script, /await agent\("审查 B 文件"\)/)
  assert.match(r.script, /return \{.*ok.*true/)
})

test('parallel 节点把子 agent 编进 parallel([...])', () => {
  const r = compile({
    name: 'par',
    nodes: [
      { id: 'p', type: 'parallel' },
      { id: 'a1', type: 'agent', prompt: '任务1' },
      { id: 'a2', type: 'agent', prompt: '任务2' },
    ],
    edges: [{ from: 'p', to: 'a1' }, { from: 'p', to: 'a2' }],
  })
  assert.equal(r.ok, true)
  assert.equal(r.script.split('agent("任务1")').length - 1, 1)
  assert.match(r.script, /await parallel\(\[/)
  assert.match(r.script, /\(\) => agent\("任务1"\)/)
})

test('检测环并拒绝', () => {
  const r = compile({ name: 'loop', nodes: [
    { id: 'a', type: 'agent', prompt: 'A' }, { id: 'b', type: 'agent', prompt: 'B' },
  ], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] })
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.includes('环')))
})

test('非法节点类型被拒绝', () => {
  const r = compile({ name: 'bad', nodes: [{ id: 'x', type: 'unknown' }], edges: [] })
  assert.equal(r.ok, false)
  assert.ok(r.errors.some(e => e.includes('不支持')))
})

test('phase/log 编译为对应 hook', () => {
  const r = compile({ name: 'n', nodes: [
    { id: 'ph', type: 'phase', label: '第一阶段' }, { id: 'lg', type: 'log', label: '开始了' },
  ], edges: [] })
  assert.equal(r.ok, true)
  assert.match(r.script, /phase\("第一阶段"\)/)
  assert.match(r.script, /log\("开始了"\)/)
})

test('condition 节点编译为 if 表达式', () => {
  const r = compile({ name: 'cond', nodes: [
    { id: 'c', type: 'condition', expr: 'args.enable === true' },
    { id: 'a', type: 'agent', prompt: '条件成立时执行' },
  ], edges: [{ from: 'c', to: 'a' }] })
  assert.equal(r.ok, true)
  assert.match(r.script, /if \(args\.enable === true\)/)
  assert.match(r.script, /条件成立时执行/)
})

test('自定义 JS 节点原样输出', () => {
  const r = compile({ name: 'js', nodes: [{ id: 'j', type: 'js', code: 'const x = 1 + 2;' }], edges: [] })
  assert.equal(r.ok, true)
  assert.match(r.script, /const x = 1 \+ 2;/)
})

test('shell 节点编译为 agent 提示（不伪造原生 shell hook）', () => {
  const r = compile({ name: 'sh', nodes: [{ id: 's', type: 'shell', command: 'echo hello' }], edges: [] })
  assert.equal(r.ok, true)
  assert.match(r.script, /bash 工具/)
  assert.match(r.script, /echo hello/)
})

test('meta 包含 name 和 description', () => {
  const r = compile({ name: 'my-flow', description: 'desc', nodes: [], edges: [] })
  assert.equal(r.meta.name, 'my-flow')
  assert.equal(r.meta.description, 'desc')
})

test('return 节点保留 JSON 假值，仅缺省时回退为 null', async () => {
  const AsyncFunction = (async () => {}).constructor
  for (const value of [false, 0, '', null, undefined]) {
    const result = compile({ nodes: [{ id: 'ret', type: 'return', value }] })
    assert.equal(result.ok, true)
    assert.equal(await new AsyncFunction(result.script)(), value ?? null)
  }
})
