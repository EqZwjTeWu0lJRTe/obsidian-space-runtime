export function section(container, title, desc) {
  const box = container.createDiv({ cls: 'sr-sys-section' });
  box.createDiv({ cls: 'sr-sys-section-title', text: title });
  if (desc) box.createDiv({ cls: 'sr-sys-section-desc', text: desc });
  return box;
}

export function row(parent, label, desc) {
  const line = parent.createDiv({ cls: 'sr-sys-row' });
  const left = line.createDiv({ cls: 'sr-sys-label' });
  left.createDiv({ cls: 'sr-sys-name', text: label });
  if (desc) left.createDiv({ cls: 'sr-sys-desc', text: desc });
  return line.createDiv({ cls: 'sr-sys-control' });
}

export function textInput(parent, label, desc, value, onchange) {
  const input = row(parent, label, desc).createEl('input', { cls: 'sr-input' });
  input.type = 'text';
  input.value = value;
  input.addEventListener('change', () => onchange(input.value.trim()));
}

export function numberInput(parent, label, desc, value, min, max, step, onchange) {
  const input = row(parent, label, desc).createEl('input', { cls: 'sr-input' });
  input.type = 'number';
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.addEventListener('change', () => onchange(Number(input.value)));
}

export function toggle(parent, label, desc, value, onchange) {
  const input = row(parent, label, desc).createEl('input', { cls: 'sr-sys-check' });
  input.type = 'checkbox';
  input.checked = Boolean(value);
  input.addEventListener('change', () => onchange(input.checked));
}

export function select(parent, label, desc, value, options, onchange) {
  const box = row(parent, label, desc).createEl('select', { cls: 'sr-input' });
  for (const item of options) {
    const option = box.createEl('option', { text: item[1] });
    option.value = item[0];
  }
  box.value = value;
  box.addEventListener('change', () => onchange(box.value));
}

export function action(parent, label, onClick, cls) {
  const button = parent.createEl('button', { cls: 'sr-btn ' + (cls || 'is-secondary'), text: label });
  button.addEventListener('click', onClick);
  return button;
}

export function hint(parent, text) {
  return parent.createDiv({ cls: 'sr-sys-hint', text });
}

const PANEL_SIZE_KEY = 'sr:system-panel-size';
export const DEFAULT_PANEL_SIZE = { width: 1080, height: 720 };

const clampSize = (value, min, max, fallback) => {
  const num = Number(value);
  return Number.isFinite(num) ? Math.min(max, Math.max(min, Math.round(num))) : fallback;
};

export function readSystemPanelSize() {
  try {
    const raw = window.localStorage.getItem(PANEL_SIZE_KEY);
    if (!raw) return { ...DEFAULT_PANEL_SIZE };
    const data = JSON.parse(raw);
    return {
      width: clampSize(data.width, 560, 1600, DEFAULT_PANEL_SIZE.width),
      height: clampSize(data.height, 400, 1200, DEFAULT_PANEL_SIZE.height),
    };
  } catch {
    return { ...DEFAULT_PANEL_SIZE };
  }
}

export function writeSystemPanelSize(size) {
  try {
    window.localStorage.setItem(
      PANEL_SIZE_KEY,
      JSON.stringify({
        width: clampSize(size.width, 560, 1600, DEFAULT_PANEL_SIZE.width),
        height: clampSize(size.height, 400, 1200, DEFAULT_PANEL_SIZE.height),
      }),
    );
  } catch {
    /* 存储不可用时保持默认尺寸 */
  }
}

/** 仅作用于以模态框打开的系统面板（状态管理 / 后台服务 / 模板仓库）。 */
export function applySystemPanelSize(container) {
  if (!container.classList.contains('sr-modal-body')) return false;
  const modal = container.closest('.modal');
  if (!modal) return false;
  const view = container.ownerDocument?.defaultView ?? window;
  const size = readSystemPanelSize();
  const width = Math.min(size.width, view.innerWidth - 32);
  const height = Math.min(size.height, view.innerHeight - 96);
  modal.style.width = width + 'px';
  modal.style.maxWidth = 'calc(100vw - 32px)';
  container.style.height = height + 'px';
  container.style.maxHeight = 'calc(100vh - 96px)';
  return true;
}
