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

    /* ---------- 内联编译器 ---------- */
    function compile(dag, defaultName) {
      const errors = []
      const nodes = Array.isArray(dag.nodes) ? dag.nodes : []
      const edges = Array.isArray(dag.edges) ? dag.edges : []
      const byId = new Map(nodes.map(n => [n.id, n]))
      const out = new Map(nodes.map(n => [n.id, []]))
      const indeg = new Map(nodes.map(n => [n.id, 0]))
      for (const e of edges) {
        if (!byId.has(e.from) || !byId.has(e.to)) { errors.push('连线引用了不存在的节点'); continue }
        out.get(e.from).push(e.to); indeg.set(e.to, indeg.get(e.to) + 1)
      }
      const deg = new Map(indeg)
      const q = nodes.filter(n => deg.get(n.id) === 0).map(n => n.id)
      const order = []
      while (q.length) { const id = q.shift(); order.push(id); for (const to of out.get(id)) { deg.set(to, deg.get(to) - 1); if (deg.get(to) === 0) q.push(to) } }
      if (order.length !== nodes.length) errors.push('存在循环连线，工作流不支持循环依赖')
      const js = s => JSON.stringify(String(s == null ? '' : s))
      const lines = [`// 由 Workflow Studio 生成 — ${String(dag.name || defaultName || '未命名').replace(/\*\//g, '')}`]
      if (errors.length) return { ok: false, errors, script: '', meta: null }
      for (const id of order) {
        const n = byId.get(id), children = out.get(id)
        switch (n.type) {
          case 'agent': lines.push(`const r_${id} = await agent(${js(n.prompt || '')}${n.schema ? `, { schema: ${JSON.stringify(n.schema)} }` : ''});`); break
          case 'phase': lines.push(`phase(${js(n.label || id)});`); break
          case 'log': lines.push(`log(${js(n.label || id)});`); break
          case 'return': lines.push(`return ${n.value ? JSON.stringify(n.value) : 'null'};`); break
          case 'parallel': case 'pipeline': {
            const hook = n.type
            const fns = children.filter(c => byId.get(c) && byId.get(c).type === 'agent').map(c => `  () => agent(${js(byId.get(c).prompt || '')})`)
            lines.push(`await ${hook}([`, ...fns.map((f, i) => f + (i < fns.length - 1 ? ',' : '')), ']);')
            break
          }
        }
      }
      if (!order.some(id => byId.get(id).type === 'return')) lines.push('return null;')
      const script = lines.join('\n')
      try { const AF = Object.getPrototypeOf(async function () {}).constructor; new AF('agent', 'parallel', 'pipeline', 'phase', 'log', 'args', script) }
      catch (e) { errors.push('脚本语法错误: ' + e.message); return { ok: false, errors, script, meta: null } }
      return {
        ok: true, errors: [], script,
        meta: { name: String(dag.name || defaultName || '未命名工作流'), description: '由 Workflow Studio 可视化编排生成' },
      }
    }

    const NODE_TYPES = [
      { type: 'agent', label: '智能体', hint: '启动一个子 AI 完成任务', color: '#8d6a3f' },
      { type: 'parallel', label: '并行', hint: '同时执行下面连接的智能体', color: '#5a7a5a' },
      { type: 'pipeline', label: '串行', hint: '依次执行下面连接的智能体', color: '#5a6a8a' },
      { type: 'phase', label: '阶段', hint: '标记一个进度阶段', color: '#8a7a5a' },
      { type: 'log', label: '日志', hint: '输出一条进度说明', color: '#77736b' },
      { type: 'return', label: '返回值', hint: '工作流的最终结果（JSON）', color: '#a3553f' },
    ]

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

    /* 设置页状态（模块级，供面板与设置共享） */
    let settings = { defaultName: '我的工作流', showHelp: true }

    function PanelIcon({ size }) {
      return h('svg', { width: size || 18, height: size || 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'aria-hidden': true },
        h('circle', { cx: 5, cy: 6, r: 2.2 }), h('circle', { cx: 19, cy: 6, r: 2.2 }), h('circle', { cx: 12, cy: 18, r: 2.2 }),
        h('path', { d: 'M5 8 L5 12 Q5 14 7 14 L10 16 M19 8 L19 12 Q19 14 17 14 L14 16' })
      )
    }

    function StudioPage() {
      const [name, setName] = React.useState(settings.defaultName)
      const [nodes, setNodes] = React.useState([
        { id: 'a1', type: 'agent', prompt: '请审查这个项目的代码，指出潜在问题。' },
        { id: 'ret', type: 'return', value: { 完成: true } },
      ])
      const [edges, setEdges] = React.useState([{ from: 'a1', to: 'ret' }])
      const [selected, setSelected] = React.useState('a1')
      const [notice, setNotice] = React.useState('')
      const linkFrom = React.useRef(null)

      const addNode = type => {
        const id = type + '_' + Date.now().toString(36).slice(-4)
        setNodes(prev => [...prev, type === 'agent' ? { id, type, prompt: '描述这个智能体要做什么…' } : { id, type, label: NODE_TYPES.find(t => t.type === type).label, value: {} }])
        setSelected(id)
      }
      const updateNode = patch => setNodes(prev => prev.map(n => n.id === selected ? { ...n, ...patch } : n))
      const delNode = () => { setNodes(p => p.filter(n => n.id !== selected)); setEdges(e => e.filter(x => x.from !== selected && x.to !== selected)); setSelected(null) }
      const doLink = to => { const from = linkFrom.current; linkFrom.current = null; if (from && from !== to) setEdges(e => [...e, { from, to: to }]) }
      const compiled = React.useMemo(() => compile({ name, nodes, edges }, settings.defaultName), [name, nodes, edges])

      const copyScript = () => {
        if (!compiled.ok) return
        if (navigator.clipboard) navigator.clipboard.writeText(compiled.script)
        setNotice('已复制脚本。粘贴给助手，并让它调用 workflow 工具运行。')
      }
      const copyJson = () => {
        const json = JSON.stringify({ name, meta: compiled.meta, script: compiled.script, args: {} }, null, 2)
        if (navigator.clipboard) navigator.clipboard.writeText(json)
        setNotice('已复制完整调用参数（含 name / meta / script / args），可直接交给助手。')
      }
      const exportDag = () => {
        const blob = new Blob([JSON.stringify({ name, nodes, edges }, null, 2)], { type: 'application/json' })
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'workflow.json'; a.click(); URL.revokeObjectURL(a.href)
      }
      const importDag = e => {
        const file = e.target.files && e.target.files[0]; if (!file) return
        file.text().then(txt => { try { const d = JSON.parse(txt); setName(d.name || '导入的工作流'); setNodes(d.nodes || []); setEdges(d.edges || []); setSelected(null); setNotice('工作流已导入') } catch (err) { setNotice('导入失败：' + err.message) } })
      }

      const cur = nodes.find(n => n.id === selected)
      const inputStyle = { padding: '6px 8px', border: '1px solid ' + C.border, borderRadius: 6, background: C.layer2, color: C.fg, fontSize: 13 }
      const section = { fontSize: 12, color: C.muted, margin: '0 0 8px' }

      return h('div', { style: { padding: '20px 24px 32px', display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box', overflow: 'hidden', fontSize: 14, color: C.fg } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16, flexWrap: 'wrap' } },
          h('div', null,
            h('h2', { style: { margin: 0, fontSize: 20, fontWeight: 600 } }, '工作流编排器'),
            h('p', { style: { margin: '6px 0 0', fontSize: 13, color: C.muted } }, '把节点连成工作流，编译成 DSH 原生脚本运行')
          ),
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h('input', { value: name, onChange: e => setName(e.target.value), style: inputStyle, placeholder: '工作流名称' }),
            h('label', { style: { ...inputStyle, cursor: 'pointer', display: 'inline-flex', alignItems: 'center' } }, '导入', h('input', { type: 'file', accept: '.json', hidden: true, onChange: importDag })),
            btn('导出', exportDag)
          )
        ),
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
              onClick: () => { if (linkFrom.current) doLink(n.id); else setSelected(n.id) },
              style: { padding: 12, marginBottom: 10, border: '1px solid ' + (selected === n.id ? C.brand : C.border), borderLeft: '3px solid ' + (NODE_TYPES.find(t => t.type === n.type)?.color || '#888'), borderRadius: 8, background: C.layer1, cursor: 'pointer' },
            },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('strong', { style: { fontSize: 13 } }, NODE_TYPES.find(t => t.type === n.type)?.label + ' · ' + n.id),
                btn('连线', e => { e.stopPropagation(); linkFrom.current = n.id; setNotice('已选择「' + n.id + '」，点击目标节点完成连线') }, { style: { fontSize: 11, padding: '3px 8px' } })
              ),
              n.type === 'agent' && h('div', { style: { fontSize: 13, marginTop: 8, color: C.muted } }, n.prompt),
              (n.type === 'phase' || n.type === 'log') && h('div', { style: { fontSize: 13, marginTop: 8, color: C.muted } }, n.label)
            )),
            h('div', { style: { fontSize: 12, color: C.muted, marginTop: 10, lineHeight: 1.7 } }, '连线：' + (edges.length ? edges.map(e => e.from + ' → ' + e.to).join('，') : '暂无'))
          ),
          // 右：属性 + 脚本
          h('div', { style: { width: 340, flexShrink: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', paddingLeft: 4 } },
            h('p', { style: section }, '节点属性'),
            cur ? h('div', { style: { marginBottom: 12 } },
              h('div', { style: { fontSize: 12, color: C.muted, marginBottom: 8 } }, '类型：' + cur.type + '　编号：' + cur.id),
              cur.type === 'agent' && h('textarea', { value: cur.prompt || '', onChange: e => updateNode({ prompt: e.target.value }), rows: 4, style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8, resize: 'vertical' } }),
              (cur.type === 'phase' || cur.type === 'log') && h('input', { value: cur.label || '', onChange: e => updateNode({ label: e.target.value }), style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 } }),
              cur.type === 'return' && h('input', { value: JSON.stringify(cur.value || {}), onChange: e => { try { updateNode({ value: JSON.parse(e.target.value) }) } catch {} }, style: { ...inputStyle, width: '100%', boxSizing: 'border-box', marginBottom: 8 } }),
              btn('删除此节点', delNode, { style: { color: '#c0392b' } })
            ) : h('p', { style: { fontSize: 12, color: C.muted } }, '在画布中选中一个节点以编辑'),
            h('p', { style: { ...section, marginTop: 8 } }, '生成的脚本' + (compiled.ok ? '' : '（有错误：' + compiled.errors.join('；') + '）')),
            h('pre', { style: { flex: 1, fontSize: 12, lineHeight: 1.6, background: C.layer2, border: '1px solid ' + C.border, padding: 12, borderRadius: 8, overflow: 'auto', whiteSpace: 'pre-wrap', minHeight: 180, margin: 0 } }, compiled.script || '请先修正图中的错误'),
            h('div', { style: { display: 'flex', gap: 8, marginTop: 10 } },
              btn('复制脚本', copyScript, { disabled: !compiled.ok, style: { background: compiled.ok ? C.btn : 'transparent', color: compiled.ok ? 'var(--dsw-alias-brand-primary-invert, #fff)' : C.muted, border: '1px solid ' + C.border, cursor: compiled.ok ? 'pointer' : 'not-allowed' } }),
              btn('复制调用参数', copyJson, { disabled: !compiled.ok })
            )
          )
        ),
        notice && h('div', { style: { padding: '10px 0', fontSize: 13, color: C.muted } }, notice)
      )
    }

    /* 设置页组件 */
    function SettingsPage() {
      const [defaultName, setDefaultName] = React.useState(settings.defaultName)
      const [showHelp, setShowHelp] = React.useState(settings.showHelp)
      const change = (patch, msg) => { settings = { ...settings, ...patch }; setNotice(msg) }
      const [notice, setNotice] = React.useState('')
      const section = { fontSize: 13, color: C.muted, margin: '0 0 8px' }
      const rowStyle = { padding: '12px 0', borderBottom: '1px solid ' + C.border, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 }
      return h('div', { style: { padding: '8px 0', color: C.fg, fontSize: 14 } },
        h('p', { style: { fontSize: 13, color: C.muted, marginBottom: 12 } }, '可视化 Agent 工作流编排器的设置。这些设置仅保存在当前会话中。'),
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
