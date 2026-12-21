// 可编辑的 Listing 面板：边改边检查，生成页和检查页共用。
import { LIMITS, FIXES, bytes, chars, checkListing, grade, makeContext } from './rules.js';
import { $, $$, autosize, copyText, debounce, download, stamp, toast } from './core.js';

const SEV_LABEL = { error: '必须修改', warn: '建议修改', info: '提示' };
const fmt = (n) => n.toLocaleString('en-US');

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

export function listingText(l) {
  const parts = [`Title:\n${l.title || ''}`, 'Bullet Points:\n' + (l.bullets || []).filter((b) => b && b.trim()).map((b, i) => `${i + 1}. ${b}`).join('\n')];
  parts.push(`Description:\n${l.description || ''}`, `Search Terms:\n${l.search_terms || ''}`);
  return parts.join('\n\n') + '\n';
}

export class ListingEditor {
  /**
   * @param {HTMLElement} root
   * @param {{getContext: () => object, onChange?: (l) => void, placeholders?: boolean, actions?: {label: string, onClick: () => void, id?: string}[]}} opts
   */
  constructor(root, opts) {
    this.root = root;
    this.opts = opts;
    this.build();
    this.recheck = this.recheck.bind(this);
    this.debounced = debounce(() => {
      this.recheck();
      this.opts.onChange?.(this.get());
    }, 120);
    this.recheck();
  }

  build() {
    const ph = this.opts.placeholders;
    this.root.textContent = '';

    // 总分
    this.scoreEl = el('div', { class: 'score', 'aria-live': 'polite' }, '–');
    this.gradeEl = el('strong');
    this.countsEl = el('span');
    const actions = el('div', { class: 'summary-actions' });
    const mkBtn = (label, fn, id) => {
      const b = el('button', { type: 'button', class: 'btn btn-quiet btn-small', id, text: label });
      b.addEventListener('click', fn);
      actions.append(b);
      return b;
    };
    mkBtn('复制全部', async () => toast((await copyText(listingText(this.get()))) ? '已复制全部内容' : '复制失败，请手动选择文字复制'));
    mkBtn('下载 .txt', () => download(`listing-${stamp()}.txt`, listingText(this.get())));
    this.extra = {};
    for (const a of this.opts.actions || []) this.extra[a.id || a.label] = mkBtn(a.label, a.onClick, a.id);
    this.coverageEl = el('p', { class: 'coverage', hidden: true });
    this.coverageEl.style.gridColumn = '1 / -1';
    this.root.append(el('div', { class: 'summary' }, this.scoreEl, el('div', { class: 'summary-text' }, this.gradeEl, this.countsEl), actions, this.coverageEl));

    this.notesEl = el('div', { class: 'notes', hidden: true }, el('h3', { text: '给你的提示' }), el('ul'));
    this.root.append(this.notesEl);

    // 字段
    this.fields = {};
    const field = (key, label, rows, placeholder) => {
      const ta = el('textarea', { rows, spellcheck: 'true', 'aria-label': label, placeholder: ph ? placeholder : null });
      const count = el('span', { class: 'count' });
      const meter = el('div', { class: 'meter', 'aria-hidden': 'true' }, el('i'));
      const issues = el('ul', { class: 'issues' });
      const copy = el('button', { type: 'button', class: 'btn btn-plain btn-small', text: '复制' });
      copy.addEventListener('click', async () => toast((await copyText(ta.value)) ? `已复制${label}` : '复制失败'));
      const section = el('section', { class: 'field', 'data-field': key }, el('div', { class: 'field-head' }, el('h3', { text: label }), count, copy), ta, meter, issues);
      this.root.append(section);
      this.fields[key] = { ta, count, meter: meter.firstChild, issues };
      return section;
    };

    field('title', '标题', 2, '粘贴商品标题');

    // 五点
    const bulletsWrap = el('div');
    const overall = el('ul', { class: 'issues' });
    const bCopy = el('button', { type: 'button', class: 'btn btn-plain btn-small', text: '复制' });
    bCopy.addEventListener('click', async () => toast((await copyText(this.get().bullets.filter(Boolean).join('\n'))) ? '已复制五点描述' : '复制失败'));
    this.bullets = [];
    for (let i = 0; i < LIMITS.bullets; i++) {
      const ta = el('textarea', { rows: 2, spellcheck: 'true', 'aria-label': `五点描述第 ${i + 1} 条`, placeholder: ph ? (i === 0 ? '粘贴第 1 条；一次粘贴多行会自动拆分到后面几条' : `第 ${i + 1} 条`) : null });
      const count = el('span');
      const meter = el('div', { class: 'meter', 'aria-hidden': 'true' }, el('i'));
      const issues = el('ul', { class: 'issues' });
      bulletsWrap.append(el('div', { class: 'bullet' }, el('div', { class: 'bullet-head' }, el('span', { text: `第 ${i + 1} 条` }), count), ta, meter, issues));
      ta.dataset.index = i;
      ta.addEventListener('paste', (e) => this.onBulletPaste(e, i));
      this.bullets.push({ ta, count, meter: meter.firstChild, issues });
    }
    this.root.append(el('section', { class: 'field', 'data-field': 'bullets' }, el('div', { class: 'field-head' }, el('h3', { text: '五点描述' }), el('span', { class: 'count' }), bCopy), bulletsWrap, overall));
    this.bulletOverall = overall;

    field('description', '产品描述', 6, '粘贴产品描述');
    field('search_terms', '后台搜索词', 3, '粘贴后台搜索词（Search Terms）');

    this.root.addEventListener('input', (e) => {
      if (e.target.tagName === 'TEXTAREA') {
        autosize(e.target);
        this.debounced();
      }
    });
    this.root.addEventListener('click', (e) => {
      const btn = e.target.closest('button.fix');
      if (btn) this.applyFix(btn.dataset.fix, btn.dataset.field, btn.dataset.index);
    });
  }

  onBulletPaste(e, i) {
    const text = e.clipboardData?.getData('text') || '';
    const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    lines.slice(0, LIMITS.bullets - i).forEach((line, k) => {
      const ta = this.bullets[i + k].ta;
      ta.value = line.replace(/^\s*(?:[-*•·]|\d+[.)、])\s*/, '');
      autosize(ta);
    });
    this.debounced();
    toast(`已拆分为 ${Math.min(lines.length, LIMITS.bullets - i)} 条`);
  }

  get() {
    return {
      title: this.fields.title.ta.value,
      bullets: this.bullets.map((b) => b.ta.value),
      description: this.fields.description.ta.value,
      search_terms: this.fields.search_terms.ta.value,
    };
  }

  set(l) {
    this.fields.title.ta.value = l.title || '';
    this.bullets.forEach((b, i) => (b.ta.value = (l.bullets || [])[i] || ''));
    this.fields.description.ta.value = l.description || '';
    this.fields.search_terms.ta.value = l.search_terms || '';
    this.setNotes(l.notes);
    this.recheck();
    requestAnimationFrame(() => $$('textarea', this.root).forEach(autosize));
  }

  setNotes(notes) {
    const ul = $('ul', this.notesEl);
    ul.textContent = '';
    (notes || []).forEach((n) => ul.append(el('li', { text: n })));
    this.notesEl.hidden = !(notes && notes.length);
  }

  context() {
    const c = makeContext(this.opts.getContext());
    c.title = this.fields.title.ta.value;
    return c;
  }

  applyFix(fix, field, index) {
    const fn = FIXES[fix];
    if (!fn) return;
    const ctx = this.context();
    const ta = field === 'bullet' ? this.bullets[+index].ta : this.fields[field].ta;
    const before = ta.value;
    ta.value = fn(before, ctx);
    autosize(ta);
    this.recheck();
    this.opts.onChange?.(this.get());
    toast(before === ta.value ? '没有需要修改的内容' : '已修复');
  }

  renderIssues(ul, list, field, index) {
    ul.textContent = '';
    for (const i of list) {
      const li = el('li', {}, el('span', { class: `sev ${i.sev}`, text: SEV_LABEL[i.sev] }), el('span', { text: i.msg }));
      if (i.fix) {
        li.append(el('button', { type: 'button', class: 'fix', 'data-fix': i.fix, 'data-field': field, 'data-index': index ?? null, text: '修复' }));
      } else {
        li.append(el('span'));
      }
      ul.append(li);
    }
  }

  meter(barEl, value, soft, hard) {
    barEl.style.width = Math.min(100, (value / hard) * 100) + '%';
    barEl.className = value > hard ? 'over' : value > soft ? 'mid' : '';
  }

  recheck() {
    const l = this.get();
    const ctx = this.context();
    const r = checkListing(l, ctx);

    // 标题
    const tn = chars(l.title);
    const t = this.fields.title;
    t.count.textContent = `${fmt(tn)} / ${LIMITS.title}`;
    t.count.classList.toggle('over', tn > LIMITS.title);
    this.meter(t.meter, tn, LIMITS.title, LIMITS.title);
    this.renderIssues(t.issues, r.title, 'title');

    // 五点
    this.bullets.forEach((b, i) => {
      const n = chars(b.ta.value);
      b.count.textContent = n ? `${fmt(n)} / ${LIMITS.bullet}` : '';
      b.count.className = n > LIMITS.bullet ? 'over' : '';
      this.meter(b.meter, n, LIMITS.bullet, LIMITS.bulletHard);
      this.renderIssues(b.issues, r.bullets.perBullet[i], 'bullet', i);
    });
    const filled = l.bullets.filter((b) => b.trim()).length;
    $('[data-field="bullets"] .field-head .count', this.root).textContent = `${filled} / ${LIMITS.bullets} 条`;
    this.renderIssues(this.bulletOverall, r.bullets.overall, 'bullets');

    // 描述
    const dn = chars(l.description);
    const d = this.fields.description;
    d.count.textContent = `${fmt(dn)} / ${fmt(LIMITS.description)}`;
    d.count.classList.toggle('over', dn > LIMITS.description);
    this.meter(d.meter, dn, LIMITS.description, LIMITS.description);
    this.renderIssues(d.issues, r.description, 'description');

    // 搜索词
    const sb = bytes(l.search_terms);
    const s = this.fields.search_terms;
    s.count.textContent = `${sb} / ${LIMITS.searchBytes} 字节`;
    s.count.classList.toggle('over', sb > LIMITS.searchBytes);
    this.meter(s.meter, sb, LIMITS.searchBytes, LIMITS.searchBytes);
    this.renderIssues(s.issues, r.search, 'search_terms');

    // 总分
    if (r.empty) {
      this.scoreEl.textContent = '–';
      this.scoreEl.className = 'score';
      this.gradeEl.textContent = '等待内容';
      this.countsEl.textContent = '粘贴或填写后会自动检查。';
    } else {
      this.scoreEl.textContent = r.score;
      this.scoreEl.className = 'score ' + (r.score >= 90 ? 'good' : r.score >= 60 ? 'mid' : 'bad');
      this.gradeEl.textContent = grade(r.score);
      const { error, warn, info } = r.counts;
      const parts = [];
      if (error) parts.push(`${error} 项必须修改`);
      if (warn) parts.push(`${warn} 项建议修改`);
      if (info) parts.push(`${info} 条提示`);
      this.countsEl.textContent = parts.length ? parts.join('，') : '没有发现问题';
    }
    this.coverageEl.hidden = !r.coverage.length;
    this.coverageEl.textContent = r.coverage.length ? `这些关键词还没有出现在标题、五点或搜索词里：${r.coverage.join('、')}` : '';
    this.result = r;
    return r;
  }
}
