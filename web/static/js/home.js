// 首页的标题标尺：实时显示长度、手机端可见部分和检查结果。
import { CLEAN_LABEL, LIMITS, chars, checkTitle, countIssues, grade, makeContext, scoreIssues } from './rules.js';
import { $, autosize, debounce, store, toast } from './core.js';

const input = $('#ruler-input');
const fill = $('#ruler-fill');
const count = $('#ruler-count');
const preview = $('#ruler-preview');
const scoreEl = $('#ruler-score');
const gradeEl = $('#ruler-grade');
const checks = $('#ruler-checks');

// 不预设品牌和关键词：同一个标题在这里和在检查工具里结果一致
const ctx = makeContext({ marketplace: 'US', brand: '', keywords: '' });

function update() {
  const t = input.value;
  const n = chars(t);
  fill.style.width = Math.min(100, (n / LIMITS.title) * 100) + '%';
  fill.classList.toggle('over', n > LIMITS.title);
  count.textContent = `${n} / ${LIMITS.title} 字符`;
  const visible = [...t].slice(0, LIMITS.titleMobile).join('');
  preview.textContent = n > LIMITS.titleMobile ? visible.trimEnd() + '…' : t || '（空）';

  const issues = checkTitle(t, ctx);
  const score = t.trim() ? scoreIssues(issues) : null;
  scoreEl.textContent = score === null ? '–' : score;
  gradeEl.textContent = score === null ? '输入标题后开始检查' : grade(score, countIssues(issues));

  checks.textContent = '';
  const list = issues.filter((i) => i.sev !== 'info').slice(0, 5);
  if (!list.length && t.trim()) {
    const li = document.createElement('li');
    li.className = 'pass';
    li.textContent = `${CLEAN_LABEL}。只代表格式和词表检查通过，不能替代亚马逊审核`;
    checks.append(li);
  }
  for (const i of list) {
    const li = document.createElement('li');
    li.className = i.sev;
    li.textContent = i.msg;
    checks.append(li);
  }
}

input.addEventListener('input', () => autosize(input));
input.addEventListener('input', debounce(update, 80));
$('#ruler-open').addEventListener('click', (e) => {
  if (!store.available()) {
    e.preventDefault();
    toast('浏览器禁用了本地存储，标题带不过去。请复制标题后，到检查工具里粘贴。', 5000);
    return;
  }
  // 只更新标题，检查工具里已有的五点、描述和搜索词保持不变
  store.set('lc:opt-listing', { ...store.get('lc:opt-listing', {}), title: input.value });
});

autosize(input);
update();
