// 渐进式工具注入：目录捕获 / 清单 / pending / 追加到 tools 末尾 / 反思跳过。
// 全部用假 runtime，不依赖 Obsidian，也不注册到真实 Agent。

import {
	captureToolCatalog,
	createProgressiveState,
	hiddenTools,
	injectLoadedTools,
	queueDirectToolLoad,
	requestToolLoad,
} from '../../lib/agent/progressive-tools.js';
import { RESIDENT_TOOL_NAMES } from '../../lib/agent/tool-registry.js';
import { check, section } from './_harness.mjs';

section('渐进式工具：常驻 / 隐藏 / 注入');

const registered = new Map();
const runtime = {
	registerTool(def) {
		registered.set(def.name, def);
		return () => registered.delete(def.name);
	},
};
captureToolCatalog(runtime);
runtime.registerTool({ name: 'progResident', description: '常驻', parameters: { type: 'object' } });
runtime.registerTool({
	name: 'progHidden',
	description: '隐藏工具',
	parameters: { type: 'object', properties: { path: { type: 'string' } } },
});
runtime.registerTool({ name: 'load_tools', description: '载入', parameters: { type: 'object' } });

check('常驻名单含 load_tools', RESIDENT_TOOL_NAMES.includes('load_tools'), RESIDENT_TOOL_NAMES.join(','));
check('默认常驻 8 个', RESIDENT_TOOL_NAMES.length === 8, String(RESIDENT_TOOL_NAMES.length));
check('目录捕获后注册的工具', registered.has('progHidden'), [...registered.keys()].join(','));

const hidden = hiddenTools(['progResident']);
check('清单排除常驻与 load_tools', hidden.some((item) => item.name === 'progHidden') && !hidden.some((item) => item.name === 'load_tools'), hidden.map((item) => item.name).join(','));

const run = { progressive: createProgressiveState(['progResident', 'readFile']), events: [], emit(event) { this.events.push(event); } };
const listing = requestToolLoad(run, '');
check('不带名返回清单', listing.includes('progHidden') && !listing.includes('progResident'), listing.split('\n')[0]);

const residentReply = requestToolLoad(run, 'progResident');
check('常驻工具不登记', residentReply.includes('常驻工具') && run.progressive.pending.length === 0, residentReply);

const unknown = requestToolLoad(run, 'progMissing');
check('未知工具给出可载入清单', unknown.includes('未找到') && unknown.includes('progHidden'), unknown);

const base = [
	{ type: 'function', function: { name: 'progResident' } },
	{ type: 'function', function: { name: 'readFile' } },
];
const queued = requestToolLoad(run, 'progHidden');
check('登记 pending', run.progressive.pending.includes('progHidden') && queued.includes('下一轮'), queued);
check('登记发 tool-load 事件', run.events.some((event) => event.type === 'tool-load'), '');

const first = injectLoadedTools(run, { tools: base });
const names = first?.tools?.map((item) => item.function.name) ?? [];
check('注入追加在末尾', names.join(',') === 'progResident,readFile,progHidden', names.join(','));
check('注入不会改动原数组', base.length === 2, String(base.length));
check('注入后清空 pending', run.progressive.pending.length === 0, '');
check('注入发 tool-loaded 事件', run.events.some((event) => event.type === 'tool-loaded'), '');

const second = injectLoadedTools(run, { tools: base });
check('已载入工具持续保留且不重复', second?.tools?.length === 3 && new Set(second.tools.map((item) => item.function.name)).size === 3, '');

run.lifecycle = { reflecting: true };
check('反思回合跳过注入', injectLoadedTools(run, { tools: base }) === null, '');
run.lifecycle = null;

const directRun = { progressive: createProgressiveState(['readFile']), events: [], emit(event) { this.events.push(event); } };
check('直调隐藏工具补登记', queueDirectToolLoad(directRun, 'progHidden') === true && directRun.progressive.pending.includes('progHidden'), '');
check('直调常驻工具不补登记', queueDirectToolLoad(directRun, 'readFile') === false, '');

const plainRun = {};
check('无渐进状态时拒绝载入', requestToolLoad(plainRun, 'progHidden').includes('没有启用'), '');
