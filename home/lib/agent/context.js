// 压缩后的系统提示校验：只检查 messages[0] 是否仍带着记忆锚点与技能段，
// 丢了才做选择性恢复（仅补技能正文），不重写整个 system，避免破坏前缀缓存与规则。

import { formatSkills, listSkills } from './skills.js';

const ANCHOR_TAG = '<memory_anchor';
const SKILLS_TAG = '<skills>';
const ENVIRONMENT_TAG = '<environment>';

function systemText(message) {
	if (!message || message.role !== 'system') return '';
	return typeof message.content === 'string' ? message.content : String(message.content ?? '');
}

/** 把技能段插在环境段之前；没有环境段就追加到末尾。 */
function insertSkills(content, skillsText) {
	if (!skillsText) return content;
	const block = `<skills>${skillsText}\n</skills>`;
	const at = content.indexOf(ENVIRONMENT_TAG);
	if (at >= 0) return `${content.slice(0, at).trimEnd()}\n\n${block}\n\n${content.slice(at)}`;
	return `${content.trimEnd()}\n\n${block}`;
}

/**
 * @param {{ app: object, messages: object[], emit?: (event: object) => void }} options
 * @returns {Promise<object[]>} 修复后的消息列表；没有 system 或无需修复时原样返回。
 */
export async function rebuildContextAfterCompact({ app, messages, emit } = {}) {
	const list = Array.isArray(messages) ? messages : [];
	const system = list.find((message) => message?.role === 'system');
	if (!system) return list;
	const content = systemText(system);
	if (!content) return list;

	const hasAnchor = content.includes(ANCHOR_TAG);
	const hasSkills = content.includes(SKILLS_TAG);
	if (hasAnchor && hasSkills) return list;
	// 非标准 system（自建提示词 / 子 Agent）没有 <rules> 等结构，不动它。
	if (!hasAnchor && !hasSkills && !content.includes('<rules>')) return list;

	let next = content;
	let restoredSkills = false;
	if (!hasSkills) {
		try {
			const skills = await listSkills(app).catch(() => []);
			const text = formatSkills(skills);
			if (text) {
				next = insertSkills(next, text);
				restoredSkills = next !== content;
			}
		} catch {
			/* 技能读取失败时只保留告警，不阻断本轮 */
		}
	}
	if (!hasAnchor) {
		emit?.({
			type: 'context-repair',
			missing: 'memory_anchor',
			message: '压缩后系统提示缺少 <memory_anchor>；已保留现有 system，不再重写整段提示。',
		});
	}
	if (next === content) return list;
	if (restoredSkills) emit?.({ type: 'context-repair', restored: 'skills' });
	const index = list.indexOf(system);
	return list.map((message, i) => (i === index ? { ...message, content: next } : message));
}
