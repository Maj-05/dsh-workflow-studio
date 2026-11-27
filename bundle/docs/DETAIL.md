# Workflow Studio

在 DSH 里用**可视化节点**编排多 Agent 工作流。不重造执行引擎——把图形编译成 DSH 原生的
workflow 脚本，复用原生 `workflow` 工具的取消、后台 job 与会话渲染。

## 使用

1. 界面任意处点右下角「⚡ 工作流」按钮打开编辑器
2. 左侧添加节点：Agent / Parallel / Pipeline / Phase / Log / Return
3. 中间画布点选节点；点某节点的「连」再点目标节点即可连线
4. 右侧编辑选中节点的 prompt / 标签 / 返回值，实时预览生成的脚本
5. 点「复制脚本」，粘贴给助手并让它调用 `workflow` 工具运行

## 节点说明

| 节点 | 生成 |
|---|---|
| Agent | `await agent("...")` 启动一个子 agent |
| Parallel | `await parallel([...])` 并行执行其下挂的 agent |
| Pipeline | `await pipeline([...])` 顺序执行 |
| Phase / Log | 进度分组 / 叙述 |
| Return | 脚本最终 JSON 返回值 |

## 边界

- 工作流定义当前保存在编辑器内存里（v1 未做持久化），可复制脚本保存
- 循环依赖会被编译器检测并拒绝
- 子 agent 的能力遵循 DSH 现有工具策略，本插件不绕过任何权限

详见项目根目录 `docs/DESIGN.md`。
