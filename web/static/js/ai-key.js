// 访客选择 AI 服务、填写自己的 API Key。生成页和检查页共用。
//
// Key 只放在 sessionStorage：只对当前标签页有效，关闭后由浏览器删除，不写进 localStorage 的草稿。
// 每家服务分开保存，切换时不会把一家的 Key 带给另一家。

import { showError } from './core.js';

const KEY = 'lc:ai-key';

const cleanState = (raw) => {
  const keys = {};
  for (const [id, v] of Object.entries(raw?.keys ?? {})) {
    if (typeof v === 'string' && v) keys[id] = v;
  }
  return { provider: typeof raw?.provider === 'string' ? raw.provider : null, keys };
};

export const keyStore = {
  load() {
    try {
      return cleanState(JSON.parse(sessionStorage.getItem(KEY)));
    } catch {
      return cleanState(null);
    }
  },
  save(state) {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* 浏览器禁用了存储：Key 只留在输入框里 */
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* 忽略 */
    }
  },
};

/** Key 输入框下面的说明：发给谁、用什么模型、谁付费、存在哪里。 */
export function keyNote({ id, maker, host, model, official }) {
  const parts = [`使用 ${model}，费用由你的${official ? ` ${maker} ` : ''}账户承担。`];
  parts.push(`Key 经本站服务器转发到 ${host}，本站不保存，关闭标签页就会删除。`);
  if (id === 'gemini' && official) parts.push('使用免费额度时，Google 可能会用你提交的内容改进产品，请不要填写保密信息。');
  return parts.join('');
}

/**
 * 接管表单里的服务商和 Key 字段。页面没有这些字段时（站点关闭了自带 Key），各方法仍可安全调用。
 * @returns {{fields: () => object, missing: () => string, fail: (field: string, msg: string) => void, clear: () => void, ready: () => boolean}}
 */
export function bindKey(form) {
  const { provider: select, api_key: input, code } = form.elements;
  const root = form.ownerDocument;
  const errorEl = root.getElementById('key-error');

  // 错误显示在输入框旁边：提交按钮可能离得很远，焦点跳过来后要能看到原因
  const fail = (field, msg) => {
    showError(errorEl, msg);
    const row = form.elements[field]?.closest('.row');
    row?.classList.add('invalid');
    row?.scrollIntoView({ block: 'center' });
    form.elements[field]?.focus({ preventScroll: true });
  };
  const clearError = () => {
    if (errorEl) showError(errorEl, '');
  };
  form.addEventListener('input', clearError);
  form.addEventListener('change', clearError);

  if (!select || !input) {
    return { fields: () => ({ code: code?.value ?? '' }), missing: () => '', fail, clear: clearError, ready: () => Boolean(code?.value) };
  }

  const link = root.getElementById('key-link');
  const insecure = root.getElementById('key-insecure');
  let state = keyStore.load();

  const render = () => {
    const own = select.value !== '';
    const { name, maker, model, host, keysUrl, placeholder, official } = select.selectedOptions[0].dataset;
    form.querySelectorAll('[data-own-key]').forEach((n) => (n.hidden = !own));
    form.querySelectorAll('[data-site-key]').forEach((n) => (n.hidden = own));
    input.value = own ? (state.keys[select.value] ?? '') : '';
    input.closest('.row').classList.remove('invalid');
    if (!own) return;
    input.placeholder = placeholder || `${name} 的 API Key`;
    root.getElementById('key-note-text').textContent = keyNote({ id: select.value, maker, model, host, official });
    link.hidden = !keysUrl;
    if (keysUrl) link.href = keysUrl;
    insecure.hidden = window.isSecureContext;
  };

  if ([...select.options].some((o) => o.value === state.provider)) select.value = state.provider;
  render();

  select.addEventListener('change', () => {
    state.provider = select.value;
    keyStore.save(state);
    render();
  });
  input.addEventListener('input', () => {
    const v = input.value.trim();
    if (v) state.keys[select.value] = v;
    else delete state.keys[select.value];
    state.provider = select.value;
    keyStore.save(state);
  });

  return {
    // 用自己的 Key 时不带访问码，用站点额度时不带 Key
    fields: () => (select.value
      ? { provider: select.value, api_key: input.value.trim(), code: '' }
      : { provider: '', api_key: '', code: code?.value ?? '' }),
    missing: () => (select.value && !input.value.trim()
      ? `请先填写你自己的 ${select.selectedOptions[0].dataset.name} API Key。`
      : ''),
    fail,
    // 已经可以直接使用，不需要再填什么
    ready: () => Boolean(select.value ? input.value.trim() : !code || code.value),
    // 在 form.reset() 之后调用
    clear() {
      clearError();
      state = cleanState(null);
      keyStore.clear();
      render();
    },
  };
}

/** 服务器指出这些字段有问题时，页面应该把焦点放过去。 */
export const KEY_FIELDS = new Set(['code', 'api_key', 'provider']);
