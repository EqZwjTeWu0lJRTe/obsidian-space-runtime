// 工具元数据的唯一来源：名称、界面标签、提示词说明、是否内部工具、技能分组。
// 工具清单（index.js / agent.js）、系统提示词、灵动岛、后台服务面板都从这里派生，
// 新增工具只改这一处，避免再次出现「面板暂无介绍」「岛上显示英文名」。

export const TOOL_REGISTRY = [
	{
		name: 'readFile',
		label: '读取文件',
		hint: '读取 Vault 内文本文件（支持 offset/limit）；大文件默认只给开头 90 行与末尾 30 行',
		group: 'vault',
		resident: true,
	},
	{
		name: 'writeFile',
		label: '写入文件',
		hint: '创建或整体覆盖文件',
		group: 'vault',
		resident: true,
	},
	{
		name: 'editFile',
		label: '编辑文件',
		hint: '在文件中做精确文本替换（要求唯一，或用 replaceAll）',
		group: 'vault',
	},
	{
		name: 'listFiles',
		label: '浏览目录',
		hint: '列出文件夹内容（可递归到 5 层；超长输出会截断）',
		group: 'vault',
	},
	{
		name: 'searchFiles',
		label: '搜索文件',
		hint: '按关键词或正则搜索 Vault 文本内容，结果按文件归组，默认每文件最多列 10 处（可用 perFile 调整）',
		group: 'vault',
	},
	{
		name: 'run_vault_shell',
		label: '虚拟终端',
		hint: '沙盒命令 grep / tree / move；grep 支持 -E 正则、-l 只列文件、-c 计数、-a 完整清单，均可限定目录或单个文件',
		group: 'vault',
	},
	{
		name: 'trashFile',
		label: '移入回收站',
		hint: '把文件或文件夹移入 Obsidian 回收站（可恢复）；受保护目录不可操作。清理残留用这个，不要用 move 写 .trash',
		group: 'vault',
	},
	{
		name: 'move',
		label: '移动文件',
		hint: '移动或重命名文件，走 Obsidian renameFile，wikilink 引用会按设置同步更新；重命名优先用它',
		group: 'vault',
	},
	{
		name: 'spawn_subagent',
		label: '派遣子 Agent',
		hint: '把子任务与文件清单交给只读子 Agent（隔离上下文）；默认同步返回 500 字结论，async=true 转后台作业',
		group: 'agent',
	},
	{
		name: 'job_status',
		label: '后台作业',
		hint: '查询异步子 Agent 作业的状态与结论，或取消运行中的作业',
		group: 'agent',
	},
	{
		name: 'create_agent_tool',
		label: '创建工具',
		hint: '安全自举：把纯 JS 包装成新工具，语法自测后立即注册并强制存档；连续 3 次失败自动回滚',
		group: 'agent',
	},
	{
		name: 'codemode',
		label: '脚本执行',
		hint: '在隔离沙盒里运行 JS，并行调用只读工具并过滤结果（无网络 / 无 Node；不能写文件）',
		group: 'agent',
	},
	{
		name: 'search_session_history',
		label: '回查历史',
		hint: '在会话原始 JSONL 中检索压缩前的早期内容；最多 10 条、每条 200 字，附路径与行号',
		group: 'agent',
	},
	{
		name: 'readCurrentNote',
		label: '读取当前笔记',
		hint: '读取当前活动笔记的路径与正文',
	},
	{
		name: 'appendToNote',
		label: '追加笔记',
		hint: '向指定笔记追加文本（文件不存在则创建）',
	},
	{
		name: 'findBestMatch',
		label: '匹配笔记',
		hint: '在候选列表里找与查询最接近的一项',
	},
	{
		name: 'askApproval',
		label: '请求确认',
		hint: '弹出审批卡片，收集单选、多选或填空答案',
	},
	{
		name: 'use_skill',
		label: '读取技能',
		hint: '按名称或路径读取技能（Skill）全文与操作步骤',
		group: 'skill',
	},
	{
		name: 'task_start',
		label: '登记任务',
		hint: '开工登记：填写目标与执行计划；写文件前必须先调用',
		group: 'task',
		internal: true,
		resident: true,
	},
	{
		name: 'task_end',
		label: '收尾反思',
		hint: '收尾反思：填写摘要、报错与反思；任务结束前必须调用',
		group: 'task',
		internal: true,
		resident: true,
	},
	{
		name: 'plan_select',
		label: '选择步骤',
		hint: '计划图选择：多个步骤同时就绪时，指定当前执行哪一步',
		group: 'task',
		internal: true,
		resident: true,
	},
	{
		name: 'plan_done',
		label: '完成步骤',
		hint: '计划图推进：把当前步骤标为完成；前置未完成会被拒绝',
		group: 'task',
		internal: true,
		resident: true,
	},
	{
		name: 'plan_skip',
		label: '跳过步骤',
		hint: '计划图跳过：说明原因后跳过某一步；后继仍等其余前置',
		group: 'task',
		internal: true,
		resident: true,
	},
	{
		name: 'load_tools',
		label: '载入工具',
		hint: '按需载入隐藏工具：不带 tool_name 返回可载入清单；带 tool_name 时把该工具 Schema 注入下一轮请求',
		internal: true,
		resident: true,
	},
];

export const TOOL_NAMES = TOOL_REGISTRY.map((tool) => tool.name);

/** 常驻工具：每轮首请求就挂载，首轮 tools 前缀因此保持不变。 */
export const RESIDENT_TOOL_NAMES = TOOL_REGISTRY.filter((tool) => tool.resident).map((tool) => tool.name);

export const TOOL_HINTS = Object.fromEntries(TOOL_REGISTRY.map((tool) => [tool.name, tool.hint]));

export const TOOL_LABELS = Object.fromEntries(TOOL_REGISTRY.map((tool) => [tool.name, tool.label]));

export const INTERNAL_TOOLS = new Set(TOOL_REGISTRY.filter((tool) => tool.internal).map((tool) => tool.name));

/** 技能分组；顺序与注册顺序一致，便于后台服务面板与提示词复用。 */
export const TOOL_GROUPS = {
	vault: {
		description: 'Vault 文件读写与检索（home/lib/agent-tools 自动发现）',
		tools: TOOL_REGISTRY.filter((tool) => tool.group === 'vault').map((tool) => tool.name),
	},
	task: {
		description: '任务生命周期：开工规划、计划图推进与收尾反思',
		tools: TOOL_REGISTRY.filter((tool) => tool.group === 'task').map((tool) => tool.name),
	},
	skill: {
		description: '技能全文读取：按名称或路径取操作说明',
		tools: TOOL_REGISTRY.filter((tool) => tool.group === 'skill').map((tool) => tool.name),
	},
};
