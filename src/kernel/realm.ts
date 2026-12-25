import type { HostRealm } from './types';

const keys = new WeakMap<Document, string>();
let seq = 0;

/** 为某个 Document 生成稳定的 realm key（同一窗口内共享模块缓存）。 */
export function realmFor(doc: Document, win?: Window | null): HostRealm {
	let key = keys.get(doc);
	if (!key) {
		seq += 1;
		key = `realm-${seq}`;
		keys.set(doc, key);
	}
	return { doc, win: win ?? doc.defaultView ?? activeWindow, key };
}
