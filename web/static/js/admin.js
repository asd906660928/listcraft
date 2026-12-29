import { $, showError } from './core.js';

const KEY = 'lc:admin-token';
const login = $('#admin-login');
const main = $('#admin-main');
const errorEl = $('#admin-error');

const getToken = () => sessionStorage.getItem(KEY) || '';

async function api(path) {
  const res = await fetch(path, { headers: { Authorization: 'Bearer ' + getToken() } });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = { error: `请求失败（${res.status}）` };
  }
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1 << 20) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1 << 20)).toFixed(1)} MB`;
}

const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');

function fmtUptime(s) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} 天 ${h} 小时` : h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function stat(label, value) {
  const div = document.createElement('div');
  div.className = 'stat';
  const span = document.createElement('span');
  span.textContent = label;
  const b = document.createElement('b');
  b.textContent = value;
  div.append(span, b);
  return div;
}

function aiState(s) {
  if (!s.ai_enabled) return '未开启';
  if (!s.ai_site_key) return '访客自带 Key';
  return s.ai_user_key ? `${s.ai_model}，访客也可自带 Key` : s.ai_model;
}

async function load() {
  // 先用一个请求验证口令，通过后再取留言：输错一次只记一次失败
  const stats = await api('/api/admin/stats');
  const msgs = await api('/api/admin/messages?n=200');
  const box = $('#admin-stats');
  box.textContent = '';
  box.append(
    stat('运行时间', fmtUptime(stats.uptime_sec)),
    stat('Go 堆内存', `${stats.go_heap_mb.toFixed(1)} MB`),
    stat('Go 占用内存', `${stats.go_sys_mb.toFixed(1)} MB`),
    stat('AI 生成', aiState(stats)),
    stat('今日 AI 调用次数', stats.ai_site_key ? `${stats.ai_used_today} / ${stats.ai_daily_cap || '不限'}` : '–'),
    stat('今日实际 Token（输入 / 输出）', stats.ai_site_key ? `${fmtNum(stats.ai_input_tokens)} / ${fmtNum(stats.ai_output_tokens)}` : '–'),
    stat('今日 AI 失败或取消', stats.ai_site_key ? `${fmtNum(stats.ai_errors)} 次` : '–'),
    stat('留言文件', fmtBytes(stats.message_bytes)),
    stat('新留言通知', stats.notify ? '已配置' : '未配置'),
    stat('版本', stats.version),
  );

  const list = $('#admin-messages');
  list.textContent = '';
  if (!msgs.messages.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = '还没有留言。';
    list.append(p);
    return;
  }
  for (const m of msgs.messages) {
    const art = document.createElement('article');
    art.className = 'msg';
    const head = document.createElement('header');
    const who = document.createElement('strong');
    who.textContent = m.name;
    head.append(who);
    const meta = [m.topic, m.email && `邮箱 ${m.email}`, m.wechat && `微信 ${m.wechat}`, new Date(m.time).toLocaleString('zh-CN'), `IP ${m.ip}`, `#${m.id}`];
    for (const t of meta.filter(Boolean)) {
      const s = document.createElement('span');
      s.textContent = t;
      head.append(s);
    }
    const body = document.createElement('p');
    body.textContent = m.message;
    art.append(head, body);
    list.append(art);
  }
}

async function enter() {
  try {
    await load();
    login.hidden = true;
    main.hidden = false;
  } catch (err) {
    sessionStorage.removeItem(KEY);
    login.hidden = false;
    main.hidden = true;
    showError(errorEl, err.message);
  }
}

login.addEventListener('submit', (e) => {
  e.preventDefault();
  sessionStorage.setItem(KEY, login.elements.token.value.trim());
  showError(errorEl, '');
  enter();
});

$('#admin-refresh').addEventListener('click', () => enter());
$('#admin-logout').addEventListener('click', () => {
  sessionStorage.removeItem(KEY);
  location.reload();
});

if (getToken()) enter();
