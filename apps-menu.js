/* Amatu app switcher: click the app logo → left panel with the office apps (icon + name).
   Loaded by /amatu.js in docs, spreadsheet, msproject, notes, presentation, canva, autocad, corel, sketchup, saku. */
(function () {
  'use strict';
  if (window.__amatuAppsMenu) return; window.__amatuAppsMenu = 1;
  const ICONS = {"docs":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#5cb2ff\"/><stop offset=\"1\" stop-color=\"#1a5ae0\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><path d=\"M31 21h27l15 15v45a5 5 0 0 1-5 5H31a5 5 0 0 1-5-5V26a5 5 0 0 1 5-5z\" fill=\"#0b3aa0\" opacity=\".28\" transform=\"translate(0 2.5)\"/><path d=\"M31 18h27l15 15v45a5 5 0 0 1-5 5H31a5 5 0 0 1-5-5V23a5 5 0 0 1 5-5z\" fill=\"#fff\"/><path d=\"M58 18v10a5 5 0 0 0 5 5h10z\" fill=\"#bcd6ff\"/><rect x=\"34\" y=\"41\" width=\"30\" height=\"4.6\" rx=\"2.3\" fill=\"#2f6feb\"/><rect x=\"34\" y=\"52\" width=\"31\" height=\"3.6\" rx=\"1.8\" fill=\"#c9d4e6\"/><rect x=\"34\" y=\"60\" width=\"31\" height=\"3.6\" rx=\"1.8\" fill=\"#c9d4e6\"/><rect x=\"34\" y=\"68\" width=\"20\" height=\"3.6\" rx=\"1.8\" fill=\"#c9d4e6\"/></svg>","spreadsheet":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#6ee391\"/><stop offset=\"1\" stop-color=\"#11a03a\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><rect x=\"20\" y=\"78\" width=\"60\" height=\"3.4\" rx=\"1.7\" fill=\"#fff\" opacity=\".75\"/><rect x=\"22\" y=\"52\" width=\"14\" height=\"23\" rx=\"3.5\" fill=\"#fff\"/><rect x=\"43\" y=\"36\" width=\"14\" height=\"39\" rx=\"3.5\" fill=\"#fff\"/><rect x=\"64\" y=\"20\" width=\"14\" height=\"55\" rx=\"3.5\" fill=\"#fff\"/></svg>","msproject":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#3fcf9a\"/><stop offset=\"1\" stop-color=\"#0b6b4f\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><rect x=\"13\" y=\"17\" width=\"74\" height=\"64\" rx=\"7\" fill=\"#06402f\" opacity=\".3\" transform=\"translate(0 2.5)\"/><rect x=\"13\" y=\"17\" width=\"74\" height=\"64\" rx=\"7\" fill=\"#fff\"/><path d=\"M13 30h74\" stroke=\"#cfeadf\" stroke-width=\"1.6\"/><path d=\"M33 30v51M50 30v51M67 30v51\" stroke=\"#edf6f1\" stroke-width=\"1.4\"/><rect x=\"20\" y=\"21.5\" width=\"20\" height=\"4\" rx=\"2\" fill=\"#9fd8c2\"/><rect x=\"20\" y=\"36\" width=\"27\" height=\"8.5\" rx=\"3.2\" fill=\"#12966a\"/><rect x=\"38\" y=\"50\" width=\"25\" height=\"8.5\" rx=\"3.2\" fill=\"#2f80ed\"/><rect x=\"52\" y=\"64\" width=\"20\" height=\"8.5\" rx=\"3.2\" fill=\"#e2574c\"/><path d=\"M47 40.2h3.5v9.6M63 54.2h3.5v9.6\" stroke=\"#0b6b4f\" stroke-width=\"1.9\" fill=\"none\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M79.5 61.5l5.5 5.5-5.5 5.5-5.5-5.5z\" fill=\"#ffd34d\" stroke=\"#a87b00\" stroke-width=\"1.1\" stroke-linejoin=\"round\"/></svg>","notes":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"y\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffe27a\"/><stop offset=\"1\" stop-color=\"#f8c21c\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"#fdfdfd\"/><rect width=\"100\" height=\"27\" fill=\"url(#y)\"/><path d=\"M0 30.5h100\" stroke=\"#c4c4c8\" stroke-width=\"1.8\" stroke-dasharray=\"2.4 2.6\"/><path d=\"M0 47h100M0 62h100M0 77h100M0 92h100\" stroke=\"#e0e0e4\" stroke-width=\"1.6\"/></svg>","presentation":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ffc247\"/><stop offset=\"1\" stop-color=\"#ee6a0c\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><rect x=\"15\" y=\"21\" width=\"70\" height=\"46\" rx=\"6\" fill=\"#a8430a\" opacity=\".3\" transform=\"translate(0 2.5)\"/><rect x=\"15\" y=\"21\" width=\"70\" height=\"46\" rx=\"6\" fill=\"#fff\"/><rect x=\"23\" y=\"30\" width=\"27\" height=\"5\" rx=\"2.5\" fill=\"#ee6a0c\"/><rect x=\"23\" y=\"40\" width=\"19\" height=\"3.6\" rx=\"1.8\" fill=\"#f8b46b\"/><rect x=\"23\" y=\"47\" width=\"23\" height=\"3.6\" rx=\"1.8\" fill=\"#f8b46b\"/><path d=\"M54 59l9-12 6 7.5 3.5-4.2 6 8.7z\" fill=\"#ee6a0c\" opacity=\".88\"/><circle cx=\"68\" cy=\"34\" r=\"4.4\" fill=\"#ffc247\"/><path d=\"M50 67v9M38 84l12-8 12 8\" stroke=\"#fff\" stroke-width=\"4.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" fill=\"none\"/></svg>","canva":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#f27fd0\"/><stop offset=\"1\" stop-color=\"#7b3cf2\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><path d=\"M50 17c-20 0-35 14-35 32 0 17.5 14.5 32 33 32 5 0 7.4-3 7.4-6.6 0-4.2-3.6-5.2-3.6-8.8 0-3.2 2.6-5.8 5.8-5.8H64c11.6 0 21-7.4 21-17.8C85 28.6 70 17 50 17z\" fill=\"#fff\"/><circle cx=\"33\" cy=\"47\" r=\"6.4\" fill=\"#ff453a\"/><circle cx=\"41\" cy=\"31\" r=\"6.4\" fill=\"#ffd60a\"/><circle cx=\"58\" cy=\"28\" r=\"6.4\" fill=\"#32d74b\"/><circle cx=\"72\" cy=\"39\" r=\"6.4\" fill=\"#0a84ff\"/></svg>","autocad":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#5562f0\"/><stop offset=\"1\" stop-color=\"#1a2380\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><path d=\"M10 0v100M20 0v100M30 0v100M40 0v100M50 0v100M60 0v100M70 0v100M80 0v100M90 0v100M0 10h100M0 20h100M0 30h100M0 40h100M0 50h100M0 60h100M0 70h100M0 80h100M0 90h100\" stroke=\"#fff\" stroke-opacity=\".08\"/><path d=\"M20 86a34 34 0 0 1 60 0\" stroke=\"#7dd3fc\" stroke-width=\"2.6\" fill=\"none\" stroke-dasharray=\"4 4\" stroke-linecap=\"round\"/><path d=\"M47 28 31 80M53 28 69 80\" stroke=\"#fff\" stroke-width=\"6.5\" stroke-linecap=\"round\"/><path d=\"M38 59h24\" stroke=\"#fbbf24\" stroke-width=\"4.5\" stroke-linecap=\"round\"/><rect x=\"46.5\" y=\"9\" width=\"7\" height=\"11\" rx=\"2.5\" fill=\"#fff\"/><circle cx=\"50\" cy=\"24\" r=\"7\" fill=\"#fff\"/><circle cx=\"50\" cy=\"24\" r=\"2.6\" fill=\"#1a2380\"/></svg>","corel":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#a6e25f\"/><stop offset=\"1\" stop-color=\"#1f9a4c\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><path d=\"M15 72C30 30 70 88 85 32\" stroke=\"#fff\" stroke-width=\"3.4\" fill=\"none\" stroke-linecap=\"round\"/><path d=\"M15 72 30 46M85 32 70 58\" stroke=\"#fff\" stroke-opacity=\".75\" stroke-width=\"1.8\"/><circle cx=\"30\" cy=\"46\" r=\"3.6\" fill=\"#fff\"/><circle cx=\"70\" cy=\"58\" r=\"3.6\" fill=\"#fff\"/><rect x=\"11\" y=\"68\" width=\"8\" height=\"8\" fill=\"#fff\" stroke=\"#1f9a4c\" stroke-width=\"1.6\"/><rect x=\"81\" y=\"28\" width=\"8\" height=\"8\" fill=\"#fff\" stroke=\"#1f9a4c\" stroke-width=\"1.6\"/><path d=\"M50 24 63 45 56 66H44L37 45z\" fill=\"#fff\"/><path d=\"M50 24v19\" stroke=\"#1f9a4c\" stroke-width=\"2.2\"/><circle cx=\"50\" cy=\"47\" r=\"3.8\" fill=\"#1f9a4c\"/><rect x=\"42.5\" y=\"66\" width=\"15\" height=\"8\" rx=\"2\" fill=\"#fff\"/></svg>","sketchup":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#ff8a72\"/><stop offset=\"1\" stop-color=\"#d6283a\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><path d=\"M50 17 79 33 50 49 21 33z\" fill=\"#ffe4df\"/><path d=\"M21 33 50 49v35L21 68z\" fill=\"#fff\"/><path d=\"M79 33 50 49v35l29-16z\" fill=\"#ffbdb3\"/><path d=\"M50 49v35M21 33l29 16 29-16\" stroke=\"#d6283a\" stroke-opacity=\".18\" stroke-width=\"1.2\" fill=\"none\"/></svg>","saku":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><defs><linearGradient id=\"bg\" x1=\"0\" y1=\"0\" x2=\"0\" y2=\"1\"><stop offset=\"0\" stop-color=\"#2c2c2e\"/><stop offset=\"1\" stop-color=\"#000\"/></linearGradient></defs><rect width=\"100\" height=\"100\" fill=\"url(#bg)\"/><rect x=\"16\" y=\"17\" width=\"68\" height=\"34\" rx=\"6\" fill=\"#3b82f6\"/><rect x=\"16\" y=\"26\" width=\"68\" height=\"34\" rx=\"6\" fill=\"#f5b400\"/><rect x=\"16\" y=\"35\" width=\"68\" height=\"34\" rx=\"6\" fill=\"#34c759\"/><rect x=\"16\" y=\"44\" width=\"68\" height=\"34\" rx=\"6\" fill=\"#ff6b3d\"/><path d=\"M12 53h21c3 0 4.6 1.8 5.6 4 2.2 4.8 6.8 7.8 11.4 7.8s9.2-3 11.4-7.8c1-2.2 2.6-4 5.6-4h21v26a8 8 0 0 1-8 8H20a8 8 0 0 1-8-8z\" fill=\"#3a3a3c\"/></svg>"};
  const APPS = [
    ['docs', 'Docs'], ['spreadsheet', 'Spreadsheet'], ['presentation', 'Presentation'], ['msproject', 'Project'],
    ['notes', 'Notes'], ['canva', 'Design'], ['corel', 'Draw'], ['autocad', 'CAD'], ['sketchup', 'Sketch'], ['saku', 'Saku']
  ];
  // the logo / brand element of every app (editor + home screen)
  const SEL = {
    docs: '.ed-logo, a.brand', presentation: '.ed-logo, a.brand',
    spreadsheet: '#app-logo, .hm-brand', msproject: '#app-logo, .h-brand',
    notes: '.side .brand', canva: 'a.logo', autocad: '#appbtn, #title .brand',
    corel: '.brand, .sbrand', sketchup: '.brand', saku: '.brand'
  };
  const APP = (location.pathname.split('/')[1] || '').toLowerCase();
  if (!SEL[APP]) return;
  const STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  // this tab is the app's own tab, so switching back from another app finds it
  try { if (!window.name) window.name = 'amatu-' + APP; } catch (e) { }

  let root = null, origin = null, pass = false;

  function css() {
    const s = document.createElement('style');
    s.id = 'amx-css';
    s.textContent = `
#amx{position:fixed;inset:0;z-index:2147483600;font:500 14px/1.25 -apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
#amx .amx-bg{position:absolute;inset:0;background:rgba(0,0,0,.18);opacity:0;transition:opacity .18s}
#amx .amx-p{position:absolute;left:0;top:0;bottom:0;width:236px;max-width:82vw;box-sizing:border-box;padding:14px 10px calc(14px + env(safe-area-inset-bottom));
  padding-top:calc(14px + env(safe-area-inset-top));overflow-y:auto;display:flex;flex-direction:column;gap:2px;
  background:var(--amx-bg);color:var(--amx-tx);border-right:1px solid var(--amx-ln);box-shadow:12px 0 40px rgba(0,0,0,.22);
  -webkit-backdrop-filter:blur(22px) saturate(1.5);backdrop-filter:blur(22px) saturate(1.5);transform:translateX(-102%);transition:transform .2s cubic-bezier(.2,.8,.2,1)}
#amx.on .amx-bg{opacity:1}#amx.on .amx-p{transform:none}
#amx.lt{--amx-bg:rgba(255,255,255,.9);--amx-tx:#1d1d1f;--amx-mt:#6e6e73;--amx-ln:rgba(0,0,0,.08);--amx-hv:rgba(0,0,0,.06);--amx-cu:rgba(0,113,227,.12)}
#amx.dk{--amx-bg:rgba(28,30,38,.88);--amx-tx:#f5f5f7;--amx-mt:#a1a1a6;--amx-ln:rgba(255,255,255,.1);--amx-hv:rgba(255,255,255,.08);--amx-cu:rgba(80,150,255,.2)}
#amx .amx-h{display:flex;align-items:center;justify-content:space-between;padding:2px 8px 10px 10px;font-size:12px;font-weight:600;letter-spacing:.02em;color:var(--amx-mt);text-transform:uppercase}
#amx .amx-x{all:unset;cursor:pointer;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:var(--amx-mt)}
#amx .amx-x:hover{background:var(--amx-hv);color:var(--amx-tx)}
#amx .amx-x svg{width:16px;height:16px}
#amx a.amx-i{display:flex;align-items:center;gap:12px;padding:7px 10px;border-radius:12px;color:inherit;text-decoration:none;cursor:pointer;outline:none}
#amx a.amx-i:hover,#amx a.amx-i:focus-visible{background:var(--amx-hv)}
#amx a.amx-i.cur{background:var(--amx-cu)}
#amx a.amx-i img{width:36px;height:36px;flex:none;border-radius:9px;box-shadow:0 1px 3px rgba(0,0,0,.18)}
#amx a.amx-i span{display:flex;flex-direction:column;min-width:0}
#amx a.amx-i b{font-weight:600;font-size:14.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#amx a.amx-i small{font-size:11.5px;font-weight:500;color:var(--amx-mt);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@media (prefers-reduced-motion:reduce){#amx .amx-p,#amx .amx-bg{transition:none}}`;
    document.head.appendChild(s);
  }

  function dark(el) {
    // light text on the logo = dark app chrome → dark panel
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(getComputedStyle(el).color || '');
    if (!m) return matchMedia('(prefers-color-scheme: dark)').matches;
    return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) > 150;
  }

  function hint(el) {
    const t = el && (el.getAttribute('data-tip') || el.getAttribute('title') || el.getAttribute('aria-label') || '');
    return (t.split('|')[0] || '').trim();
  }

  function open(el) {
    if (!document.getElementById('amx-css')) css();
    close(true);
    origin = el;
    root = document.createElement('div');
    root.id = 'amx';
    root.className = dark(el) ? 'dk' : 'lt';
    const here = hint(el);
    root.innerHTML = '<div class="amx-bg"></div><nav class="amx-p" role="menu" aria-label="Aplikasi Amatu">' +
      '<div class="amx-h"><span>Aplikasi</span><button class="amx-x" type="button" aria-label="Tutup"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
      APPS.map(([id, name]) => '<a class="amx-i' + (id === APP ? ' cur' : '') + '" role="menuitem" href="/' + id + '/" data-id="' + id + '">' +
        '<img alt="" src="data:image/svg+xml,' + encodeURIComponent(ICONS[id]) + '"><span><b>' + name + '</b>' +
        (id === APP ? '<small>' + (here && !/^(Amatu|Notes)/.test(here) ? here : 'Aplikasi ini') + '</small>' : '') + '</span></a>').join('') +
      '</nav>';
    root.querySelector('.amx-bg').addEventListener('click', () => close());
    root.querySelector('.amx-x').addEventListener('click', () => close());
    root.querySelectorAll('a.amx-i').forEach(a => a.addEventListener('click', e => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1) { close(); return; }   // let the browser open a new tab
      e.preventDefault();
      go(a.dataset.id);
    }));
    document.body.appendChild(root);
    requestAnimationFrame(() => requestAnimationFrame(() => root && root.classList.add('on')));
    const cur = root.querySelector('a.cur') || root.querySelector('a.amx-i');
    try { cur.focus({ preventScroll: true }); } catch (e) { }
  }

  function close(now) {
    if (!root) return;
    const r = root; root = null;
    if (now) { r.remove(); return; }
    r.classList.remove('on');
    setTimeout(() => r.remove(), 220);
  }

  function go(id) {
    const el = origin;
    close();
    if (id === APP) {
      // current app: do what the logo did before (home screen / app menu)
      if (el && el.isConnected) { pass = true; try { el.click(); } finally { pass = false; } }
      return;
    }
    const url = location.origin + '/' + id + '/';
    if (!STANDALONE) {
      let w = null;
      try { w = window.open('', 'amatu-' + id); } catch (e) { }
      if (w && w !== window) {
        let blank = true;
        try { blank = w.location.href === 'about:blank' || w.location.pathname.split('/')[1] !== id; } catch (e) { }
        if (blank) { try { w.location.replace(url); } catch (e) { try { w.location.href = url; } catch (e2) { } } }
        try { w.focus(); } catch (e) { }
        return;
      }
    }
    location.href = url;   // home-screen app or popup blocked: switch in place
  }

  // capture phase: runs before the app's own logo handler
  document.addEventListener('click', e => {
    if (pass) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const t = e.target;
    if (!t || !t.closest || (root && root.contains(t))) return;
    const el = t.closest(SEL[APP]);
    if (!el) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    if (root) close(); else open(el);
  }, true);
  // pointer/mouse down on the logo must not reach app handlers that act on press (e.g. menus opened on pointerdown)
  ['pointerdown', 'mousedown'].forEach(type => document.addEventListener(type, e => {
    if (pass || e.button !== 0) return;
    const t = e.target;
    if (t && t.closest && !(root && root.contains(t)) && t.closest(SEL[APP])) e.stopPropagation();
  }, true));
  document.addEventListener('keydown', e => {
    if (!root) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...root.querySelectorAll('a.amx-i')], i = items.indexOf(document.activeElement);
      const n = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      e.preventDefault(); e.stopPropagation(); n && n.focus();
    }
  }, true);
})();
