/* ==========================================================================
   search-page.js · 小满券仓站内搜索页（/search?s=关键词）
   —— 接中台优惠券前台分页接口做任意词动态检索，取代「构建期静态词表 + nginx map」。
   口径与站内其他页一致：
     · 复用 CouponQuality 做无券过滤 / 去重 / 过期剔除（单一事实源，coupon-quality.js）。
     · 请求必须带 mainUrl：来源守卫（sourceGuard）按 mainUrl 匹配项目，缺失会返回空列表。
     · 请求超时、失败一律静默降级：保留服务端渲染的构建期结果，不给用户抛错。
     · 券面额单位按「金额是否达 100」判定归一（详见 normalizeAmount），统一渲染为元。
   行为：
     · 无关键词：展示引导（搜索框 + 空态文案）。
     · 有关键词：先渲染骨架屏 → 请求接口 → 渲染结果网格 + 「加载更多」分页。
     · 接口不可用：回落到服务端已渲染的构建期结果，并给出可读提示。
   ========================================================================== */
(function (global) {
  'use strict';

  var API_BASE = 'https://api.xuyiheng.com';
  var MAIN_URL = 'coupon.zangeng.com';
  var PREFIX = '/api/v1/front/coupon/jd';
  var PAGE_SIZE = 20;
  var TIMEOUT_MS = 12000;
  var CACHE_TTL = 30000;
  var Q = global.CouponQuality || {};

  var doc = global.document;
  if (!doc) return;

  var term = '';
  try { term = (new URLSearchParams(global.location.search).get('s') || '').trim(); } catch (e) { /* 忽略 */ }

  var grid = doc.getElementById('searchResults');
  var statusEl = doc.getElementById('searchStatus');
  var moreWrap = doc.getElementById('searchMore');
  var moreBtn = doc.getElementById('searchMoreBtn');
  var countEl = doc.getElementById('searchCount');
  var titleEl = doc.getElementById('searchTitle');
  var inputEl = doc.querySelector('.cp-search input[name="s"]');
  if (!grid) return;

  var state = { page: 1, loading: false, done: false, total: 0, shown: 0 };
  var memCache = {};
  var viewToken = 0;
  var staticHtml = '';   // 服务端渲染的构建期结果（接口不可用时回落显示）

  /* ------------------------------ 工具函数 ------------------------------ */

  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  function buildUrl(path, params) {
    var qs = [];
    params.forEach(function (p) {
      if (p[1] !== undefined && p[1] !== null && p[1] !== '') qs.push(p[0] + '=' + encodeURIComponent(p[1]));
    });
    qs.push('mainUrl=' + encodeURIComponent(MAIN_URL));
    return API_BASE + PREFIX + path + '?' + qs.join('&');
  }

  function request(url, done, o) {
    o = o || {};
    if (o.cache) {
      var hit = memCache[url];
      if (hit && (Date.now() - hit.t) < CACHE_TTL) { done(null, hit.data); return; }
    }
    var ctrl = global.AbortController ? new global.AbortController() : null;
    var timer = global.setTimeout(function () {
      if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }
    }, TIMEOUT_MS);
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
    if (Array.isArray(d.list)) return d.list;
    if (Array.isArray(d.rows)) return d.rows;
    if (Array.isArray(d.data)) return d.data;
    return [];
  }

  /**
   * 券面额单位归一：委托给共享单一事实源 coupon-amount.js（与构建期、
   * 中台 couponAmount.js 同口径）。未折算时会显示成「立减¥9501 ¥498」这类 100× 虚高。
   */
  var AMT = global.CouponAmount || {};
  function normalizeAmount(c) {
    if (AMT.normalizeToYuan) {
      var r = AMT.normalizeToYuan({
        price: c.price,
        couponDiscount: c.couponDiscount,
        couponQuota: c.couponQuota,
      }, { isHandpick: c.isHandpick });
      return { price: r.price, discount: r.couponDiscount, quota: r.couponQuota };
    }
    // 共享模块缺失时按原值展示，不做启发式猜测（避免放大 100×）
    return {
      price: Number(c.price) || 0,
      discount: Number(c.couponDiscount) || 0,
      quota: Number(c.couponQuota) || 0,
    };
  }

  /** 金额展示：去掉无意义的两位小数（25 → 25，31.14 → 31.14） */
  function money(v) {
    if (AMT.money) return AMT.money(v);
    var n = Number(v) || 0;
    return n % 1 === 0 ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  }

  function safeUrl(u) {
    if (typeof u !== 'string') return '';
    var v = u.trim();
    if (/^https?:\/\//i.test(v)) return v;
    if (/^\/\//.test(v)) return 'https:' + v;
    return '';
  }

  /** 渲染一张券卡（结构与站内 browse / category 页保持一致） */
  function buildCard(c) {
    var a = el('a', 'cp-card');
    var link = safeUrl(c.clickURL) || safeUrl(c.couponUrl) || safeUrl(c.item_url);
    a.href = link || '#';
    if (link) { a.target = '_blank'; a.setAttribute('rel', 'sponsored noopener'); }
    else { a.classList.add('is-dead'); a.setAttribute('aria-disabled', 'true'); }
    a.setAttribute('data-plat', c.platform === 'taobao' ? 'taobao' : c.platform === 'pdd' ? 'pdd' : 'jd');

    var amt = normalizeAmount(c);
    if (amt.discount >= 100) a.appendChild(el('span', 'cp-hot cp-hot--fire', '火爆'));
    else if (amt.discount >= 50) a.appendChild(el('span', 'cp-hot', '超值'));

    var cid = String(c.tao_id || c._id || '');
    if (cid) a.setAttribute('data-case', 'coupon:' + cid);
    a.setAttribute('data-track', 'coupon_click');
    a.setAttribute('data-track-props', JSON.stringify({ coupon_id: cid, title: c.title || '', mode: 'search', period: '' }));

    var imgSrc = safeUrl(c.pict_url);
    if (imgSrc) {
      var img = el('img');
      img.alt = c.title || '优惠券';
      img.width = 300;
      img.height = 300;
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.onerror = function () { if (img.parentNode) img.parentNode.removeChild(img); };
      img.src = imgSrc;
      a.appendChild(img);
    }
    a.appendChild(el('span', 'cp-name', c.title || '优惠券'));

    var price = el('div', 'cp-price');
    if (amt.discount > 0) {
      price.appendChild(el('span', 'cp-off', amt.quota > 0 ? ('满' + money(amt.quota) + '减' + money(amt.discount)) : ('立减¥' + money(amt.discount))));
    }
    if (amt.price > 0) price.appendChild(el('span', 'cp-final', '¥' + money(amt.price)));
    a.appendChild(price);
    return a;
  }

  function showSkeleton(n) {
    for (var i = 0; i < n; i++) {
      var sk = el('div', 'cp-card cp-skeleton');
      sk.setAttribute('aria-hidden', 'true');
      grid.appendChild(sk);
    }
  }

  function setStatus(text, tone) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.hidden = !text;
    if (tone) statusEl.setAttribute('data-tone', tone);
  }

  function cleanList(arr) {
    if (Q.cleanList) return Q.cleanList(arr || [], {});
    return arr || [];
  }

  function dedupe(arr) {
    if (Q.dedupe) return Q.dedupe(arr || []);
    return arr || [];
  }

  /* ------------------------------ 渲染与加载 ------------------------------ */

  function renderCards(list, append) {
    if (!append) grid.innerHTML = '';
    list.forEach(function (c) { grid.appendChild(buildCard(c)); });
    state.shown += list.length;
    if (countEl) {
      countEl.textContent = state.total
        ? ('共 ' + state.total + ' 条相关券，已显示 ' + state.shown + ' 条')
        : ('共 ' + state.shown + ' 条相关券');
    }
  }

  function updateMore() {
    if (!moreWrap) return;
    var hasMore = !state.done && state.shown < state.total && state.shown > 0;
    moreWrap.hidden = !hasMore;
    if (moreBtn) {
      moreBtn.disabled = state.loading;
      moreBtn.textContent = state.loading ? '加载中…' : '加载更多';
    }
  }

  function load(page) {
    if (state.loading) return;
    state.loading = true;
    updateMore();
    var token = ++viewToken;
    var url = buildUrl('/paging', [ [ 'search', term ], [ 'page', page ], [ 'pageSize', PAGE_SIZE ] ]);
    request(url, function (err, d) {
      if (token !== viewToken) return;
      state.loading = false;
      if (err) {
        // 静默降级：接口不可用时回落服务端渲染的构建期结果，不给用户抛错
        if (state.shown === 0 && staticHtml) {
          grid.innerHTML = staticHtml;
          state.shown = grid.children.length;
          setStatus('实时搜索暂时不可用，以下为最近收录的匹配结果，下单前请核对商家活动页。', 'warn');
        } else if (state.shown === 0) {
          setStatus('搜索服务暂时不可用，请稍后重试，或先浏览全部好物。', 'warn');
        }
        state.done = true;
        updateMore();
        return;
      }
      var list = dedupe(cleanList(pickList(d)));
      state.total = Number(d.count) || list.length;
      if (page === 1) {
        grid.innerHTML = '';
        state.shown = 0;
        if (!list.length) {
          // 接口正常但确实无结果：回落静态结果（若有），否则显示空态
          if (staticHtml) {
            grid.innerHTML = staticHtml;
            state.shown = grid.children.length;
            setStatus('实时搜索暂无结果，以下为最近收录的匹配结果，下单前请核对商家活动页。', 'warn');
          } else {
            setStatus('暂无相关券，请更换关键词或浏览全部好物。', 'empty');
          }
          state.done = true;
          updateMore();
          return;
        }
        setStatus('找到 ' + state.total + ' 条相关券。');
      }
      renderCards(list, page !== 1);
      if (!list.length || state.shown >= state.total) {
        state.done = true;
      }
      state.page = page;
      updateMore();
    }, { cache: true });
  }

  function init() {
    // 壳页是同一个文件服务所有关键词，标题 / 输入框 / 检索词都按 URL 的 ?s= 落地
    if (term) {
      if (titleEl) titleEl.textContent = term + '优惠券';
      doc.title = term + '优惠券 - 实时搜索结果 | 小满券仓';
      var canonical = doc.querySelector('link[rel="canonical"]');
      if (canonical) canonical.setAttribute('href', 'https://coupon.zangeng.com/search?s=' + encodeURIComponent(term));
      var descEl = doc.querySelector('meta[name="description"]');
      if (descEl) descEl.setAttribute('content', '查找' + term + '相关优惠券，展示真实商品与优惠信息，下单前请核对商家活动页。');
    }
    if (inputEl && term && !inputEl.value) inputEl.value = term;

    if (!term) {
      setStatus('输入商品关键词，搜索正在展示的优惠券。', 'empty');
      if (moreWrap) moreWrap.hidden = true;
      return;
    }
    // 服务端渲染的构建期结果保留在 DOM 里作为兜底（无 JS / 接口不可用时可见）：
    // 动态检索成功后由 JS 覆盖，否则移除以免两套结果并存。
    var hadStatic = grid.children.length > 0;
    if (hadStatic) {
      staticHtml = grid.innerHTML;
      grid.innerHTML = '';
    }
    showSkeleton(8);
    setStatus('正在搜索「' + term + '」…');
    load(1);
  }

  if (moreBtn) {
    moreBtn.addEventListener('click', function () { load(state.page + 1); });
  }

  init();
})(typeof window !== 'undefined' ? window : globalThis);
