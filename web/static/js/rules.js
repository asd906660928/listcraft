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

// 各站点的上限差异：日本站后台搜索词按 500 字节计，其余站点按 249 字节。
export function getLimits(marketplace) {
  return marketplace === 'JP' ? { ...LIMITS, searchBytes: 500 } : LIMITS;
}

export const ENGLISH_MARKETS = new Set(['US', 'UK', 'CA', 'AU']);

const MARKET_NAMES = { DE: '德国', FR: '法国', IT: '意大利', ES: '西班牙', MX: '墨西哥', JP: '日本' };

// 规则的整理日期和各站点的检查范围。
// full：通用检查 + 英文违禁词表；basic：通用检查（长度、字符、联系方式、重复词），当地语言的违禁词表还没有。
export const RULE_META = {
  updated: '2026-12-23',
  scope: { US: 'full', CA: 'full', UK: 'full', AU: 'full', DE: 'basic', FR: 'basic', IT: 'basic', ES: 'basic', MX: 'basic', JP: 'basic' },
};

export function scopeNote(marketplace) {
  if (RULE_META.scope[marketplace] !== 'basic') return '';
  return `${MARKET_NAMES[marketplace]}站目前只做长度、字符、联系方式和重复词这类通用检查，英文违禁词照常识别；当地语言的违禁词表还在补充，请以卖家后台为准。`;
}

// 冠词、连词、介词：标题大小写和重复词统计时豁免
export const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'for', 'with', 'of', 'in', 'on', 'at', 'to', 'by',
  'from', 'as', 'per', 'via', 'into', 'onto', 'over', 'up', 'x', 'vs',
]);

// 非英语站点的虚词，在英文虚词之外额外豁免
const wordSet = (s) => new Set(s.split(/\s+/));
const ES_STOP = wordSet('de del la el los las y o en para con por un una al');
const STOP_BY_MARKET = {
  DE: wordSet('und für mit von aus der die das den dem ein eine im in am an auf zu zum zur oder als'),
  FR: wordSet('de du des la le les et ou pour avec en au aux par sur dans un une'),
  ES: ES_STOP,
  MX: ES_STOP,
  IT: wordSet('di del della la il lo i gli le e o per con in da su un una'),
  JP: wordSet('の に は を が で と も や へ から まで より など か な た て し する ます です お ご'),
};

const isStop = (w, ctx) => STOP.has(w) || !!STOP_BY_MARKET[ctx?.marketplace]?.has(w);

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
  // 认证与机构
  'FCC', 'ROHS', 'ASTM', 'CPSC', 'CPSIA', 'FDA', 'EPA', 'ISO', 'ETL', 'NSF', 'GOTS', 'TSA', 'FSC', 'PSE', 'REACH',
  // 材质
  'PTFE', 'PFOA', 'PFAS', 'HDPE', 'LDPE', 'PETG', 'PLA', 'TPE', 'TPR', 'PEVA', 'EPDM', 'PBT', 'EPP', 'EPS', 'SBR', 'CVC',
  // 电子与接口
  'SATA', 'NVME', 'VGA', 'DVI', 'ATX', 'AUX', 'RCA', 'XLR', 'OTG', 'SIM', 'IPS', 'HDR', 'FHD', 'QHD', 'FPS', 'DPI',
  'PCI', 'PCIE', 'PSU', 'LAN', 'WAN', 'VPN', 'NAS', 'NVR', 'DVR', 'POE', 'PIR', 'CCTV', 'DSLR', 'SLR', 'MIDI', 'QLED',
  // 计量与其他
  'UPF', 'RPM', 'PSI', 'BTU', 'CFM', 'AWG', 'OBD', 'ATV', 'UTV', 'BMX', 'MTB', 'EDC', 'GMO', 'DHA', 'STEM', 'CNC', 'XXS',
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
// 只认有电话特征的写法，避免把 UPC/EAN 条码（12–13 位连续数字）和年份列表当成电话
const PHONE = new RegExp([
  '\\+(?=(?:[\\s().-]*\\d){8,15}(?!\\d))\\d', // 国际号码：+86 138 0013 8000
  '(?:\\(\\d{3}\\)\\s?|\\b\\d{3}[\\s.-])\\d{3}[\\s.-]\\d{4}(?!\\d)', // 北美 3-3-4：(800) 555-1234
  '\\b1[3-9]\\d(?:[\\s-]?\\d{4}){2}(?!\\d)', // 中国大陆手机号
  '\\b0\\d{2,3}-\\d{7,8}(?!\\d)', // 中国大陆座机
  '(?:\\b(?:tel|phone|call|whatsapp|wechat)|电话|手机|微信)[\\s:：#.]{0,4}(?:\\d{7,}|\\d{3,4}[\\s.-]\\d{6,})', // 前面写明了联系方式
].join('|'), 'i');
const ASIN = /\bB0[A-Z0-9]{8}\b/i;

const PROMO = [
  'best seller', 'bestseller', 'best-selling', 'best selling', '#1', 'no.1', 'no 1', 'number one',
  'top seller', 'top selling', 'top rated', 'top-rated', 'hot sale', 'hot item', 'hot selling',
  'free shipping', 'free gift', 'on sale', 'big sale', 'discount', 'cheapest', 'lowest price', 'best price',
  'limited time', 'limited offer', 'clearance', '100% guaranteed', 'money back', 'satisfaction guaranteed',
  'new arrival', 'brand new', "amazon's choice", 'amazon choice', 'award winning', 'award-winning',
];
const SUBJECTIVE = ['best', 'cheap', 'amazing', 'perfect', 'top', 'latest', 'new', 'sale', 'deal', 'ultimate'];
// top / new 出现在这些固定搭配里时不是主观词：table top、roll top、crop top、new born……
const NEUTRAL_COMPOUND = new RegExp(
  '\\b(?:(?:table|roll|crop|tank|flat|screw|flip|pop|counter|stove|cook|desk|lap|hard|soft|zip|halter|tube|camisole|bikini|yoga|pajama|wood|marble|glass|vanity)[\\s-]top' +
  '|top[\\s-](?:load|loader|loading|handle|coat|zip|zipper|grain|bunk|rack|sheet|sider|hat|knot|open|opening|lid)' +
  '|new[\\s-](?:born|year|years|york|zealand|jersey|england|mexico|orleans|mom|moms|dad|parents|home))\\b', 'gi');
const PESTICIDE = [
  'antibacterial', 'anti-bacterial', 'antimicrobial', 'anti-microbial', 'antiviral', 'anti-viral',
  'antifungal', 'anti-fungal', 'anti-mold', 'mold-proof', 'mold proof', 'mold resistant', 'mildew resistant',
  'mildew-proof', 'kills germs', 'kill germs', 'kills bacteria', 'kills viruses', 'kills 99', 'germ-free',
  'germ free', 'disinfect', 'disinfects', 'disinfectant', 'repellent', 'repels insects', 'repels mosquitoes',
];
// treats 单独出现多是宠物零食（Dog Treats），只有后面跟着病症时才算医疗宣称
const CONDITIONS = ['pain', 'acne', 'arthritis', 'inflammation', 'disease', 'infection', 'eczema', 'psoriasis', 'anxiety', 'insomnia', 'fungus'];
const MEDICAL = [
  'cure', 'cures', 'anti-inflammatory', 'anti inflammatory', 'pain relief', 'relieves pain', 'relieve pain',
  'arthritis', 'diabetes', 'cancer', 'covid', 'coronavirus', 'fda approved', 'fda-approved',
  'clinically proven', 'prevents disease', 'heals',
  ...CONDITIONS.flatMap((c) => [`treat ${c}`, `treats ${c}`, `treating ${c}`]),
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

let jaSegmenter;
function segmentJapanese(s) {
  if (jaSegmenter === undefined) {
    jaSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;
  }
  return jaSegmenter ? [...jaSegmenter.segment(s)] : null;
}

// 拆成小写单词。日文没有空格，日本站改用浏览器自带的分词；不支持时退回按标点和空格拆分。
export function words(s, ctx) {
  const low = (s || '').toLowerCase();
  if (ctx?.marketplace === 'JP') {
    const seg = segmentJapanese(low);
    if (seg) return seg.filter((x) => x.isWordLike).map((x) => x.segment);
  }
  return low.split(/[^\p{L}\p{N}']+/u).filter(Boolean);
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

// ---------- 品牌名保护 ----------

const isWordChar = (c) => !!c && /[\p{L}\p{N}]/u.test(c);

// 找出文本里所有完整的品牌名（不区分大小写），返回 [起点, 终点) 区间。
export function brandRanges(text, brand) {
  if (!text || !brand || !/[\p{L}\p{N}]/u.test(brand)) return [];
  const out = [];
  for (const m of text.matchAll(new RegExp(escapeRe(brand), 'giu'))) {
    const end = m.index + m[0].length;
    const inWord = (isWordChar(m[0][0]) && isWordChar(text[m.index - 1])) || (isWordChar(m[0].at(-1)) && isWordChar(text[end]));
    if (!inWord) out.push([m.index, end]);
  }
  return out;
}

const inRanges = (i, ranges) => ranges.some(([a, b]) => i >= a && i < b);

// 判断单词是否属于品牌名：既包括拆开的单词，也包括 AC!ME 这种带符号的原样写法
const brandKeep = (ctx) => [...(ctx.brandWords || []), ...(ctx.brand || '').toLowerCase().split(/\s+/).filter(Boolean)];

// ---------- 全大写单词 ----------

// 按连字符拆开判断，USB-C、BPA-Free 不受影响；带数字的型号（XK-200）也不算。
function mapShouting(text, ctx, fn) {
  const brand = new Set(ctx.brandWords || []);
  return text.replace(/\b[A-Z][A-Z'-]{2,}\b/g, (w, i) => {
    if (/^-?\d/.test(text.slice(i + w.length)) || /\d-?$/.test(text.slice(0, i))) return w;
    return w
      .split('-')
      .map((p) => (p.length < 3 || ACRONYMS.has(p) || brand.has(p.toLowerCase()) ? p : fn(p)))
      .join('-');
  });
}

function shoutingWords(text, ctx) {
  const out = new Set();
  mapShouting(text, ctx, (p) => (out.add(p), p));
  return [...out];
}

// ---------- 后台搜索词拆分 ----------

// 检查和修复共用同一套拆分方式，保证“查得到的就修得掉”。
const TERM_SEP = /[\s,，;；|/、]+/;
const termKey = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}'-]/gu, '');
const termKeys = (s) => (s || '').split(TERM_SEP).map(termKey).filter(Boolean);
const brandTerms = (ctx) => new Set([...(ctx.brandWords || []), ...(ctx.brand || '').split(TERM_SEP).map(termKey)].filter(Boolean));

// 删掉符合条件的词，剩下的词之间只保留一个分隔符。
function removeTerms(s, shouldRemove) {
  let out = '';
  let sep = '';
  for (const tok of (s || '').match(/[\s,，;；|/、]+|[^\s,，;；|/、]+/g) || []) {
    if (TERM_SEP.test(tok)) {
      const mark = tok.trim()[0];
      if (mark) sep = mark + ' ';
      else sep = sep || ' ';
      continue;
    }
    const key = termKey(tok);
    if (key && shouldRemove(key)) continue;
    out += (out ? sep || ' ' : '') + tok;
    sep = '';
  }
  return out;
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
            if (keepSet.has(p.toLowerCase())) return p;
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

// 截断到指定字节数。先按空格保留完整的词；第一个词就放不下时（常见于没有空格的日文），
// 日本站按分词边界截，其余按字符截。只要原文有内容，结果就不会是空的。
export function trimToBytes(s, max, marketplace) {
  const fit = (parts, joiner) => {
    let out = '';
    for (const p of parts) {
      const next = out ? out + joiner + p : p;
      if (bytes(next) > max) break;
      out = next;
    }
    return out;
  };
  const parts = (s || '').split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  const byWord = fit(parts, ' ');
  if (byWord) return byWord;
  const seg = marketplace === 'JP' ? segmentJapanese(parts[0]) : null;
  return (seg && fit(seg.map((x) => x.segment), '')) || fit([...parts[0]], '');
}

// ---------- 修复函数 ----------

export const FIXES = {
  spaces: (s) => s.replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim(),
  forbidden: (s, ctx = {}) => {
    const keep = brandRanges(s, ctx.brand);
    return s.replace(FORBIDDEN_TITLE, (c, i) => (inRanges(i, keep) ? c : '')).replace(/\s{2,}/g, ' ').trim();
  },
  symbols: (s) => s.replace(EMOJI, '').replace(/【([^】]*)】\s*/g, '$1: ').replace(SYMBOLS, '').replace(/[ \t]{2,}/g, ' ').replace(/[\s:]+$/, '').trim(),
  titlecase: (s, ctx) => titleCase(s, brandKeep(ctx)),
  caps: (s, ctx) => mapShouting(s, ctx, (p) => capFirst(p.toLowerCase())),
  trimTitle: (s) => truncateWords(s, LIMITS.title),
  trimBullet: (s) => truncateWords(s, LIMITS.bullet),
  endPunct: (s) => s.replace(/[.。!！]+\s*$/, ''),
  capStart: (s) => s.replace(/^(\s*)([a-z])/, (m, a, b) => a + b.toUpperCase()),
  html: (s) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(HTML_TAG, '').replace(/\n{3,}/g, '\n\n').trim(),
  trimDesc: (s) => truncateWords(s, LIMITS.description),
  lower: (s) => s.toLowerCase(),
  punct: (s) => s.replace(/[,，;；|/、]+/g, ' ').replace(/\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim(),
  dedupe: (s) => {
    const seen = new Set();
    return removeTerms(s, (k) => seen.has(k) || !seen.add(k));
  },
  stopwords: (s, ctx) => removeTerms(s, (k) => isStop(k, ctx)),
  titleWords: (s, ctx) => {
    const tw = new Set(words(ctx.title, ctx));
    return removeTerms(s, (k) => tw.has(k));
  },
  brand: (s, ctx) => {
    const bw = brandTerms(ctx);
    return removeTerms(s, (k) => bw.has(k));
  },
  trimBytes: (s, ctx = {}) => trimToBytes(s, getLimits(ctx.marketplace).searchBytes, ctx.marketplace),
};

// 会删掉正文末尾内容的修复：执行前先让用户确认
export const TRIM_FIXES = new Set(['trimTitle', 'trimBullet', 'trimDesc', 'trimBytes']);

// ---------- 检查 ----------

// meta.verify：需要资质证明的宣称，存在时不能给出“没有问题”的结论
function issue(sev, msg, fix, meta) {
  return { sev, msg, fix, ...meta };
}

function claimIssues(text) {
  const out = [];
  const pest = findPhrases(text, PESTICIDE);
  if (pest.length) out.push(issue('warn', `${quoteList(pest)} 属于杀虫/抗菌类宣称，需要 EPA 注册等资质，否则可能被下架。`, undefined, { verify: true }));
  const med = findPhrases(text, MEDICAL);
  if (med.length) out.push(issue('warn', `${quoteList(med)} 可能被视为医疗功效宣称，没有资质证明时建议删除。`, undefined, { verify: true }));
  return out;
}

function contentIssues(text, ctx, { promoSev = 'warn' } = {}) {
  const out = [];
  const plain = text.replace(SYMBOLS, '');
  if (!ctx.cjkAllowed && CJK.test(plain)) {
    const sample = [...new Set(plain.match(CJK_G) || [])].slice(0, 6).join('');
    out.push(issue('error', `含有中文或全角字符（${sample}），当前站点会显示为乱码或被拒绝。`));
  }
  if (EMAIL.test(text) || URL.test(text)) out.push(issue('error', '含有邮箱或网址，亚马逊禁止在详情页留联系方式。'));
  else if (PHONE.test(text)) out.push(issue('warn', '疑似含有电话号码，亚马逊禁止在详情页留联系方式。'));
  if (ASIN.test(text)) out.push(issue('warn', '含有 ASIN 编号，详情页文案中不需要出现。'));
  const promo = findPhrases(text, PROMO);
  if (promo.length) out.push(issue(promoSev, `含有促销或夸大用语 ${quoteList(promo)}，容易导致审核不通过。`));
  out.push(...claimIssues(text));
  return out;
}

export function checkTitle(title, ctx) {
  const out = [];
  const t = title || '';
  if (!t.trim()) return [issue('error', '标题还没有填写。')];
  const n = chars(t);
  if (n > LIMITS.title) out.push(issue('error', `共 ${n} 个字符，超出 200 字符上限，超出部分可能导致商品被隐藏。`, 'trimTitle'));
  else if (n < 50) out.push(issue('warn', `只有 ${n} 个字符，可以补充核心卖点、规格或适用场景。`));

  const inBrand = brandRanges(t, ctx.brand);
  const forb = [...new Set([...t.matchAll(FORBIDDEN_TITLE)].filter((m) => !inRanges(m.index, inBrand)).map((m) => m[0]))];
  if (forb.length) out.push(issue('error', `含有标题禁用字符 ${forb.join(' ')}（品牌名本身包含时除外）。`, 'forbidden'));
  if (EMOJI_1.test(t) || SYMBOLS_1.test(t)) out.push(issue('warn', '含有表情或特殊符号（如 ™ ® 【】），标题中不允许使用。', 'symbols'));

  const counts = new Map();
  for (const w of words(t, ctx)) {
    if (isStop(w, ctx) || /^\d+$/.test(w) || (ctx.brandWords || []).includes(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  const rep = [...counts].filter(([, c]) => c > 2).map(([w, c]) => `${w}（${c} 次）`);
  if (rep.length) out.push(issue('error', `同一个词最多出现 2 次：${rep.join('、')}。`));

  out.push(...contentIssues(t, ctx, { promoSev: 'error' }));
  const subj = findPhrases(t, ['best', 'cheap', 'amazing', 'perfect', 'ultimate']);
  if (subj.length) out.push(issue('warn', `含有主观评价词 ${quoteList(subj)}，标题中应只写客观信息。`));

  if (ctx.english) {
    const caps = shoutingWords(t, ctx);
    if (caps.length) out.push(issue('warn', `避免全大写单词：${quoteList(caps)}。`, 'caps'));
    // 直接和修复后的结果对比：只提示点“修复”后确实会变的词
    const fixed = titleCase(t, brandKeep(ctx)).split(/\s+/);
    const lowerWords = [...new Set(t.split(/\s+/)
      .map((w, i) => (w === fixed[i] ? '' : w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')))
      .filter((w) => /^\p{Ll}/u.test(w)))];
    if (lowerWords.length) out.push(issue('info', `建议每个词首字母大写：${quoteList(lowerWords)}。`, 'titlecase'));
  }

  if (/\s{2,}|^\s|\s$|\s,/.test(t)) out.push(issue('info', '有多余的空格。', 'spaces'));

  if (ctx.keywords && ctx.keywords.length) {
    const head = [...t].slice(0, LIMITS.titleMobile).join('').toLowerCase();
    const main = ctx.keywords[0].toLowerCase();
    const mainWords = words(main, ctx);
    const headWords = words(head, ctx);
    if (!head.includes(main) && !mainWords.every((w) => headWords.includes(w))) {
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
  const max = getLimits(ctx.marketplace).searchBytes;
  if (b > max) out.push(issue('error', `共 ${b} 字节，超过 ${max} 字节时可能整段不被收录。`, 'trimBytes'));
  else if (b < max * 0.48) out.push(issue('info', `只用了 ${b} 字节，还可以补充同义词、别称和使用场景。`));
  if (/[,，;；|/、]/.test(t)) out.push(issue('info', '用空格分隔即可，逗号等标点不需要。', 'punct'));
  if (/[A-Z]/.test(t)) out.push(issue('info', '大小写不影响搜索，可以统一用小写。', 'lower'));

  const ws = termKeys(t);
  const seen = new Set();
  const dup = new Set();
  ws.forEach((w) => (seen.has(w) ? dup.add(w) : seen.add(w)));
  if (dup.size) out.push(issue('warn', `重复的词 ${quoteList([...dup])}，同一个词写一次就够了。`, 'dedupe'));

  const stops = [...new Set(ws.filter((w) => isStop(w, ctx)))];
  if (stops.length) out.push(issue('info', `${quoteList(stops)} 这类虚词不需要填写。`, 'stopwords'));

  if (ctx.title) {
    const tw = new Set(words(ctx.title, ctx));
    const overlap = [...new Set(ws.filter((w) => tw.has(w) && !isStop(w, ctx)))];
    if (overlap.length) out.push(issue('info', `${quoteList(overlap)} 已经在标题里，不需要重复，可以把位置留给其他词。`, 'titleWords'));
  }
  const bw = brandTerms(ctx);
  if (ws.some((w) => bw.has(w))) {
    out.push(issue('warn', '含有品牌名。后台搜索词中不需要填写自己或他人的品牌。', 'brand'));
  }
  if (ASIN.test(t)) out.push(issue('error', '含有 ASIN 编号，后台搜索词中不允许填写。'));
  out.push(...claimIssues(t));
  const subj = findPhrases(t.replace(NEUTRAL_COMPOUND, ' '), SUBJECTIVE);
  if (subj.length) out.push(issue('warn', `${quoteList(subj)} 属于主观或临时性词语，不应放在搜索词里。`));
  if (!ctx.cjkAllowed && CJK.test(t)) out.push(issue('error', '含有中文或全角字符，当前站点不会收录。'));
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

export function countIssues(issues) {
  const n = (f) => issues.filter(f).length;
  return {
    error: n((i) => i.sev === 'error'),
    warn: n((i) => i.sev === 'warn'),
    info: n((i) => i.sev === 'info'),
    verify: n((i) => i.verify), // 需核实的宣称，同时也计入 warn
  };
}

// 第一处待核实宣称的位置，供页面定位
function firstVerify(title, bullets, description, search) {
  const has = (list) => list.some((i) => i.verify);
  if (has(title)) return { field: 'title' };
  const index = bullets.perBullet.findIndex(has);
  if (index >= 0) return { field: 'bullet', index };
  if (has(description)) return { field: 'description' };
  if (has(search)) return { field: 'search_terms' };
  return null;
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
    const tw = new Set(words(text, c));
    for (const k of c.keywords) {
      const kws = words(k, c);
      if (!(text.includes(k.toLowerCase()) || (kws.length && kws.every((w) => tw.has(w))))) coverage.push(k);
    }
  }
  const empty = !(l.title || '').trim() && !(l.bullets || []).some((b) => (b || '').trim()) && !(l.description || '').trim() && !(l.search_terms || '').trim();
  const score = scoreIssues(all, Math.min(coverage.length * 3, 12));
  return {
    empty,
    score: empty ? null : score,
    counts: countIssues(all),
    verifyAt: firstVerify(title, bullets, description, search),
    title,
    bullets,
    description,
    search,
    coverage,
  };
}

export const CLEAN_LABEL = '当前检查项未发现问题';

// 一句话结论。分数只反映格式，所以有必须修改项或待核实宣称时，不论分数多高都先提示它们。
export function grade(score, counts = {}) {
  if (score === null) return '';
  if (counts.error) return '请先修改必须修改项';
  if (counts.verify) return `有 ${counts.verify} 项宣称需核实`;
  if (!counts.warn) return CLEAN_LABEL;
  if (score >= 75) return '再改几处会更好';
  return score >= 50 ? '建议修改后再发布' : '问题较多，建议重写';
}

// 分数颜色：good 绿色、mid 琥珀色、bad 红色
export function tone(score, counts = {}) {
  if (score === null) return '';
  if (score < 60) return 'bad';
  return score >= 90 && !counts.error && !counts.verify ? 'good' : 'mid';
}

// 手机端搜索结果里大约能看到的标题部分
export function mobileTitle(title) {
  const cs = [...(title || '')];
  return cs.length > LIMITS.titleMobile ? cs.slice(0, LIMITS.titleMobile).join('').trimEnd() + '…' : cs.join('');
}

// 一键修复的执行顺序。不含截断类修复：它们会删内容，需要逐个确认。
const FIX_ORDER = [
  'punct', 'lower', 'dedupe', 'stopwords', 'titleWords', 'brand', 'html', 'forbidden', 'symbols', 'spaces',
  'endPunct', 'capStart', 'caps', 'titlecase',
];

/** 批量执行所有不删减正文的修复，返回新的 Listing 和修复的处数；不修改传入的对象。 */
export function fixAll(listing, ctx) {
  const l = { ...listing, bullets: [...(listing.bullets || [])] };
  let count = 0;
  const apply = (issues, fix, value, save) => {
    if (!issues.some((i) => i.fix === fix)) return;
    const next = FIXES[fix](value, { ...ctx, title: l.title || '' });
    if (next === value || !next.trim()) return; // 不会把整栏清空
    save(next);
    count += 1;
  };
  for (let pass = 0; pass < 3; pass += 1) {
    const before = count;
    for (const fix of FIX_ORDER) {
      const r = checkListing(l, ctx);
      for (const f of ['title', 'description']) apply(r[f], fix, l[f] || '', (v) => (l[f] = v));
      r.bullets.perBullet.forEach((issues, i) => apply(issues, fix, l.bullets[i], (v) => (l.bullets[i] = v)));
      apply(r.search, fix, l.search_terms || '', (v) => (l.search_terms = v));
    }
    if (count === before) break; // 前面的修复可能带出新的可修复项，所以重复到没有变化为止
  }
  return { listing: l, count };
}

export function hasBatchFix(result) {
  const all = [...result.title, ...result.bullets.perBullet.flat(), ...result.description, ...result.search];
  return all.some((i) => FIX_ORDER.includes(i.fix));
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
