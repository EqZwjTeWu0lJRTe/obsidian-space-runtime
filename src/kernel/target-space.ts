/** system 是特殊空间（home/system），普通组件不能写入。 */
export const SYSTEM_SPACE_ID = 'system';

export function isSystemSpace(spaceId: string): boolean {
	return spaceId === SYSTEM_SPACE_ID;
}

/** @ 菜单等“可选空间”列表：过滤 system 并按中文排序。 */
export function selectableSpaces(spaces: string[]): string[] {
	return [...spaces]
		.filter((space) => !isSystemSpace(space))
		.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

/** 从 system 操作普通组件时重定向到 defaultSpace（缺省 home）。 */
export function resolveTargetSpace(spaceId: string, defaultSpace: string): string {
	if (!isSystemSpace(spaceId)) return spaceId;
	const fallback = defaultSpace.trim();
	return fallback && !isSystemSpace(fallback) ? fallback : 'home';
}
