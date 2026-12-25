// askApproval：弹出审批卡片，收集单选 / 多选 / 填空答案（可多题）。
// Agent 调用：api.agent.runTool('askApproval', { title, description, questions: [...] })
// 返回：{ ok: true, answers: { [id]: 值 } } 或 { ok: false, cancelled: true }。

export const name = 'askApproval';
export const description =
	'弹出审批卡片：支持单选（single）、多选（multi）、填空（text），可同时包含多个问题；返回用户填写/选择的答案或取消结果。';
export const group = 'ui';
export const parameters = {
	type: 'object',
	properties: {
		reason: { type: 'string', description: '调用意图：一句话说明为什么需要用户确认。必填。' },
		title: { type: 'string', description: '卡片标题' },
		description: { type: 'string', description: '标题下的说明' },
		submitText: { type: 'string', description: '确认按钮文字，默认「确认」' },
		cancelText: { type: 'string', description: '取消按钮文字，默认「取消」' },
		submitStyle: { type: 'string', enum: ['primary', 'danger'] },
		closeOnBackdrop: { type: 'boolean', description: '点遮罩是否关闭，默认 true' },
		width: { type: 'number', description: '卡片宽度 320–760，默认 540' },
		questions: {
			type: 'array',
			description: '问题列表',
			items: {
				type: 'object',
				properties: {
					id: { type: 'string' },
					label: { type: 'string' },
					type: { type: 'string', enum: ['single', 'multi', 'text'] },
					options: {
						type: 'array',
						items: {
							anyOf: [
								{ type: 'string' },
								{
									type: 'object',
									properties: { label: { type: 'string' }, value: { type: 'string' } },
								},
							],
						},
					},
					required: { type: 'boolean' },
					placeholder: { type: 'string' },
					multiline: { type: 'boolean' },
					hint: { type: 'string' },
					default: {},
				},
				required: ['label'],
			},
		},
	},
	required: ['reason', 'questions'],
	additionalProperties: false,
};

const TYPE_ALIASES = {
	single: ['single', 'radio', 'select', 'choice', 'one', 'single-select', 'singleselect', '单选'],
	multi: ['multi', 'multiple', 'checkbox', 'checkboxes', 'multi-select', 'multiselect', '多选'],
	text: ['text', 'input', 'textarea', 'fill', 'string', 'short', 'long', '填空'],
};

let openCount = 0;
let uidSeed = 0;

function asText(value) {
	if (typeof value === 'string') return value.trim();
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	return '';
}

function asArray(value) {
	return Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
}

function resolveType(raw, hasOptions) {
	const value = asText(raw).toLowerCase();
	for (const [type, aliases] of Object.entries(TYPE_ALIASES)) {
		if (aliases.includes(value)) return type;
	}
	return hasOptions ? 'single' : 'text';
}

function normalizeOption(raw) {
	if (typeof raw === 'string' || typeof raw === 'number') {
		const text = String(raw);
		return text ? { value: text, label: text } : null;
	}
	if (!raw || typeof raw !== 'object') return null;
	const label = asText(raw.label ?? raw.text ?? raw.name ?? raw.title);
	const value = asText(raw.value ?? raw.id ?? label);
	if (!label && !value) return null;
	return { value: value || label, label: label || value };
}

function normalizeQuestion(raw, index) {
	if (typeof raw === 'string') {
		return {
			id: `q${index + 1}`,
			label: raw.trim() || `问题 ${index + 1}`,
			type: 'text',
			options: [],
			required: false,
			placeholder: '',
			multiline: false,
			default: undefined,
			hint: '',
		};
	}
	const src = raw && typeof raw === 'object' ? raw : {};
	const options = asArray(src.options ?? src.choices ?? src.items ?? src.values)
		.map(normalizeOption)
		.filter(Boolean);
	const type = resolveType(src.type ?? src.kind ?? src.mode, options.length > 0);
	if ((type === 'single' || type === 'multi') && options.length === 0) {
		throw new Error(`askApproval: 第 ${index + 1} 题「${asText(src.label ?? src.title)}」缺少 options`);
	}
	const rawType = asText(src.type ?? src.kind ?? src.mode).toLowerCase();
	return {
		id: '',
		label: asText(src.label ?? src.title ?? src.prompt ?? src.question ?? src.text) || `问题 ${index + 1}`,
		type,
		options,
		required: src.required === true || src.optional === false,
		placeholder: asText(src.placeholder),
		multiline: rawType === 'textarea' || rawType === 'long' || src.multiline === true,
		default: src.default ?? src.value ?? src.initial,
		hint: asText(src.hint ?? src.help ?? src.description),
	};
}

function normalizeSpec(args) {
	const src = args && typeof args === 'object' ? args : {};
	const rawQuestions = asArray(src.questions ?? src.fields ?? src.items ?? src.question);
	const questions = rawQuestions.map(normalizeQuestion);
	if (questions.length === 0) {
		throw new Error('askApproval: 至少需要一个 questions 项');
	}
	const used = new Set();
	questions.forEach((question, index) => {
		const rawId =
			asText(rawQuestions[index] && typeof rawQuestions[index] === 'object' ? rawQuestions[index].id : '') ||
			`q${index + 1}`;
		let id = rawId;
		let n = 2;
		while (used.has(id)) id = `${rawId}-${n++}`;
		used.add(id);
		question.id = id;
	});
	return {
		title: asText(src.title) || '需要你的确认',
		description: asText(src.description ?? src.message ?? src.body),
		questions,
		submitText: asText(src.submitText ?? src.confirmText) || '确认',
		cancelText: asText(src.cancelText) || '取消',
		submitStyle: asText(src.submitStyle ?? src.confirmStyle).toLowerCase() === 'danger' ? 'danger' : 'primary',
		closeOnBackdrop: src.closeOnBackdrop !== false,
		width: Math.max(320, Math.min(Number(src.width) || 540, 760)),
	};
}

function pickDefault(question) {
	if (question.type === 'multi') {
		const values = asArray(question.default).map((item) => String(item));
		return new Set(values);
	}
	if (question.type === 'single') {
		const value = asText(question.default);
		return value && question.options.some((option) => option.value === value) ? value : '';
	}
	return question.default === undefined || question.default === null ? '' : String(question.default);
}

function buildDialog(doc, spec, done, signal = null) {
	if (signal?.aborted) {
		done({ ok: false, cancelled: true, aborted: true });
		return;
	}
	const win = doc.defaultView ?? activeWindow;
	const prefix = `sr-ask-${++uidSeed}`;
	const zIndex = 10020 + openCount++ * 10;

	const backdrop = doc.body.createDiv({ cls: 'sr-ask-backdrop' });
	// setCssProps 走 style.setProperty，camelCase 的 zIndex 不生效，直接赋值。
	backdrop.style.zIndex = String(zIndex);
	backdrop.setAttr('role', 'dialog');
	backdrop.setAttr('aria-modal', 'true');
	backdrop.setAttr('aria-label', spec.title);

	const card = backdrop.createDiv({ cls: 'sr-ask-card' });
	card.setCssProps({ width: `${spec.width}px` });

	const head = card.createDiv({ cls: 'sr-ask-head' });
	const titles = head.createDiv({ cls: 'sr-ask-heading' });
	titles.createDiv({ cls: 'sr-ask-title', text: spec.title });
	if (spec.description) titles.createDiv({ cls: 'sr-ask-desc', text: spec.description });
	const closeBtn = head.createEl('button', { cls: 'sr-ask-close', attr: { 'aria-label': '取消' } });
	closeBtn.setText('×');

	const body = card.createDiv({ cls: 'sr-ask-body' });
	const controls = [];
	const getters = [];

	for (const question of spec.questions) {
		const block = body.createDiv({ cls: 'sr-ask-q' });
		const label = block.createDiv({ cls: 'sr-ask-label' });
		label.createSpan({ text: question.label });
		if (question.required) label.createSpan({ cls: 'sr-ask-req', text: '*' });
		if (question.hint) block.createDiv({ cls: 'sr-ask-hint', text: question.hint });
		const error = block.createDiv({ cls: 'sr-ask-error' });
		error.hide();

		if (question.type === 'single') {
			const group = block.createDiv({ cls: 'sr-ask-options' });
			const initial = pickDefault(question);
			const radios = [];
			for (const option of question.options) {
				const row = group.createEl('label', { cls: 'sr-ask-option' });
				const input = row.createEl('input', { type: 'radio', attr: { name: `${prefix}-${question.id}` } });
				input.value = option.value;
				input.checked = option.value === initial;
				row.createSpan({ text: option.label });
				radios.push(input);
				controls.push(input);
			}
			getters.push(() => {
				const picked = radios.find((input) => input.checked);
				return picked ? picked.value : '';
			});
			question.errorEl = error;
		} else if (question.type === 'multi') {
			const group = block.createDiv({ cls: 'sr-ask-options' });
			const initial = pickDefault(question);
			const boxes = [];
			for (const option of question.options) {
				const row = group.createEl('label', { cls: 'sr-ask-option' });
				const input = row.createEl('input', { type: 'checkbox' });
				input.value = option.value;
				input.checked = initial.has(option.value);
				row.createSpan({ text: option.label });
				boxes.push(input);
				controls.push(input);
			}
			getters.push(() => boxes.filter((input) => input.checked).map((input) => input.value));
			question.errorEl = error;
		} else {
			const initial = pickDefault(question);
			const input = question.multiline
				? block.createEl('textarea', { cls: 'sr-ask-textarea', attr: { rows: '4' } })
				: block.createEl('input', { cls: 'sr-ask-input', type: 'text' });
			input.placeholder = question.placeholder;
			input.value = initial;
			controls.push(input);
			getters.push(() => input.value.trim());
			question.errorEl = error;
		}
	}

	const foot = card.createDiv({ cls: 'sr-ask-foot' });
	const cancel = foot.createEl('button', { cls: 'sr-btn is-ghost', text: spec.cancelText });
	const submit = foot.createEl('button', {
		cls: 'sr-btn ' + (spec.submitStyle === 'danger' ? 'is-danger' : 'is-primary'),
		text: spec.submitText,
	});

	let closed = false;
	let onAbort = null;
	const cleanup = () => {
		if (closed) return;
		closed = true;
		doc.removeEventListener('keydown', onKey, true);
		if (onAbort) {
			try {
				signal?.removeEventListener('abort', onAbort);
			} catch {
				/* 旧信号可能已失效 */
			}
			onAbort = null;
		}
		backdrop.remove();
		openCount = Math.max(0, openCount - 1);
	};
	const finish = (result) => {
		cleanup();
		done(result);
	};
	const cancelNow = () => finish({ ok: false, cancelled: true });

	const collect = () => {
		let firstInvalid = null;
		const answers = {};
		spec.questions.forEach((question, index) => {
			const value = getters[index]();
			const empty = question.type === 'multi' ? value.length === 0 : value === '';
			question.errorEl.hide();
			question.errorEl.setText('');
			if (question.required && empty) {
				question.errorEl.setText('此项为必填');
				question.errorEl.show();
				if (!firstInvalid) firstInvalid = question;
			}
			answers[question.id] = value;
		});
		return firstInvalid ? null : answers;
	};

	submit.addEventListener('click', () => {
		const answers = collect();
		if (!answers) {
			card.addClass('is-invalid');
			win.setTimeout(() => card.removeClass('is-invalid'), 300);
			return;
		}
		finish({ ok: true, answers });
	});
	cancel.addEventListener('click', cancelNow);
	closeBtn.addEventListener('click', cancelNow);
	if (spec.closeOnBackdrop) {
		backdrop.addEventListener('mousedown', (evt) => {
			if (evt.target === backdrop) cancelNow();
		});
	}

	const focusable = () => controls.filter((el) => !el.disabled);
	const onKey = (evt) => {
		if (evt.key === 'Escape') {
			evt.preventDefault();
			cancelNow();
			return;
		}
		if (evt.key !== 'Tab') return;
		const list = [...focusable(), cancel, submit, closeBtn];
		if (list.length === 0) return;
		const first = list[0];
		const last = list[list.length - 1];
		if (evt.shiftKey && doc.activeElement === first) {
			evt.preventDefault();
			last.focus();
		} else if (!evt.shiftKey && doc.activeElement === last) {
			evt.preventDefault();
			first.focus();
		}
	};
	doc.addEventListener('keydown', onKey, true);

	// 任务被中止时把卡片一起关掉；否则 Promise 永远悬着，用户之后的回答也没人接收。
	if (signal) {
		onAbort = () => finish({ ok: false, cancelled: true, aborted: true });
		signal.addEventListener('abort', onAbort, { once: true });
		if (signal.aborted) {
			onAbort();
			return;
		}
	}

	win.setTimeout(() => {
		const first = controls.find((el) => el.type !== 'radio' && el.type !== 'checkbox') ?? controls[0];
		first?.focus();
	}, 30);
}

export function run(app, args, ctx) {
	const signal = ctx?.signal ?? null;
	if (signal?.aborted) return Promise.resolve({ ok: false, cancelled: true, aborted: true });
	const spec = normalizeSpec(args);
	const doc = app.workspace.containerEl.ownerDocument ?? activeDocument;
	return new Promise((resolve) => buildDialog(doc, spec, resolve, signal));
}
