# Workflow Studio

给 **DeepSeek Harness (DSH)** 做的可视化 Agent 工作流编排器。

用图形节点编排多 Agent 工作流，编译成 DSH **原生** workflow 脚本执行——不重造执行引擎，复用原生 `workflow` 工具的取消、后台 job 与会话渲染。

## 为什么这样做

调研当前 DSH 安装版本确认：原生就有 `ctx.workflowEngine.start()` 和 `workflow` 工具，workflow 脚本是 plain JS（顶层 await，结尾 return JSON），hooks 有 `agent()` / `parallel()` / `pipeline()` / `phase()` / `log()`。

所以本项目定位为**编译器 + 可视化前端**：

```
DAG 编辑器(Client)  →  compiler.js  →  原生 workflow 脚本  →  workflow 工具执行
```

## 功能

- 侧边栏「工作流」面板
- 9 种节点：Agent / Parallel / Pipeline / Phase / Log / Return / Condition / JS / Shell
- 点击连线构建 DAG，实时预览生成的脚本
- 编译器检测环、校验语法、生成 meta
- 一键复制脚本，交给助手调用原生 `workflow` 工具运行

## 安装

`bundle/` 是标准 DSH bundle。通过 **插件 → 添加插件** 选择 `bundle/` 目录安装，然后重启 DSH。安装后从侧边栏打开「工作流」。

## 开发

```bash
node --test tests/        # 编译器单测
node --check src/client.js
```

编译器在 `src/compiler.js`（纯 JS，Node 可测），Client 里内联了同逻辑副本（模块加载器限制）。

## 边界

- 编辑后自动保存到当前浏览器同源 localStorage（ws.flow，明文）。编译出错时暂停保存，关闭前请修正。存储损坏时保留原数据，可确认导入有效文件恢复。
- 导出 JSON 使用 version 1，兼容原来无版本的 name、nodes、edges 文件。导入会要求确认替换，请先导出备份。仅导入可信来源，运行前检查脚本和命令。
- 循环依赖会被编译器拒绝
- 子 agent 能力遵循 DSH 现有工具策略，不绕过权限

## 许可

MIT

### v1.0.1 连线规则

- 合流节点等待全部前置节点完成，只执行一次。同一个条件块内也可合流。
- 不同条件范围的节点请分别连接独立的后续节点。并行或流水线组的直属 Agent 只接受该组的入边，其他依赖请连到组前。组内 Agent 保留 schema。
- Return 会结束脚本，不能再向后连线。旧草稿中遇到这些冲突时，面板保留画布并暂停自动保存，请按节点编号修正后再复制脚本。

### v1.1.0 撤销与重做

- 用面板上的「撤销」「重做」恢复节点增删、连线、工作流名称和节点参数。删除节点及其关联连线算一步，同一输入框连续修改合并为一步。撤销后新建修改会清空重做记录。
- 面板内可用 Ctrl / ⌘ + Z 撤销，Ctrl / ⌘ + Shift + Z 或 Ctrl + Y 重做。输入框保留原生快捷键。
- 最近 50 步只保留在当前面板内存中。刷新、重新挂载面板或确认导入有效文件后清空，取消或导入失败不影响历史。设置、复制记录和导入替换不支持撤销。
- 撤销或重做后重新检查工作流。存在编译错误时暂停保存，原本损坏的草稿仍受保护。

### v1.2.0 编译诊断

面板在节点属性上方显示编译错误及相关连线。点击「选中」可查看对应节点的属性，同时取消尚未完成的连线操作。选中不修改图，也不占用撤销记录。循环依赖每次展示一条真实环路，修正后重新检查。生成脚本的整体语法错误没有可靠的节点位置时，只显示错误消息。

编译器保留原有的 `errors` 字符串数组，另返回同序的 `diagnostics`。每项包含 `message`、`targets`（节点的 `id` 和 `type`）及 `edges`（连线的 `from` 和 `to`）。无可靠定位信息时相应数组为空。
