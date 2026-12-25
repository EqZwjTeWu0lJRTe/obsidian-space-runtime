// 双轨事实落盘与读取。
// 事实文件按天统计：每条记录带本地 date 字段，避免 ISO UTC 跨时区把「今天」算错。

import { localDate } from '../agent/text.js';
import {
	appendJsonLine,
	clusterPath,
	evolutionPath,
	factsPath,
	gatekeeperPath,
	legacyEvolutionPath,
	legacyFactsPath,
	legacyGatekeeperPath,
	readJsonLines,
	recentMonths,
} from './paths.js';

// 读取时合并最近 6 个月（当前月优先），再并上旧版单文件，保证跨月后历史仍可见。
const READ_MONTHS = 6;
const READ_CHARS = 4000000;

async function readMerged(app, pathFor, legacyPath, maxChars = READ_CHARS) {
	const rows = [];
	for (const month of recentMonths(READ_MONTHS)) {
		const part = await readJsonLines(app, pathFor(month), maxChars);
		if (part.length) rows.push(...part);
	}
	if (legacyPath) {
		const legacy = await readJsonLines(app, legacyPath, maxChars);
		if (legacy.length) rows.push(...legacy);
	}
	rows.sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
	return rows;
}

function stamp(fact) {
	return { date: localDate(), at: new Date().toISOString(), ...fact };
}

export function appendFact(app, track, fact) {
	return appendJsonLine(app, factsPath(app, track), stamp(fact));
}

export function appendGatekeeper(app, fact) {
	return appendJsonLine(app, gatekeeperPath(app), stamp(fact));
}

export function appendEvolution(app, fact) {
	return appendJsonLine(app, evolutionPath(app), stamp(fact));
}

export function appendCluster(app, fact) {
	return appendJsonLine(app, clusterPath(app), stamp(fact));
}

export async function readTrack(app, track, maxChars) {
	return readMerged(
		app,
		(month) => factsPath(app, track, month),
		legacyFactsPath(app, track),
		maxChars,
	);
}

export function countRows(agentRows, userRows) {
	const today = localDate();
	let agentCount = 0;
	let userCount = 0;
	let lastAt = '';
	for (const row of agentRows) {
		if (row.date === today) agentCount += 1;
		if (String(row.at ?? '') > lastAt) lastAt = String(row.at ?? '');
	}
	for (const row of userRows) {
		if (row.date === today) userCount += 1;
		if (String(row.at ?? '') > lastAt) lastAt = String(row.at ?? '');
	}
	return { agent: agentCount, user: userCount, lastAt };
}

export async function countToday(app) {
	const [agent, user] = await Promise.all([readTrack(app, 'agent'), readTrack(app, 'user')]);
	return countRows(agent, user);
}

export async function recentGatekeeper(app, limit = 5) {
	const rows = await readMerged(
		app,
		(month) => gatekeeperPath(app, month),
		legacyGatekeeperPath(app),
		400000,
	);
	return rows.slice(-Math.max(1, limit)).reverse();
}

export async function recentEvolutions(app, limit = 5) {
	const rows = await readMerged(
		app,
		(month) => evolutionPath(app, month),
		legacyEvolutionPath(app),
		400000,
	);
	return rows.slice(-Math.max(1, limit)).reverse();
}

/** 取最近的高权重用户事实，供子 Agent 推演用户画像。 */
export async function recentUserContext(app, limit = 12, minWeight = 0.2) {
	const rows = await readTrack(app, 'user', 400000);
	const picked = [];
	for (let i = rows.length - 1; i >= 0 && picked.length < limit; i -= 1) {
		const row = rows[i];
		if (Number(row.weight ?? 0) < minWeight) continue;
		picked.push(row);
	}
	return picked.reverse();
}

/** 事件簇单独一本日志：原始用户事实保留，但面板只展示这一层。 */
export async function readClusters(app, maxChars = 800000) {
	return readMerged(app, (month) => clusterPath(app, month), null, maxChars);
}

export async function recentClusters(app, limit = 30) {
	const rows = await readClusters(app);
	return rows.slice(-Math.max(1, limit)).reverse();
}

/** 取最近的高权重事件簇，供认知演化使用。 */
export async function recentClusterContext(app, limit = 10, minWeight = 0.15) {
	const rows = await readClusters(app, 400000);
	const picked = [];
	for (let i = rows.length - 1; i >= 0 && picked.length < limit; i -= 1) {
		const row = rows[i];
		if (Number(row.weight ?? 0) < minWeight) continue;
		picked.push(row);
	}
	return picked.reverse();
}
