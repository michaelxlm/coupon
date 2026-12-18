#!/usr/bin/env node
/* ==========================================================================
 * build-commercial.js · WO-121 高商业意图长尾内容页脚手架（零依赖 Node 18+）
 *
 * 定位：WO-121「内容站群高商业意图产出」的可复用产出骨架——把「怎么买最省 / 怎么领券 /
 * 满减怎么叠加」这类高转化意图长尾查询，批量落成带广告位 + CPS 券位的落地页，喂 §4.3 攒量漏斗。
 *
 * 复用 build-topics.js 同口径取数/渲染助手（buildPool / sortScene / renderCompare / renderGrid /
 * renderFaq / jsonLdBlock / applyChrome / replaceBlock），保证卡片、比价、JSON-LD、站点 chrome
 * 与场景导购页完全一致，不各写一套漂移逻辑。按 scripts/commercial.json 条目生成 buy/<slug>.html：
 *   · 带 data-ad-slot 广告槽（carousel / inline）+ img-slot；
 *   · 券卡 data-track="coupon_click" + data-case="coupon:*"（conversion.js 视口观察产出 coupon_view 曝光，
 *     经本次改动已接入真券 CTR = coupon_click / coupon_view 同一分母）；
 *   · 全页免费无解锁门槛；文案遵循 §0.1·4（无绝对化用语、不诱导、以商家活动页为准）。
 *
 * 取数与场景页的差异（WO-121 数据质量腿）：buy 页是「iPhone16 怎么买」这类具体品类查询的
 * 落地页，不做热门池回落（sceneList 的 <MIN_SHOW 兜底会把无关券灌进高转化页，损害转化与
 * E-E-A-T），无匹配即空态；并按标题去重（同商品多券链接只保留省钱力度最高的一条）。
 * 另生成 buy/index.html 索引页（与 topic/index.html 同构）：导航/页脚/相关互链均指向它，
 * 解决 buy 页无站内入口、只能靠 sitemap 发现的孤儿页问题。
 *
 * 幂等：TOPIC:* / COMMERCIAL:RELATED 标记内整段覆盖，重跑不叠加。
 * fail-soft：快照缺失/异常不抛出，页壳仍写盘（空态），绝不阻断部署。
 *
 * 用法：
 *   node scripts/build-commercial.js                 # 独立跑（读 data/coupon-snapshot.json + scripts/commercial.json，导语走静态兜底）
 *   require('./build-commercial').buildCommercial(snapshot, SITE_URL, { intros: { <slug>: '<AI 导语>' }, items: [...] })
 *     # build.js 内联调用（复用同次快照对象；有 AI 导语用 AI，无则回落条目 intro/desc）
 *     # items=seed+AI 生成已合并去重的条目（WO-121 完整版，源 /content/commercialList）；缺省读 scripts/commercial.json
 * ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const { __helpers: H } = require('./build-topics');
const P = require('@xuyiheng/static-build-kit/shared-partials'); // WO-164 ④ 私有包化
const { COUPON_SITE } = require('./site-config');

const ROOT = path.resolve(__dirname, '..');
const SITE_URL_DEFAULT = (process.env.COUPON_SITE_URL || 'https://coupon.zangeng.com').replace(/\/+$/, '');
const OUT_DIR = 'buy';
const RELATED = ['<!-- COMMERCIAL:RELATED:START -->', '<!-- COMMERCIAL:RELATED:END -->'];
const BUY_INDEX = ['<!-- COMMERCIAL:INDEX:START -->', '<!-- COMMERCIAL:INDEX:END -->'];
const BUY_NAV = '/buy/index.html'; // 省钱攻略页在主菜单中的高亮落点（与 TOPIC_NAV 同机制）

// 可索引下限：快照实证命中券数低于此值视为空壳/薄页，保持模板默认 noindex 且不进 sitemap。
// 与中台 config.couponFront.commercialMinMatch（默认 3）同数不同用：中台那道闸跑在**生成期实时采样的券池**上，
// 本闸跑在**构建期 coupon-snapshot.json 经 isLinkable/isExpired 过滤后的池子**上，两侧口径不一致
// → 生成时 ≥3 命中、构建时 0 命中是常态（2026-12-18 实测 60 页中 25 页 cards=0），故构建端必须再设一道。
const MIN_INDEX_CARDS = 3;

// 省钱攻略页内链（区别于场景导购的 /topic/ 相关）：链到其他高商业意图页 + 攻略索引页
function renderRelated(items, currentSlug) {
  const links = items.filter(t => t.slug !== currentSlug)
    .map(t => `<a class="cp-his-chip" href="/buy/${H.esc(t.slug)}.html">${H.esc(t.kw)}怎么买更省</a>`);
  links.push('<a class="cp-his-chip" href="/buy/index.html">全部省钱攻略 →</a>');
  return '<div class="cp-his">' + links.join('\n          ') + '</div>';
}

// buy 页 chrome：与场景页同走 shared-partials 单一源，仅主菜单高亮落在「省钱攻略」
const CHROME_HEADER = ['<!-- CHROME:HEADER:START -->', '<!-- CHROME:HEADER:END -->'];
const CHROME_FOOTER = ['<!-- CHROME:FOOTER:START -->', '<!-- CHROME:FOOTER:END -->'];
function applyBuyChrome(html) {
  const header = P.renderHeader(COUPON_SITE, { nav: BUY_NAV }, {}, { navAriaCurrent: true });
  const footer = P.renderFooter(COUPON_SITE, {}, { contactTitle: '联系', showSocial: false, showFooterLinks: false, footerAdSlot: 'footer' });
  html = H.replaceBlock(html, CHROME_HEADER, header);
  html = H.replaceBlock(html, CHROME_FOOTER, footer);
  return html;
}

/* ---------------- buy 页专属取数：严格匹配，不回落热门池，同品去重 ---------------- */
// 与 sceneList 同口径的候选（标题命中 match 词 ∪ 快照 category[词] 桶），但：
//   ① 不足 MIN_SHOW 不 concat 热门池（无关券灌入高转化页比空态更伤）；
//   ② 先按 sort 排序再按归一化标题去重——同商品多条券链接只留省钱力度/力度序最高的一条
function strictSceneList(pool, buckets, scene) {
  const terms = ((scene.match && scene.match.length ? scene.match : [scene.kw]) || [])
    .map(t => String(t).trim()).filter(Boolean);
  const lower = terms.map(t => t.toLowerCase());
  const picked = new Map();
  pool.forEach(c => {
    if (!H.isLinkable(c) || H.isExpired(c)) return;
    const title = String(c.title || '').toLowerCase();
    if (lower.some(k => k && title.includes(k))) picked.set(String(c.tao_id || c._id || c.item_url || c.title), c);
  });
  terms.forEach(t => {
    (buckets[t] || []).forEach(c => {
      if (!c || !H.isLinkable(c) || H.isExpired(c)) return;
      picked.set(String(c.tao_id || c._id || c.item_url || c.title), c);
    });
  });
  const sorted = H.sortScene(Array.from(picked.values()), scene.sort || 'value');
  const seenTitle = new Set();
  return sorted.filter(c => {
    const key = String(c.title || '').replace(/\s+/g, '').toLowerCase();
    if (!key) return true;
    if (seenTitle.has(key)) return false;
    seenTitle.add(key);
    return true;
  });
}

/* ---------------- 攻略索引页 buy/index.html（与 topic/index.html 同构，站内唯一「省钱攻略」入口） ---------------- */
function renderBuyIndexCards(items, counts) {
  return items.map(function (t) {
    const n = Number(counts[t.slug]) || 0;
    return '<a class="cp-card" href="/buy/' + H.esc(t.slug) + '.html" data-buy="' + H.esc(t.slug) + '">'
      + '<span class="cp-name">' + H.esc(t.title) + '</span>'
      + '<div class="cp-price"><span class="cp-off">实时比价 · ' + H.esc(t.kw) + '</span>'
      + (n > 0 ? '<span class="cp-expire">' + n + ' 件在券</span>' : '<span class="cp-expire">券源上新中</span>')
      + '</div></a>';
  }).join('\n          ');
}

function buyIndexJsonLd(items, url, siteUrl) {
  const graph = [
    { '@context': 'https://schema.org', '@type': 'CollectionPage', name: '省钱攻略', description: '高商业意图品类领券攻略：怎么领券、满减怎么叠加、到手价实时比价，先领券再下单更省。', url: url, inLanguage: 'zh-CN', isPartOf: { '@type': 'WebSite', name: '小满券仓', url: siteUrl } },
    { '@context': 'https://schema.org', '@type': 'ItemList', name: '省钱攻略', url: url, itemListElement: items.map((t, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl + '/buy/' + t.slug + '.html', name: t.title, description: t.desc || '' })) },
  ];
  return '<script type="application/ld+json">\n' + JSON.stringify(graph, null, 0) + '\n</script>';
}

function buildBuyIndex(items, counts, siteUrl) {
  const canonical = siteUrl + '/buy/index.html';
  const tpl = fs.readFileSync(path.join(ROOT, 'buy-index-template.html'), 'utf8');
  let html = tpl
    .split('{{CANONICAL}}').join(canonical)
    .split('{{OG_IMAGE}}').join(siteUrl + H.OG_IMAGE_PATH)
    // 模板源件默认 noindex；生成的真实索引页恢复 index, follow 照常收录
    .split('content="noindex, nofollow"').join('content="index, follow"');
  html = H.replaceBlock(html, H.BLOCKS.jsonld, buyIndexJsonLd(items, canonical, siteUrl));
  html = H.replaceBlock(html, BUY_INDEX, renderBuyIndexCards(items, counts));
  html = applyBuyChrome(html);
  fs.writeFileSync(path.join(ROOT, OUT_DIR, 'index.html'), html, 'utf8');
  console.log('[build-commercial] buy/index.html：' + items.length + ' 个省钱攻略入口');
}

function buildCommercial(snapshot, siteUrlOpt, options) {
  const SITE_URL = String(siteUrlOpt || SITE_URL_DEFAULT).replace(/\/+$/, '');
  const aiIntros = (options && options.intros) || {};
  // 条目优先用调用方传入（build.js 已把 seed 与 AI 生成条目合并去重）；缺省读本地 seed（独立跑口径不变）
  const items = (options && Array.isArray(options.items))
    ? options.items
    : JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/commercial.json'), 'utf8'));
  const tpl = fs.readFileSync(path.join(ROOT, 'commercial-template.html'), 'utf8');
  if (!Array.isArray(items)) return [];
  const snap = snapshot || {};
  const pool = H.buildPool(snap);
  const buckets = snap.category || {};
  const outDir = path.join(ROOT, OUT_DIR);
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  /* 第一遍：取数 + 质量闸 + 重复组归并（根治 Search Console「重复网页，Google 选择的规范网页与用户指定的不同」）
   * ① 空壳/薄页（cards < MIN_INDEX_CARDS）：保持模板 noindex、退出 sitemap，但文件仍写盘——
   *    tar 增量同步不删远端旧文件（见 coupon pitfalls §一），停写只会留下旧版可索引的孤儿壳，noindex 覆盖才是正解。
   * ② 命中券集合逐字相同的页互为重复：券数多者（同数取 slug 序前）为规范页，其余页 canonical 指向规范页
   *    并退出 sitemap——把声明的 canonical 对齐到 Google 会自选的那个，而不是硬扛自指 canonical。
   */
  const counts = {};
  const prepared = [];
  items.forEach(function (t) {
    if (!t || !t.slug) return;
    const list = strictSceneList(pool, buckets, t); // buy 页严格取数：不灌热门、同品去重
    counts[t.slug] = list.length;
    prepared.push({ t: t, list: list, indexable: list.length >= MIN_INDEX_CARDS });
  });

  const couponSig = function (list) {
    return list.map(c => String(c.tao_id || c._id || c.item_url || c.title)).join('|');
  };
  const winnerOf = new Map();
  prepared.forEach(function (p) {
    if (!p.indexable) return;
    const sig = couponSig(p.list);
    const prev = winnerOf.get(sig);
    if (!prev || p.list.length > prev.list.length
      || (p.list.length === prev.list.length && p.t.slug < prev.t.slug)) winnerOf.set(sig, p);
  });
  const mergedInto = new Map();
  prepared.forEach(function (p) {
    if (!p.indexable) return;
    const winner = winnerOf.get(couponSig(p.list));
    if (winner && winner !== p) mergedInto.set(p.t.slug, winner.t.slug);
  });

  // 站内入口只保留「过闸且是本组规范页」的条目：被 noindex 与被归并的页不再出现在索引页卡片、相关互链里。
  // 否则 buy/index.html 会指向一堆不会进索引的页（显示「券源上新中」），既浪费用户点击也浪费互链传递的权重。
  const openItems = prepared
    .filter(p => p.indexable && !mergedInto.get(p.t.slug))
    .map(p => p.t);

  /* 第二遍：渲染写盘 */
  const slugs = [];
  let gated = 0;
  let merged = 0;
  prepared.forEach(function (p) {
    const t = p.t;
    const list = p.list;
    // AI 导语优先（构建期拉取）；未命中回落条目自带 intro（中台已按条目生成，逐页唯一）/desc
    const aiIntro = String(aiIntros[t.slug] || '').trim();
    const intro = aiIntro || String(t.intro || t.desc || '').trim();
    const introSource = aiIntro ? 'ai' : 'fallback';
    const loserInto = mergedInto.get(t.slug) || '';
    const canonical = SITE_URL + '/buy/' + (loserInto || t.slug) + '.html';
    let html = tpl
      .split('{{SLUG}}').join(t.slug)
      .split('{{KW}}').join(t.kw)
      .split('{{TITLE}}').join(t.title)
      .split('{{DESC}}').join(t.desc || '')
      .split('{{CANONICAL}}').join(canonical)
      .split('{{OG_IMAGE}}').join(SITE_URL + H.OG_IMAGE_PATH);
    // 模板源件默认 noindex（防裸模板泄漏被收录）；仅过闸页恢复 index, follow 照常收录
    if (p.indexable) html = html.split('content="noindex, nofollow"').join('content="index, follow"');
    // JSON-LD / 导语 / 比价表 / 卡片网格 / FAQ / 相关攻略 —— 标记内整段覆盖，幂等
    html = H.replaceBlock(html, H.BLOCKS.jsonld, H.jsonLdBlock(list, t, canonical, SITE_URL, intro));
    html = H.replaceBlock(html, H.BLOCKS.intro, `<p class="hero-sub" data-intro-source="${introSource}">${H.esc(intro)}</p>`);
    html = H.replaceBlock(html, H.BLOCKS.compare, list.length ? H.renderCompare(list, t.kw) : '<p class="cp-empty">该品类实时比价正在上新，稍后再来。</p>');
    html = H.replaceBlock(html, H.BLOCKS.grid, H.renderGrid(list));
    html = H.replaceBlock(html, H.BLOCKS.faq, H.renderFaq(t.kw, t.faq));
    html = H.replaceBlock(html, RELATED, renderRelated(openItems, t.slug));
    html = applyBuyChrome(html);
    fs.writeFileSync(path.join(outDir, t.slug + '.html'), html, 'utf8');
    if (!p.indexable) {
      gated++;
      console.log('[build-commercial] buy/' + t.slug + '.html：在券 ' + list.length + ' < ' + MIN_INDEX_CARDS + ' → 保持 noindex，不进 sitemap');
    } else if (loserInto) {
      merged++;
      console.log('[build-commercial] buy/' + t.slug + '.html：与 buy/' + loserInto + '.html 券集合相同 → canonical 归并，不进 sitemap');
    } else {
      console.log('[build-commercial] buy/' + t.slug + '.html：比价 ' + Math.min(list.length, 8) + ' 行 / 卡片 ' + Math.min(list.length, 12) + ' 张 / 导语 ' + (introSource === 'ai' ? 'AI' : '静态兜底'));
      slugs.push(t.slug);
    }
  });
  buildBuyIndex(openItems, counts, SITE_URL);
  slugs.push('index');
  console.log('[build-commercial] 完成：可索引省钱攻略页 ' + (slugs.length - 1) + ' 个 + 1 个索引页'
    + '（空壳/薄页 noindex ' + gated + ' 个，重复组归并 ' + merged + ' 个，共 ' + prepared.length + ' 条目）');
  return slugs;
}

module.exports = { buildCommercial };

// 独立运行：读盘上快照后生成
if (require.main === module) {
  let snap = {};
  try { snap = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'coupon-snapshot.json'), 'utf8')); } catch (e) { console.warn('[build-commercial] 读 coupon-snapshot.json 失败（生成空态壳）：', e.message); }
  try { buildCommercial(snap, SITE_URL_DEFAULT); } catch (e) { console.warn('[build-commercial] 异常（忽略，不阻断部署）：', e.message); }
}
