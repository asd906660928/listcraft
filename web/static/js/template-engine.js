// 模板生成：完全在浏览器里运行，不调用任何接口。
// 根据填写的英文产品信息，按亚马逊常见结构拼出一份可编辑的初稿。
import { LIMITS, STOP, bytes, chars, splitList, words, titleCase, truncateWords } from './rules.js';

const CJK = /[\u3400-\u9fff\uff00-\uffef]/;

function sentence(s) {
  s = (s || '').trim().replace(/[.。!！;；]+$/, '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function lowerFirst(s) {
  return s && !/^[A-Z]{2,}/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function listJoin(items) {
  if (items.length <= 1) return items.join('');
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// 解析一行卖点："标题: 说明"、"【标题】说明"、"标题 - 说明" 或一句话
function parseFeature(line) {
  const raw = line.replace(/^\s*(?:[-*•·]|\d+[.)、])\s*/, '').trim();
  let m = raw.match(/^【([^】]+)】\s*(.+)$/);
  if (m) return { head: m[1].trim(), body: m[2].trim() };
  m = raw.match(/^(.{2,40}?)\s*[:：]\s*(.+)$/);
  if (m) return { head: m[1].trim(), body: m[2].trim() };
  m = raw.match(/^(.{2,40}?)\s+[-–—]\s+(.+)$/);
  if (m) return { head: m[1].trim(), body: m[2].trim() };
  const ws = raw.split(/\s+/);
  if (ws.length <= 4) return { head: raw, body: '' };
  const head = [];
  for (const w of ws) {
    if (head.length >= 2 && STOP.has(w.toLowerCase())) break;
    head.push(w);
    if (head.length >= 4) break;
  }
  return { head: head.join(' '), body: raw };
}

function repeatsOk(text, brandWords) {
  const counts = new Map();
  for (const w of words(text)) {
    if (STOP.has(w) || /^\d+$/.test(w) || brandWords.includes(w)) continue;
    const c = (counts.get(w) || 0) + 1;
    if (c > 2) return false;
    counts.set(w, c);
  }
  return true;
}

function containsAll(haystack, needle) {
  const hs = new Set(words(haystack));
  const ns = words(needle);
  return ns.length > 0 && ns.every((w) => hs.has(w));
}

export function generateLocal(input) {
  const brand = (input.brand || '').trim();
  const brandWords = words(brand);
  const kw = splitList(input.keywords);
  const uses = splitList(input.audience);
  const extraTerms = splitList(input.synonyms);
  const features = (input.features || '').split('\n').map((l) => l.trim()).filter(Boolean).map(parseFeature);
  const qty = parseInt(input.quantity, 10) || 0;
  const material = (input.material || '').trim();
  const size = (input.size || '').trim();
  const color = (input.color || '').trim();
  const pkg = (input.package || '').trim();

  let product = titleCase(input.product || kw[0] || '', brandWords);
  const notes = [];

  // ---------- 标题 ----------
  let core = product;
  if (kw[0] && !containsAll(product, kw[0])) {
    if (containsAll(kw[0], product) || !product) core = titleCase(kw[0], brandWords);
  }
  if (!product) product = core;
  const segments = [];
  if (qty > 1) segments.push(`${qty} Pack`);
  const spec = [size, material].filter(Boolean).join(' ');
  if (spec) segments.push(titleCase(spec, brandWords));
  for (const k of kw.slice(0, 4)) {
    if (!containsAll(core, k)) segments.push(titleCase(k, brandWords));
  }
  for (const f of features.slice(0, 3)) {
    if (chars(f.head) <= 32) segments.push(titleCase(f.head, brandWords));
  }
  if (uses.length) segments.push('for ' + titleCase(uses.slice(0, 3).join(', '), brandWords));
  if (color) segments.push(titleCase(color, brandWords));

  let title = [brand, core].filter(Boolean).join(' ');
  const used = new Set();
  for (const seg of segments) {
    const key = seg.toLowerCase();
    if (used.has(key) || containsAll(title, seg)) continue;
    const next = `${title}, ${seg}`;
    if (chars(next) > 190 || !repeatsOk(next, brandWords)) continue;
    title = next;
    used.add(key);
  }
  title = title.replace(/^,\s*/, '');

  // ---------- 五点描述 ----------
  const lowerProduct = lowerFirst(product) || 'product';
  const bullets = [];
  features.slice(0, LIMITS.bullets).forEach((f, i) => {
    const head = titleCase(f.head, brandWords);
    let body = sentence(f.body);
    if (!body) {
      body = `Designed with ${lowerFirst(f.head)} so your ${lowerProduct} is easy to rely on every day`;
    }
    if (chars(body) < 120 && uses.length) {
      body += `, ideal for ${uses[i % uses.length]}`;
    }
    bullets.push(truncateWords(`${head}: ${body}`, LIMITS.bullet));
  });

  // 只用卖家填写过的事实补足五点；没有资料就少写一条，不编造包装内容和售后承诺
  const specParts = [size && `size ${size}`, material && `material ${material}`, color && `color ${color}`].filter(Boolean);
  const fillers = [];
  if (specParts.length) fillers.push(`Specifications: ${sentence(specParts.join(', '))}`);
  if (uses.length) fillers.push(`Versatile Use: Suitable for ${listJoin(uses.slice(0, 5))}, a practical choice at home, at work and on the go`);
  if (pkg) fillers.push(`What You Get: ${sentence(pkg)}`);
  else if (qty > 1 && product) fillers.push(`What You Get: ${qty} x ${product}`);
  for (const f of fillers) {
    if (bullets.length >= LIMITS.bullets) break;
    bullets.push(truncateWords(f, LIMITS.bullet));
  }

  // ---------- 产品描述 ----------
  const paras = [];
  // 没有产品名称时不写介绍句（会缺主语），直接从第一条卖点开始
  const intro = product
    ? `${brand ? brand + ' ' : ''}${product} ${uses.length ? `is made for ${listJoin(uses.slice(0, 4))}` : 'is designed for everyday use'}.`
    : '';
  const lead = features[0] ? `${sentence(features[0].body || features[0].head)}.` : '';
  if (intro || lead) paras.push([intro, lead].filter(Boolean).join(' '));
  if (features.length > 1) {
    paras.push(features.slice(1).map((f) => `${titleCase(f.head, brandWords)}: ${sentence(f.body || f.head)}.`).join('\n'));
  }
  const specLines = [
    material && `Material: ${material}`,
    size && `Size: ${size}`,
    color && `Color: ${color}`,
    qty > 1 && `Quantity: ${qty} pack`,
  ].filter(Boolean);
  if (specLines.length) paras.push('Specifications\n' + specLines.join('\n'));
  if (pkg) paras.push(`Package includes: ${pkg.replace(/[.。\s]+$/, '')}.`);
  const description = truncateWords(paras.join('\n\n'), LIMITS.description);

  // ---------- 后台搜索词 ----------
  const titleSet = new Set(words(title));
  const pool = [...kw, ...extraTerms, ...uses, ...features.map((f) => f.head), material, color].flatMap((k) => words(k));
  const seen = new Set();
  const terms = [];
  for (const w of pool) {
    if (w.length < 2 || STOP.has(w) || /^\d+$/.test(w) || titleSet.has(w) || brandWords.includes(w) || seen.has(w)) continue;
    if (bytes([...terms, w].join(' ')) > LIMITS.searchBytes) break;
    seen.add(w);
    terms.push(w);
  }
  const search_terms = terms.join(' ');

  // ---------- 给卖家的提示 ----------
  const allInput = [input.brand, input.product, input.keywords, input.features, input.material, input.size, input.color, input.audience, input.package].join(' ');
  if (CJK.test(allInput)) notes.push('检测到中文内容。模板生成不会翻译，请把产品信息改成英文后再生成，或使用 AI 生成。');
  if (!product) notes.push('没有填写产品名称和关键词，标题和描述里缺少“这是什么产品”。请补充产品名称后重新生成。');
  if (!kw.length) notes.push('没有填写关键词，标题和后台搜索词会比较单薄。建议先在前台搜索框或广告报告里找 3–5 个核心词。');
  if (features.length < 3) notes.push(`只填写了 ${features.length} 条卖点，五点里有几条是通用句式，建议补充更具体的卖点。`);
  if (!pkg) notes.push('没有填写包装清单，描述里没有写包装内容，建议补充。');
  if (bytes(search_terms) < 120) notes.push('后台搜索词还有空位，可以在“其他搜索词”里补充同义词、别称、使用场景和目标人群。');
  notes.push('模板生成只是初稿：请逐条核对参数，并把通用句式改成你产品独有的说法。');

  return { title, bullets, description, search_terms, notes };
}

export const SAMPLE = {
  marketplace: 'US',
  brand: 'Trailmate',
  product: 'Insulated Water Bottle',
  keywords: 'insulated water bottle, stainless steel water bottle, 32 oz water bottle, sports water bottle',
  features: [
    'Keeps Drinks Cold for 24 Hours: Double-wall vacuum insulation keeps water cold for 24 hours and coffee hot for 12 hours',
    'Leak-Proof Lid: Silicone-sealed screw cap with a carry loop, toss it in your backpack without worrying about spills',
    'Wide Mouth: 2.2 inch opening fits ice cubes and makes cleaning easy with a standard bottle brush',
    'BPA-Free Materials: 18/8 food-grade stainless steel body and BPA-free lid, no metallic taste',
    'Sweat-Free Grip: Powder-coated finish stays dry in your hand and resists scratches',
  ].join('\n'),
  material: '18/8 Stainless Steel',
  size: '32 oz',
  color: 'Forest Green',
  quantity: '1',
  audience: 'gym, hiking, camping, office, school',
  package: '1 x 32 oz water bottle, 1 x leak-proof screw cap',
  synonyms: 'thermos flask canteen hydro jug travel tumbler gift for men women kids',
};
