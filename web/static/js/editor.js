// 可编辑的 Listing 面板：边改边检查，生成页和检查页共用。
import { CLEAN_LABEL, FIXES, LIMITS, TRIM_FIXES, bytes, chars, checkListing, fixAll, getLimits, grade, hasBatchFix, makeContext, mobileTitle, scopeNote, tone } from './rules.js';
import { $, $$, autosize, copyText, debounce, download, stamp, toast, watchAutosize } from './core.js';

const SEV_LABEL = { error: '必须修改', warn: '建议修改', info: '提示' };
const MAX_HISTORY = 20;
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

// 截断修复删掉的末尾内容。两边先统一空格再比较，避免把多余空格也算进去。
function removedTail(before, after) {
  const a = before.replace(/\s+/g, ' ').trim();
  return a.slice(after.replace(/\s+/g, ' ').length).trim();
}

function preview(s) {
  const cs = [...s];
  return cs.length > 60 ? `${cs.slice(0, 28).join('')} … ${cs.slice(-28).join('')}` : s;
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
    this.history = []; // 撤销用的快照，最多 MAX_HISTORY 步
    this.typing = false; // 上一个快照之后是否已经手动输入过
    this.notes = [];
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

    // 格式评分
    this.scoreEl = el('div', { class: 'score', 'aria-live': 'polite' }, '–');
    const scoreBox = el('div', { class: 'score-box' }, this.scoreEl, el('span', { text: '格式评分' }));
    this.gradeEl = el('strong');
    this.countsEl = el('span');
    const actions = el('div', { class: 'summary-actions' });
    const mkBtn = (label, fn, id) => {
      const b = el('button', { type: 'button', class: 'btn btn-quiet btn-small', id, text: label });
      b.addEventListener('click', fn);
      actions.append(b);
      return b;
    };
    this.undoBtn = mkBtn('撤销', () => this.undo());
    this.undoBtn.disabled = true;
    this.fixAllBtn = mkBtn('一键修复格式项', () => this.applyAllFixes());
    mkBtn('复制全部', async () => toast((await copyText(listingText(this.get()))) ? '已复制全部内容' : '复制失败，请手动选择文字复制'));
    mkBtn('下载 .txt', () => download(`listing-${stamp()}.txt`, listingText(this.get())));
    this.extra = {};
    for (const a of this.opts.actions || []) this.extra[a.id || a.label] = mkBtn(a.label, a.onClick, a.id);
    this.coverageEl = el('p', { class: 'coverage', hidden: true });
    this.scopeEl = el('p', { class: 'coverage scope', hidden: true });
    this.summaryEl = el('div', { class: 'summary', tabindex: '-1' }, scoreBox, el('div', { class: 'summary-text' }, this.gradeEl, this.countsEl), actions, this.coverageEl, this.scopeEl);
    this.root.append(this.summaryEl);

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
    this.mobileEl = el('span', { class: 'phone' });
    this.mobileRow = el('div', { class: 'mobile-title', hidden: true }, el('span', { text: '手机搜索结果里大约显示：' }), this.mobileEl);
    this.fields.title.issues.before(this.mobileRow);

    // 五点
    const bulletsWrap = el('div');
    const overall = el('ul', { class: 'issues' });
    const bCopy = el('button', { type: 'button', class: 'btn btn-plain btn-small', text: '复制全部五点' });
    bCopy.addEventListener('click', async () => toast((await copyText(this.get().bullets.filter(Boolean).join('\n'))) ? '已复制五点描述' : '复制失败'));
    this.bullets = [];
    for (let i = 0; i < LIMITS.bullets; i++) {
      const ta = el('textarea', { rows: 2, spellcheck: 'true', 'aria-label': `五点描述第 ${i + 1} 条`, placeholder: ph ? (i === 0 ? '粘贴第 1 条；一次粘贴多行会自动拆分到后面几条' : `第 ${i + 1} 条`) : null });
      const count = el('span');
      const meter = el('div', { class: 'meter', 'aria-hidden': 'true' }, el('i'));
      const issues = el('ul', { class: 'issues' });
      const copy = el('button', { type: 'button', class: 'btn btn-plain btn-small', 'aria-label': `复制第 ${i + 1} 条`, text: '复制' });
      copy.addEventListener('click', async () => {
        if (!ta.value.trim()) toast(`第 ${i + 1} 条还没有内容`);
        else toast((await copyText(ta.value)) ? `已复制第 ${i + 1} 条` : '复制失败，请手动选择文字复制');
      });
      bulletsWrap.append(el('div', { class: 'bullet' }, el('div', { class: 'bullet-head' }, el('span', { text: `第 ${i + 1} 条` }), count, copy), ta, meter, issues));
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
        this.closeAsk(); // 内容变了，之前的确认提示作废
        autosize(e.target);
        this.debounced();
      }
    });
    watchAutosize(this.root);
    // 程序改过内容后浏览器自带的 Ctrl+Z 会失效，所以把之后的第一次手动输入也记成一步
    this.root.addEventListener('beforeinput', (e) => {
      if (e.target.tagName === 'TEXTAREA' && this.history.length && !this.typing) {
        this.snapshot('手动修改');
        this.typing = true;
      }
    });
    this.root.addEventListener('click', (e) => {
      const btn = e.target.closest('button.fix');
      if (btn) this.applyFix(btn.dataset.fix, btn.dataset.field, btn.dataset.index);
      else if (e.target.closest('button.goto-verify')) this.gotoVerify();
    });
  }

  // ---------- 撤销 ----------

  // 在改动内容之前调用
  snapshot(label) {
    this.history.push({ label, listing: { ...this.get(), notes: this.notes } });
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.typing = false;
    this.renderUndo();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.typing = false;
    this.set(last.listing);
    this.renderUndo();
    this.opts.onChange?.(this.get());
    toast(`已撤销：${last.label}`);
  }

  clearHistory() {
    this.history = [];
    this.typing = false;
    this.renderUndo();
  }

  renderUndo() {
    const last = this.history.at(-1);
    this.undoBtn.disabled = !last;
    this.undoBtn.title = last ? `撤销：${last.label}` : '没有可以撤销的操作';
  }

  // ---------- 内联确认条 ----------

  /** 在 anchor 后面显示一条确认提示；同一时间只显示一条。 */
  ask(anchor, text, choices) {
    this.closeAsk();
    const bar = el('div', { class: 'ask', role: 'group', 'aria-label': '请确认' }, el('p', { text }));
    const row = el('div', { class: 'ask-actions' });
    for (const [label, fn, primary] of choices) {
      const b = el('button', { type: 'button', class: `btn btn-small ${primary ? 'btn-primary' : 'btn-quiet'}`, text: label });
      b.addEventListener('click', () => {
        this.closeAsk();
        fn?.();
      });
      row.append(b);
    }
    bar.append(row);
    anchor.after(bar);
    this.askEl = bar;
    bar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    $('button', bar).focus({ preventScroll: true });
  }

  closeAsk() {
    this.askEl?.remove();
    this.askEl = null;
  }

  field(name, index) {
    return name === 'bullet' ? this.bullets[+index] : this.fields[name];
  }

  gotoVerify() {
    const at = this.result?.verifyAt;
    if (!at) return;
    const { ta } = this.field(at.field, at.index);
    ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
    ta.focus({ preventScroll: true });
  }

  // 在某一条里粘贴多行时，自动拆到后面几条。会覆盖已有内容或放不下时，先问用户怎么处理。
  onBulletPaste(e, i) {
    const text = e.clipboardData?.getData('text') || '';
    const lines = text.split(/\r?\n/).map((s) => s.trim().replace(/^(?:[-*•·]|\d+[.)、])\s*/, '')).filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();

    const { ta, issues } = this.bullets[i];
    const [selStart, selEnd] = [ta.selectionStart, ta.selectionEnd];
    const room = LIMITS.bullets - i;
    const extra = lines.length - room;
    const fill = (rows, msg) => {
      this.snapshot('拆分粘贴的五点');
      rows.forEach((line, k) => {
        this.bullets[i + k].ta.value = line;
        autosize(this.bullets[i + k].ta);
      });
      this.commit();
      toast(msg);
    };
    const kept = lines.slice(0, room);
    // 当前这条如果没有全选，也算会被覆盖的内容
    const hit = this.bullets.slice(i, i + kept.length)
      .map((b, k) => ({ n: i + k + 1, used: b.ta.value.trim() && !(k === 0 && selStart === 0 && selEnd === b.ta.value.length) }))
      .filter((x) => x.used)
      .map((x) => x.n);
    if (extra <= 0 && !hit.length) {
      fill(kept, `已拆分为 ${kept.length} 条`);
      return;
    }

    const why = [];
    if (hit.length) why.push(`会覆盖第 ${hit.join('、')} 条已有的内容`);
    if (extra > 0) why.push(`从第 ${i + 1} 条起只放得下 ${room} 行，多出 ${extra} 行`);
    const choices = [];
    if (extra > 0) {
      const merged = [...lines.slice(0, room - 1), lines.slice(room - 1).join(' ')];
      choices.push([`多余的合并到第 ${LIMITS.bullets} 条`, () => fill(merged, `已拆分，多出的 ${extra} 行合并到第 ${LIMITS.bullets} 条`), true]);
      choices.push([`只用前 ${room} 行`, () => fill(kept, `已拆分为 ${room} 条，舍去 ${extra} 行`)]);
    } else {
      choices.push(['替换这些条目', () => fill(kept, `已拆分为 ${kept.length} 条`), true]);
    }
    choices.push(['不拆分，原样粘贴', () => {
      this.snapshot('粘贴');
      ta.setRangeText(text, selStart, selEnd, 'end');
      autosize(ta);
      this.commit();
      ta.focus();
    }]);
    this.ask(issues, `粘贴了 ${lines.length} 行，${why.join('；')}。要怎么处理？`, choices);
  }

  // 程序修改内容后：重新检查并保存
  commit() {
    this.recheck();
    this.opts.onChange?.(this.get());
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
    this.closeAsk();
    this.fields.title.ta.value = l.title || '';
    this.bullets.forEach((b, i) => (b.ta.value = (l.bullets || [])[i] || ''));
    this.fields.description.ta.value = l.description || '';
    this.fields.search_terms.ta.value = l.search_terms || '';
    this.setNotes(l.notes);
    this.recheck();
    requestAnimationFrame(() => $$('textarea', this.root).forEach(autosize));
  }

  setNotes(notes) {
    this.notes = notes || [];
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
    const target = this.field(field, index);
    const before = target.ta.value;
    const after = fn(before, this.context());
    if (before === after) {
      toast('没有需要修改的内容');
      return;
    }
    // 修复不应该把整栏清空：宁可不改，也不丢掉用户的内容
    if (before.trim() && !after.trim()) {
      toast('自动修复会清空这一栏，已保留原文，请手动精简', 4000);
      return;
    }
    const apply = () => {
      this.snapshot('修复');
      target.ta.value = after;
      autosize(target.ta);
      this.commit();
      toast('已修复，可以点“撤销”恢复');
    };
    if (!TRIM_FIXES.has(fix)) {
      apply();
      return;
    }
    const cut = removedTail(before, after);
    this.ask(target.issues, `将删掉末尾 ${chars(cut)} 个字符：“${preview(cut)}”`, [['确认删减', apply, true], ['取消']]);
  }

  applyAllFixes() {
    const { listing, count } = fixAll(this.get(), this.context());
    if (!count) {
      toast('没有可以自动修复的格式项');
      return;
    }
    this.snapshot('一键修复');
    this.set({ ...listing, notes: this.notes });
    this.opts.onChange?.(this.get());
    toast(`已修复 ${count} 处，可以点“撤销”恢复`);
  }

  // 滚动到结果顶部并把焦点放到摘要上；摘要已经在视口里时不滚动
  reveal() {
    const { top } = this.root.getBoundingClientRect();
    if (top < 56 || top > window.innerHeight * 0.7) {
      this.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    this.summaryEl.focus({ preventScroll: true });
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
    // 什么都没填时不报“还没有填写”，等用户开始输入后再提示缺少的部分
    const show = (list) => (r.empty ? [] : list);

    // 标题
    const tn = chars(l.title);
    const t = this.fields.title;
    t.count.textContent = `${fmt(tn)} / ${LIMITS.title}`;
    t.count.classList.toggle('over', tn > LIMITS.title);
    this.meter(t.meter, tn, LIMITS.title, LIMITS.title);
    this.mobileRow.hidden = tn <= LIMITS.titleMobile;
    this.mobileEl.textContent = mobileTitle(l.title);
    this.renderIssues(t.issues, show(r.title), 'title');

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
    this.renderIssues(this.bulletOverall, show(r.bullets.overall), 'bullets');

    // 描述
    const dn = chars(l.description);
    const d = this.fields.description;
    d.count.textContent = `${fmt(dn)} / ${fmt(LIMITS.description)}`;
    d.count.classList.toggle('over', dn > LIMITS.description);
    this.meter(d.meter, dn, LIMITS.description, LIMITS.description);
    this.renderIssues(d.issues, show(r.description), 'description');

    // 搜索词
    const maxBytes = getLimits(ctx.marketplace).searchBytes;
    const sb = bytes(l.search_terms);
    const s = this.fields.search_terms;
    s.count.textContent = `${sb} / ${maxBytes} 字节`;
    s.count.classList.toggle('over', sb > maxBytes);
    this.meter(s.meter, sb, maxBytes, maxBytes);
    this.renderIssues(s.issues, show(r.search), 'search_terms');

    // 格式评分
    if (r.empty) {
      this.scoreEl.textContent = '–';
      this.scoreEl.className = 'score';
      this.gradeEl.textContent = '等待内容';
      this.countsEl.textContent = '粘贴或填写后会自动检查。';
    } else {
      const { error, warn, info, verify } = r.counts;
      this.scoreEl.textContent = r.score;
      this.scoreEl.className = `score ${tone(r.score, r.counts)}`;
      const headline = grade(r.score, r.counts);
      const gotoBtn = (text) => el('button', { type: 'button', class: 'goto-verify', title: '跳到第一处', text });
      this.gradeEl.textContent = '';
      this.gradeEl.append(!error && verify ? gotoBtn(headline) : headline);
      const parts = [];
      if (error) parts.push(`${error} 项必须修改`);
      if (error && verify) parts.push(gotoBtn(`${verify} 项宣称需核实`));
      if (warn - verify) parts.push(`${warn - verify} 项建议修改`);
      if (info) parts.push(`${info} 条提示`);
      if (headline === CLEAN_LABEL) parts.push('只代表格式和词表检查通过，不能替代亚马逊审核');
      this.countsEl.textContent = '';
      parts.forEach((p, i) => this.countsEl.append(i ? '，' : '', p));
    }
    const note = scopeNote(ctx.marketplace);
    this.scopeEl.hidden = !note;
    this.scopeEl.textContent = note;
    this.coverageEl.hidden = !r.coverage.length;
    this.coverageEl.textContent = r.coverage.length ? `这些关键词还没有出现在标题、五点或搜索词里：${r.coverage.join('、')}` : '';
    this.fixAllBtn.disabled = !hasBatchFix(r);
    this.result = r;
    return r;
  }
}
