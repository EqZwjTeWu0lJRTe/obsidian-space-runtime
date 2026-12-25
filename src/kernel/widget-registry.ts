import type { WidgetDefinition } from './types';

/** 运行期注册的 widget（由其他插件通过 api.registerWidget 提供，不落盘）。 */
export interface RegisteredWidget {
	def: WidgetDefinition;
	provider?: string;
}

const registry = new Map<string, RegisteredWidget>();
const listeners = new Set<(id: string, registered: boolean) => void>();

function emit(id: string, registered: boolean): void {
	for (const cb of [...listeners]) {
		try {
			cb(id, registered);
		} catch (err) {
			console.error('[space-runtime] registry listener failed', err);
		}
	}
}

/** 注册一个 widget（同 id 覆盖）；返回注销函数（幂等）。 */
export function registerWidget(def: WidgetDefinition, provider?: string): () => void {
	const id = def.id;
	if (typeof id !== 'string' || id.trim() === '') {
		throw new Error('registerWidget 需要非空的 widget.id');
	}
	registry.set(id, { def, provider });
	emit(id, true);
	return () => {
		const current = registry.get(id);
		if (current && current.def === def) {
			registry.delete(id);
			emit(id, false);
		}
	};
}

export function getRegisteredWidget(id: string): RegisteredWidget | undefined {
	return registry.get(id);
}

export function listRegisteredWidgets(): Array<RegisteredWidget & { id: string }> {
	return [...registry.entries()].map(([id, entry]) => ({ id, ...entry }));
}

export function widgetProvider(id: string): string | undefined {
	return registry.get(id)?.provider;
}

export function onRegistryChange(cb: (id: string, registered: boolean) => void): () => void {
	listeners.add(cb);
	return () => listeners.delete(cb);
}

/** 供插件卸载时清空（外部注销函数会随之失效）。 */
export function clearRegistry(): void {
	const ids = [...registry.keys()];
	registry.clear();
	for (const id of ids) emit(id, false);
}
