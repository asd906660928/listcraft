// 各页面共用的小工具，没有副作用。

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let toastTimer;
export function toast(msg, ms = 2400) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'visually-hidden';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

export function autosize(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 2 + 'px';
}

// 容器宽度变化（旋转屏幕、缩放窗口、从隐藏变为显示）后重算文本框高度，避免内容被截断。
export function watchAutosize(root) {
  const run = debounce(() => $$('textarea', root).forEach(autosize), 80);
  if (typeof ResizeObserver === 'undefined') {
    window.addEventListener('resize', run);
    return;
  }
  let width = 0;
  new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (!w || w === width) return; // 只关心宽度，高度变化是 autosize 自己引起的
    width = w;
    run();
  }).observe(root);
}

export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 存储已满或被禁用时忽略 */
    }
  },
  del(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* 忽略 */
    }
  },
  // 隐私模式或浏览器设置可能禁用本地存储，跨页带数据前先确认能用
  available() {
    try {
      const k = 'lc:probe';
      localStorage.setItem(k, '1');
      const ok = localStorage.getItem(k) === '1';
      localStorage.removeItem(k);
      return ok;
    } catch {
      return false;
    }
  },
};

// 草稿只保存白名单里的字段。访问码（code）、服务商和 API Key 不在任何白名单里，不会写进本地存储。
export const DRAFT_FIELDS = {
  generate: ['mode', 'marketplace', 'brand', 'product', 'category', 'keywords', 'synonyms', 'features', 'material', 'size', 'color', 'quantity', 'audience', 'package', 'tone', 'extra'],
  optimize: ['marketplace', 'brand', 'keywords'],
};

export function pick(obj, fields) {
  return Object.fromEntries(fields.filter((f) => obj && f in obj).map((f) => [f, obj[f]]));
}

// 读取草稿；旧版本存下的多余字段（例如访问码）会顺便从本地存储里删掉。
export function loadDraft(key, fields) {
  const raw = store.get(key);
  if (!raw || typeof raw !== 'object') return null;
  const clean = pick(raw, fields);
  if (Object.keys(clean).length !== Object.keys(raw).length) store.set(key, clean);
  return clean;
}

export function debounce(fn, ms) {
  let t;
  const run = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  run.cancel = () => clearTimeout(t);
  return run;
}

export function download(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readForm(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.type === 'submit' || el.type === 'button') continue;
    if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else {
      out[el.name] = el.value;
    }
  }
  return out;
}

export function fillForm(form, data) {
  for (const el of form.elements) {
    if (!el.name || !(el.name in data)) continue;
    if (el.type === 'radio') el.checked = el.value === data[el.name];
    else el.value = data[el.name] ?? '';
  }
}

export async function postJSON(url, body, { signal } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    return { ok: false, status: 0, data: { error: '网络连接失败，请检查网络后重试。' } };
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = { error: `服务器返回了异常响应（${res.status}），请稍后再试。` };
  }
  return { ok: res.ok, status: res.status, data };
}

export function showError(el, msg) {
  if (!el) return;
  el.textContent = msg || '';
  el.hidden = !msg;
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
