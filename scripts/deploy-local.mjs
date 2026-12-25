// 把构建产物安全地复制到某个库的插件目录。
//   SR_VAULT=<vault 根目录>  → <vault>/.obsidian/plugins/<manifest.id>
//   或 SR_VAULT_PLUGIN_DIR=<插件目录>（显式指定）
// 带安全检查：拒绝根目录 / 仓库自身 / 仓库内部路径。
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));

const explicit = process.env.SR_VAULT_PLUGIN_DIR?.trim();
const vault = process.env.SR_VAULT?.trim();
if (!explicit && !vault) {
	throw new Error('必须设置 SR_VAULT=<vault 根目录> 或 SR_VAULT_PLUGIN_DIR=<插件目录>');
}
if (vault) {
	const v = resolve(vault);
	if (v === parse(v).root) throw new Error(`拒绝部署到文件系统根：${v}`);
}

const target = explicit
	? resolve(explicit)
	: join(resolve(vault), '.obsidian', 'plugins', manifest.id);

if (!isAbsolute(target) || target === parse(target).root || target === root || target.startsWith(root + sep)) {
	throw new Error(`拒绝不安全/无意义的部署目标：${target}`);
}

const artifacts = ['main.js', 'manifest.json', 'styles.css'];
mkdirSync(target, { recursive: true });
for (const name of artifacts) {
	const source = join(root, name);
	if (!existsSync(source)) throw new Error(`缺少构建产物：${source}（先 npm run build）`);
	copyFileSync(source, join(target, name));
}

console.log(`已部署 space-runtime ${manifest.version} → ${target}`);
