import { $, $$, postJSON, readForm, showError } from './core.js';

const form = $('#contact-form');
const errorEl = $('#contact-error');
const submit = $('#contact-submit');
const sent = $('#sent');
const msg = form.elements.message;
const counter = $('#msg-count');

form.elements.ts.value = String(Date.now());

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
  data.ts = Number(data.ts) || 0;
  if (!data.name.trim()) return invalid('name', '请填写称呼。');
  if (!data.email.trim() && !data.wechat.trim()) return invalid('email', '请至少留下邮箱或微信，方便我们回复你。');
  if (data.email.trim() && !form.elements.email.checkValidity()) return invalid('email', '邮箱格式不正确，请检查后重新填写。');
  if ([...data.message.trim()].length < 10) return invalid('message', '请把问题描述得具体一些（至少 10 个字）。');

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
  updateCount();
  sent.classList.add('show');
  const p = sent.querySelector('p');
  if (res.id) p.textContent += ` 留言编号：${res.id}`;
  sent.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
