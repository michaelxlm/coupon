/* ==========================================================================
   site-shell.js · 九站展示层统一运行时（Site Shell Spec v1.0）
   单一事实源：packages/static-build-kit/shared/site-shell.js
   职责：① 写入品牌色 ② 广告/券/图位硬配额（S4） ③ 短内容页标记（S5）
        ④ 统一回到顶部 ⑤ 主题切换（WO-197 契约，数据契约防双绑）
   页脚/关于/互链由构建期注入，运行时不改动 DOM 结构。
   零依赖、ES5、可被 defer 加载；配置来自 #site-shell-config（构建期注入）。
   ========================================================================== */
(function (global) {
  'use strict';
  var doc = global.document;
  if (!doc) return;

  /* ----------------------------- 主题（WO-197 · 七站统一契约） ----------------------------- */
  /* site-shell.js 是所有静态站页面都加载的通用运行时，这里提供最小化的主题切换实现：
     与各站 app.js/home-core.js 的主题处理完全等价（键名 mrx_theme、三态 auto/light/dark、
     图标按「模式」渲染、每点循环一次图标必变）。
     
     防双绑机制：各站运行时（home-core.js / app.js / theme.js 等）在 applyTheme 后会给
     按钮写 data-theme-mode 属性。site-shell.js 检测到该属性即跳过绑定。搜索页/独立页
     等只加载 site-shell 的页面没有这些属性，由此获得免费的主题处理。 */
  var THEME_KEY = 'mrx_theme';
  var THEME_MODES = ['auto', 'light', 'dark'];
  var THEME_ICON = {
    auto: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"></circle><path d="M12 4a8 8 0 0 0 0 16"></path></svg>',
    light: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"></path></svg>',
    dark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 15.5A8 8 0 1 1 8.5 4a6.5 6.5 0 0 0 11.5 11.5Z"></path></svg>'
  };
  var THEME_LABEL = { auto: '自动', light: '亮色', dark: '暗色' };

  function storedTheme() {
    try { return global.localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }
  function saveTheme(v) {
    try { global.localStorage.setItem(THEME_KEY, v); } catch (e) {}
  }
  function resolveActual(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    try {
      if (global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
      if (global.matchMedia && global.matchMedia('(prefers-color-scheme: light)').matches) return 'light';
    } catch (e) {}
    var def = doc.documentElement.getAttribute('data-theme-default');
    return def === 'dark' ? 'dark' : 'light';
  }

  function applyThemeSiteShellOnly(actual, mode) {
    // site-shell 专属命名，避免与各站 applyTheme 混淆
    doc.documentElement.setAttribute('data-theme', actual);
    var btns = doc.querySelectorAll('#themeToggle, .theme-toggle');
    for (var bi = 0; bi < btns.length; bi++) {
      var btn = btns[bi];
      if (!btn) continue;
      var m = THEME_MODES.indexOf(mode) >= 0 ? mode : 'auto';
      var next = THEME_MODES[(THEME_MODES.indexOf(m) + 1) % THEME_MODES.length];
      var iconBox = btn.querySelector('.theme-toggle-icon') || btn;
      iconBox.innerHTML = THEME_ICON[m];
      iconBox.setAttribute('data-theme-icon', m);
      btn.setAttribute('data-theme-icon', m);
      btn.setAttribute('data-theme-mode', m);
      btn.setAttribute('data-theme-next', next);
      var tip = '当前主题：' + THEME_LABEL[m] + '（点击切换为' + THEME_LABEL[next] + '）';
      btn.setAttribute('aria-label', tip);
      btn.setAttribute('title', tip);
    }
  }

  function initTheme() {
    var pref = storedTheme();
    // 先把按钮图标/属性刷成当前模式 —— 如果各站运行时已执行过，data-theme-mode 已存在则跳过
    var btns = doc.querySelectorAll('#themeToggle, .theme-toggle');
    for (var bi = 0; bi < btns.length; bi++) {
      var btn = btns[bi];
      if (!btn || btn.getAttribute('data-theme-mode')) continue; // 站运行时已处理，跳过
      // 首次运行：应用主题态 + 绑定点击
      applyThemeSiteShellOnly(resolveActual(pref), pref);
      btn.setAttribute('data-theme-bound', 'site-shell');
      btn.addEventListener('click', function () {
        var cur = storedTheme();
        var idx = THEME_MODES.indexOf(cur);
        var next = idx >= 0 ? THEME_MODES[(idx + 1) % 3] : 'auto';
        saveTheme(next);
        applyThemeSiteShellOnly(resolveActual(next), next);
      });
    }
  }

  var cfg = null;
  var cfgNode = doc.getElementById('site-shell-config');
  if (cfgNode) {
    try { cfg = JSON.parse(cfgNode.textContent || cfgNode.innerText || '{}'); } catch (e) { cfg = null; }
  }
  if (!cfg || !cfg.key) return;

  var Q = cfg.quota || { total: 2, aboveFold: 1, aux: 1, next: 1 };
  // 小程序码位（data-mp-slot）是功能入口而非推广物料：扫码复验要求每站每页稳定可见，
  // 不参与广告/券/图位的首屏硬配额。若把它留在 HOST_SEL 里，govern() 会按
  // 「footer/carousel 位必静音 + aux 超额」给它打 data-shell-muted=promo，
  // site-shell.css 的 [data-shell-muted]{display:none!important} 会把卡片整个藏掉
  // （WO-140 重出码后九站均踩此坑：manifest 13/13 ok、卡片已渲染，用户却看不到二维码）。
  var HOST_SEL = '[data-ad-slot],[data-coupon-slot],[data-img-slot]';

  try { doc.documentElement.style.setProperty('--ss-brand', cfg.brand || '#3b6cff'); } catch (e) {}
  doc.documentElement.setAttribute('data-site-shell', 'ready');

  function attr(el, name) { return el.getAttribute(name) || ''; }
  function placement(el) {
    return attr(el, 'data-ad-slot') || attr(el, 'data-coupon-slot') ||
      attr(el, 'data-img-slot') || 'other';
  }
  function isAux(el) {
    return el.hasAttribute('data-coupon-slot') || el.hasAttribute('data-img-slot');
  }
  function isNext(el) { return attr(el, 'data-ad-slot') === 'next'; }
  function priority(el) {
    var p = attr(el, 'data-ad-slot');
    if (p === 'inline') return 100;
    if (p === 'next') return 80;
    if (el.hasAttribute('data-coupon-slot')) return 60;
    if (el.hasAttribute('data-img-slot')) return 50;
    if (p === 'carousel') return 10;
    if (p === 'footer') return 5;
    return 20;
  }
  function docTop(el) {
    try { return el.getBoundingClientRect().top + (global.pageYOffset || doc.documentElement.scrollTop || 0); }
    catch (e) { return 99999; }
  }
  function setMuted(el, on) {
    if (!el || el.nodeType !== 1) return;
    if (on) {
      if (el.getAttribute('data-shell-muted') === 'promo') return;
      el.setAttribute('data-shell-muted', 'promo');
    } else {
      if (el.getAttribute('data-shell-muted') === 'promo') el.removeAttribute('data-shell-muted');
    }
    // 外层只剩这一个推广位时连整节隐藏，避免留下空白占位
    var parent = el.parentElement;
    for (var i = 0; i < 2 && parent && parent !== doc.body; i++) {
      var text = (parent.textContent || '').replace(/\s/g, '');
      if (text.length < 3 && parent.children.length <= 1) {
        if (on) parent.setAttribute('data-shell-muted', 'promo');
        else if (parent.getAttribute('data-shell-muted') === 'promo') parent.removeAttribute('data-shell-muted');
        parent = parent.parentElement;
      } else break;
    }
  }

  /** 判断 slot 是否已完成异步渲染（有数据填充或明确空态）；未完成的预留高度不参与配额 */
  function isSlotUnresolved(el) {
    if (el.hasAttribute('data-ad-slot'))
      return !el.hasAttribute('data-ad-filled') && !el.hasAttribute('data-ad-empty');
    if (el.hasAttribute('data-coupon-slot'))
      return !el.hasAttribute('data-coupon-filled');
    if (el.hasAttribute('data-img-slot'))
      return !el.hasAttribute('data-img-filled');
    return false;
  }

  /** 广告硬配额：优先级 + 首屏 + 辅助位 + 总数四道闸 */
  function govern() {
    var nodes = doc.querySelectorAll(HOST_SEL);
    var list = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.closest && el.closest('.ss-slots')) continue;
      // 未渲染的宿主（被 :empty / data-ad-empty / 页脚隐藏）不参与配额，避免占用首屏名额
      if (el.getClientRects && el.getClientRects().length === 0) continue;
      // CLS 修复：slot-loader 异步渲染前 CSS 预留了 min-height，首帧 govern() 不应把
      // 仅有预留高度、尚无实际数据的宿主计入配额并静音，否则 display:none 导致整节塌陷。
      // 等 filled/empty 标记到位后 MutationObserver 重算，此时静音属 hadRecentChange、不计入 CLS。
      if (isSlotUnresolved(el)) continue;
      list.push({ el: el, i: i, p: priority(el), top: docTop(el) });
    }
    list.sort(function (a, b) { return b.p - a.p || a.i - b.i; });

    var kept = 0, above = 0, aux = 0, next = 0;
    var fold = (global.innerHeight || 800) * 0.9;
    for (var j = 0; j < list.length; j++) {
      var it = list[j];
      var el2 = it.el;
      var pl = placement(el2);
      var isAux2 = isAux(el2);
      var isNext2 = isNext(el2);
      var firstScreen = it.top >= -50 && it.top < fold;
      var mute = false;
      if (pl === 'carousel' || pl === 'footer') mute = true;
      if (isNext2 && next >= (Q.next || 1)) mute = true;
      if (isAux2 && aux >= (Q.aux || 1)) mute = true;
      if (kept >= (Q.total || 2)) mute = true;
      if (!mute && firstScreen && above >= (Q.aboveFold || 1)) mute = true;
      setMuted(el2, mute);
      if (!mute) {
        kept++;
        if (firstScreen) above++;
        if (isAux2) aux++;
        if (isNext2) next++;
      }
    }
  }

  function markShortContent() {
    if (cfg.type !== 'content') return;
    var main = doc.querySelector('main') || doc.getElementById('main');
    if (!main) return;
    var text = (main.textContent || '').replace(/\s/g, '');
    if (text.length < 400) doc.body.setAttribute('data-site-shell-short', '1');
  }

  function backToTop() {
    if (doc.getElementById('site-shell-top')) return;
    // 站群统一「回到顶部」：历史站点各自带 .back-to-top / #backToTop 等控件，
    // 与统一按钮并存时会出现两个重叠的悬浮箭头（多数历史站点如此）。
    // 先隐藏站点自带控件，仅保留统一实现（顶部不显示、滚动 600px 后淡入），避免重复与样式漂移。
    var legacy = doc.querySelectorAll('.back-to-top, #backToTop, #back-to-top, [data-back-to-top]');
    for (var li = 0; li < legacy.length; li++) {
      legacy[li].setAttribute('data-shell-hidden', '1');
      legacy[li].style.display = 'none';
    }
    var btn = doc.createElement('button');
    btn.id = 'site-shell-top';
    btn.type = 'button';
    btn.setAttribute('aria-label', '回到顶部');
    btn.textContent = '↑';
    btn.onclick = function () {
      try { global.scrollTo({ top: 0, behavior: 'smooth' }); }
      catch (e) { global.scrollTo(0, 0); }
    };
    doc.body.appendChild(btn);
    // 右下角可能已有 AI 助手气泡(.aiw-b) / 分享按钮(.fab-share)：二者 z-index 更高且占同一角，
    // 会直接把「回到顶部」盖住（实测 aiw-b z-index 9998 > 本按钮）。检测到冲突就上移按钮，
    // 避免多个悬浮角标堆叠。气泡多由外部脚本异步注入，故延时复检两次。
    function place() {
      var hit = false;
      var els = doc.querySelectorAll('.aiw-b, .fab-share');
      for (var i = 0; i < els.length; i++) {
        if (els[i].getClientRects && els[i].getClientRects().length) { hit = true; break; }
      }
      if (hit) btn.classList.add('has-corner-float');
      else btn.classList.remove('has-corner-float');
    }
    place();
    global.setTimeout(place, 1200);
    global.setTimeout(place, 2600);
    var ticking = false;
    try {
      global.addEventListener('scroll', function () {
        if (ticking) return;
        ticking = true;
        global.setTimeout(function () {
          ticking = false;
          if ((global.pageYOffset || 0) > 600) btn.classList.add('is-visible');
          else btn.classList.remove('is-visible');
        }, 120);
      }, { passive: true });
    } catch (e) {
      global.addEventListener('scroll', function () {
        btn.classList.toggle('is-visible', (global.pageYOffset || 0) > 600);
      });
    }
    doc.addEventListener('click', function (e) {
      var a = e.target;
      while (a && a !== doc.body && a.tagName !== 'A') a = a.parentElement;
      if (a && a.getAttribute && a.getAttribute('href') === '#top') {
        e.preventDefault();
        btn.onclick();
      }
    });
  }

  function boot() {
    govern();
    markShortContent();
    backToTop();
    initTheme();
    // 广告 SDK / 券位组件稍后异步渲染，补齐几次复算；MutationObserver 兜底 DOM 变化
    global.setTimeout(govern, 800);
    global.setTimeout(govern, 2000);
    if (global.MutationObserver) {
      var runs = 0, timer = null;
      var mo = new global.MutationObserver(function () {
        if (timer) global.clearTimeout(timer);
        timer = global.setTimeout(function () {
          runs++;
          govern();
          if (runs >= 12) mo.disconnect();
        }, 400);
      });
      mo.observe(doc.body, { childList: true, subtree: true });
    }
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof window !== 'undefined' ? window : this);
