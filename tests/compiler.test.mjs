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

const logs = (...ids) => ids.map(id => ({ id, type: 'log' }))
const links = (...pairs) => pairs.map(([from, to]) => ({ from, to }))
const AsyncScript = (async () => {}).constructor

test('合流等待所有前驱，条件内的合流仍受条件控制', async () => {
  const nodes = logs('a', 'b', 'c', 'd')
  const edges = links('ac', 'bc', 'cd')
  for (const enabled of [undefined, true, false]) {
    const graph = enabled === undefined ? { nodes, edges } : {
      nodes: [{ id: 'x', type: 'condition', expr: 'args.enabled' }, ...nodes],
      edges: [...edges, ...links('xa', 'xb')],
    }
    const result = compile(graph)
    assert.equal(result.ok, true)
    const seen = []
    await new AsyncScript('args', 'log', result.script)({ enabled }, id => seen.push(id))
    assert.deepEqual(seen, enabled === false ? [] : ['a', 'b', 'c', 'd'])
  }
})

for (const type of ['parallel', 'pipeline']) {
  test(type + ' 保留 schema，组外合流只运行一次', async () => {
    const schema = { type: 'string' }
    const nodes = [{ id: 'p', type }, { id: 'a', type: 'agent', prompt: 'a', schema }, ...logs('b', 'c')]
    const result = compile({ nodes, edges: links('pa', 'ac', 'bc') })
    const seen = []
    await new AsyncScript(type, 'agent', 'log', result.script)(
      tasks => Promise.all(tasks.map(run => run())),
      async (...args) => seen.push(args), id => seen.push(id))
    assert.deepEqual(seen, [['a', { schema }], 'b', 'c'])
    assert.match(compile({ nodes, edges: links('pa', 'ba') }).errors.join(), /分组智能体 a/)
  })
}

test('跨条件共享节点与无效输入返回错误，不生成脚本', () => {
  const nodes = [{ id: 'x', type: 'condition', expr: 'true' }, ...logs('a', 'b')]
  for (const graph of [
    { nodes, edges: links('xa', 'ba') }, { nodes: [null] }, { edges: [null] },
    { nodes: {} }, { edges: null }, { nodes, edges: links('ab', 'ab') },
    { nodes: [{ id: 'r', type: 'return' }, ...logs('b')], edges: links('rb') },
  ]) {
    const result = compile(graph)
    assert.equal(result.ok, false)
    assert.equal(result.script, '')
  }
})

test('名称换行保持在注释内', () => {
  for (const separator of ['\n', '\r', '\u2028', '\u2029']) {
    assert.equal(compile({ name: 'sample' + separator + 'extra' }).script.split('\n')[0],
      '// 由 Workflow Studio 生成 — sample extra')
  }
})

test('所有发布入口与独立编译器同步', async () => {
  const { readFile } = await import('node:fs/promises')
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8')
  const source = await read('src/compiler.js')
  const client = await read('src/client.js')
  assert.ok(client.includes(source.slice(source.indexOf('const VALID')).replace('export function compile', 'function compile')))
  for (const file of ['client.js', 'bundle/client.js']) assert.equal(await read(file), client)
})

test('循环诊断只定位真实环路，不包含下游节点', () => {
  const cyclic = compile({ nodes: logs('d', 'a', 'b', 'c'), edges: links('cd', 'ab', 'bc', 'ca') })
  const [issue] = cyclic.diagnostics
  assert.deepEqual(issue.targets.map(n => n.id).sort(), ['a', 'b', 'c'])
  assert.deepEqual(issue.edges, links('ca', 'ab', 'bc'))
  assert.deepEqual(cyclic.errors, [issue.message])
  const self = compile({ nodes: logs('a'), edges: links('aa') })
  assert.deepEqual(self.diagnostics[0].edges, links('aa'))
})

test('条件缺失和 Return 出边可定位，脚本语法错误不猜测节点', () => {
  const cond = { id: 'c', type: 'condition' }
  const ret = { id: 'r', type: 'return' }
  assert.deepEqual(compile({ nodes: [cond] }).diagnostics[0].targets, [cond])
  const [issue] = compile({ nodes: [ret, cond], edges: links('rc') }).diagnostics
  assert.deepEqual(issue.targets, [ret])
  assert.deepEqual(issue.edges, links('rc'))
  const syntax = compile({ nodes: [{ ...cond, expr: '(' }] })
  assert.deepEqual(syntax.diagnostics[0].targets, [])
  assert.deepEqual(compile({ nodes: [ret] }).diagnostics, [])
  assert.deepEqual(compile(null).diagnostics[0].targets, [])
})
