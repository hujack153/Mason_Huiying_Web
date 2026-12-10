/* 手機選單 */
(function () {
  var b = document.getElementById('navBtn'), n = document.getElementById('nav');
  if (!b || !n) return;
  var open = b.textContent.trim(), close = /[A-Za-z]/.test(open) ? 'Close' : '關閉';
  function setMenu(o) {
    n.classList.toggle('open', o);
    b.textContent = o ? close : open;
    b.setAttribute('aria-label', o ? close : open);
    b.setAttribute('aria-expanded', o ? 'true' : 'false');
  }
  b.addEventListener('click', function () {
    setMenu(!n.classList.contains('open'));
  });
  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || !n.classList.contains('open')) return;
    event.preventDefault();
    setMenu(false);
    b.focus();
  });
  n.addEventListener('click', function (event) {
    if (event.target.closest('a[href]')) setMenu(false);
  });
  if (window.matchMedia) {
    var wide = matchMedia('(min-width: 1121px)');
    var reset = function () { if (wide.matches) setMenu(false); };
    if (wide.addEventListener) wide.addEventListener('change', reset);
    else wide.addListener(reset);
  }
})();

/* 滑鼠移上站內連結即預載目標頁，換頁更快 */
(function () {
  if (location.protocol === 'file:') return;
  var done = {};
  function grab(a) {
    var h = a.getAttribute('href') || '';
    if (!h || h.charAt(0) === '#' || /^[a-z]+:/i.test(h) || done[h]) return;
    if (!/\.html($|#)|\/$/.test(h)) return;
    done[h] = 1;
    var l = document.createElement('link');
    l.rel = 'prefetch'; l.href = h; l.as = 'document';
    document.head.appendChild(l);
  }
  document.addEventListener('mouseover', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (a) grab(a);
  }, { passive: true });
  document.addEventListener('touchstart', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (a) grab(a);
  }, { passive: true });
})();

/* 首頁版頭剖面圖輪播：自動輪播＋可滑動，滑鼠移入或觸碰即暫停 */
(function () {
  var s = document.getElementById('figSlider');
  if (!s) return;
  var trk = s.querySelector('.trk'),
      sls = trk.children,
      dots = s.querySelectorAll('.dots button'),
      n = sls.length, i = 0, t = null;
  var auto = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  var detail = s.closest('details');
  var paused = !auto, hovered = false;
  var english = document.documentElement.lang.indexOf('en') === 0;
  var pause = document.createElement('button');
  pause.type = 'button';
  pause.className = 'carousel-pause';
  function pauseLabel() {
    pause.textContent = paused ? (english ? 'Play slideshow' : '播放輪播') : (english ? 'Pause slideshow' : '暫停輪播');
    pause.setAttribute('aria-pressed', paused ? 'true' : 'false');
  }
  pause.addEventListener('click', function () {
    paused = !paused;
    if (paused) stop(); else start();
    pauseLabel();
  });
  pauseLabel();
  s.appendChild(pause);

  function paint() {
    for (var k = 0; k < dots.length; k++) {
      dots[k].setAttribute('aria-current', k === i ? 'true' : 'false');
    }
  }
  function go(k) {
    i = (k + n) % n;
    trk.scrollTo({ left: sls[i].offsetLeft - trk.offsetLeft, behavior: auto ? 'smooth' : 'auto' });
    paint();
  }
  function start() {
    if (!paused && !hovered && (!detail || detail.open) && !s.contains(document.activeElement) && !t) {
      t = setInterval(function () { go(i + 1); }, 6000);
    }
  }
  function stop() { if (t) { clearInterval(t); t = null; } }

  for (var k = 0; k < dots.length; k++) {
    (function (k) {
      dots[k].addEventListener('click', function () { paused = true; stop(); pauseLabel(); go(k); });
    })(k);
  }
  trk.addEventListener('scroll', function () {
    var k = Math.round(trk.scrollLeft / trk.clientWidth);
    if (k !== i && k >= 0 && k < n) { i = k; paint(); }
  }, { passive: true });
  s.addEventListener('mouseenter', function () { hovered = true; stop(); });
  s.addEventListener('mouseleave', function () { hovered = false; start(); });
  s.addEventListener('focusin', stop);
  s.addEventListener('focusout', function (event) {
    if (!s.contains(event.relatedTarget)) setTimeout(start, 0);
  });
  trk.addEventListener('touchstart', function () { paused = true; stop(); pauseLabel(); }, { passive: true });
  if (detail) detail.addEventListener('toggle', function () { if (detail.open) start(); else stop(); });
  paint(); start();
})();

/* 手機先顯示產品內容，技術圖可展開及放大閱讀。 */
(function () {
  if (window.matchMedia) {
    var narrow = matchMedia('(max-width: 760px)');
    var responsiveFigures = function () {
      document.querySelectorAll('.hero-detail').forEach(function (detail) { detail.open = !narrow.matches; });
    };
    responsiveFigures();
    if (narrow.addEventListener) narrow.addEventListener('change', responsiveFigures);
    else narrow.addListener(responsiveFigures);
  }
  var dialog = document.createElement('dialog');
  if (!dialog.showModal) return;
  dialog.className = 'diagram-dialog';
  dialog.setAttribute('aria-label', document.documentElement.lang.indexOf('en') === 0 ? 'Build-up diagram' : '技術剖面圖');
  var english = document.documentElement.lang.indexOf('en') === 0;
  document.querySelectorAll('figure.section-fig').forEach(function (figure, index) {
    var original = figure.querySelector('svg');
    if (!original) return;
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'diagram-zoom';
    button.textContent = english ? 'Enlarge diagram' : '放大剖面圖';
    button.addEventListener('click', function () {
      var close = document.createElement('button');
      close.type = 'button';
      close.className = 'diagram-close';
      close.textContent = english ? 'Close' : '關閉';
      close.addEventListener('click', function () { dialog.close(); });
      var title = document.createElement('h2');
      title.textContent = figure.querySelector('figcaption').textContent;
      var scroll = document.createElement('div');
      scroll.className = figure.classList.contains('rev') ? 'diagram-scroll rev' : 'diagram-scroll';
      scroll.tabIndex = 0;
      scroll.setAttribute('aria-label', english ? 'Scroll horizontally to read the full diagram' : '可左右捲動閱讀完整剖面圖');
      var enlarged = original.cloneNode(true);
      var ids = Array.from(enlarged.querySelectorAll('[id]')).map(function (node) { return node.id; })
        .sort(function (a, b) { return b.length - a.length; });
      enlarged.querySelectorAll('*').forEach(function (node) {
        Array.from(node.attributes).forEach(function (attribute) {
          var value = attribute.value;
          ids.forEach(function (id) { value = value.split('#' + id).join('#diagram-' + index + '-' + id); });
          if (value !== attribute.value) node.setAttribute(attribute.name, value);
        });
        if (node.id) node.id = 'diagram-' + index + '-' + node.id;
      });
      scroll.append(enlarged);
      dialog.replaceChildren(close, title, scroll);
      if (!dialog.isConnected) document.body.append(dialog);
      dialog.showModal();
    });
    figure.append(button);
  });
})();

/* 跳轉選單連到收合列時自動展開 */
(function () {
  function open() {
    if (!location.hash) return;
    var el = document.getElementById(location.hash.slice(1));
    if (el && el.tagName === 'DETAILS') el.open = true;
  }
  window.addEventListener('hashchange', open);
  open();
})();

/* 語言切換與提示
   對照頁網址從 <link rel="alternate" hreflang> 讀出，換算成相對路徑，
   因此本機直接開 html 檔（file://）與部署到網域後都能正常切換 */
(function () {
  var KEY = 'hy_lang';
  var cur = (document.documentElement.lang || '').indexOf('en') === 0 ? 'en' : 'zh';

  function sitePath(l) {
    var el = document.querySelector(
      'link[rel="alternate"][hreflang="' + (l === 'zh' ? 'zh-Hant' : 'en') + '"]');
    if (!el) return null;
    return el.getAttribute('href').replace(/^https?:\/\/[^\/]+/, '');
  }
  function segs(p) {
    if (p.slice(-1) === '/') p += 'index.html';
    return p.split('/').filter(function (x) { return x; });
  }
  function relTo(l) {
    var f = sitePath(cur), t = sitePath(l);
    if (!f || !t) return null;
    var a = segs(f), b = segs(t);
    a.pop();
    var i = 0;
    while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
    var up = '';
    for (var k = i; k < a.length; k++) up += '../';
    return up + b.slice(i).join('/');
  }

  var sw = document.getElementById('langSwitch');
  if (sw) {
    var target = sw.dataset.target;
    var url = relTo(target);
    if (url) sw.setAttribute('href', url);
    sw.addEventListener('click', function () {
      try { localStorage.setItem(KEY, target); } catch (err) {}
    });
  }

  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (err) {}
  var dismissed = false;
  try { dismissed = sessionStorage.getItem('hy_lang_x'); } catch (err) {}
  if (saved || dismissed) return;

  var langs = navigator.languages || [navigator.language || ''];
  var pref = langs.some(function (l) { return /^zh/i.test(l); }) ? 'zh' : 'en';
  if (pref === cur) return;

  var txt = {
    en: { m: 'This site is also available in English.', g: 'View English version', x: 'Dismiss' },
    zh: { m: '本網站提供繁體中文版本。', g: '切換至中文版', x: '關閉' }
  }[pref];
  var url2 = relTo(pref);
  if (!url2) return;

  var bar = document.createElement('div');
  bar.className = 'langbar';
  bar.innerHTML = '<div class="page"><span>' + txt.m + '</span>' +
    '<a href="' + url2 + '" hreflang="' + pref + '">' + txt.g + '</a>' +
    '<button type="button">' + txt.x + '</button></div>';
  bar.querySelector('a').addEventListener('click', function () {
    try { localStorage.setItem(KEY, pref); } catch (err) {}
  });
  bar.querySelector('button').addEventListener('click', function () {
    try { sessionStorage.setItem('hy_lang_x', '1'); } catch (err) {}
    bar.remove();
  });
  document.body.insertBefore(bar, document.body.firstChild);
})();
