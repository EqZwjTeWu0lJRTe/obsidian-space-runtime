// 测试用 obsidian 模块桩：只提供被测模块 import 时需要存在的符号。
// 让内核（loader/states/layout/sidebar-positions 等）能在 Node 里被集成测试，
// 无需启动 Obsidian。DOM 相关只给最小实现，纯逻辑测试不依赖真实渲染。

type AnyEl = HTMLElement;

function makeEl(tag = "div"): AnyEl {
	const listeners = new Map<string, Set<EventListener>>();
	const el = {
		tagName: tag.toUpperCase(),
		children: [] as AnyEl[],
		classList: {
			_list: new Set<string>(),
			add(...names: string[]) {
				names.forEach((n) => this._list.add(n));
			},
			remove(...names: string[]) {
				names.forEach((n) => this._list.delete(n));
			},
			toggle(name: string, force?: boolean) {
				const on = force ?? !this._list.has(name);
				if (on) this._list.add(name);
				else this._list.delete(name);
				return on;
			},
			contains(name: string) {
				return this._list.has(name);
			},
		},
		style: {
			setProperty() {},
			removeProperty() {},
		},
		dataset: {} as Record<string, string>,
		textContent: "",
		innerHTML: "",
		value: "",
		disabled: false,
		createEl,
		createDiv,
		createSpan,
		empty,
		setText,
		addClass,
		removeClass,
		toggleClass,
		hasClass,
		setAttr,
		getAttr: () => null,
		appendChild(child: AnyEl) {
			this.children.push(child);
			return child;
		},
		removeChild(child: AnyEl) {
			this.children = this.children.filter((c: AnyEl) => c !== child);
			return child;
		},
		remove() {},
		insertBefore(child: AnyEl) {
			return child;
		},
		replaceWith() {},
		append(...nodes: AnyEl[]) {
			nodes.forEach((n) => this.children.push(n));
		},
		prepend(child: AnyEl) {
			this.children.unshift(child);
			return child;
		},
		querySelector: () => null,
		querySelectorAll: () => [],
		closest: () => null,
		addEventListener(type: string, cb: EventListener) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type)?.add(cb);
		},
		removeEventListener(type: string, cb: EventListener) {
			listeners.get(type)?.delete(cb);
		},
		dispatchEvent: () => true,
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }),
		getAnimations: () => [],
		animate: () => ({ id: "", finished: Promise.resolve(), cancel() {} }),
		setPointerCapture() {},
		releasePointerCapture() {},
		hasPointerCapture: () => false,
		focus() {},
		blur() {},
	} as unknown as AnyEl;
	return el;
}

function createEl(this: AnyEl, tag: string, options?: { cls?: string | string[]; text?: string; attr?: Record<string, unknown> }): AnyEl {
	const el = makeEl(tag);
	if (options?.cls) el.classList.add(...(Array.isArray(options.cls) ? options.cls : [options.cls]));
	if (options?.text) el.textContent = options.text;
	return el;
}
function createDiv(this: AnyEl, options?: { cls?: string | string[]; text?: string }): AnyEl {
	return createEl.call(this, "div", options);
}
function createSpan(this: AnyEl, options?: { cls?: string | string[]; text?: string }): AnyEl {
	return createEl.call(this, "span", options);
}
function empty(this: AnyEl): void {
	this.children = [];
}
function setText(this: AnyEl, value: string): void {
	this.textContent = value;
}
function addClass(this: AnyEl, ...names: string[]): void {
	this.classList.add(...names);
}
function removeClass(this: AnyEl, ...names: string[]): void {
	this.classList.remove(...names);
}
function toggleClass(this: AnyEl, name: string, force?: boolean): void {
	this.classList.toggle(name, force);
}
function hasClass(this: AnyEl, name: string): boolean {
	return this.classList.contains(name);
}
function setAttr(this: AnyEl, name: string, value: unknown): void {
	this.dataset[name] = String(value);
}

// 顶层全局：部分模块在导入期或运行期会引用 window / activeDocument。
const g = globalThis as unknown as Record<string, unknown>;
if (typeof g.window === "undefined") g.window = globalThis;
if (typeof g.document === "undefined") {
	g.document = { createElement: (t: string) => makeEl(t), head: makeEl("head"), body: makeEl("body") };
}
if (typeof g.activeDocument === "undefined") g.activeDocument = g.document;
if (typeof g.activeWindow === "undefined") g.activeWindow = g.window;

// ---- Obsidian 类型 ----

export class TAbstractFile {
	path = "";
	name = "";
	parent: TFolder | null = null;
	vault: unknown = null;
}
export class TFile extends TAbstractFile {
	basename = "";
	extension = "";
	stat = { ctime: 0, mtime: 0, size: 0 };
}
export class TFolder extends TAbstractFile {
	children: TAbstractFile[] = [];
}

export class Component {
	load(): void {}
	unload(): void {}
	onload(): void {}
	onunload(): void {}
	addChild<T>(child: T): T {
		return child;
	}
	removeChild<T>(child: T): T {
		return child;
	}
	register(_cb: () => void): void {}
	registerEvent(_ref: unknown): void {}
	registerDomEvent(): void {}
	registerInterval(_id: number): void {}
}

export class Events {
	on(_name: string, _cb: (...args: unknown[]) => void): EventRef {
		return { name: _name } as EventRef;
	}
	off(_name: string, _cb: (...args: unknown[]) => void): void {}
	offref(_ref: EventRef): void {}
	trigger(_name: string, ..._args: unknown[]): void {}
	tryTrigger(_name: string, ..._args: unknown[]): void {}
}
export interface EventRef {
	name: string;
}

export class ItemView extends Component {
	leaf: unknown;
	app: unknown;
	contentEl: HTMLElement;
	containerEl: HTMLElement;
	navigation = false;
	constructor(leaf: { app?: unknown } = {}) {
		super();
		this.leaf = leaf;
		this.app = leaf.app;
		this.contentEl = makeEl();
		this.containerEl = makeEl();
	}
	getViewType(): string {
		return "stub-view";
	}
	getDisplayText(): string {
		return "";
	}
	getIcon(): string {
		return "";
	}
	getState(): Record<string, unknown> {
		return {};
	}
	setState(): void {}
	addAction(): void {}
	onOpen(): Promise<void> | void {}
	onClose(): Promise<void> | void {}
	onPaneMenu(): void {}
}
export class MarkdownView extends ItemView {}
export class MarkdownRenderChild extends Component {
	containerEl: HTMLElement;
	constructor(containerEl: HTMLElement) {
		super();
		this.containerEl = containerEl;
	}
	onload(): void {}
	onunload(): void {}
}

export class Modal {
	app: unknown;
	contentEl: HTMLElement;
	titleEl: HTMLElement;
	modalEl: HTMLElement;
	constructor(app: unknown) {
		this.app = app;
		this.contentEl = makeEl();
		this.titleEl = makeEl();
		this.modalEl = makeEl();
	}
	open(): void {}
	close(): void {
		this.onClose();
	}
	onOpen(): void {}
	onClose(): void {}
}

export class FuzzySuggestModal<T> extends Modal {
	setPlaceholder(_p: string): void {}
	getItems(): T[] {
		return [];
	}
	getItemText(_item: T): string {
		return "";
	}
	onChooseItem(_item: T): void {}
}
export const SuggestModal = FuzzySuggestModal;

export function setIcon(): void {}
export function getIcon(): null {
	return null;
}
export function getIconIds(): string[] {
	return [];
}
export const MarkdownRenderer = { render: async (): Promise<void> => undefined };
export class Notice {
	message: string;
	constructor(message: string) {
		this.message = message;
	}
	hide(): void {}
}
export function sanitizeHTML(html: string): string {
	return String(html);
}
export const Keymap = { isModEvent: (): boolean => false };
export async function requestUrl(): Promise<never> {
	throw new Error("no network in tests");
}
export function normalizePath(path: string): string {
	return String(path).replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, "");
}

export class AbstractInputSuggest<T> {
	constructor(public app: unknown, public inputEl: unknown) {}
	close(): void {}
	getSuggestions(_query: string): T[] {
		return [];
	}
}

export class Menu {
	addItem(cb?: (item: MenuItem) => void): this {
		if (cb) cb(makeMenuItem());
		return this;
	}
	addSeparator(): this {
		return this;
	}
	showAtMouseEvent(): void {}
	showAtPosition(): void {}
}
interface MenuItem {
	setTitle(): MenuItem;
	setIcon(): MenuItem;
	onClick(): MenuItem;
	setDisabled(): MenuItem;
}
function makeMenuItem(): MenuItem {
	const item: MenuItem = {
		setTitle: () => item,
		setIcon: () => item,
		onClick: () => item,
		setDisabled: () => item,
	};
	return item;
}

interface StubComponent {
	setValue(v: unknown): StubComponent;
	setPlaceholder(v: string): StubComponent;
	setLimits: (...a: unknown[]) => StubComponent;
	setDynamicTooltip(): StubComponent;
	onChange(cb: (v: never) => void): StubComponent;
	setButtonText(v: string): StubComponent;
	setTooltip(v: string): StubComponent;
	setCta(): StubComponent;
	setWarning(): StubComponent;
	setDisabled(v: boolean): StubComponent;
	setIcon(v: string): StubComponent;
	inputEl: HTMLElement;
}
function makeComponent(): StubComponent {
	const c: StubComponent = {
		setValue: () => c,
		setPlaceholder: () => c,
		setLimits: () => c,
		setDynamicTooltip: () => c,
		onChange: () => c,
		setButtonText: () => c,
		setTooltip: () => c,
		setCta: () => c,
		setWarning: () => c,
		setDisabled: () => c,
		setIcon: () => c,
		inputEl: makeEl("input"),
	};
	return c;
}

export class Setting {
	containerEl: unknown;
	settingEl: HTMLElement;
	controlEl: HTMLElement;
	descEl: HTMLElement;
	constructor(containerEl: unknown) {
		this.containerEl = containerEl;
		this.settingEl = makeEl();
		this.controlEl = makeEl();
		this.descEl = makeEl();
	}
	setName(): this {
		return this;
	}
	setDesc(): this {
		return this;
	}
	setHeading(): this {
		return this;
	}
	setClass(): this {
		return this;
	}
	addText(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addTextArea(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addToggle(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addSlider(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addDropdown(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addButton(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addExtraButton(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
	addColorPicker(cb: (c: StubComponent) => unknown): this {
		cb(makeComponent());
		return this;
	}
}

export class Plugin extends Component {
	app: unknown;
	manifest: Record<string, unknown>;
	constructor(app: unknown, manifest?: Record<string, unknown>) {
		super();
		this.app = app;
		this.manifest = manifest ?? {};
	}
	addCommand(): void {}
	addRibbonIcon(): void {}
	addSettingTab(): void {}
	registerView(): void {}
	addMarkdownCodeBlockProcessor(): void {}
	registerEditorSuggest(): void {}
	loadData(): Promise<unknown> {
		return Promise.resolve(null);
	}
	saveData(): Promise<void> {
		return Promise.resolve();
	}
}

export class PluginSettingTab {
	app: unknown;
	containerEl: HTMLElement;
	plugin: unknown;
	constructor(app: unknown, plugin: unknown) {
		this.app = app;
		this.plugin = plugin;
		this.containerEl = makeEl();
	}
	display(): void {}
	hide(): void {}
}

export class WorkspaceLeaf extends Events {
	app: unknown;
	view: unknown;
	setViewState(): Promise<void> {
		return Promise.resolve();
	}
	getViewState(): { type: string; state: Record<string, unknown> } {
		return { type: "", state: {} };
	}
	detach(): void {}
	revealLeaf(): Promise<void> {
		return Promise.resolve();
	}
}
export class WorkspaceSplit extends Events {
	children: unknown[] = [];
	parent: unknown = null;
	expand(): void {}
}
export class WorkspaceTabs extends Events {
	children: unknown[] = [];
	parent: unknown = null;
}
export class WorkspaceSidedock extends WorkspaceSplit {
	collapsed = false;
	collapse(): void {}
}
export class WorkspaceParent extends Events {
	children: unknown[] = [];
}
export class WorkspaceItem extends Events {}
