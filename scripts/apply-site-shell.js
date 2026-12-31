#!/usr/bin/env node
'use strict';
/* ==========================================================================
   apply-site-shell.js · 九站展示层统一注入器（Site Shell Spec v1.0）
   构建期零依赖脚本；部署流水线中「所有生成/压缩/指纹/自检之后、tar 同步之前」
   的最后一步运行。对全站 HTML 幂等写入五类标记块：
     SITE-SHELL:CSS / RUNTIME / FOOTER / ABOUT / SITEMAP
   另生成站群页 /sites.html。数据全部来自 site-shell-registry.js 单源。
   用法：
     node scripts/apply-site-shell.js
     node scripts/apply-site-shell.js --check
     node scripts/apply-site-shell.js --dry
     node scripts/apply-site-shell.js --root=DIR --site=KEY
   ========================================================================== */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const R = require('./site-shell-registry');

// 站点副本优先使用同目录模块；缺失时回退到 CI 已检出的 packages 单源仓。
function loadKitModule(name, exportName) {
  const candidates = [
    path.join(__dirname, name),
    path.join(__dirname, '..', '..', 'packages', 'static-build-kit', 'src', name),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const mod = require(file);
      if (typeof mod[exportName] === 'function') return mod;
    } catch (e) { /* 继续尝试 packages 单源 */ }
  }
  return null;
}
const PARTIALS = loadKitModule('shared-partials.js', 'renderThemeBoot');
const NAVIGATION = loadKitModule('shared-navigation.js', 'renderNavSeamless');

// 主题 boot 的历史键按站隔离（与 packages/theme-contract.js 的 PROFILES 对齐）；
// 站群页与 404/500 错误页共用这张表，避免错误页仍写多余旧键导致 theme-contract 红灯。
const THEME_LEGACY = {
  aiWeb: ['theme', 'cs-color-tool:theme'],
  'color-tool': ['theme', 'cs-color-tool:theme'],
  visitor: ['theme', 'cs-color-tool:theme'],
  notes: ['__theme'], zangeng: ['__theme'], coupon: ['__theme'], history: ['__theme'],
  'main-img': ['__theme'], 'xuyiheng-tools': ['theme'],
};

const args = process.argv.slice(2);
const arg = (name) => {
  const hit = args.find(a => a.startsWith('--' + name + '='));
  return hit ? hit.split('=').slice(1).join('=') : null;
};
const DRY = args.includes('--dry');
const CHECK = args.includes('--check');
const VERBOSE = args.includes('--verbose');
const ROOT = path.resolve(arg('root') || path.resolve(__dirname, '..'));
const SITE_KEY = arg('site') || path.basename(ROOT);
const SITE = R.get(SITE_KEY);

const CSS_FILE = path.join(ROOT, 'assets', 'css', 'site-shell.css');
const UI_CSS_FILE = path.join(ROOT, 'assets', 'css', 'ui-baseline.css');
const EDITORIAL_CSS_FILE = path.join(ROOT, 'assets', 'css', 'editorial-grid.css');
const JS_FILE = path.join(ROOT, 'assets', 'js', 'site-shell.js');
const HUB_FILE = path.join(ROOT, 'sites.html');
const SITEMAP_FILE = path.join(ROOT, 'sitemap.xml');

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.github', '.archived', '.workbuddy', '.devtools',
  'deploy', 'data', 'scripts', 'templates', 'reports', 'assets', 'logs', 'run', 'temp', 'tmp',
]);

const M = {
  css: ['<!-- SITE-SHELL:CSS:START -->', '<!-- SITE-SHELL:CSS:END -->'],
  runtime: ['<!-- SITE-SHELL:RUNTIME:START -->', '<!-- SITE-SHELL:RUNTIME:END -->'],
  footer: ['<!-- SITE-SHELL:FOOTER:START -->', '<!-- SITE-SHELL:FOOTER:END -->'],
  about: ['<!-- SITE-SHELL:ABOUT:START -->', '<!-- SITE-SHELL:ABOUT:END -->'],
  sitemap: ['<!-- SITE-SHELL:SITEMAP:START -->', '<!-- SITE-SHELL:SITEMAP:END -->'],
};

function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function mkRe(kind) {
  return new RegExp(escRe(M[kind][0]) + '[\\s\\S]*?' + escRe(M[kind][1]), 'i');
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function stripTags(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}
function block(kind, body) {
  return M[kind][0] + '\n' + body + '\n' + M[kind][1];
}
function hashOf(files) {
  const h = crypto.createHash('sha256');
  files.forEach(f => { if (fs.existsSync(f)) h.update(fs.readFileSync(f)); });
  return h.digest('hex').slice(0, 10);
}

// WO-358：共享展示层资源也使用文件名内容哈希，不再下发 ?v= 查询串。
// 旧 hash 副本若不清，会在 CI 的 tar 增量同步里累积到线上成为死资源；
// 这里按 fingerprint.js 的 pruneStaleVariants 口径清理同 stem 变体（精确前缀 + 后缀校验）。
function pruneStaleFingerprints(file, dest) {
  if (CHECK || DRY) return;
  const dir = path.dirname(file);
  const srcBase = path.basename(file);
  const destBase = path.basename(dest);
  const ext = path.extname(destBase);
  const hashedBase = path.basename(destBase, ext);
  const m = hashedBase.match(/^(.*)\.([A-Za-z0-9_-]{8,12})$/);
  if (!m) return;
  const stem = m[1];
  for (const name of fs.readdirSync(dir)) {
    if (name === srcBase || name === destBase) continue;
    if (path.extname(name) !== ext) continue;
    const base = path.basename(name, ext);
    if (base.slice(0, stem.length + 1) !== stem + '.') continue;
    if (!/^\.[A-Za-z0-9_-]{8,12}$/.test(base.slice(stem.length))) continue;
    const stale = path.join(dir, name);
    try { fs.unlinkSync(stale); } catch (e) { /* 只读/占用不影响构建 */ }
  }
}

function fingerprintAsset(file) {
  const buf = fs.readFileSync(file);
  const hash = crypto.createHash('sha256').update(buf).digest('base64url').slice(0, 10);
  const ext = path.extname(file);
  const stem = ext ? path.basename(file, ext) : path.basename(file);
  const dest = path.join(path.dirname(file), stem + '.' + hash + (ext || ''));
  if (!CHECK && !DRY && (!fs.existsSync(dest) || !fs.readFileSync(dest).equals(buf))) fs.copyFileSync(file, dest);
  pruneStaleFingerprints(file, dest);
  return '/' + path.relative(ROOT, dest).replace(/\\/g, '/');
}

function htmlFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  (function walk(d) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(full);
      } else if (e.isFile() && /\.html$/i.test(e.name)) {
        out.push(full);
      }
    }
  })(dir);
  return out;
}
function isFullDocument(html) {
  return /<html[\s>]/i.test(html) && /<\/head>/i.test(html) && /<\/body>/i.test(html);
}
function langOf(html) {
  const m = html.match(/<html[^>]*\blang=["']([^"']+)/i);
  return m && /^en/i.test(m[1]) ? 'en' : 'zh';
}
function isAboutPage(rel) {
  const p = rel.replace(/\\/g, '/');
  return /(^|\/)about\.html$/i.test(p) || /^about\/[^/]+\.html$/i.test(p);
}
function isHubPage(rel) {
  return /(^|\/)sites\.html$/i.test(rel.replace(/\\/g, '/'));
}
function i18n(lang, zh, en) { return lang === 'en' ? en : zh; }

// 英文页共享 chrome 也走同一份注册表语义；品牌名与站点描述在英文页英文化，域名保持原样。
const EN_SITE_COPY = {
  'xuliming.com': {
    name: 'Ming’s Daily', tagline: 'Step-by-step guides to building and shipping your own site.',
    source: 'Tutorials and examples are curated from the author’s own build notes.',
    update: 'Updated by topic when there is something to add; each page shows its last checked date.',
    disclaimer: 'Content is for reference only. Third-party details and prices follow their own pages.',
  },
  '2002cs.com': {
    name: 'cs Color Palette', tagline: 'Free online colour, palette and colour tools',
    source: 'Colour values come from public standards and the site’s traditional colour-name tables.',
    update: 'Tools and palettes improve with feedback; historical versions are not retained.',
  },
  'fangkelianmeng.com': {
    name: 'Visitor Toolbox', tagline: 'A static collection of browser tools with no login',
    source: 'Text tools run locally; IP lookups send the requested address to the API and its data providers.',
    update: 'Tools are added as needed and published directly after fixes.',
  },
  'img.fangkelianmeng.com': {
    name: 'Xiaoman Images', tagline: 'Browse and explore image assets by category',
    source: 'The image index comes from the site’s content API; copyright remains with the original authors.',
    update: 'Categories and the index refresh with upstream content.',
    disclaimer: 'Image titles, descriptions and copyright details come from third-party data. Verify the source and licence before use.',
  },
  'zangeng.com': {
    name: 'Xiaoman Notes', tagline: 'Essays, reading excerpts and short daily notes',
    source: 'All text is original or clearly attributed excerpts.',
    update: 'Published as inspiration strikes, with no fixed schedule.',
  },
  '585.ink': {
    name: 'Field Notes', tagline: 'One person’s complete hands-on walkthrough',
    source: 'Findings come from hands-on tests and public references, with the test environment stated.',
    update: 'Notes follow each hands-on project; outdated conclusions are marked.',
  },
  '20101115.com': {
    name: 'History Timeline', tagline: 'Chronology only, no commentary',
    source: 'Timelines use public historical sources and structured events from the central platform.',
    update: 'Entries are added as research is verified; revisions are noted inline.',
  },
  'coupon.zangeng.com': {
    name: 'Xiaoman Coupons', tagline: 'Coupon discovery, price comparison and claiming guides',
    source: 'Coupon data comes from third-party affiliate APIs; merchant pages remain authoritative.',
    update: 'Coupon data syncs hourly and expired offers are removed automatically.',
    disclaimer: 'Product titles, images, prices and offers are aggregated from third-party platforms. Verify all details on the official merchant page before buying.',
  },
  'xuyiheng.com': {
    name: 'Yiheng Notes', tagline: 'Everyday calculations, growth tracking and practical tools',
    source: 'Formulas and copy are maintained by this site; results are for everyday reference.',
    update: 'Updated from user feedback; major formula changes are noted on the About page.',
  },
};

function siteView(site, lang) {
  if (lang !== 'en' || !site) return site;
  return Object.assign({}, site, EN_SITE_COPY[site.domain] || {});
}

function enHref(href, lang) {
  const s = String(href || '');
  return lang === 'en' && s.charAt(0) === '/' ? '/en' + s : s;
}

// 英文页运行期配置必须与英文镜像同源：除站点文案外，兄弟站/相关站标签也一并英文化，
// 避免 CI 在 Build 之后重跑注入器时把 #site-shell-config 写回中文。
function configView(cfg, lang) {
  if (lang !== 'en' || !cfg) return cfg;
  const view = Object.assign({}, cfg);
  const copy = EN_SITE_COPY[cfg.domain];
  if (copy) { view.name = copy.name; view.tagline = copy.tagline; }
  view.sister = (cfg.sister || []).map((item) => {
    const m = String(item.url || '').match(/^https?:\/\/([^/]+)/i);
    const peer = m ? R.get(m[1]) : null;
    const en = peer ? siteView(peer, lang) : null;
    return en ? Object.assign({}, item, { label: en.name + ' · ' + en.domain }) : item;
  });
  view.related = (cfg.related || []).map((item) => {
    const peer = R.get(item.domain);
    const en = peer ? siteView(peer, lang) : null;
    return en ? Object.assign({}, item, { name: en.name, tagline: en.tagline }) : item;
  });
  return view;
}

function relatedView(item, lang) {
  if (lang !== 'en') return item;
  return Object.assign({}, item, siteView(R.get(item.domain), lang));
}

function sisterView(item, lang) {
  if (lang !== 'en') return item;
  const domain = String(item.url || '').match(/^https?:\/\/([^/]+)/i);
  const site = domain ? R.get(domain[1]) : null;
  if (!site) return item;
  const view = siteView(site, lang);
  return { url: item.url, label: view.name + ' · ' + view.domain };
}

function renderCss(refs) {
  return block('css', '<link rel="stylesheet" href="' + refs.css + '" data-site-shell="css">\n' +
    '<link rel="stylesheet" href="' + refs.ui + '" data-ui-baseline="css">\n' +
    '<link rel="stylesheet" href="' + refs.editorial + '" data-editorial-grid="css">');
}
// WO-368 / WO-375：tokens 落点单一判定。color-tool 把 tokens.css 放仓根，其余八站在 assets/css 下。
// hub 与错误页都不能只挂 site-shell.css + ui-baseline.css：ui-baseline 的 --space-* / --color-* /
// --tap-min 等变量只能由 tokens.css 提供，缺入口会使这些声明在计算期失效。
function tokensHref(site) {
  return site.key === 'color-tool' ? '/tokens.css' : '/assets/css/tokens.css';
}
function renderTokensCss(site) {
  return '<link rel="stylesheet" href="' + tokensHref(site) + '" data-site-tokens="css">';
}
function quickNavSrc() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'manifest.json'), 'utf8'));
    return m['/assets/js/quick-nav.min.js'] || m['/assets/js/quick-nav.js'] || '/assets/js/quick-nav.js';
  } catch (e) {
    return '/assets/js/quick-nav.js';
  }
}
function renderRuntime(cfg, refs, lang) {
  const json = JSON.stringify(cfg).replace(/</g, '\\u003c');
  const cfgTag = '<script id="site-shell-config" type="application/json">' + json + '</' + 'script>';
  // 小程序码配置与 Site Shell 同源，避免完整构建重生成 HTML 后丢失；英文页按 WO-140 不加载。
  // S2 v2.1：小程序码九站同一个，只留页脚常驻位；关掉话题活动位，避免同一码重复铺两张卡。
  const mpCfg = lang === 'en' ? '' :
    '<script>window.MpSlotConfig={site:' + JSON.stringify(cfg.mpSite) + ',autoTopic:false};</script>\n';
  // 网站转让入口脚本：全站加载，按管理端开关显示页脚按钮，点击弹出邮箱提示；无配置时零 UI。
  // 走裸路径（不带指纹），与 mp-slot 直连脚本一致；src 在 assets/js/ 由 site-sdk 分发。
  var domainSale = lang === 'en' ? '' :
    '<script src="/assets/js/domain-sale.js" data-domain-sale="js" defer></' + 'script>\n';
  // 全站快捷导航（Ctrl/⌘+K 搜索 + 最近浏览 + 收藏）：未触发零 UI，与站点壳同源分发。
  // manifest 模式站（xuyiheng-tools）必须引用指纹化 .min 产物，否则构建产物门禁判红。
  var quickNav = lang === 'en' ? '' :
    '<script src="' + quickNavSrc() + '" data-quick-nav="js" defer></' + 'script>\n';
  return block('runtime', cfgTag + '\n' + mpCfg +
    '<script src="' + refs.js + '" data-site-shell="js" defer></' + 'script>\n' + domainSale + quickNav);
}

function legacyNav(legacy, site, lang) {
  const fixed = [
    { label: i18n(lang, '首页', 'Home'), url: '/' },
    { label: i18n(lang, '关于', 'About'), url: site.about },
    { label: i18n(lang, '站点地图', 'Sitemap'), url: site.sitemap },
    { label: i18n(lang, '全部站点', 'All sites'), url: R.HUB_PATH },
  ];
  const seen = new Set(fixed.map(x => x.url));
  const out = fixed.slice();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(legacy || '')) && out.length < 8) {
    const href = (m[1].match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
    const label = stripTags(m[2]);
    if (!href || !label || label.length > 20) continue;
    if (/^(https?:|mailto:|javascript:|#)/i.test(href)) continue;
    if (/\.(xml|json|txt|pdf|png|jpe?g|svg)$/i.test(href)) continue;
    if (/beian|ICP备|备案/i.test(label)) continue;
    let url = href;
    if (url.charAt(0) !== '/') url = '/' + url.replace(/^\.\//, '');
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ label: label, url: url });
  }
  return out;
}

function legacyPromoHosts(legacy) {
  const re = /<(?:div|section)\b[^>]*\bdata-(?:ad|coupon|img|mp)-slot\s*=\s*["'][^"']*["'][^>]*>\s*<\/(?:div|section)>/gi;
  return (legacy || '').match(re) || [];
}

/** WO-194：从中文页 legacy 取「多数决」公安备案号，避免某个旧页面残留旧号被误当成权威值。 */
function majorityGongan(legacy) {
  const hits = String(legacy || '').match(/[\u4e00-\u9fa5]{0,2}公网安备\s*\d+\s*号/g) || [];
  const counts = new Map();
  hits.forEach((h) => {
    const norm = h.replace(/\s+/g, '');
    counts.set(norm, (counts.get(norm) || 0) + 1);
  });
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0] || ['', 0];
}

/** 配置源优先（一处启用全站生效），legacy 多数决为兼容旧页面的兜底；格式非法则零输出。 */
function resolveGongan(site, legacy) {
  // 配置源存在时它是唯一权威：空 record = 未启用，不得再从已注入过号码的旧页脚回潮。
  const candidate = R.hasGonganConfig()
    ? String(R.gonganFor(SITE_KEY)).replace(/\s+/g, '')
    : (String((site && site.gongan) || '').replace(/\s+/g, '') || majorityGongan(legacy)[0]);
  return /^[\u4e00-\u9fa5]{0,2}公网安备\d+号$/.test(candidate) ? candidate : '';
}

/* S2 v2 · 页脚线性图标：统一 16px / 1.5 stroke / currentColor，不引入字体图标或 emoji。 */
function footIcon(name) {
  const paths = {
    arrow: '<path d="M5 12h14M13 6l6 6-6 6"></path>',
    up: '<path d="M12 19V5M6 11l6-6 6 6"></path>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M4 7l8 6 8-6"></path>',
  };
  return '<svg class="ss-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" ' +
    'stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true">' + (paths[name] || paths.arrow) + '</svg>';
}

function renderFooter(site, cfg, legacy, lang) {
  site = siteView(site, lang);
  const about = enHref(site.about, lang), privacy = enHref(site.privacy, lang);
  const contact = enHref(site.contact, lang), terms = enHref(site.terms, lang);
  const icp = ((legacy || '').match(/[\u4e00-\u9fa5]{0,2}ICP备\d+号-\d+/) || [])[0] || site.icp;
  // WO-194 公安备案号：缺省（尚未申请到号码）不输出任何链接，不得写占位号
  const gongan = resolveGongan(site, legacy);
  const promo = legacyPromoHosts(legacy);

  // 高光时刻：相关站点改成文字条，每站前一枚该站品牌实心点（签名细节）。
  const related = cfg.related.map(s => {
    const view = relatedView(s, lang);
    const peer = R.get(view.domain);
    const dot = peer && /^#[0-9a-fA-F]{6}$/.test(peer.brand) ? peer.brand : 'var(--ss-brand)';
    return '<li><a href="' + esc(view.url) + '" target="_blank" rel="noopener">' +
      '<span class="ss-dot" style="--ss-dot:' + dot + '" aria-hidden="true"></span>' +
      '<strong>' + esc(view.name) + '</strong><em>' + esc(view.domain) + '</em></a></li>';
  }).join('\n        ');
  // S2 v2.1：原「站内导航 / 更多站点」两列与顶部主导航、底栏链接、接着逛互链重复，整块移除。
  // 被移除页脚项的页面仍由顶部导航 / 正文内链 / sitemap 覆盖，不做孤岛。

  const html =
    '<footer id="site-shell-footer" class="ss-footer" data-site-shell-footer="1" data-shell-version="' + R.SHELL_VERSION + '">\n' +
    '  <div class="ss-wrap">\n' +
    '    <div class="ss-head">\n' +
    '      <div class="ss-brand">\n' +
    '        <a class="ss-brand-link" href="' + (lang === 'en' ? '/en/' : '/') + '">' + esc(site.name) + '</a>\n' +
    '        <p class="ss-tagline">' + esc(site.tagline) + '</p>\n' +
    '        <p class="ss-contact">' + footIcon('mail') + '<a href="mailto:' + R.CONTACT_EMAIL + '">' + R.CONTACT_EMAIL + '</a></p>\n' +
    '      </div>\n' +
    '      <section class="ss-related" aria-label="' + esc(i18n(lang, '相关站点', 'Related sites')) + '">\n' +
    '        <div class="ss-related-head"><h2>' + esc(i18n(lang, '接着逛', 'Keep exploring')) + '</h2>' +
    '<a class="ss-all" href="' + R.HUB_PATH + '">' + esc(i18n(lang, '全部 ' + R.SITES.length + ' 个站点', 'All ' + R.SITES.length + ' sites')) + footIcon('arrow') + '</a></div>\n' +
    '        <ul>\n        ' + related + '\n        </ul>\n' +
    '      </section>\n' +
    '    </div>\n' +
    (promo.length ? '    <div class="ss-slots" data-shell-muted="1">' + promo.join('') + '</div>\n' : '') +
    '    <p class="ss-disclosure">' + esc(i18n(lang,
      '本站部分推荐为合作内容，点击后可能跳转第三方；付费投放已标注「广告」。',
      'Some recommendations on this site are partner content and may lead to third parties; paid placements are labelled “Ad”.')) + '</p>\n' +
    (site.disclaimer ? '    <p class="ss-disclaimer">' + esc(site.disclaimer) + '</p>\n' : '') +
    '    <div class="ss-bottom">\n' +
    '      <span>© ' + new Date().getFullYear() + ' ' + esc(site.name) + '</span>\n' +
    '      <nav aria-label="' + esc(i18n(lang, '页脚链接', 'Footer links')) + '">' +
    '<a href="' + esc(about) + '">' + esc(i18n(lang, '关于', 'About')) + '</a>' +
    '<a href="' + esc(privacy) + '">' + esc(i18n(lang, '隐私', 'Privacy')) + '</a>' +
    (site.contact ? '<a href="' + esc(contact) + '">' + esc(i18n(lang, '联系', 'Contact')) + '</a>' : '') +
    (site.terms ? '<a href="' + esc(terms) + '">' + esc(i18n(lang, '条款', 'Terms')) + '</a>' : '') +
    '<a href="' + esc(site.sitemap) + '">' + esc(i18n(lang, '站点地图', 'Sitemap')) + '</a>' +
    '<a href="' + R.ICP_URL + '" target="_blank" rel="noopener">' + esc(icp) + '</a>' +
    (gongan ? '<a href="' + R.GONGAN_URL + gongan.replace(/\D/g, '') + '" target="_blank" rel="noopener noreferrer">' + esc(gongan) + '</a>' : '') +
    // v2.2.1：页脚不再放「回到顶部」文字链——与 site-shell.js 运行时注入的统一悬浮按钮 #site-shell-top
    // 在页面底部叠显（owner 2026-12-25 拍板去重，SITE-SHELL-SPEC §三），回顶由悬浮按钮单通道提供。
    '</nav>\n' +
    '    </div>\n' +
    '  </div>\n' +
    '</footer>';
  return block('footer', html);
}

function aboutIcon(name) {
  var paths = {
    target: '<circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="12" r="2"></circle>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"></path><path d="M6.3 9A7 7 0 0 1 18 7M17.7 15A7 7 0 0 1 6 17"></path>',
    book: '<path d="M4 5h6a2 2 0 0 1 2 2v12a2 2 0 0 0-2-2H4zM20 5h-6a2 2 0 0 0-2 2v12a2 2 0 0 1 2-2h6z"></path>',
    shield: '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6z"></path>',
    alert: '<path d="M12 4l9 16H3z"></path><path d="M12 10v4M12 17h.01"></path>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><path d="M4 7l8 6 8-6"></path>'
  };
  return '<svg class="ss-ico" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[name] || paths.target) + '</svg>';
}

/**
 * 关于页「站点信息」卡（S3 · 六段式信息卡 v2）
 * 六字段固定：站点定位 / 内容与更新 / 数据来源 / 隐私与 Cookie / 免责声明 / 联系方式。
 * v2 改为「标题区 + 图标双栏网格 + 联系 CTA」的现代卡片布局，替代原纯定义列表，
 * 提升可读性与视觉层次；中英文结构一致，仅文案语言不同。卡片内容取自注册表单源。
 */
function renderAbout(site, lang) {
  site = siteView(site, lang);
  const isEn = lang === 'en';
  const rows = [
    { ico: 'target', zh: '站点定位', en: 'What this site is', val: site.tagline },
    { ico: 'refresh', zh: '内容与更新', en: 'Content & updates', val: site.update },
    { ico: 'book', zh: '数据来源', en: 'Data sources', val: site.source },
    { ico: 'shield', zh: '隐私与 Cookie', en: 'Privacy & cookies',
      val: site.key === 'visitor'
        ? (isEn
          ? 'No account is required and the tool does not build a lookup history. Theme and favourites use local storage; IP results use page memory, session storage and short-lived server-side caching. Anonymous analytics measure traffic.'
          : '本站不要求注册、不建立查询历史；主题与收藏偏好使用本地存储，IP 结果使用页面内存、会话存储和服务端短期缓存，统计用于了解访问量。')
        : (isEn
          ? 'No account required. Only local storage is used for theme and favourites; anonymous analytics measure traffic.'
          : '本站不要求注册、不收集账号信息；仅使用本地存储保存主题与收藏偏好，统计用于了解访问量。') },
    { ico: 'alert', zh: '免责声明', en: 'Disclaimer',
      val: site.disclaimer || (isEn
        ? 'Content is for reference only. Third-party data and prices are subject to the source page.'
        : '内容仅供参考，第三方信息与价格以对方页面为准；因使用本站内容产生的决策请自行判断。') },
    { ico: 'mail', zh: '联系方式', en: 'Contact', val: R.CONTACT_EMAIL, isMail: true },
  ];
  const items = rows.map(r =>
    '<div class="ss-about-row">' +
      '<dt><span class="ss-about-ico" aria-hidden="true">' + aboutIcon(r.ico) + '</span>' +
      esc(isEn ? r.en : r.zh) + '</dt>' +
      '<dd>' + (r.isMail
        ? '<a href="mailto:' + R.CONTACT_EMAIL + '">' + R.CONTACT_EMAIL + '</a>'
        : esc(r.val)) + '</dd>' +
    '</div>').join('\n        ');
  const html =
    '<section class="ss-about" id="site-shell-about" data-site-shell-about="1">\n' +
    '  <header class="ss-about-head">\n' +
    '    <span class="ss-about-badge" aria-hidden="true">i</span>\n' +
    '    <div class="ss-about-titles">\n' +
    '      <h2>' + esc(isEn ? 'About this site' : '关于本站') + '</h2>\n' +
    '      <p class="ss-about-sub">' + esc(site.name) + ' · ' + esc(site.tagline) + '</p>\n' +
    '    </div>\n' +
    '  </header>\n' +
    '  <dl class="ss-about-grid">\n        ' + items + '\n      </dl>\n' +
    '  <div class="ss-about-contact">\n' +
    '    <span class="ss-about-contact-text">' + esc(isEn ? 'Feedback or partnership?' : '有合作或反馈？') + '</span>\n' +
    '    <a class="ss-about-mail" href="mailto:' + R.CONTACT_EMAIL + '">' + R.CONTACT_EMAIL + '</a>\n' +
    '  </div>\n' +
    '  <p class="ss-about-links">' +
    '<a href="' + esc(enHref(site.privacy, lang)) + '">' + esc(isEn ? 'Privacy' : '隐私') + '</a> · ' +
    (site.contact ? '<a href="' + esc(enHref(site.contact, lang)) + '">' + esc(isEn ? 'Contact' : '联系') + '</a> · ' : '') +
    (site.terms ? '<a href="' + esc(enHref(site.terms, lang)) + '">' + esc(isEn ? 'Terms' : '条款') + '</a> · ' : '') +
    '<a href="' + esc(site.sitemap) + '">' + esc(isEn ? 'Sitemap' : '站点地图') + '</a> · ' +
    '<a href="' + R.HUB_PATH + '">' + esc(isEn ? 'All sites' : '全部站点') + '</a></p>\n' +
    '</section>';
  return block('about', html);
}

function renderHubAlternates(site, hasEnHub) {
  // aiWeb 的 hreflang 门禁覆盖 sites.html；中文独有页不得谎报英文版。
  if (!hasEnHub && site.key !== 'aiWeb') return '';
  const canonical = 'https://' + site.domain + R.HUB_PATH;
  const enUrl = 'https://' + site.domain + '/en' + R.HUB_PATH;
  const links = [
    ['zh-CN', canonical],
    hasEnHub ? ['en', enUrl] : null,
    ['x-default', hasEnHub ? enUrl : canonical],
  ].filter(Boolean);
  return links.map(([lang, href]) =>
    '<link rel="alternate" hreflang="' + lang + '" href="' + href + '">').join('\n');
}

// 站群页重建时保留既有物料运行期脚本（含指纹与 slot-loader），缺省才补独立 mp-slot。
function renderHubMpRuntime(existingHub) {
  const hit = String(existingHub || '').match(/<script\b[^>]*\bsrc=["'][^"']*(?:\/|^)(?:mp-slot|slot-loader)(?:\.[A-Za-z0-9_-]+)?\.js(?:[?#][^"']*)?["'][^>]*>\s*<\/script>/i);
  return hit ? hit[0] : '<script src="/assets/js/mp-slot.js" defer></script>';
}

function renderHub(site, cfg, refs, hasEnHub, existingHub) {
  const themeBoot = PARTIALS.renderThemeBoot({ legacy: THEME_LEGACY[site.key] || [] });
  const navSeamless = NAVIGATION.renderNavSeamless({ site: site.key });
  const canonical = 'https://' + site.domain + R.HUB_PATH;
  const alternates = renderHubAlternates(site, hasEnHub);
  const mpRuntime = renderHubMpRuntime(existingHub);
  const cards = R.SITES.map(s => {
    const isSelf = s.key === site.key;
    const url = isSelf ? '/' : 'https://' + s.domain + '/?src=hub';
    return '      <li class="ss-hub-card' + (isSelf ? ' is-self' : '') + '">' +
      '<a href="' + url + '"' + (isSelf ? '' : ' target="_blank" rel="noopener"') + '>' +
      '<span class="ss-hub-dot" style="--ss-card-brand:' + esc(s.brand) + '"></span>' +
      '<strong>' + esc(s.name) + '</strong><em>' + esc(s.domain) + '</em>' +
      '<span class="ss-hub-desc">' + esc(s.tagline) + '</span>' +
      (isSelf ? '<b>当前站点</b>' : '') + '</a></li>';
  }).join('\n');
  return '<!doctype html>\n<html lang="zh-CN" data-theme-default="light">\n<head>\n' +
    '<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n' +
    themeBoot + '\n' +
    '<title>全部站点 · 站群导航与全部跨站入口一览</title>\n' +
    '<meta name="description" content="九站站群导航页面：按内容类型与工具分类聚合展示同一作者维护的全部网站入口，涵盖年表、笔记、优惠券、调色盘、美图、商户、博客与工具站，可快速跳转到各站点首页与主要功能页。">\n' +
    '<link rel="canonical" href="' + canonical + '">' + (alternates ? '\n' + alternates : '') + '\n' +
    renderTokensCss(site) + '\n' +
    renderCss(refs) + '\n' + navSeamless + '\n' +
    '</head>\n<body class="ss-hub" data-site-shell-hub="1">\n' +
    '<main class="ss-hub-main">\n  <header class="ss-hub-head">' +
    '<a class="ss-hub-back" href="/">← 返回 ' + esc(site.name) + '</a>' +
    '<h1>全部站点</h1><p>同一作者维护的 ' + R.SITES.length + ' 个站点，按内容类型浏览。</p></header>\n' +
    '  <ul class="ss-hub-grid">\n' + cards + '\n  </ul>\n' +
    '  <p class="ss-hub-foot">© ' + new Date().getFullYear() + ' ' + esc(site.name) +
    ' · <a href="' + esc(site.about) + '">关于</a> · <a href="' + esc(site.sitemap) + '">站点地图</a></p>\n' +
    '</main>\n' + renderRuntime(cfg, refs, 'zh') + '\n' + mpRuntime + '\n</body>\n</html>\n';
}

function replaceOrInsert(html, kind, body, anchorRe) {
  const re = mkRe(kind);
  if (re.test(html)) return html.replace(re, () => body);
  return html.replace(anchorRe, m => body + '\n' + m);
}

/** WO-194：版本一致时只做公安备案链接的定点增删，避免整块重渲染导致二次解析叠加链接。 */
function patchGonganLink(html, shellBlock, gongan) {
  const linkRe = /<a\s+href="[^"]*beian\.gov\.cn[^"]*"[^>]*>[\s\S]*?<\/a>/gi;
  let out = shellBlock.replace(linkRe, '');
  if (gongan) {
    const anchor = '<a href="' + R.GONGAN_URL + gongan.replace(/\D/g, '') +
      '" target="_blank" rel="noopener noreferrer">' + esc(gongan) + '</a>';
    const icpRe = /(<a\s+href="[^"]*beian\.miit\.gov\.cn[^"]*"[^>]*>[\s\S]*?<\/a>)/i;
    if (icpRe.test(out)) out = out.replace(icpRe, (m) => m + anchor);
    else out = out.replace(/<a href="#top"/i, anchor + '<a href="#top"');
  }
  return html.replace(shellBlock, () => out);
}

function injectFooter(html, site, cfg, lang) {
  const chromeRe = /<!--\s*CHROME:FOOTER:START\s*-->[\s\S]*?<!--\s*CHROME:FOOTER:END\s*-->/i;
  if (chromeRe.test(html)) {
    return html.replace(chromeRe, m =>
      '<!-- CHROME:FOOTER:START -->\n' + renderFooter(site, cfg, m, lang) + '\n<!-- CHROME:FOOTER:END -->');
  }
  const shellRe = mkRe('footer');
  if (shellRe.test(html)) {
    const legacy = html.match(shellRe)[0];
    // 已注入且版本一致 → 原样保留，保证重复执行逐字节幂等（否则二次解析会把新链接再叠加一遍）
    if (legacy.indexOf('data-shell-version="' + R.SHELL_VERSION + '"') !== -1) {
      const gongan = resolveGongan(site, legacy);
      const expected = gongan ? R.GONGAN_URL + gongan.replace(/\D/g, '') : '';
      const actual = (legacy.match(/href="([^"]*beian\.gov\.cn[^"]*)"/i) || [])[1] || '';
      // WO-487：站点信任页配置变化也要刷新页脚，仅靠 SHELL_VERSION 会在不升版时
      // 把新的隐私 / 联系 / 条款入口挡在旧产物里；其他站点无这些字段则保持原样。
      const trustCurrent = legacy.includes('href="' + esc(enHref(site.privacy, lang)) + '"')
        && (!site.contact || legacy.includes('href="' + esc(enHref(site.contact, lang)) + '"'))
        && (!site.terms || legacy.includes('href="' + esc(enHref(site.terms, lang)) + '"'));
      if (expected === actual && trustCurrent) return html;
      if (expected !== actual) return patchGonganLink(html, legacy, gongan);
      return html.replace(shellRe, () => renderFooter(site, cfg, legacy, lang));
    }
    return html.replace(shellRe, () => renderFooter(site, cfg, legacy, lang));
  }
  const footerRe = /<footer\b[^>]*>[\s\S]*?<\/footer>/gi;
  let last = null, m;
  while ((m = footerRe.exec(html))) last = m;
  if (last) {
    const legacy = last[0];
    return html.slice(0, last.index) + renderFooter(site, cfg, legacy, lang) + html.slice(last.index + legacy.length);
  }
  return html.replace(/<\/body>/i, mm => renderFooter(site, cfg, '', lang) + '\n' + mm);
}

function injectAbout(html, site, lang) {
  const body = renderAbout(site, lang);
  if (mkRe('about').test(html)) return html.replace(mkRe('about'), () => body);
  if (/<\/main>/i.test(html)) return html.replace(/<\/main>/i, mm => body + '\n' + mm);
  if (mkRe('footer').test(html)) return html.replace(mkRe('footer'), mm => body + '\n' + mm);
  return html.replace(/<\/body>/i, mm => body + '\n' + mm);
}

function normalizeViewport(html) {
  const tag = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">';
  const re = /<meta\b[^>]*\bname\s*=\s*["']viewport["'][^>]*>/i;
  if (re.test(html)) return html.replace(re, tag);
  if (/<meta\b[^>]*charset[^>]*>/i.test(html)) return html.replace(/<meta\b[^>]*charset[^>]*>/i, m => m + '\n' + tag);
  return html.replace(/<head[^>]*>/i, m => m + '\n' + tag);
}

function renderErrorPage(site, cfg, refs, status, sourceDigest) {
  const copy = status === 404
    ? ['页面不存在', '您访问的页面不存在或已迁移，请返回首页继续浏览。']
    : ['服务暂时不可用', '服务暂时无法完成请求，请稍后重试或返回首页。'];
  const tokens = tokensHref(site);
  // 错误页此前漏 nav-seamless:v1（check:nav-seamless 的 1 页缺口）：与站群页同源注入
  const navSeamless = NAVIGATION.renderNavSeamless({ site: site.key });
  return '<!doctype html>\n<html lang="zh-CN" data-theme-default="light">\n<head>\n' +
    '<meta charset="utf-8">\n' + normalizeViewport('<head>\n</head>').replace(/<\/?head>/g, '') + '\n' +
    PARTIALS.renderThemeBoot({ legacy: THEME_LEGACY[site.key] || [] }) + '\n' +
    '<title>' + status + ' · ' + esc(copy[0]) + ' | ' + esc(site.name) + '</title>\n' +
    '<meta name="robots" content="noindex,follow">\n' +
    '<meta name="description" content="' + esc(copy[1]) + '">\n' +
    (sourceDigest ? '<meta name="xuyiheng-source-digest" content="' + esc(sourceDigest) + '">\n' : '') +
    '<link rel="stylesheet" href="' + tokens + '">\n' + renderCss(refs) + '\n' + navSeamless + '\n</head>\n<body data-page="' + status + '">\n' +
    '<main id="main" class="section"><div class="container">\n' +
    '<h1>' + status + ' · ' + esc(copy[0]) + '</h1>\n<p>' + esc(copy[1]) + '</p>\n' +
    '<p><a class="btn" href="/">返回首页</a> <a class="btn btn-ghost" href="' + esc(site.sitemap) + '">查看站点地图</a></p>\n' +
    '</div></main>\n' + renderRuntime(cfg, refs, 'zh') + '\n</body>\n</html>\n';
}

function ensureErrorPage(site, cfg, refs, status) {
  const file = path.join(ROOT, status + '.html');
  // 404 必须覆盖 prerender 的完整业务页，避免错误页加载 tracker / 广告 / 工具内核。
  // 50x 仍只在缺失时生成，保留合法的手写覆盖。
  let sourceDigest = '';
  if (status === 404 && fs.existsSync(file)) {
    const current = fs.readFileSync(file, 'utf8');
    const match = current.match(/name=["']xuyiheng-source-digest["'][^>]*content=["']([^"']+)["']/i);
    if (match) sourceDigest = match[1];
  }
  const shouldWrite = !CHECK && !DRY && (status === 404 || !fs.existsSync(file));
  if (shouldWrite) fs.writeFileSync(file, renderErrorPage(site, cfg, refs, status, sourceDigest), 'utf8');
  return file;
}

function injectHtml(html, ctx) {
  let out = normalizeViewport(html);
  // WO-140：英文页不加载小程序码物料位，清掉完整构建从中文页带过来的直连脚本与配置。
  if (ctx.lang === 'en') {
    out = out.replace(/<script>\s*window\.MpSlotConfig[\s\S]*?<\/script>/gi, '');
    out = out.replace(/<script\b[^>]*\bsrc=["'][^"']*(?:\/|^)mp-slot(?:\.[A-Za-z0-9_-]+)?\.js(?:[?#][^"']*)?["'][^>]*>\s*<\/script>/gi, '');
  }
  if (ctx.isError) out = out.replace(/<body(\s[^>]*)?>/i, tag => /data-site-shell-error=/.test(tag) ? tag : tag.replace(/>$/, ' data-site-shell-error="1">'));
  // 第三轮 unslop：编辑式栅格以 body 级 opt-in 生效，内容顺序与业务标记不变。
  out = out.replace(/<body(\s[^>]*)?>/i, (tag) => /data-editorial=/.test(tag) ? tag : tag.replace(/>$/, ' data-editorial="1">'));
  // 无图标声明的页面让浏览器默认请求 /favicon.ico，线上会报 404；补一个内联图标兜底。
  if (!/<link\b[^>]*\brel=["']?(?:shortcut )?icon["']?/i.test(out)) {
    out = out.replace(/<\/head>/i,
      '<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 32 32\'%3E%3Crect width=\'32\' height=\'32\' rx=\'8\' fill=\'%232457d6\'/%3E%3Ccircle cx=\'16\' cy=\'16\' r=\'6\' fill=\'%23fff\'/%3E%3C/svg%3E">\n</head>');
  }
  out = replaceOrInsert(out, 'css', renderCss(ctx.refs), /<\/head>/i);
  const cfg = configView(ctx.cfg, ctx.lang);
  out = replaceOrInsert(out, 'runtime', renderRuntime(cfg, ctx.refs, ctx.lang), /<\/body>/i);
  if (!ctx.isHub && !ctx.isError) {
    out = injectFooter(out, ctx.site, cfg, ctx.lang);
    if (ctx.isAbout) out = injectAbout(out, ctx.site, ctx.lang);
  }
  return out;
}

function sitemapLoc(entry) {
  const match = /<loc>\s*([^<]+?)\s*<\/loc>/i.exec(entry);
  return match ? match[1].replace(/&amp;/g, '&') : '';
}

function ensureSitemapLastmod(entry, value) {
  const re = /<lastmod\b[^>]*>[\s\S]*?<\/lastmod>/i;
  const match = re.exec(entry);
  if (match && /^\s*\d{4}-\d{2}-\d{2}/.test(match[0].replace(/<[^>]+>/g, ''))) return entry;
  if (match) return entry.replace(re, '<lastmod>' + value + '</lastmod>');
  return entry.replace(/(<loc>\s*[^<]+?\s*<\/loc>)/i, '$1\n    <lastmod>' + value + '</lastmod>');
}

function injectSitemap(site) {
  if (!fs.existsSync(SITEMAP_FILE)) return false;
  const raw = fs.readFileSync(SITEMAP_FILE, 'utf8');
  if (!/<\/urlset>/i.test(raw)) return false;
  const target = 'https://' + site.domain + R.HUB_PATH;
  const fallbackDate = fs.existsSync(HUB_FILE)
    ? fs.statSync(HUB_FILE).mtime.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  // 先展开旧标记块，再按 loc 全局去重，避免 SITE-SHELL 追加造成重复 URL。
  let out = raw.replace(/<!-- SITE-SHELL:SITEMAP:START -->[\s\S]*?<!-- SITE-SHELL:SITEMAP:END -->/gi,
    match => match.replace(M.sitemap[0], '').replace(M.sitemap[1], ''));
  const seen = new Set();
  let hubEntry = '';
  out = out.replace(/<url\b[\s\S]*?<\/url>/gi, (entry) => {
    const loc = sitemapLoc(entry);
    if (!loc) return entry;
    if (loc === target) {
      if (hubEntry) return '';
      hubEntry = ensureSitemapLastmod(entry, fallbackDate);
      return '';
    }
    if (seen.has(loc)) return '';
    seen.add(loc);
    return entry;
  });
  if (!hubEntry) {
    hubEntry = '<url><loc>' + target + '</loc><lastmod>' + fallbackDate
      + '</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>';
  }
  out = out.replace(/<\/urlset>/i, block('sitemap', hubEntry) + '\n</urlset>');
  if (out === raw) return false;
  if (!DRY) fs.writeFileSync(SITEMAP_FILE, out, 'utf8');
  return true;
}

function main() {
  if (!SITE) { console.error('✗ 未知站点：' + SITE_KEY); process.exit(2); }
  if (!PARTIALS || !NAVIGATION) {
    console.error('✗ 缺少 static-build-kit 共享主题/导航模块，请检出 packages 单源仓后重试');
    process.exit(2);
  }
  const cfg = R.configFor(SITE.key);
  const missing = [CSS_FILE, UI_CSS_FILE, EDITORIAL_CSS_FILE, JS_FILE].filter(f => !fs.existsSync(f));
  if (missing.length) {
    console.error('✗ 缺少共享资源：' + missing.map(f => path.relative(ROOT, f)).join(', ') + '（先跑 sync-shell.js）');
    process.exit(2);
  }
  const refs = { css: fingerprintAsset(CSS_FILE), ui: fingerprintAsset(UI_CSS_FILE), editorial: fingerprintAsset(EDITORIAL_CSS_FILE), js: fingerprintAsset(JS_FILE) };
  const errorFiles = [
      ensureErrorPage(SITE, cfg, refs, 404),
      ensureErrorPage(SITE, cfg, refs, 500),
    ];
  const files = htmlFiles(ROOT);
  const problems = [];
  let changed = 0, skipped = 0;

  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const raw = fs.readFileSync(file, 'utf8');
    if (!isFullDocument(raw)) { skipped++; continue; }
    const ctx = {
      site: SITE, cfg: cfg, refs, lang: langOf(raw),
      isHub: isHubPage(rel), isAbout: isAboutPage(rel), isError: /^(?:404|500)\.html$/.test(rel),
    };

    if (CHECK) {
      const need = ctx.isHub || ctx.isError ? ['css', 'runtime'] : ['css', 'runtime', 'footer'];
      if (!ctx.isHub && !ctx.isError && ctx.isAbout) need.push('about');
      need.forEach(k => { if (!mkRe(k).test(raw)) problems.push(rel + ' 缺 ' + k + ' 标记块'); });
      const cssHits = raw.split(M.css[0]).length - 1;
      if (cssHits > 1) problems.push(rel + ' CSS 标记重复');
      if (!/name=["']viewport["'][^>]*viewport-fit=cover/i.test(raw)) problems.push(rel + ' viewport 缺 viewport-fit=cover');
      if (!raw.includes('data-ui-baseline="css"')) problems.push(rel + ' 缺共享 UI 基线');
      if (!raw.includes('data-editorial-grid="css"')) problems.push(rel + ' 缺共享编辑式栅格');
      continue;
    }

    const out = injectHtml(raw, ctx);
    if (out !== raw) {
      changed++;
      if (VERBOSE) console.log('  [inject] ' + rel + (ctx.isAbout ? ' (about)' : '') + (ctx.isHub ? ' (hub)' : ''));
      if (!DRY) fs.writeFileSync(file, out, 'utf8');
    }
  }

  if (CHECK) {
    if (!fs.existsSync(HUB_FILE)) problems.push('缺站群页 sites.html');
    if (errorFiles.some(file => !fs.existsSync(file))) problems.push('缺共享 404/500 品牌错误页');
    if (fs.existsSync(SITEMAP_FILE)) {
      const sm = fs.readFileSync(SITEMAP_FILE, 'utf8');
      // sitemapindex / 非 urlset 结构不写入，也不视为违规
      if (sm.indexOf('/urlset') !== -1) {
        if (!mkRe('sitemap').test(sm)) problems.push('sitemap.xml 缺 SITE-SHELL:SITEMAP 条目');
        const entries = sm.match(/<url\b[\s\S]*?<\/url>/gi) || [];
        const locs = entries.map(sitemapLoc).filter(Boolean);
        if (new Set(locs).size !== locs.length) problems.push('sitemap.xml 存在重复 loc');
        const target = 'https://' + SITE.domain + R.HUB_PATH;
        const hub = entries.filter(entry => sitemapLoc(entry) === target);
        if (hub.length !== 1) problems.push('sitemap.xml /sites.html 必须恰好 1 条');
        else if (!/<lastmod\b[^>]*>\d{4}-\d{2}-\d{2}/i.test(hub[0])) problems.push('sitemap.xml /sites.html 缺有效 lastmod');
      }
    }
    if (problems.length) {
      console.error('✗ [' + SITE_KEY + '] 展示层注入自检失败（' + problems.length + ' 项）：');
      problems.slice(0, 20).forEach(p => console.error('   - ' + p));
      if (problems.length > 20) console.error('   - … 其余 ' + (problems.length - 20) + ' 项');
      process.exit(1);
    }
    console.log('✓ [' + SITE_KEY + '] ' + (files.length - skipped) + ' 页通过展示层规范自检（registry v' + R.SHELL_VERSION + '）');
    return;
  }

  const existingHub = fs.existsSync(HUB_FILE) ? fs.readFileSync(HUB_FILE, 'utf8') : '';
  const hubHtml = renderHub(SITE, cfg, refs, fs.existsSync(path.join(ROOT, 'en', 'sites.html')), existingHub);
  const hubChanged = existingHub !== hubHtml;
  if (hubChanged && !DRY) fs.writeFileSync(HUB_FILE, hubHtml, 'utf8');
  const smChanged = DRY ? false : injectSitemap(SITE);

  console.log('[' + (DRY ? 'dry' : 'done') + '] ' + SITE_KEY +
    ' · HTML ' + (files.length - skipped) + ' 页（改写 ' + changed + '）· 跳过非完整文档 ' + skipped +
    ' · sites.html ' + (hubChanged ? '写入' : '未变') + ' · sitemap ' + (smChanged ? '写入' : '未变') +
    ' · 资源版本 ' + hashOf([CSS_FILE, UI_CSS_FILE, JS_FILE]));
}

if (require.main === module) main();
module.exports = { run: main, renderRuntime, renderHub, renderErrorPage, normalizeViewport };
