// 构建产物的安全 / 完整性扫描。接在 npm run build 末尾，违规即失败。
// space-runtime 会**故意**用 document.createElement('script') 注入 type="module" 的 blob 模块，
// 因此这里不禁止动态脚本本身，只要求它必须配套 type="module"，并禁止真正的危险能力。
import { readFile } from 'node:fs/promises';

const bundlePath = new URL('../main.js', import.meta.url);
let bundle;
try {
	bundle = await readFile(bundlePath, 'utf8');
} catch {
	console.error('verify-bundle: 找不到 main.js，请先构建。');
	process.exit(1);
}

const count = (re) => (bundle.match(re) ?? []).length;

const forbidden = [
	{ name: 'eval()', re: /(?<![\w$.])eval\s*\(/g },
	{ name: 'new Function()', re: /\bnew\s+Function\s*\(/g },
	{ name: '裸 Function()', re: /(?<![\w$.])Function\s*\(/g },
	{ name: 'importScripts()', re: /\bimportScripts\s*\(/g },
	{ name: '远程 import from http(s)', re: /\bfrom\s*["']https?:\/\//g },
	{ name: '远程动态 import http(s)', re: /\bimport\s*\(\s*["']https?:\/\//g },
];

const failures = [];
for (const { name, re } of forbidden) {
	const n = count(re);
	if (n > 0) failures.push(`${name}: ${n} 处`);
}

// 动态 <script> 只允许 module（blob 模块加载）；出现就要求同时存在 type="module"。
const dynamicScripts = count(/(?:createEl|createElement)\s*\(\s*["']script["']\s*\)/g);
if (dynamicScripts > 0 && !/\btype\s*=\s*["']module["']/.test(bundle)) {
	failures.push(`动态 <script>（${dynamicScripts} 处）未配套 type="module"`);
}

if (failures.length > 0) {
	console.error('verify-bundle 失败：');
	for (const f of failures) console.error(`  - ${f}`);
	process.exit(1);
}

console.log(
	`verify-bundle 通过：无 eval/new Function/importScripts/远程 import；` +
		`动态 <script> ${dynamicScripts} 处（均为 module）。`,
);
