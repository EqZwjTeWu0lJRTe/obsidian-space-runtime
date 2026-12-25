// home/lib/vendor/sqljs.js — sql.js 的 ESM 适配层
//
// 为什么需要它：sql-wasm.js 的胶水代码默认按「脚本所在目录」推断 .wasm 路径
// （locateFile → 相对 blob URL），而在内核里模块是以 blob URL 加载的，没有目录，
// 于是 fetch .wasm 会失败。这里改为从 vault 读出 .wasm 的字节，走 `wasmBinary`
// 直接喂给 emscripten，完全绕开路径解析与网络。
//
// 用法：
//   import loadSql from 'lib/vendor/sqljs.js';
//   const SQL = await loadSql(api);            // api = widget 的 api
//   const db  = new SQL.Database();            // 新建内存库
//   const db2 = new SQL.Database(bytes);       // 打开已有库(Uint8Array)
//   db.run('create table t(a)'); db.exec('select * from t');
//
// 结果只在首次调用时读盘 + 实例化，之后返回同一实例（SQL 类本身无状态，可复用）。
import initSqlJs from './sql-wasm.js';

// 相对 vault 根的规范化路径（core adapter 用 vault 根相对路径，无前导斜杠）。
const WASM_PATH = 'home/lib/vendor/sql-wasm.wasm';

let cached = null;

/** @param {{app: import('obsidian').App}} api widget api（仅用到 api.app） */
export default async function loadSql(api) {
	if (cached) return cached;
	const bin = await api.app.vault.adapter.readBinary(WASM_PATH);
	cached = await initSqlJs({ wasmBinary: bin });
	return cached;
}

export { initSqlJs, WASM_PATH };
