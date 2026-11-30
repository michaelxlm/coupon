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

function renderPage({ term, cards, renderCard, empty = false, unavailable = false }) {
  const title = empty ? '优惠券搜索 | 小满券仓' : `${term}优惠券 - 实时搜索结果 | 小满券仓`;
  const description = empty ? '输入商品关键词，搜索小满券仓正在展示的优惠券。' : `查找${term}相关优惠券，展示真实商品与优惠信息，下单前请核对商家活动页。`;
  const canonical = 'https://coupon.zangeng.com/search' + (term ? '?s=' + encodeURIComponent(term) : '');
  const message = unavailable
    ? '搜索服务暂不可用，请稍后重试，或先浏览全部好物。'
    : '暂无相关券，请更换关键词或浏览全部好物。';
  const body = empty
    ? `<p class="section-desc" role="status">${message}</p><p><a class="btn btn-ghost" href="/browse.html">浏览全部好物</a></p>`
    : `<p class="section-desc">找到 ${cards.length} 条相关券，以下为最近构建时有效的商品信息。</p>
      <div class="cp-grid">${cards.map(renderCard).join('\n')}</div>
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
  <link rel="stylesheet" href="/assets/css/tokens.Ua5KUbPBrP.css">
  <link rel="stylesheet" href="/assets/css/main.BFYvV4bfIS.css">
  <link rel="stylesheet" href="/assets/css/coupon.8UYm3fsCL1.css">
  <script>${P.renderThemeBoot({ legacy: [ '__theme' ] })}</script>
</head>
<body data-page="search">
  <a class="skip-link" href="#main">跳到主内容</a>
  ${P.renderHeader(COUPON_SITE, {}, {}, { navAriaCurrent: false })}
  <main id="main" class="section">
    <div class="container">
      <h1>${empty ? '优惠券搜索' : esc(term) + '优惠券'}</h1>
      <form class="cp-search" role="search" action="/search" method="get" style="margin:16px 0 24px;max-width:640px">
        <input type="search" name="s" value="${esc(term)}" placeholder="搜索商品关键词" aria-label="搜索优惠券" required>
        <button type="submit">搜索</button>
      </form>
      ${body}
    </div>
  </main>
  ${P.renderFooter(COUPON_SITE, {}, { contactTitle: '联系', showSocial: false, showFooterLinks: false, footerAdSlot: 'footer' })}
</body>
</html>
`;
}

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
  // 清理上次生成的哈希页，避免关键词淘汰后仍能通过旧 URL 访问过期结果。
  for (const name of fs.readdirSync(outDir)) {
    if (/^[a-f0-9]{16}\.html$/.test(name)) fs.unlinkSync(path.join(outDir, name));
  }
  const pages = new Map();
  for (const term of termsOf(cards)) {
    const matched = rankCards(cards, term);
    if (!matched.length) continue;
    const name = fileName(term);
    fs.writeFileSync(path.join(outDir, name), renderPage({ term, cards: matched, renderCard }));
    pages.set(term, name);
  }
  fs.writeFileSync(path.join(outDir, '_empty.html'), renderPage({ term: '', cards: [], renderCard, empty: true }));
  fs.writeFileSync(path.join(outDir, '_error.html'), renderPage({ term: '', cards: [], renderCard, empty: true, unavailable: true }));
  // map 字符串匹配区分大小写；正则项补上大小写与首尾空白归一，长词优先。
  const entries = [...pages].sort((a, b) => b[0].length - a[0].length);
  const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const map = '# WO-367 自动生成；只允许 http 上下文 include，勿手改。\n'
    + 'default "";\n'
    + entries.map(([ term, name ]) => `~*^\\s*${escapeRe(term)}\\s*$ /search/${name};`).join('\n') + '\n';
  fs.writeFileSync(path.join(outDir, 'nginx-map.conf'), map);
  return { terms: pages.size, cards: cards.length, map };
}

function main() {
  const snapshotPath = path.join(ROOT, 'data', 'coupon-snapshot.json');
  if (!fs.existsSync(snapshotPath)) throw new Error('缺少 data/coupon-snapshot.json，请先运行主构建');
  const result = buildSearchPages(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')));
  console.log('[build-search] 已生成 ' + result.terms + ' 个搜索页，索引 ' + result.cards + ' 张券');
}

if (require.main === module) {
  try { main(); } catch (err) { console.error('[build-search]', err.message); process.exitCode = 1; }
}

module.exports = { buildSearchPages, normalize, termsOf, rankCards, renderPage, MAX_RESULTS };
