#!/usr/bin/env node
/* ==========================================================================
 * selfcheck.js · 部署前质量门（零依赖，Node 18+）
 * 在 fingerprint.js 之后、sync 之前运行，对构建产物做关键校验。
 *   - 静态页 chrome 标记齐全（CHROME:HEADER/FOOTER 未丢，防 shared 同步断裂）
 *   - 兜底快照存在且为合法 JSON（运行时回退的数据源）
 *   - 指纹已生效（HTML 内不应残留手工 ?v=，应由 fingerprint 改写为哈希名）
 *   - 结构化数据「宁缺毋错」（check-jsonld：聚合站禁止 Product/Offer/MerchantListing）
 * 退出码：关键项失败 exit 1；仅警告项 exit 0（不阻断部署）。
 * 用法：node scripts/selfcheck.js
 * ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');
const Q = require('../assets/js/coupon-quality.js'); // 券质量统一口径：门禁与构建共用同一把尺子

const ROOT = path.resolve(__dirname, '..');

// 与 build.js STATIC_PAGES 对应的手写页（cat/*.html、drops.html、guides.html、p/*.html、guides/*.html
// 由构建生成、chrome 由 shared 整页渲染而非标记注入，不在此列）
const STATIC_PAGES = [
  'index.html', 'browse.html', 'rank.html', 'category.html', 'guide.html',
  'calculator.html', 'holidays.html', 'favorites.html', 'double11.html',
  'my-alerts.html', 'about.html', 'embed.html',
];

let errors = 0;
let warnings = 0;

function err(msg) { errors++; console.error('[selfcheck] ✗ ' + msg); }
function warn(msg) { warnings++; console.warn('[selfcheck] ⚠ ' + msg); }
function ok(msg) { console.log('[selfcheck] ✓ ' + msg); }

// 1) 静态页 chrome 标记齐全；404/500 由共享 shell 生成轻量错误页，不要求完整 CHROME。
for (const name of STATIC_PAGES) {
  const f = path.join(ROOT, name);
  if (!fs.existsSync(f)) { err('缺失静态页 ' + name); continue; }
  const html = fs.readFileSync(f, 'utf8');
  const hasHdr = html.includes('<!-- CHROME:HEADER:START -->');
  const hasFtr = html.includes('<!-- CHROME:FOOTER:START -->');
  if (hasHdr && hasFtr) ok(name + ' chrome 标记齐全');
  else err(name + ' 缺少 CHROME 标记（header=' + hasHdr + ' footer=' + hasFtr + '），shared 同步可能断裂');
}

for (const name of ['404.html', '500.html']) {
  const f = path.join(ROOT, name);
  if (!fs.existsSync(f)) { err('缺失共享错误页 ' + name); continue; }
  const html = fs.readFileSync(f, 'utf8');
  if (!/<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html)) {
    err(name + ' 缺少 noindex，错误页不得被收录');
    continue;
  }
  // selfcheck 在 apply-site-shell 之前运行：源模板可以只有空壳标记；最终产物必须带轻量错误页标记。
  if (html.includes('data-site-shell="css"') && !html.includes('data-site-shell-error="1"')) {
    err(name + ' 已注入共享 shell，但缺少 data-site-shell-error="1"');
  } else {
    ok(name + ' 轻量错误页标记通过');
  }
}

// 2) 兜底快照：存在 + 合法 JSON + featured 为非空数组（空为警告，可能因本次构建后端不可达）
const snapPath = path.join(ROOT, 'data', 'coupon-snapshot.json');
if (!fs.existsSync(snapPath)) {
  err('缺失 data/coupon-snapshot.json，运行时回退数据源不可用');
} else {
  try {
    const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
    const featured = Array.isArray(snap.featured) ? snap.featured.length : 0;
    const browse = Array.isArray(snap.browse) ? snap.browse.length : 0;
    const rankOk = snap.rank && Array.isArray(snap.rank.week);
    if (featured > 0) ok('快照 featured=' + featured + ' browse=' + browse + ' rank.week=' + (snap.rank && snap.rank.week ? snap.rank.week.length : 0));
    else warn('快照 featured 为空（本次构建可能未取到券，运行时回退将无内容）');
    if (!rankOk) warn('快照 rank.week 缺失/非数组');
  } catch (e) {
    err('data/coupon-snapshot.json 不是合法 JSON：' + e.message);
  }
}

// 3) 指纹生效：HTML 不应残留手工 ?v=（fingerprint.js 会改写为哈希名）
let vCount = 0;
for (const name of STATIC_PAGES) {
  const f = path.join(ROOT, name);
  if (!fs.existsSync(f)) continue;
  const html = fs.readFileSync(f, 'utf8');
  const m = html.match(/\?v=[0-9]{4}\.[0-9]{2}\.[0-9]{2}/g);
  if (m) vCount += m.length;
}
if (vCount === 0) ok('未发现残留 ?v= 手工版本号（指纹已生效）');
else warn('仍有 ' + vCount + ' 处 ?v= 手工版本号，fingerprint.js 可能未运行（不影响功能，仅缓存非最优）');

// 4) WCAG accent 白字对比度门禁（审计 T4）
for (const p of require('./check-wcag')()) err('WCAG: ' + p);

// 5) W2 传播地基：零依赖 QR 脚本与分享/热榜/提醒关键资产必须存在（静态资产，缺失即构建断裂）
for (const rel of ['assets/js/qrcode.js', 'assets/js/share.js', 'assets/js/detail-page.js', 'assets/js/drops-page.js', 'assets/js/my-alerts.js', 'assets/js/challenge.js']) {
  if (fs.existsSync(path.join(ROOT, rel))) ok('资产存在 ' + rel);
  else err('缺失资产 ' + rel);
}

// 6) W1/W2/W3 构建产物壳：drops.html / guides.html 由 build 整页写盘（接口不可达也应存在，缺失=构建未跑或异常）
for (const name of ['drops.html', 'guides.html']) {
  const f = path.join(ROOT, name);
  if (!fs.existsSync(f)) { err('缺失构建产物页 ' + name); continue; }
  const html = fs.readFileSync(f, 'utf8');
  if (!html.includes('application/ld+json')) { err(name + ' 缺少 JSON-LD'); continue; }
  ok(name + ' 已生成，含 JSON-LD');
}

// 7) W1 详情页壳 /p/*.html：detailIds 必须逐一有文件（my-alerts 链接会 404）；
//    磁盘多出的历史残留仅提示（build.js 只增不删，不影响访问）
const pDir = path.join(ROOT, 'p');
let pFiles = [];
try { pFiles = fs.readdirSync(pDir).filter(f => f.endsWith('.html')); } catch (e) { /* 无目录 */ }
let snapDetailIds = [];
try {
  const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  snapDetailIds = Array.isArray(snap.detailIds) ? snap.detailIds.map(String) : [];
} catch (e) { /* 快照已在上面校验 */ }
if (pFiles.length) {
  const fileSet = new Set(pFiles);
  const idSet = new Set(snapDetailIds);
  const missing = snapDetailIds.filter(id => !fileSet.has(id + '.html'));
  // 动态回退壳 _shell.html（nginx 200 回退目标）恒存在、非 detailId，不计入历史残留
  const stale = pFiles.filter(f => f !== '_shell.html' && !idSet.has(f.slice(0, -5))).length;
  ok('/p/* 详情页壳 ' + pFiles.length + ' 张，snapshot.detailIds=' + snapDetailIds.length
    + (stale > 0 ? '（历史残留 ' + stale + ' 张，不影响访问）' : ''));
  if (missing.length) {
    warn('snapshot.detailIds 有 ' + missing.length + ' 个 id 缺静态详情页（nginx 可回退，但不得写入 sitemap）：'
      + missing.slice(0, 3).join(', ') + (missing.length > 3 ? ' 等' : ''));
  }
} else {
  warn('未发现 /p/* 详情页壳（本次构建详情池可能为空——后端不可达；上线前请确认有券时能生成）');
}

// 7.5) URL 键已统一 _id：detailIds 必须全为 24 位 hex（无旧 safeId(tao_id) 残留）；旧链映射与回退壳到位
{
  const nonHex = snapDetailIds.filter(id => !/^[0-9a-fA-F]{24}$/.test(id));
  if (!snapDetailIds.length) console.log('[selfcheck] · detailIds 为空（跳 _id 键形校验）');
  else if (nonHex.length) err('snapshot.detailIds 含 ' + nonHex.length + ' 个非 _id（24hex）键，旧 safeId 未清除：' + nonHex.slice(0, 3).join(', '));
  else ok('snapshot.detailIds 全为 _id（24hex）· 无 safeId 残留');

  if (!fs.existsSync(path.join(pDir, '_shell.html'))) err('缺失动态回退壳 /p/_shell.html（未预渲染券将 404）');
  else ok('动态回退壳 /p/_shell.html 存在');

  const rmapPath = path.join(ROOT, 'data', 'p-redirect-map.json');
  try {
    const rmap = JSON.parse(fs.readFileSync(rmapPath, 'utf8'));
    const cnt = Object.keys(rmap).length;
    const badTarget = Object.entries(rmap).filter(([, id]) => !/^[0-9a-fA-F]{24}$/.test(String(id)));
    if (badTarget.length) err('旧链映射 ' + badTarget.length + ' 条目标非 _id：' + badTarget.slice(0, 3).map(([k]) => k).join(', '));
    else ok('旧链重定向映射 data/p-redirect-map.json：' + cnt + ' 条 safeId(tao_id)→_id');
  } catch (e) { err('缺失/非法 data/p-redirect-map.json（URL 迁移旧链 301 表未导出）：' + e.message); }
}

// 8) JSON-LD 合法性：抽样 /p 与 /guides 各一页，内联 ld+json 必须可解析（构建期 JSON.stringify 生成，解析失败=模板污染）
function firstJsonLdValid(file) {
  try {
    const html = fs.readFileSync(file, 'utf8');
    const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    if (!m) return 'no-ld';
    JSON.parse(m[1]);
    return 'ok';
  } catch (e) { return 'bad'; }
}
{
  let sample = null;
  try { const fl = fs.readdirSync(pDir).filter(f => f.endsWith('.html')); if (fl.length) sample = path.join(pDir, fl[0]); } catch (e) { /* 无目录 */ }
  if (sample) {
    const r = firstJsonLdValid(sample);
    if (r === 'ok') ok('/p 详情页 JSON-LD 合法（样例 ' + path.basename(sample) + '）');
    else err('/p 详情页 JSON-LD 解析失败（' + r + '）：' + path.basename(sample));
  }
  const gDir = path.join(ROOT, 'guides');
  let gsample = null;
  try { const gl = fs.readdirSync(gDir).filter(f => f.endsWith('.html')); if (gl.length) gsample = path.join(gDir, gl[0]); } catch (e) { /* 无目录：接口空属正常 */ }
  if (gsample) {
    const r = firstJsonLdValid(gsample);
    if (r === 'ok') ok('/guides 长文页 JSON-LD 合法（样例 ' + path.basename(gsample) + '）');
    else err('/guides 长文页 JSON-LD 解析失败（' + r + '）：' + path.basename(gsample));
  } else {
    console.log('[selfcheck] · /guides/* 暂无文章（接口空，跳过 JSON-LD 抽样）');
  }
}

// 9) WO-125 场景导购页 topic/*.html：导语 / 比价 / 结构化数据 / 广告位 / CPS 门禁
{
  let topics = [];
  try {
    topics = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'topics.json'), 'utf8'));
  } catch (e) {
    err('读 scripts/topics.json 失败：' + e.message);
  }
  const topicDir = path.join(ROOT, 'topic');
  let checked = 0;
  let aiIntroCount = 0;
  for (const t of (Array.isArray(topics) ? topics : [])) {
    if (!t || !t.slug) continue;
    const f = path.join(topicDir, t.slug + '.html');
    if (!fs.existsSync(f)) { err('缺失场景导购页 topic/' + t.slug + '.html（build-topics 未生成）'); continue; }
    checked++;
    const html = fs.readFileSync(f, 'utf8');

    // 收录态：模板 noindex 未回写即裸模板泄漏
    if (/<meta name="robots" content="noindex/i.test(html)) err('topic/' + t.slug + '.html 仍为 noindex（模板回写失效）');

    // AI 导语：ai=构建期拉取成功；fallback=topics.json 兜底（上游/AI 不可用时仅告警，不阻断部署）
    if (/data-intro-source="ai"/.test(html)) aiIntroCount++;
    else if (!/data-intro-source="fallback"/.test(html)) err('topic/' + t.slug + '.html 缺少导语标记 data-intro-source');
    else warn('topic/' + t.slug + '.html 导语为静态兜底（content/topicIntro 未命中或 AI 不可用）');

    // 比价表 / 券卡 / CPS：数据型指标不足仅告警；结构性缺失报错
    const rows = (html.match(/<td class="cp-rank">/g) || []).length;
    const cards = (html.match(/class="cp-card"/g) || []).length;
    const tracks = (html.match(/data-track="coupon_click"/g) || []).length;
    if (!rows) err('topic/' + t.slug + '.html 缺失实时比价表');
    else if (rows < 5) warn('topic/' + t.slug + '.html 比价行 ' + rows + ' < 5（本次快照可用券不足）');
    if (!cards) err('topic/' + t.slug + '.html 缺失在券好物卡片');
    else if (cards < 5) warn('topic/' + t.slug + '.html 券卡 ' + cards + ' < 5（本次快照可用券不足）');
    if (!tracks) err('topic/' + t.slug + '.html 缺失 CPS 埋点 data-track="coupon_click"');
    else if (tracks < 5) warn('topic/' + t.slug + '.html CPS 埋点仅 ' + tracks + ' 处');

    // 广告位与美图位：广告回归为关键项
    if (!/data-ad-slot="carousel"/.test(html) || !/data-ad-slot="inline"/.test(html)) {
      err('topic/' + t.slug + '.html 广告位骨架缺失（carousel/inline）');
    }
    if (!/data-img-slot="strip"/.test(html)) err('topic/' + t.slug + '.html 美图位骨架缺失（strip）');

    // 站内入口：场景页必须能回到索引页（避免只能靠 sitemap 发现）
    if (!html.includes('href="/topic/index.html"')) err('topic/' + t.slug + '.html 缺少返回场景索引的入口');

    // 结构化数据：CollectionPage + ItemList + FAQPage 三件套，ItemList 少于 5 条仅告警
    const ldMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    if (!ldMatch) { err('topic/' + t.slug + '.html 缺少 JSON-LD'); continue; }
    let graph = null;
    try {
      const parsed = JSON.parse(ldMatch[1]);
      graph = Array.isArray(parsed) ? parsed : [ parsed ];
    } catch (e) {
      err('topic/' + t.slug + '.html JSON-LD 解析失败：' + e.message);
      continue;
    }
    const typeSet = new Set(graph.map(x => x && x['@type']));
    if (!typeSet.has('CollectionPage') || !typeSet.has('ItemList') || !typeSet.has('FAQPage')) {
      err('topic/' + t.slug + '.html JSON-LD 缺 CollectionPage/ItemList/FAQPage');
    }
    const itemList = graph.find(x => x && x['@type'] === 'ItemList');
    const itemCount = itemList && Array.isArray(itemList.itemListElement) ? itemList.itemListElement.length : 0;
    if (itemCount < 5) warn('topic/' + t.slug + '.html JSON-LD ItemList 仅 ' + itemCount + ' 条');
  }
  // 场景索引页与主站入口：索引缺失=导航 404；主站无入口=用户不可达
  const idxFile = path.join(topicDir, 'index.html');
  if (!fs.existsSync(idxFile)) {
    err('缺失场景索引页 topic/index.html（导航「场景导购」会 404）');
  } else {
    const idx = fs.readFileSync(idxFile, 'utf8');
    if (/<meta name="robots" content="noindex/i.test(idx)) err('topic/index.html 仍为 noindex（模板回写失效）');
    const idxLd = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(idx);
    if (!idxLd) err('topic/index.html 缺少 JSON-LD');
    else {
      try {
        const g = JSON.parse(idxLd[1]);
        const types = new Set((Array.isArray(g) ? g : [g]).map(x => x && x['@type']));
        if (!types.has('CollectionPage') || !types.has('ItemList')) err('topic/index.html JSON-LD 缺 CollectionPage/ItemList');
      } catch (e) { err('topic/index.html JSON-LD 解析失败：' + e.message); }
    }
    const sceneLinks = (idx.match(/href="\/topic\/[a-z0-9-]+\.html"/g) || []).length;
    if (sceneLinks < 5) err('topic/index.html 场景入口仅 ' + sceneLinks + ' 个');
    if (!/data-ad-slot="carousel"/.test(idx) || !/data-ad-slot="inline"/.test(idx)) err('topic/index.html 广告位骨架缺失（carousel/inline）');
  }
  const homeFile = path.join(ROOT, 'index.html');
  if (fs.existsSync(homeFile) && !fs.readFileSync(homeFile, 'utf8').includes('href="/topic/index.html"')) {
    err('首页缺少「场景导购」入口（/topic/index.html 不可达）');
  }
  if (checked) ok('topic/* 场景导购页 ' + checked + ' 个结构完整，AI 导语 ' + aiIntroCount + '/' + checked);
  else err('未发现 topic/* 场景导购页（WO-125 构建产物缺失）');
}

// 10) 聚合站结构化数据门禁（禁止商品/报价节点，防止 Search Console 商家信息警告）
{
  const problems = require('./check-jsonld')(); // 违例明细由 check-jsonld 自行打印
  if (problems.length) err('结构化数据 ' + problems.length + ' 处违例（聚合站不得输出 Product/Offer/MerchantListing）');
  else ok('结构化数据合规（无商品商家节点）');
}

// 11) WO-261 首页脚本合并/次屏懒加载：bundle 必须存在、首页必须只引用 bundle（防散装脚本回潮）
{
  const core = path.join(ROOT, 'assets', 'js', 'home-core.js');
  const lazy = path.join(ROOT, 'assets', 'js', 'home-lazy.js');
  if (!fs.existsSync(core)) err('缺失 assets/js/home-core.js（build.js 未调用 build-home-bundles）');
  else ok('首页首屏 bundle home-core.js 存在');
  if (!fs.existsSync(lazy)) err('缺失 assets/js/home-lazy.js（次屏懒加载源未生成）');
  else ok('首页次屏 bundle home-lazy.js 存在');

  const homeFile = path.join(ROOT, 'index.html');
  const html = fs.existsSync(homeFile) ? fs.readFileSync(homeFile, 'utf8') : '';
  // 兼容 fingerprint 哈希名：home-core.<hash>.js 同样含 'home-core'
  if (!html.includes('home-core')) err('首页未引用 home-core bundle（首屏脚本合并失效）');
  else ok('首页已引用 home-core bundle');
  if (!html.includes('home-lazy')) err('首页未登记 home-lazy 次屏 bundle（懒加载失效）');
  else ok('首页已登记 home-lazy 次屏 bundle（空闲注入）');

  const scattered = ['tracker', 'conversion', 'app', 'share', 'store', 'coupon-page', 'challenge', 'activities']
    .filter(n => new RegExp('<script[^>]+/assets/js/' + n + '(?:\\.[A-Za-z0-9_-]{8,12})?\\.js').test(html));
  if (scattered.length) err('首页仍有散装脚本引用（应与 bundle 二选一）：' + scattered.join(', '));
  else ok('首页无散装脚本回潮（8 个模块均由 bundle 承载）');
}

// 11b) WO-396 首页体积 / 结构化数据 / 首屏图片尺寸门禁（阈值与解析见 scripts/home-gate.js 单源）
{
  const homeFile = path.join(ROOT, 'index.html');
  if (fs.existsSync(homeFile)) {
    const problems = require('./home-gate').checkHome(fs.readFileSync(homeFile, 'utf8'));
    if (problems.length) err('首页体积/结构化数据门禁：' + problems.join('；'));
    else ok('首页体积/结构化数据门禁通过（≤120KB · 1 ItemList · 0 Article · 首屏图显式尺寸）');
  }
}

// 12) 券质量门禁：原始快照只做审计，对客投影必须 0 无券 / 0 过期 / 0 重复且与原始数据同源。
{
  const rawPath = path.join(ROOT, 'data', 'coupon-snapshot.raw.json');
  const customerPath = path.join(ROOT, 'data', 'coupon-snapshot.json');
  let raw = null, customer = null;
  try { raw = JSON.parse(fs.readFileSync(rawPath, 'utf8')); } catch (e) { err('原始券快照不可读：' + e.message); }
  try { customer = JSON.parse(fs.readFileSync(customerPath, 'utf8')); } catch (e) { err('对客券快照不可读：' + e.message); }
  if (raw) {
    const groups = [raw.featured, raw.browse, raw.drops];
    ['day', 'week', 'month'].forEach(p => groups.push(raw.rank && raw.rank[p]));
    Object.keys(raw.category || {}).forEach(k => groups.push(raw.category[k]));
    let bad = 0, dup = 0, total = 0;
    groups.forEach(function (list) {
      const keys = new Set();
      (Array.isArray(list) ? list : []).forEach(function (c) {
        total++;
        if (!Q.hasCoupon(c) || Q.expiryState(c) === 'expired') bad++;
        const k = Q.dedupeKey(c);
        if (!k || keys.has(k)) dup++;
        keys.add(k);
      });
    });
    if (bad || dup) warn('原始快照审计：' + total + ' 条中无券/过期 ' + bad + ' 条、重复 ' + dup + ' 条（仅留档，不直接对客）');
    else ok('原始快照 ' + total + ' 条质量记录合规');
  }
  if (raw && customer) {
    const expected = Q.projectCustomerSnapshot(raw);
    if (JSON.stringify(customer) !== JSON.stringify(expected)) err('对客快照与原始快照投影不一致（应运行 project-coupon-snapshot.js --apply 或重新构建）');
    else ok('对客投影与原始快照同源：保留 ' + customer.quality.customerTotal + '/' + customer.quality.rawTotal + ' 条，移除 ' + customer.quality.removed + ' 条');
    const groups = [customer.featured, customer.browse, customer.drops];
    ['day', 'week', 'month'].forEach(p => groups.push(customer.rank && customer.rank[p]));
    Object.keys(customer.category || {}).forEach(k => groups.push(customer.category[k]));
    let bad = 0, dup = 0;
    groups.forEach(function (list) {
      const keys = new Set();
      (Array.isArray(list) ? list : []).forEach(function (c) {
        if (!Q.hasCoupon(c) || Q.expiryState(c) === 'expired') bad++;
        const k = Q.dedupeKey(c);
        if (!k || keys.has(k)) dup++;
        keys.add(k);
      });
    });
    if (bad || dup) err('对客投影含 ' + bad + ' 条无券/过期、' + dup + ' 条重复');
    else ok('对客投影 0 无券、0 过期、0 重复');
  }
}

// 13) 品类页门禁：21 个 slug 必须全部生成，且每页至少 3 张券卡或显式标注全网兜底
{
  let defs = [];
  try { defs = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'categories.json'), 'utf8')).categories || []; }
  catch (e) { err('categories.json 不可读：' + e.message); }
  let missing = 0, empty = 0;
  defs.forEach(function (c) {
    const f = path.join(ROOT, 'cat', c.slug + '.html');
    if (!fs.existsSync(f)) { missing++; return; }
    const html = fs.readFileSync(f, 'utf8');
    const cards = (html.match(/class="cp-card"/g) || []).length;
    if (cards < 3 && html.indexOf('data-fallback="1"') === -1) empty++;
  });
  if (missing || empty) err('品类页异常：缺 ' + missing + ' 个、空页未标注兜底 ' + empty + ' 个');
  else ok('品类页 ' + defs.length + ' 个全部生成且无空页');
}

// 14) 双11时效性门禁：非档期必须 noindex 且带归档提示条
{
  const month = new Date(Date.now() + 8 * 3600 * 1000).getUTCMonth() + 1;
  if (month !== 10 && month !== 11) {
    const html = fs.readFileSync(path.join(ROOT, 'double11.html'), 'utf8');
    const hasNoindex = /<meta[^>]+name="robots"[^>]*content="[^"]*noindex/i.test(html);
    if (!hasNoindex || html.indexOf('往期双11专题已归档') === -1) err('非双11档期，专题页未归档（缺 noindex 或提示条）');
    else ok('双11专题已按档期归档（noindex + 提示条）');
  } else ok('当前为双11档期，专题页正常收录');
}

// 15) 省钱攻略页门禁：commercial.json 每个 slug 必须有产物且带 JSON-LD
{
  let items = [];
  try { items = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'commercial.json'), 'utf8')); }
  catch (e) { warn('commercial.json 不可读：' + e.message); }
  if (!Array.isArray(items) || !items.length) warn('commercial.json 无条目，跳过 buy 页门禁');
  else {
    const missing = items.filter(function (it) {
      const slug = typeof it === 'string' ? it : it.slug;
      const f = path.join(ROOT, 'buy', slug + '.html');
      return !fs.existsSync(f) || fs.readFileSync(f, 'utf8').indexOf('application/ld+json') === -1;
    });
    if (missing.length) err('buy 页缺失或 JSON-LD 异常：' + missing.length + ' 个');
    else ok('buy 页 ' + items.length + ' 个全部生成且含 JSON-LD');
  }
}

// 15b) buy 页索引一致性（Search Console「重复网页，Google 选择的规范网页与用户指定的不同」回归闸）
// 口径：进了 sitemap 的 /buy/ 页必须 ① 文件存在 ② 非 noindex ③ canonical 自指；
// 被质量闸挡下的空壳/薄页与被归并的重复页只能以 noindex / canonical 指向规范页的形式存在，不得进图。
{
  let map = '';
  try { map = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8'); } catch (e) { warn('sitemap.xml 不可读，跳过 buy 索引一致性：' + e.message); }
  if (map) {
    const inMap = (map.match(/<loc>[^<]*\/buy\/([^<]+)\.html<\/loc>/g) || [])
      .map(s => s.replace(/^.*\/buy\//, '').replace(/\.html<\/loc>$/, ''));
    const bad = [];
    inMap.forEach(function (slug) {
      const f = path.join(ROOT, 'buy', slug + '.html');
      if (!fs.existsSync(f)) { bad.push(slug + ' 缺文件'); return; }
      const html = fs.readFileSync(f, 'utf8');
      if (/<meta[^>]+name="robots"[^>]*content="[^"]*noindex/i.test(html)) bad.push(slug + ' noindex 却在图');
      const canon = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || '';
      if (canon && canon.indexOf('/buy/' + slug + '.html') === -1) bad.push(slug + ' canonical 非自指');
    });
    let gated = 0;
    try {
      fs.readdirSync(path.join(ROOT, 'buy')).forEach(function (n) {
        if (!/^buy-.*\.html$/.test(n)) return;
        if (/<meta[^>]+name="robots"[^>]*content="[^"]*noindex/i.test(fs.readFileSync(path.join(ROOT, 'buy', n), 'utf8'))) gated++;
      });
    } catch (e) { /* buy/ 缺失已由 15) 报 */ }
    if (bad.length) err('buy 页索引一致性：' + bad.join('；'));
    else ok('buy 页 sitemap 与 noindex/canonical 一致（进图 ' + inMap.length + ' 条，质量闸外 noindex ' + gated + ' 页）');
  }
}

// 16) sitemap 门禁：核心入口与全部品类页必须在图中
{
  let map = '';
  try { map = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8'); } catch (e) { err('sitemap.xml 不可读：' + e.message); }
  if (map) {
    const need = ['/category.html', '/guides.html'];
    try {
      JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'categories.json'), 'utf8')).categories.forEach(function (c) {
        need.push('/cat/' + c.slug + '.html');
      });
    } catch (e) { /* 品类门禁已报 */ }
    const missing = need.filter(function (u) { return map.indexOf(u) === -1; });
    if (missing.length) err('sitemap 缺少入口 ' + missing.length + ' 个：' + missing.slice(0, 5).join(', '));
    else ok('sitemap 覆盖核心入口与全部品类页');
  }
}

// 17) 券金额门禁（2026-12-07 审计 P1-08）：全站卡面/比价行的券力度必须满足
//     面额 ≤ 现价、门槛 ≥ 面额，且不得出现面额 > 现价×2 的文本。
//     上游分/元混用，任何渲染路径绕过 assets/js/coupon-amount.js 都会在此拦截。
{
  const htmlFiles = [];
  (function walk(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function (e) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!/[\\/](node_modules|\.git|assets|data)$/.test(p)) walk(p);
      } else if (e.name.endsWith('.html')) htmlFiles.push(p);
    });
  })(ROOT);

  const offText = function (text) {
    const quota = /满\s*([\d.]+)\s*减\s*([\d.]+)/.exec(text);
    if (quota) return { quota: Number(quota[1]), off: Number(quota[2]) };
    const off = /([\d.]+)\s*$/.exec(text);
    return { quota: 0, off: off ? Number(off[1]) : 0 };
  };

  let cards = 0;
  const bad = [];
  htmlFiles.forEach(function (f) {
    const html = fs.readFileSync(f, 'utf8');
    const pairs = [
      /<span class="cp-off">([^<]*)<\/span><span class="cp-final">¥([\d.]+)<\/span>/g,
      /<td class="cp-off">([^<]*)<\/td><td class="cp-final">¥([\d.]+)<\/td>/g,
    ];
    pairs.forEach(function (re) {
      let m;
      while ((m = re.exec(html))) {
        cards++;
        const a = offText(m[1]);
        const price = Number(m[2]) || 0;
        if (!(a.off > 0)) continue;
        const rel = path.relative(ROOT, f);
        if (price > 0 && a.off > price * 2) bad.push(rel + ' 券 ' + a.off + ' 对现价 ' + price);
        if (a.quota > 0 && a.off > a.quota) bad.push(rel + ' 满' + a.quota + '减' + a.off);
      }
    });
  });
  if (bad.length) err('券金额单位异常 ' + bad.length + ' 处（应为元口径，面额≤现价、门槛≥面额）：' + bad.slice(0, 3).join(' / '));
  else ok('券金额口径合规（卡面/比价行 ' + cards + ' 处，无 100× 虚高）');
}

console.log('[selfcheck] 完成：' + errors + ' 错误 / ' + warnings + ' 警告');
process.exit(errors > 0 ? 1 : 0);
