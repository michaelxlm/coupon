/**
 * host-embed.js · 宿主侧 iframe 自适应助手（「链接磁铁」宿主腿）
 *
 * 给谁用：想在**自己的页面**里嵌我们工具（2002cs.com / fangkelianmeng.com 等）的站长。
 *         不引这个脚本也能嵌（直接放 <iframe src="…?embed=1"> 就行），差别只在
 *         iframe 高度：不引就要自己监听子页 postMessage，否则会出滚动条。
 *
 * 用法一（声明式，推荐粘进宿主页面）：
 *   <div data-visitor-widget="color-picker"
 *        data-src="https://2002cs.com/color-picker.html?embed=1&ads=0&src=embed_color_picker"></div>
 *   <script src="https://2002cs.com/assets/js/host-embed.js"></script>
 *
 * 用法二（手动）：
 *   VisitorHost.mount('#my-box', 'https://2002cs.com/color-picker.html?embed=1');
 *   VisitorHost.mountAll();   // 批量挂 [data-visitor-widget]
 *
 * 可选全局配置（放在 <script src> 之前）：
 *   window.VisitorHostConfig = {
 *     trustedOrigins: [ 'https://2002cs.com' ],  // 显式白名单；与自动信任取并集
 *     strictOrigins: false,                      // true = 只认显式白名单，不再自动信任 data-src 的域
 *     defaultBase: 'https://2002cs.com',         // data-visitor-widget 未给 data-src 时的推导域名
 *     maxHeight: 1600, minHeight: 280,
 *   };
 *
 * 自动做的事：
 *   1. 创建 iframe（自动补 ?embed=1，令子页精简外壳、保留署名回链）
 *   2. 监听子页回传高度并调整 iframe（**同时接两套协议**：本站矩阵的
 *      { source:'visitor-widget', type:'height' } 与各静态页 site-chrome.js 的
 *      { type:'cs-color-tool:height' }，第三方直引我们工具页时后一套才是实际发出的）
 *   3. 支持批量 data 属性挂载（data-src / data-min-height / data-max-height / data-title）
 *   4. origin 校验：默认只信任矩阵域名 + 宿主自己在 data-src / mount() 里显式声明的
 *      URL 的 origin（宿主指定要嵌哪个站即为授权），可用 strictOrigins 收紧
 *   静默失败：任何异常都不抛出、不阻断宿主页面。
 */
(function (w, d) {
  'use strict';

  var cfg = w.VisitorHostConfig || {};

  // 矩阵默认白名单；宿主可经 cfg.trustedOrigins 追加（不是替换，除非给数组）
  var TRUSTED_ORIGINS = [
    'https://fangkelianmeng.com',
    'https://2002cs.com',
    'https://img.fangkelianmeng.com',
    'https://xuliming.com',
  ];
  if (Object.prototype.toString.call(cfg.trustedOrigins) === '[object Array]' && cfg.trustedOrigins.length) {
    TRUSTED_ORIGINS = cfg.trustedOrigins.slice();
  }
  // 宿主显式 mount 过的目标 origin：等于宿主自己声明「我要收这个域的消息」
  var DECLARED_ORIGINS = {};

  var DEFAULT_MIN = cfg.minHeight || 280;
  var DEFAULT_MAX = cfg.maxHeight || 1600;
  var DEFAULT_BASE = cfg.defaultBase || 'https://fangkelianmeng.com';

  // 追加进自动信任集（幂等，避免同一 iframe 重复 load 把数组撑大）
  function declareOrigin(origin) {
    if (origin && origin !== 'null') DECLARED_ORIGINS[origin] = 1;
  }

  function originOf(url) {
    if (!url) return '';
    try {
      if (w.URL) return new w.URL(url, d.baseURI || w.location.href).origin;
    } catch (e) {}
    var m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(String(url));
    return m ? m[1] : '';
  }

  function trustOrigin(origin) {
    if (!origin || origin === 'null') return true; // file:// / iframe src=data: 等无 origin 场景
    for (var i = 0; i < TRUSTED_ORIGINS.length; i++) {
      if (TRUSTED_ORIGINS[i] === origin) return true;
    }
    if (cfg.strictOrigins) return false;
    return DECLARED_ORIGINS[origin] === 1 || origin === w.location.origin;
  }

  function ensureEmbedParam(src) {
    if (!src) return src;
    return src.indexOf('?') === -1 ? src + '?embed=1' : src + '&embed=1';
  }

  // 两套协议的高度上限各自记录在帧上（历史上这里读的是 mount() 作用域外的 opts，
  // 一旦收到高度消息就 ReferenceError，自适应从未生效过——现按帧存。）
  function applyHeight(frame, height) {
    var lim = frame.__visitorHostMax || DEFAULT_MAX;
    var floor = frame.__visitorHostMin || DEFAULT_MIN;
    var h = Math.round(Number(height) || 0);
    if (!h) return;
    frame.style.height = Math.max(floor, Math.min(h, lim)) + 'px';
  }

  function findFrame(message) {
    var frames = d.querySelectorAll('iframe[data-visitor-mounted]');
    var href = message && message.href;
    if (href) {
      var stem = String(href).split('?')[0];
      for (var i = 0; i < frames.length; i++) {
        if (frames[i].src && frames[i].src.indexOf(stem) !== -1) return frames[i];
      }
    }
    return frames.length === 1 ? frames[0] : null; // 只有一个 iframe 时不必靠 href 对号
  }

  function mount(target, src, opts) {
    opts = opts || {};
    var el = typeof target === 'string' ? d.querySelector(target) : target;
    if (!el) return null;

    var existing = el.querySelector('iframe[data-visitor-mounted]');
    if (existing) return existing;

    var finalSrc = ensureEmbedParam(src);
    var iframe = d.createElement('iframe');
    iframe.src = finalSrc;
    iframe.style.width = '100%';
    iframe.style.border = '0';
    iframe.style.minHeight = (opts.minHeight || DEFAULT_MIN) + 'px';
    iframe.style.height = (opts.minHeight || DEFAULT_MIN) + 'px';
    iframe.setAttribute('data-visitor-mounted', '1');
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('referrerpolicy', 'origin');
    if (opts.allowSameOrigin !== false) iframe.setAttribute('allow', 'same-origin');
    iframe.setAttribute('title', opts.title || 'Embedded tool');
    iframe.__visitorHostMin = opts.minHeight || DEFAULT_MIN;
    iframe.__visitorHostMax = opts.maxHeight || DEFAULT_MAX;

    el.appendChild(iframe);
    declareOrigin(originOf(finalSrc));

    // 子页侧监听 cs-color-tool:hello / init 后才回高度，父页两个命名空间都要问一次
    iframe.addEventListener('load', function () {
      try {
        iframe.contentWindow.postMessage({ source: 'visitor-widget-host', type: 'init' }, '*');
        iframe.contentWindow.postMessage({ type: 'cs-color-tool:hello' }, '*');
      } catch (e) {}
    });

    return iframe;
  }

  // 全局单例监听：两套高度协议一并接，按 origin 白名单过滤
  if (!w.__visitorHostListenerAttached) {
    w.__visitorHostListenerAttached = true;
    w.addEventListener('message', function (e) {
      var msg = e.data || {};
      if (typeof msg !== 'object' || !msg.type) return;
      var isMatrix = msg.source === 'visitor-widget' && msg.type === 'height';
      var isChrome = msg.type === 'cs-color-tool:height';
      if (!isMatrix && !isChrome) return;
      if (!trustOrigin(e.origin)) return;
      var frame = findFrame(msg);
      if (frame) applyHeight(frame, msg.height);
    });
  }

  function autoMount() {
    var nodes = d.querySelectorAll('[data-visitor-widget]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.getAttribute('data-visitor-mounted') === '1') continue;
      var tool = n.getAttribute('data-visitor-widget') || '';
      var src = n.getAttribute('data-src') || (DEFAULT_BASE + '/' + tool + '.html');
      n.setAttribute('data-visitor-mounted', '1');
      mount(n, src, {
        minHeight: parseInt(n.getAttribute('data-min-height') || String(DEFAULT_MIN), 10),
        maxHeight: parseInt(n.getAttribute('data-max-height') || String(DEFAULT_MAX), 10),
        title: n.getAttribute('data-title') || (tool ? tool + ' widget' : 'Embedded tool'),
      });
    }
  }

  w.VisitorHost = {
    mount: mount,
    mountAll: autoMount,
    autoMount: autoMount,
    trustOrigin: trustOrigin,
    setTrustedOrigins: function (arr) {
      TRUSTED_ORIGINS = Object.prototype.toString.call(arr) === '[object Array]' ? arr.slice() : TRUSTED_ORIGINS;
    },
    version: '1.1.0',
  };

  if (d.readyState === 'loading') {
    d.addEventListener('DOMContentLoaded', autoMount);
  } else {
    autoMount();
  }
})(window, document);
