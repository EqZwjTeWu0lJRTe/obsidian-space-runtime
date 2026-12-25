import { section, row, hint, action, textInput } from './ui.js';

const COMMON_MODELS = {
	deepseek: ['deepseek-chat', 'deepseek-reasoner'],
	openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o3-mini'],
	moonshot: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
	zhipu: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
	siliconflow: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
	ollama: ['qwen2.5', 'llama3.2', 'deepseek-r1'],
};

const GENERIC_MODELS = [
	'deepseek-chat',
	'deepseek-reasoner',
	'gpt-4o-mini',
	'gpt-4o',
	'glm-4-flash',
	'qwen2.5',
];

function readApiKey(api) {
	try {
		const plugin = api.getPlugin('space-runtime');
		return String(plugin?.settings?.agentApiKey || '').trim();
	} catch {
		return '';
	}
}

function modelsUrl(base) {
	const clean = String(base || '').trim().replace(/\/+$/, '');
	if (!clean) return '';
	if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '/models');
	return clean + '/models';
}

function fallbackModels(base, current) {
	const lower = String(base || '').toLowerCase();
	let list = GENERIC_MODELS;
	for (const [key, models] of Object.entries(COMMON_MODELS)) {
		if (lower.includes(key)) {
			list = models;
			break;
		}
	}
	const merged = [];
	for (const name of [current, ...list]) {
		const value = String(name || '').trim();
		if (value && !merged.includes(value)) merged.push(value);
	}
	return merged;
}

function extractModels(json) {
	const raw = Array.isArray(json)
		? json
		: Array.isArray(json?.data)
			? json.data
			: Array.isArray(json?.models)
				? json.models
				: [];
	const names = [];
	for (const item of raw) {
		const name = typeof item === 'string' ? item : item?.id || item?.name || item?.model;
		const value = String(name || '').trim();
		if (value && !names.includes(value)) names.push(value);
	}
	return names;
}

export function renderAISettings(container, api) {
	const current = api.system.settings.get();
	const ai = section(container, 'AI', 'OpenAI 兼容接口；API 密钥在插件设置里。');
	textInput(ai, 'Base URL', '可只填到 /v1，内核会补 /chat/completions。', current.agentBaseUrl, (value) =>
		void api.system.settings.patch({ agentBaseUrl: value }),
	);

	/* ---------------- 模型组合框：自动读取可用模型 ---------------- */
	const win = container.ownerDocument?.defaultView ?? window;
	const control = row(ai, '模型', '聚焦时列出可用模型；也可直接输入接口没有返回的名称。');
	control.addClass('sr-model-control');
	const box = control.createDiv({ cls: 'sr-model' });
	const input = box.createEl('input', { cls: 'sr-input sr-model-input' });
	input.type = 'text';
	input.value = current.agentModel;
	input.placeholder = '例如 deepseek-chat';
	input.autocomplete = 'off';
	input.spellcheck = false;
	input.setAttribute('role', 'combobox');
	input.setAttribute('aria-autocomplete', 'list');
	input.setAttribute('aria-expanded', 'false');
	const toggle = box.createEl('button', { cls: 'sr-model-toggle', text: '▾' });
	toggle.type = 'button';
	toggle.tabIndex = -1;
	toggle.setAttribute('aria-label', '展开模型列表');
	toggle.addEventListener('mousedown', (event) => event.preventDefault());
	const pop = box.createDiv({ cls: 'sr-model-pop is-hidden' });
	pop.setAttribute('role', 'listbox');
	const statusEl = hint(ai, '');

	let models = [];
	let loaded = false;
	let loading = false;
	let disposed = false;
	let active = -1;
	let queryText = '';
	let inflight = null;

	api.effect(() => {
		disposed = true;
		inflight?.abort();
	});

	const setStatus = (text, tone) => {
		statusEl.setText(text);
		statusEl.toggleClass('is-error', tone === 'error');
	};

	const visible = () => {
		const query = queryText.trim().toLowerCase();
		const list = models.length ? models : fallbackModels(api.system.settings.get().agentBaseUrl, input.value);
		if (!query) return list;
		return list.filter((name) => name.toLowerCase().includes(query));
	};

	const renderPop = () => {
		pop.empty();
		if (loading) {
			pop.createDiv({ cls: 'sr-model-empty', text: '正在读取模型列表…' });
			return;
		}
		const list = visible();
		if (!list.length) {
			pop.createDiv({ cls: 'sr-model-empty', text: '没有匹配的模型，可直接输入。' });
			return;
		}
		const currentValue = input.value.trim();
		for (const name of list) {
			const item = pop.createEl('button', { cls: 'sr-model-item', text: name });
			item.type = 'button';
			item.tabIndex = -1;
			item.setAttribute('role', 'option');
			item.toggleClass('is-current', name === currentValue);
			item.addEventListener('mousedown', (event) => event.preventDefault());
			item.addEventListener('click', () => {
				input.value = name;
				queryText = '';
				commit();
				close();
			});
		}
	};

	const open = () => {
		if (disposed) return;
		pop.removeClass('is-hidden');
		input.setAttribute('aria-expanded', 'true');
		active = -1;
		renderPop();
	};

	const close = () => {
		pop.addClass('is-hidden');
		input.setAttribute('aria-expanded', 'false');
		active = -1;
	};

	toggle.addEventListener('click', () => {
		if (pop.hasClass('is-hidden')) {
			input.focus();
			if (!loaded && !loading) void loadModels();
		} else {
			close();
		}
	});

	const refreshActive = () => {
		const items = [...pop.querySelectorAll('.sr-model-item')];
		items.forEach((item, index) => item.toggleClass('is-active', index === active));
		const target = items[active];
		if (target && typeof target.scrollIntoView === 'function') {
			target.scrollIntoView({ block: 'nearest' });
		}
	};

	const commit = () => {
		const value = input.value.trim();
		if (!value || value === String(api.system.settings.get().agentModel || '')) return;
		void api.system.settings.patch({ agentModel: value });
	};

	const loadModels = async () => {
		if (loading || disposed) return;
		const base = api.system.settings.get().agentBaseUrl;
		const url = modelsUrl(base);
		const key = readApiKey(api);
		const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(String(base || ''));
		if (!url) {
			models = fallbackModels(base, input.value);
			loaded = true;
			setStatus('未填写 Base URL：显示常见模型，可直接输入。', 'error');
			if (isFocused()) open();
			return;
		}
		if (!key && !isLocal) {
			models = fallbackModels(base, input.value);
			loaded = true;
			setStatus('未配置 API 密钥：显示常见模型，可直接输入，或到插件设置里配置。', 'error');
			if (isFocused()) open();
			return;
		}

		loading = true;
		setStatus('正在读取模型列表…');
		if (isFocused()) open();
		const controller = new AbortController();
		inflight = controller;
		const timer = win.setTimeout(() => controller.abort(), 8000);
		try {
			const headers = key ? { Authorization: 'Bearer ' + key } : {};
			const res = await win.fetch(url, { method: 'GET', headers, signal: controller.signal });
			if (!res.ok) throw new Error('HTTP ' + res.status);
			const json = await res.json();
			const names = extractModels(json);
			if (disposed) return;
			models = names.length ? names : fallbackModels(base, input.value);
			loaded = true;
			const currentModel = String(api.system.settings.get().agentModel || '').trim();
			if (!names.length) {
				setStatus('接口未返回模型：显示常见模型，可直接输入。', 'error');
			} else if (currentModel && !names.includes(currentModel)) {
				setStatus(
					'已读取 ' + names.length + ' 个模型；当前填写的「' + currentModel + '」不在列表中，请重新选择。',
					'error',
				);
			} else {
				setStatus('已读取 ' + names.length + ' 个可用模型；也可直接输入列表外的名称。');
			}
		} catch (err) {
			if (disposed) return;
			models = fallbackModels(base, input.value);
			loaded = true;
			const reason = err?.name === 'AbortError' ? '请求超时' : '密钥、地址或跨域限制';
			setStatus('自动读取失败（' + reason + '）：显示常见模型，可直接输入。', 'error');
		} finally {
			win.clearTimeout(timer);
			if (inflight === controller) inflight = null;
			loading = false;
			if (!disposed) {
				if (isFocused()) open();
				else renderPop();
			}
		}
	};

	const isFocused = () => input.ownerDocument?.activeElement === input;

	input.addEventListener('focus', () => {
		queryText = '';
		open();
		if (!loaded && !loading) void loadModels();
	});
	input.addEventListener('input', () => {
		queryText = input.value;
		open();
	});
	input.addEventListener('keydown', (event) => {
		if (event.key === 'Escape') {
			close();
			input.blur();
			return;
		}
		if (event.key === 'Enter') {
			const items = [...pop.querySelectorAll('.sr-model-item')];
			if (!pop.hasClass('is-hidden') && active >= 0 && items[active]) {
				event.preventDefault();
				input.value = items[active].textContent.trim();
				commit();
				close();
				return;
			}
			commit();
			close();
			return;
		}
		if (!pop.hasClass('is-hidden')) {
			const items = [...pop.querySelectorAll('.sr-model-item')];
			if (!items.length) return;
			if (event.key === 'ArrowDown') {
				event.preventDefault();
				active = (active + 1) % items.length;
				refreshActive();
			} else if (event.key === 'ArrowUp') {
				event.preventDefault();
				active = active <= 0 ? items.length - 1 : active - 1;
				refreshActive();
			}
		}
	});
	input.addEventListener('blur', () => {
		win.setTimeout(() => {
			if (disposed) return;
			if (!isFocused()) {
				commit();
				close();
			}
		}, 120);
	});

	void loadModels();

	hint(ai, api.system.isAgentConfigured() ? 'API 密钥已配置。' : 'API 密钥未配置。');
	action(ai, '配置 API 密钥', () => {
		api.app.setting.open();
		api.app.setting.openTabById('space-runtime');
	}, 'is-ghost');
}
