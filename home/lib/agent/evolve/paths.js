// 认知演化引擎的路径与目录布局。
// 数据放在 home/system/memory/cognition/，演化历史与快照放在 home/system/memory/history/。

import { ensureFolder } from '../vault-io.js';
import { memoryRoot, monthKey } from '../../memory/paths.js';

export function cognitionRoot(app) {
	return `${memoryRoot(app)}/cognition`;
}

export function coreDir(app) {
	return `${cognitionRoot(app)}/core`;
}

export function categoryDir(app) {
	return `${cognitionRoot(app)}/category`;
}

export function basicDir(app) {
	return `${cognitionRoot(app)}/basic`;
}

export function auditDir(app) {
	return `${cognitionRoot(app)}/audit`;
}

export function versionPath(app) {
	return `${cognitionRoot(app)}/version.json`;
}

/** 认知总览：把三层节点按多级标题串成一份可读笔记，供人看与本地图谱。 */
export function overviewPath(app) {
	return `${cognitionRoot(app)}/认知图谱总览.md`;
}

export function taxonomyPath(app) {
	return `${cognitionRoot(app)}/error-taxonomy.json`;
}

export function errorStatePath(app) {
	return `${cognitionRoot(app)}/error-state.json`;
}

export function distilledPath(app) {
	return `${cognitionRoot(app)}/distilled.json`;
}

export function auditPath(app, month = monthKey()) {
	return `${auditDir(app)}/audit-${month}.jsonl`;
}

/** 与旧记忆引擎共用同一个锚点文件；新引擎只扩展字段，不删旧字段。 */
export function activeAnchorPath(app) {
	return `${memoryRoot(app)}/active_anchor.json`;
}

export function historyRoot(app) {
	return `${memoryRoot(app)}/history`;
}

/* 架构演化：工具 / 环境层问题单独成线，不混进认知标签状态机。 */
export function architectureRoot(app) {
	return `${memoryRoot(app)}/architecture`;
}

export function architectureStatePath(app) {
	return `${architectureRoot(app)}/state.json`;
}

export function architectureRepairPath(app, month = monthKey()) {
	return `${architectureRoot(app)}/repairs-${month}.jsonl`;
}

export function historyDir(app, stamp) {
	return `${historyRoot(app)}/${stamp}`;
}

export function nodePath(app, level, file) {
	const dir = level === 'core' ? coreDir(app) : level === 'category' ? categoryDir(app) : basicDir(app);
	return `${dir}/${file}`;
}

export async function ensureCognitionLayout(app) {
	const root = cognitionRoot(app);
	await ensureFolder(app, `${root}/core`);
	await ensureFolder(app, `${root}/category`);
	await ensureFolder(app, `${root}/basic`);
	await ensureFolder(app, `${root}/audit`);
	await ensureFolder(app, historyRoot(app));
	return root;
}
