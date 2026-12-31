/* Workflow Studio —— Client 半：作为内置面板接入 DSH。
 * 侧边栏图标 → sidebar.panellist；页面 → main（keyed）；设置 → settings.section。
 * 全中文界面，样式跟随 DSH 主题 token。
 */
window.__ModuleLoader__.load({
  id: '@local/workflow-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'workflow-studio'
    const NS = 'workflowStudio'

    /* 真实 DSH theme token */
    const C = {
      bg: 'var(--dsw-alias-bg-base)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      border: 'var(--dsw-alias-border-l1)',
      fg: 'var(--dsw-alias-label-primary)',
      muted: 'var(--dsw-alias-label-secondary)',
      brand: 'var(--dsw-alias-brand-primary)',
      btn: 'var(--dsw-alias-button-primary-fill)',
    }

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
function compile(dag, defaultName) {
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

    const NODE_TYPES = [
      { type: 'agent', label: '智能体', hint: '启动一个子 AI 完成任务', color: '#8d6a3f' },
      { type: 'parallel', label: '并行', hint: '同时执行下面连接的智能体', color: '#5a7a5a' },
      { type: 'pipeline', label: '串行', hint: '依次执行下面连接的智能体', color: '#5a6a8a' },
      { type: 'condition', label: '条件', hint: 'if 判断，子分支仅在表达式成立时执行', color: '#8a5a8a' },
      { type: 'js', label: '自定义 JS', hint: '原样输出 JS 代码（脚本本身支持）', color: '#5a8a8a' },
      { type: 'shell', label: 'Shell 命令', hint: '交由子 agent 用 bash 工具间接执行', color: '#8a6a4a' },
      { type: 'phase', label: '阶段', hint: '标记一个进度阶段', color: '#8a7a5a' },
      { type: 'log', label: '日志', hint: '输出一条进度说明', color: '#77736b' },
      { type: 'return', label: '返回值', hint: '工作流的最终结果（JSON）', color: '#a3553f' },
    ]

    /* ---------- 本地持久化（localStorage） ---------- */
    const LS = { settings: 'ws.settings', flow: 'ws.flow', history: 'ws.history' }
    function lsGet(key, fallback) {
      try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v) } catch { return fallback }
    }
    function lsSet(key, value) { try { localStorage.setItem(key, JSON.stringify(value)) } catch {} }
    function loadSettings() {
      const s = lsGet(LS.settings, null)
      return { defaultName: (s && s.defaultName) || '我的工作流', showHelp: s ? s.showHelp !== false : true }
    }
    function pushHistory(entry) {
      const list = lsGet(LS.history, [])
      list.unshift({ at: Date.now(), ...entry })
      lsSet(LS.history, list.slice(0, 60)) // 仅保留最近 60 次
    }

    // 按钮：opt 可覆盖任意 button 属性（含 style / disabled）
    const btn = (label, onClick, opt = {}) => h('button', {
      onClick,
      style: {
        padding: '6px 12px', border: '1px solid ' + C.border, borderRadius: 6,
        background: 'transparent', color: C.fg, cursor: 'pointer', fontSize: 13,
        ...(opt.style || {}),
      },
      ...(opt.disabled !== undefined ? { disabled: opt.disabled } : {}),
    }, label)

    /* 设置页状态（模块级，供面板与设置共享；从 localStorage 恢复） */
    let settings = loadSettings()

    function PanelIcon({ size }) {
      return h('svg', { width: size || 18, height: size || 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': true },
        h('circle', { cx: 5, cy: 6, r: 2.2 }), h('circle', { cx: 19, cy: 6, r: 2.2 }), h('circle', { cx: 12, cy: 18, r: 2.2 }),
        h('path', { d: 'M5 8 L5 12 Q5 14 7 14 L10 16 M19 8 L19 12 Q19 14 17 14 L14 16' })
      )
    }

    // Unversioned files came from the original editor. Never guess a future format.
    function readFlow(raw, editing = false) {
      const d = JSON.parse(raw)
      if (!d || typeof d.name !== 'string' || /[\r\n\u2028\u2029]/.test(d.name) ||
          !Array.isArray(d.nodes) || !Array.isArray(d.edges)) throw Error('工作流格式错误')
      if ('version' in d && d.version !== 1) throw Error('不支持的工作流版本')
      for (const n of d.nodes) {
        if (!n || typeof n.id !== 'string' || !n.id.trim() || !VALID.has(n.type))
          throw Error('节点编号或类型错误')
        for (const key of ['prompt', 'label', 'expr', 'code', 'command']) {
          if (key in n && typeof n[key] !== 'string') throw Error('节点字段格式错误')
        }
      }
      const seen = new Set()
      for (const edge of d.edges) {
        if (!edge || typeof edge.from !== 'string' || typeof edge.to !== 'string')
          throw Error('连线格式错误')
        const key = JSON.stringify([edge.from, edge.to])
        if (seen.has(key)) throw Error('重复连线')
        seen.add(key)
      }
      const result = compile(d, settings.defaultName)
      if (!result.ok && !(editing && (result.script || result.invalidLayout))) throw Error(result.errors[0])
      return d
    }

    function openDraft() {
      let raw
      try {
        raw = localStorage.getItem(LS.flow)
        return { raw, flow: raw === null ? null : readFlow(raw, true) }
      } catch {
        return { blocked: true, raw }
      }
    }

    function StudioPage() {
      const [draft] = React.useState(openDraft)
      // Only the present graph is serialized. Snapshots share unchanged nodes.
      const [edits, setEdits] = React.useState(() => {
        const { name, nodes, edges } = draft.flow || {
          name: settings.defaultName,
          nodes: [
            { id: 'a1', type: 'agent', prompt: '请审查这个项目的代码，指出潜在问题。' },
            { id: 'ret', type: 'return', value: { 完成: true } },
          ],
          edges: [{ from: 'a1', to: 'ret' }],
        }
        return { past: [], present: { name, nodes, edges, selected: nodes[0]?.id ?? null }, future: [] }
      })
      const { past, present, future } = edits
      const { name, nodes, edges, selected } = present
      const field = React.useRef(null)
      const [notice, setNotice] = React.useState('')
      const [warning, setWarning] = React.useState(draft.blocked ? '无法读取草稿，已暂停自动保存。请导出备份或导入有效文件恢复。' : '')
      const last = React.useRef(draft.blocked ? undefined : draft.raw)
      const initial = React.useRef({ name, nodes, edges })
      const [history, setHistory] = React.useState(() => lsGet(LS.history, []))
      const [showHistory, setShowHistory] = React.useState(false)
      const linkFrom = React.useRef(null)

      const compiled = React.useMemo(() => compile({ name, nodes, edges }, settings.defaultName), [name, nodes, edges])
      const flow = { version: 1, name, nodes, edges }
      React.useEffect(() => {
        if (last.current === undefined) return
        if (!compiled.ok) return setWarning('工作流有错误，已暂停自动保存')
        if (initial.current && initial.current.name === name &&
            initial.current.nodes === nodes && initial.current.edges === edges) return setWarning('')
        initial.current = null
        try {
          if (localStorage.getItem(LS.flow) !== last.current)
            return setWarning('本地草稿已更改，请先导出当前工作流再重新打开')
          const raw = JSON.stringify(flow)
          localStorage.setItem(LS.flow, raw)
          last.current = raw
          setWarning('')
        } catch {
          setWarning('自动保存失败，请导出备份')
        }
      }, [name, nodes, edges])

      const edit = (patch, key = null) => {
        const merge = key !== null && field.current === key
        field.current = key
        linkFrom.current = null
        setNotice('')
        setEdits({
          past: merge ? past : [...past.slice(-49), present],
          present: { ...present, ...patch },
          future: [],
        })
      }
      const travel = redo => {
        const source = redo ? future : past
        if (!source.length) return
        field.current = null
        linkFrom.current = null
        setNotice('')
        setEdits({
          past: redo ? [...past, present] : past.slice(0, -1),
          present: source[source.length - 1],
          future: redo ? future.slice(0, -1) : [...future, present],
        })
      }
      const shortcut = e => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey ||
            !(e.ctrlKey || e.metaKey) || e.target.isContentEditable ||
            e.target.closest('input, textarea, select, [role="textbox"]')) return
        const key = e.key.toLowerCase()
        if (key !== 'z' && key !== 'y') return
        const redo = key === 'y' || e.shiftKey
        if (!(redo ? future : past).length) return
        e.preventDefault()
        e.stopPropagation()
        travel(redo)
      }

      const addNode = type => {
        const base = type + '_' + Date.now().toString(36).slice(-4)
        let id = base
        for (let suffix = 1; nodes.some(n => n.id === id); suffix++) id = base + '_' + suffix
        const defaults = {
          agent: { prompt: '描述这个智能体要做什么…' },
          condition: { expr: 'args.enable === true' },
          js: { code: '// 在这里写 JS，可用 agent/parallel/pipeline/phase/log/args' },
          shell: { command: 'echo hello' },
          return: { value: {} },
        }
        const extra = defaults[type] || { label: NODE_TYPES.find(t => t.type === type).label }
        edit({ nodes: [...nodes, { id, type, ...extra }], selected: id })
      }
      const updateNode = patch => edit({
        nodes: nodes.map(n => n.id === selected ? { ...n, ...patch } : n),
      }, 'node:' + selected)
      const delNode = () => edit({
        nodes: nodes.filter(n => n.id !== selected),
        edges: edges.filter(e => e.from !== selected && e.to !== selected),
        selected: null,
      })
      const doLink = to => {
        const from = linkFrom.current
        linkFrom.current = null
        setNotice('')
        if (from && from !== to) edit({ edges: [...edges, { from, to }] })
      }
      const copyScript = () => {
        if (!compiled.ok) return
        if (navigator.clipboard) navigator.clipboard.writeText(compiled.script)
        setNotice('已复制脚本。粘贴给助手，并让它调用 workflow 工具运行。')
      }
      const copyJson = () => {
        const json = JSON.stringify({ name, meta: compiled.meta, script: compiled.script, args: {} }, null, 2)
        if (navigator.clipboard) navigator.clipboard.writeText(json)
        pushHistory({ name, agentCount: nodes.filter(n => n.type === 'agent').length, script: compiled.script })
        setHistory(lsGet(LS.history, []))
        setNotice('已复制完整调用参数，并记录到运行历史）。交给助手调用 workflow 工具运行。')
      }
      const clearHistory = () => { lsSet(LS.history, []); setHistory([]); setNotice('运行历史已清空') }
      const exportDag = () => {
        const blob = new Blob([JSON.stringify(flow, null, 2)], { type: 'application/json' })
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'workflow.json'; a.click(); URL.revokeObjectURL(a.href)
      }
      const importDag = async e => {
        const input = e.target
        const file = input.files?.[0]
        if (!file) return
        input.value = ''
        try {
          const d = readFlow(await file.text())
          if (!input.isConnected) return
          const recover = last.current === undefined
          const message = recover ? '恢复将替换原本地草稿和当前画布。' : '导入将替换当前画布和本地草稿。'
          if (!window.confirm(message + '导入后清空撤销记录。仅导入可信文件，继续吗？')) return
          if (recover) last.current = draft.raw
          linkFrom.current = null
          field.current = null
          setEdits({ past: [], present: { name: d.name, nodes: d.nodes, edges: d.edges, selected: null }, future: [] })
          setNotice('工作流已导入')
        } catch (err) {
          setNotice('导入失败：' + err.message)
        }
      }

      const selectDiagnostic = id => {
        linkFrom.current = null
        field.current = null
        setNotice('')
        setEdits({ ...edits, present: { ...present, selected: id } })
      }
      const cur = nodes.find(n => n.id === selected)
      const inputStyle = { padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.layer2, color: C.fg, fontSize: 13 }
      const section = { fontSize: 12, color: C.muted, margin: '0 0 8px' }

      return h('div', { tabIndex: 0, onKeyDown: shortcut, onBlur: () => { field.current = null },
        style: { padding: '20px 24px 32px', display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', overflow: 'hidden', fontSize: 14, color: C.fg } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16, flexWrap: 'wrap' } },
          h('div', null,
            h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 600 } }, '工作流编排器'),
            h('p', { style: { margin: '6px 0 0', fontSize: 13, color: C.muted } }, '把节点连成工作流，编译成 DSH 原生脚本运行')
          ),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('input', { value: name, onChange: e => edit({ name: e.target.value }, 'name'), style: inputStyle, placeholder: '工作流名称' }),
            h('label', { style: { ...inputStyle, cursor: 'pointer', display: 'inline-flex', alignItems: 'center' } }, '导入', h('input', { type: 'file', accept: '.json', hidden: true, onChange: importDag })),
            btn('导出', exportDag),
            btn('撤销', () => travel(false), { disabled: !past.length }),
            btn('重做', () => travel(true), { disabled: !future.length }),
            btn('运行历史 (' + history.length + ')', () => setShowHistory(v => !v))
          )
        ),
        warning && h('div', { role: 'alert' }, warning),
        settings.showHelp && h('div', { style: { padding: '10px 14px', border: '1px solid ' + C.border, borderRadius: 8, background: C.layer1, fontSize: 13, color: C.muted, marginBottom: 14 } },
          '用法：① 左侧添加节点 ② 点节点的「连线」再点目标节点建立连接 ③ 右侧编辑节点内容 ④ 点「复制脚本」或「复制调用参数」，交给助手调用 workflow 工具运行。'
        ),
        h('div', { style: { display: 'flex', flex: 1, minHeight: 0, gap: 14 } },
          // 左：节点库
          h('div', { style: { width: 160, flexShrink: 0, overflowY: 'auto' } },
            h('p', { style: section }, '添加节点'),
            NODE_TYPES.map(t => h('button', {
              key: t.type, onClick: () => addNode(t.type), title: t.hint,
              style: { display: 'block', width: '100%', marginBottom: 8, padding: '9px 10px', border: '1px solid ' + C.border, borderLeft: '3px solid ' + t.color, borderRadius: 6, background: C.layer1, color: C.fg, cursor: 'pointer', textAlign: 'left', fontSize: 13 },
            }, t.label, h('span', { style: { display: 'block', fontSize: 11, color: C.muted, marginTop: 2 } }, t.hint)))
          ),
          // 中：画布
          h('div', { style: { flex: 1, overflowY: 'auto', padding: 4 } },
            h('p', { style: section }, '工作流画布 · 共 ' + nodes.length + ' 个节点 · ' + edges.length + ' 条连线'),
            nodes.map(n => h('div', {
              key: n.id,
              onClick: () => { if (linkFrom.current) doLink(n.id); else setEdits({ ...edits, present: { ...present, selected: n.id } }) },
              style: { padding: 12, marginBottom: 10, border: '1px solid ' + (selected === n.id ? C.brand : C.border), borderLeft: '3px solid ' + (NODE_TYPES.find(t => t.type === n.type)?.color || '#888'), borderRadius: 8, background: C.layer1, cursor: 'pointer' },
            },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('strong', { style: { fontSize: 13 } }, NODE_TYPES.find(t => t.type === n.type)?.label + ' · ' + n.id),
                btn('连线', e => { e.stopPropagation(); linkFrom.current = n.id; setNotice('已选择「' + n.id + '」，点击目标节点完成连线') }, { style: { fontSize: 11, padding: '3px 8px' } })
              ),
              n.type === 'agent' && h('div', { style: { fontSize: 13, marginTop: 8, color: C.muted } }, n.prompt),
              n.type === 'condition' && h('div', { style: { fontSize: 13, marginTop: 8, color: C.muted } }, 'if (' + n.expr + ')'),
              n.type === 'js' && h('div', { style: { fontSize: 12, marginTop: 8, color: C.muted, fontFamily: 'monospace' } }, (n.code || '').slice(0, 80)),
              n.type === 'shell' && h('div', { style: { fontSize: 12, marginTop: 8, color: C.muted, fontFamily: 'monospace' } }, '$ ' + n.command),
              (n.type === 'phase' || n.type === 'log') && h('div', { style: { fontSize: 13, marginTop: 8, color: C.muted } }, n.label)
            )),
            h('div', { style: { fontSize: 12, color: C.muted, marginTop: 10, lineHeight: 1.7 } }, '连线：' + (edges.length ? edges.map(e => e.from + ' → ' + e.to).join('，') : '暂无'))
          ),
          // 右：属性 + 脚本
          h('div', { style: { width: 340, flexShrink: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingLeft: 4 } },
            !compiled.ok && h('section', {
              'aria-label': '编译诊断', 'aria-live': 'polite',
              style: { flexShrink: 0, maxHeight: 180, overflowY: 'auto', overflowWrap: 'anywhere',
                border: '1px solid ' + C.border, borderRadius: 8, padding: 10, marginBottom: 12, fontSize: 13 },
            },
              h('b', null, '编译诊断 · ' + compiled.diagnostics.length),
              compiled.diagnostics.map(({ message, targets, edges }, index) =>
                h('div', { key: index, style: { marginTop: 8 } },
                  h('div', null, message),
                  edges.length > 0 && h('div', { style: { color: C.muted } },
                    '关联连线：' + edges.map(e => e.from + ' → ' + e.to).join('，')),
                  targets.map(({ id, type }) => h('button', {
                    key: id, type: 'button', onClick: () => selectDiagnostic(id),
                    style: { ...inputStyle, maxWidth: '100%', cursor: 'pointer', margin: '6px 4px 0 0' },
                  }, '选中 ' + id + ' · ' + type))
                )
              )
            ),
            h('p', { style: section }, '节点属性'),
            cur ? h('div', { style: { marginBottom: 12 } },
              h('div', { style: { fontSize: 12, color: C.muted, marginBottom: 8 } }, '类型：' + cur.type + '　编号：' + cur.id),
              cur.type === 'agent' && h('textarea', { value: cur.prompt || '', onChange: e => updateNode({ prompt: e.target.value }), rows: 4, style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8, resize: 'vertical' } }),
              cur.type === 'condition' && h('input', { value: cur.expr || '', onChange: e => updateNode({ expr: e.target.value }), style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 }, placeholder: 'JS 表达式，如 args.enable === true' }),
              cur.type === 'js' && h('textarea', { value: cur.code || '', onChange: e => updateNode({ code: e.target.value }), rows: 5, style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8, resize: 'vertical', fontFamily: 'monospace' } }),
              cur.type === 'shell' && h('input', { value: cur.command || '', onChange: e => updateNode({ command: e.target.value }), style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 }, placeholder: 'Shell 命令' }),
              (cur.type === 'phase' || cur.type === 'log') && h('input', { value: cur.label || '', onChange: e => updateNode({ label: e.target.value }), style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 } }),
              cur.type === 'return' && h('input', { value: JSON.stringify(cur.value ?? null), onChange: e => { try { updateNode({ value: JSON.parse(e.target.value) }) } catch {} }, style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 } }),
              btn('删除此节点', delNode, { style: { color: '#c0392b' } })
            ) : h('p', { style: { fontSize: 12, color: C.muted } }, '在画布中选中一个节点以编辑'),
            h('p', { style: { ...section, marginTop: 8 } }, '生成的脚本'),
            h('pre', { style: { flex: 1, fontSize: 12, lineHeight: 1.6, background: C.layer2, border: '1px solid ' + C.border, padding: 12, borderRadius: 8, overflow: 'auto', whiteSpace: 'pre-wrap', minHeight: 180, margin: 0 } }, compiled.script || '请先修正图中的错误'),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 10 } },
              btn('复制脚本', copyScript, { disabled: !compiled.ok, style: { background: compiled.ok ? C.btn : 'transparent', color: compiled.ok ? 'var(--dsw-alias-brand-primary-invert, #fff)' : C.muted, border: '1px solid ' + C.border, cursor: compiled.ok ? 'pointer' : 'not-allowed' } }),
              btn('复制调用参数', copyJson, { disabled: !compiled.ok })
            )
          )
        ),
        showHistory && h('div', { style: { border: '1px solid ' + C.border, borderRadius: 8, padding: 12, marginTop: 12, background: C.layer1 } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 } },
            h('strong', { style: { fontSize: 13 } }, '运行历史（最近 60 次，保存在本机）'),
            h('div', null, btn('清空', clearHistory, { style: { fontSize: 11, padding: '3px 8px', color: '#c0392b' } }), ' ', btn('关闭', () => setShowHistory(false), { style: { fontSize: 11, padding: '3px 8px' } }))
          ),
          history.length === 0
            ? h('p', { style: { fontSize: 12, color: C.muted } }, '暂无记录。点「复制调用参数」会记录一次运行。')
            : h('div', { style: { maxHeight: 240, overflowY: 'auto' } }, history.map((item, i) => h('div', {
                key: i, style: { padding: '8px 0', borderBottom: '1px solid ' + C.border, fontSize: 12 },
              },
                h('div', { style: { display: 'flex', justifyContent: 'space-between' } },
                  h('strong', null, item.name || '未命名工作流'),
                  h('span', { style: { color: C.muted } }, new Date(item.at).toLocaleString('zh-CN'))
                ),
                h('div', { style: { color: C.muted, marginTop: 4 } }, '智能体 ' + (item.agentCount || 0) + ' 个'),
                h('pre', { style: { fontSize: 11, color: C.muted, margin: '6px 0 0', whiteSpace: 'pre-wrap', maxHeight: 80, overflow: 'auto' } }, (item.script || '').slice(0, 300))
              )))
        ),
        notice && h('div', { style: { padding: '10px 0', fontSize: 13, color: C.muted } }, notice)
      )
    }

    /* 设置页组件 */
    function SettingsPage() {
      const [defaultName, setDefaultName] = React.useState(settings.defaultName)
      const [showHelp, setShowHelp] = React.useState(settings.showHelp)
      const change = (patch, msg) => { settings = { ...settings, ...patch }; lsSet(LS.settings, settings); setNotice(msg || '设置已保存') }
      const [notice, setNotice] = React.useState('')
      const section = { fontSize: 13, color: C.muted, margin: '0 0 8px' }
      const rowStyle = { padding: '12px 0', borderBottom: '1px solid ' + C.border, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }
      return h('div', { style: { padding: '8px 0', color: C.fg, fontSize: 14 } },
        h('p', { style: { fontSize: 13, color: C.muted, marginBottom: 12 } }, '可视化 Agent 工作流编排器的设置。设置与工作流自动保存在本机浏览器（localStorage），刷新或重启不会丢失。'),
        h('div', { style: rowStyle },
          h('div', null, h('div', null, '新工作流默认名称'), h('div', { style: { fontSize: 12, color: C.muted, marginTop: 4 } }, '新建工作流时使用的名称')),
          h('input', { value: defaultName, onChange: e => { setDefaultName(e.target.value); change({ defaultName: e.target.value }, '') }, style: { padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.layer2, color: C.fg } })
        ),
        h('div', { style: rowStyle },
          h('div', null, h('div', null, '显示使用说明'), h('div', { style: { fontSize: 12, color: C.muted, marginTop: 4 } }, '在工作流面板顶部显示操作指引')),
          h('button', {
            role: 'switch', 'aria-checked': showHelp,
            onClick: () => { const v = !showHelp; setShowHelp(v); change({ showHelp: v }, '') },
            style: { width: 40, height: 22, borderRadius: 11, border: '1px solid ' + C.border, background: showHelp ? C.btn : 'transparent', cursor: 'pointer', position: 'relative' },
          }, h('span', { style: { position: 'absolute', top: 2, left: showHelp ? 20 : 2, width: 16, height: 16, borderRadius: '50%', background: showHelp ? '#fff' : C.muted, transition: 'left .15s' } }))
        ),
        notice && h('p', { style: { fontSize: 12, color: C.muted } }, notice)
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, {
          zh: {
            panel: '工作流', title: '工作流编排器',
            'settings.title': '工作流编排器', 'settings.description': '可视化 Agent 工作流编排设置',
          },
          en: {
            panel: 'Workflow', title: 'Workflow Studio',
            'settings.title': 'Workflow Studio', 'settings.description': 'Visual Agent workflow editor settings',
          },
        }), NS + ': dictionaries')
        const t = ctx.locale.bind(NS)

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 5,
          label: () => t('panel'), locale: NS,
        }, PanelIcon))

        ctx.slots.inject('main', () => ctx.slots.register(
          { name: 'main', key: PANEL_ID }, StudioPage
        ))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: PANEL_ID, order: 50,
          label: () => t('settings.title'), locale: NS,
        }, SettingsPage))
      },
    }
  },
})
