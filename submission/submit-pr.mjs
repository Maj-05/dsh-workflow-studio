// 向 awesome-dsh-plugin 提交 Workflow Studio 的收录 PR。
// 用 GITHUB_TOKEN 环境变量。幂等：若已存在相同 PR 则跳过。
const TOKEN = process.env.GITHUB_TOKEN || process.env.DSH_GITHUB_TOKEN
if (!TOKEN) { console.error('缺少 GITHUB_TOKEN'); process.exit(1) }

const H = {
  Authorization: `Bearer ${TOKEN}`,
  'User-Agent': 'workflow-studio-submitter',
  Accept: 'application/vnd.github+json',
  'Content-Type': 'application/json; charset=utf-8',
}
const API = 'https://api.github.com'
const OWNER = 'Maj-05'
const REPO = 'awesome-dsh-plugin'
const BRANCH = 'add-workflow-studio'
const ENTRY_PATH = 'data/plugins/Maj-05__dsh-workflow-studio.yml'

const ENTRY = [
  'url: https://github.com/Maj-05/dsh-workflow-studio',
  'name: Maj-05/dsh-workflow-studio',
  'category: workflow',
  'description:',
  '  en: Visual Agent workflow editor for DeepSeek Harness. Build a DAG with nine node types in a sidebar panel, compile to native workflow scripts, with local autosave and run history.',
  '  zh: DeepSeek Harness 可视化 Agent 工作流编排器：在侧边栏用九种节点连线构建 DAG，编译成原生 workflow 脚本，支持本地自动保存与运行历史。',
  '',
].join('\n')

async function api(path, opt = {}) {
  const r = await fetch(API + path, { ...opt, headers: { ...H, ...(opt.headers || {}) } })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { data = text }
  if (!r.ok) {
    const err = new Error(`HTTP ${r.status}: ${typeof data === 'object' ? (data.message || JSON.stringify(data)) : data}`)
    err.status = r.status
    throw err
  }
  return data
}

async function main() {
  // 0. 再确认仓库已满 24 小时
  const repo = await api(`/repos/Maj-05/dsh-workflow-studio`)
  const ageH = (Date.now() - new Date(repo.created_at).getTime()) / 3600000
  if (ageH < 24) { console.log(`仓库年龄 ${ageH.toFixed(1)}h < 24h，跳过本次提交`); return }

  // 1. 检查是否已有同名 PR
  const prs = await api(`/repos/${OWNER}/${REPO}/pulls?state=open&per_page=100`)
  const existing = prs.find(p => p.head.ref === BRANCH || p.title.includes('workflow-studio'))
  if (existing) { console.log(`PR 已存在: #${existing.number} ${existing.html_url}`); return }

  // 2. 取 fork 的 main 分支 SHA
  const fork = await api(`/repos/${OWNER}/${REPO}`)
  const branch = fork.default_branch
  const ref = await api(`/repos/${OWNER}/${REPO}/git/ref/heads/${branch}`)
  const sha = ref.object.sha

  // 3. 建分支
  try {
    await api(`/repos/${OWNER}/${REPO}/git/refs`, {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha }),
    })
    console.log(`分支已创建: ${BRANCH}`)
  } catch (e) {
    if (e.status === 422) console.log('分支已存在，复用')
    else throw e
  }

  // 4. 提交条目文件
  await api(`/repos/${OWNER}/${REPO}/contents/${ENTRY_PATH}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: 'Add Maj-05/dsh-workflow-studio to plugin catalog',
      content: Buffer.from(ENTRY, 'utf8').toString('base64'),
      branch: BRANCH,
    }),
  })
  console.log('条目文件已提交')

  // 5. 创建 PR
  const pr = await api(`/repos/awesome-dsh-plugin/${REPO}/pulls`, {
    method: 'POST',
    body: JSON.stringify({
      title: 'Add dsh-workflow-studio (visual Agent workflow editor)',
      head: `${OWNER}:${BRANCH}`,
      base: branch,
      body: [
        'Adds **Maj-05/dsh-workflow-studio** to the plugin catalog.',
        '',
        '- Visual Agent workflow editor: build a DAG with nine node types in a DSH sidebar panel, compiled to native workflow scripts.',
        '- Local autosave (localStorage), run history (last 60), Chinese UI and settings page.',
        '- Root `package.json` declares `dsh.bundle`; repo carries the `dsh-plugin` topic.',
        '',
        'Entry file: `data/plugins/Maj-05__dsh-workflow-studio.yml` (category: workflow).',
      ].join('\n'),
    }),
  })
  console.log(`PR 已创建: #${pr.number} ${pr.html_url}`)
}

main().catch(e => { console.error('提交失败:', e.message); process.exit(1) })
