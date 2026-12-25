/** 侧栏 widget 的停靠位置（每个绑定单独设置）。 */
export const SIDEBAR_POSITIONS = [
	'left',
	'left-top',
	'left-bottom',
	'right',
	'right-top',
	'right-bottom',
] as const;

export type SidebarPosition = (typeof SIDEBAR_POSITIONS)[number];

export const DEFAULT_SIDEBAR_POSITION: SidebarPosition = 'right';

export const SIDEBAR_POSITION_LABELS: Record<SidebarPosition, string> = {
	left: '左侧（同 tab 行）',
	'left-top': '左上',
	'left-bottom': '左下',
	right: '右侧（同 tab 行）',
	'right-top': '右上',
	'right-bottom': '右下',
};

export function normalizeSidebarPosition(value: unknown): SidebarPosition {
	return (SIDEBAR_POSITIONS as readonly string[]).includes(value as string)
		? (value as SidebarPosition)
		: DEFAULT_SIDEBAR_POSITION;
}

/** 侧栏视图类型前缀；每个位置一个独立 view type，便于按位置精确取叶子。 */
export const SIDEBAR_VIEW_TYPE_PREFIX = 'space-runtime-sidebar';

/** 旧版（单一类型）侧栏 view type，兼容已保存的布局。 */
export const LEGACY_SIDEBAR_VIEW_TYPE = SIDEBAR_VIEW_TYPE_PREFIX;

export function sidebarViewType(position: SidebarPosition): string {
	return `${SIDEBAR_VIEW_TYPE_PREFIX}-${position}`;
}

export function sidebarPositionFromViewType(type: string): SidebarPosition | null {
	if (!type.startsWith(`${SIDEBAR_VIEW_TYPE_PREFIX}-`)) return null;
	const suffix = type.slice(SIDEBAR_VIEW_TYPE_PREFIX.length + 1);
	return (SIDEBAR_POSITIONS as readonly string[]).includes(suffix) ? (suffix as SidebarPosition) : null;
}
