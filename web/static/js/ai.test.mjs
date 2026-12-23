// 运行：node --test web/static/js/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fieldNames, mergePartial } from './ai.js';

const original = { title: 'Old', bullets: ['o1', 'o2', 'o3', '', ''], description: 'Old description', search_terms: '' };

test('部分生成：缺失字段保留原稿，其余用新内容', () => {
  const ai = { title: 'New', bullets: ['n1'], description: '', search_terms: 'new terms', notes: ['n'] };
  const { listing, kept } = mergePartial(original, ai, ['bullets', 'description']);
  assert.deepEqual(listing, {
    title: 'New', bullets: original.bullets, description: 'Old description', search_terms: 'new terms', notes: ['n'],
  });
  assert.deepEqual(kept, ['bullets', 'description']);
  assert.deepEqual(ai.bullets, ['n1'], '不改动传入的对象');
});

test('部分生成：原稿没有内容的字段用 AI 写出来的部分', () => {
  const ai = { title: 'New', bullets: ['n1', 'n2'], description: 'd', search_terms: '', notes: [] };
  const blank = { title: 'Old', bullets: ['', ''], description: '', search_terms: '' };
  const { listing, kept } = mergePartial(blank, ai, ['bullets', 'search_terms']);
  assert.deepEqual(listing.bullets, ['n1', 'n2']);
  assert.equal(listing.search_terms, '');
  assert.deepEqual(kept, []);
});

test('字段的中文名称', () => {
  assert.equal(fieldNames(['bullets', 'search_terms']), '五点描述、后台搜索词');
});
