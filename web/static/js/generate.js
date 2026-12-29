import { $, $$, DRAFT_FIELDS, debounce, fillForm, loadDraft, pick, readForm, showError, store, toast } from './core.js';
import { callAI, fieldNames } from './ai.js';
import { bindKey, KEY_FIELDS } from './ai-key.js';
import { ENGLISH_MARKETS } from './rules.js';
import { generateLocal, SAMPLE } from './template-engine.js';
import { ListingEditor } from './editor.js';

const FORM_KEY = 'lc:gen-form';
const RESULT_KEY = 'lc:gen-result';
const CJK = /[\u3400-\u9fff]/;
const AI_ON = document.body.dataset.ai === '1';

const form = $('#gen-form');
const errorEl = $('#gen-error');
const submit = $('#gen-submit');
const empty = $('#gen-empty');
const editorRoot = $('#gen-editor');
const hint = $('#mode-hint');
const featCount = $('#feat-count');

const aiKey = bindKey(form);

const mode = () => (AI_ON ? readForm(form).mode || 'template' : 'template');

const editor = new ListingEditor(editorRoot, {
  getContext: () => {
    const f = readForm(form);
    return { marketplace: f.marketplace, brand: f.brand, keywords: f.keywords };
  },
  onChange: (l) => store.set(RESULT_KEY, { ...l, notes: editor.notes }),
  actions: [
    { label: '返回修改资料', onClick: backToForm },
    {
      label: '在检查工具中打开',
      onClick: () => {
        if (!store.available()) {
          toast('浏览器禁用了本地存储，内容带不过去。请先用“复制全部”或“下载 .txt”保存，再到检查工具里粘贴。', 6000);
          return;
        }
        store.set('lc:opt-listing', editor.get());
        store.set('lc:opt-form', pick(readForm(form), DRAFT_FIELDS.optimize));
        location.href = '/optimize';
      },
    },
  ],
});

function showResult(listing, { scroll = true } = {}) {
  if (!editorRoot.hidden) editor.snapshot('重新生成');
  empty.hidden = true;
  editorRoot.hidden = false;
  editor.set(listing);
  store.set(RESULT_KEY, listing);
  if (scroll) editor.reveal();
}

function backToForm() {
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  form.elements.product.focus({ preventScroll: true });
}

// 有内容的选填分组展开，没有内容的收起
function openFilled() {
  $$('details.fold', form).forEach((d) => {
    d.open = $$('input, textarea', d).some((n) => n.value.trim());
  });
}

// ---------- 生成方式切换 ----------

function applyMode() {
  const ai = mode() === 'ai';
  $$('[data-ai-only]', form).forEach((node) => {
    if (node.tagName === 'OPTION') {
      node.disabled = !ai;
    } else {
      node.hidden = !ai;
    }
  });
  const market = form.elements.marketplace;
  if (!ai && !ENGLISH_MARKETS.has(market.value)) {
    market.value = 'US';
    toast('模板生成只支持英语站点，已切换到美国站', 4000);
  }
  if (hint) {
    hint.textContent = ai
      ? 'AI 生成：可以用中文填写，按所选站点的语言输出，通常需要 20–60 秒。'
      : '模板生成：请用英文填写，在浏览器里立即生成，适合英语站点。';
  }
  submit.textContent = ai ? '用 AI 生成' : '生成 Listing';
}

function countFeatures() {
  const n = (form.elements.features.value || '').split('\n').filter((l) => l.trim()).length;
  featCount.textContent = `${n} 条`;
}

// ---------- 草稿 ----------

const saveDraft = debounce(() => store.set(FORM_KEY, pick(readForm(form), DRAFT_FIELDS.generate)), 300);
const CONTEXT_FIELDS = new Set(['marketplace', 'brand', 'keywords']);
form.addEventListener('input', (e) => {
  if (!editorRoot.hidden && CONTEXT_FIELDS.has(e.target.name)) editor.recheck();
  saveDraft();
  countFeatures();
  showError(errorEl, '');
  $$('.row.invalid', form).forEach((r) => r.classList.remove('invalid'));
});
form.addEventListener('change', (e) => {
  if (e.target.name === 'mode') applyMode(); // 可能会改动站点
  if (!editorRoot.hidden) editor.recheck();
  saveDraft();
});

const draft = loadDraft(FORM_KEY, DRAFT_FIELDS.generate);
if (draft) fillForm(form, draft);
applyMode();
countFeatures();
openFilled();
const last = store.get(RESULT_KEY);
if (last && (last.title || (last.bullets || []).some(Boolean))) showResult(last, { scroll: false });

$('#gen-sample').addEventListener('click', () => {
  fillForm(form, SAMPLE);
  countFeatures();
  openFilled();
  if (!editorRoot.hidden) editor.recheck();
  saveDraft();
  toast('已填入示例，点“生成 Listing”看看结果');
});

$('#gen-clear').addEventListener('click', () => {
  const keepMode = mode();
  // 先取消还没执行的自动保存，避免清空后又被写回去
  saveDraft.cancel();
  editor.debounced.cancel();
  form.reset();
  aiKey.clear();
  if (AI_ON) fillForm(form, { mode: keepMode });
  applyMode();
  countFeatures();
  openFilled();
  store.del(FORM_KEY);
  store.del(RESULT_KEY);
  editor.set({});
  editor.clearHistory();
  editorRoot.hidden = true;
  empty.hidden = false;
  showError(errorEl, '');
  toast('表单和生成结果都已清空');
});

// ---------- 生成 ----------

function invalid(name, msg) {
  const input = form.elements[name];
  input?.closest('.row')?.classList.add('invalid');
  input?.focus();
  showError(errorEl, msg);
}

let busy = false;

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (busy) return;
  const data = readForm(form);
  showError(errorEl, '');

  if (!data.product.trim() && !data.features.trim()) {
    invalid('product', '请至少填写产品名称或产品卖点。');
    return;
  }

  if (mode() === 'template') {
    const text = [data.brand, data.product, data.keywords, data.features, data.material, data.size, data.color, data.audience, data.package, data.synonyms].join(' ');
    if (CJK.test(text)) {
      invalid('features', AI_ON
        ? '模板生成不会翻译中文。请改用英文填写，或切换到“AI 生成”。'
        : '模板生成不会翻译中文，请用英文填写产品信息。');
      return;
    }
    showResult(generateLocal(data));
    toast('已生成，可以直接修改');
    return;
  }

  // AI 生成
  const noKey = aiKey.missing();
  if (noKey) {
    aiKey.fail('api_key', noKey);
    return;
  }
  busy = true;
  editor.closeAsk();
  const { status, data: res } = await callAI({ ...data, ...aiKey.fields(), mode: 'generate' }, {
    button: submit,
    cancel: $('#gen-cancel'),
    busyText: '正在生成',
    lock: () => form.elements,
  });
  busy = false;
  if (status === 'canceled') {
    toast('已取消生成');
    return;
  }
  if (status === 'timeout') {
    showError(errorEl, '等待时间过长，已停止。请稍后再试，或减少输入内容。');
    return;
  }
  if (status === 'error') {
    if (KEY_FIELDS.has(res.field)) aiKey.fail(res.field, res.error);
    else showError(errorEl, res.error || '生成失败，请稍后再试。');
    return;
  }
  showResult(res.listing);
  if (!res.partial) {
    toast('AI 已生成，可以直接修改');
    return;
  }
  const missing = fieldNames(res.missing_fields || []);
  editor.ask(editor.summaryEl, `部分生成（缺少：${missing}）。可以自己补充，也可以重新生成一次。`, [['知道了', null, true]]);
});
