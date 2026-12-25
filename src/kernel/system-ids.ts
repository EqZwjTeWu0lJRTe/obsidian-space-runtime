/** 系统组件（home/system + 系统入口）不参与模板收录/使用统计。 */
export const SYSTEM_WIDGET_IDS = new Set([
	'advanced-settings',
	'states',
	'services',
	'templates',
	'system-launcher',
	'system-settings-launcher',
	'system-links',
	'startup-settings',
	'layout-settings',
	'sidebar-settings',
	'ai-settings',
]);

export function isSystemWidgetId(id: string): boolean {
	return SYSTEM_WIDGET_IDS.has(id);
}
