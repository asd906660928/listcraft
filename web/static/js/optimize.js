import { $, $$, DRAFT_FIELDS, debounce, fillForm, loadDraft, pick, readForm, showError, store, toast } from './core.js';
import { callAI, fieldNames, mergePartial } from './ai.js';
import { bindKey, KEY_FIELDS } from './ai-key.js';
import { issueSummary } from './rules.js';
import { ListingEditor } from './editor.js';

const LISTING_KEY = 'lc:opt-listing';
const FORM_KEY = 'lc:opt-form';

const form = $('#opt-form');
const errorEl = $('#opt-error');
const aiBtn = $('#opt-ai');
const keyBox = $('#opt-key'); // 站点不需要访客填写任何凭证时没有这一组
const aiKey = bindKey(form);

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
if (window.matchMedia('(min-width: 981px)').matches) {
  // 右侧栏不宜太高，否则“交给 AI 改写”会落到屏幕外：Key 填好后收起，窗口较矮时两组只展开一组
  if (keyBox) keyBox.open = !aiKey.ready();
  settings.open = !keyBox?.open || window.innerHeight >= 800;
}

const saveForm = debounce(() => store.set(FORM_KEY, pick(readForm(form), DRAFT_FIELDS.optimize)), 300);
for (const node of [form, market]) {
  for (const type of ['input', 'change']) {
    node.addEventListener(type, () => {
      saveForm();
      editor.recheck();
      showError(errorEl, '');
      $$('.row.invalid', form).forEach((r) => r.classList.remove('invalid'));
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
  aiKey.clear();
  editor.set({ title: '', bullets: [], description: '', search_terms: '' });
  editor.clearHistory();
  store.del(LISTING_KEY);
  store.del(FORM_KEY);
  showError(errorEl, '');
  toast('内容、设置和本地草稿都已清空');
});

function invalidKey(name, msg) {
  if (keyBox) keyBox.open = true; // 先展开，里面的输入框才能获得焦点
  aiKey.fail(name, msg);
}

if (aiBtn) {
  aiBtn.addEventListener('click', async () => {
    const l = editor.get();
    if (!l.title.trim() && !l.bullets.some((b) => b.trim())) {
      showError(errorEl, '请先粘贴需要改写的标题或五点描述。');
      return;
    }
    const noKey = aiKey.missing();
    if (noKey) {
      invalidKey('api_key', noKey);
      return;
    }
    const f = readForm(form);
    const result = editor.recheck();
    const body = {
      mode: 'rewrite',
      marketplace: f.marketplace,
      brand: f.brand,
      keywords: f.keywords,
      ...aiKey.fields(),
      title: l.title,
      bullets: l.bullets.filter((b) => b.trim()),
      description: l.description,
      search_terms: l.search_terms,
      issues: issueSummary(result),
    };
    showError(errorEl, '');
    editor.closeAsk();
    const { status, data } = await callAI(body, {
      button: aiBtn,
      cancel: $('#opt-cancel'),
      busyText: '正在改写',
      // 正文也锁定：结果回来会整体替换，等待期间的修改会丢
      lock: () => [...form.elements, ...$$('button', $('.opt-bar')), ...$$('textarea, button', $('#opt-editor'))],
    });
    if (status === 'canceled') {
      toast('已取消改写，内容没有改动');
      return;
    }
    if (status === 'timeout') {
      showError(errorEl, '等待时间过长，已停止，内容没有改动。请稍后再试。');
      return;
    }
    if (status === 'error') {
      if (KEY_FIELDS.has(data.field)) invalidKey(data.field, data.error);
      else showError(errorEl, data.error || '改写失败，请稍后再试。');
      return;
    }
    applyRewrite(l, data);
  });
}

function applyRewrite(original, { listing, partial, missing_fields: missing = [] }) {
  const { listing: merged, kept } = partial ? mergePartial(original, listing, missing) : { listing, kept: [] };
  editor.snapshot('AI 改写');
  editor.set(merged);
  editor.commit();
  editor.reveal();
  if (!partial) {
    toast('AI 已改写，不满意可以撤销');
    return;
  }

  const blank = missing.filter((f) => !kept.includes(f));
  const text = `部分生成（缺少：${fieldNames(missing)}）。` +
    (kept.length ? `${fieldNames(kept)}保留了你的原稿，其余已改写。` : '') +
    (blank.length ? `${fieldNames(blank)}原稿里也没有，请补全或重新改写。` : '');
  const choices = [['保留这份结果', null, true]];
  const written = (listing.bullets || []).length;
  if (kept.includes('bullets') && written) {
    choices.push([`五点改用 AI 写的 ${written} 条`, () => {
      editor.snapshot('改用 AI 的五点');
      editor.set({ ...editor.get(), bullets: listing.bullets, notes: editor.notes });
      editor.commit();
    }]);
  }
  choices.push(['撤销改写', () => editor.undo()]);
  editor.ask(editor.summaryEl, text, choices);
}
