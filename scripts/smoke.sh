#!/usr/bin/env bash
# 冒烟测试：改内核后跑一遍，确认三宿主 / 状态 / 布局 / 模块复用没被弄坏。
#
# 前置：Obsidian 已打开、测试库为当前库、已启用 space-runtime、obsidian CLI 可用。
# 用法：  bash scripts/smoke.sh
#        VAULT=<test-vault> PLUGIN_ID=space-runtime bash scripts/smoke.sh
set -uo pipefail

PLUGIN_ID="${PLUGIN_ID:-space-runtime}"
VAULT="${VAULT:-}"

pass=0
fail=0

obs() {
	if [ -n "$VAULT" ]; then
		obsidian vault="$VAULT" "$@"
	else
		obsidian "$@"
	fi
}

# assert_eval <名称> <eval 代码> <期望正则（匹配 `=> 值`）>
assert_eval() {
	local name="$1" code="$2" pattern="$3" out
	out="$(obs eval code="$code" 2>&1 || true)"
	if printf '%s' "$out" | grep -Eq "$pattern"; then
		printf 'PASS  %s\n' "$name"
		pass=$((pass + 1))
	else
		printf 'FAIL  %s\n      got: %s\n' "$name" "$out"
		fail=$((fail + 1))
	fi
}

# assert_ok <名称> <shell 命令...>  —— 命令退出码为 0 即通过
assert_ok() {
	local name="$1"
	shift
	if "$@" >/dev/null 2>&1; then
		printf 'PASS  %s\n' "$name"
		pass=$((pass + 1))
	else
		printf 'FAIL  %s\n' "$name"
		fail=$((fail + 1))
	fi
}

echo "== 重载插件 $PLUGIN_ID =="
obs plugin:reload id="$PLUGIN_ID" >/dev/null 2>&1 || true
sleep 2

echo "== 运行时错误 =="
errs="$(obs dev:errors 2>&1 || true)"
if printf '%s' "$errs" | grep -qi "No errors captured"; then
	printf 'PASS  dev:errors 干净\n'
	pass=$((pass + 1))
else
	printf 'FAIL  dev:errors\n%s\n' "$errs"
	fail=$((fail + 1))
fi

echo "== 打开三宿主 + 状态面板 =="
obs command id="$PLUGIN_ID:open-main-space" >/dev/null 2>&1 || true
obs command id="$PLUGIN_ID:open-sidebar-space" >/dev/null 2>&1 || true
obs command id="$PLUGIN_ID:open-states" >/dev/null 2>&1 || true
obs eval code="(()=>{void app.plugins.plugins['$PLUGIN_ID'].navigator.navigate('home');return 'home'})()" >/dev/null 2>&1
sleep 3

assert_eval "主区宿主存在"       "document.querySelectorAll('.sr-host-main').length"                              '=> 1'
assert_eval "主区有 widget"      "document.querySelectorAll('.sr-host-main .sr-widget').length"                 '=> [1-9]'
assert_eval "侧栏宿主存在"       "document.querySelectorAll('.sr-host-sidebar').length"                          '=> 1'
assert_eval "状态面板已挂载"     "document.querySelectorAll('.sr-sys-panel').length"                          '=> [1-9]'
obs eval code="(()=>{[...document.querySelectorAll('.modal-header-button')].forEach(b=>b.click());return 'close'})()" >/dev/null 2>&1
assert_eval "状态注册表非空"     "app.plugins.plugins['$PLUGIN_ID'].listStates().length"                         '=> [1-9]'
assert_eval "组件模板 API"       "typeof app.plugins.plugins['$PLUGIN_ID'].listTemplates"                          '=> function'
assert_eval "模板插入 API"       "typeof app.plugins.plugins['$PLUGIN_ID'].insertTemplate"                        '=> function'
assert_eval "模板仓库命令"       "!!(app.commands.commands['$PLUGIN_ID:open-template-drawer'])"                   '=> true'
assert_eval "自动收录设置"       "typeof app.plugins.plugins['$PLUGIN_ID'].settings.autoCollectTemplates"           '=> boolean'
assert_eval "Pop-out 视图注册"    "!!app.viewRegistry.viewByType['space-runtime-widget-popout']"                    '=> true'
assert_eval "标签页视图注册"      "!!app.viewRegistry.viewByType['space-runtime-widget-tab']"                        '=> true'
assert_eval "呼出配置 API"        "typeof app.plugins.plugins['$PLUGIN_ID'].getLaunchers"                            '=> function'
assert_eval "Agent 配置"          "typeof app.plugins.plugins['$PLUGIN_ID'].settings.agentBaseUrl"                    '=> string'
assert_eval "system 空间命令"    "!!app.commands.commands['$PLUGIN_ID:open-system-space']"                      '=> true'
assert_eval "system 组件数量"    "app.plugins.plugins['$PLUGIN_ID'].loader.listWidgets('system').then(a=>a.length)"  '=> [1-9][0-9]*'
assert_eval "设置组件发现"       "app.plugins.plugins['$PLUGIN_ID'].listSettingsComponents().then(a=>a.length)"      '=> [4-9]'
assert_eval "系统组件已过滤"     "app.plugins.plugins['$PLUGIN_ID'].loader.listAllWidgets().then(a=>a.some(x=>x.space==='system'))"  '=> false'
assert_eval "后台服务面板命令"    "!!(app.commands.commands['$PLUGIN_ID:open-background-services'])"                 '=> true'

echo "== 后台服务 =="
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];const ad=app.vault.adapter;const path='home/spaces/home/widgets/__bg_smoke.js';await ad.write(path,'export default { id: \"__bg_smoke\", surfaces: { background: true }, mount(){ window.__bgSmoke=1 }, unmount(){ window.__bgSmoke=0 } };');p.loader.invalidate(path);void p.rescanBackgroundServices();return 'queued'})()" >/dev/null 2>&1
sleep 2
assert_eval "后台服务启动"        "window.__bgSmoke"                                                                    '=> 1'
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];await p.background.stop('home/__bg_smoke');return 'stopped'})()" >/dev/null 2>&1
sleep 1
assert_eval "后台服务停止"        "window.__bgSmoke"                                                                    '=> 0'
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];await p.background.start('home/__bg_smoke');return 'started'})()" >/dev/null 2>&1
sleep 1
assert_eval "后台服务手动启动"    "window.__bgSmoke"                                                                    '=> 1'
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];const ad=app.vault.adapter;const path='home/spaces/home/widgets/__bg_smoke.js';if(await ad.exists(path))await ad.remove(path);p.loader.invalidate(path);void p.rescanBackgroundServices();return 'cleanup'})()" >/dev/null 2>&1
sleep 2
assert_eval "后台服务销毁"        "window.__bgSmoke"                                                                    '=> 0'

echo "== 外部注册后台服务 =="
obs eval code="(()=>{const p=app.plugins.plugins['$PLUGIN_ID'];window.__extBg=0;window.__extDispose=p.registerWidget({id:'__ext_bg_smoke',surfaces:{background:true},mount(el,api){window.__extBg=1;api.effect(()=>{window.__extBg=0})}},'smoke');return 'registered'})()" >/dev/null 2>&1
sleep 2
assert_eval "外部后台服务启动"    "window.__extBg"                                                                      '=> 1'
obs eval code="(()=>{window.__extDispose?.();return 'unregistered'})()" >/dev/null 2>&1
sleep 2
assert_eval "外部后台服务注销"    "window.__extBg"                                                                      '=> 0'

echo "== 自定义 Agent 工具 =="
TOOL_SRC="export default { name: '__smoke_tool', async run() { return 42; } };"
SERVICE_SRC="export default { id: '__agent_tools_smoke', surfaces: { background: true }, mount(el, api) { api.agent.tools().then((names) => { window.__agentSmokeTools = names; }); api.agent.runTool('__smoke_tool', { x: 1 }).then((r) => { window.__agentSmokeResult = r; }).catch((e) => { window.__agentSmokeErr = String(e); }); } };"
TOOL_B64="$(printf '%s' "$TOOL_SRC" | base64 | tr -d '\n')"
SERVICE_B64="$(printf '%s' "$SERVICE_SRC" | base64 | tr -d '\n')"
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];const ad=app.vault.adapter;if(!(await ad.exists('home/lib/agent-tools')))await app.vault.createFolder('home/lib/agent-tools');await ad.write('home/lib/agent-tools/__smoke_tool.js',atob('$TOOL_B64'));await ad.write('home/spaces/home/widgets/__agent_tools_smoke.js',atob('$SERVICE_B64'));p.loader.invalidate('home/lib/agent-tools/__smoke_tool.js');p.loader.invalidate('home/spaces/home/widgets/__agent_tools_smoke.js');void p.rescanBackgroundServices();return 'created'})()" >/dev/null 2>&1
sleep 3
assert_eval "工具发现"            "JSON.stringify(window.__agentSmokeTools||[]).includes('__smoke_tool')"              '=> true'
assert_eval "自定义工具执行"      "window.__agentSmokeResult"                                                            '=> 42'
obs eval code="(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];const ad=app.vault.adapter;for(const f of ['home/lib/agent-tools/__smoke_tool.js','home/spaces/home/widgets/__agent_tools_smoke.js']){if(await ad.exists(f))await ad.remove(f);p.loader.invalidate(f);}await p.rescanBackgroundServices();return 'cleanup'})()" >/dev/null 2>&1

echo "== 状态应用 / 清理 =="
assert_eval "应用 default" \
	"(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];await p.applyState('default');return p.currentState()})()" \
	'=> default'
assert_eval "清除状态回到 base" \
	"(async()=>{const p=app.plugins.plugins['$PLUGIN_ID'];await p.clearState();return String(p.currentState())})()" \
	'=> null'

echo "== 模块复用（import map） =="
assert_eval "api.import lib/utils.js" \
	"app.plugins.plugins['$PLUGIN_ID'].importWidgetModule('lib/utils.js').then(m=>typeof m.formatDate)" \
	'=> function'

echo "== 身份 =="
assert_eval "selfPluginId" \
	"app.plugins.plugins['$PLUGIN_ID'].selfPluginId()" \
	"=> $PLUGIN_ID"

echo
printf '结果：%d 通过，%d 失败\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
