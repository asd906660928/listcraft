import { $, $$, postJSON, readForm, showError } from './core.js';

const form = $('#contact-form');
const errorEl = $('#contact-error');
const submit = $('#contact-submit');
const sent = $('#sent');
const msg = form.elements.message;
const counter = $('#msg-count');

// 只记录“填写了多久”，不依赖访客电脑的时钟是否准确
let openedAt = Date.now();

const updateCount = () => {
  counter.textContent = `${[...msg.value].length} / 3000`;
};
msg.addEventListener('input', updateCount);
updateCount();

form.addEventListener('input', () => {
  showError(errorEl, '');
  $$('.row.invalid', form).forEach((r) => r.classList.remove('invalid'));
});

function invalid(name, text) {
  const input = form.elements[name];
  input?.closest('.row')?.classList.add('invalid');
  input?.focus();
  showError(errorEl, text);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = readForm(form);
  if (!data.name.trim()) return invalid('name', '请填写称呼。');
  if (!data.email.trim() && !data.wechat.trim()) return invalid('email', '请至少留下邮箱或微信，方便我们回复你。');
  if (data.email.trim() && !form.elements.email.checkValidity()) return invalid('email', '邮箱格式不正确，请检查后重新填写。');
  if ([...data.message.trim()].length < 10) return invalid('message', '请把问题描述得具体一些（至少 10 个字）。');

  data.elapsed_ms = Math.max(0, Date.now() - openedAt);
  submit.disabled = true;
  submit.textContent = '正在发送…';
  const { ok, data: res } = await postJSON('/api/contact', data);
  submit.disabled = false;
  submit.textContent = '发送留言';
  if (!ok) {
    if (res.field) invalid(res.field, res.error);
    else showError(errorEl, res.error || '发送失败，请稍后再试，或直接发邮件联系我们。');
    return;
  }
  form.reset();
  showError(errorEl, '');
  updateCount();
  $('#sent-id').textContent = res.id || '';
  $('#sent-ref').hidden = !res.id;
  sent.classList.add('show');
  sent.scrollIntoView({ behavior: 'smooth', block: 'center' });
});

// 链接本身指向 #contact，禁用 JavaScript 时也能回到表单
$('#sent-again').addEventListener('click', (e) => {
  e.preventDefault();
  sent.classList.remove('show');
  openedAt = Date.now();
  if (window.location.hash !== '#contact') window.location.hash = 'contact';
  else $('#contact').scrollIntoView();
  // 跳转锚点会清掉焦点，所以放在后面；要立即聚焦，延后会抢走正在填写（如自动填充）的其他字段的焦点
  form.elements.name.focus({ preventScroll: true });
});
