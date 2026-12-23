// 运行：node --test web/static/js/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateLocal, SAMPLE } from './template-engine.js';
import { checkListing, makeContext } from './rules.js';

const all = (l) => [l.title, ...l.bullets, l.description, l.search_terms].join('\n');

test('标准示例输出零 error / 零 warn', () => {
  const l = generateLocal(SAMPLE);
  const r = checkListing(l, makeContext(SAMPLE));
  const bad = [...r.title, ...r.bullets.overall, ...r.bullets.perBullet.flat(), ...r.description, ...r.search].filter((i) => i.sev !== 'info');
  assert.deepEqual(bad, []);
  assert.equal(l.bullets.length, 5);
  assert.match(l.description, /Package includes: 1 x 32 oz water bottle/);
});

test('只填一条卖点：没有空主语、残句和售后承诺', () => {
  for (const features of ['Dimmable', 'Leak-Proof Lid: Silicone-sealed screw cap keeps liquid inside']) {
    const l = generateLocal({ features });
    const text = all(l);
    assert.doesNotMatch(text, /(^|\n)\s*(is|are) (designed|made)\b/, '空主语');
    assert.doesNotMatch(text, /Package includes/);
    assert.doesNotMatch(text, /\b\d+ x\s*(\.|,|$)/m, '残句');
    assert.doesNotMatch(text, /customer support|refund|warranty|money back/i, '售后承诺');
    assert.doesNotMatch(text, /undefined|null|NaN/);
    assert.ok(l.title && l.bullets.length >= 1 && l.description);
    assert.ok(l.notes.some((n) => n.includes('产品名称')), '应提示补充产品名称');
  }
});

test('有产品名、没有包装清单：不编造包装内容', () => {
  const l = generateLocal({ product: 'Desk Lamp', features: 'Dimmable: Adjust brightness in ten steps', size: '16 inch' });
  assert.match(l.description, /^Desk Lamp is designed for everyday use\. Adjust brightness/);
  assert.doesNotMatch(all(l), /Package includes|What You Get|1 x /);
});

test('填充句只使用填写过的事实，且语句完整', () => {
  const l = generateLocal({ product: 'Water Bottle', features: 'Wide Mouth: Fits ice cubes', size: '32 oz', material: 'Stainless Steel', color: 'Green', quantity: '2' });
  assert.ok(l.bullets.includes('Specifications: Size 32 oz, material Stainless Steel, color Green'));
  assert.ok(l.bullets.includes('What You Get: 2 x Water Bottle'));
  assert.doesNotMatch(all(l), /measures 32 oz|customer support/);
});
