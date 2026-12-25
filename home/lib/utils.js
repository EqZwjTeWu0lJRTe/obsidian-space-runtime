// 共享工具。widget 可直接 `import { formatDate } from 'lib/utils.js'`
// （loader 会自动解析 vault 内相对路径 / home 根路径并热重载）。
export function formatDate(date) {
	const d = date instanceof Date ? date : new Date(date);
	const pad = (n) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function elide(text, max = 40) {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}
