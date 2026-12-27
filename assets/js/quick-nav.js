/* ==========================================================================
   quick-nav.js · 全站统一的 Ctrl/⌘+K 搜索 + 最近浏览 + 收藏（零依赖，纯静态可用）
   —— 本文件为各站共用的唯一权威副本（packages/site-sdk/src 为单一事实源），
      由 site-sdk/sync.js 分发到各站 assets/js/，由 apply-site-shell.js 注入页面。
   数据全部来自浏览器本地 localStorage 与同源 sitemap.xml，不上传任何输入。
   未触发快捷键 / 未打开面板时不改动页面视觉，不影响首屏布局与主题契约。
   ========================================================================== */

(function (global) {
  'use strict';

  var doc = global.document;
  if (!doc || !doc.documentElement) return;

  var RECENT_KEY = 'qn_recent';
  var FAV_KEY = 'qn_favs';
  var MAX_RECENT = 12;
  var MAX_FAVS = 30;
  var MAX_URLS = 600;
  var panel = null;
  var index = [];
  var loaded = false;
  var loading = null;

  function read(key) {
    try {
      var v = JSON.parse(global.localStorage.getItem(key) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function write(key, list) {
    try { global.localStorage.setItem(key, JSON.stringify(list)); } catch (e) { /* 无痕忽略 */ }
  }
  function cleanUrl(u) {
    try { return new URL(u, global.location.href).href; } catch (e) { return u; }
  }
  function isSameOrigin(u) {
    try { return new URL(u, global.location.href).origin === global.location.origin; } catch (e) { return false; }
  }
  function esc(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function labelOf(url) {
    var p;
    try { p = new URL(url, global.location.href).pathname; } catch (e) { return url; }
    var last = p.split('/').pop() || '首页';
    try { last = decodeURIComponent(last); } catch (e) { /* 忽略 */ }
    return last.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ') || '首页';
  }
  function currentEntry() {
    return { url: cleanUrl(global.location.pathname + global.location.search), title: doc.title || labelOf(global.location.href) };
  }

  function recordRecent() {
    var entry = currentEntry();
    if (!isSameOrigin(entry.url)) return;
    var list = read(RECENT_KEY).filter(function (x) { return x && x.url !== entry.url; });
    list.unshift(entry);
    write(RECENT_KEY, list.slice(0, MAX_RECENT));
  }
  function isFav(url) {
    return read(FAV_KEY).some(function (x) { return x && x.url === url; });
  }
  function toggleFav() {
    var entry = currentEntry();
    var list = read(FAV_KEY).filter(function (x) { return x && x.url !== entry.url; });
    var added = !isFav(entry.url);
    if (added) list.unshift(entry);
    write(FAV_KEY, list.slice(0, MAX_FAVS));
    return added;
  }

  function parseLocs(xml) {
    var out = [];
    var re = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
    var m;
    // sitemap.xml 本身同源拉取，其 <loc> 为生产绝对 URL；归一到当前站点路径，便于本地/预览同源跳转
    while ((m = re.exec(xml)) !== null) {
      try {
        var parsed = new URL(m[1].replace(/&amp;/g, '&'), global.location.href);
        out.push(cleanUrl(parsed.pathname + parsed.search));
      } catch (e) { /* 跳过非法 URL */ }
    }
    return out;
  }
  function fetchText(url) {
    return fetch(url, { credentials: 'same-origin' }).then(function (r) {
      return r.ok ? r.text() : '';
    }).catch(function () { return ''; });
  }
  function loadIndex() {
    if (loaded) return Promise.resolve(index);
    if (loading) return loading;
    loading = fetchText('/sitemap.xml').then(function (xml) {
      if (!xml) return [];
      var locs = parseLocs(xml);
      if (/<sitemapindex/i.test(xml)) {
        return Promise.all(locs.slice(0, 4).map(fetchText)).then(function (parts) {
          return parts.reduce(function (acc, s) { return acc.concat(parseLocs(s)); }, []);
        });
      }
      return locs;
    }).then(function (urls) {
      var seen = Object.create(null);
      index = urls.filter(function (u) {
        if (seen[u]) return false;
        seen[u] = 1;
        return true;
      }).slice(0, MAX_URLS).map(function (u) {
        return { url: u, title: labelOf(u) };
      });
      loaded = index.length > 0;
      return index;
    });
    return loading;
  }

  function styles() {
    var s = doc.createElement('style');
    s.id = 'qn-style';
    s.textContent = [
      '#qn-panel{position:fixed;inset:0;z-index:var(--z-modal,1050);display:none;align-items:flex-start;justify-content:center;padding:10vh 16px 16px;background:rgba(10,14,24,.48);font-family:inherit}',
      '#qn-panel.is-open{display:flex}',
      '#qn-box{width:min(92vw,560px);max-height:72vh;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--border,#d8dde6);border-radius:14px;background:var(--surface,#fff);color:var(--text,#16181d);box-shadow:0 18px 48px rgba(0,0,0,.22)}',
      '#qn-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--border,#d8dde6)}',
      '#qn-input{flex:1;min-width:0;border:none;outline:none;background:transparent;color:inherit;font:inherit;font-size:.95rem}',
      '#qn-fav{flex:0 0 auto;border:1px solid var(--border,#d8dde6);border-radius:8px;background:transparent;color:inherit;font-size:.78rem;padding:5px 9px;cursor:pointer}',
      '#qn-close{flex:0 0 auto;border:none;background:transparent;color:var(--text-mute,#6b7280);font-size:1.25rem;line-height:1;cursor:pointer}',
      '#qn-list{margin:0;padding:6px;list-style:none;overflow:auto;flex:1}',
      '#qn-list li{margin:0}',
      '#qn-list button{display:flex;flex-direction:column;gap:2px;width:100%;padding:8px 10px;border:none;border-radius:8px;background:transparent;color:inherit;text-align:left;font:inherit;cursor:pointer}',
      '#qn-list button:hover,#qn-list button.is-active{background:var(--surface-2,rgba(47,107,255,.08))}',
      '#qn-list strong{font-size:.875rem;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#qn-list em{font-size:.72rem;font-style:normal;color:var(--text-mute,#6b7280);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#qn-group{padding:8px 12px 4px;font-size:.72rem;color:var(--text-mute,#6b7280);border-top:1px solid var(--border,#d8dde6)}',
      '#qn-group:first-child{border-top:none}',
      '#qn-empty{padding:18px 14px;font-size:.82rem;color:var(--text-mute,#6b7280)}',
      '@media (prefers-reduced-motion:reduce){#qn-panel *{transition:none!important}}'
    ].join('\n');
    doc.head.appendChild(s);
  }

  function render(items, opts) {
    var list = panel.querySelector('#qn-list');
    list.innerHTML = '';
    var html = '';
    if (opts && opts.group) html += '<div id="qn-group">' + esc(opts.group) + '</div>';
    if (!items.length) {
      html += '<div id="qn-empty">' + esc((opts && opts.empty) || '暂无匹配结果') + '</div>';
    } else {
      html += items.map(function (it, i) {
        return '<li><button type="button" data-url="' + esc(it.url) + '"' + (i === 0 ? ' class="is-active"' : '') + '>' +
          '<strong>' + esc(it.title) + '</strong><em>' + esc(it.url.replace(/^https?:\/\/[^/]+/, '')) + '</em></button></li>';
      }).join('');
    }
    list.innerHTML = html;
  }

  function open() {
    if (!panel) {
      styles();
      panel = doc.createElement('div');
      panel.id = 'qn-panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', '站内搜索与最近浏览');
      panel.innerHTML = '<div id="qn-box"><div id="qn-head">' +
        '<input id="qn-input" type="search" placeholder="搜页面标题或路径，支持 Ctrl/⌘+K" aria-label="站内搜索">' +
        '<button id="qn-fav" type="button">收藏当前页</button>' +
        '<button id="qn-close" type="button" aria-label="关闭">×</button>' +
        '</div><ul id="qn-list"></ul></div>';
      doc.body.appendChild(panel);
      panel.addEventListener('click', function (e) {
        if (e.target === panel || e.target.id === 'qn-close') { close(); return; }
        var favBtn = e.target.closest('#qn-fav');
        if (favBtn) {
          var added = toggleFav();
          favBtn.textContent = added ? '已收藏 ✓' : '已取消收藏';
          if (panel.querySelector('#qn-input').value.trim()) search(); else showDefaults();
          return;
        }
        var btn = e.target.closest('#qn-list button[data-url]');
        if (btn) { global.location.href = btn.getAttribute('data-url'); }
      });
      panel.querySelector('#qn-input').addEventListener('input', search);
      panel.querySelector('#qn-input').addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          var btns = [].slice.call(panel.querySelectorAll('#qn-list button[data-url]'));
          if (!btns.length) return;
          var cur = btns.findIndex(function (b) { return b.classList.contains('is-active'); });
          var next = e.key === 'ArrowDown' ? Math.min(btns.length - 1, cur + 1) : Math.max(0, cur - 1);
          btns.forEach(function (b) { b.classList.remove('is-active'); });
          btns[next].classList.add('is-active');
          btns[next].scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          var active = panel.querySelector('#qn-list button.is-active');
          if (active) global.location.href = active.getAttribute('data-url');
        }
      });
    }
    panel.classList.add('is-open');
    panel.querySelector('#qn-fav').textContent = isFav(currentEntry().url) ? '已收藏 ✓' : '收藏当前页';
    var input = panel.querySelector('#qn-input');
    input.value = '';
    showDefaults();
    input.focus();
    loadIndex();
  }
  function close() {
    if (panel) panel.classList.remove('is-open');
  }
  function showDefaults() {
    var favs = read(FAV_KEY);
    var recent = read(RECENT_KEY);
    var items = favs.concat(recent.filter(function (r) {
      return !favs.some(function (f) { return f.url === r.url; });
    })).slice(0, 12);
    if (items.length) {
      render(items, { group: '收藏与最近浏览', empty: '暂无浏览记录' });
    } else {
      render([], { empty: '输入关键词搜索本站页面（索引来自 sitemap.xml）' });
    }
  }
  function search() {
    var q = panel.querySelector('#qn-input').value.trim().toLowerCase();
    if (!q) { showDefaults(); return; }
    var favs = read(FAV_KEY);
    var recent = read(RECENT_KEY);
    var pool = favs.concat(recent, index).filter(function (it, i, arr) {
      return arr.findIndex(function (x) { return x.url === it.url; }) === i;
    });
    var hits = pool.filter(function (it) {
      return (it.title || '').toLowerCase().indexOf(q) !== -1 ||
        it.url.toLowerCase().indexOf(q) !== -1;
    }).slice(0, 12);
    render(hits, { group: '搜索结果（' + hits.length + '）', empty: '未找到匹配页面' });
  }

  doc.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (panel && panel.classList.contains('is-open')) close(); else open();
    } else if (e.key === 'Escape' && panel && panel.classList.contains('is-open')) {
      close();
    }
  });
  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', recordRecent);
  } else {
    recordRecent();
  }
})(window);
