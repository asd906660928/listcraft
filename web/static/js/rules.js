// Listing 规则引擎：所有检查都在浏览器里完成，不经过服务器。
// 规则依据亚马逊公开的商品详情页规范整理，具体以卖家后台的实时提示为准。

export const LIMITS = {
  title: 200,
  titleMobile: 80,
  bullet: 255,
  bulletHard: 500,
  bullets: 5,
  description: 2000,
  searchBytes: 249,
};

export const ENGLISH_MARKETS = new Set(['US', 'UK', 'CA', 'AU']);

// 冠词、连词、介词：标题大小写和重复词统计时豁免
export const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'with', 'of', 'in', 'on', 'at', 'to', 'by',
  'from', 'as', 'per', 'via', 'into', 'onto', 'over', 'up', 'x', 'vs',
]);

// 单位：保持小写
const UNITS = new Set([
  'oz', 'fl', 'ml', 'l', 'mm', 'cm', 'm', 'in', 'ft', 'lb', 'lbs', 'kg', 'g', 'mg', 'mah', 'w', 'v',
  'hz', 'gb', 'tb', 'qt', 'gal', 'pcs', 'pc', 'ct',
]);

// 常见缩写：允许全大写
const ACRONYMS = new Set([
  'USB', 'LED', 'LCD', 'OLED', 'HDMI', 'BPA', 'UV', 'USA', 'UK', 'EU', 'CE', 'RGB', 'HD', 'UHD', 'XL',
  'XXL', 'XXXL', 'PVC', 'ABS', 'TPU', 'PU', 'AAA', 'AA', 'DIY', 'SPF', 'NFC', 'GPS', 'SUV', 'PD', 'QC',
  'TV', 'PC', 'MP3', 'MP4', 'DC', 'AC', 'EVA', 'PET', 'PP', 'PE', 'HEPA', 'IPX4', 'IPX5', 'IPX6', 'IPX7',
  'IPX8', 'IP67', 'IP68', 'RFID', 'ANC', 'ENC', 'TWS', 'SD', 'SSD', 'CPU', 'GPU', 'RAM', 'iOS', 'MDF',
  'LGBTQ', 'NASA', 'NFL', 'NBA', 'ADHD', 'ID', 'OK', 'DVD', 'CD', 'AM', 'FM', 'PM', 'LTE', 'MAX', 'PRO',
]);

// 自动转成大写的缩写，以及固定写法的专有名词
const UPPER_AUTO = new Set([
  'USB', 'LED', 'LCD', 'OLED', 'HDMI', 'BPA', 'UV', 'RGB', 'HD', 'UHD', 'XL', 'XXL', 'XXXL', 'PVC', 'TPU',
  'DIY', 'SPF', 'NFC', 'GPS', 'SUV', 'TV', 'HEPA', 'TWS', 'ANC', 'SSD', 'LTE', 'DVD', 'EVA', 'IPX4', 'IPX5',
  'IPX6', 'IPX7', 'IPX8', 'IP67', 'IP68', 'RFID', 'MDF', 'AAA',
]);
const PROPER = { iphone: 'iPhone', ipad: 'iPad', airpods: 'AirPods', macbook: 'MacBook', imac: 'iMac', ios: 'iOS', bluetooth: 'Bluetooth', wifi: 'WiFi', 'wi-fi': 'Wi-Fi' };

const FORBIDDEN_TITLE = /[!$?_{}^¬¦]/g;
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu;
const SYMBOLS = /[™®©€…†‡¢£¥±【】〖〗「」★☆✓✔✅❤♥►▶●•◆◇■□▲△※〓]/g;
const CJK = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/;
const CJK_G = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/g;
const HTML_TAG = /<\/?[a-z][^>]*>/gi;
const HTML_1 = /<\/?[a-z][^>]*>/i;
const EMOJI_1 = new RegExp(EMOJI.source, 'u');
const SYMBOLS_1 = new RegExp(SYMBOLS.source);
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const URL = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|net|org|cn|io|shop|store)\b/i;
const PHONE = /(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){9,}\d/;
const ASIN = /\bB0[A-Z0-9]{8}\b/i;

const PROMO = [
  'best seller', 'bestseller', 'best-selling', 'best selling', '#1', 'no.1', 'no 1', 'number one',
  'top seller', 'top selling', 'top rated', 'top-rated', 'hot sale', 'hot item', 'hot selling',
  'free shipping', 'free gift', 'on sale', 'big sale', 'discount', 'cheapest', 'lowest price', 'best price',
  'limited time', 'limited offer', 'clearance', '100% guaranteed', 'money back', 'satisfaction guaranteed',
  'new arrival', 'brand new', "amazon's choice", 'amazon choice', 'award winning', 'award-winning',
];
const SUBJECTIVE = ['best', 'cheap', 'amazing', 'perfect', 'top', 'hot', 'latest', 'new', 'sale', 'deal', 'ultimate'];
const PESTICIDE = [
  'antibacterial', 'anti-bacterial', 'antimicrobial', 'anti-microbial', 'antiviral', 'anti-viral',
  'antifungal', 'anti-fungal', 'anti-mold', 'mold-proof', 'mold proof', 'mold resistant', 'mildew resistant',
  'mildew-proof', 'kills germs', 'kill germs', 'kills bacteria', 'kills viruses', 'kills 99', 'germ-free',
  'germ free', 'disinfect', 'disinfects', 'disinfectant', 'repellent', 'repels insects', 'repels mosquitoes',
];
const MEDICAL = [
  'cure', 'cures', 'anti-inflammatory', 'anti inflammatory', 'pain relief', 'relieves pain', 'relieve pain',
  'arthritis', 'diabetes', 'cancer', 'covid', 'coronavirus', 'fda approved', 'fda-approved',
  'clinically proven', 'prevents disease', 'treats', 'heals',
];

// ---------- 文本工具 ----------

export const encoder = new TextEncoder();
export const bytes = (s) => encoder.encode(s || '').length;
export const chars = (s) => [...(s || '')].length;

export function splitList(s) {
  const seen = new Set();
  return (s || '')
    .split(/[,，;；、\n|]+/)
    .map((x) => x.trim())
    .filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
}

export function words(s) {
  return (s || '').toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findPhrases(text, list) {
  const lower = ' ' + (text || '').toLowerCase().replace(/\s+/g, ' ') + ' ';
  return list.filter((p) => {
    const re = new RegExp('(^|[^\\p{L}\\p{N}])' + escapeRe(p) + '($|[^\\p{L}\\p{N}])', 'u');
    return re.test(lower);
  });
}

function quoteList(list, max = 6) {
  const shown = list.slice(0, max).map((w) => `“${w}”`).join('、');
  return list.length > max ? `${shown} 等 ${list.length} 个` : shown;
}

function capFirst(w) {
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}

function hasInnerCaps(w) {
  return /^[a-z]+[A-Z]/.test(w) || /\d/.test(w);
}

// titleCase：每个词首字母大写，冠词/连词/短介词除外；保留 iPhone、USB-C、32oz 这类写法。
export function titleCase(text, keep = []) {
  const keepSet = new Set(keep.map((k) => k.toLowerCase()));
  let first = true;
  return (text || '')
    .split(/(\s+)/)
    .map((tok) => {
      if (/^\s+$/.test(tok) || !tok) return tok;
      const m = tok.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u);
      const [, pre, core, post] = m;
      let out = core;
      const low = core.toLowerCase();
      if (!core) {
        out = core;
      } else if (keepSet.has(low)) {
        out = core;
      } else if (PROPER[low]) {
        out = PROPER[low];
      } else if (ACRONYMS.has(core.toUpperCase()) && core === core.toUpperCase()) {
        out = core;
      } else if (hasInnerCaps(core)) {
        out = core;
      } else if (UNITS.has(low) && !first) {
        out = low;
      } else if (STOP.has(low) && !first) {
        out = low;
      } else {
        out = core
          .split('-')
          .map((p) => {
            const up = p.toUpperCase();
            if (UPPER_AUTO.has(up)) return up;
            if (PROPER[p.toLowerCase()]) return PROPER[p.toLowerCase()];
            if (p.length > 1 && p === up && !ACRONYMS.has(p)) return capFirst(p.toLowerCase());
            return capFirst(p);
          })
          .join('-');
      }
      if (core) first = false;
      return pre + out + post;
    })
    .join('');
}

export function truncateWords(s, max) {
  if (chars(s) <= max) return s;
  const cut = [...s].slice(0, max).join('');
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:–—-]+$/, '');
}

export function trimToBytes(s, max) {
  const parts = (s || '').split(/\s+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    if (bytes([...out, p].join(' ')) > max) break;
    out.push(p);
  }
  return out.join(' ');
}

// ---------- 修复函数 ----------

export const FIXES = {
  spaces: (s) => s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim(),
  forbidden: (s) => s.replace(FORBIDDEN_TITLE, '').replace(/\s{2,}/g, ' ').trim(),
  symbols: (s) => s.replace(EMOJI, '').replace(/【([^】]*)】\s*/g, '$1: ').replace(SYMBOLS, '').replace(/[ \t]{2,}/g, ' ').replace(/[\s:]+$/, '').trim(),
  titlecase: (s, ctx) => titleCase(s, ctx.brandWords || []),
  caps: (s, ctx) =>
    s.replace(/\b[A-Z][A-Z'-]{3,}\b/g, (w) =>
      ACRONYMS.has(w) || (ctx.brandWords || []).includes(w.toLowerCase()) ? w : capFirst(w.toLowerCase())),
  trimTitle: (s) => truncateWords(s, LIMITS.title),
  trimBullet: (s) => truncateWords(s, LIMITS.bullet),
  endPunct: (s) => s.replace(/[.。!！]+\s*$/, ''),
  capStart: (s) => s.replace(/^(\s*)([a-z])/, (m, a, b) => a + b.toUpperCase()),
  html: (s) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(HTML_TAG, '').replace(/\n{3,}/g, '\n\n').trim(),
  trimDesc: (s) => truncateWords(s, LIMITS.description),
  lower: (s) => s.toLowerCase(),
  punct: (s) => s.replace(/[,，;；|/、.]+/g, ' ').replace(/\s+/g, ' ').trim(),
  dedupe: (s) => {
    const seen = new Set();
    return s.split(/\s+/).filter((w) => w && !seen.has(w.toLowerCase()) && seen.add(w.toLowerCase())).join(' ');
  },
  stopwords: (s) => s.split(/\s+/).filter((w) => !STOP.has(w.toLowerCase())).join(' '),
  titleWords: (s, ctx) => {
    const tw = new Set(words(ctx.title));
    return s.split(/\s+/).filter((w) => !tw.has(w.toLowerCase())).join(' ');
  },
  brand: (s, ctx) => {
    const bw = new Set(ctx.brandWords || []);
    return s.split(/\s+/).filter((w) => !bw.has(w.toLowerCase())).join(' ');
  },
  trimBytes: (s) => trimToBytes(s, LIMITS.searchBytes),
};

// ---------- 检查 ----------

function issue(sev, msg, fix) {
  return { sev, msg, fix };
}

function contentIssues(text, ctx, { promoSev = 'warn' } = {}) {
  const out = [];
  const plain = text.replace(SYMBOLS, '');
  if (!ctx.cjkAllowed && CJK.test(plain)) {
    const sample = [...new Set(plain.match(CJK_G) || [])].slice(0, 6).join('');
    out.push(issue('error', `含有中文或全角字符（${sample}），英文站点会显示为乱码或被拒绝。`));
  }
  if (EMAIL.test(text) || URL.test(text)) out.push(issue('error', '含有邮箱或网址，亚马逊禁止在详情页留联系方式。'));
  else if (PHONE.test(text)) out.push(issue('warn', '疑似含有电话号码，亚马逊禁止在详情页留联系方式。'));
  if (ASIN.test(text)) out.push(issue('warn', '含有 ASIN 编号，详情页文案中不需要出现。'));
  const promo = findPhrases(text, PROMO);
  if (promo.length) out.push(issue(promoSev, `含有促销或夸大用语 ${quoteList(promo)}，容易导致审核不通过。`));
  const pest = findPhrases(text, PESTICIDE);
  if (pest.length) out.push(issue('warn', `${quoteList(pest)} 属于杀虫/抗菌类宣称，需要 EPA 注册等资质，否则可能被下架。`));
  const med = findPhrases(text, MEDICAL);
  if (med.length) out.push(issue('warn', `${quoteList(med)} 可能被视为医疗功效宣称，没有资质证明时建议删除。`));
  return out;
}

export function checkTitle(title, ctx) {
  const out = [];
  const t = title || '';
  if (!t.trim()) return [issue('error', '标题还没有填写。')];
  const n = chars(t);
  if (n > LIMITS.title) out.push(issue('error', `共 ${n} 个字符，超出 200 字符上限，超出部分可能导致商品被隐藏。`, 'trimTitle'));
  else if (n < 50) out.push(issue('warn', `只有 ${n} 个字符，可以补充核心卖点、规格或适用场景。`));

  const forb = [...new Set(t.match(FORBIDDEN_TITLE) || [])];
  if (forb.length) out.push(issue('error', `含有标题禁用字符 ${forb.join(' ')}（品牌名本身包含时除外）。`, 'forbidden'));
  if (EMOJI_1.test(t) || SYMBOLS_1.test(t)) out.push(issue('warn', '含有表情或特殊符号（如 ™ ® 【】），标题中不允许使用。', 'symbols'));

  const counts = new Map();
  for (const w of words(t)) {
    if (STOP.has(w) || /^\d+$/.test(w) || (ctx.brandWords || []).includes(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  const rep = [...counts].filter(([, c]) => c > 2).map(([w, c]) => `${w}（${c} 次）`);
  if (rep.length) out.push(issue('error', `同一个词最多出现 2 次：${rep.join('、')}。`));

  out.push(...contentIssues(t, ctx, { promoSev: 'error' }));
  const subj = findPhrases(t, ['best', 'cheap', 'amazing', 'perfect', 'ultimate']);
  if (subj.length) out.push(issue('warn', `含有主观评价词 ${quoteList(subj)}，标题中应只写客观信息。`));

  if (ctx.english) {
    const caps = (t.match(/\b[A-Z][A-Z'-]{3,}\b/g) || []).filter((w) => !ACRONYMS.has(w) && !(ctx.brandWords || []).includes(w.toLowerCase()));
    if (caps.length) out.push(issue('warn', `避免全大写单词：${quoteList(caps)}。`, 'caps'));
    const lowerWords = t.split(/\s+/)
      .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter((core) => /^[a-z]/.test(core) && !STOP.has(core) && !UNITS.has(core) && !hasInnerCaps(core));
    lowerWords.splice(0, lowerWords.length, ...new Set(lowerWords));
    if (lowerWords.length) out.push(issue('info', `建议每个词首字母大写：${quoteList(lowerWords)}。`, 'titlecase'));
  }

  if (/\s{2,}|^\s|\s$|\s,/.test(t)) out.push(issue('info', '有多余的空格。', 'spaces'));

  if (ctx.keywords && ctx.keywords.length) {
    const head = [...t].slice(0, LIMITS.titleMobile).join('').toLowerCase();
    const main = ctx.keywords[0].toLowerCase();
    const mainWords = words(main);
    if (!head.includes(main) && !mainWords.every((w) => words(head).includes(w))) {
      out.push(issue('warn', `主关键词“${ctx.keywords[0]}”不在前 80 个字符里，手机端搜索结果可能看不到。`));
    }
  }
  if (ctx.brand && !t.toLowerCase().startsWith(ctx.brand.toLowerCase())) {
    out.push(issue('info', `建议以品牌名“${ctx.brand}”开头。`));
  }
  return out;
}

export function checkBullets(bullets, ctx) {
  const list = (bullets || []).map((b) => b || '');
  const filled = list.filter((b) => b.trim());
  const perBullet = list.map((b) => checkBullet(b, ctx));
  const overall = [];
  if (!filled.length) overall.push(issue('error', '五点描述还没有填写。'));
  else if (filled.length < LIMITS.bullets) overall.push(issue('warn', `只写了 ${filled.length} 条，建议写满 5 条，每条讲一个卖点。`));
  const seen = new Map();
  filled.forEach((b) => {
    const k = b.trim().toLowerCase();
    seen.set(k, (seen.get(k) || 0) + 1);
  });
  if ([...seen.values()].some((c) => c > 1)) overall.push(issue('warn', '有内容完全相同的条目，每条应讲不同的卖点。'));
  return { overall, perBullet };
}

function checkBullet(b, ctx) {
  const out = [];
  if (!b.trim()) return out;
  const n = chars(b);
  if (n > LIMITS.bulletHard) out.push(issue('error', `共 ${n} 个字符，超出单条 500 字符的上限。`, 'trimBullet'));
  else if (n > LIMITS.bullet) out.push(issue('warn', `共 ${n} 个字符，建议控制在 255 以内，过长会被折叠且不易阅读。`, 'trimBullet'));
  else if (n < 40) out.push(issue('warn', `只有 ${n} 个字符，内容偏少，可以补充具体参数或使用场景。`));
  if (EMOJI_1.test(b) || SYMBOLS_1.test(b)) out.push(issue('warn', '含有表情或装饰符号（如 【】★✔），五点描述中不允许使用。', 'symbols'));
  out.push(...contentIssues(b, ctx));
  if (ctx.english) {
    if (/[.。]\s*$/.test(b)) out.push(issue('info', '结尾不需要句号。', 'endPunct'));
    if (/^\s*[a-z]/.test(b)) out.push(issue('info', '建议以大写字母开头。', 'capStart'));
    const letters = b.replace(/[^A-Za-z]/g, '');
    if (letters.length > 30 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.6) {
      out.push(issue('warn', '大写字母过多，不要整段使用全大写。', 'caps'));
    }
  }
  if (/\s{2,}/.test(b.trim())) out.push(issue('info', '有多余的空格。', 'spaces'));
  return out;
}

export function checkDescription(d, ctx) {
  const out = [];
  const t = d || '';
  if (!t.trim()) return [issue('warn', '产品描述还没有填写。有品牌备案并上传 A+ 页面时，描述会被 A+ 替代显示。')];
  const n = chars(t);
  if (n > LIMITS.description) out.push(issue('error', `共 ${n} 个字符，超出 2000 字符上限。`, 'trimDesc'));
  else if (n < 300) out.push(issue('info', `只有 ${n} 个字符，可以补充使用场景、规格和包装信息。`));
  if (HTML_1.test(t)) out.push(issue('info', '含有 HTML 标签，多数站点已不再渲染，会原样显示。', 'html'));
  if (EMOJI_1.test(t)) out.push(issue('warn', '含有表情符号，建议删除。', 'symbols'));
  out.push(...contentIssues(t, ctx));
  return out;
}

export function checkSearchTerms(s, ctx) {
  const out = [];
  const t = s || '';
  if (!t.trim()) return [issue('warn', '后台搜索词还没有填写，这是不展示给买家、但会被搜索收录的关键词位置。')];
  const b = bytes(t);
  if (b > LIMITS.searchBytes) out.push(issue('error', `共 ${b} 字节，超过 249 字节时可能整段不被收录。`, 'trimBytes'));
  else if (b < 120) out.push(issue('info', `只用了 ${b} 字节，还可以补充同义词、别称和使用场景。`));
  if (/[,，;；|/、]/.test(t)) out.push(issue('info', '用空格分隔即可，逗号等标点不需要。', 'punct'));
  if (/[A-Z]/.test(t)) out.push(issue('info', '大小写不影响搜索，可以统一用小写。', 'lower'));

  const ws = t.split(/\s+/).filter(Boolean).map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, ''));
  const seen = new Set();
  const dup = new Set();
  ws.forEach((w) => (seen.has(w) ? dup.add(w) : seen.add(w)));
  if (dup.size) out.push(issue('warn', `重复的词 ${quoteList([...dup])}，同一个词写一次就够了。`, 'dedupe'));

  const stops = [...new Set(ws.filter((w) => STOP.has(w)))];
  if (stops.length) out.push(issue('info', `${quoteList(stops)} 这类虚词不需要填写。`, 'stopwords'));

  if (ctx.title) {
    const tw = new Set(words(ctx.title));
    const overlap = [...new Set(ws.filter((w) => tw.has(w) && !STOP.has(w)))];
    if (overlap.length) out.push(issue('info', `${quoteList(overlap)} 已经在标题里，不需要重复，可以把位置留给其他词。`, 'titleWords'));
  }
  if (ctx.brandWords && ctx.brandWords.length && ws.some((w) => ctx.brandWords.includes(w))) {
    out.push(issue('warn', '含有品牌名。后台搜索词中不需要填写自己或他人的品牌。', 'brand'));
  }
  if (ASIN.test(t)) out.push(issue('error', '含有 ASIN 编号，后台搜索词中不允许填写。'));
  const subj = findPhrases(t, SUBJECTIVE);
  if (subj.length) out.push(issue('warn', `${quoteList(subj)} 属于主观或临时性词语，不应放在搜索词里。`));
  if (!ctx.cjkAllowed && CJK.test(t)) out.push(issue('error', '含有中文或全角字符，英文站点不会收录。'));
  return out;
}

export function makeContext({ marketplace = 'US', brand = '', keywords = '', title = '' } = {}) {
  const kw = Array.isArray(keywords) ? keywords : splitList(keywords);
  return {
    marketplace,
    english: ENGLISH_MARKETS.has(marketplace),
    cjkAllowed: marketplace === 'JP',
    brand: brand.trim(),
    brandWords: words(brand),
    keywords: kw,
    title,
  };
}

const WEIGHT = { error: 15, warn: 6, info: 1 };

// 分数随问题增加平滑下降，每修一处都能看到变化；有“必须修改”的问题时最高 74 分。
export function scoreIssues(issues, extraPenalty = 0) {
  const p = issues.reduce((s, i) => s + WEIGHT[i.sev], 0) + extraPenalty;
  let score = Math.round(100 * Math.exp(-p / 70));
  if (issues.some((i) => i.sev === 'error')) score = Math.min(score, 74);
  return score;
}

export function checkListing(l, ctx) {
  const c = { ...ctx, title: l.title || '' };
  const title = checkTitle(l.title, c);
  const bullets = checkBullets(l.bullets, c);
  const description = checkDescription(l.description, c);
  const search = checkSearchTerms(l.search_terms, c);
  const all = [...title, ...bullets.overall, ...bullets.perBullet.flat(), ...description, ...search];

  const coverage = [];
  if (c.keywords.length) {
    const text = [l.title, ...(l.bullets || []), l.search_terms].join(' ').toLowerCase();
    const tw = new Set(words(text));
    for (const k of c.keywords) {
      const kws = words(k);
      if (!(text.includes(k.toLowerCase()) || (kws.length && kws.every((w) => tw.has(w))))) coverage.push(k);
    }
  }
  const empty = !(l.title || '').trim() && !(l.bullets || []).some((b) => (b || '').trim()) && !(l.description || '').trim() && !(l.search_terms || '').trim();
  const score = scoreIssues(all, Math.min(coverage.length * 3, 12));
  const count = (sev) => all.filter((i) => i.sev === sev).length;
  return {
    empty,
    score: empty ? null : score,
    counts: { error: count('error'), warn: count('warn'), info: count('info') },
    title,
    bullets,
    description,
    search,
    coverage,
  };
}

export function grade(score) {
  if (score === null) return '';
  if (score >= 90) return '可以发布';
  if (score >= 75) return '再改几处会更好';
  if (score >= 50) return '需要修改后再发布';
  return '问题较多，建议重写';
}

// 给 AI 改写用：把问题整理成简短的文字清单
export function issueSummary(result) {
  const lines = [];
  const push = (field, list) => list.filter((i) => i.sev !== 'info').forEach((i) => lines.push(`${field}: ${i.msg}`));
  push('Title', result.title);
  push('Bullets', result.bullets.overall);
  result.bullets.perBullet.forEach((l, i) => push(`Bullet ${i + 1}`, l));
  push('Description', result.description);
  push('Search terms', result.search);
  if (result.coverage.length) lines.push(`Keywords missing from title, bullets and search terms: ${result.coverage.join(', ')}`);
  return lines.slice(0, 30);
}
