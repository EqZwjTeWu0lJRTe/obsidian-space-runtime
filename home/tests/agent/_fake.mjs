// 假 Vault：测试只读写内存里的 Map，不碰真实 Vault。
// adapter 接口按 space-runtime 实际用到的最小集实现（exists/read/write/append/mkdir/stat/list）。

export class FakeAdapter {
	constructor() {
		this.files = new Map();
		this.reads = 0;
		this.stats = 0;
		this.readLog = [];
		this.mtime = new Map();
	}

	/** 目录由文件路径推导：有 `dir/...` 下的文件，就认为 dir 存在。 */
	isFolder(path) {
		const prefix = String(path ?? '').replace(/\/+$/, '');
		if (!prefix) return this.files.size > 0;
		return [...this.files.keys()].some((key) => key.startsWith(`${prefix}/`));
	}

	async exists(path) {
		return this.files.has(path) || this.isFolder(path);
	}

	async read(path) {
		this.reads += 1;
		this.readLog.push(path);
		if (!this.files.has(path)) throw new Error('ENOENT ' + path);
		return this.files.get(path);
	}

	async write(path, text) {
		this.files.set(path, text);
		this.mtime.set(path, (this.mtime.get(path) ?? 0) + 1);
	}

	async append(path, text) {
		this.files.set(path, (this.files.get(path) ?? '') + text);
		this.mtime.set(path, (this.mtime.get(path) ?? 0) + 1);
	}

	async mkdir() {}

	async remove(path) {
		this.files.delete(path);
		this.mtime.delete(path);
	}

	async rmdir(path) {
		const prefix = `${String(path).replace(/\/+$/, '')}/`;
		for (const key of [...this.files.keys()]) {
			if (key === path || key.startsWith(prefix)) {
				this.files.delete(key);
				this.mtime.delete(key);
			}
		}
	}

	async stat(path) {
		this.stats += 1;
		if (this.files.has(path)) {
			const text = this.files.get(path);
			return { type: 'file', size: text.length, mtime: this.mtime.get(path) ?? 0 };
		}
		if (this.isFolder(path)) return { type: 'folder' };
		return null;
	}

	async list(path) {
		const prefix = path ? path.replace(/\/+$/, '') + '/' : '';
		const under = [...this.files.keys()].filter((p) => p.startsWith(prefix));
		const files = under.filter((p) => !p.slice(prefix.length).includes('/'));
		const folders = [
			...new Set(
				under
					.filter((p) => p.slice(prefix.length).includes('/'))
					.map((p) => prefix + p.slice(prefix.length).split('/')[0]),
			),
		];
		return { files, folders };
	}
}

export function makeApp(adapter = new FakeAdapter()) {
	const vault = {
		adapter,
		getName: () => 'test-vault',
		getAbstractFileByPath: (path) => {
			if (adapter.files.has(path)) return { path, extension: path.split('.').pop() };
			// 文件夹也按 Obsidian 的 TFile/TFolder 区分：move 靠 children 判断「目标是目录」。
			if (adapter.isFolder(path)) return { path, children: [] };
			return null;
		},
		create: async (path, text) => {
			adapter.files.set(path, text);
			return { path };
		},
		append: async (file, text) => adapter.append(file.path, text),
		modify: async (file, text) => adapter.files.set(file.path, text),
		createFolder: async () => {},
	};
	const fileManager = {
		trashed: [],
		renamed: [],
		async trashFile(file) {
			fileManager.trashed.push(file.path);
			// 模拟 Obsidian 的本地回收站：保留相对路径，保留正文，方便断言 trashPath。
			adapter.files.set(`.trash/${file.path}`, adapter.files.get(file.path) ?? '');
			adapter.files.delete(file.path);
			adapter.mtime.delete(file.path);
		},
		async renameFile(file, destination) {
			const text = adapter.files.get(file.path) ?? '';
			adapter.files.delete(file.path);
			adapter.files.set(destination, text);
			fileManager.renamed.push([file.path, destination]);
		},
	};
	return {
		vault,
		fileManager,
		workspace: { getActiveFile: () => null },
		plugins: { plugins: { 'space-runtime': { loader: { homeDir: () => 'home' } } } },
	};
}
