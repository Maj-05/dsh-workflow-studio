# Workflow Studio · 设计文档

## 定位

**给 DSH 原生 workflow 能力做一个可视化编排前端。** 不重造执行引擎——DSH 已经有
`ctx.workflowEngine.start()` 和 `workflow` 工具，原生 workflow 是 JS 脚本
（`agent()` / `parallel()` / `pipeline()` / `phase()` / `log()`）。

本插件做的是：

```
可视化 DAG 编辑器  ──编译──▶  原生 workflow JS 脚本  ──执行──▶  ctx.workflowEngine.start()
   (Client 插件)         (共享 compiler.js)              (Host @Remote)
```

## 为什么不另起炉灶

调研确认（基于当前安装版本）：

- `@deepseek-ai/dsh-workflow` 定义 `ctx.workflowEngine`，`start(request)` 返回 `WorkflowRun`
- `@deepseek-ai/dsh-tool-workflow` 提供 `workflow` 工具，参数 `meta` / `script` / `args` / `run_in_background`
- workflow 脚本是 plain JS body（顶层 await，结尾 `return <json>`）
- 生命周期事件 `workflow/start` / `phase` / `log` / `agent-start` / `agent-end` / `end`

因此本插件是**编译器 + UI**，复用原生执行、取消、后台 job、Chat 里的 `workflow-run` 渲染。

## 节点模型

| 节点 | 编译为 | 说明 |
|---|---|---|
| Agent | `await agent(prompt, opts)` | 启动一个子 agent，返回其文本/结构化结果 |
| Parallel | `await parallel([...])` | 并行执行其下游分支 |
| Pipeline | `await pipeline([...])` | 顺序执行其下游分支，前一步结果传给后一步 |
| Phase | `phase(title)` | 给观察者的进度分组，无执行语义 |
| Log | `log(msg)` | 进度叙述 |
| Return | `return <expr>` | 脚本最终 JSON 值 |

连线表示数据流/依赖关系。编译器做拓扑排序，处理循环检测。

## 架构

```
src/
├── compiler.js       纯 JS：DAG(JSON) → { meta, script, args }  （Node 可测）
├── host.js           Host apply()：注册 @Remote 服务 run/list/save + agent 工具
└── client.js         Client 模块：shell.overlay 里的 React DAG 编辑器
bundle/
├── package.json      dsh.bundle.patch + dsh.client 声明
├── cordis.patch.yml  插入 @local/workflow-studio 行
├── locale/zh-CN.json 文案
├── icon.svg
└── docs/DETAIL.md
tests/
└── compiler.test.mjs 编译器的单元测试
```

## 数据流

1. 用户在 Client 编辑器里拖节点、连线、填 prompt
2. Client 调 `compiler.js` 把 DAG 编成 workflow 脚本（本地即时预览）
3. 点「运行」→ Client 通过 `ctx.remote.workflowStudio.run({dag})` 调 Host
4. Host 用同一份 compiler 编译 → `ctx.workflowEngine.start({script, meta, parent})`
5. Host 订阅 `workflow/*` 事件，通过 Remote 事件推给 Client 显示实时进度
6. 运行结束，结果进入会话（workflow-run Chat 节点原生渲染）

## 边界 / 非目标（v1）

- 不做服务端持久化数据库；工作流定义存在浏览器 localStorage，可导出 JSON
- 不做用户间共享（后续可加）
- 不做权限/审批绕过；workflow 子 agent 的能力遵循 DSH 现有策略
- 复杂分支（条件/循环）v1 只编译为固定结构，不做图灵完备编辑器

## 验证策略

- compiler 用 Node 单测覆盖：线性 pipeline、parallel 分支、循环检测、脚本合法性
- Host/Client 语法检查
- 安装 bundle 需要用户重启 DSH 后在浏览器确认（我无法代替重启）
