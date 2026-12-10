/* ==========================================================================
   coupon-page.js · 小满券仓领券中心页交互（coupon.zangeng.com）
   —— 动态请求后端优惠券接口（当前数据源京东，京东 / 淘宝等多平台可后续接入），支持：每日精选（手选池）、日/周/月榜单、关键词搜索 + 分页加载更多。
   所有请求携带 mainUrl，经后端 sourceGuard 放行（本站域须已登记，见 main-api scripts/register-static-projects.js）。
   静默失败：接口异常 / 空数据都不报错，给出友好空态（并提供「重试」）。

   健壮性（C3）：AbortController 超时 + 自增 token 丢弃过期响应（防切 tab/搜索乱序覆盖）+ 同参短时内存缓存。
   曝光埋点（C2）：券卡带 data-case，由 conversion.js 观察视口产出「曝光→点击」归因。
   防 CLS（C4）：卡片图带 width/height，配合 coupon.css 的 aspect-ratio 占位。
   排序透出（C8）：默认按「省钱力度」（券面额 + 折扣率）重排，兼顾券面额 / 到手价客户端排序（低成本，不改后端分页语义）。
   本地功能：券卡收藏星标 + 骨架屏加载态；?s=关键词 直达搜索；搜索历史由 store.js 落 localStorage。
   ========================================================================== */
(function (global) {
  'use strict';

  var API_BASE = 'https://api.xuyiheng.com';
  var MAIN_URL = 'coupon.zangeng.com';
  var PREFIX = '/api/v1/front/coupon/jd';
  var PAGE_SIZE = 20;
  // 榜单后端单次上限 100（服务端 cap），一次取满后前端本地分页，避免依赖后端不存在的 page 参数
  var RANK_LIMIT = 100;
  var TIMEOUT_MS = 12000;   // 单请求超时，超时中断并给出可重试错误态
  var CACHE_TTL = 30000;    // 同参结果短时内存缓存（切 tab 回来不重复打后端）
  var SEARCH_PAGE_SIZE = 100; // 搜索一次取满（后端上限 100），本地按相关性重排后分页
  var Q = window.CouponQuality || {};
  function cleanResult(arr, opts) { return (Q.cleanList || function (a) { return a || []; })(arr, opts); }
  function dedupeResult(arr) { return (Q.dedupe || function (a) { return a || []; })(arr); }

  var state = {
    mode: 'rank', period: 'week', search: '', page: 1, hasMore: false, loading: false,
    sort: '', platform: '', price: '', disc: '', category: '',
    list: [], rankAll: [], rankShown: 0, searchAll: [], searchShown: 0
  };

  var grid, statusEl, moreBtn, tabs, searchForm, searchInput, sortSelect;
  var recGrid, recSection;
  var loadActions = {}; // name -> function，供错误态「重试」复用最近一次加载动作

  // 短时内存缓存：url -> { t, data }
  var memCache = {};
  // 竞态令牌：每次触发一次「视图级」加载就自增，回调仅当令牌仍为最新时才落 DOM
  var viewToken = 0;
  // 已缓存热搜词（loadHotWords 填充），供输入联想子串匹配
  var hotWords = [];

  var doc = global.document; // 本模块多处用裸 doc 建 DOM（Top10/热搜词/氛围条/sparkline），口径同 drops-page.js/detail-page.js
  function $(id) { return global.document.getElementById(id); }

  // 构建期快照：后端不可达时回退渲染最近一次成功取到的券（data/coupon-snapshot.json，nginx 已放行）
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
  // 与 list-page.js 同口径。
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

  /**
   * 带超时与内存缓存的请求（C3）
   * @param {string} url
   * @param {Function} done - (err, data)
   * @param {Object} [o] - { cache:boolean } cache=true 时命中/写入短时内存缓存
   */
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

  // 归一各接口返回的数组：random→{data:[]}, rank→{list:[]}, paging→{list:[]}
  function pickList(d) {
    if (!d) return [];
    if (Array.isArray(d.data)) return d.data;
    if (Array.isArray(d.list)) return d.list;
    if (Array.isArray(d)) return d;
    return [];
  }

  function el(tag, cls, text) {
    var e = global.document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // 客户端排序（C8）：不改动后端分页/榜单语义，仅对已加载集合重排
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
  function matchPrice(c) {
    if (!state.price) return true;
    var p = Number(c.price) || 0;
    if (state.price === 'lt50') return p < 50;
    if (state.price === 'p50_100') return p >= 50 && p < 100;
    if (state.price === 'p100_300') return p >= 100 && p < 300;
    if (state.price === 'gt300') return p >= 300;
    return true;
  }
  function matchDiscount(c) {
    if (!state.disc) return true;
    var off = Number(c.couponDiscount) || 0;
    var quota = Number(c.couponQuota) || 0;
    var rate = quota > 0 ? (off / quota) * 100 : 0;
    if (state.disc === 'ge50') return rate >= 50;
    if (state.disc === 'd20_50') return rate >= 20 && rate < 50;
    if (state.disc === 'lt20') return rate < 20 || quota <= 0;
    return true;
  }
  var CAT_KW = {
    digital: '手机', appliance: '家电', home: '收纳', beauty: '面霜', baby: '儿童', food: '零食',
    apparel: '女装', pet: '猫粮', pc: '笔记本', audio: '耳机', kitchen: '电饭煲', furniture: '书桌',
    outdoor: '跑步', shoes: '运动鞋', bags: '双肩包', auto: '车载', stationery: '打印',
    medicine: '保健', game: '游戏', laundry: '洗衣液', 'gaming-chair': '电脑椅'
  };
  function matchCategory(c) {
    if (!state.category) return true;
    var kw = CAT_KW[state.category] || state.category;
    var text = String(c.title || '') + ' ' + String(c.category || '') + ' ' + String(c.keywords || '');
    return text.indexOf(kw) >= 0;
  }
  function applyFilters(list) {
    return list.filter(matchPrice).filter(matchDiscount).filter(matchCategory);
  }
  function currentView() { return sortList(applyFilters(filterPlat(state.list))); }
  function searchView() { return applyFilters(filterPlat(state.searchAll)).slice(0, state.searchShown); }
  function updateSearchMore() {
    if (!moreBtn || state.mode !== 'search') return;
    var left = applyFilters(filterPlat(state.searchAll)).length - state.searchShown;
    moreBtn.hidden = left <= 0;
    moreBtn.textContent = '加载更多';
  }

  // 猜你喜欢（M1）：基于本地 recent + searches 信号，对 /random 池做子串匹配重排
  function tokenizeTerm(term) {
    var out = [];
    var t = String(term || '').trim().toLowerCase();
    if (!t) return out;
    out.push(t);
    var cjk = t.replace(/[a-z0-9\s]/gi, '');
    for (var i = 0; i + 2 <= cjk.length; i++) out.push(cjk.slice(i, i + 2)); // CJK 二元分词
    return out;
  }
  function buildTermScores(terms) {
    var map = {};
    terms.forEach(function (term) {
      tokenizeTerm(term).forEach(function (tok) {
        if (tok.length < 2) return;
        map[tok] = (map[tok] || 0) + 1;
      });
    });
    return map;
  }
  function matchScore(title, tokenMap) {
    var t = String(title || '').toLowerCase();
    var s = 0;
    for (var tok in tokenMap) { if (t.indexOf(tok) >= 0) s += tokenMap[tok]; }
    return s;
  }

  /* ---------------- WO-189 P3 · 协同过滤二阶召回（可选离线产物） ----------------
     data/cooccurrence.json 由 scripts/train-cooccurrence.js 从真实 device-events 训练得到。
     硬约束：产物缺失 / enabled=false / sampleCount < CO_MIN_SAMPLES → 显式「样本不足则不启用」，
     现行 /recommend + /random 内容召回 + 重排兜底链完全不变。
     启用时：用 seenIds() 作种子做二阶召回（种子 → 共现邻居），只从已获取的真实券池解析成卡片，
     与内容召回结果合并去重；绝不凭空生成券对象或点击数据。 */
  var CO_URL = '/data/cooccurrence.json';
  var CO_MIN_SAMPLES = 50;
  var CO_TIMEOUT_MS = 2500;
  var coState = { status: 'idle', data: null, waiters: [] };
  var coPool = Object.create(null); // id(tao_id/_id) -> 真实券对象

  function loadCooccurrence(done) {
    if (coState.status === 'done') { done(coState.data); return; }
    if (coState.status === 'loading') { coState.waiters.push(done); return; }
    if (!global.fetch) { coState.status = 'done'; coState.data = null; done(null); return; }
    coState.status = 'loading';
    var ctrl = global.AbortController ? new global.AbortController() : null;
    var timer = global.setTimeout(function () { if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } } }, CO_TIMEOUT_MS);
    var opts = { cache: 'no-store' };
    if (ctrl) opts.signal = ctrl.signal;
    global.fetch(CO_URL, opts)
      .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
      .then(function (json) { coState.data = (json && typeof json === 'object') ? json : null; })
      .catch(function () { coState.data = null; })
      .then(function () {
        global.clearTimeout(timer);
        coState.status = 'done';
        var ws = coState.waiters.slice(); coState.waiters.length = 0;
        for (var i = 0; i < ws.length; i++) ws[i](coState.data);
      });
  }

  // 显式判定：产物缺失 / 训练侧标记禁用 / 样本量不足 → 不启用（保持现行链）
  function cooccurrenceEnabled(co) {
    if (!co || co.enabled === false) return false;
    var n = Number(co.sampleCount) || 0;
    if (n < CO_MIN_SAMPLES) return false;
    var m = co.cooccurrence;
    return !!(m && typeof m === 'object' && Object.keys(m).length);
  }

  function indexPool(list) {
    (Array.isArray(list) ? list : []).forEach(function (c) {
      if (!c) return;
      [ c.tao_id, c._id ].forEach(function (k) {
        var id = String(k || '');
        if (id && !coPool[id]) coPool[id] = c;
      });
    });
  }

  // 二阶召回：seed(seenIds) → 共现邻居（按权重聚合）→ 在真实券池里解析出券对象
  function coRecall(seen, co, baseList, limit) {
    var seeds = Object.keys(seen || {});
    if (!seeds.length) return [];
    var scores = Object.create(null);
    seeds.forEach(function (seed) {
      var row = co.cooccurrence[seed];
      if (!row || typeof row !== 'object') return;
      Object.keys(row).forEach(function (nid) {
        if (!nid || nid === seed) return;
        var w = Number(row[nid]) || 0;
        if (w > 0) scores[nid] = (scores[nid] || 0) + w;
      });
    });
    var ranked = Object.keys(scores).sort(function (a, b) { return scores[b] - scores[a] || a.localeCompare(b); });
    var taken = Object.create(null);
    (baseList || []).forEach(function (c) {
      var a = String(c.tao_id || c._id || ''), b = String(c._id || '');
      if (a) taken[a] = 1;
      if (b) taken[b] = 1;
    });
    seeds.forEach(function (s) { taken[s] = 1; }); // 已看过的不再推
    var out = [];
    for (var i = 0; i < ranked.length && out.length < limit; i++) {
      var id = ranked[i];
      if (taken[id]) continue;
      var c = coPool[id];
      if (!c) continue; // 只召回真实券池里存在的 id，不编造卡片
      taken[id] = 1;
      out.push(c);
    }
    return out;
  }

  // 现行内容召回结果先原样渲染（不因共现产物延迟），随后仅在「有样本且启用」时追加合并去重
  function finalizeRecommend(list, terms, seen) {
    indexPool(list);
    renderRecommend(list);
    loadCooccurrence(function (co) {
      var st = state.co || (state.co = {});
      st.sampleCount = co ? (Number(co.sampleCount) || 0) : 0;
      st.minSamples = CO_MIN_SAMPLES;
      st.enabled = cooccurrenceEnabled(co);
      st.reason = !co ? '产物不存在' : (co.enabled === false ? '产物标记 enabled=false'
        : (st.sampleCount < CO_MIN_SAMPLES ? '样本不足则不启用' : ''));
      if (!st.enabled) return; // 显式：样本不足则不启用，现行结果不再改动
      var extra = coRecall(seen, co, list, 4);
      if (!extra.length) return;
      renderRecommend(list.concat(extra).slice(0, 14));
    });
  }

  function loadRecommend() {
    if (!recGrid || !recSection || !global.CouponStore) return;
    var terms = global.CouponStore.recommendTerms();
    if (!terms.length) { recSection.hidden = true; return; }
    var seen = global.CouponStore.seenIds();
    var seenStr = Object.keys(seen).join(',');
    indexPool(state.list); indexPool(state.rankAll);
    loadCooccurrence(function () {}); // WO-189 P3：并行预热共现产物（缺省静默降级）
    // 首选后端召回（全手选池内容召回 + 热度）；失败或空则回落本地 /random 重排兜底
    var rUrl = buildUrl('/recommend', [ [ 'terms', terms.slice(0, 8).join(',') ], [ 'seen', seenStr ], [ 'limit', 10 ] ]);
    request(rUrl, function (err, d) {
      var list = err ? [] : pickList(d);
      if (list.length) { finalizeRecommend(list, terms, seen); return; }
      recommendFallback(terms, seen);
    }, { cache: true });
  }

  // 本地兜底：命中后端失败/空时，沿用原「/random 50 池 + 子串匹配重排」
  function recommendFallback(terms, seen) {
    var tokenMap = buildTermScores(terms);
    var url = buildUrl('/random', [ [ 'limit', 50 ] ]);
    request(url, function (err, d) {
      if (err) { recSection.hidden = true; return; }
      var scored = [];
      var pool = pickList(d);
      indexPool(pool); // WO-189 P3：把 /random 真实券池登记进候选池，供共现邻居解析
      pool.forEach(function (c) {
        var cid = String(c.tao_id || c._id || '');
        if (seen[cid]) return;
        var s = matchScore(c.title || '', tokenMap);
        if (s <= 0) return;
        scored.push({ c: c, s: s });
      });
      scored.sort(function (a, b) { return b.s - a.s; });
      var top = scored.slice(0, 10).map(function (x) { return x.c; });
      if (!top.length) { recSection.hidden = true; return; }
      finalizeRecommend(top, terms, seen);
    }, { cache: true });
  }

  function renderRecommend(top) {
    if (!top || !top.length) { recSection.hidden = true; return; }
    recSection.hidden = false;
    recGrid.innerHTML = '';
    top.forEach(function (c) { var card = buildCard(c); recGrid.appendChild(card); attachStar(card, c); });
    if (global.Conv && global.Conv.reobserve) global.Conv.reobserve();
  }

  // 热搜词（M6）：服务端 Redis zset 计数 TopN，渲染「大家都在搜」+ 供输入联想复用
  // 取 30 条缓存进 hotWords（联想用），「大家都在搜」仅展示前 8 条
  function loadHotWords() {
    var box = $('cpHotWords');
    var url = buildUrl('/hotwords', [ [ 'limit', 30 ] ]);
    request(url, function (err, d) {
      if (err) return;
      var list = (d && d.list) || [];
      hotWords = list.map(function (h) { return (h && h.word) || ''; }).filter(Boolean);
      if (!box) return;
      if (!hotWords.length) { box.hidden = true; return; }
      box.hidden = false;
      box.innerHTML = '';
      hotWords.slice(0, 8).forEach(function (word) {
        var a = doc.createElement('button');
        a.type = 'button'; a.className = 'cp-his-chip';
        a.textContent = word;
        a.setAttribute('data-track', 'coupon_search');
        a.setAttribute('data-track-props', JSON.stringify({ type: 'hotword', word: word }));
        a.addEventListener('click', function () { applySearch(word); });
        box.appendChild(a);
      });
    }, { cache: true });
  }

  // 统一「选词即搜」入口：回填输入框 + 记历史 + 触发搜索（热搜词 chip / 输入联想 / URL 直达共用）
  function applySearch(word) {
    word = String(word || '').trim();
    if (!word) return;
    state.search = word;
    if (searchInput) searchInput.value = word;
    setActiveTab('');
    if (global.CouponStore) global.CouponStore.pushSearch(word);
    loadSearch(true);
    renderHistory();
    hideSuggest();
  }

  /* ---------------- 输入联想（需求 4）：输入时按子串匹配已缓存热搜词，下拉候选可点选 ---------------- */
  var suggestBox = null;
  function ensureSuggestBox() {
    if (suggestBox || !searchForm) return suggestBox;
    suggestBox = el('div', 'cp-suggest');
    suggestBox.setAttribute('role', 'listbox');
    suggestBox.setAttribute('aria-label', '搜索联想');
    suggestBox.hidden = true;
    // 相对定位挂到搜索表单下（表单已有 .cp-search 样式；无则退回 body 末尾）
    searchForm.style.position = 'relative';
    searchForm.appendChild(suggestBox);
    // mousedown 早于 input blur，用 mousedown 选中避免下拉先收起
    suggestBox.addEventListener('mousedown', function (e) {
      var b = e.target.closest ? e.target.closest('.cp-suggest-item') : null;
      if (b) { e.preventDefault(); applySearch(b.getAttribute('data-word')); }
    });
    return suggestBox;
  }

  function hideSuggest() { if (suggestBox) suggestBox.hidden = true; }

  function renderSuggest(term) {
    var box = ensureSuggestBox();
    if (!box) return;
    term = String(term || '').trim().toLowerCase();
    if (!term || !hotWords.length) { box.hidden = true; box.innerHTML = ''; return; }
    // 子串匹配优先（含输入即命中），不足再补前缀无关的热词，最多 8 条
    var hits = hotWords.filter(function (w) { return w.toLowerCase().indexOf(term) >= 0 && w.toLowerCase() !== term; });
    if (!hits.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = '';
    hits.slice(0, 8).forEach(function (w) {
      var it = el('button', 'cp-suggest-item', w);
      it.type = 'button';
      it.setAttribute('data-word', w);
      box.appendChild(it);
    });
    box.hidden = false;
  }

  function initSuggest() {
    if (!searchInput) return;
    ensureSuggestBox();
    var deb;
    searchInput.addEventListener('input', function () {
      global.clearTimeout(deb);
      deb = global.setTimeout(function () { renderSuggest(searchInput.value); }, 120);
    });
    searchInput.addEventListener('focus', function () { renderSuggest(searchInput.value); });
    searchInput.addEventListener('blur', function () { global.setTimeout(hideSuggest, 120); });
    searchInput.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideSuggest(); });
  }

  function parseProps(el) {
    try { return JSON.parse(el.getAttribute('data-track-props') || '{}'); } catch (e) { return null; }
  }

  // 历史低价走势（M7）：一页券卡一次批量取，画 sparkline 到价格行
  function loadPriceTrends(gridEl) {
    if (!gridEl) return;
    var cards = gridEl.querySelectorAll('a.cp-card[data-track-props]');
    var ids = [];
    for (var i = 0; i < cards.length; i++) {
      var p = parseProps(cards[i]);
      if (p && p.coupon_id) ids.push(p.coupon_id);
    }
    if (!ids.length) return;
    var url = buildUrl('/priceBatch', [ [ 'ids', ids.join(',') ] ]);
    request(url, function (err, d) {
      if (err) return;
      var map = (d && d.map) || {};
      for (var j = 0; j < cards.length; j++) {
        var pp = parseProps(cards[j]);
        if (!pp) continue;
        var series = map[pp.coupon_id];
        if (series && series.length >= 2) drawSpark(cards[j], series);
      }
    }, { cache: true });
  }

  function drawSpark(card, series) {
    var price = card.querySelector('.cp-price');
    if (!price || price.querySelector('.cp-spark')) return;
    var vals = series.map(function (s) { return Number(s.price) || 0; }).filter(Boolean);
    if (vals.length < 2) return;
    var w = 54, h = 16, pad = 2;
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    var span = (max - min) || 1;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('width', w); svg.setAttribute('height', h);
    svg.setAttribute('class', 'cp-spark'); svg.setAttribute('aria-hidden', 'true');
    var pts = vals.map(function (v, i) {
      var x = pad + (w - 2 * pad) * (i / (vals.length - 1));
      var y = h - pad - (h - 2 * pad) * ((v - min) / span);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var poly = doc.createElementNS(ns, 'polyline');
    poly.setAttribute('points', pts);
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', vals[vals.length - 1] <= vals[0] ? '#2bbf6a' : '#e4393c');
    poly.setAttribute('stroke-width', '1.5');
    svg.appendChild(poly);
    price.appendChild(svg);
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
  // 旧实现写死 京东/淘宝/拼多多/抖音，数据单一平台时多数 chip 恒为 0 成「死入口」。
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
        Array.prototype.forEach.call(bar.children, function (x) { x.classList.toggle('is-active', x.getAttribute('data-plat') === o[0]); });
        if (!state.list.length) return;
        // 榜单：筛选后回到第一页（rankView 自带 slice，避免把 100 条一次铺满）
        if (state.mode === 'rank') {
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

  // 首页热门品类空探测：对带 data-kw 的品类 chip 发一个 pageSize=1 的轻量计数请求，
  // count 为 0（当前无券）则移除该 chip；请求失败静默保留，不误删。
  function probeCats() {
    var chips = global.document.querySelectorAll('.cp-cat-chip[data-kw]');
    Array.prototype.forEach.call(chips, function (chip) {
      var kw = chip.getAttribute('data-kw');
      if (!kw) return;
      var url = buildUrl('/paging', [ [ 'search', kw ], [ 'page', 1 ], [ 'pageSize', 1 ] ]);
      request(url, function (err, d) {
        if (err) return;
        var count = Number(d && d.count) || 0;
        if (count <= 0 && chip.parentNode) chip.parentNode.removeChild(chip);
      }, { cache: true });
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
    // 曝光埋点（C2）：data-case 供 conversion.js 视口观察；点击埋点保持 data-track
    var cid = String(c.tao_id || c._id || '');
    if (cid) a.setAttribute('data-case', 'coupon:' + cid);
    a.setAttribute('data-track', 'coupon_click');
    a.setAttribute('data-track-props', JSON.stringify({
      coupon_id: cid, title: c.title || '', mode: state.mode, period: state.mode === 'rank' ? state.period : '',
      exp: (global.__exp && global.__exp.bucket) || '',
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
      var nodes = global.document.querySelectorAll('.cp-countdown');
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

  /* ---------------- W4 情报条 / 今日必抢 Top10 / 失效氛围条（本地对已加载数据估算，无埋点无 PII） ---------------- */
  var intel = { top10Done: false, moodTimer: 0 };

  function money(v) {
    v = Number(v) || 0;
    return v >= 10000 ? (Math.round(v / 100) / 100) + ' 万' : String(Math.round(v));
  }

  function renderIntelBar() {
    var bar = $('cpIntelBar');
    // 榜单走本地分页，情报条按全量统计（不受已展示条数影响）
    var src = (state.mode === 'rank' && state.rankAll.length) ? state.rankAll : state.list;
    if (!bar || !src.length) return;
    var sum = 0;
    src.forEach(function (c) { sum += Number(c.couponDiscount) || 0; });
    var n1 = $('cpIntelCount'), n2 = $('cpIntelSave');
    if (n1) n1.textContent = String(src.length);
    if (n2) n2.textContent = money(sum);
    bar.hidden = false;
  }

  // 与券卡同口径的跳转链（clickURL → couponUrl → item_url）
  function linkOf(c) {
    return safeUrl(c.clickURL) || safeUrl(c.couponUrl) || safeUrl(c.item_url) || '';
  }

  // Top10 分数：省钱力度 + 新鲜度加权（今日新增 +50），与 saveScore/build.js 同口径基础上叠加
  function topScore(c) {
    var s = saveScore(c);
    var ct = Number(c.createTime) || 0;
    if (ct && Date.now() - ct < 86400000) s += 50;
    return s;
  }

  // 今日必抢 Top10：两列榜单列表（排名徽章 + 标题 + 券力度 + 到手价），替代原先的横滑 chips
  function renderTop10() {
    var wrap = $('cpTop10Wrap'), box = $('cpTop10');
    if (!wrap || !box || intel.top10Done || state.list.length < 3) return;
    var top = state.list.slice().sort(function (a, b) { return topScore(b) - topScore(a); }).slice(0, 10);
    intel.top10Done = true;
    box.innerHTML = '';
    top.forEach(function (c, i) {
      var link = linkOf(c);
      if (!link) return;
      var a = doc.createElement('a');
      a.className = 'cp-top-item';
      a.href = link;
      a.target = '_blank';
      a.rel = 'sponsored noopener';
      a.setAttribute('role', 'listitem');
      a.setAttribute('data-track', 'top10_click');
      a.setAttribute('data-track-props', JSON.stringify({ pos: i + 1, coupon_id: String(c.tao_id || c._id || '') }));
      a.appendChild(el('span', 'cp-top-rank' + (i < 3 ? ' is-top' : ''), String(i + 1)));
      var body = el('span', 'cp-top-body');
      body.appendChild(el('span', 'cp-top-name', String(c.title || '优惠券')));
      var meta = el('span', 'cp-top-meta');
      var off = Number(c.couponDiscount) || 0, quota = Number(c.couponQuota) || 0;
      if (off > 0) meta.appendChild(el('span', 'cp-top-off', quota > 0 ? ('满' + quota + '减' + off) : ('立减¥' + off)));
      var price = Number(c.price) || 0;
      if (price > 0) meta.appendChild(el('span', 'cp-top-final', '¥' + price));
      body.appendChild(meta);
      a.appendChild(body);
      a.appendChild(el('span', 'cp-top-go', '›'));
      box.appendChild(a);
    });
    if (box.children.length) wrap.hidden = false;
  }

  // 临近失效氛围条：48h 内到期的券轮播（每 5s 一换），营造实时紧迫感；无则隐藏
  function renderMoodBar() {
    var bar = $('cpMoodBar');
    if (!bar) return;
    var soon = state.list.filter(function (c) {
      var ms = endMs(c.couponEndTime);
      return ms > Date.now() && ms - Date.now() < 48 * 3600000;
    }).sort(function (a, b) { return endMs(a.couponEndTime) - endMs(b.couponEndTime); }).slice(0, 8);
    clearInterval(intel.moodTimer);
    if (!soon.length) { bar.hidden = true; return; }
    var idx = 0;
    function show() {
      var c = soon[idx % soon.length];
      var hrs = Math.max(1, Math.round((endMs(c.couponEndTime) - Date.now()) / 3600000));
      bar.innerHTML = '';
      var a = doc.createElement('a');
      a.href = linkOf(c) || '#';
      if (linkOf(c)) { a.target = '_blank'; a.rel = 'sponsored noopener'; }
      a.setAttribute('data-track', 'mood_click');
      a.textContent = '⏰ 即将失效：' + String(c.title || '优惠券').slice(0, 20) + ' · 剩 ' + hrs + ' 小时';
      bar.appendChild(a);
      idx++;
    }
    show();
    bar.hidden = false;
    intel.moodTimer = setInterval(show, 5000);
  }

  function render(list, append) {
    rebuildPlatBar();
    if (!append) grid.innerHTML = '';
    if (!list.length) {
      if (!append) { showStatus('暂无优惠券，换个关键词或稍后再试。'); }
      return;
    }
    hideStatus();
    list.forEach(function (c) { var card = buildCard(c); grid.appendChild(card); attachStar(card, c); });
    // 动态新增的券卡带 data-case，通知归因层补观察（否则首屏 boot 时的 observer 覆盖不到）
    if (global.Conv && global.Conv.reobserve) global.Conv.reobserve();
    // W4：情报条 / Top10 / 氛围条（基于当前已加载集合，静默降级）
    try { renderIntelBar(); renderTop10(); renderMoodBar(); } catch (e) { /* 忽略 */ }
  }

  // 状态区（aria-live 已在 index.html 上声明），带错误态重试按钮
  function showStatus(text, retryFn) {
    statusEl.textContent = text;
    statusEl.hidden = false; statusEl.classList.add('ui-state'); statusEl.dataset.state = (statusEl.getAttribute('aria-busy') === 'true') ? 'loading' : (retryFn ? 'error' : (statusEl.classList.contains('is-fallback') ? 'offline' : 'empty'));
    statusEl.setAttribute('aria-busy', 'false');
    // 清除上一次残留的重试按钮
    var old = $('cpRetry');
    if (old) old.parentNode && old.parentNode.removeChild(old);
    if (retryFn) {
      var btn = el('button', 'btn btn-ghost cp-retry ui-btn', '重试');
      btn.id = 'cpRetry';
      btn.type = 'button';
      btn.addEventListener('click', function () { retryFn(); });
      statusEl.appendChild(document.createElement('br'));
      statusEl.appendChild(btn);
    }
  }

  function hideStatus() {
    statusEl.hidden = true;
    statusEl.setAttribute('aria-busy', 'false');
    var old = $('cpRetry');
    if (old) old.parentNode && old.parentNode.removeChild(old);
  }

  // 后端不可达、用构建快照兜底时：灰化券卡 + 状态区加警示样式（快照券可能已失效，提示用户核对）
  function markStale(on) {
    if (grid) grid.classList.toggle('is-stale', !!on);
    if (statusEl) statusEl.classList.toggle('is-fallback', !!on);
  }

  // 收藏星标（store.js 提供）：包 .cp-cell + 按钮，运行时卡与预渲染卡同一套交互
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

  // 骨架屏（性能小件）：重置加载时先占位，避免空白跳变（防 CLS 延伸）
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

  function setLoading(on, quiet) {
    state.loading = on;
    moreBtn.disabled = on;
    statusEl.setAttribute('aria-busy', on ? 'true' : 'false');
    if (on && !quiet) showStatus('加载中…');
  }

  // 精选：纯手选池（后端 /random 已改为手选 + 京东/淘宝混合）
  function loadFeatured() {
    var token = ++viewToken;
    state.mode = 'featured';
    moreBtn.hidden = true;
    moreBtn.textContent = '加载更多';
    showSkeleton(8);
    setLoading(true, true);
    var action = loadActions.featured = function () { loadFeatured(); };
    var url = buildUrl('/random', [ [ 'limit', 10 ] ]);
    markStale(false);
    request(url, function (err, d) {
      if (token !== viewToken) return; // 竞态：已有更新的视图加载，丢弃过期响应
      setLoading(false);
      if (err) {
        loadSnapshot(function (snap) {
          if (snap && snap.featured && snap.featured.length) {
            state.list = cleanResult(snap.featured);
            render(currentView(), false);
            markStale(true);
            showStatus('⚠ 实时数据暂时不可用，已用构建快照兜底（' + snapStamp(snap) + '），券可能已失效，下单前请核对。');
          } else {
            showStatus('加载失败，请稍后重试。', action);
          }
        });
        return;
      }
      state.list = dedupeResult(cleanResult(pickList(d)));
      render(currentView(), false);
    }, { cache: true });
  }

  // 榜单本地分页：一次取满 RANK_LIMIT 条存 rankAll，rankShown 控制已展示条数（筛选/排序作用于全量后截断）
  function rankFiltered() { return sortList(applyFilters(filterPlat(state.rankAll))); }
  function rankView() { return rankFiltered().slice(0, state.rankShown); }
  function updateRankMore() {
    if (!moreBtn || state.mode !== 'rank') return;
    var left = rankFiltered().length - state.rankShown;
    if (left > 0) {
      moreBtn.hidden = false;
      moreBtn.textContent = '加载更多';
    } else {
      moreBtn.hidden = true;
      moreBtn.textContent = '加载更多';
    }
  }
  // 榜单接口会返回同一商品的多个不同券（同 pict_url/title、不同 tao_id），按商品身份去重，避免首页前排全是同一件
  function dedupeCoupons(arr) {
    if (Q.dedupe) return Q.dedupe(arr);
    var seen = Object.create(null);
    return (arr || []).filter(function (c) {
      var key = String((c.tao_id != null && c.tao_id !== '') ? c.tao_id : (c.pict_url || c.title || c.item_url || c.couponUrl || '')).trim();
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

  // 榜单：日/周/月
  function loadRank(period) {
    var token = ++viewToken;
    state.mode = 'rank';
    state.period = period;
    state.rankAll = [];
    state.rankShown = 0;
    intel.top10Done = false;
    moreBtn.hidden = true;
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

  // 搜索：一次取满 100 条 → 本地相关性重排 → 20 条/页本地分页（避免弱相关商品占据首屏）
  function applySearchResults(list, reset) {
    state.searchAll = Q.rankByRelevance
      ? Q.rankByRelevance(dedupeResult(cleanResult(list)), state.search)
      : dedupeResult(cleanResult(list));
    state.searchShown = Math.min(PAGE_SIZE, state.searchAll.length);
    state.list = state.searchAll;
    render(searchView(), false);
    updateSearchMore();
  }
  function loadSearch(reset) {
    var token = reset ? ++viewToken : viewToken;
    state.mode = 'search';
    if (!reset && state.searchAll.length) {
      var all = applyFilters(filterPlat(state.searchAll));
      var prev = state.searchShown;
      state.searchShown = Math.min(prev + PAGE_SIZE, all.length);
      render(all.slice(prev, state.searchShown), true);
      updateSearchMore();
      return;
    }
    state.page = 1;
    state.searchAll = [];
    state.searchShown = 0;
    state.list = [];
    showSkeleton(8);
    setLoading(true, true);
    var action = loadActions.search = function () { loadSearch(true); };
    var url = buildUrl('/paging', [ [ 'search', state.search ], [ 'page', 1 ], [ 'pageSize', SEARCH_PAGE_SIZE ] ]);
    markStale(false);
    request(url, function (err, d) {
      if (token !== viewToken) return;
      setLoading(false);
      if (err) {
        var kw = state.search;
        loadSnapshot(function (snap) {
          var arr = (snap && snap.browse) || [];
          if (kw) arr = arr.filter(function (c) { return String(c.title || '').indexOf(kw) >= 0; });
          if (arr.length) {
            applySearchResults(arr, true);
            markStale(true);
            showStatus(kw ? ('⚠ 实时搜索暂时不可用，已用构建快照兜底（' + snapStamp(snap) + '）展示匹配「' + kw + '」的券，可能已失效，下单前请核对。') : '⚠ 实时数据暂时不可用，已用构建快照兜底（' + snapStamp(snap) + '），券可能已失效，下单前请核对。');
          } else {
            showStatus('加载失败，请稍后重试。', action);
          }
        });
        return;
      }
      applySearchResults(pickList(d), true);
    }, { cache: false });
  }

  function setActiveTab(period) {
    var activeTabId = null;
    Array.prototype.forEach.call(tabs.children, function (t) {
      var active = t.getAttribute('data-period') === period;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
      // roving tabindex：仅当前 tab 可聚焦，其余移出 Tab 序列（C7）
      t.tabIndex = active ? 0 : -1;
      if (active) activeTabId = t.id;
    });
    if (activeTabId) grid.setAttribute('aria-labelledby', activeTabId);
  }

  function init() {
    grid = $('cpGrid'); statusEl = $('cpState'); moreBtn = $('cpMore'); if (moreBtn) moreBtn.classList.add('ui-btn');
    tabs = $('cpTabs'); searchForm = $('cpSearchForm'); searchInput = $('cpSearchInput');
    sortSelect = $('cpSort');
    if (!grid || !statusEl) return;
    ensurePlatBar();
    // 默认排序跟随 select 初始选中项（省钱力度↓），与预渲染顺序一致
    if (sortSelect) state.sort = sortSelect.value || '';

    Array.prototype.forEach.call(tabs.children, function (t) {
      t.addEventListener('click', function () {
        var period = t.getAttribute('data-period');
        setActiveTab(period);
        loadRank(period);
      });
    });

    // 可访问性（C7）：tablist 支持左右方向键切换
    tabs.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var items = Array.prototype.slice.call(tabs.children);
      var idx = items.indexOf(document.activeElement);
      if (idx < 0) return;
      var next = e.key === 'ArrowRight' ? (idx + 1) % items.length : (idx - 1 + items.length) % items.length;
      items[next].focus();
      items[next].click();
      e.preventDefault();
    });

    if (sortSelect) {
      sortSelect.addEventListener('change', function () {
        state.sort = sortSelect.value;
        if (!state.list.length) return;
        // 榜单切换到新排序时回到第一页，避免已展开条数显得「越排越少」
        if (state.mode === 'rank') {
          state.rankShown = Math.min(PAGE_SIZE, state.rankAll.length);
          render(rankView(), false);
          updateRankMore();
          return;
        }
        // 搜索态保留已累计的分页结果；尊重平台筛选
        if (state.mode === 'search' && state.searchAll.length) {
          state.searchShown = Math.min(PAGE_SIZE, state.searchAll.length);
          render(searchView(), false);
          updateSearchMore();
        } else render(currentView(), false);
      });
    }

    // 组合筛选：价格 / 折扣力度 / 品类（控件不存在时静默跳过）
    function bindFilter(id, key, attr) {
      var el = $(id);
      if (!el) return;
      state[key] = el.value || '';
      el.addEventListener('change', function () {
        state[key] = el.value || '';
        if (state.mode === 'search' && state.searchAll.length) {
          state.searchShown = Math.min(PAGE_SIZE, applyFilters(filterPlat(state.searchAll)).length);
          render(searchView(), false);
          updateSearchMore();
        } else if (state.mode === 'rank') {
          state.rankShown = Math.min(PAGE_SIZE, applyFilters(filterPlat(state.rankAll)).length);
          render(rankView(), false);
          updateRankMore();
        } else if (state.list.length) render(currentView(), false);
        syncUrl();
      });
    }
    bindFilter('cpPrice', 'price');
    bindFilter('cpDiscount', 'disc');
    bindFilter('cpCategory', 'category');

    // 搜索/筛选状态写回 URL，支持分享、回退与搜索引擎收录
    function syncUrl() {
      if (!global.history || !global.URLSearchParams) return;
      var p = new URLSearchParams();
      if (state.search) p.set('s', state.search);
      if (state.period && state.period !== 'week') p.set('period', state.period);
      if (state.sort) p.set('sort', state.sort);
      if (state.platform) p.set('platform', state.platform);
      if (state.price) p.set('price', state.price);
      if (state.disc) p.set('disc', state.disc);
      if (state.category) p.set('cat', state.category);
      var qs = p.toString();
      var url = global.location.pathname + (qs ? ('?' + qs) : '');
      global.history.replaceState(null, '', url);
    }
    function applyUrlState() {
      var s = '';
      if (global.URLSearchParams) {
        try {
          var q = new URLSearchParams(global.location.search);
          s = (q.get('s') || '').trim();
          var pairs = [ [ 'cpPrice', 'price', 'price' ], [ 'cpDiscount', 'disc', 'disc' ], [ 'cpCategory', 'category', 'cat' ] ];
          pairs.forEach(function (x) {
            var v = q.get(x[2]) || '';
            var el = $(x[0]);
            if (el) el.value = v;
            state[x[1]] = v;
          });
        } catch (e) { /* 忽略 */ }
      }
      if (s) {
        if (searchInput) searchInput.value = s;
        state.search = s;
        setActiveTab('');
        if (global.CouponStore) global.CouponStore.pushSearch(s);
        loadSearch(true);
        syncUrl();
      }
    }
    global.addEventListener('popstate', applyUrlState);

    searchForm.addEventListener('submit', function (e) {
      e.preventDefault();
      hideSuggest();
      state.search = (searchInput.value || '').trim();
      setActiveTab('');
      if (!state.search) { loadFeatured(); syncUrl(); return; }
      if (global.CouponStore) global.CouponStore.pushSearch(state.search);
      loadSearch(true);
      syncUrl();
      renderHistory();
    });

    moreBtn.addEventListener('click', function () {
      if (state.loading) return;
      // 榜单：本地分页追加（不再请求后端）
      if (state.mode === 'rank') {
        var total = rankFiltered().length;
        if (state.rankShown >= total) return;
        var prev = state.rankShown;
        state.rankShown = Math.min(prev + PAGE_SIZE, total);
        render(rankView().slice(prev), true);
        updateRankMore();
        return;
      }
      // 搜索：100 条已在本地，直接追加下一屏（相关性排序不被后端分页打乱）
      if (state.mode === 'search') { loadSearch(false); return; }
      if (!state.hasMore) return;
      state.page += 1;
      loadSearch(false);
    });

    // URL 直达搜索：/?s=关键词（首页热门词 chip 的落地方式，零后端）
    var preKw = '';
    if (global.URLSearchParams) {
      try { preKw = (new URLSearchParams(global.location.search).get('s') || '').trim(); } catch (e) { /* 忽略 */ }
    }
    if (preKw) {
      applyUrlState();
    } else {
      // 默认展示周榜：与 HTML 中默认高亮的「周榜」tab 保持一致（此前加载精选导致 UI 与数据不符）
      setActiveTab('week');
      loadRank('week');
    }

    renderHistory();
    loadHotWords();
    initSuggest();
    probeCats();
    // 猜你喜欢（M1）：本地有浏览/搜索信号才拉取并展示
    recGrid = $('cpRecGrid'); recSection = $('cpRecSection');
    loadRecommend();
    // 历史低价走势（M7）：网格变化（含分页追加）后批量取趋势画 sparkline
    if (grid && 'MutationObserver' in global) {
      var _pt;
      var _mo = new MutationObserver(function () {
        global.clearTimeout(_pt);
        _pt = global.setTimeout(function () { loadPriceTrends(grid); }, 500);
      });
      _mo.observe(grid, { childList: true });
    }
    var rd = $('cpRecDismiss');
    if (rd) rd.addEventListener('click', function () { if (recSection) recSection.hidden = true; });
  }

  // 搜索历史 chip 行（store.js 落本地）：点击回填输入框并重新搜索
  function renderHistory() {
    var box = $('cpHistory');
    if (!box || !global.CouponStore) return;
    var arr = global.CouponStore.searches();
    box.innerHTML = '';
    if (!arr.length) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('span', 'cp-his-label', '最近搜索'));
    arr.slice(0, 8).forEach(function (kw) {
      var b = el('button', 'cp-his-chip', kw);
      b.type = 'button';
      b.addEventListener('click', function () {
        searchInput.value = kw;
        if (searchForm.requestSubmit) searchForm.requestSubmit();
        else searchForm.dispatchEvent(new Event('submit', { cancelable: true }));
      });
      box.appendChild(b);
    });
    var clear = el('button', 'cp-his-clear', '清空');
    clear.type = 'button';
    clear.setAttribute('aria-label', '清空搜索历史');
    clear.addEventListener('click', function () {
      global.CouponStore.clearSearches();
      renderHistory();
    });
    box.appendChild(clear);
  }

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
