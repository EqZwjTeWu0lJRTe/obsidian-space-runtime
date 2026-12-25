// 模板文件服务：所有模板相关的文件读写都在这里，内核只负责传入参数。
// 约定：模板 = 代码副本；不包含 widget 的配置/数据，也不做双向同步。

function adapterOf(app) {
	return app.vault.adapter;
}

function normalizeHome(home) {
	return String(home || 'home').replace(/\\/g, '/').replace(/\/+$/g, '');
}

/** 与内核 loader.spaceDir 保持一致：system 空间在 <home>/system，其余在 <home>/spaces/<id>。 */
function spaceDir(home, spaceId) {
	const root = normalizeHome(home);
	return spaceId === 'system' ? `${root}/system` : `${root}/spaces/${spaceId}`;
}

export function templatePath(app, home, id) {
	return `${normalizeHome(home)}/widget-templates/${id}.js`;
}

export async function templateExists(app, home, id) {
	return adapterOf(app).exists(templatePath(app, home, id));
}

/** 把默认导出里的第一个 id 改掉（用于另存为 xxx-2）。 */
function renameDefaultId(text, nextId) {
	const re = /(export\s+default\s*\{[\s\S]*?\bid\s*:\s*)(['"])[^'"]*\2/;
	if (!re.test(text)) return null;
	return text.replace(re, `$1'${String(nextId).replace(/'/g, "\\'")}'`);
}

async function ensureDir(app, path) {
	if (await adapterOf(app).exists(path)) return;
	try {
		await app.vault.createFolder(path);
	} catch {
		/* 并发创建 */
	}
}

/**
 * 收录：空间 widget → 模板。
 * options: { home, spaceId, id, asId?, overwrite? }
 * 返回 { ok, reason?, path? }；reason: missing-source / exists / rename-failed / error
 */
export async function collect(app, options) {
	const ad = adapterOf(app);
	const home = normalizeHome(options.home);
	const source = `${spaceDir(home, options.spaceId)}/widgets/${options.id}.js`;
	const targetId = options.asId || options.id;
	const target = templatePath(app, home, targetId);
	try {
		if (!(await ad.exists(source))) return { ok: false, reason: 'missing-source' };
		if (!options.overwrite && (await ad.exists(target))) {
			return { ok: false, reason: 'exists', path: target };
		}
		await ensureDir(app, `${home}/widget-templates`);
		let text = await ad.read(source);
		if (targetId !== options.id) {
			const renamed = renameDefaultId(text, targetId);
			if (!renamed) return { ok: false, reason: 'rename-failed' };
			text = renamed;
		}
		await ad.write(target, text);
		return { ok: true, path: target };
	} catch (err) {
		console.error('[template-service] collect failed', err);
		return { ok: false, reason: 'error' };
	}
}

/**
 * 插入：模板 → 空间 widgets（已存在则不覆盖）。
 * options: { home, spaceId, templateId }
 * 返回 { ok, reason?, path?, existed? }
 */
export async function insert(app, options) {
	const ad = adapterOf(app);
	const home = normalizeHome(options.home);
	const source = templatePath(app, home, options.templateId);
	const dir = `${spaceDir(home, options.spaceId)}/widgets`;
	const target = `${dir}/${options.templateId}.js`;
	try {
		if (!(await ad.exists(source))) return { ok: false, reason: 'missing-template' };
		if (await ad.exists(target)) return { ok: true, path: target, existed: true };
		await ensureDir(app, dir);
		await ad.write(target, await ad.read(source));
		return { ok: true, path: target };
	} catch (err) {
		console.error('[template-service] insert failed', err);
		return { ok: false, reason: 'error' };
	}
}

/** 找一个未占用的模板 id（todo-2 / todo-3 …）。 */
export async function nextTemplateId(app, home, id) {
	const ad = adapterOf(app);
	let n = 2;
	while (await ad.exists(templatePath(app, home, `${id}-${n}`))) n += 1;
	return `${id}-${n}`;
}
