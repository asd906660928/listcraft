// 运行：node --test web/static/js/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLEAN_LABEL, FIXES, RULE_META, brandRanges, bytes, checkListing, checkSearchTerms, checkTitle, countIssues, fixAll,
  getLimits, grade, hasBatchFix, makeContext, mobileTitle, scopeNote, scoreIssues, titleCase, tone, trimToBytes, words,
} from './rules.js';

const ctx = (o = {}) => makeContext({ marketplace: 'US', ...o });
const fixesOf = (issues) => issues.map((i) => i.fix).filter(Boolean);
const text = (issues) => issues.map((i) => i.msg).join('\n');

// 一份没有任何 error / warn 的英文 Listing
const CLEAN = {
  title: 'Trailmate Dimmable Desk Lamp with USB Charging Port, Adjustable Arm, 5 Color Modes for Office and Study',
  bullets: [
    'Adjustable Arm: Bend and rotate the arm to point light exactly where you are reading or working',
    'Five Color Modes: Switch between warm and cool light with one tap on the touch panel',
    'USB Charging Port: Charge a phone from the lamp base without using another wall outlet',
    'Memory Function: Returns to your last brightness and color setting when switched back on',
    'Compact Base: The 6 inch base leaves room for a laptop and notebook on small desks',
  ],
  description: 'A desk lamp for reading, studying and working late. '.repeat(8),
  search_terms: 'reading light bedside nightstand study dorm bedroom workspace flexible gooseneck led table task craft sewing drawing architect computer kids student',
};

// ---------- 格式评分与待核实宣称 ----------

test('干净的 Listing 给出审慎的结论，而不是“可以发布”', () => {
  const r = checkListing(CLEAN, ctx());
  assert.equal(r.counts.error, 0, text(r.title));
  assert.equal(r.counts.warn, 0, text([...r.title, ...r.bullets.overall, ...r.bullets.perBullet.flat(), ...r.description, ...r.search]));
  assert.equal(grade(r.score, r.counts), CLEAN_LABEL);
  assert.equal(tone(r.score, r.counts), 'good');
});

for (const [name, phrase] of [['抗菌', 'Antibacterial'], ['医疗', 'Pain Relief']]) {
  test(`${name}宣称标记 verify，评级不会是绿色或没有问题`, () => {
    const bullets = [...CLEAN.bullets];
    bullets[2] = `${phrase} Coating: The outer layer is designed for daily contact at home and at the office`;
    const r = checkListing({ ...CLEAN, bullets }, ctx());
    assert.ok(r.bullets.perBullet[2].some((i) => i.verify === true));
    assert.equal(r.counts.verify, 1);
    assert.deepEqual(r.verifyAt, { field: 'bullet', index: 2 });
    assert.ok(r.score >= 90, '格式评分本身仍然很高');
    assert.equal(grade(r.score, r.counts), '有 1 项宣称需核实');
    assert.equal(tone(r.score, r.counts), 'mid');
    assert.doesNotMatch(grade(r.score, r.counts), /可以发布|未发现问题/);
  });
}

test('各字段里的宣称都能定位', () => {
  const at = (l) => checkListing({ ...CLEAN, ...l }, ctx()).verifyAt;
  assert.equal(at({}), null);
  assert.deepEqual(at({ title: `Antimicrobial ${CLEAN.title}` }), { field: 'title' });
  assert.deepEqual(at({ description: `${CLEAN.description} It kills germs.` }), { field: 'description' });
  assert.deepEqual(at({ search_terms: `${CLEAN.search_terms} antibacterial` }), { field: 'search_terms' });
});

test('有必须修改项时最高 74 分，并优先提示', () => {
  const r = checkListing({ ...CLEAN, title: `${CLEAN.title}!` }, ctx());
  assert.ok(r.score <= 74);
  assert.equal(grade(r.score, r.counts), '请先修改必须修改项');
  assert.notEqual(tone(r.score, r.counts), 'good');
});

test('任何分数和组合都不会出现“可以发布”', () => {
  for (const score of [0, 49, 50, 74, 75, 90, 100]) {
    for (const error of [0, 1]) for (const warn of [0, 1]) for (const verify of [0, warn]) {
      assert.doesNotMatch(grade(score, { error, warn, info: 0, verify }), /可以发布/);
    }
  }
});

// ---------- 首页与检查工具一致 ----------

test('首页使用空上下文，不会提示无关的品牌和关键词', () => {
  const lamp = 'Dimmable Desk Lamp with USB Charging Port, Adjustable Arm and 5 Color Modes for Office';
  const home = checkTitle(lamp, ctx({ brand: '', keywords: '' }));
  assert.doesNotMatch(text(home), /insulated water bottle|Trailmate/i);
  assert.deepEqual(home, checkListing({ title: lamp }, ctx()).title);
});

test('首页示例标题仍能演示典型问题', () => {
  const sample = 'Trailmate Insulated Water Bottle 32 oz, BEST Stainless Steel Water Bottle with Leak-Proof Lid, Keeps Drinks Cold 24 Hours, Sports Water Bottle for Gym Hiking Camping!';
  const issues = checkTitle(sample, ctx());
  for (const re of [/最多出现 2 次/, /禁用字符 !/, /主观评价词/, /全大写/]) assert.match(text(issues), re);
  assert.equal(grade(scoreIssues(issues), countIssues(issues)), '请先修改必须修改项');
});

// ---------- 按站点的字节上限与安全截断 ----------

test('各站点搜索词上限', () => {
  assert.equal(getLimits('JP').searchBytes, 500);
  for (const m of ['US', 'UK', 'DE', 'FR', 'IT', 'ES', 'MX', undefined]) assert.equal(getLimits(m).searchBytes, 249);
});

test('日本站 252 字节通过，美国站 252 字节超限', () => {
  const ja = '水筒'.repeat(42);
  assert.equal(bytes(ja), 252);
  assert.ok(!fixesOf(checkSearchTerms(ja, ctx({ marketplace: 'JP' }))).includes('trimBytes'));
  assert.ok(fixesOf(checkSearchTerms('a'.repeat(252), ctx())).includes('trimBytes'));
});

test('510 字节无空格日文截断后非空且不超过 500 字节', () => {
  const ja = 'ステンレス水筒保温保冷'.repeat(20).slice(0, 170);
  assert.equal(bytes(ja), 510);
  const jp = ctx({ marketplace: 'JP' });
  assert.ok(fixesOf(checkSearchTerms(ja, jp)).includes('trimBytes'));
  const out = FIXES.trimBytes(ja, jp);
  assert.ok(out.length > 0 && bytes(out) <= 500 && bytes(out) > 450, `得到 ${bytes(out)} 字节`);
  assert.ok(ja.startsWith(out));
});

test('无空格长文本在任何站点、没有分词器时都不会被清空', () => {
  assert.equal(trimToBytes('a'.repeat(300), 249).length, 249);
  assert.equal(trimToBytes('😀'.repeat(100), 249), '😀'.repeat(62)); // 不会切断多字节字符
  assert.equal(trimToBytes('foo bar baz', 7), 'foo bar');
  assert.equal(trimToBytes('   ', 10), '');
});

// ---------- 品牌保护 ----------

test('品牌 AC!ME 里的感叹号不报错也不会被删', () => {
  const c = ctx({ brand: 'AC!ME' });
  const ok = 'AC!ME Desk Lamp with USB Charging Port and Adjustable Arm for Office';
  assert.ok(!fixesOf(checkTitle(ok, c)).includes('forbidden'));
  assert.equal(FIXES.forbidden(ok, c), ok);
  const bad = 'ac!me Desk Lamp! with USB Port, Great Value$ for Office and Study Room';
  assert.match(text(checkTitle(bad, c)), /禁用字符 ! \$/);
  assert.equal(FIXES.forbidden(bad, c), 'ac!me Desk Lamp with USB Port, Great Value for Office and Study Room');
  assert.ok(fixesOf(checkTitle(ok, ctx())).includes('forbidden'), '没填品牌时照常报错');
});

test('品牌区间只匹配完整的品牌名', () => {
  assert.deepEqual(brandRanges('Acme lamp, ACME bulb', 'acme'), [[0, 4], [11, 15]]);
  assert.deepEqual(brandRanges('Acmeland lamp', 'acme'), []);
  assert.deepEqual(brandRanges('Lamp!!', '!'), [], '品牌不能只由符号组成');
  assert.deepEqual(brandRanges('a+b (c) lamp', 'a+b (c)'), [[0, 7]], '品牌里的正则符号按字面匹配');
});

test('小写品牌 eufy 不会陷入首字母大写的死循环', () => {
  const c = ctx({ brand: 'eufy' });
  const title = 'eufy Security Camera with Night Vision and Motion Alerts for Indoor Home Use';
  assert.ok(!fixesOf(checkTitle(title, c)).includes('titlecase'));
  assert.equal(FIXES.titlecase(title, c), title);
  assert.equal(titleCase('eufy-cam mount', ['eufy']), 'eufy-Cam Mount');
});

test('首字母大写：提示的词点修复后一定会消失', () => {
  for (const t of [
    'for eufy security camera wall mount with screws and anchors included',
    'eufy 3-pack wifi camera, 5000mah battery, usb-c cable, w/ mount and/or stand',
    'the desk lamp x large men\'s size 32oz iPhone holder',
  ]) {
    const c = ctx({ brand: 'eufy' });
    assert.ok(fixesOf(checkTitle(t, c)).includes('titlecase'), t);
    const fixed = FIXES.titlecase(t, c);
    assert.ok(!fixesOf(checkTitle(fixed, c)).includes('titlecase'), fixed);
  }
  assert.match(text(checkTitle('for Desk Lamp with USB Charging Port and Adjustable Arm', ctx())), /“for”/);
});

// ---------- 搜索词修复 ----------

const SAMPLE_TERMS = 'Water bottle, insulated, Trailmate, best water bottle, gym bottle, hiking, the, and, B0ABCDEFGH';

function permutations(list) {
  if (list.length < 2) return [list];
  return list.flatMap((x, i) => permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((r) => [x, ...r]));
}

test('带逗号的搜索词：四种修复以任意顺序点击都生效', () => {
  const c = ctx({ brand: 'Trailmate' });
  c.title = 'Trailmate Insulated Bottle 32 oz';
  const order = ['brand', 'stopwords', 'dedupe', 'titleWords'];
  assert.deepEqual(new Set(fixesOf(checkSearchTerms(SAMPLE_TERMS, c)).filter((f) => order.includes(f))), new Set(order));
  for (const p of permutations(order)) {
    let s = SAMPLE_TERMS;
    for (const f of p) {
      s = FIXES[f](s, c);
      assert.ok(!fixesOf(checkSearchTerms(s, c)).includes(f), `${p.join('→')}：${f} 之后仍有提示：${s}`);
    }
    assert.ok(!fixesOf(checkSearchTerms(s, c)).some((f) => order.includes(f)), `${p.join('→')} → ${s}`);
    assert.doesNotMatch(s, /,\s*,|\s{2,}|^[\s,]|[\s,]$/, `不应留下多余的分隔符：${s}`);
    assert.match(s, /hiking/);
  }
});

test('紧挨着的逗号也能拆开', () => {
  const c = ctx({ brand: 'Trailmate' });
  assert.equal(FIXES.brand('gym,Trailmate,hiking', c), 'gym, hiking');
  assert.equal(FIXES.dedupe('Gym, gym, GYM hiking', c), 'Gym, hiking');
  assert.ok(fixesOf(checkSearchTerms('gym,trailmate,hiking', c)).includes('brand'));
});

test('punct 不会拆开小数', () => {
  assert.equal(FIXES.punct('1.5 l bottle, gym. hiking'), '1.5 l bottle gym hiking');
});

// ---------- 误报 ----------

test('Dog Treats 不是医疗宣称，treats pain 是', () => {
  const c = ctx();
  for (const t of ['Natural Dog Treats for Small Breeds, Chicken Flavor, 16 oz Bag', 'Freeze Dried Cat Treats with Salmon']) {
    assert.equal(countIssues(checkTitle(t, c)).verify, 0, t);
  }
  for (const t of ['Cream That Treats Acne and Dry Skin', 'Brace treats arthritis', 'Balm for treating pain']) {
    assert.equal(countIssues(checkTitle(t, c)).verify, 1, t);
  }
});

test('hot cold flask 不是主观词，hot sale 仍是促销词', () => {
  const c = ctx();
  assert.doesNotMatch(text(checkSearchTerms('hot cold flask thermos', c)), /主观/);
  assert.match(text(checkTitle('Flask Hot Sale for Coffee', c)), /促销/);
});

test('top / new 的常见复合词不误报', () => {
  const c = ctx();
  for (const t of ['table top easel', 'roll top backpack', 'roll-top bag', 'crop top women', 'newborn baby blanket', 'new born gift', 'top load washer']) {
    assert.doesNotMatch(text(checkSearchTerms(t, c)), /主观/, t);
  }
  for (const t of ['top quality flask', 'new flask', 'best flask']) assert.match(text(checkSearchTerms(t, c)), /主观/, t);
});

test('条码和年份不是电话，真正的电话仍会识别', () => {
  const c = ctx();
  const has = (t) => /电话号码/.test(text(checkTitle(t, c)));
  for (const t of [
    'UPC 012345678905', 'EAN 4006381333931', 'EAN 6901234567892 Case', 'Fits 2020 2021 2022 2023 2024 Models',
    'Case for Phone 15 14 13 12 11', 'Cell Phone 2022 2023 2024 Holder', 'Size 100 x 200 x 3000 mm', 'UPF 50+ 2024 Hat',
  ]) assert.ok(!has(t), `误报：${t}`);
  for (const t of [
    '(800) 555-1234', '800-555-1234', '1-800-555-1234', '800.555.1234', '+86 138 0013 8000', '+1 (212) 555 0199',
    '13800138000', '138 0013 8000', '0755-12345678', 'Call 8005551234', 'WhatsApp: 8613800000000',
  ]) assert.ok(has(t), `漏报：${t}`);
});

test('全大写检查覆盖 3 字母词，并放过缩写、型号和品牌', () => {
  const c = ctx({ brand: 'ZQX' });
  assert.match(text(checkTitle('NEW Desk Lamp, HOT TOP BUY', c)), /全大写单词：“NEW”、“HOT”、“TOP”、“BUY”/);
  for (const w of ['FCC', 'ROHS', 'ASTM', 'PTFE', 'HDPE', 'LDPE', 'UPF', 'SATA', 'NVME', 'VGA', 'DVI', 'ATX', 'USB', 'USB-C', 'ZQX', 'XKD-200']) {
    assert.doesNotMatch(text(checkTitle(`Desk Lamp ${w} for Office and Study`, c)), /全大写/, w);
  }
  assert.equal(FIXES.caps('ZQX NEW BPA-FREE USB-C Lamp MEN\'S', c), 'ZQX New BPA-Free USB-C Lamp Men\'s');
});

// ---------- 多语种 ----------

test('德语 und / für 出现 3 次不报重复', () => {
  const de = 'Trinkflasche für Sport und Büro, für Kinder und Erwachsene, für Reise und Camping';
  assert.doesNotMatch(text(checkTitle(de, ctx({ marketplace: 'DE' }))), /最多出现 2 次/);
  assert.match(text(checkTitle(de, ctx())), /最多出现 2 次/);
  assert.match(text(checkTitle('Flasche Flasche Flasche', ctx({ marketplace: 'DE' }))), /最多出现 2 次/);
});

test('法、西、意、墨站点的虚词不报重复', () => {
  const cases = {
    FR: 'Gourde de sport pour homme et femme, de voyage pour enfant et bébé, de bureau pour école et maison',
    ES: 'Botella de agua para hombre y mujer, de viaje para niños y bebés, de oficina para casa y gimnasio',
    MX: 'Botella de agua para hombre y mujer, de viaje para niños y bebés, de oficina para casa y gimnasio',
    IT: 'Borraccia di acciaio per uomo e donna, di viaggio per bambini e ragazzi, di ufficio per casa e palestra',
  };
  for (const [marketplace, t] of Object.entries(cases)) assert.doesNotMatch(text(checkTitle(t, ctx({ marketplace }))), /最多出现 2 次/, marketplace);
});

test('日文分词：能识别重复词，助词不算', () => {
  const jp = ctx({ marketplace: 'JP' });
  assert.ok(words('ステンレス水筒の保温ボトル', jp).length > 1);
  assert.match(text(checkTitle('水筒 大容量 水筒 保温 水筒', jp)), /水筒（3 次）/);
  assert.doesNotMatch(text(checkTitle('夏の水筒と冬の水筒、子供の弁当', jp)), /の（/);
});

test('非英语站点说明检查范围，英语站点不显示', () => {
  for (const m of ['US', 'CA', 'UK', 'AU']) assert.equal(scopeNote(m), '');
  for (const m of ['DE', 'FR', 'IT', 'ES', 'MX', 'JP']) assert.match(scopeNote(m), /以卖家后台为准/);
  assert.match(RULE_META.updated, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(Object.keys(RULE_META.scope).length, 10);
});

// ---------- 一键修复 ----------

test('一键修复：处理完所有非截断类修复，且不改动传入的对象', () => {
  const c = ctx({ brand: 'Trailmate', keywords: 'insulated water bottle' });
  const messy = {
    title: 'BEST water Bottle  for gym!! with Straw Lid ★ 32oz, KEEPS Cold ' + 'and long words '.repeat(12),
    bullets: ['【LEAK PROOF】 lid never leaks in your bag at all, ever, anywhere.', 'keeps cold  all day long with double wall insulation', '', '', ''],
    description: '<p>A bottle for the gym.</p><br><b>Fits most cup holders.</b>',
    search_terms: SAMPLE_TERMS,
  };
  const copy = structuredClone(messy);
  const { listing, count } = fixAll(messy, c);
  assert.deepEqual(messy, copy);
  assert.ok(count >= 8, `修复了 ${count} 处`);
  const r = checkListing(listing, c);
  assert.equal(hasBatchFix(r), false, JSON.stringify(listing));
  assert.ok(fixesOf(r.title).includes('trimTitle'), '截断类修复应留给用户确认');
  assert.match(listing.title, /Trailmate|Best Water Bottle/);
  assert.equal(fixAll(listing, c).count, 0, '再执行一次不应有变化');
});

test('一键修复不会清空字段', () => {
  const { listing, count } = fixAll({ title: '', bullets: [], description: '', search_terms: 'the and of' }, ctx());
  assert.equal(listing.search_terms, 'the and of');
  assert.equal(count, 0);
});

test('手机端标题预览', () => {
  assert.equal(mobileTitle('short'), 'short');
  assert.equal(mobileTitle('x'.repeat(81)), 'x'.repeat(80) + '…');
});
