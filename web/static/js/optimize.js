import { $, debounce, fillForm, postJSON, readForm, showError, store, toast } from './core.js';
import { issueSummary } from './rules.js';
import { ListingEditor } from './editor.js';

const LISTING_KEY = 'lc:opt-listing';
const FORM_KEY = 'lc:opt-form';

const form = $('#opt-form');
const errorEl = $('#opt-error');
const aiBtn = $('#opt-ai');

let previous = null; // AI 改写前的版本，用于撤销

const editor = new ListingEditor($('#opt-editor'), {
  placeholders: true,
  getContext: () => {
    const f = readForm(form);
    return { marketplace: f.marketplace, brand: f.brand, keywords: f.keywords };
  },
  onChange: (l) => store.set(LISTING_KEY, l),
  actions: aiBtn ? [{ id: 'undo-ai', label: '撤销 AI 改写', onClick: undo }] : [],
});
const undoBtn = editor.extra['undo-ai'];
if (undoBtn) undoBtn.hidden = true;

function undo() {
  if (!previous) return;
  editor.set(previous);
  store.set(LISTING_KEY, previous);
  previous = null;
  undoBtn.hidden = true;
  toast('已恢复改写前的内容');
}

const savedForm = store.get(FORM_KEY);
if (savedForm) fillForm(form, savedForm);
const saved = store.get(LISTING_KEY);
if (saved) editor.set(saved);

const saveForm = debounce(() => store.set(FORM_KEY, readForm(form)), 300);
form.addEventListener('input', () => {
  saveForm();
  editor.recheck();
  showError(errorEl, '');
});
form.addEventListener('change', () => {
  saveForm();
  editor.recheck();
});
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
  editor.set(SAMPLE);
  store.set(LISTING_KEY, SAMPLE);
  toast('已填入一条问题较多的示例，看看都查出了什么');
});

$('#opt-clear').addEventListener('click', () => {
  editor.set({ title: '', bullets: [], description: '', search_terms: '' });
  store.del(LISTING_KEY);
  previous = null;
  if (undoBtn) undoBtn.hidden = true;
  toast('已清空');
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
        return;
      }
      previous = l;
      editor.set(data.listing);
      store.set(LISTING_KEY, data.listing);
      if (undoBtn) undoBtn.hidden = false;
      toast('AI 已改写，不满意可以撤销');
      $('#opt-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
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
