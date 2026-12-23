import { $, DRAFT_FIELDS, debounce, fillForm, loadDraft, pick, postJSON, readForm, showError, store, toast } from './core.js';
import { issueSummary } from './rules.js';
import { ListingEditor } from './editor.js';

const LISTING_KEY = 'lc:opt-listing';
const FORM_KEY = 'lc:opt-form';

const form = $('#opt-form');
const errorEl = $('#opt-error');
const aiBtn = $('#opt-ai');

const editor = new ListingEditor($('#opt-editor'), {
  placeholders: true,
  getContext: () => {
    const f = readForm(form);
    return { marketplace: f.marketplace, brand: f.brand, keywords: f.keywords };
  },
  onChange: (l) => store.set(LISTING_KEY, l),
});

const savedForm = loadDraft(FORM_KEY, DRAFT_FIELDS.optimize);
if (savedForm) fillForm(form, savedForm);
const saved = store.get(LISTING_KEY);
if (saved) editor.set(saved);

const settings = $('#opt-settings');
const market = form.elements.marketplace; // 在表单外面，用 form 属性关联，事件需要单独监听
if (window.matchMedia('(min-width: 981px)').matches) settings.open = true;

const saveForm = debounce(() => store.set(FORM_KEY, pick(readForm(form), DRAFT_FIELDS.optimize)), 300);
for (const node of [form, market]) {
  for (const type of ['input', 'change']) {
    node.addEventListener(type, () => {
      saveForm();
      editor.recheck();
      showError(errorEl, '');
    });
  }
}
form.addEventListener('submit', (e) => e.preventDefault());

const SAMPLE = {
  title: 'BEST Water Bottle Insulated Stainless Steel Water Bottle 32oz Water Bottle with Straw Lid, Keeps Cold 24 Hrs!! Free Shipping',
  bullets: [
    '【LEAK PROOF】 Our antibacterial lid keeps germs away and never leaks in your bag.',
    '★ KEEPS COLD 24 HOURS ★ double wall vacuum insulation keeps drinks cold all day',
    'BPA free',
    'Perfect gift for men women kids, contact us at support@example.com for any question.',
    '',
  ],
  description: '<p>Our water bottle is the best on the market.</p><br><b>Order now!</b>',
  search_terms: 'Water bottle, insulated, Trailmate, best water bottle, gym bottle, hiking, the, and, B0ABCDEFGH',
};

$('#opt-sample').addEventListener('click', () => {
  fillForm(form, { marketplace: 'US', brand: 'Trailmate', keywords: 'insulated water bottle, 32 oz water bottle, sports water bottle' });
  saveForm();
  editor.snapshot('填入示例');
  editor.set(SAMPLE);
  store.set(LISTING_KEY, SAMPLE);
  toast('已填入一条问题较多的示例，看看都查出了什么');
});

$('#opt-clear').addEventListener('click', () => {
  // 先取消还没执行的自动保存，避免清空后又被写回去
  saveForm.cancel();
  editor.debounced.cancel();
  form.reset();
  editor.set({ title: '', bullets: [], description: '', search_terms: '' });
  editor.clearHistory();
  store.del(LISTING_KEY);
  store.del(FORM_KEY);
  showError(errorEl, '');
  toast('内容、设置和本地草稿都已清空');
});

if (aiBtn) {
  aiBtn.addEventListener('click', async () => {
    const l = editor.get();
    if (!l.title.trim() && !l.bullets.some((b) => b.trim())) {
      showError(errorEl, '请先粘贴需要改写的标题或五点描述。');
      return;
    }
    const f = readForm(form);
    const result = editor.recheck();
    const body = {
      mode: 'rewrite',
      marketplace: f.marketplace,
      brand: f.brand,
      keywords: f.keywords,
      code: f.code || '',
      title: l.title,
      bullets: l.bullets.filter((b) => b.trim()),
      description: l.description,
      search_terms: l.search_terms,
      issues: issueSummary(result),
    };
    showError(errorEl, '');
    aiBtn.disabled = true;
    const label = aiBtn.textContent;
    const started = Date.now();
    aiBtn.textContent = '正在改写…';
    const tick = setInterval(() => {
      aiBtn.textContent = `正在改写 ${Math.round((Date.now() - started) / 1000)} 秒`;
    }, 1000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 180000);
    try {
      const { ok, data } = await postJSON('/api/ai', body, { signal: ctrl.signal });
      if (!ok) {
        showError(errorEl, data.error || '改写失败，请稍后再试。');
        if (data.field === 'code') {
          settings.open = true;
          form.elements.code?.focus();
        }
        return;
      }
      editor.snapshot('AI 改写');
      editor.set(data.listing);
      store.set(LISTING_KEY, editor.get());
      toast('AI 已改写，不满意可以撤销');
      editor.reveal();
    } catch {
      showError(errorEl, '等待时间过长，已停止。请稍后再试。');
    } finally {
      clearTimeout(timer);
      clearInterval(tick);
      aiBtn.disabled = false;
      aiBtn.textContent = label;
    }
  });
}
