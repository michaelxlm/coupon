'use strict';

/* WO-367：由构建期券快照生成无 JS 可用的搜索结果页与 Nginx 查询映射。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = require('@xuyiheng/static-build-kit/shared-partials');
const { COUPON_SITE } = require('./site-config');

const ROOT = path.resolve(__dirname, '..');
const MAX_TERMS = 400;
const MAX_RESULTS = 40;

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function normalize(value) {
  return String(value || '').normalize('NFKC').trim().toLowerCase();
}

function searchableText(card) {
  return [ card.title, card.category, card.keywords ].map(normalize).join(' ');
}

function termsOf(cards) {
  const counts = new Map();
  for (const card of cards) {
    const text = searchableText(card);
    const terms = new Set();
    for (const match of text.matchAll(/[\u3400-\u9fff]{2}|[a-z0-9][a-z0-9_-]{1,}/g)) {
      const word = match[0];
      terms.add(word);
      if (/[\u3400-\u9fff]/.test(word) && word.length > 2) {
        for (let i = 0; i + 2 < word.length; i++) terms.add(word.slice(i, i + 2));
      }
    }
    for (const term of terms) counts.set(term, (counts.get(term) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TERMS).map(entry => entry[0]);
}

function rankCards(cards, term) {
  return cards.map((card, index) => {
    const title = normalize(card.title);
    const score = title === term ? 100 : (title.includes(term) ? 20 : 1);
    return { card, index, score };
  }).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, MAX_RESULTS).map(x => x.card);
}

function fileName(term) {
  return crypto.createHash('sha256').update(term).digest('hex').slice(0, 16) + '.html';
}

function renderPage({ term, cards, renderCard, empty = false, unavailable = false, shell = false }) {
  const title = empty ? '优惠券搜索 | 小满券仓' : `${term}优惠券 - 实时搜索结果 | 小满券仓`;
  const description = empty ? '输入商品关键词，搜索小满券仓正在展示的优惠券。' : `查找${term}相关优惠券，展示真实商品与优惠信息，下单前请核对商家活动页。`;
  const canonical = 'https://coupon.zangeng.com/search' + (term ? '?s=' + encodeURIComponent(term) : '');
  const message = unavailable
    ? '搜索服务暂不可用，请稍后重试，或先浏览全部好物。'
    : '暂无相关券，请更换关键词或浏览全部好物。';
  // 动态检索由 /assets/js/search-page.js 接管（接中台券分页接口，支持任意词）。
  // 壳页（shell）：结果容器留空，关键词与结果均由 JS 按 URL 的 ?s= 实时填充。
  // 兜底内容（构建期结果）渲染在同一个容器里，供无 JS / 接口不可用时展示。
  const body = shell
    ? `<p class="section-desc" role="status" id="searchStatus">正在搜索…</p>
      <div class="cp-grid" id="searchResults">${cards.map(renderCard).join('\n')}</div>
      <div id="searchMore" hidden><button type="button" id="searchMoreBtn" class="btn btn-ghost">加载更多</button></div>
      <p class="section-desc">未找到想要的商品？<a href="/browse.html">换个关键词再试，或浏览全部好物</a>。</p>`
    : empty
      ? `<p class="section-desc" role="status" id="searchStatus">${message}</p><p><a class="btn btn-ghost" href="/browse.html">浏览全部好物</a></p>`
      : `<p class="section-desc" role="status" id="searchStatus">正在搜索「${esc(term)}」…</p>
      <div class="cp-grid" id="searchResults">${cards.map(renderCard).join('\n')}</div>
      <div id="searchMore" hidden><button type="button" id="searchMoreBtn" class="btn btn-ghost">加载更多</button></div>
      <p class="section-desc">未找到想要的商品？<a href="/search">换个关键词再试</a>。</p>`;
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light" data-theme-default="light">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="noindex,follow">
  <link rel="canonical" href="${esc(canonical)}">
  <link rel="icon" href="/assets/img/favicon.svg">
  ${P.renderThemeBoot({ legacy: [ '__theme' ] })}
  <link rel="stylesheet" href="/assets/css/tokens.Ua5KUbPBrP.css">
  <link rel="stylesheet" href="/assets/css/main.BFYvV4bfIS.css">
  <link rel="stylesheet" href="/assets/css/coupon.8UYm3fsCL1.css">
</head>
<body data-page="search">
  <a class="skip-link" href="#main">跳到主内容</a>
  ${P.renderHeader(COUPON_SITE, {}, {}, { navAriaCurrent: false })}
  <main id="main" class="section">
    <div class="container">
      <h1 id="searchTitle">${empty || shell ? '优惠券搜索' : esc(term) + '优惠券'}</h1>
      <form class="cp-search" role="search" action="/search" method="get" style="margin:16px 0 24px;max-width:640px">
        <input type="search" name="s" value="${esc(term)}" placeholder="搜索商品关键词" aria-label="搜索优惠券" required>
        <button type="submit">搜索</button>
      </form>
      ${body}
    </div>
  </main>
  ${P.renderFooter(COUPON_SITE, {}, { contactTitle: '联系', showSocial: false, showFooterLinks: false, footerAdSlot: 'footer' })}
  <script src="/assets/js/app.js"></script>
  <script src="/assets/js/coupon-amount.js"></script>
  <script src="/assets/js/coupon-quality.js"></script>
  <script src="/assets/js/search-page.js" defer></script>
</body>
</html>
`;
}

/**
 * 生成站内搜索的**动态壳页**。
 *
 * 2026-12-07 审计 P1-07 改造：旧形态是「构建期静态词表（400 词）+ http 上下文 map」，
 * 线上 map 的 include 从未下发 → 变量恒空 → 恒 418 → 恒空态页，任意长尾词必然 0 结果。
 * 新形态：只产出一个壳页 /search/_shell.html，由 /assets/js/search-page.js 读 ?s=
 * 调中台券分页接口做任意词动态检索；nginx 的 `location = /search` 一律 rewrite 到该壳页。
 *
 * 壳页保留「构建期结果」作为无 JS / 接口不可用时的兜底内容（渲染在 #searchResults 里，
 * 由 JS 接管后覆盖），因此仍需索引快照里的券卡。
 */
function buildSearchPages(snapshot, options = {}) {
  const root = options.root || ROOT;
  const outDir = path.join(root, 'search');
  const cards = [];
  const seen = new Set();
  const pools = [ snapshot.browse, snapshot.featured, snapshot.drops, ...Object.values(snapshot.rank || {}) ];
  for (const pool of pools) {
    for (const card of (Array.isArray(pool) ? pool : [])) {
      const key = String(card.tao_id || card._id || card.title || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      cards.push(card);
    }
  }
  const renderCard = options.renderCard || (card => `<a class="cp-card" href="${esc(card.clickURL || card.couponUrl || card.item_url || '#')}" rel="sponsored noopener" target="_blank">${esc(card.title || '优惠券')}</a>`);
  fs.mkdirSync(outDir, { recursive: true });
  // 清理旧形态残留：按词预生成的哈希页（16 位 hex）与 http 上下文 map 都不再需要。
  // 不清理会让 /search/<hash>.html 继续可访问，且 nginx-map.conf 里的死映射误导后续维护。
  let removed = 0;
  for (const name of fs.readdirSync(outDir)) {
    if (/^[a-f0-9]{16}\.html$/.test(name) || name === 'nginx-map.conf' || name === '_empty.html') {
      fs.unlinkSync(path.join(outDir, name));
      removed++;
    }
  }
  // 壳页：结果容器留空，检索结果由 JS 运行时填充；
  // 关键词从 URL 的 ?s= 读取，故壳页本身不含关键词。
  fs.writeFileSync(path.join(outDir, '_shell.html'), renderPage({ term: '', cards: [], renderCard, shell: true }));
  fs.writeFileSync(path.join(outDir, '_error.html'), renderPage({ term: '', cards: [], renderCard, empty: true, unavailable: true }));
  return { shell: '_shell.html', cards: cards.length, removed };
}

function main() {
  const snapshotPath = path.join(ROOT, 'data', 'coupon-snapshot.json');
  if (!fs.existsSync(snapshotPath)) throw new Error('缺少 data/coupon-snapshot.json，请先运行主构建');
  const result = buildSearchPages(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')));
  console.log('[build-search] 已生成动态检索壳页 search/' + result.shell + '，索引 ' + result.cards + ' 张券'
    + (result.removed ? '，清理旧静态词页 ' + result.removed + ' 个' : ''));
}

if (require.main === module) {
  try { main(); } catch (err) { console.error('[build-search]', err.message); process.exitCode = 1; }
}

module.exports = { buildSearchPages, normalize, termsOf, rankCards, renderPage, MAX_RESULTS };
