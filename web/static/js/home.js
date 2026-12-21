// 首页的标题标尺：实时显示长度、手机端可见部分和检查结果。
import { LIMITS, chars, checkTitle, grade, makeContext, scoreIssues } from './rules.js';
import { $, autosize, debounce } from './core.js';

const input = $('#ruler-input');
const fill = $('#ruler-fill');
const count = $('#ruler-count');
const preview = $('#ruler-preview');
const scoreEl = $('#ruler-score');
const gradeEl = $('#ruler-grade');
const checks = $('#ruler-checks');

const ctx = makeContext({ marketplace: 'US', brand: 'Trailmate', keywords: 'insulated water bottle' });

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
  gradeEl.textContent = score === null ? '输入标题后开始检查' : grade(score);

  checks.textContent = '';
  const list = issues.filter((i) => i.sev !== 'info').slice(0, 5);
  if (!list.length && t.trim()) {
    const li = document.createElement('li');
    li.className = 'pass';
    li.textContent = '长度、字符、重复词和用词都符合要求';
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
autosize(input);
update();
