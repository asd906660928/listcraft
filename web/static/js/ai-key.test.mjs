import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { keyNote, keyStore } from './ai-key.js';
import { DRAFT_FIELDS, pick } from './core.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), size: () => m.size, dump: () => [...m.values()].join() };
};

beforeEach(() => {
  globalThis.sessionStorage = memory();
  globalThis.localStorage = memory();
});

test('Key 只写进 sessionStorage，各家分开保存', () => {
  const state = keyStore.load();
  assert.deepEqual(state, { provider: null, keys: {} });
  keyStore.save({ provider: 'openai', keys: { openai: 'sk-1', gemini: 'AIza-2' } });
  assert.deepEqual(keyStore.load(), { provider: 'openai', keys: { openai: 'sk-1', gemini: 'AIza-2' } });
  assert.equal(localStorage.size(), 0);
  keyStore.clear();
  assert.equal(sessionStorage.size(), 0);
});

test('存储内容损坏时按没有保存处理', () => {
  for (const bad of ['{', 'null', '[]', '{"provider":1,"keys":{"openai":5,"gemini":""}}', '{"keys":null}']) {
    sessionStorage.setItem('lc:ai-key', bad);
    assert.deepEqual(keyStore.load(), { provider: null, keys: {} }, bad);
  }
});

test('浏览器禁用存储时不报错', () => {
  globalThis.sessionStorage = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  assert.deepEqual(keyStore.load(), { provider: null, keys: {} });
  keyStore.save({ provider: 'claude', keys: { claude: 'k' } });
  keyStore.clear();
});

test('草稿白名单不含 Key、服务商和访问码', () => {
  const form = { product: 'Lamp', brand: 'B', api_key: 'sk-LEAK', provider: 'openai', code: 'LEAK' };
  for (const fields of Object.values(DRAFT_FIELDS)) {
    assert.doesNotMatch(JSON.stringify(pick(form, fields)), /LEAK|openai/);
  }
});

test('说明写清楚发给谁、用什么模型', () => {
  const g = keyNote({ id: 'gemini', maker: 'Google', host: 'generativelanguage.googleapis.com', model: 'gemini-x', official: '1' });
  assert.match(g, /gemini-x/);
  assert.match(g, /generativelanguage\.googleapis\.com/);
  assert.match(g, /免费额度/);
  const relay = keyNote({ id: 'gemini', maker: 'Google', host: 'relay.example.com', model: 'gemini-x' });
  assert.match(relay, /relay\.example\.com/);
  assert.doesNotMatch(relay, /Google/, '中转服务的条款未知，不替它说明');
});
