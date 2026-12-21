// 每个页面都会加载：移动端菜单、复制按钮。
const nav = document.getElementById('nav');
const toggle = nav && nav.querySelector('.nav-toggle');

if (toggle) {
  const setOpen = (open) => {
    nav.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(!nav.classList.contains('open')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('open')) {
      setOpen(false);
      toggle.focus();
    }
  });
  nav.querySelectorAll('.nav-links a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const { copyText, toast } = await import('./core.js');
  const ok = await copyText(btn.dataset.copy);
  toast(ok ? `已复制：${btn.dataset.copy}` : '复制失败，请手动选择文字复制');
});
