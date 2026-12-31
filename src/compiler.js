/**
 * Workflow Studio 编译器 v2：DAG → DSH 原生 workflow 脚本。
 *
 * 原生 hook 只有 agent / parallel / pipeline / phase / log。
 * 额外节点编译策略（不编造原生能力）：
 *   - condition → JS if (expr) { 子树 }（脚本本身是 plain JS）
 *   - js        → 原样输出用户代码
 *   - shell     → 编译成 agent 提示，让子 agent 用 bash 工具间接执行
 *
 * 纯 JS，无浏览器依赖，可在 Node 下完整单测。
 */

const VALID = new Set(['agent', 'parallel', 'pipeline', 'phase', 'log', 'return', 'condition', 'js', 'shell'])

/** 编译结果：{ ok, errors, diagnostics, script, meta } */
export function compile(dag, defaultName) {
  const errors = []
  const diagnostics = []
  const byId = new Map()
  function report(message, ids = [], edges = []) {
    errors.push(message)
    diagnostics.push({
      message,
      targets: [...new Set(ids)].map(id => ({ id, type: byId.get(id).type })),
      edges: edges.map(({ from, to }) => ({ from, to })),
    })
  }
  function invalid(message) {
    report(message)
    return { ok: false, errors, diagnostics, script: '', meta: null }
  }
  if (!dag || typeof dag !== 'object' || Array.isArray(dag)) return invalid('DAG 必须是对象')
  const { nodes = [], edges = [] } = dag
  if (!Array.isArray(nodes) || !Array.isArray(edges))
    return invalid('节点和连线必须是数组')
  for (const n of nodes) {
    if (!n || typeof n.id !== 'string' || !n.id.trim()) {
      report('节点需要非空字符串 id')
      continue
    }
    if (!VALID.has(n.type)) report(`节点 ${n.id} 类型 ${n.type} 不支持`)
    if (byId.has(n.id)) report(`节点 id 重复: ${n.id}`)
    byId.set(n.id, n)
  }
  if (errors.length) return { ok: false, errors, diagnostics, script: '', meta: buildMeta(dag, defaultName) }
  const out = new Map(nodes.map(n => [n.id, []]))
  const incoming = new Map(nodes.map(n => [n.id, []]))
  const indeg = new Map(nodes.map(n => [n.id, 0]))
  for (const e of edges) {
    if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') {
      report('连线需要起点和终点 id')
      continue
    }
    if (!byId.has(e.from) || !byId.has(e.to)) { report(`连线引用不存在节点: ${e.from} -> ${e.to}`, [], [e]); continue }
    if (out.get(e.from).includes(e.to)) { report(`重复连线: ${e.from} -> ${e.to}`, [e.from, e.to], [e]); continue }
    out.get(e.from).push(e.to)
    incoming.get(e.to).push(e)
    indeg.set(e.to, indeg.get(e.to) + 1)
  }
  // 环检测
  const deg = new Map(indeg)
  const q = nodes.filter(n => deg.get(n.id) === 0).map(n => n.id)
  const topo = []
  while (q.length) {
    const id = q.shift(); topo.push(id)
    for (const to of out.get(id)) { deg.set(to, deg.get(to) - 1); if (deg.get(to) === 0) q.push(to) }
  }
  if (topo.length !== nodes.length) {
    // Kahn's remainder includes downstream nodes. Follow residual parents
    // until one repeats, then reverse only the closed segment.
    let id = nodes.find(n => deg.get(n.id) > 0).id
    const seen = new Map()
    const path = []
    while (!seen.has(id)) {
      seen.set(id, path.length)
      const edge = incoming.get(id).find(e => deg.get(e.from) > 0)
      path.push(edge)
      id = edge.from
    }
    const cycle = path.slice(seen.get(id)).reverse()
    report('存在循环连线，workflow 不支持循环依赖', cycle.map(e => e.from), cycle)
  }
  if (errors.length) return { ok: false, errors, diagnostics, script: '', meta: buildMeta(dag, defaultName) }

  // A node must belong to one lexical if block. Direct agent children run
  // inside their group hook and cannot also wait on an external parent.
  const scope = new Map()
  for (const id of topo) {
    const { type } = byId.get(id)
    const block = type === 'condition' ? id : scope.get(id)
    for (const child of out.get(id)) {
      if (type === 'return') report(`返回节点 ${id} 不能有后续连线`, [id], [{ from: id, to: child }])
      if (scope.has(child) && scope.get(child) !== block)
        report(`节点 ${child} 跨条件分支合流，请拆分为独立节点`, [child], incoming.get(child))
      scope.set(child, block)
      if ((type === 'parallel' || type === 'pipeline') &&
          byId.get(child).type === 'agent' && indeg.get(child) > 1)
        report(`分组智能体 ${child} 只能由 ${id} 连接，请将其他依赖移到分组前`, [child], incoming.get(child))
    }
  }
  if (errors.length) return { ok: false, errors, diagnostics, script: '', meta: buildMeta(dag, defaultName), invalidLayout: true }

  const js = s => JSON.stringify(String(s == null ? '' : s))
  const lines = [`// 由 Workflow Studio 生成 — ${String(dag.name || defaultName || '未命名').replace(/[\r\n\u2028\u2029]/g, ' ')}`]
  const agentCall = n => `agent(${js(n.prompt || '')}${n.schema != null ? `, { schema: ${JSON.stringify(n.schema)} }` : ''})`
  const pending = new Map(indeg)
  let hasReturn = false

  // Each incoming edge visits once. Only the last arrival emits the join.
  function emit(id, depth) {
    const count = pending.get(id)
    if (count > 1) {
      pending.set(id, count - 1)
      return
    }
    const n = byId.get(id)
    const pad = '  '.repeat(depth)
    const children = out.get(id)
    const v = name => `v_${String(id).replace(/[^A-Za-z0-9_]/g, '_')}`

    switch (n.type) {
      case 'agent':
        lines.push(`${pad}var ${v(id)} = await ${agentCall(n)};`)
        children.forEach(c => emit(c, depth))
        break
      case 'phase':
        lines.push(`${pad}phase(${js(n.label || id)});`)
        children.forEach(c => emit(c, depth))
        break
      case 'log':
        lines.push(`${pad}log(${js(n.label || id)});`)
        children.forEach(c => emit(c, depth))
        break
      case 'return':
        lines.push(`${pad}return ${JSON.stringify(n.value ?? null)};`)
        hasReturn = true
        break
      case 'js':
        lines.push(`${pad}${String(n.code || '').trim()}`)
        children.forEach(c => emit(c, depth))
        break
      case 'shell': {
        const cmd = String(n.command || '').replace(/\s+/g, ' ').trim()
        lines.push(`${pad}// Shell 节点：原生 workflow 无直接 shell hook，交由子 agent 使用 bash 工具执行`)
        lines.push(`${pad}var ${v(id)} = await agent(${js('请使用 bash 工具执行以下命令，并报告结果：\n' + cmd)});`)
        children.forEach(c => emit(c, depth))
        break
      }
      case 'condition': {
        const expr = String(n.expr || '').trim()
        if (!expr) { report(`条件节点 ${id} 缺少表达式`, [id]); break }
        lines.push(`${pad}if (${expr}) {`)
        children.forEach(c => emit(c, depth + 1))
        lines.push(`${pad}}`)
        break
      }
      case 'parallel': case 'pipeline': {
        const agentKids = children.filter(c => byId.get(c).type === 'agent')
        const fns = agentKids.map(c => `  () => ${agentCall(byId.get(c))}`)
        lines.push(`${pad}var ${v(id)} = await ${n.type}([`)
        fns.forEach((f, i) => lines.push(pad + f + (i < fns.length - 1 ? ',' : '')))
        lines.push(`${pad}]);`)
        for (const c of agentKids) out.get(c).forEach(child => emit(child, depth))
        children.filter(c => byId.get(c).type !== 'agent').forEach(c => emit(c, depth))
        break
      }
    }
  }

  const roots = nodes.filter(n => indeg.get(n.id) === 0).map(n => n.id)
  for (const root of roots) emit(root, 0)
  if (!hasReturn) lines.push('return null;')

  const script = lines.join('\n')
  try {
    const AF = Object.getPrototypeOf(async function () {}).constructor
    new AF('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', script)
  } catch (e) {
    report('生成脚本语法错误: ' + e.message)
    return { ok: false, errors, diagnostics, script, meta: buildMeta(dag, defaultName) }
  }
  if (errors.length) return { ok: false, errors, diagnostics, script, meta: buildMeta(dag, defaultName) }
  return { ok: true, errors, diagnostics, script, meta: buildMeta(dag, defaultName) }
}

function buildMeta(dag, defaultName) {
  return {
    name: String(dag.name || defaultName || '未命名工作流'),
    description: String(dag.description || '由 Workflow Studio 可视化编排生成'),
  }
}
