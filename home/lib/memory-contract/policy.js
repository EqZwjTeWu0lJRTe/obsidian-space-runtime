// 记忆契约的公共常量：两端（Claude hook 与 space-runtime Agent）共用同一套策略。
// 这里只放数字与名单，不放任何一端的存储内容。

export const CONTRACT_VERSION = 1;

/** 每个存储的根目录（Vault 相对路径）。两库完全隔离，互不读取。 */
export const STORE_ROOTS = {
	claude: '.claude/memory',
	agent: 'home/agent-memory',
};

export const DEFAULT_BUDGET_TOKENS = 1200;
export const MEMORY_MODES = Object.freeze(['off', 'shadow', 'inject']);
export const DEFAULT_MEMORY_PACK = Object.freeze({ mode: 'shadow', budgetTokens: DEFAULT_BUDGET_TOKENS });
export const MAX_MODULES = 3;
export const SECTION_THRESHOLD_TOKENS = 600;
export const SECTION_BUDGET_TOKENS = 400;
export const MIN_SCORE = 3;
export const MAX_MODULE_CHARS = 40000;
export const MAX_KEYWORDS = 32;
export const MAX_PATHS = 16;
export const MAX_TOOLS = 12;
export const MAX_NEGATIVE = 20;

/** 常见工具名：从正文里识别硬触发信号，不要求模块手写。 */
export const KNOWN_TOOLS = [
	'readFile',
	'writeFile',
	'editFile',
	'appendToNote',
	'readCurrentNote',
	'findBestMatch',
	'searchFiles',
	'listFiles',
	'listFolder',
	'move',
	'delete',
	'run_vault_shell',
	'obsidian',
	'load_tools',
	'use_skill',
	'task_start',
	'task_end',
	'create_agent_tool',
	'job_status',
	'search_session_history',
	'askApproval',
	'codemode',
];

/** 注入模式：off 关闭；shadow 只路由并写日志；inject 才把记忆包放进请求。 */
export function normalizeMemoryMode(value, fallback = DEFAULT_MEMORY_PACK.mode) {
	const mode = String(value ?? '').trim().toLowerCase();
	return MEMORY_MODES.includes(mode) ? mode : fallback;
}

/** 解析 `memoryPack: { mode, budgetTokens }`；预算限制在 200–4000，默认影子模式。 */
export function resolveMemoryPack(raw = {}) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const mode = normalizeMemoryMode(source.mode);
	const parsed = Number(source.budgetTokens);
	const budgetTokens = Number.isFinite(parsed)
		? Math.min(4000, Math.max(200, Math.floor(parsed)))
		: DEFAULT_MEMORY_PACK.budgetTokens;
	return Object.freeze({ mode, budgetTokens });
}

/** 分支路径的默认优先级：规则 > 领域 > 背景。 */
export function defaultPriority(id) {
	const value = String(id ?? '');
	if (value === 'core') return 100;
	if (value.startsWith('rules/')) return 10;
	if (value.startsWith('domain/')) return 5;
	if (value.startsWith('background/')) return 3;
	return 1;
}
