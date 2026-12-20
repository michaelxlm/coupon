/* ==========================================================================
   magnet-embed.js · 「链接磁铁」可嵌入组件基座（外链策略转向 · Phase 1）
   —— 与 coupon-slot.js 同属 main-api 单一事实源，由 main-api/scripts/sync-ad-js.js
      分发到各站自托管目录（assets/js/），embed 落地页同源引用；【不从 OSS 加载可执行脚本】。

   作用：在「本站工具的可嵌入版本」页面（被第三方以 <iframe> 引用，见 host-embed.js）里，
        渲染一张与宿主样式双向隔离的 Shadow DOM 卡片，突出「在 <brand> 打开」回链署名，
        回链统一带 `?src=embed_<tool>`（外部嵌入来源域名走 document.referrer 归入 props，
        不进 src 维度、不撑爆渠道基数）。曝光 / 回链点击经统一 window.Tracker 上报，
        原始 ?src= 由 tracker.js 一并写入 trackEvents.props.src（未入白名单前不落一级维度，
        但已可读数），使「外部真实域名嵌入 + src=embed_* 引荐 PV/UV」的验收判据成立。

   iframe 高度：作为 host-embed.js 的子页侧，向父页 post { source:'visitor-widget',
        type:'height', href, height }，并响应父页 { source:'visitor-widget-host', type:'init' }
        重发一次，令宿主 iframe 自适应、无滚动条。
        同时**双发本站既有 embed 协议**（{ type:'cs-color-tool:height', height }，见
        color-tool/site-chrome.js 的 EMBED_NS）：第三方拿 <iframe> 直接嵌我们工具页时监听的是
        这一套命名空间，只发 visitor-widget 形状它们接不到高度，iframe 就会出滚动条。

   用法（embed 页内）：
     <div data-magnet-embed></div>
     <script>window.MagnetEmbedConfig = { tool:'color_palette', brand:'2002cs',
       title:'品牌配色卡', tagline:'一键取色 · 生成可复用色板', href:'https://2002cs.com/',
       view:'palette', colors:['#1e1e2e','#89b4fa','#a6e3a1','#f9e2af','#fab387'] };</script>
     <script src="/assets/js/magnet-embed.js"></script>
   或手动：MagnetEmbed.render({ ...config });  MagnetEmbed.mountAll();

   view 扩展（WO-116 可选扩面 · 2026-12-20）：
     · view:'coupon' 实时折扣卡片——从券接口拉取券池渲染卡片（券值 / 到手价 / 标题 / 角标），
       点击券卡打 coupon_click + embed_outbound，底部署名回链带 ?src=embed_coupon；
       取数失败静默降级为「去领券中心」CTA，不阻断宿主页面。
     · view:'tool' 工具挂件——按 config.tools 渲染工具卡网格（title / tagline / icon / href），
       每卡点击打 embed_outbound（tool 粒度走 props），底部署名回链同源归因。
   静默失败：无容器 / 不支持 Shadow DOM / 埋点缺失 / 券接口不可达，都不报错、不阻断页面。
   ========================================================================== */

(function (global) {
  'use strict';

  var DEFAULTS = {
    tool: 'widget', // 工具标识（构成 embed_<tool> 渠道码；须小写 [a-z0-9_]，总长 ≤32）
    src: '', // 覆盖默认渠道码（默认 embed_<tool>）
    brand: 'xuyiheng', // 回链署名里展示的品牌/站点名
    title: '在线工具',
    tagline: '免费 · 无需注册',
    href: '', // 回链目标（本站工具页）；空则取 location.origin
    view: 'generic', // palette | generic | coupon | tool
    colors: [], // view=palette 时渲染的色卡（#hex 数组）
    image: '', // 可选缩略图 URL
    ctaText: '打开工具 →',
    // view=coupon 实时券卡配置（接口与 coupon-slot.js 同口径，免鉴权 front 接口）
    couponApi: 'https://api.xuyiheng.com/api/v1/front/coupon/jd/random',
    couponLimit: 3,
    couponMainUrl: 'coupon.zangeng.com', // 券接口 mainUrl 来源；空则取 location.hostname
    couponMoreUrl: 'https://coupon.zangeng.com/', // 空池 / 取数失败时的兜底回链
    couponTitle: '实时折扣 · 先领券再下单', // 券卡区标题
    // view=tool 工具挂件配置：每卡 { title, tagline, href, icon?, tool? }
    tools: [],
    maxHeight: 1200, // 自适应高度上限（与 host-embed.js 口径一致）
    debug: false,
  };

  var config = Object.assign({}, DEFAULTS);
  if (global.MagnetEmbedConfig && typeof global.MagnetEmbedConfig === 'object') {
    for (var k in global.MagnetEmbedConfig) {
      if (Object.prototype.hasOwnProperty.call(global.MagnetEmbedConfig, k)) config[k] = global.MagnetEmbedConfig[k];
    }
  }

  function log() {
    if (config.debug && global.console && global.console.log) {
      global.console.log.apply(global.console, [ '[MagnetEmbed]' ].concat(Array.prototype.slice.call(arguments)));
    }
  }

  // 渠道码：默认 embed_<tool>，仅小写字母/数字/下划线/短横线，截断到 32（与 tracker/svc 口径一致）
  function embedSrc() {
    var raw = (config.src || ('embed_' + (config.tool || 'widget'))).toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return raw.slice(0, 32);
  }

  // 回链目标 + 归因参数：追加 ?src=embed_<tool>（外部来源域名由 referrer 归入 props，不进 URL）
  function attributionHref() {
    var base = config.href || (global.location && global.location.origin) || '';
    if (!base) return '';
    var sep = base.indexOf('?') === -1 ? '?' : '&';
    return base + sep + 'src=' + encodeURIComponent(embedSrc());
  }

  // 外部嵌入来源域名（读 document.referrer；同源/无来源返回空）——只入埋点 props，不入 src 维度
  function embedHost() {
    try {
      var ref = global.document && global.document.referrer;
      if (!ref) return '';
      var host = new URL(ref).host;
      if (global.location && host === global.location.host) return '';
      return host;
    } catch (e) { return ''; }
  }

  var STYLE = [
    '.mgx{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;width:100%;',
    'padding:14px 16px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Arial,sans-serif;',
    'font-size:14px;line-height:1.45;color:#1f2328;border:1px solid rgba(37,99,235,.22);border-radius:14px;',
    'background:linear-gradient(180deg,rgba(37,99,235,.06),rgba(37,99,235,.02));}',
    '.mgx *{box-sizing:border-box;}',
    '.mgx-title{font-size:15px;font-weight:700;color:#1d4ed8;line-height:1.3;}',
    '.mgx-tag{color:#57606a;font-size:12.5px;margin-top:2px;}',
    '.mgx-swatches{display:flex;gap:6px;margin:8px 0 2px;}',
    '.mgx-sw{flex:1 1 0;height:34px;border-radius:8px;border:1px solid rgba(0,0,0,.06);}',
    '.mgx-thumb{width:100%;max-height:150px;object-fit:cover;border-radius:10px;margin-top:6px;}',
    '.mgx-cta{display:inline-flex;align-items:center;justify-content:center;gap:4px;margin-top:8px;',
    'padding:9px 14px;border-radius:10px;background:#2563eb;color:#fff;font-weight:600;text-decoration:none;font-size:13.5px;}',
    '.mgx-cta:hover{background:#1d4ed8;}',
    '.mgx-brand{font-size:11px;color:#8b949e;margin-top:6px;text-align:right;}',
    // view=coupon 实时券卡
    '.mgx-coupons{display:flex;flex-direction:column;gap:8px;margin:6px 0 2px;}',
    '.mgx-cpn{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;',
    'border:1px solid rgba(249,115,22,.24);background:linear-gradient(180deg,rgba(249,115,22,.06),rgba(249,115,22,.02));',
    'text-decoration:none;color:inherit;}',
    '.mgx-cpn:hover{border-color:rgba(249,115,22,.5);}',
    '.mgx-cpn-img{width:44px;height:44px;flex:0 0 44px;object-fit:cover;border-radius:8px;background:rgba(0,0,0,.04);}',
    '.mgx-cpn-main{flex:1 1 auto;min-width:0;}',
    '.mgx-cpn-name{display:block;font-size:13px;color:#1f2328;line-height:1.4;',
    'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.mgx-cpn-price{display:block;font-size:12px;color:#c2410c;font-weight:600;margin-top:2px;}',
    '.mgx-cpn-go{flex:0 0 auto;font-size:12px;color:#ea580c;font-weight:600;}',
    // view=tool 工具挂件
    '.mgx-tools{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px;margin:6px 0 2px;}',
    '.mgx-tool{display:flex;flex-direction:column;gap:3px;padding:10px;border-radius:10px;',
    'border:1px solid rgba(37,99,235,.16);background:rgba(37,99,235,.03);text-decoration:none;color:inherit;}',
    '.mgx-tool:hover{border-color:rgba(37,99,235,.42);}',
    '.mgx-tool-ico{font-size:20px;line-height:1.2;}',
    '.mgx-tool-name{font-size:13px;font-weight:600;color:#1d4ed8;}',
    '.mgx-tool-tag{font-size:11.5px;color:#57606a;line-height:1.4;}',
  ].join('');

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function safeImg(u) {
    if (typeof u !== 'string') return '';
    var v = u.trim();
    if (/^https?:\/\//i.test(v)) return v;
    if (/^\/\//.test(v)) return 'https:' + v;
    return '';
  }

  // 券/工具跳转链接白名单：只放 http(s) 绝对地址（券卡指向联盟落地页，工具卡指向本站）
  function safeUrl(u) {
    if (typeof u !== 'string') return '';
    var v = u.trim();
    if (/^https?:\/\//i.test(v)) return v;
    if (/^\/\//.test(v)) return 'https:' + v;
    return '';
  }

  // 券卡到手价：券值不高于原价时才相减，避免异常数据出现负价（与 coupon-slot.js 同口径）
  function couponFinalPrice(off, raw) {
    var o = Number(off) || 0;
    var p = Number(raw) || 0;
    if (o > 0 && p > o) return Math.round((p - o) * 100) / 100;
    return p;
  }

  function buildCouponCard(c) {
    var link = safeUrl(c.clickURL) || safeUrl(c.couponUrl) || safeUrl(c.item_url) || config.couponMoreUrl;
    var img = safeImg(c.pict_url);
    var off = Number(c.couponDiscount) || 0;
    var price = couponFinalPrice(off, c.price);
    var priceText = off > 0 ? ('券 ¥' + off + ' · 到手 ¥' + price) : ('到手 ¥' + price);
    var parts = [ '<a class="mgx-cpn" href="' + escapeHtml(link) + '" target="_blank" rel="sponsored noopener" data-mgx-card="coupon">' ];
    if (img) parts.push('<img class="mgx-cpn-img" src="' + escapeHtml(img) + '" alt="" loading="lazy" referrerpolicy="no-referrer">');
    parts.push('<span class="mgx-cpn-main">');
    parts.push('<span class="mgx-cpn-name">' + escapeHtml(c.title || '优惠券') + '</span>');
    parts.push('<span class="mgx-cpn-price">' + escapeHtml(priceText) + '</span>');
    parts.push('</span>');
    parts.push('<span class="mgx-cpn-go">去领取 →</span>');
    parts.push('</a>');
    return parts.join('');
  }

  function buildToolCard(t) {
    var link = safeUrl(t.href) || attributionHref();
    var parts = [ '<a class="mgx-tool" href="' + escapeHtml(link) + '" target="_blank" rel="noopener" data-mgx-card="tool" data-mgx-tool="' + escapeHtml(t.tool || '') + '">' ];
    if (t.icon) parts.push('<span class="mgx-tool-ico" aria-hidden="true">' + escapeHtml(t.icon) + '</span>');
    parts.push('<span class="mgx-tool-name">' + escapeHtml(t.title || '在线工具') + '</span>');
    if (t.tagline) parts.push('<span class="mgx-tool-tag">' + escapeHtml(t.tagline) + '</span>');
    parts.push('</a>');
    return parts.join('');
  }

  // 实时券取数：与 coupon-slot.js 同契约（免鉴权 front 接口，mainUrl 走来源站）。
  // 异常 / 空池静默降级：返回 null，由调用方渲染兜底 CTA，不抛错、不阻断宿主。
  function fetchCoupons(done) {
    try {
      if (!global.fetch) return done(null);
      var host = config.couponMainUrl || (global.location && global.location.hostname) || '';
      var url = config.couponApi + '?limit=' + encodeURIComponent(config.couponLimit) +
        '&mainUrl=' + encodeURIComponent(host);
      global.fetch(url, { cache: 'default' }).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      }).then(function (json) {
        var d = json && json.data;
        var arr = Array.isArray(d && d.list) ? d.list : (Array.isArray(d && d.data) ? d.data : (Array.isArray(d) ? d : null));
        done(arr && arr.length ? arr : null);
      }).catch(function (err) { log('coupon fetch failed:', err && err.message); done(null); });
    } catch (e) { done(null); }
  }

  function ensureRoot(host) {
    if (host.shadowRoot) return host.shadowRoot;
    if (typeof host.attachShadow === 'function') {
      try { return host.attachShadow({ mode: 'open' }); } catch (e) { return null; }
    }
    return null;
  }

  function buildInner() {
    var href = attributionHref();
    var parts = [ '<div class="mgx">' ];
    parts.push('<div class="mgx-title">' + escapeHtml(config.title) + '</div>');
    if (config.tagline) parts.push('<div class="mgx-tag">' + escapeHtml(config.tagline) + '</div>');
    if (config.view === 'palette' && config.colors && config.colors.length) {
      parts.push('<div class="mgx-swatches">');
      for (var i = 0; i < config.colors.length && i < 12; i++) {
        var rawc = String(config.colors[i] || '').trim();
        var c = /^#?[0-9a-fA-F]{3,8}$/.test(rawc) ? colorsFix(rawc) : '';
        parts.push('<div class="mgx-sw" style="background:' + escapeHtml(c) + '"></div>');
      }
      parts.push('</div>');
    } else if (config.view === 'tool' && Array.isArray(config.tools) && config.tools.length) {
      parts.push('<div class="mgx-tools">');
      for (var t = 0; t < config.tools.length && t < 12; t++) {
        parts.push(buildToolCard(config.tools[t] || {}));
      }
      parts.push('</div>');
    } else if (config.view === 'coupon') {
      // 占位骨架：取数完成后由 fillCoupons() 替换；先渲染署名/CTA，保证首帧即有回链
      parts.push('<div class="mgx-coupons" data-mgx-coupons></div>');
    }
    var img = safeImg(config.image);
    if (img) parts.push('<img class="mgx-thumb" src="' + escapeHtml(img) + '" alt="' + escapeHtml(config.title) + '" loading="lazy">');
    if (href) parts.push('<a class="mgx-cta" href="' + escapeHtml(href) + '" target="_blank" rel="noopener">' + escapeHtml(config.ctaText) + '</a>');
    parts.push('<div class="mgx-brand">by ' + escapeHtml(config.brand) + '</div>');
    parts.push('</div>');
    return parts.join('');
  }

  // 券卡取数回填：把 data-mgx-coupons 占位区替换为真实券卡；空池则留一条引导 CTA。
  function fillCoupons(root) {
    if (!root || config.view !== 'coupon') return;
    var slot = root.querySelector('[data-mgx-coupons]');
    if (!slot) return;
    fetchCoupons(function (list) {
      try {
        if (list && list.length) {
          slot.innerHTML = list.slice(0, 12).map(buildCouponCard).join('');
          bindCards(root, 'coupon');
        } else {
          slot.innerHTML = '<div class="mgx-tag">暂无实时券，' +
            '<a href="' + escapeHtml(config.couponMoreUrl) + '" target="_blank" rel="sponsored noopener" style="color:#c2410c">去领券中心看看 →</a></div>';
        }
      } catch (e) { /* 静默降级 */ }
      postHeight(root);
    });
  }

  // 给渲染出的卡片绑定点击埋点（Shadow DOM 内元素对文档级委托不可见，故组件内自绑）
  function bindCards(root, kind) {
    var cards = root.querySelectorAll('[data-mgx-card]');
    for (var i = 0; i < cards.length; i++) {
      (function (el) {
        var name = kind === 'coupon' ? 'coupon_click' : 'embed_outbound';
        var props = { src: embedSrc(), tool: el.getAttribute('data-mgx-tool') || config.tool,
          embedHost: embedHost(), page: (global.location.pathname || '/'), via: 'magnet_embed' };
        bindTrack(el, name, props);
      })(cards[i]);
    }
  }

  // 色值容错：补 # 前缀
  function colorsFix(c) {
    var v = String(c || '').trim();
    if (!v) return '';
    return v.charAt(0) === '#' ? v : '#' + v;
  }

  // 埋点：组件内自绑转调 window.Tracker（Shadow DOM 内元素对文档级 [data-track] 委托不可见）
  function bindTrack(el, name, props) {
    el.addEventListener('click', function () {
      try {
        if (global.Tracker && typeof global.Tracker.track === 'function') {
          global.Tracker.track(name, props);
          var host = '';
          try { host = el.href ? new URL(el.href, global.location.href).host : ''; } catch (e) { /* 非法 href */ }
          if (host && global.location.host && host !== global.location.host) {
            global.Tracker.track('outbound_click', { target: host, via: name, page: props.page || '' });
          }
        }
      } catch (e) { /* 静默降级 */ }
    });
  }

  // —— host-embed.js 子页侧：向父页回报内容高度（无滚动条自适应）——
  // 两种命名空间一起发：visitor-widget（本站 host-embed.js）与 cs-color-tool（各静态站 site-chrome.js），
  // 父页只会认自己那套，多出来的一条被忽略，不要求宿主先选协议。
  var LEGACY_NS = 'cs-color-tool:';

  function postHeight(root) {
    if (global.parent === global) return; // 非 iframe 内不回报
    try {
      var h = (root && root.firstElementChild ? root.firstElementChild.getBoundingClientRect().height : global.document.body.scrollHeight) || 0;
      h = Math.max(120, Math.min(Math.ceil(h) + 8, config.maxHeight));
      var href = global.location.origin + global.location.pathname;
      global.parent.postMessage({ source: 'visitor-widget', type: 'height', height: h, href: href }, '*');
      global.parent.postMessage({ type: LEGACY_NS + 'height', height: h, embedded: true }, '*');
    } catch (e) { /* 跨域限制下静默 */ }
  }

  function reportView() {
    try {
      if (global.Tracker && typeof global.Tracker.track === 'function') {
        global.Tracker.track('embed_view', { src: embedSrc(), tool: config.tool, embedHost: embedHost(), page: (global.location.pathname || '/') });
      }
    } catch (e) { /* 静默 */ }
  }

  function render(userConfig) {
    if (userConfig && typeof userConfig === 'object') {
      for (var k2 in userConfig) {
        if (Object.prototype.hasOwnProperty.call(userConfig, k2)) config[k2] = userConfig[k2];
      }
    }
    var hostEl = global.document.querySelector('[data-magnet-embed]');
    if (!hostEl) return null;
    var root = ensureRoot(hostEl) || hostEl;
    if (root === hostEl) injectStyle(global.document); // 回退 light DOM 时样式注入文档
    root.innerHTML = '<style>' + STYLE.join('') + '</style>' + buildInner();

    var cta = root.querySelector('.mgx-cta');
    if (cta) bindTrack(cta, 'embed_outbound', { src: embedSrc(), tool: config.tool, embedHost: embedHost(), page: (global.location.pathname || '/') });
    if (config.view === 'tool') bindCards(root, 'tool');
    if (config.view === 'coupon') fillCoupons(root);

    reportView();
    // 布局稳定后回报高度；图片加载完再补一次
    postHeight(root);
    if (global.ResizeObserver && root.firstElementChild) {
      try { new global.ResizeObserver(function () { postHeight(root); }).observe(root.firstElementChild); } catch (e) { /* 不支持则单次回报 */ }
    }
    global.addEventListener('load', function () { postHeight(root); });
    return root;
  }

  function injectStyle(doc) {
    if (!doc || doc.getElementById('magnet-embed-style')) return;
    var s = doc.createElement('style');
    s.id = 'magnet-embed-style';
    s.textContent = STYLE.join('');
    (doc.head || doc.documentElement).appendChild(s);
  }

  function mountAll() {
    try { return render(); } catch (e) { log('mount failed:', e && e.message); return null; }
  }

  // 响应父页 init / hello 请求，重发一次高度（host-embed.js 在 iframe onload 后 post type:'init'，
  // 各静态站 site-chrome.js 的宿主实现 post <ns>hello / <ns>embed）
  global.addEventListener('message', function (e) {
    var d = e.data || {};
    if (!rootReady()) return;
    if (d.source === 'visitor-widget-host' && d.type === 'init') resend();
    else if (typeof d.type === 'string' && (d.type === LEGACY_NS + 'hello' || d.type === LEGACY_NS + 'embed')) resend();
  });

  function rootReady() {
    var hostEl = global.document.querySelector('[data-magnet-embed]');
    return !!hostEl;
  }

  function resend() {
    var hostEl = global.document.querySelector('[data-magnet-embed]');
    if (hostEl) postHeight(hostEl.shadowRoot || hostEl);
  }

  global.MagnetEmbed = { render: render, mountAll: mountAll, embedSrc: embedSrc, attributionHref: attributionHref };

  if (global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', mountAll);
  } else {
    mountAll();
  }
})(window);
