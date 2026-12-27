/* ==========================================================================
   ad-slots.js · 统一广告位渲染 + 轮播 + 埋点（零依赖，纯静态可用）
   —— 本文件为各站共用的唯一权威副本（packages/site-sdk/src 为单一事实源）；
      由 packages/site-sdk/sync.js 分发到各站自托管目录，并同步 main-api 兼容副本，
      HTML 以同源路径引用；【不再从 OSS 加载可执行脚本】，数据 ad-slots.json 仍从 OSS 读取。
      各站仅需：<script>window.AdSlotsConfig={site:'<key>'}</script> + <script src 本文件 defer>
      SPA 站（main-tool H5 端）额外：页面/组件 mounted 后调 window.AdSlots.scan() 补扫新容器

   数据：统一 JSON（管理端生成），按站点分片；远程取不到回退站点本地 data/ad-slots.json。
   展示策略（当前）：扫描 [data-ad-slot] 容器，每页仅渲染一条静态广告——
     - 广告内容全部展示（不按类型剔除）；卡片仅保留一个「广告」角标（嵌在右上角），不展示类型/返利/副标题文字、不显示图片
     - 单条广告落在 inline（正文中间）；顶部 carousel 与底部 footer 一律不渲染并隐藏
     - 卡片固定紧凑高度(~88px)、宽度铺满内容区（不再限宽居中）；无数据容器不占页面高度
     - 与紧随其后的优惠券位留足间距（下外边距 40px），两块不贴在一起
     - 优惠券位由独立 coupon-slot.js 渲染（正文中部），与广告内容不同
   （历史能力：carousel 顶部轮播 / footer 多条淡入淡出 / 图片卡仍保留在代码与数据中，仅默认不启用）
   样式：脚本自带（注入 <style id="ad-slots-style">，adsl- 前缀），不依赖各站主题 CSS，保证九站一致。

   埋点（复用统一埋点 SDK，口径与原脚本一致）：
     - 展示 ad_view：可见 ≥50% 且停留 1s 计一次，同一广告同一会话只报一次
     - 点击 ad_click：挂在 <a data-track="ad_click">，props 携带 ad_id/slot/type/page
     - 接续位（type:next）：容器 [data-ad-slot="next"] 命中 trigger.pages 才渲染一条「下一步」卡；
       事件独立为 next_step_view / next_step_click（CTR=click/view 可读），rel 用 noopener 非 sponsored
   静默失败：JSON 404 / 格式错 / 无匹配 / 无容器都不报错，容器保持原样不占位。

   可选配置（引入本脚本前声明）：
     <script>window.AdSlotsConfig = { site:'visitor', fallbackSrc:'data/ad-slots.json', debug:true };</script>
   ========================================================================== */

(function (global) {
  'use strict';

  var CONFIG = {
    // 九站统一广告 JSON：管理端「广告管理」一键生成并同步到 OSS
    src: 'https://antucao.oss-cn-beijing.aliyuncs.com/json/ad-slots.json',
    // 远程取不到时的本地兜底（各站保留 data/ad-slots.json）
    fallbackSrc: 'data/ad-slots.json',
    // 本地优先：先用同源 JSON 立即渲染，再后台拉远程，仅确有更新时覆盖
    localFirst: true,
    // 本站分片 key：十个静态媒体使用独立 key；main-tool/main-store 仅供 legacy 消费端
    site: 'aiweb',
    debug: false,
    viewRatio: 0.5,
    viewDuration: 1000,
    // 兜底控制参数（统一 JSON 的 settings 会覆盖这里）
    maxPerSlot: 3,
    carouselMax: 6,
    rotateInterval: 4000,
  };

  var PARTNER_PLACEMENTS = [ 'tool-list-featured', 'home-textlink', 'banner120x60' ];

  // 展示改版（2026-12-21）：按站点主题定「主频道 / 辅频道 / 抑制」，五个频道 = 返利(affiliate)、
  // 自营互推(self)、付费固定位(fixed)、优惠券(coupon)、图片(img)；next 归入自营互推族。
  //   channels   —— 本站允许的 inline 广告频道（candidateMatches 过滤）；fixed 始终允许（已售付费位）。
  //   coupon/img —— 本站是否渲染独立券条 / 图条（由 coupon-slot.js / img-slot.js 读取）。
  //   footerCluster —— 是否在页脚渲染「你可能也喜欢」同族站点小簇（用 self 位）。
  // 默认全开（与改版前一致）；仅列出的站点收敛。键为 AdSlotsConfig.site 的站点 key。
  var SITE_CHANNEL_POLICY = {
    aiweb: { channels: [ 'affiliate', 'self', 'fixed' ], coupon: true, img: false, footerCluster: false },
    'color-tool': { channels: [ 'self', 'fixed', 'affiliate' ], coupon: false, img: false, footerCluster: false },
    visitor: { channels: [ 'self', 'fixed', 'affiliate' ], coupon: false, img: false, footerCluster: false },
    'xuyiheng-tools': { channels: [ 'self', 'fixed', 'affiliate' ], coupon: false, img: false, footerCluster: false },
    20101115: { channels: [ 'self', 'fixed' ], coupon: false, img: true, footerCluster: true },
    '585ink': { channels: [ 'self', 'fixed' ], coupon: true, img: false, footerCluster: true },
    zangeng: { channels: [ 'self', 'fixed' ], coupon: true, img: true, footerCluster: true },
    'img-fangkelianmeng': { channels: [ 'self', 'fixed' ], coupon: false, img: true, footerCluster: false },
    'coupon-zangeng': { channels: [ 'affiliate', 'self', 'fixed' ], coupon: true, img: false, footerCluster: false },
  };
  var DEFAULT_CHANNEL_POLICY = {
    channels: [ 'affiliate', 'self', 'fixed' ], coupon: true, img: true, footerCluster: false,
  };
  function channelPolicy() {
    return SITE_CHANNEL_POLICY[CONFIG.site] || DEFAULT_CHANNEL_POLICY;
  }
  // 供 coupon-slot / img-slot / 页面读取：是否在某频道启用；site 缺省取当前 CONFIG.site。
  // 付费固定位独占状态：ad-slots 在 apply() 里 setFixed()，coupon/img 订阅后联动隐藏，避免三连排。
  var fixedActive = false;
  var fixedListeners = [];
  global.AdPolicy = {
    site: function () { return CONFIG.site; },
    policy: channelPolicy,
    channelEnabled: function (channel, site) {
      var p = site && site !== CONFIG.site ? (SITE_CHANNEL_POLICY[site] || DEFAULT_CHANNEL_POLICY) : channelPolicy();
      if (channel === 'coupon' || channel === 'img') return p[channel] !== false;
      return (p.channels || []).indexOf(channel) !== -1;
    },
    isFixed: function () { return fixedActive; },
    setFixed: function (active) {
      active = !!active;
      if (active === fixedActive) return;
      fixedActive = active;
      try { global.document.documentElement.setAttribute('data-ad-fixed', active ? '1' : '0'); } catch (e) { /* 静默 */ }
      for (var i = 0; i < fixedListeners.length; i++) {
        try { fixedListeners[i](active); } catch (e) { /* 单个订阅失败不影响其它 */ }
      }
    },
    onFixedChange: function (fn) { if (typeof fn === 'function') fixedListeners.push(fn); },
  };

  if (global.AdSlotsConfig && typeof global.AdSlotsConfig === 'object') {
    for (var key in global.AdSlotsConfig) {
      if (Object.prototype.hasOwnProperty.call(global.AdSlotsConfig, key)) {
        CONFIG[key] = global.AdSlotsConfig[key];
      }
    }
  }

  // 三类推广：paid=第三方付费投放（必须标广告）；rebate=返利/联盟；internal=站内互推/接续。
  // 内部内容不展示广告字样，靠页脚一次统一披露；付费固定位保留可见「广告」角标。
  var AD_BADGE_TEXT = '广告';
  function promoKind(ad) {
    if (!ad) return 'internal';
    if (ad.kind === 'fixed' || ad.source === 'partner' || ad.sponsorType === 'partner' || ad.sponsorType === 'merchant') return 'paid';
    if (ad.cardType === 'rebate' || ad.type === 'affiliate') return 'rebate';
    return 'internal';
  }

  function log() {
    if (CONFIG.debug && global.console && global.console.log) {
      global.console.log.apply(global.console, [ '[AdSlots]' ].concat(Array.prototype.slice.call(arguments)));
    }
  }

  /* ------------------------------ 样式注入 ------------------------------ */
  var STYLE = [
    // 广告位容器：铺满内容区宽度，垂直节奏由自身 margin 统一控制（与券条同一口径，不依赖宿主页面 section padding）
    '.adsl-host{display:block;box-sizing:border-box;margin:24px 0;max-width:none;width:100%;}',
    '.adsl-stack{position:relative;width:100%;}',
    '.adsl-stack .adsl-card{position:absolute;inset:0;opacity:0;transition:opacity .6s ease;pointer-events:none;}',
    '.adsl-stack .adsl-card.is-active{position:relative;opacity:1;pointer-events:auto;}',
    '.adsl-list{display:flex;flex-wrap:wrap;gap:12px;}',
    '.adsl-card{position:relative;display:flex;flex-direction:column;justify-content:center;gap:3px;box-sizing:border-box;',
    'min-height:88px;line-height:1.45;padding:10px 56px 10px 16px;border:1px solid rgba(128,128,128,.28);border-radius:12px;text-decoration:none;',
    'color:inherit;background:rgba(128,128,128,.05);box-shadow:0 1px 2px rgba(0,0,0,.04);overflow:hidden;}',
    '.adsl-card:hover{border-color:rgba(128,128,128,.5);}',
    '.adsl-badge{position:absolute;top:8px;right:10px;font-size:11px;line-height:1;padding:3px 7px;border-radius:999px;',
    'background:rgba(128,128,128,.16);color:inherit;opacity:.7;}',
    '.adsl-eyebrow{font-size:12px;opacity:.72;}',
    '.adsl-title{font-size:15px;font-weight:600;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.adsl-desc{font-size:13px;opacity:.78;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.adsl-cta{font-size:13px;font-weight:600;margin-top:2px;}',
    '.adsl-image{width:100%;height:auto;border-radius:8px;margin:2px 0;}',
    '.adsl-carousel{position:relative;overflow:hidden;border-radius:14px;}',
    '.adsl-track{display:flex;transition:transform .6s ease;}',
    '.adsl-slide{flex:0 0 100%;}',
    '.adsl-slide .adsl-card{border:0;background:transparent;padding:0;border-radius:14px;}',
    '.adsl-slide img{width:100%;height:clamp(160px,32vw,260px);object-fit:cover;border-radius:14px;display:block;}',
    '.adsl-cap{padding:10px 14px;}',
    '.adsl-dots{position:absolute;bottom:10px;left:0;right:0;display:flex;gap:6px;justify-content:center;}',
    '.adsl-dots i{width:7px;height:7px;border-radius:50%;background:rgba(255,255,255,.5);cursor:pointer;}',
    '.adsl-dots i.on{background:#fff;}',
    // 对外合作位：样式自包含定宽，避免宽屏下贴边或撑满内容区
    '.adsl-partner{display:inline-flex;align-items:center;gap:10px;box-sizing:border-box;max-width:var(--maxw,var(--ss-maxw,1140px));',
    'text-decoration:none;color:inherit;border:1px solid rgba(128,128,128,.28);border-radius:12px;padding:8px 12px;background:rgba(128,128,128,.05);}',
    '.adsl-partner-badge{font-size:11px;line-height:1;padding:3px 7px;border-radius:999px;background:rgba(128,128,128,.16);opacity:.78;white-space:nowrap;}',
    '.adsl-partner-body{display:flex;flex-direction:column;gap:2px;min-width:0;}',
    '.adsl-partner-title{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.adsl-partner-desc{font-size:12px;opacity:.75;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.adsl-partner-banner{height:60px;padding:8px;border-radius:12px;}',
    '.adsl-partner-banner img{width:120px;height:44px;object-fit:contain;display:block;border-radius:6px;background:#fff;}',
    // 合作专题文章：中性容器，不参与广告位配额；样式自包含定宽，宽屏不贴边
    '.partner-articles--standalone{box-sizing:border-box;width:calc(100% - 40px);max-width:calc(var(--ss-maxw,1140px) - 40px);margin:24px auto;padding:0;}',
    '.partner-articles-inner{box-sizing:border-box;border:1px solid rgba(128,128,128,.24);border-radius:14px;padding:16px;background:rgba(128,128,128,.04);}',
    '.partner-articles-head{display:flex;align-items:center;gap:8px;margin-bottom:10px;font-weight:600;}',
    '.partner-articles-list{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));}',
    '.partner-articles-item{box-sizing:border-box;border:1px solid rgba(128,128,128,.2);border-radius:10px;padding:10px;background:rgba(255,255,255,.35);}',
    '.partner-articles-title{font-size:14px;font-weight:600;line-height:1.4;}',
    '.partner-articles-summary{font-size:12px;opacity:.78;line-height:1.5;margin-top:4px;}',
    '.partner-articles-open{margin-top:8px;font-size:12px;color:var(--ss-brand,#2563eb);background:none;border:0;padding:0;cursor:pointer;}',
    '.partner-articles-detail{margin-top:10px;padding-top:10px;border-top:1px solid rgba(128,128,128,.18);display:none;}',
    '.partner-articles-detail.is-open{display:block;}',
    '.partner-articles-content{white-space:pre-line;font-size:13px;line-height:1.75;}',
    '.partner-articles-shot{max-width:100%;height:auto;border-radius:8px;margin-top:8px;display:block;}',
    '@media(max-width:720px){.partner-articles--standalone{width:calc(100% - 32px);max-width:calc(100% - 32px);}}',
    // 付费固定位独占：激活时联动隐藏同页券条/图条，避免「固定位 + 券条 + 图条」三连排。
    // !important 覆盖券/图脚本 showHost 的内联 display；逻辑在 AdPolicy.setFixed 设 html[data-ad-fixed]。
    'html[data-ad-fixed="1"] [data-coupon-slot],html[data-ad-fixed="1"] [data-img-slot]{display:none!important;}',
    // 返利卡定制化改造（2026-12-25）：rebate 走专用行式卡，左侧 logo + 右侧平台面板，
    // 标题、省钱高亮、CTA；eyebrow 被 platform pill 替代。旧数据无 logo 时自动回退为无图行式，
    // 无 saving 时整行不渲染，不破坏存量卡片行为。
    '.adsl-card--rebate{flex-direction:row;align-items:center;gap:12px;padding:12px 16px;min-height:96px;}',
    '.adsl-rebate-icon{width:40px;height:40px;border-radius:10px;object-fit:contain;flex-shrink:0;background:rgba(128,128,128,.1);}',
    '.adsl-rebate-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;}',
    '.adsl-rebate-platform{display:inline-flex;align-items:center;gap:6px;font-size:11px;opacity:.72;line-height:1;}',
    '.adsl-rebate-platform-dot{width:6px;height:6px;border-radius:50%;background:#f59e0b;display:inline-block;}',
    '.adsl-rebate-saving{font-size:12px;font-weight:600;color:#dc2626;line-height:1.3;}',
    '@media(max-width:520px){.adsl-card--rebate{gap:10px;padding:10px 12px;}.adsl-rebate-icon{width:32px;height:32px;}}',
  ].join('');

  function injectStyle(doc) {
    if (!doc || doc.getElementById('ad-slots-style')) return;
    var s = doc.createElement('style');
    s.id = 'ad-slots-style';
    s.textContent = STYLE;
    (doc.head || doc.documentElement).appendChild(s);
  }

  /* ------------------------------ 页面标识 ------------------------------ */
  function pageId() {
    var body = global.document && global.document.body;
    if (body) {
      var id = body.getAttribute('data-page-id') || body.getAttribute('data-page');
      if (id) return id;
    }
    var path = '';
    try { path = global.location.pathname || '/'; } catch (e) { path = '/'; }
    var file = path.split('/').pop() || '';
    if (!file || file === '/' || file.indexOf('index') === 0) return 'home';
    return file.replace(/\.html?$/i, '') || 'home';
  }

  /* ------------------------------ 工具函数 ------------------------------ */
  /**
   * 单个图片值提取为 URL 字符串（兼容 { url/path/src } 对象）
   * @param value
   */
  function pickImage(value) {
    if (!value) return '';
    if (typeof value === 'string') return value.trim();
    if (typeof value === 'object') return String(value.url || value.path || value.src || '').trim();
    return '';
  }

  /**
   * 图片字段归一化为 URL 数组
   * 兼容：数组、JSON 数组/对象字符串（管理端 crudPage 落库格式）、逗号拼接、单个 URL/对象
   * @param value
   */
  function imageList(value) {
    if (!value) return [];
    if (Object.prototype.toString.call(value) === '[object Array]') {
      return value.map(pickImage).filter(Boolean);
    }
    if (typeof value === 'object') {
      var one = pickImage(value);
      return one ? [ one ] : [];
    }
    if (typeof value !== 'string') return [];
    var s = value.trim();
    if (!s) return [];
    if (s.charAt(0) === '[' || s.charAt(0) === '{') {
      var parsed;
      try {
        parsed = JSON.parse(s);
      } catch (_e) {
        return [];
      }
      if (Object.prototype.toString.call(parsed) === '[object Array]') {
        return parsed.map(pickImage).filter(Boolean);
      }
      var single = pickImage(parsed);
      return single ? [ single ] : [];
    }
    // 逗号拼接：仅当逗号后紧跟新地址（http(s)://、// 或 /）时才拆分，避免误伤 query 含逗号的 URL
    if (/[,，]\s*((https?:)?\/\/|\/)/i.test(s)) {
      return s.split(/[,，]/).map(function (x) { return x.trim(); }).filter(Boolean);
    }
    return [ s ];
  }

  /**
   * 取字段的首个图片 URL（无则空串）
   * @param value
   */
  function firstImage(value) {
    var list = imageList(value);
    return list.length ? list[0] : '';
  }

  function safeUrl(url) {
    // 图片字段兼容：管理端 crudPage 可能把单图写成 JSON 数组字符串（'["https://..."]'）
    url = firstImage(url) || url;
    if (typeof url !== 'string') return '';
    var value = url.trim();
    return /^https?:\/\//i.test(value) ? value : '';
  }

  // 渲染层图片瘦身：不改 OSS ad-slots.json 权威库存，仅对已知支持实时处理的 CDN 静态图片
  // 追加缩放 + WebP 参数；覆盖 aliyuncs.com（含 antucao.oss-accelerate.aliyuncs.com 加速域名），
  // 带 #fragment 的 URL 将参数插在片段前；带查询串或非图片链接保持原样，处理失败时回退原图。
  function optimizeImageUrl(url) {
    if (!url) return url;
    var parts = url.split('#');
    var origin = parts[0];
    var fragment = parts.length > 1 ? '#' + parts.slice(1).join('#') : '';
    if (origin.indexOf('?') !== -1) return url;
    if (!/\.(png|jpe?g|webp)$/i.test(origin)) return url;
    if (/aliyuncs\.com/i.test(origin)) {
      return origin + '?x-oss-process=image/resize,w_640/quality,Q_75/format,webp' + fragment;
    }
    if (/dscache\.tencent-cloud\.cn/i.test(origin)) {
      return origin + '?imageMogr2/thumbnail/640x/format/webp' + fragment;
    }
    return url;
  }

  function setAdImage(img, url, onFail) {
    var origin = safeUrl(url);
    if (!origin) return;
    var optimized = optimizeImageUrl(origin);
    img.onerror = function () {
      if (optimized !== origin && img.src !== origin) {
        img.src = origin;
        return;
      }
      if (onFail) onFail();
    };
    img.src = optimized;
  }

  // D-03（方案 12 §六）海外联盟参数追加：广告数据支持 tag（Amazon Associates 关联 ID）与
  //   append（任意查询串，如速卖通 aff_short_key），在链接尾拼接且不改权威 URL 本体——
  //   联盟位无需新增组件，ad-slots.json 加 type:'affiliate' 条目即可落地（已带 ? 用 & 分隔）
  function applyAffiliate(url, ad) {
    if (!url || !(ad.tag || ad.append)) return url;
    var extra = [];
    if (ad.tag) extra.push('tag=' + encodeURIComponent(ad.tag));
    if (ad.append) extra.push(String(ad.append).replace(/^&+/, ''));
    if (!extra.length) return url;
    return url + (url.indexOf('?') >= 0 ? '&' : '?') + extra.join('&');
  }

  function matchPage(ad, page) {
    var exclude = ad.excludePages;
    if (exclude && exclude.length) {
      for (var i = 0; i < exclude.length; i++) {
        if (exclude[i] === '*' || exclude[i] === page) return false;
      }
    }
    var pages = ad.pages;
    if (!pages || !pages.length) return true;
    for (var j = 0; j < pages.length; j++) {
      if (pages[j] === '*' || pages[j] === page) return true;
    }
    return false;
  }

  /* --------------------------- 展示区域（中英文站过滤） --------------------------- */
  // 国际站检测：当前只支持 URL 含 /en/ 的路径形式（与 static 站英文目录约定对齐）；
  // 若未来国际站改用子域名部署，需同步调整此处的判定。
  var _localeCache = null;
  function detectLocale() {
    if (_localeCache) return _localeCache;
    try {
      var p = (global.location && global.location.pathname) || '';
      _localeCache = p.indexOf('/en/') >= 0 ? 'intl' : 'cn';
    } catch (e) {
      _localeCache = 'cn';
    }
    return _localeCache;
  }

  // 区域匹配：广告/返利条目未声明 region 时不干预（向后兼容）；
  // region='both' 全站通投；'cn'/'intl' 按当前 locale 过滤。
  function matchRegion(ad) {
    if (!ad || !ad.region || ad.region === 'both') return true;
    return ad.region === detectLocale();
  }

  // 历史能力保留：carousel 顶部轮播默认不启用，启用时按 placement 过滤候选位
  function matchPlacement(ad, placement) {
    if (ad.placement) return String(ad.placement) === placement;
    var list = ad.placements;
    if (!list || !list.length) return true;
    for (var i = 0; i < list.length; i++) {
      if (list[i] === placement) return true;
    }
    return false;
  }

  function millis(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') return isFinite(value) && value > 0 ? value : 0;
    if (typeof value === 'string' && /^\d+$/.test(value)) {
      var numeric = Number(value);
      return isFinite(numeric) && numeric > 0 ? numeric : 0;
    }
    return 0;
  }

  function inPeriod(ad, nowMs) {
    var now = nowMs === undefined ? Date.now() : nowMs;
    var start = millis(ad.startAt);
    var end = millis(ad.endAt);
    if (start && now < start) return false;
    if (end && now >= end) return false;
    var date = new Date(now);
    var today = date.getFullYear() + '-' +
      ('0' + (date.getMonth() + 1)).slice(-2) + '-' +
      ('0' + date.getDate()).slice(-2);
    if (!start && ad.startAt && typeof ad.startAt === 'string' && today < ad.startAt) return false;
    if (!end && ad.endAt && typeof ad.endAt === 'string' && today > ad.endAt) return false;
    return true;
  }

  function weightOf(ad) {
    return (typeof ad.weight === 'number' && ad.weight > 0) ? ad.weight : 1;
  }

  function pickOne(list) {
    var total = 0;
    var i;
    for (i = 0; i < list.length; i++) total += weightOf(list[i]);
    var hit = Math.random() * total;
    for (i = 0; i < list.length; i++) {
      hit -= weightOf(list[i]);
      if (hit <= 0) return list[i];
    }
    return list[0];
  }

  /**
   * 加权不放回取 n 条（不重复 id）
   * @param list
   * @param n
   */
  function pickMany(list, n) {
    var pool = list.slice();
    var out = [];
    while (out.length < n && pool.length) {
      var picked = pickOne(pool);
      out.push(picked);
      var at = pool.indexOf(picked);
      if (at !== -1) pool.splice(at, 1);
    }
    return out;
  }

  /* --------------------------- 空位与占位处理 --------------------------- */
  /**
   * 向上找最近的 section 包裹层（各站广告位多包在 <section class="section-sm"> 里）
   * @param el
   */
  function sectionOf(el) {
    var p = el;
    while (p && p.parentElement) {
      p = p.parentElement;
      if (!p) break;
      if (String(p.tagName).toLowerCase() === 'section') return p;
      if (String(p.tagName).toLowerCase() === 'body') break;
    }
    return null;
  }

  /**
   * 该 section 是否只装着广告容器（没有标题、正文等其他内容）
   * @param sec
   */
  function isAdOnlySection(sec) {
    if (!sec) return false;
    if ((sec.textContent || '').trim()) return false;
    var els = sec.querySelectorAll('*');
    for (var i = 0; i < els.length; i++) {
      var tag = String(els[i].tagName).toLowerCase();
      if (tag === 'script' || tag === 'style') continue;
      // 只允许纯布局包裹层，出现 a/img/p/h2 等说明这里有别的内容，不能整块隐藏
      if (tag !== 'div' && tag !== 'section') return false;
    }
    return true;
  }

  /**
   * 隐藏空位：连外层只装广告的 section 一起隐藏，否则 section 的 padding 会留下空白区块
   * @param host
   */
  function hideHost(host) {
    host.style.display = 'none';
    host.setAttribute('data-ad-empty', '1');
    var sec = sectionOf(host);
    if (isAdOnlySection(sec)) sec.style.display = 'none';
  }

  /**
   * 显示有内容的位：恢复此前被整块隐藏的 section
   * @param host
   */
  function showHost(host) {
    host.style.display = '';
    host.removeAttribute('data-ad-empty');
    var sec = sectionOf(host);
    if (sec && sec.style.display === 'none') sec.style.display = '';
  }

  /* ------------------------------ 埋点 ------------------------------ */
  function track(event, props) {
    try {
      if (global.Tracker && typeof global.Tracker.track === 'function') {
        global.Tracker.track(event, props);
        log(event, props);
      }
    } catch (e) { /* 埋点失败绝不影响页面 */ }
  }

  function viewKey(ad, placement) { return '__ad_view_' + (ad.id || 'unknown') + '_' + placement; }
  function alreadyViewed(key) { try { return global.sessionStorage.getItem(key) === '1'; } catch (e) { return false; } }
  function markViewed(key) { try { global.sessionStorage.setItem(key, '1'); } catch (e) { /* 隐私模式忽略 */ } }

  function observeView(el, ad, placement) {
    var isNext = placement === 'next';
    var kind = promoKind(ad);
    var props = {
      ad_id: ad.id || '', item: ad.id || '', slot: placement,
      type: ad.type || (isNext ? 'next' : 'self'), promo_kind: kind,
      site: CONFIG.site, page: pageId(),
    };
    var report = function () {
      var key = viewKey(ad, placement);
      if (alreadyViewed(key)) return;
      markViewed(key);
      track(isNext ? 'next_step_view' : 'ad_view', props);
    };
    if (!global.IntersectionObserver) { report(); return; }
    var timer = null;
    var io = new global.IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (entries[i].intersectionRatio >= CONFIG.viewRatio) {
          if (!timer) timer = global.setTimeout(function () { report(); io.disconnect(); }, CONFIG.viewDuration);
        } else if (timer) { global.clearTimeout(timer); timer = null; }
      }
    }, { threshold: [ 0, CONFIG.viewRatio, 1 ] });
    io.observe(el);
  }

  /* ------------------------------ 渲染 ------------------------------ */
  function appendText(parent, className, text) {
    if (!text) return;
    var span = global.document.createElement('span');
    span.className = className;
    span.textContent = text; // 一律 textContent，杜绝 HTML 注入
    parent.appendChild(span);
  }

  // CTA 兜底串（中文页 / 英文页）：cleanCta 与 rebateCta 共用，声明须在函数之前
  var CTA_CN_DEFAULT = '去看看 →';
  var CTA_EN_DEFAULT = 'View details →';

  /**
   * 合规兜底：CTA 不出现「返利」字眼（数据侧已清洗，此兼容旧分片 / 浏览器缓存的旧 JSON）
   * @param cta
   */
  function cleanCta(cta) {
    if (typeof cta === 'string' && cta.indexOf('返利') !== -1) return intlChrome() ? CTA_EN_DEFAULT : CTA_CN_DEFAULT;
    return cta;
  }

  // 返利卡行内 eyebrow 自然语气（按 scene 分群）：数据侧未写 eyebrow 时兜底，避免「合作推广」硬卖面。
  var REBATE_SCENE_EYEBROW = {
    developer: '站长推荐',
    design: '设计师用得上',
    productivity: '办公省一笔',
    lifestyle: '吃饭先领券',
    learning: '学习投资',
    general: '你可能需要',
  };

  /* -------- 英文页卡片外壳本地化（/en/ 页不能出中文壳） --------
   * slot 数据里的 eyebrow / cta / platformName 由 main-api service/rebate/slots.js
   * 固定写入中文常量（DEFAULT_EYEBROW / DEFAULT_CTA / rebatePlatform 字典中文 name），
   * rebates 表不设 nameEn 一类字段；因此英文外壳在渲染层按 locale 还原，
   * 调整英文措辞只需重发 slot-loader.js，不必重发 ad-slots.json。
   * region=intl 的条目已被 matchRegion 挡在中文页之外，这里只服务英文页。
   */
  var REBATE_SCENE_EYEBROW_EN = {
    developer: 'Hand-picked for webmasters',
    design: 'Handy for designers',
    productivity: 'Save on work tools',
    lifestyle: 'Grab a coupon first',
    learning: 'Invest in skills',
    general: 'You might need this',
  };
  // 平台英文展示名：键与 rebatePlatform 字典 code（= model enum）一一对应
  var PLATFORM_NAME_EN = {
    cloud: 'Cloud services',
    ai: 'AI tools',
    server: 'Servers & ops',
    api: 'Data APIs',
    storage: 'Cloud storage',
    productivity: 'Productivity',
    learning: 'Learning',
    other: 'More picks',
  };

  function intlChrome() { return detectLocale() === 'intl'; }

  // 数据侧写死的中文常量（或旧 JSON 残留）在英文页需要替换为英文
  function hasCjk(text) { return typeof text === 'string' && /[\u4e00-\u9fa5]/.test(text); }

  /**
   * 返利眉标（英文页忽略数据侧中文常量，走 scene 英文表）
   * @param ad
   */
  function rebateEyebrow(ad) {
    if (!intlChrome()) return ad.eyebrow || REBATE_SCENE_EYEBROW[ad.scene] || '你可能需要';
    return (ad.eyebrow && !hasCjk(ad.eyebrow)) ? ad.eyebrow : (REBATE_SCENE_EYEBROW_EN[ad.scene] || 'You might need this');
  }

  /**
   * 返利平台标识文案（英文页按 platform code 查英文表，回落通用推荐语）
   * @param ad
   */
  function rebatePlatformLabel(ad) {
    if (!intlChrome()) return ad.platformName || REBATE_SCENE_EYEBROW[ad.scene] || '推荐';
    return PLATFORM_NAME_EN[ad.platform] || 'Recommended';
  }

  /**
   * 返利 CTA（合规清洗 + 英文页不吃中文常量）
   * @param ad
   */
  function rebateCta(ad) {
    var cta = cleanCta(ad.cta);
    if (intlChrome() && (!cta || hasCjk(cta))) return CTA_EN_DEFAULT;
    return cta || CTA_CN_DEFAULT;
  }

  /**
   * 返利行式卡内部渲染（buildCard 对 kind==='rebate' 命中时调用）：
   *   左侧 40×40 logo（ad.logo 优先，其次 ad.image）；右侧 body：
   *   platform pill（小橙点 + 展示名）→ title → saving 红字 → CTA，
   *   数据字段缺位时相应行自动不渲染（旧存量 rebate 卡无新字段仍可降级为无图行式）。
   * @param a 父元素（已携带 adsl-card 基础 class 的 <a>）
   * @param ad 广告数据
   * @param doc document
   */
  function renderRebateCard(a, ad, doc) {
    a.classList.add('adsl-card--rebate');
    // 1) 平台 logo：优先 ad.logo（小方形），回落 ad.image（活动图）
    var iconSrc = safeUrl(ad.logo || ad.image);
    if (iconSrc) {
      var icon = doc.createElement('img');
      icon.className = 'adsl-rebate-icon';
      icon.alt = rebatePlatformLabel(ad);
      icon.setAttribute('loading', 'lazy');
      icon.setAttribute('decoding', 'async');
      icon.setAttribute('referrerpolicy', 'no-referrer');
      setAdImage(icon, iconSrc, function () { icon.parentNode && icon.parentNode.removeChild(icon); });
      a.appendChild(icon);
    }
    // 2) body 容器
    var body = doc.createElement('div');
    body.className = 'adsl-rebate-body';
    // 2a) 平台 pill（小橙点 + 展示名）
    var plat = doc.createElement('span');
    plat.className = 'adsl-rebate-platform';
    var dot = doc.createElement('i');
    dot.className = 'adsl-rebate-platform-dot';
    plat.appendChild(dot);
    plat.appendChild(doc.createTextNode(rebatePlatformLabel(ad)));
    body.appendChild(plat);
    // 2b) 标题（复用 adsl-title）
    appendText(body, 'adsl-title', ad.title);
    // 2c) 省钱高亮（无 saving 不占位）
    if (ad.saving) appendText(body, 'adsl-rebate-saving', ad.saving);
    // 2d) CTA（数据侧已清洗，前端兼容旧 JSON）
    appendText(body, 'adsl-cta', rebateCta(ad));
    a.appendChild(body);
  }

  /**
   * 生成广告卡片 <a>：仅保留广告内容（标题/描述/CTA），不显示标签、副标题与图片
   * @param ad
   * @param placement
   */
  function buildCard(ad, placement) {
    var doc = global.document;
    var a = doc.createElement('a');
    a.className = 'adsl-card';
    a.href = applyAffiliate(safeUrl(ad.url), ad) || '#';
    a.target = ad.target || '_blank';
    var isNext = placement === 'next';
    a.setAttribute('rel', ad.kind === 'fixed' ? 'sponsored noopener' : (ad.rel || (isNext ? 'noopener' : 'sponsored noopener')));
    a.setAttribute('data-track', isNext ? 'next_step_click' : 'ad_click');
    var kind = promoKind(ad);
    a.setAttribute('data-promote', kind);
    a.setAttribute('data-track-props', JSON.stringify({
      ad_id: ad.id || '', item: ad.id || '', slot: placement,
      type: ad.type || (isNext ? 'next' : 'self'), promo_kind: kind,
      card: ad.cardType || '', site: CONFIG.site, page: pageId(),
    }));
    if (ad.title) a.setAttribute('aria-label', ad.title);
    // 返利卡走专用行式分支（logo + platform pill + title + saving + CTA），
    // 不进入下面 eyebrow/title/desc/cta 堆叠。carousel placement 仍由 renderCarousel 自己处理图。
    if (kind === 'rebate' && placement !== 'carousel') {
      renderRebateCard(a, ad, doc);
      return a;
    }
    // 第三方付费投放保留「广告」角标；返利/互推是内部内容，不展示广告字样（页脚统一披露）
    if (kind === 'paid') {
      appendText(a, 'adsl-badge', AD_BADGE_TEXT);
    } else {
      appendText(a, 'adsl-eyebrow', kind === 'rebate' ? rebateEyebrow(ad) : (ad.eyebrow || '相关推荐'));
    }
    appendText(a, 'adsl-title', ad.title);
    appendText(a, 'adsl-desc', ad.desc);
    appendText(a, 'adsl-cta', cleanCta(ad.cta));
    return a;
  }

  /**
   * inline/footer 渲染：多条淡入淡出轮播，单条静态
   * @param host
   * @param ads
   * @param placement
   */
  function clearHostTimers(host) {
    var timers = host.__adslTimers || [];
    for (var i = 0; i < timers.length; i++) global.clearTimeout(timers[i]);
    host.__adslTimers = [];
  }

  function renderCards(host, ads, placement) {
    clearHostTimers(host);
    var doc = global.document;
    if (ads.length === 1) {
      var single = ads[0];
      host.appendChild(buildCard(single, placement, true));
      observeView(host.firstChild, single, placement);
      return;
    }
    var stack = doc.createElement('div');
    stack.className = 'adsl-stack';
    ads.forEach(function (ad) {
      var card = buildCard(ad, placement, true);
      stack.appendChild(card);
    });
    host.appendChild(stack);
    var idx = 0;
    var cards = stack.children;
    if (cards[0]) cards[0].classList.add('is-active');
    observeView(cards[0], ads[0], placement);
    var timer = global.setInterval(function () {
      if (cards[idx]) cards[idx].classList.remove('is-active');
      idx = (idx + 1) % cards.length;
      if (cards[idx]) {
        cards[idx].classList.add('is-active');
        observeView(cards[idx], ads[idx], placement);
      }
    }, CONFIG.rotateInterval);
    (host.__adslTimers || (host.__adslTimers = [])).push(timer);
  }

  /**
   * carousel 渲染：顶部大图轮播（优先带 image 的位），自动切换 + 指示点
   * 历史能力保留（默认不启用，见文件头的渲染策略说明）
   * @param host
   * @param ads
   * @param placement
   */
  // eslint-disable-next-line no-unused-vars
  function renderCarousel(host, ads, placement) {
    var doc = global.document;
    var wrap = doc.createElement('div');
    wrap.className = 'adsl-carousel';
    var track = doc.createElement('div');
    track.className = 'adsl-track';
    var dots = doc.createElement('div');
    dots.className = 'adsl-dots';

    ads.forEach(function (ad, i) {
      var slide = doc.createElement('div');
      slide.className = 'adsl-slide';
      var a = buildCard(ad, placement, false);
      a.className = 'adsl-card adsl-card--image';
      if (safeUrl(ad.image)) {
        var img = doc.createElement('img');
        img.alt = ad.title || '';
        img.setAttribute('loading', i === 0 ? 'eager' : 'lazy');
        img.setAttribute('decoding', 'async');
        img.setAttribute('referrerpolicy', 'no-referrer');
        setAdImage(img, ad.image, function () { img.parentNode && (img.parentNode.style.display = 'none'); });
        a.appendChild(img);
      }
      var cap = doc.createElement('div');
      cap.className = 'adsl-cap';
      appendText(cap, 'adsl-title', ad.title);
      appendText(cap, 'adsl-desc', ad.desc);
      a.appendChild(cap);
      slide.appendChild(a);
      track.appendChild(slide);

      var dot = doc.createElement('i');
      if (i === 0) dot.className = 'on';
      dot.addEventListener('click', function () { go(i); });
      dots.appendChild(dot);
      observeView(a, ad, placement);
    });

    wrap.appendChild(track);
    if (ads.length > 1) wrap.appendChild(dots);
    host.appendChild(wrap);

    if (ads.length <= 1) return;
    var cur = 0;
    function go(i) {
      cur = (i + ads.length) % ads.length;
      track.style.transform = 'translateX(' + (-cur * 100) + '%)';
      var ds = dots.children;
      for (var k = 0; k < ds.length; k++) ds[k].className = (k === cur) ? 'on' : '';
    }
    global.setInterval(function () { go(cur + 1); }, CONFIG.rotateInterval);
  }

  /* ------------------------------ 数据加载 ------------------------------ */
  function fail(err) { log('load failed:', err && err.message ? err.message : err); }

  function loadJson(src, done) {
    var settled = false;
    var finish = function (data) { if (settled) return; settled = true; done(data); };
    // CWV 修复：站点内联数据（ad-slots.data.js 同步提供 window.__AdSlotsData）直接命中，
    // 同帧渲染零插位位移；远程校验仍照走（版本不同才重渲）。无内联数据时维持原 fetch 链路。
    // 只认「本地兜底槽」：远程 CONFIG.src 不命中内联数据；字符串形式不限（相对/绝对路径均可）。
    if (global.__AdSlotsData && typeof global.__AdSlotsData === 'object' && src === (CONFIG.fallbackSrc || CONFIG.src)) {
      finish(global.__AdSlotsData);
      return;
    }
    try {
      if (global.fetch) {
        global.fetch(src, { cache: 'no-cache' }).then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        }).then(finish).catch(function (err) { fail(err); finish(null); });
        return;
      }
    } catch (e) { /* 走 XHR 兜底 */ }
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', src, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        if (xhr.status >= 200 && xhr.status < 300) {
          try { finish(JSON.parse(xhr.responseText)); } catch (e) { fail(e); }
        } else { fail(new Error('HTTP ' + xhr.status)); finish(null); }
      };
      xhr.onerror = function () { fail(new Error('network error')); finish(null); };
      xhr.send(null);
    } catch (e) { fail(e); finish(null); }
  }

  function pickSite(data) {
    if (!data || !data.sites || typeof data.sites !== 'object') return null;
    var hit = data.sites[CONFIG.site];
    return (hit && Array.isArray(hit.slots)) ? hit : null;
  }

  // 本站可渲染的分片集合（兼容新结构 {sites:{k:{slots}}} 与旧结构 {slots:[…根级]}）
  function slotsOf(data) {
    if (!data) return [];
    var site = pickSite(data);
    return (site && site.slots) || data.slots || [];
  }

  function version(data) {
    var site = pickSite(data);
    var slots = (site && site.slots) || (data && data.slots) || [];
    var stamp = data && (data.updatedAt || data.updated || data.generatedAt || '');
    return String(stamp) + '#' + slots.length;
  }
  function sameVersion(a, b) {
    if (!a || !b) return false;
    var sa = a.updatedAt || a.updated || a.generatedAt;
    var sb = b.updatedAt || b.updated || b.generatedAt;
    if (!sa || !sb) return false;
    return version(a) === version(b);
  }

  /* ------------------------------ 主流程 ------------------------------ */
  // 本次会话已拉取的广告 JSON（SPA 路由切换后新容器直接用它渲染，不重复走网络）
  var lastData = null;
  var expiredFixed = {};

  function fixedKey(ad) {
    return String(ad.mediaId || ad.id || '') + '@' + String(millis(ad.endAt) || ad.endAt || '');
  }

  function scheduleBoundary(host, ad, data, hosts) {
    // 定时器只负责已通过候选校验的广告；入口再次校验，避免后续代码绕过 URL 白名单。
    if (ad.kind !== 'fixed' || !safeUrl(ad.url)) return;
    var boundaries = [ millis(ad.startAt), millis(ad.endAt) ].filter(Boolean);
    var now = Date.now();
    boundaries.forEach(function (boundary) {
      if (boundary <= now) return;
      var delay = boundary - now;
      // 超过 setTimeout 上限时分段等待，避免长周期广告永不触发。
      var wait = Math.min(delay, 2147483647);
      var timer = global.setTimeout(function () {
        if (wait < delay) { scheduleBoundary(host, ad, data, hosts); return; }
        if (boundary === millis(ad.endAt)) expiredFixed[fixedKey(ad)] = true;
        apply(data, hosts, boundary === millis(ad.endAt) ? fixedKey(ad) : '');
        loadJson(CONFIG.src, function (remote) {
          if (!remote) return;
          lastData = remote;
          apply(remote, docHosts(global.document));
        });
      }, wait);
      (host.__adslTimers || (host.__adslTimers = [])).push(timer);
    });
  }

  function docHosts(doc) {
    return doc ? Array.prototype.slice.call(doc.querySelectorAll('[data-ad-slot]')) : [];
  }

  function candidateMatches(ad, placement, page) {
    if (!ad || ad.enabled === false || ad.type === 'next') return false;
    if (!matchPage(ad, page) || !matchRegion(ad) || !matchPlacement(ad, placement) || !safeUrl(ad.url)) return false;
    // 展示改版：付费固定位始终允许；其余按本站频道策略过滤（工具站白名单 self）。
    if (ad.kind !== 'fixed' && !global.AdPolicy.channelEnabled(ad.type)) return false;
    return !(ad.kind === 'fixed' && expiredFixed[fixedKey(ad)]);
  }

  function apply(data, hosts, expiringFixedKey) {
    var site = pickSite(data);
    var settings = (site && site.settings) || (data && data.settings) || {};
    if (settings.enabled === false) { log('disabled by settings'); return; }
    var all = (site && site.slots) || (data && data.slots) || [];
    var page = pageId();
    if (typeof settings.rotateInterval === 'number' && settings.rotateInterval > 0) CONFIG.rotateInterval = settings.rotateInterval;

    // 展示策略（每页仅一个通用广告位 / 落正文中间 / 广告内容全展示 / 高度统一不铺满）：
    //  · 单条静态广告落在 inline（正文中间），候选池排除 type==='next'；
    //  · next 专用容器 [data-ad-slot="next"] 独立渲染一条「下一步」接续卡（命中 trigger.pages 才出现）；
    //  · 顶部 carousel 与底部 footer 一律不渲染并隐藏；
    //  · 无数据的容器 display:none，不占用页面高度；
    //  · 广告内容全部保留（不因类型筛选而剔除），仅去掉卡片上的标签/副标题文字。
    var target = null;
    var targetIdx = -1;
    var i;
    for (i = 0; i < hosts.length; i++) {
      var p = hosts[i].getAttribute('data-ad-slot') || '';
      if (p === 'inline') { target = hosts[i]; targetIdx = i; break; } // 正文中间
    }
    // next 专用容器（不参与「只留 inline、隐藏其余」逻辑，单独处理）
    var nextIdx = [];
    for (i = 0; i < hosts.length; i++) {
      if (hosts[i].getAttribute('data-ad-slot') === 'next') nextIdx.push(i);
    }
    // 合作位容器（工具推荐 / 首页文字链 / banner）按 placement 独立取数，不抢 inline 候选池
    var partnerIdx = [];
    for (i = 0; i < hosts.length; i++) {
      if (PARTNER_PLACEMENTS.indexOf(hosts[i].getAttribute('data-ad-slot') || '') !== -1) partnerIdx.push(i);
    }
    // 页脚同族站点小簇：仅 footerCluster 站点启用，用 self 位渲染 3–4 个卡片
    var footerIdx = [];
    var footerClusterOn = channelPolicy().footerCluster === true;
    if (footerClusterOn) {
      for (i = 0; i < hosts.length; i++) {
        if (hosts[i].getAttribute('data-ad-slot') === 'footer') footerIdx.push(i);
      }
    }
    if (!target) { // 兜底：无 inline 时取首个非顶部、非页脚、非 next、非合作位容器
      for (i = 0; i < hosts.length; i++) {
        var pb = hosts[i].getAttribute('data-ad-slot') || '';
        if (pb !== 'carousel' && pb !== 'footer' && pb !== 'next' && PARTNER_PLACEMENTS.indexOf(pb) === -1) {
          target = hosts[i]; targetIdx = i; break;
        }
      }
    }

    for (i = 0; i < hosts.length; i++) {
      var host = hosts[i];
      clearHostTimers(host);
      host.innerHTML = '';
      if (host.className.indexOf('adsl-host') === -1) host.className = (host.className ? host.className + ' ' : '') + 'adsl-host';
      host.removeAttribute('data-ad-filled');
      host.removeAttribute('data-ad-empty');
      // 顶部轮播、多余广告位：不渲染、不占高（next / 合作位 / 页脚簇留待下面单独处理）
      if (i !== targetIdx && nextIdx.indexOf(i) === -1 && partnerIdx.indexOf(i) === -1 && footerIdx.indexOf(i) === -1) {
        hideHost(host); // 外层 section 一并隐藏，避免 padding 留白
      }
    }

    // ① 通用 inline 广告：每页一条，候选池排除 next
    if (target) {
      var placement = target.getAttribute('data-ad-slot') || 'inline';
      showHost(target);
      var candidates = [];
      var upcomingFixed = null;
      var nowMs = Date.now();
      for (var j = 0; j < all.length; j++) {
        var ad = all[j];
        if (!candidateMatches(ad, placement, page) || !inPeriod(ad, nowMs)) continue;
        candidates.push(ad);
      }
      var fixed = candidates.filter(function (ad) { return ad.kind === 'fixed'; });
      if (!fixed.length) {
        for (var n = 0; n < all.length; n++) {
          var future = all[n];
          if (!candidateMatches(future, placement, page) || future.kind !== 'fixed') continue;
          var startAt = millis(future.startAt);
          var endAt = millis(future.endAt);
          if (startAt > nowMs && (!endAt || endAt > startAt)) { upcomingFixed = future; break; }
        }
      }
      var chosen = fixed.length ? [ fixed[0] ] : (expiringFixedKey ? [] : pickMany(candidates, 1));
      var isFixed = !!(chosen.length && chosen[0].kind === 'fixed');
      global.AdPolicy.setFixed(isFixed); // 付费固定位独占：联动隐藏同页券条/图条
      if (!chosen.length) {
        hideHost(target);
        log('empty: single ad @', page);
      } else {
        renderCards(target, chosen, placement); // 付费固定位独占，否则每页一条普通广告
        scheduleBoundary(target, chosen[0], data, hosts);
        target.setAttribute('data-ad-filled', '1');
      }
      if (upcomingFixed) scheduleBoundary(target, upcomingFixed, data, hosts);
    } else {
      global.AdPolicy.setFixed(false);
      log('no in-article ad host');
    }

    // ② next 接续位：各专用容器按 trigger.pages 命中当前页，独立渲染一条
    for (var k = 0; k < nextIdx.length; k++) {
      renderNext(hosts[nextIdx[k]], all, page);
    }

    // ③ 合作位：工具推荐 / 首页文字链 / banner，按 placement 独立渲染
    for (var m = 0; m < partnerIdx.length; m++) {
      renderPartnerHost(hosts[partnerIdx[m]], all, page);
    }

    // ③b 页脚同族站点小簇：3–4 条 self 位横排（内容站），无 self 位则隐藏
    for (var q = 0; q < footerIdx.length; q++) {
      renderFooterCluster(hosts[footerIdx[q]], all, page);
    }

    // ④ 合作专题文章：按站点分片渲染正文，不参与广告位候选池
    var articleHost = global.document && typeof global.document.querySelector === 'function'
      ? global.document.querySelector('[data-partner-articles]')
      : null;
    if (articleHost) renderPartnerArticles(articleHost, site, page);
  }

  /**
   * next 候选：type==='next' 且 trigger.pages（无则回退 pages）命中当前页、在投期内、URL 安全
   * @param all
   * @param page
   */
  function nextCandidates(all, page) {
    var out = [];
    for (var j = 0; j < all.length; j++) {
      var ad = all[j];
      if (!ad || ad.enabled === false || ad.type !== 'next') continue;
      if (!safeUrl(ad.url)) continue;
      if (!inPeriod(ad)) continue;
      var trig = ad.trigger && ad.trigger.pages;
      if (trig && trig.length) {
        var hit = false;
        for (var t = 0; t < trig.length; t++) { if (trig[t] === '*' || trig[t] === page) { hit = true; break; } }
        if (!hit) continue;
      } else if (!matchPage(ad, page) || !matchRegion(ad)) {
        continue;
      }
      out.push(ad);
    }
    return out;
  }

  /**
   * 页脚同族站点小簇：取 3–4 条 self 位横排（内容站「你可能也喜欢」），复用 inline 卡埋点；
   * 与广告位配额无关（页脚容器默认隐藏，仅 footerCluster 站点启用）。无 self 位则隐藏不占高。
   */
  function renderFooterCluster(host, all, page) {
    var cands = [];
    for (var j = 0; j < all.length; j++) {
      var ad = all[j];
      if (!ad || ad.enabled === false || ad.type !== 'self') continue;
      if (!safeUrl(ad.url) || !inPeriod(ad) || !matchPage(ad, page) || !matchRegion(ad)) continue;
      cands.push(ad);
    }
    if (!cands.length) { hideHost(host); return; }
    showHost(host);
    var list = global.document.createElement('div');
    list.className = 'adsl-list';
    pickMany(cands, Math.min(4, cands.length)).forEach(function (ad) {
      list.appendChild(buildCard(ad, 'footer'));
    });
    host.appendChild(list);
    host.setAttribute('data-ad-filled', '1');
  }

  /**
   * next 容器渲染：命中则一条静态接续卡（next_step_view/click 事件），无命中隐藏不占高
   * @param host
   * @param all
   * @param page
   */
  function renderNext(host, all, page) {
    var cands = nextCandidates(all, page);
    if (!cands.length) { hideHost(host); log('empty: next @', page); return; }
    showHost(host);
    var ad = pickOne(cands);
    var card = buildCard(ad, 'next');
    host.appendChild(card);
    observeView(card, ad, 'next');
    host.setAttribute('data-ad-filled', '1');
  }

  /**
   * 合作位容器自动补位：站点 HTML 未显式挂容器时，按位置语义插入到安全锚点。
   * 只补合作位，不改既有 inline / next 容器逻辑。
   */
  function ensurePartnerHosts(doc) {
    if (!doc || typeof doc.querySelector !== 'function') return;
    PARTNER_PLACEMENTS.forEach(function (placement) {
      if (doc.querySelector('[data-ad-slot="' + placement + '"]')) return;
      var parent = null;
      var before = null;
      if (placement === 'tool-list-featured') {
        var grid = doc.querySelector('#toolbox .tool-showcase-grid');
        var firstCard = grid ? null : doc.querySelector('.tool-card');
        parent = grid ? grid.parentNode : (firstCard ? firstCard.parentNode : null);
        before = grid || firstCard;
      } else if (placement === 'home-textlink') {
        var box = doc.querySelector('#toolbox .wrap');
        parent = box;
        before = box && (box.querySelector('.tool-showcase-grid') || box.querySelector('h3'));
      } else if (placement === 'banner120x60') {
        var main = doc.querySelector('main');
        parent = main;
        before = main && main.firstChild;
      }
      if (!parent) return;
      var host = doc.createElement('div');
      host.className = 'ad-slot';
      host.setAttribute('data-ad-slot', placement);
      host.setAttribute('data-ad-partner-auto', '1');
      parent.insertBefore(host, before || null);
    });

    // 合作专题文章使用中性容器，不进 [data-ad-slot] 扫描，也不参与广告位配额。
    if (!doc.querySelector('[data-partner-articles]')) {
      var articleHost = doc.createElement('section');
      articleHost.className = 'partner-articles partner-articles--standalone';
      articleHost.setAttribute('data-partner-articles', '1');
      var articleParent = doc.querySelector('main') || doc.body;
      if (articleParent) articleParent.appendChild(articleHost);
    }
  }

  /**
   * 合作位渲染：工具推荐 / 首页文字链 / 120×60 banner。
   * 与 inline 广告共用 JSON 与埋点，但按 placement 独立取数，避免抢占正文位。
   */
  function renderPartnerHost(host, all, page) {
    var placement = host.getAttribute('data-ad-slot') || '';
    var nowMs = Date.now();
    var cands = [];
    for (var i = 0; i < all.length; i++) {
      var ad = all[i];
      if (!ad || ad.enabled === false || ad.type === 'next') continue;
      if (!matchPage(ad, page) || !matchRegion(ad) || !matchPlacement(ad, placement) || !inPeriod(ad, nowMs)) continue;
      if (!safeUrl(ad.url)) continue;
      cands.push(ad);
    }
    if (!cands.length) { hideHost(host); log('empty: partner @', placement); return; }

    var doc = global.document;
    var chosen = pickOne(cands);
    host.innerHTML = '';
    showHost(host);
    var a = doc.createElement('a');
    a.className = 'adsl-partner' + (placement === 'banner120x60' ? ' adsl-partner-banner' : '');
    a.href = safeUrl(chosen.url);
    a.target = '_blank';
    a.setAttribute('rel', chosen.rel || 'sponsored noopener');
    a.setAttribute('data-track', 'ad_click');
    a.setAttribute('data-track-props', JSON.stringify({
      ad_id: chosen.id || '', slot: placement, type: chosen.type || 'partner', page: page,
    }));
    if (chosen.title) a.setAttribute('aria-label', chosen.title);

    if (placement === 'banner120x60') {
      var image = safeUrl(firstImage(chosen.image));
      if (image) {
        var img = doc.createElement('img');
        img.alt = chosen.title || '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        setAdImage(img, image, function () { if (img.parentNode) img.parentNode.style.display = 'none'; });
        a.appendChild(img);
      }
    }
    var body = doc.createElement('span');
    body.className = 'adsl-partner-body';
    var partnerKind = promoKind(chosen);
    appendText(body, 'adsl-partner-badge', partnerKind === 'paid' ? '广告' : (chosen.eyebrow || '相关推荐'));
    appendText(body, 'adsl-partner-title', chosen.title);
    appendText(body, 'adsl-partner-desc', chosen.desc);
    a.appendChild(body);
    host.appendChild(a);
    observeView(a, chosen, placement);
    host.setAttribute('data-ad-filled', '1');
  }

  /**
   * 合作专题文章：按站点分片渲染卡片列表，点击展开正文与截图。
   */
  function renderPartnerArticles(host, siteData, page) {
    var doc = global.document;
    var articles = (siteData && siteData.articles) || [];
    var nowMs = Date.now();
    var visible = [];
    for (var i = 0; i < articles.length; i++) {
      var item = articles[i];
      if (!item || item.enabled === false) continue;
      if (!matchPage(item, page) || !matchRegion(item) || !inPeriod(item, nowMs)) continue;
      visible.push(item);
    }
    if (!visible.length) { hideHost(host); return; }
    showHost(host);
    host.innerHTML = '';

    var inner = doc.createElement('div');
    inner.className = 'partner-articles-inner';
    var head = doc.createElement('div');
    head.className = 'partner-articles-head';
    appendText(head, 'adsl-partner-badge', '广告');
    appendText(head, '', '专题推荐');
    inner.appendChild(head);

    var list = doc.createElement('div');
    list.className = 'partner-articles-list';
    visible.forEach(function (article) {
      var box = doc.createElement('article');
      box.className = 'partner-articles-item';
      appendText(box, 'partner-articles-title', article.title);
      appendText(box, 'partner-articles-summary', article.summary || '');
      var open = doc.createElement('button');
      open.type = 'button';
      open.className = 'partner-articles-open';
      open.textContent = '查看专题 →';
      box.appendChild(open);

      var detail = doc.createElement('div');
      detail.className = 'partner-articles-detail';
      appendText(detail, 'partner-articles-content', article.content || '');
      var screenshots = Array.isArray(article.screenshots) ? article.screenshots : [];
      screenshots.forEach(function (src) {
        var image = safeUrl(src);
        if (!image) return;
        var img = doc.createElement('img');
        img.className = 'partner-articles-shot';
        img.alt = article.title || '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        setAdImage(img, image, function () { if (img.parentNode) img.parentNode.removeChild(img); });
        detail.appendChild(img);
      });
      if (safeUrl(article.url)) {
        var link = doc.createElement('a');
        link.href = safeUrl(article.url);
        link.target = '_blank';
        link.rel = article.rel || 'sponsored noopener';
        link.textContent = '访问合作方官网 →';
        detail.appendChild(link);
      }
      open.addEventListener('click', function () {
        detail.classList.toggle('is-open');
        open.textContent = detail.classList.contains('is-open') ? '收起专题 ↑' : '查看专题 →';
      });

      box.appendChild(detail);
      list.appendChild(box);
      observeView(box, { id: article.id, type: 'partner_article' }, 'partner-article');
    });
    inner.appendChild(list);
    host.appendChild(inner);
    host.setAttribute('data-partner-articles-filled', '1');
  }

  function boot() {
    var doc = global.document;
    if (!doc) return;
    ensurePartnerHosts(doc);
    var hosts = collectHosts(doc);
    if (!hosts.length) return;
    injectStyle(doc);

    // SPA（如 main-tool H5 端）路由切换后新挂载的容器：命中本地缓存直接渲染，不再等网络
    if (lastData) { apply(lastData, hosts); return; }

    var hasFallback = CONFIG.fallbackSrc && CONFIG.fallbackSrc !== CONFIG.src;

    if (CONFIG.localFirst && hasFallback) {
      loadJson(CONFIG.fallbackSrc, function (local) {
        if (local) { lastData = local; apply(local, hosts); }
        loadJson(CONFIG.src, function (remote) {
          if (!remote) { if (!local) log('no ad data at all'); return; }
          if (sameVersion(local, remote)) { log('remote same version, keep local'); return; }
          // 远程分片对本站为空（本站未纳入集中 OSS 分片 / 分片无广告）：
          // 不得用空结果覆盖已渲染的本地兜底——否则「本地兜底永不生效」（coupon 站实测：
          // coupon-zangeng 无分片 → 先渲染本地 3 条自营位，再被空远程抹成三处全空）。
          if (!slotsOf(remote).length && slotsOf(local).length) { log('remote shard empty for this site, keep local fallback'); return; }
          lastData = remote;
          apply(remote, hosts);
        });
      });
      return;
    }

    loadJson(CONFIG.src, function (data) {
      if (data) { lastData = data; apply(data, hosts); return; }
      if (hasFallback) {
        log('fallback to local:', CONFIG.fallbackSrc);
        loadJson(CONFIG.fallbackSrc, function (local) { if (local) { lastData = local; apply(local, hosts); } });
      }
    });
  }

  // WO-393：脚本加载时（defer，早于 DOMContentLoaded 的 govern）已带 promo 静音的宿主视为
  // 静态静音页，跳过 fetch；运行期 govern 打上的 promo 不算——那类位由 showHost 清标记后仍可见。
  function snapshotStaticMuted(selector) {
    var out = [];
    try {
      var nodes = (global.document || {}).querySelectorAll ? global.document.querySelectorAll(selector) : [];
      for (var i = 0; i < nodes.length; i++) out.push(nodes[i]);
    } catch (e) { /* 静默降级 */ }
    return out;
  }
  var STATIC_MUTED_AD = snapshotStaticMuted('[data-ad-slot][data-shell-muted="promo"]');

  // 扫描尚未处理过的容器并标记（静态站一次性加载与 SPA 多次 scan 共用）
  function collectHosts(doc) {
    var all = doc.querySelectorAll('[data-ad-slot]');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      if (all[i].getAttribute('data-ad-scanned') === '1') continue;
      all[i].setAttribute('data-ad-scanned', '1');
      // WO-393：静态静音位不拉广告，避免静音页对 OSS / alicdn 产生请求。
      if (STATIC_MUTED_AD.indexOf(all[i]) !== -1) continue;
      out.push(all[i]);
    }
    return out;
  }

  if (global.document && global.document.readyState === 'loading') {
    global.document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  // scan：供 SPA（uni-app H5 等）页面/组件挂载后手动补扫新容器；已渲染过的不会重复处理
  global.AdSlots = {
    render: buildCard, pageId: pageId, config: CONFIG, scan: boot,
    destroy: function () {
      docHosts(global.document).forEach(clearHostTimers);
      expiredFixed = {};
    },
  };
})(window);
