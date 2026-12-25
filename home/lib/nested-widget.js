// nested-widget.js — 在一个 widget 里挂载另一个 widget（智能侧栏用）
// 为子 widget 提供独立的 settings 分区、事件/定时器清理与 bus 空间。

const EVENT_EMITTERS = {
	create: 'vault',
	modify: 'vault',
	delete: 'vault',
	rename: 'vault',
	changed: 'metadataCache',
	resolved: 'metadataCache',
	deleted: 'metadataCache',
	renamed: 'metadataCache',
};

function emitterFor(api, name) {
	const bucket = EVENT_EMITTERS[name];
	if (bucket === 'vault') return api.app.vault;
	if (bucket === 'metadataCache') return api.app.metadataCache;
	return api.app.workspace;
}

function buildChildApi(parentApi, widgetId, cleanups, container) {
	const plugin = parentApi.getPlugin?.('space-runtime') ?? null;
	const partition = `sidebar:${widgetId}`;
	const busSpace = parentApi.currentSpace?.() ?? 'home';
	const doc = parentApi.app.workspace.containerEl?.ownerDocument ?? activeDocument;

	const settingsApi = {
		get(key, defaultValue) {
			return plugin?.getWidgetSetting
				? plugin.getWidgetSetting(partition, key, defaultValue)
				: parentApi.settings.get(key, defaultValue);
		},
		set(key, value) {
			return plugin?.setWidgetSetting
				? plugin.setWidgetSetting(partition, key, value)
				: parentApi.settings.set(key, value);
		},
	};

	const eventsApi = {
		on(name, cb) {
			const emitter = emitterFor(parentApi, name);
			const ref = emitter.on(name, cb);
			cleanups.push(() => emitter.offref(ref));
		},
	};

	const busApi = {
		emit(event, payload) {
			if (plugin?.busEmit) plugin.busEmit(busSpace, event, payload);
			else parentApi.bus.emit(event, payload);
		},
		on(event, cb) {
			if (plugin?.busOn) {
				cleanups.push(plugin.busOn(busSpace, event, cb));
				return;
			}
			parentApi.bus.on(event, cb);
		},
	};

	const css = (text) => {
		const style = doc.createElement('style');
		style.textContent = text;
		doc.head.appendChild(style);
		cleanups.push(() => style.remove());
	};

	const size = () => ({ width: container.clientWidth, height: container.clientHeight });

	const hostApi = {
		type: 'sidebar',
		get width() {
			return size().width;
		},
		get height() {
			return size().height;
		},
		get grid() {
			return null;
		},
		onResize(cb) {
			const view = doc.defaultView;
			const RO = view?.ResizeObserver;
			if (!RO) return;
			const observer = new RO(() => cb(size()));
			observer.observe(container);
			cleanups.push(() => observer.disconnect());
			cb(size());
		},
		onLayout() {},
	};

	return new Proxy(parentApi, {
		get(target, prop) {
			if (prop === 'settings') return settingsApi;
			if (prop === 'events') return eventsApi;
			if (prop === 'bus') return busApi;
			if (prop === 'effect') return (fn) => cleanups.push(fn);
			if (prop === 'css') return css;
			if (prop === 'host') return hostApi;
			if (prop === 'targetId') return widgetId;
			// 子组件不拥有宿主：尺寸申请与命令/视图注册会与外层实例或父 scope 冲突。
			if (prop === 'requestSize') return () => Promise.resolve(false);
			if (prop === 'register') return { command() {}, ribbon() {}, viewType() {} };
			return Reflect.get(target, prop, target);
		},
	});
}

/** 挂载子 widget；返回 { dispose }（只在当前容器内生效）。 */
export async function mountNestedWidget(container, parentApi, spaceId, widgetId) {
	const mod = await parentApi.import(`spaces/${spaceId}/widgets/${widgetId}.js`);
	const def = mod?.default ?? mod;
	if (!def || typeof def.mount !== 'function') {
		throw new Error(`组件缺少 mount()：${spaceId}/${widgetId}`);
	}
	const cleanups = [];
	const childApi = buildChildApi(parentApi, widgetId, cleanups, container);
	let disposed = false;

	const dispose = () => {
		if (disposed) return;
		disposed = true;
		try {
			def.unmount?.();
		} catch (err) {
			console.error('[nested-widget] unmount 失败', widgetId, err);
		}
		for (let i = cleanups.length - 1; i >= 0; i--) {
			try {
				cleanups[i]();
			} catch (err) {
				console.error('[nested-widget] 清理失败', widgetId, err);
			}
		}
		cleanups.length = 0;
		container.empty();
	};

	try {
		await def.mount(container, childApi);
	} catch (err) {
		dispose();
		throw err;
	}

	return { dispose, def };
}
