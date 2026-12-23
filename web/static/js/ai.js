// 调用 /api/ai：等待期间锁定相关控件、显示已用时间，并允许取消。

import { postJSON } from './core.js';

const TIMEOUT_MS = 180000;

export const FIELD_LABELS = { title: '标题', bullets: '五点描述', description: '产品描述', search_terms: '后台搜索词' };

export const fieldNames = (fields) => fields.map((f) => FIELD_LABELS[f] || f).join('、');

/**
 * @param {object} body 请求内容
 * @param {object} ui
 * @param {HTMLButtonElement} ui.button 触发按钮，等待时显示进度
 * @param {HTMLButtonElement} ui.cancel 取消按钮，只在等待时出现
 * @param {() => Iterable<Element>} ui.lock 等待期间要禁用的控件
 * @param {string} ui.busyText 如“正在生成”
 * @returns {Promise<{status: 'ok'|'error'|'canceled'|'timeout', data?: object}>}
 */
export async function callAI(body, { button, cancel, lock, busyText }) {
  const label = button.textContent;
  const started = Date.now();
  const ctrl = new AbortController();
  let reason = '';
  const stop = (why) => {
    reason ||= why;
    ctrl.abort();
  };
  const onCancel = () => stop('canceled');

  // 只记住原本可用的控件，结束后恢复时不会误开启本来就禁用的按钮
  const locked = [...new Set([button, ...lock()])].filter((n) => n !== cancel && !n.disabled);
  locked.forEach((n) => (n.disabled = true));
  button.textContent = `${busyText}…`;
  cancel.hidden = false;
  cancel.addEventListener('click', onCancel);
  cancel.focus({ preventScroll: true }); // 原来的按钮已禁用，焦点放到唯一能操作的按钮上
  const tick = setInterval(() => {
    button.textContent = `${busyText} ${Math.round((Date.now() - started) / 1000)} 秒`;
  }, 1000);
  const timer = setTimeout(() => stop('timeout'), TIMEOUT_MS);

  try {
    const { ok, data } = await postJSON('/api/ai', body, { signal: ctrl.signal });
    return { status: ok ? 'ok' : 'error', data };
  } catch {
    return { status: reason || 'timeout' };
  } finally {
    clearTimeout(timer);
    clearInterval(tick);
    cancel.removeEventListener('click', onCancel);
    const hadFocus = document.activeElement === cancel;
    cancel.hidden = true;
    locked.forEach((n) => (n.disabled = false));
    button.textContent = label;
    if (hadFocus) button.focus({ preventScroll: true });
  }
}

const hasText = (l, f) => (f === 'bullets' ? (l.bullets || []).some((b) => b.trim()) : Boolean((l[f] || '').trim()));

/**
 * 合并 AI 没有写全的结果：缺失的字段保留原稿；原稿本来就没有内容时，用 AI 写出来的部分。
 * 返回合并后的 Listing 和保留了原稿的字段名。
 */
export function mergePartial(original, listing, missing) {
  const merged = { ...listing, bullets: [...(listing.bullets || [])] };
  const kept = [];
  for (const f of missing) {
    if (!hasText(original, f)) continue;
    merged[f] = f === 'bullets' ? [...original.bullets] : original[f];
    kept.push(f);
  }
  return { listing: merged, kept };
}
