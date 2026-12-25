#!/usr/bin/env node
// 架构图一致性检查：
// 1) manifest 登记的图是否都在索引里、标题是否存在；
// 2) 图引用的文件/目录是否存在；
// 3) 关键锚点（类名/导出函数）是否还在源码里；
// 4) 引用文件在 verified 之后是否改过；
// 5) mermaid 围栏是否闭合、图标题与块数量是否匹配。
//
// 用法：
//   node home/tests/architecture/check.mjs
//   node home/tests/architecture/check.mjs --strict   # WARN 也算失败
//   SPACE_RUNTIME_KERNEL_ROOT=/path/to/plugin node ...  # 覆盖 manifest.kernelRoot

import { readFile, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	parseSimpleFrontmatter,
	extractHeadings,
	extractMermaidBlocks,
	extractWikiLinks,
	todayIso,
	mtimeDate,
	isIsoDate,
	daysBetween,
	normalizeLinkTarget,
} from '../../lib/architecture.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const vaultRoot = path.resolve(here, '../../..');
const homeDir = path.join(vaultRoot, 'home');
const indexPath = path.join(homeDir, 'ARCHITECTURE.md');
const manifestPath = path.join(homeDir, 'architecture', 'manifest.json');
const strict = process.argv.includes('--strict');

const failures = [];
const warnings = [];
const touched = new Set();

function fail(message, id = 0) {
	failures.push(message);
	if (id) touched.add(id);
}

function warn(message, id = 0) {
	warnings.push(message);
	if (id) touched.add(id);
}

async function readText(abs) {
	return readFile(abs, 'utf8');
}

async function pathExists(abs) {
	try {
		await stat(abs);
		return true;
	} catch {
		return false;
	}
}

function absForRef(ref, kernelRoot) {
	if (ref.startsWith('src/')) {
		return kernelRoot ? path.join(kernelRoot, ref) : null;
	}
	if (ref.startsWith('home/')) return path.join(vaultRoot, ref);
	return path.join(vaultRoot, ref);
}

/** 收集一个文件或目录（目录只展开直接子文件中的 .js/.ts）。 */
async function collectRef(ref, kernelRoot) {
	const abs = absForRef(ref, kernelRoot);
	if (!abs) return { ref, skippedKernel: true };
	let info;
	try {
		info = await stat(abs);
	} catch {
		return { ref, missing: true, abs };
	}
	if (!info.isDirectory()) {
		try {
			return { ref, abs, files: [abs], text: await readText(abs), mtime: info.mtimeMs };
		} catch {
			return { ref, missing: true, abs };
		}
	}
	let entries;
	try {
		entries = await readdir(abs, { withFileTypes: true });
	} catch {
		return { ref, missing: true, abs };
	}
	const files = entries
		.filter((entry) => entry.isFile() && /\.(m?js|ts)$/i.test(entry.name))
		.map((entry) => path.join(abs, entry.name))
		.sort();
	if (files.length === 0) return { ref, emptyDir: true, abs };
	let text = '';
	let mtime = info.mtimeMs;
	for (const file of files) {
		text += `\n/* ${file} */\n${await readText(file)}`;
		const fileInfo = await stat(file);
		if (fileInfo.mtimeMs > mtime) mtime = fileInfo.mtimeMs;
	}
	return { ref, abs, files, text, mtime };
}

/** 把索引里的链接路径解析成实际 .md 文件。 */
async function resolveNote(linkPath) {
	const base = normalizeLinkTarget(linkPath);
	const candidates = base.startsWith('home/')
		? [path.join(vaultRoot, `${base}.md`), path.join(vaultRoot, base)]
		: [path.join(homeDir, `${base}.md`), path.join(vaultRoot, `${base}.md`)];
	for (const candidate of candidates) {
		if (await pathExists(candidate)) return candidate;
	}
	return null;
}

async function main() {
	let manifest;
	try {
		manifest = JSON.parse(await readText(manifestPath));
	} catch (err) {
		console.error(`无法读取 manifest：${manifestPath}\n${err.message}`);
		process.exit(1);
	}
	const diagrams = Array.isArray(manifest.diagrams) ? manifest.diagrams : [];
	let kernelRoot = process.env.SPACE_RUNTIME_KERNEL_ROOT || String(manifest.kernelRoot ?? '').trim();
	if (kernelRoot && !path.isAbsolute(kernelRoot)) kernelRoot = path.resolve(vaultRoot, kernelRoot);
	// 仓库式布局（src/ 与 home/ 同级）：未显式配置时自动指向库根，方便本地跑检查。
	if (!kernelRoot && (await pathExists(path.join(vaultRoot, 'src', 'kernel', 'loader.ts')))) {
		kernelRoot = vaultRoot;
	}
	const maxAgeDays = Number(manifest.maxAgeDays) || 30;
	const today = todayIso();

	if (diagrams.length === 0) fail('manifest.json 没有登记任何图');

	const seenIds = new Set();
	const seenHeadings = new Set();
	for (const diagram of diagrams) {
		const id = Number(diagram.id);
		if (!Number.isFinite(id) || id <= 0) {
			fail(`manifest 图 id 无效：${JSON.stringify(diagram.id)}`);
			continue;
		}
		if (seenIds.has(id)) fail(`manifest 图 id 重复：${id}`);
		seenIds.add(id);
		if (!diagram.file || !diagram.heading) {
			fail(`图 ${id} 缺少 file 或 heading`, id);
			continue;
		}
		const key = `${diagram.file}#${diagram.heading}`;
		if (seenHeadings.has(key)) fail(`图 ${id} 的 file#heading 重复：${key}`, id);
		seenHeadings.add(key);
	}

	// ---- 索引 ----
	let indexText = '';
	try {
		indexText = await readText(indexPath);
	} catch {
		fail(`索引不存在：${indexPath}`);
	}
	const indexLinks = extractWikiLinks(indexText).filter((link) => link.heading);
	const indexSet = new Set(
		indexLinks.map((link) => `${normalizeLinkTarget(link.path)}#${link.heading}`),
	);
	const checkedLinks = new Set();
	for (const link of indexLinks) {
		const key = `${link.path}#${link.heading}`;
		if (checkedLinks.has(key)) continue;
		checkedLinks.add(key);
		const abs = await resolveNote(link.path);
		if (!abs) {
			fail(`索引链接目标不存在：[[${link.path}#${link.heading}]]`);
			continue;
		}
		const text = await readText(abs);
		const headings = extractHeadings(text).map((item) => item.text);
		if (!headings.includes(link.heading)) {
			fail(`索引标题不存在：[[${link.path}#${link.heading}]]`);
		}
	}

	// ---- 每个主题文件：frontmatter、标题、mermaid 块 ----
	const files = new Map();
	for (const diagram of diagrams) {
		const id = Number(diagram.id) || 0;
		const abs = path.join(vaultRoot, diagram.file);
		if (!(await pathExists(abs))) {
			fail(`图 ${id} 主题文件不存在：${diagram.file}`, id);
			continue;
		}
		let text = files.get(abs);
		if (text === undefined) {
			text = await readText(abs);
			files.set(abs, text);
		}
		const headings = extractHeadings(text);
		if (!headings.some((item) => item.text === diagram.heading)) {
			fail(`图 ${id} 标题不存在：${diagram.file}#${diagram.heading}`, id);
		}
		if (!indexSet.has(`${normalizeLinkTarget(diagram.file)}#${diagram.heading}`)) {
			fail(`图 ${id} 未登记在 ARCHITECTURE.md 图索引`, id);
		}
		const frontmatter = parseSimpleFrontmatter(text);
		if (!isIsoDate(frontmatter.verified)) {
			fail(`${diagram.file} 缺少 verified 日期（YYYY-MM-DD）`, id);
		}
		if (!isIsoDate(diagram.verified)) {
			fail(`manifest 图 ${id} 缺少 verified 日期`, id);
		}
		if (
			isIsoDate(frontmatter.verified) &&
			isIsoDate(diagram.verified) &&
			frontmatter.verified !== diagram.verified
		) {
			fail(
				`图 ${id} verified 不一致：文件 ${frontmatter.verified} / manifest ${diagram.verified}`,
				id,
			);
		}
		const age = daysBetween(diagram.verified, today);
		if (!Number.isNaN(age) && age > maxAgeDays) {
			warn(`图 ${id} 已 ${age} 天未复核（上限 ${maxAgeDays} 天）`, id);
		}
	}

	for (const [abs, text] of files) {
		const rel = path.relative(vaultRoot, abs);
		const diagramHeadings = extractHeadings(text).filter(
			(item) => item.level === 2 && item.text.startsWith('图 '),
		);
		const blocks = extractMermaidBlocks(text);
		if (blocks.some((block) => block.unclosed)) {
			fail(`${rel} 有未闭合的 mermaid 围栏`);
		}
		const registered = diagrams.filter((diagram) => diagram.file === rel);
		if (diagramHeadings.length !== registered.length) {
			fail(
				`${rel} 图标题 ${diagramHeadings.length} 个，manifest 登记 ${registered.length} 个`,
			);
		}
		const registeredHeadings = new Set(registered.map((diagram) => diagram.heading));
		for (const heading of diagramHeadings) {
			if (!registeredHeadings.has(heading.text)) {
				fail(`${rel} 有未登记的图：${heading.text}`);
			}
		}
		if (blocks.length !== diagramHeadings.length) {
			fail(
				`${rel} mermaid 块 ${blocks.length} 个，图标题 ${diagramHeadings.length} 个`,
			);
		}
	}

	// ---- 每个图的引用与锚点 ----
	for (const diagram of diagrams) {
		const id = Number(diagram.id) || 0;
		if (!diagram.file || !diagram.heading) continue;
		if (id && touched.has(id)) {
			// 前面的结构错误已经记过；仍然继续查引用，便于一次看全。
		}
		const collected = [];
		let kernelSkipped = false;
		for (const ref of Array.isArray(diagram.refs) ? diagram.refs : []) {
			const item = await collectRef(ref, kernelRoot);
			if (item.skippedKernel) {
				kernelSkipped = true;
				warn(`图 ${id} 跳过内核引用（kernelRoot 不可用）：${ref}`, id);
				continue;
			}
			if (item.missing) {
				fail(`图 ${id} 引用不存在：${ref}`, id);
				continue;
			}
			if (item.emptyDir) {
				warn(`图 ${id} 引用目录为空：${ref}`, id);
				continue;
			}
			collected.push(item);
			if (isIsoDate(diagram.verified) && mtimeDate(item.mtime) > diagram.verified) {
				warn(
					`图 ${id} 依赖自 ${diagram.verified} 后改动：${ref}（请复核）`,
					id,
				);
			}
		}
		const joined = collected.map((item) => item.text).join('\n');
		for (const anchor of Array.isArray(diagram.anchors) ? diagram.anchors : []) {
			if (!joined.includes(anchor)) {
				if (kernelSkipped) warn(`图 ${id} 内核引用被跳过，锚点未核对：${anchor}`, id);
				else fail(`图 ${id} 锚点丢失：${anchor}`, id);
			}
		}
	}

	// ---- 输出 ----
	const okCount = diagrams.filter((diagram) => !touched.has(Number(diagram.id))).length;
	console.log(`架构检查：${diagrams.length} 图 / ${files.size} 个主题文件`);
	for (const message of failures) console.log(`FAIL ${message}`);
	for (const message of warnings) console.log(`WARN ${message}`);
	if (failures.length === 0 && warnings.length === 0) {
		console.log('全部通过。');
	} else {
		console.log(
			`${okCount}/${diagrams.length} 图无问题，${failures.length} FAIL，${warnings.length} WARN。`,
		);
	}
	if (failures.length > 0 || (strict && warnings.length > 0)) {
		process.exitCode = 1;
	}
}

await main();
