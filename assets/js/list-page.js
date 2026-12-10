/* ==========================================================================
   list-page.js · 小满券仓通用券列表页交互（browse / rank / category 三模式）
   —— 依 <body data-mode> 分支驱动，复用中台优惠券前台接口（当前数据源京东，后续可接多平台），纯静态、静默失败。
     · browse   ：paging 无关键词，无限「加载更多」分页浏览全部好物。非搜索 + 默认排序时走 keyset 游标（后端 couponKeyset.enable 开则回 hasMore/nextCursor，关则自动回退页码）。
     · rank     ：日 / 周 / 月榜单 tab，一次取 RANK_LIMIT=100 条后前端本地分页（后端无 page 参数）。
     · category ：paging?search=<data-kw>，关键词映射品类 + 加载更多。
   健壮性对齐 coupon-page.js：AbortController 超时 + 自增 token 丢弃过期响应 + 同参短时内存缓存。
   曝光埋点：券卡带 data-case，由 conversion.js 观察视口产出「曝光→点击」归因。
   防 CLS：卡片图带 width/height，配合 coupon.css 的 aspect-ratio 占位。
   排序：默认按「省钱力度」（券面额 + 折扣率）重排，兼顾券面额 / 到手价客户端重排（不改后端分页语义）。
   本地功能：券卡收藏星标（store.js）+ 骨架屏加载态 + 到手价区间前端筛选（browse/category）。
   ========================================================================== */
(function (global) {
  'use strict';

  var API_BASE = 'https://api.xuyiheng.com';
  var MAIN_URL = 'coupon.zangeng.com';
  var PREFIX = '/api/v1/front/coupon/jd';
  var PAGE_SIZE = 20;
  var RANK_LIMIT = 100;
  var TIMEOUT_MS = 12000;
  var CACHE_TTL = 30000;
  var Q = window.CouponQuality || {};
  function cleanResult(arr, opts) { return (Q.cleanList || function (a) { return a || []; })(arr, opts); }
  function dedupeResult(arr) { return (Q.dedupe || function (a) { return a || []; })(arr); }

  var doc = global.document;
  var body = doc.body;
  var mode = body.getAttribute('data-mode') || 'browse';
  var kw = body.getAttribute('data-kw') || '';
  var searchTerm = '';
  try { searchTerm = (new URLSearchParams(global.location.search).get('s') || '').trim(); } catch (e) { /* 忽略 */ }
  if (searchTerm && mode !== 'category') mode = 'browse'; // 榜单接口不支持搜索，自动切到分页浏览
  // 专题落地页（M10）：模板注入 window.__TOPIC__ 时补齐标题
  if (global.__TOPIC__) {
    if (global.__TOPIC__.title) doc.title = global.__TOPIC__.title + ' · 小满券仓';
    var tt = $('topicTitle'); if (tt) tt.textContent = global.__TOPIC__.title || '';
  }

  var state = { period: 'week', page: 1, hasMore: false, loading: false, sort: '', price: '', platform: '', disc: '', cats: [], search: searchTerm, list: [], rankAll: [], rankShown: 0, cursor: '', keyset: false };

  // keyset 游标深分页（05 §19.2 P1 · coupon P1-1）适用范围，与后端 keysetCursor.isKeysetSupported 逐字对齐：
  // 仅 browse 模式的「非搜索 + 默认排序（createTime 倒序）」一档。品类（data-kw 即 search）、榜单（/rank）
  // 与任何显式 sort（value/discount/expire/price*）都不在游标口径内 —— 后端对越界请求返回 keysetError 而非静默退化为页码，
  // 故前端必须自己挡在门外，越界一律走原页码分页。
  function keysetEligible() { return mode === 'browse' && !state.search && !kw && !state.sort; }

  var grid, statusEl, moreBtn, tabs, sortSelect, priceSelect, discSelect, catBar, countEl;
  var loadActions = {};
  var memCache = {};
  var viewToken = 0;
  // 折扣力度区间（券面额）：与价格区间并列的前端筛选，不改后端分页语义
  var DISCOUNT_LABELS = { ge50: '≥50元', d20_50: '20–50元', lt20: '<20元' };
  // 品类（与 category.html / cat/*.html 的 data-kw 对齐）：列表页可叠加筛选
  var CATEGORIES = [ [ '', '全部' ], [ 'digital', '手机数码' ], [ 'appliance', '家用电器' ], [ 'home', '家居生活' ], [ 'beauty', '美妆个护' ], [ 'baby', '母婴玩具' ], [ 'food', '食品生鲜' ], [ 'apparel', '服饰鞋包' ], [ 'pet', '宠物生活' ], [ 'stationery', '文具耗材' ], [ 'pc', '电脑办公' ], [ 'bags', '箱包配饰' ], [ 'outdoor', '运动户外' ] ];

  function $(id) { return doc.getElementById(id); }

  // 构建期快照：后端不可达时回退渲染（data/coupon-snapshot.json，nginx 已放行）
  var snapshotCache = null;
  var snapshotLoading = false;
  function loadSnapshot(done) {
    if (snapshotCache) { done(snapshotCache); return; }
    if (snapshotLoading) { return; }
    snapshotLoading = true;
    var ctrl = global.AbortController ? new global.AbortController() : null;
    var timer = global.setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } } }, TIMEOUT_MS);
    global.fetch('/data/coupon-snapshot.json', { cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (json) { global.clearTimeout(timer); snapshotCache = json || {}; done(snapshotCache); })
      .catch(function () { global.clearTimeout(timer); done(null); });
  }

  // 快照更新时间戳（兜底时告知用户数据有多旧）
  function snapStamp(snap) {
    try {
      var t = snap && snap.updatedAt ? new Date(snap.updatedAt) : null;
      if (!t || isNaN(t.getTime())) return '';
      var p = function (n) { return (n < 10 ? '0' : '') + n; };
      return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate()) + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
    } catch (e) { return ''; }
  }

  // 券到期时间解析：兼容时间戳（秒/毫秒）与日期字符串；解析不出返回 0
  function endMs(v) {
    if (v == null || v === '') return 0;
    if (typeof v === 'number') return v > 1e12 ? v : v * 1000;
    var s = String(v).trim();
    if (!s) return 0;
    if (/^\d+$/.test(s)) { var n = Number(s); return s.length >= 12 ? n : n * 1000; }
    var t = Date.parse(s.replace(/\.\d+/, '').replace(/-/g, '/'));
    return isNaN(t) ? 0 : t;
  }
  // 即将失效文案（3 天内）；无到期时间 / 已过期返回 ''
  function expireLabel(c) {
    var ms = endMs(c && c.couponEndTime);
    if (!ms) return '';
    var diff = ms - Date.now();
    if (diff <= 0) return '';
    var d = Math.ceil(diff / 86400000);
    return d <= 1 ? '即将到期' : (d + '天后失效');
  }

  // 即将失效排序权重（需求 4）：有未来到期时间者按到期早晚升序（越早越前）；无到期/已过期一律排最后。
  // 与 coupon-page.js 同口径。
  function expireRank(c) {
    var ms = endMs(c && c.couponEndTime);
    return (ms && ms > Date.now()) ? ms : Number.MAX_SAFE_INTEGER;
  }

  function safeUrl(u) {
    if (typeof u !== 'string') return '';
    var v = u.trim();
    if (/^https?:\/\//i.test(v)) return v;
    if (/^\/\//.test(v)) return 'https:' + v;
    return '';
  }

  function buildUrl(path, params) {
    var qs = [];
    params.forEach(function (p) { if (p[1] !== undefined && p[1] !== null && p[1] !== '') qs.push(p[0] + '=' + encodeURIComponent(p[1])); });
    qs.push('mainUrl=' + encodeURIComponent(MAIN_URL));
    return API_BASE + PREFIX + path + '?' + qs.join('&');
  }

  function cacheGet(url) {
    var c = memCache[url];
    if (c && (Date.now() - c.t) < CACHE_TTL) return c.data;
    return null;
  }

  function request(url, done, o) {
    o = o || {};
    if (o.cache) {
      var hit = cacheGet(url);
      if (hit) { done(null, hit); return; }
    }
    var ctrl = global.AbortController ? new global.AbortController() : null;
    var timer = global.setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } } }, TIMEOUT_MS);
    var opts = { cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    global.fetch(url, opts)
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (json) {
        global.clearTimeout(timer);
        var d = (json && json.data) || {};
        if (o.cache) memCache[url] = { t: Date.now(), data: d };
        done(null, d);
      })
      .catch(function (err) { global.clearTimeout(timer); done(err, null); });
  }

  function pickList(d) {
    if (!d) return [];
    if (Array.isArray(d.data)) return d.data;
    if (Array.isArray(d.list)) return d.list;
    if (Array.isArray(d)) return d;
    return [];
  }

  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // value（省钱力度）与构建期 build.js sortByValue 同口径：分数 = 券面额 + 折扣率×100，同分按到手价低者前
  function saveScore(c) {
    var off = Number(c.couponDiscount) || 0;
    var price = Number(c.price) || 0;
    return off > 0 ? off + (off / (price + off)) * 100 : 0;
  }

  function sortList(list) {
    if (!state.sort) return list;
    var arr = list.slice();
    if (state.sort === 'value') arr.sort(function (a, b) { var d = saveScore(b) - saveScore(a); return d !== 0 ? d : ((Number(a.price) || 0) - (Number(b.price) || 0)); });
    else if (state.sort === 'discount') arr.sort(function (a, b) { return (Number(b.couponDiscount) || 0) - (Number(a.couponDiscount) || 0); });
    else if (state.sort === 'expire') arr.sort(function (a, b) { return expireRank(a) - expireRank(b); });
    else if (state.sort === 'priceAsc') arr.sort(function (a, b) { return (Number(a.price) || 0) - (Number(b.price) || 0); });
    else if (state.sort === 'priceDesc') arr.sort(function (a, b) { return (Number(b.price) || 0) - (Number(a.price) || 0); });
    return arr;
  }

  // 平台筛选（数据带 platform 后才显示；京东/淘宝来源由中台归并时注入）
  function filterPlat(list) {
    if (!state.platform) return list;
    return list.filter(function (c) { return (c.platform || 'jd') === state.platform; });
  }
  function currentView() { return sortList(filterPlat(state.list).filter(matchPrice).filter(matchDiscount).filter(matchCategory)); }

  /* 组合筛选（平台/价格/排序）回写 URL：可分享、刷新保持；仅 browse/category */
  function syncUrl() {
    if (mode !== 'browse' && mode !== 'category') return;
    var p = new URLSearchParams(global.location.search);
    if (state.sort) p.set('sort', state.sort); else p.delete('sort');
    if (state.price) p.set('price', state.price); else p.delete('price');
    if (state.platform) p.set('plat', state.platform); else p.delete('plat');
    if (state.disc) p.set('disc', state.disc); else p.delete('disc');
    if (state.cats.length) p.set('cat', state.cats.join(',')); else p.delete('cat');
    var q = p.toString();
    try { global.history.replaceState(null, '', global.location.pathname + (q ? '?' + q : '')); } catch (e) {}
  }
  // 平台展示名（chip 标签用）
  var PLATFORM_LABELS = { jd: '京东', taobao: '淘宝', pdd: '拼多多', douyin: '抖音', other: '其他' };
  function ensurePlatBar() {
    if ($('cpPlat')) return;
    var host = global.document.querySelector('.cp-toolbar');
    if (!host) return;
    var bar = el('div', 'cp-plat');
    bar.id = 'cpPlat';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '平台筛选');
    bar.hidden = true;
    host.appendChild(bar);
  }
  // chip 按已加载数据里真实出现的平台生成：
  // 旧实现写死 京东/淘宝/拼多多，数据单一平台时多数 chip 恒为 0 成「死入口」。
  // 现在只渲染确有数据的平台；单一平台时整条收起（筛选无意义，避免假条目误导）。
  function rebuildPlatBar() {
    var bar = $('cpPlat');
    if (!bar) return;
    var seen = {};
    state.list.forEach(function (c) { if (c) seen[c.platform || 'jd'] = 1; });
    var plats = Object.keys(seen);
    if (plats.length <= 1) { bar.hidden = true; bar.innerHTML = ''; return; }
    if (state.platform && !seen[state.platform]) state.platform = ''; // 选中平台已不在数据里 → 回「全部」
    bar.hidden = false;
    bar.innerHTML = '';
    [ [ '', '全部' ] ].concat(plats.map(function (p) { return [ p, PLATFORM_LABELS[p] || p ]; })).forEach(function (o) {
      var b = el('button', 'cp-plat-chip' + (state.platform === o[0] ? ' is-active' : ''), o[1]);
      b.type = 'button';
      b.setAttribute('data-plat', o[0]);
      b.addEventListener('click', function () {
        state.platform = o[0];
        syncUrl();
        Array.prototype.forEach.call(bar.children, function (x) { x.classList.toggle('is-active', x.getAttribute('data-plat') === o[0]); });
        if (!state.list.length) return;
        // 榜单：筛选后回到第一页（rankView 自带 slice，避免把 100 条一次铺满）
        if (mode === 'rank') {
          state.rankShown = Math.min(PAGE_SIZE, rankFiltered().length);
          render(rankView(), false);
          updateRankMore();
          return;
        }
        render(currentView(), false);
      });
      bar.appendChild(b);
    });
  }

  /* 折扣力度筛选（动态注入 select，无需改每个 HTML；与价格区间并列） */
  function ensureDiscBar() {
    if (discSelect && discSelect.parentNode) return;
    var host = global.document.querySelector('.cp-toolbar-controls');
    if (!host) host = global.document.querySelector('.cp-toolbar');
    if (!host) return;
    var lab = el('label', 'cp-sort');
    lab.innerHTML = '<span class="cp-sort-label">折扣</span>';
    var sel = el('select', '', '');
    sel.id = 'listDiscount';
    sel.setAttribute('aria-label', '折扣力度筛选');
    [ [ '', '全部折扣' ] ].concat(Object.keys(DISCOUNT_LABELS).map(function (k) { return [ k, DISCOUNT_LABELS[k] ]; })).forEach(function (o) {
      var opt = el('option', '', o[1]); opt.value = o[0]; sel.appendChild(opt);
    });
    lab.appendChild(sel);
    host.appendChild(lab);
    discSelect = sel;
  }

  /* 品类叠加筛选（动态注入 chip 栏；仅当数据确有 category 字段才显示） */
  function ensureCatBar() {
    var bar = $('cpCat');
    if (bar) { rebuildCatBar(); return; }
    if (!hasCategoryField()) return;
    var host = global.document.querySelector('.cp-toolbar');
    if (!host) return;
    bar = el('div', 'cp-cat');
    bar.id = 'cpCat';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', '品类筛选');
    host.appendChild(bar);
    rebuildCatBar();
  }
  function rebuildCatBar() {
    var bar = $('cpCat');
    if (!bar) return;
    bar.innerHTML = '';
    CATEGORIES.forEach(function (o) {
      var b = el('button', 'cp-cat-chip' + (state.cats.indexOf(o[0]) >= 0 ? ' is-active' : ''), o[0] ? o[1] : '全部');
      b.type = 'button';
      b.setAttribute('data-cat', o[0]);
      b.addEventListener('click', function () {
        var v = o[0];
        if (!v) { state.cats = []; }
        else {
          var i = state.cats.indexOf(v);
          if (i >= 0) state.cats.splice(i, 1); else state.cats.push(v);
        }
        syncUrl();
        Array.prototype.forEach.call(bar.children, function (x) { x.classList.toggle('is-active', state.cats.indexOf(x.getAttribute('data-cat')) >= 0); });
        if (!state.list.length && !state.rankAll.length) return;
        if (mode === 'rank') { state.rankShown = Math.min(PAGE_SIZE, rankFiltered().length); render(rankView(), false); updateRankMore(); return; }
        render(currentView(), false);
      });
      bar.appendChild(b);
    });
  }

  function buildCard(c) {
    var a = el('a', 'cp-card');
    var link = safeUrl(c.clickURL) || safeUrl(c.couponUrl) || safeUrl(c.item_url);
    a.href = link || '#';
    if (link) { a.target = '_blank'; a.setAttribute('rel', 'sponsored noopener'); }
    else { a.classList.add('is-dead'); a.setAttribute('aria-disabled', 'true'); }
    // 平台色描边（京东红 / 淘宝橙）供 CSS 区分
    a.setAttribute('data-plat', c.platform === 'taobao' ? 'taobao' : c.platform === 'pdd' ? 'pdd' : 'jd');
    // 超值 / 火爆 飘带（按券面额力度）
    var off = Number(c.couponDiscount) || 0;
    if (off >= 100) a.appendChild(el('span', 'cp-hot cp-hot--fire', '火爆'));
    else if (off >= 50) a.appendChild(el('span', 'cp-hot', '超值'));
    var cid = String(c.tao_id || c._id || '');
    if (cid) a.setAttribute('data-case', 'coupon:' + cid);
    a.setAttribute('data-track', 'coupon_click');
    a.setAttribute('data-track-props', JSON.stringify({
      coupon_id: cid, title: c.title || '', mode: mode, period: mode === 'rank' ? state.period : '', kw: kw,
    }));
    var imgSrc = safeUrl(c.pict_url);
    if (imgSrc) {
      var img = el('img');
      img.alt = c.title || '';
      img.width = 300;
      img.height = 300;
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.onerror = function () { img.parentNode && img.parentNode.removeChild(img); };
      img.src = imgSrc;
      a.appendChild(img);
    }
    a.appendChild(el('span', 'cp-name', c.title || '优惠券'));
    var price = el('div', 'cp-price');
    var quota = Number(c.couponQuota) || 0;
    if (off > 0) price.appendChild(el('span', 'cp-off', quota > 0 ? ('满' + quota + '减' + off) : ('立减¥' + off)));
    var finalPrice = Number(c.price) || 0;
    if (finalPrice > 0) price.appendChild(el('span', 'cp-final', '¥' + finalPrice));
    // 限时倒计时（couponEndTime 24h 内实时刷新）；否则展示即将失效文案
    var end = endMs(c.couponEndTime);
    if (end) {
      var diff = end - Date.now();
      if (diff > 0 && diff <= 86400000) {
        var cd = el('span', 'cp-countdown', '');
        cd.setAttribute('data-end', String(end));
        price.appendChild(cd);
        startCountdown();
      } else {
        var exLabel = expireLabel(c);
        if (exLabel) price.appendChild(el('span', 'cp-expire', exLabel));
      }
    }
    a.appendChild(price);
    return a;
  }

  // 限时倒计时：全站单一定时器，每秒刷新所有 .cp-countdown（couponEndTime 24h 内券卡）
  var countdownStarted = false;
  function startCountdown() {
    if (countdownStarted) return;
    countdownStarted = true;
    setInterval(function () {
      var now = Date.now();
      var nodes = doc.querySelectorAll('.cp-countdown');
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        var end = Number(n.getAttribute('data-end')) || 0;
        var d = end - now;
        if (d <= 0) { n.textContent = '已结束'; n.classList.add('is-ended'); continue; }
        var p2 = function (x) { return (x < 10 ? '0' : '') + x; };
        var dd = Math.floor(d / 86400000);
        var hh = Math.floor((d % 86400000) / 3600000);
        var mm = Math.floor((d % 3600000) / 60000);
        var ss = Math.floor((d % 60000) / 1000);
        n.textContent = '⏱ ' + (dd > 0 ? (dd + '天 ') : '') + p2(hh) + ':' + p2(mm) + ':' + p2(ss);
      }
    }, 1000);
  }

  // 到手价区间前端筛选（性能小件）：仅对已加载集合过滤，不改后端分页语义
  function matchPrice(c) {
    if (!state.price) return true;
    var p = Number(c.price) || 0;
    if (state.price === 'lt50') return p > 0 && p < 50;
    if (state.price === 'p50_100') return p >= 50 && p < 100;
    if (state.price === 'p100_300') return p >= 100 && p < 300;
    if (state.price === 'gt300') return p >= 300;
    return true;
  }

  // 折扣力度（券面额）前端筛选
  function matchDiscount(c) {
    if (!state.disc) return true;
    var d = Number(c.couponDiscount) || 0;
    if (state.disc === 'ge50') return d >= 50;
    if (state.disc === 'd20_50') return d >= 20 && d < 50;
    if (state.disc === 'lt20') return d > 0 && d < 20;
    return true;
  }
  // 品类叠加筛选：仅当已加载数据确有 category 字段时才生效（fail-soft，避免无数据空栏误导）
  function matchCategory(c) {
    if (!state.cats.length) return true;
    var kw = ((c.category || '') + ' ' + (c.keywords || '') + ' ' + (c.title || '')).toLowerCase();
    return state.cats.some(function (cat) { return kw.indexOf(String(cat).toLowerCase()) >= 0; });
  }
  function hasCategoryField() {
    return state.list.some(function (c) { return c && c.category; }) ||
           state.rankAll.some(function (c) { return c && c.category; });
  }

  // 收藏星标（store.js 提供）：运行时卡与预渲染卡同一套交互
  function attachStar(cardEl, c) {
    if (!global.CouponStore) return;
    var link = safeUrl(c.clickURL) || safeUrl(c.couponUrl) || safeUrl(c.item_url);
    var cid = String(c.tao_id || c._id || '') || link;
    if (!cid) return;
    global.CouponStore.attachStar(cardEl, {
      id: cid, t: c.title || '', img: safeUrl(c.pict_url), url: link || '',
      price: Number(c.price) || 0, quota: Number(c.couponQuota) || 0, off: Number(c.couponDiscount) || 0,
    });
  }

  // 骨架屏：重置加载时先占位，避免空白跳变
  function showSkeleton(n) {
    grid.innerHTML = '';
    for (var i = 0; i < n; i++) {
      var s = el('div', 'cp-skeleton');
      s.setAttribute('aria-hidden', 'true');
      s.appendChild(el('div', 'cp-sk-img'));
      s.appendChild(el('div', 'cp-sk-line'));
      s.appendChild(el('div', 'cp-sk-line is-short'));
      grid.appendChild(s);
    }
  }

  function render(list, append) {
    rebuildPlatBar();
    ensureCatBar();
    rebuildCatBar();
    updateListCount();
    if (!append) grid.innerHTML = '';
    if (!list.length) {
      if (!append) { showStatus(state.price && state.list.length ? '已加载的券里没有符合该价格区间的，试试更大区间或加载更多。' : '暂无优惠券，换个关键词或稍后再试。'); }
      return;
    }
    hideStatus();
    list.forEach(function (c) { var card = buildCard(c); grid.appendChild(card); attachStar(card, c); });
    if (global.Conv && global.Conv.reobserve) global.Conv.reobserve();
  }

  // 统计文案（诚实口径，审计 line 852）：rank 区分「全站在架」（本周期去重后在架全集）与
  // 「当前列表」（按平台/价格筛选后条数）；browse/category 仅显示真实结果数，不复用「全站在架」虚高口径
  function updateListCount() {
    if (!countEl) return;
    if (mode === 'rank') {
      var total = (state.rankAll || []).length;
      if (!total) { countEl.hidden = true; return; }
      var filtered = rankFiltered().length;
      countEl.hidden = false;
      countEl.textContent = state.platform
        ? ('当前列表 ' + filtered + ' 张 · 全站在架 ' + total + ' 张（已按平台筛选）')
        : ('全站在架 ' + total + ' 张');
      return;
    }
    var k = (state.list || []).length;
    if (!k) { countEl.hidden = true; return; }
    countEl.hidden = false;
    countEl.textContent = '正在展示 ' + k + ' 张优惠券';
  }

  function showStatus(text, retryFn) {
    statusEl.textContent = text;
    statusEl.hidden = false; statusEl.classList.add('ui-state'); statusEl.dataset.state = (statusEl.getAttribute('aria-busy') === 'true') ? 'loading' : (retryFn ? 'error' : (statusEl.classList.contains('is-fallback') ? 'offline' : 'empty'));
    statusEl.setAttribute('aria-busy', 'false');
    var old = $('listRetry');
    if (old) old.parentNode && old.parentNode.removeChild(old);
    if (retryFn) {
      var btn = el('button', 'btn btn-ghost cp-retry ui-btn', '重试');
      btn.id = 'listRetry';
      btn.type = 'button';
      btn.addEventListener('click', function () { retryFn(); });
      statusEl.appendChild(doc.createElement('br'));
      statusEl.appendChild(btn);
    }
  }

  function hideStatus() {
    statusEl.hidden = true;
    statusEl.setAttribute('aria-busy', 'false');
    var old = $('listRetry');
    if (old) old.parentNode && old.parentNode.removeChild(old);
  }

  // 后端不可达、用构建快照兜底时：灰化券卡 + 状态区加警示样式（快照券可能已失效，提示用户核对）
  function markStale(on) {
    if (grid) grid.classList.toggle('is-stale', !!on);
    if (statusEl) statusEl.classList.toggle('is-fallback', !!on);
  }

  function setLoading(on, quiet) {
    state.loading = on;
    if (moreBtn) moreBtn.disabled = on;
    statusEl.setAttribute('aria-busy', on ? 'true' : 'false');
    if (on && !quiet) showStatus('加载中…');
  }

  // 榜单本地分页：一次取满 RANK_LIMIT 条存 rankAll，rankShown 控制已展示条数（筛选/排序作用于全量后截断）
  function rankFiltered() { return sortList(filterPlat(state.rankAll).filter(matchPrice).filter(matchDiscount).filter(matchCategory)); }
  function rankView() { return rankFiltered().slice(0, state.rankShown); }
  function updateRankMore() {
    if (!moreBtn || mode !== 'rank') return;
    var left = rankFiltered().length - state.rankShown;
    if (left > 0) {
      moreBtn.hidden = false;
      moreBtn.textContent = '加载更多';
    } else {
      moreBtn.hidden = true;
      moreBtn.textContent = '加载更多';
    }
    global.setTimeout(tryAutoMore, 350);
  }
  // 榜单接口会返回同一商品的多个不同券（同 pict_url/title、不同 tao_id），按商品身份去重，避免前排全是同一件
  function dedupeCoupons(arr) {
    if (Q.dedupe) return Q.dedupe(arr);
    var seen = Object.create(null);
    return (arr || []).filter(function (c) {
      var key = String(c.pict_url || c.title || c.item_url || c.couponUrl || '').trim();
      if (!key || seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }
  function setRankData(list) {
    state.rankAll = dedupeCoupons(cleanResult(list, { keepOrder: true }));
    state.rankShown = Math.min(PAGE_SIZE, state.rankAll.length);
    state.list = state.rankAll;
    render(rankView(), false);
    updateRankMore();
  }

  // rank：日 / 周 / 月榜单
  function loadRank(period) {
    var token = ++viewToken;
    state.period = period;
    state.rankAll = [];
    state.rankShown = 0;
    if (moreBtn) moreBtn.hidden = true;
    showSkeleton(8);
    setLoading(true, true);
    var action = loadActions.rank = function () { loadRank(period); };
    var url = buildUrl('/rank', [ [ 'period', period ], [ 'limit', RANK_LIMIT ] ]);
    markStale(false);
    request(url, function (err, d) {
      if (token !== viewToken) return;
      setLoading(false);
      if (err) {
        loadSnapshot(function (snap) {
          var arr = snap && snap.rank && (snap.rank[period] || []);
          if (arr && arr.length) {
            setRankData(arr);
            markStale(true);
            showStatus('⚠ 实时数据暂时不可用，已用构建快照兜底（' + snapStamp(snap) + '）的' + ({ day: '日', week: '周', month: '月' }[period] || '') + '榜，券可能已失效，下单前请核对。');
          } else {
            showStatus('加载失败，请稍后重试。', action);
          }
        });
        return;
      }
      setRankData(pickList(d));
    }, { cache: true });
  }

  // browse / category：分页 + 加载更多
  // 游标优先（05 §19.2 P1）：browse「非搜索 + 默认排序」时首屏就按 keyset=1 取游标，续页带 cursor；
  // 其余（品类搜索 / 榜单 / 任何显式 sort）与后端开关未开时，自动回退到原页码分页。
  function loadPaging(reset) {
    var token = reset ? ++viewToken : viewToken;
    var eligible = keysetEligible();
    if (reset) {
      state.page = 1;
      state.list = [];
      state.cursor = '';
      // 首屏乐观按游标口径请求（首页 keyset=1）；回调按响应体 d.keyset 判定后端是否真的走了游标
      state.keyset = eligible;
      showSkeleton(8); setLoading(true, true);
    }
    else setLoading(true);
    var action = loadActions.paging = function () { loadPaging(reset); };
    var params = [ [ 'pageSize', PAGE_SIZE ] ];
    // 首屏乐观按游标请求；若后端开关未开而回了页码结构，回调会把 state.keyset 锁为 false，续页即改走下面页码分支（不重发游标导致拿同一页）
    if (eligible && state.keyset) {
      // 游标口径不传 page：首页 keyset=1、续页 cursor=<上页 nextCursor>
      if (reset || !state.cursor) params.push([ 'keyset', '1' ]);
      else params.push([ 'cursor', state.cursor ]);
    } else {
      params.push([ 'page', state.page ]);
      // 非「默认(createTime 倒序)」排序时向后端透传真实排序值（discount=券值优先 / expire=即将失效），由后端保证分页语义
      if (state.sort) params.push([ 'sort', state.sort ]);
      if (state.search) params.unshift([ 'search', state.search ]);
      else if (mode === 'category' && kw) params.unshift([ 'search', kw ]);
    }
    var url = buildUrl('/paging', params);
    markStale(false);
    request(url, function (err, d) {
      if (reset && token !== viewToken) return;
      setLoading(false);
      if (err) {
        loadSnapshot(function (snap) {
          var arr = [];
          if (mode === 'category') arr = (snap && snap.category && (snap.category[kw] || [])) || [];
          else arr = (snap && snap.browse) || [];
          if (arr.length) {
            state.page = 1;
            state.keyset = false;
            state.cursor = '';
            state.list = dedupeResult(cleanResult(arr));
            var appendMode = false;
            render(currentView(), false);
            markStale(true);
            state.hasMore = false;
            if (moreBtn) moreBtn.hidden = true;
            showStatus('⚠ 实时数据暂时不可用，已用构建快照兜底（' + snapStamp(snap) + '），券可能已失效，下单前请核对。');
          } else {
            showStatus('加载失败，请稍后重试。', action);
          }
        });
        return;
      }
      // 后端可能因 couponKeyset.enable 关而回页码结构：首屏探测并锁定本页会话模式，之后续页口径保持一致
      var isKeyset = !!(d && d.keyset === true && !d.keysetError);
      if (reset && eligible && !isKeyset) state.keyset = false;
      var list = dedupeResult(cleanResult(pickList(d)));
      state.list = state.list.concat(list);
      // 排序生效时追加也全量重排保序；无排序时维持新一页追加
      var appendMode = !reset && !state.sort;
      render(sortList(filterPlat(appendMode ? list : state.list).filter(matchPrice).filter(matchDiscount).filter(matchCategory)), appendMode);
      if (state.keyset && isKeyset) {
        // 游标口径：判据从 count 改为 hasMore，且只有拿到 nextCursor 才允许继续翻
        state.cursor = d.nextCursor || '';
        state.hasMore = !!d.hasMore && !!state.cursor;
      } else {
        var count = Number(d && d.count) || 0;
        state.hasMore = state.page * PAGE_SIZE < count;
      }
      if (moreBtn) moreBtn.hidden = !(state.hasMore && list.length);
      global.setTimeout(tryAutoMore, 350);
    }, { cache: false });
  }

  function setActiveTab(period) {
    if (!tabs) return;
    var activeTabId = null;
    Array.prototype.forEach.call(tabs.children, function (t) {
      var active = t.getAttribute('data-period') === period;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
      t.tabIndex = active ? 0 : -1;
      if (active) activeTabId = t.id;
    });
    if (activeTabId && grid) grid.setAttribute('aria-labelledby', activeTabId);
  }

  // P1 无限滚动：观察「加载更多」按钮进入视口即自动触发既有 handler（保留按钮本身，
  // 兼容不支持 IntersectionObserver 或偏好手动的场景）。browse/category 走分页、rank 走本地追加。
  var autoMoreIO = null;
  function tryAutoMore() {
    if (!moreBtn || moreBtn.hidden || state.loading) return;
    if (mode !== 'rank' && !state.hasMore) return;
    if (!global.IntersectionObserver) return;
    var rect = moreBtn.getBoundingClientRect();
    var vh = global.innerHeight || doc.documentElement.clientHeight || 800;
    if (rect.top - vh > 600) return; // 仍离视口较远，交给 IO 自然相交再触发，避免过早拉取
    moreBtn.click();
  }
  function initAutoMore() {
    if (!moreBtn || !global.IntersectionObserver || autoMoreIO) return;
    autoMoreIO = new global.IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) { if (entries[i].isIntersecting) tryAutoMore(); }
    }, { rootMargin: '600px 0px' });
    autoMoreIO.observe(moreBtn);
  }

  function init() {
    grid = $('listGrid'); statusEl = $('listState'); moreBtn = $('listMore'); if (moreBtn) moreBtn.classList.add('ui-btn');
    // 诚实统计文案落点（审计 line 852）：动态注入独立计数元素，避免逐个改 25 个列表页 HTML
    countEl = $('listCount');
    if (!countEl && grid && grid.parentNode) {
      countEl = doc.createElement('div');
      countEl.id = 'listCount';
      countEl.className = 'cp-count';
      countEl.setAttribute('role', 'status');
      countEl.setAttribute('aria-live', 'polite');
      countEl.style.cssText = 'margin:10px 2px;color:#6b7280;font-size:13px;';
      countEl.hidden = true;
      grid.parentNode.insertBefore(countEl, grid);
    }
    if (searchTerm && grid && grid.parentNode) {
      var chipBox = doc.createElement('div');
      chipBox.className = 'cp-search-chip';
      chipBox.style.cssText = 'margin:10px 2px;font-size:13px;';
      chipBox.appendChild(doc.createTextNode('搜索：' + searchTerm + ' '));
      var clear = doc.createElement('a');
      clear.href = global.location.pathname;
      clear.textContent = '清除';
      chipBox.appendChild(clear);
      grid.parentNode.insertBefore(chipBox, grid);
    }
    var gsf = $('cpGlobalSearch');
    if (gsf) gsf.addEventListener('submit', function (e) {
      e.preventDefault();
      var input = gsf.querySelector('input');
      var v = input ? String(input.value || '').trim() : '';
      global.location.href = '/index.html?s=' + encodeURIComponent(v);
    });
    tabs = $('rankTabs'); sortSelect = $('listSort'); priceSelect = $('listPrice'); discSelect = $('listDiscount');
    if (!grid || !statusEl) return;
    ensurePlatBar();
    ensureDiscBar();
    // 默认排序跟随 select 初始选中项（省钱力度↓），与预渲染顺序一致
    if (sortSelect) state.sort = sortSelect.value || '';
    // 从 URL 恢复组合筛选（刷新/分享链接保持一致）：先于首次 render
    var usp = new URLSearchParams(global.location.search);
    var uSort = usp.get('sort'), uPrice = usp.get('price'), uPlat = usp.get('plat');
    var uDisc = usp.get('disc'), uCat = usp.get('cat');
    if (uSort && sortSelect) { sortSelect.value = uSort; state.sort = uSort; }
    if (uPrice && priceSelect) { priceSelect.value = uPrice; state.price = uPrice; }
    if (uPlat) state.platform = uPlat;
    if (uDisc && discSelect) { discSelect.value = uDisc; state.disc = uDisc; }
    if (uCat) state.cats = uCat.split(',').filter(Boolean);

    if (sortSelect) {
      sortSelect.addEventListener('change', function () {
        state.sort = sortSelect.value;
        syncUrl();
        if (!state.list.length) return;
        // 榜单排序变化回到第一页，避免已展开条数显得「越排越少」
        if (mode === 'rank') {
          state.rankShown = Math.min(PAGE_SIZE, state.rankAll.length);
          render(rankView(), false);
          updateRankMore();
          return;
        }
        // 排序语义由后端保证（browse 各档命中不同索引/过滤，客户端只重排已加载页会拿到错序或漏数据）：
        // 切换排序一律重拉首页，browse「默认」档据此进入 keyset 游标口径
        loadPaging(true);
      });
    }

    if (priceSelect) {
      priceSelect.addEventListener('change', function () {
        state.price = priceSelect.value;
        syncUrl();
        if (!state.list.length) return;
        if (mode === 'rank') {
          state.rankShown = Math.min(PAGE_SIZE, state.rankAll.length);
          render(rankView(), false);
          updateRankMore();
          return;
        }
        render(currentView(), false);
      });
    }

    if (discSelect) {
      discSelect.addEventListener('change', function () {
        state.disc = discSelect.value;
        syncUrl();
        if (!state.list.length && !state.rankAll.length) return;
        if (mode === 'rank') { state.rankShown = Math.min(PAGE_SIZE, rankFiltered().length); render(rankView(), false); updateRankMore(); return; }
        render(currentView(), false);
      });
    }

    if (mode === 'rank') {
      if (tabs) {
        Array.prototype.forEach.call(tabs.children, function (t) {
          t.addEventListener('click', function () {
            var period = t.getAttribute('data-period');
            setActiveTab(period);
            loadRank(period);
          });
        });
        tabs.addEventListener('keydown', function (e) {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          var items = Array.prototype.slice.call(tabs.children);
          var idx = items.indexOf(doc.activeElement);
          if (idx < 0) return;
          var next = e.key === 'ArrowRight' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
          items[next].focus();
          items[next].click();
          e.preventDefault();
        });
      }
      // 榜单加载更多：本地分页追加（后端无 page 参数，已一次取满 RANK_LIMIT 条）
      if (moreBtn) {
        moreBtn.addEventListener('click', function () {
          if (state.loading) return;
          var total = rankFiltered().length;
          if (state.rankShown >= total) return;
          var prev = state.rankShown;
          state.rankShown = Math.min(prev + PAGE_SIZE, total);
          render(rankView().slice(prev), true);
          updateRankMore();
        });
      }
      var initial = 'week';
      if (tabs && tabs.querySelector('.is-active')) initial = tabs.querySelector('.is-active').getAttribute('data-period') || 'week';
      setActiveTab(initial);
      loadRank(initial);
      initAutoMore();
      return;
    }

    // browse / category
    if (moreBtn) {
      moreBtn.addEventListener('click', function () {
        if (state.loading || !state.hasMore) return;
        if (!state.keyset) state.page += 1; // 游标口径靠 cursor 续页，不推进页码；页码口径才 +1
        loadPaging(false);
      });
    }
    loadPaging(true);
    initAutoMore();
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
