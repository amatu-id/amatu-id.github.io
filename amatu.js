/* Amatu — session, PIN guard and per-account sync shared by the portal and every app on amatu-id.github.io.
   Apps load it as the first script in <head>. It records every localStorage / IndexedDB write of the app,
   pushes the changes to the signed-in account and pulls other devices' changes. Values over 2 KB are stored as files
   in the Portal's Google Drive (Edge Function amatu-drive, 10 GB shared by the apps); Supabase keeps the index. */
(function () {
  'use strict';
  if (window.AMATU) return;
  // ⌘⇧R (Mac) / Ctrl+Shift+R = the browser's hard reload, on every app. This is the first keydown listener of the page
  // (window, capture), so it runs before any app handler and stops the event there: no app shortcut (Docs/Sheets/Slides
  // "Rata kanan", XAUUSD "muat ulang"…) can preventDefault it any more. The default action is left alone → Chrome reloads.
  addEventListener('keydown', e => {
    if (e.shiftKey && !e.altKey && (e.metaKey || e.ctrlKey) && (e.code === 'KeyR' || e.key === 'r' || e.key === 'R')) e.stopImmediatePropagation();
  }, true);
  const NativeWorker = window.Worker, nativeFetch = window.fetch;

  const SB_URL = 'https://ieyqxmzztoxgpvwexbkj.supabase.co';
  const SB_KEY = 'sb_publishable_o-PQxhkJJ8FG4mHYTUqEBw_uXv9n-eG';
  const VER = '2026-12-18-aman';
  const PORTAL = '/';
  const DRIVE_FN = SB_URL + '/functions/v1/amatu-drive/';
  const MAX_ROW = 25000000;     // bigger records stay on this device only
  const BATCH = 3000000, BATCH_ROWS = 500;      // the server takes at most 2,000 rows a call
  const PIC_MAX = 200000000, PART = 8000000;    // a picture or file over MAX_ROW travels in parts (blob|<part>, listed in blobm|<sha>)
  // Pictures and files inside a record (data: URLs, Blobs) travel as rows of their own, blob|<sha256>, sent once and
  // shared by every record that holds them. Before, a document with photos went up whole after every edit, and once it
  // passed MAX_ROW it silently stopped syncing (Amatu Docs 2026-12-03: 24.6 MB of scans, later edits never arrived).
  const BLOB_MIN = 32768, SPLIT_MIN = 131072;
  const BLOB_AT = /data:[\w.+\/-]{1,120}(?:;[\w.+-]+=[\w.+-]*)*;base64,|"(?=[A-Za-z0-9+\/]{64})/g;      // where one can start
  const B64 = new Uint8Array(65536); for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/') B64[c.charCodeAt(0)] = 1;
  const BTOK = '\\u001bAMTB:', BTOK_END = '\\u001b';      // JSON escape text: ESC AMTB:<sha256> ESC
  const BTOK_RE = /\\u001bAMTB:([0-9a-f]{64})\\u001b/g;
  const BDB = 'pt-amatu-blobs';  // this device's copy of those rows (never synced itself)
  const BLOB_SINCE = 24914;      // server head when blob rows came: a device reads again from here once (pt.blobv)
  const isPortal = location.pathname === PORTAL || location.pathname === '/index.html';
  const APP = isPortal ? 'portal' : (location.pathname.split('/')[1] || 'portal').toLowerCase();   // repo = Drive folder (one shared 10 GB pool)

  // ---------- app switcher: the app logo opens a left panel with the office apps (/apps-menu.js) ----------
  if (/^(docs|spreadsheet|msproject|notes|presentation|canva|autocad|corel|sketchup|saku)$/.test(APP)) {
    const sm = document.createElement('script'); sm.src = '/apps-menu.js?v=3'; sm.async = true;
    (document.head || document.documentElement).appendChild(sm);
  }

  // ---------- keep running in the background: window minimized, other tab, screen off ----------
  // Pages without the portal sign-in can load only this part: <script src="/amatu.js" data-bg-only></script>
  if (!isPortal) keepRunning();
  if (document.currentScript && document.currentScript.hasAttribute('data-bg-only')) return;
  function keepRunning() {
    // 1. Timers. Browsers slow a hidden page's timers to one per second, later one per minute. Worker timers are not
    //    slowed, so while hidden a worker tick runs every timer that is due. The native timers stay in place and the
    //    ids stay native, so clearing works as usual and a visible page behaves exactly as before.
    const nST = window.setTimeout, nCT = window.clearTimeout, nSI = window.setInterval, nCI = window.clearInterval;
    const due = new Map();
    window.setTimeout = function (f, ms, ...a) {
      if (typeof f !== 'function') return nST.call(window, f, ms, ...a);
      const d = +ms || 0;
      const id = nST.call(window, () => { due.delete(id); f.apply(window, a); }, d);
      due.set(id, { f, a, at: performance.now() + d, ms: 0 });
      return id;
    };
    window.setInterval = function (f, ms, ...a) {
      if (typeof f !== 'function') return nSI.call(window, f, ms, ...a);
      const d = Math.max(+ms || 0, 4), t = { f, a, at: performance.now() + d, ms: d, ticked: false };
      const id = nSI.call(window, () => {
        const n = performance.now();
        if (t.ticked && n < t.at - d / 2) return;   // the worker tick already ran this beat
        t.ticked = false; t.at = n + d;
        f.apply(window, a);
      }, d);
      due.set(id, t);
      return id;
    };
    window.clearTimeout = function (id) { due.delete(id); nCT.call(window, id); };
    window.clearInterval = function (id) { due.delete(id); nCI.call(window, id); };
    function tick() {
      const n = performance.now();
      for (const [id, t] of [...due]) {
        if (t.at > n || !due.has(id)) continue;
        if (t.ms) { t.at = n + t.ms; t.ticked = true; } else { due.delete(id); nCT.call(window, id); }
        try { t.f.apply(window, t.a); } catch (e) { console.error(e); }
      }
    }
    // 2. Freezing. Chrome freezes a tab hidden for 5 minutes unless it holds a Web Lock (held only while hidden, so
    //    navigation and the back-forward cache are untouched).
    const lockName = 'amatu-bg-' + Math.random().toString(36).slice(2);
    let worker = null, release = null;
    function onHidden() {
      if (!worker) try {
        worker = new NativeWorker(URL.createObjectURL(new Blob(['setInterval(()=>postMessage(0),200)'], { type: 'text/javascript' })));
        worker.onmessage = tick;
      } catch (e) { worker = null; }
      if (navigator.locks && !release) navigator.locks.request(lockName, () => document.hidden ? new Promise(r => { release = r; }) : null).catch(() => { });
    }
    function onVisible() {
      if (worker) { worker.terminate(); worker = null; }
      if (release) { release(); release = null; }
      tick();
    }
    document.addEventListener('visibilitychange', () => { document.hidden ? onHidden() : onVisible(); });
    if (document.hidden) onHidden();
    // 3. Phones. A phone stops all JavaScript once the screen is off, unless the page is playing audio. So apps play an
    //    inaudible loop (started by the first tap, browsers require one). Portal setting "Tetap berjalan saat layar mati".
    //    Not in Playlist (it plays real music), the Guitar tuner (uses the microphone), Amatu Cut (both) nor
    //    Translator (microphone + spoken translations) nor Resume (microphone),
    //    nor QRCam, ColorCam, Count and Timestamp (the camera stops with the screen anyway), nor Browser (it plays YouTube).
    const ua = navigator.userAgent;
    const phone = /iPhone|iPad|iPod|Android/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!phone || APP === 'playlist' || APP === 'guitars' || APP === 'capcut' || APP === 'translator' || APP === 'resume' || APP === 'qrcam' || APP === 'color' || APP === 'count' || APP === 'timestamp' || APP === 'browser') return;
    const jg = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
    const a = new Audio();
    let wav = '', stopped = false, quietUntil = 0;
    function loop() {   // 30 Hz sine at -66 dBFS: too low and too quiet to hear, but a browser counts it as playing audio
      const rate = 8000, n = rate, b = new DataView(new ArrayBuffer(44 + n * 2)), u8 = new Uint8Array(b.buffer);
      const tag = (at, t) => { for (let i = 0; i < 4; i++) u8[at + i] = t.charCodeAt(i); };
      tag(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); tag(8, 'WAVE'); tag(12, 'fmt '); b.setUint32(16, 16, true);
      b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true);
      b.setUint16(32, 2, true); b.setUint16(34, 16, true); tag(36, 'data'); b.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.round(16 * Math.sin(2 * Math.PI * 30 * i / rate)), true);
      let bin = ''; for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
      return 'data:audio/wav;base64,' + btoa(bin);
    }
    function otherAudio() {   // Playlist playing in another tab: a second audio source could pause it
      const p = jg('pt.pl.pos');
      return Date.now() < quietUntil || !!(p && p.live && p.on && Date.now() - p.at < 12000);
    }
    function start() {
      const p = jg('amatu.portal');
      if (stopped || !a.paused || (p && p.bg === '0') || otherAudio()) return;
      if (!wav) { wav = loop(); a.loop = true; a.src = wav; }
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { }
      a.play().then(() => {
        if (!('mediaSession' in navigator)) return;
        const ms = navigator.mediaSession;
        ms.metadata = new MediaMetadata({ title: document.title || 'AMATU', artist: 'Berjalan di latar belakang' });
        try { ms.setActionHandler('pause', () => { stopped = true; a.pause(); }); ms.setActionHandler('play', () => { stopped = false; a.play().catch(() => { }); }); } catch { }
      }).catch(() => { });
    }
    if ('BroadcastChannel' in window) new BroadcastChannel('amatu-audio').onmessage = () => { quietUntil = Date.now() + 12000; a.pause(); };
    ['touchend', 'click', 'keydown'].forEach(ev => addEventListener(ev, start, { capture: true, passive: true }));
  }

  // ---------- raw storage (never tracked) ----------
  const LS = window.localStorage;
  const SP = Storage.prototype;
  const raw = { get: SP.getItem, set: SP.setItem, del: SP.removeItem, clear: SP.clear };
  // A full localStorage (5 MB a site, shared by every app here) must never lock the account out. 2026-12-05: Notes kept
  // 3.3 MB there, the 'unlocked' mark after a right PIN failed to save without a sound and every app sent the user back to
  // the PIN screen. So: (1) caches the apps fill again from the network are dropped to make room; (2) the few small
  // sign-in marks fall back to a cookie when there is still no room. The session token itself never goes in a cookie.
  const CACHE = /^pt\.(pl\.(af|diag|inv)|dl\.inv|maps\.(style|ov)|tradingview\.(list\..+|tick)|exness\.(cal|ref|x247))$/;
  const CK = { 'pt.unlock': 'amt_ul', 'pt.owner': 'amt_ow', 'pt.haspin': 'amt_hp' };
  const ckGet = n => { try { const m = document.cookie.match('(?:^|; )' + n + '=([^;]*)'); return m ? decodeURIComponent(m[1]) : null; } catch { return null; } };
  const ckSet = (n, v) => { try { document.cookie = n + '=' + (v == null ? '; max-age=0' : encodeURIComponent(v) + '; max-age=31536000') + '; path=/; SameSite=Strict' + (location.protocol === 'https:' ? '; Secure' : ''); } catch { } };
  function makeRoom() {
    let freed = 0;
    try { for (let i = LS.length - 1; i >= 0; i--) { const k = LS.key(i); if (k && CACHE.test(k)) { freed += k.length + (raw.get.call(LS, k) || '').length; raw.del.call(LS, k); } } } catch { }
    if (freed) console.warn('[amatu] penyimpanan browser penuh: cache dihapus', freed, 'karakter');
    return freed > 0;
  }
  const put = (k, v) => { try { raw.set.call(LS, k, v); return true; } catch { return false; } };

  // ---------- packed values: the 5 MB of localStorage hold several times more ----------
  // Every app shares one localStorage (5,242,880 characters a site). When it gets full, big values are stored packed
  // (lossless LZW): getItem, storage events and the sync always give back the plain text, so no app notices. Values are
  // packed only under pressure: in the background above 60 %, and at once when a write does not fit any more.
  // Keys of pages that do not load this file (ERP, Rokok, BTCUSDT v1, the Playlist EQ window) are never packed: those
  // pages read the raw value. A NEW page without amatu.js on this site needs its key prefix in ZNO.
  const Z = '\u001bAMTZ', ZMAX = 1 << 18, ZMIN = 2048, CAP = 5242880;
  const ZFROM = Date.parse('2026-12-22T00:00:00+07:00');   // background packing waits until open tabs have this file too
  const ZNO = /^(pt\.|rk\.|erp\.|btcv1\.|amatu\.(portal|playlist))/;
  const ZOK = /^(sakumac|notes|planner|calc|english|mandarin|exness|tradingview|scalping|xauusd|ajaib|downloader|drone|maps|cv|struk|rumah3d|adocs|aslides|adesign|amatudraw|as|amp|guitars|piano|prime|translator|resume|paparan|pdf|pdfgallery|scan|qrcam|color|count|timestamp|browser|sketch|totext|shortlink|fingerprint|enh|bg|collage|amatu\.(games|trace))\.|^(rab-|amatucad-|amatu-sketch:|sn-mem|agent-process-log|scalp-agent-journal|[A-Z0-9]+:(sn-mem|agent-process-log|scalp-agent-journal))/;
  // Chrome / Firefox count characters, so 15 bits go in one; Safari counts a character above U+00FF double, so 8 bits there.
  const ZUA = navigator.userAgent, ZBITS = /iP(hone|ad|od)/.test(ZUA) || (/Safari\//.test(ZUA) && !/Chrome|Chromium|Android/.test(ZUA)) ? 8 : 15;
  function zip(s, W) {
    const n = s.length, map = new Map(), add = W === 15 ? 32 : 0;
    let buf = new Uint16Array(4096), bl = 0, acc = 0, ab = 0, E = 257, w = -1;
    const bits = (v, c) => {
      while (c > 0) {
        const k = Math.min(W - ab, c);
        acc |= (v & ((1 << k) - 1)) << ab; v >>>= k; ab += k; c -= k;
        if (ab === W) { if (bl === buf.length) { const b = new Uint16Array(bl * 2); b.set(buf); buf = b; } buf[bl++] = acc + add; acc = ab = 0; }
      }
    };
    const emit = c => bits(c, 32 - Math.clz32(E - 1));
    for (let i = 0; i < n; i++) {
      const c = s.charCodeAt(i);
      if (c > 255) {                                  // 256 = the next 16 bits are one character as it is
        if (w >= 0) { emit(w); if (E < ZMAX) E++; w = -1; }
        emit(256); bits(c, 16);
      } else if (w < 0) w = c;
      else {
        const k = w * 256 + c, h = map.get(k);
        if (h !== undefined) w = h; else { emit(w); if (E < ZMAX) map.set(k, E++); w = c; }
      }
    }
    if (w >= 0) emit(w);
    if (ab) bits(0, W - ab);
    const o = [];
    for (let i = 0; i < bl; i += 8192) o.push(String.fromCharCode.apply(null, buf.subarray(i, Math.min(bl, i + 8192))));
    return Z + (W === 15 ? '1' : '2') + n.toString(36) + ':' + o.join('');
  }
  const isZ = v => typeof v === 'string' && v.charCodeAt(0) === 27 && v.startsWith(Z);
  function unzip(z) {
    const W = z[Z.length] === '1' ? 15 : 8, sub = W === 15 ? 32 : 0, h = z.indexOf(':'), n = parseInt(z.slice(Z.length + 1, h), 36);
    const dict = [], o = [];
    let p = h + 1, acc = 0, ab = 0, E = 257, len = 0, prev = '', slot = -1;
    const read = c => {
      let v = 0, g = 0;
      while (g < c) {
        if (!ab) { if (p >= z.length) throw new Error('packed value cut off'); acc = z.charCodeAt(p++) - sub; ab = W; }
        const k = Math.min(ab, c - g);
        v |= (acc & ((1 << k) - 1)) << g; acc >>>= k; ab -= k; g += k;
      }
      return v;
    };
    while (len < n) {
      const c = read(32 - Math.clz32(E - 1));
      let s;
      if (c === 256) { o.push(String.fromCharCode(read(16))); len++; slot = -1; continue; }
      if (c < 256) s = String.fromCharCode(c); else if (c === slot) s = prev + prev[0]; else s = dict[c];
      if (s === undefined) throw new Error('packed value damaged');
      if (slot >= 0) dict[slot] = prev + s[0];
      o.push(s); len += s.length; prev = s;
      slot = E < ZMAX ? E++ : -1;
    }
    return o.join('');
  }
  const zmemo = new Map();      // last few unpacked values (key → [packed, plain]): apps read the same key again and again
  function unpack(v, k) {
    if (!isZ(v)) return v;
    const m = k != null && zmemo.get(k); if (m && m[0] === v) return m[1];
    let s; try { s = unzip(v); } catch (e) { console.error('[amatu] nilai padat rusak', k, e); return v; }
    if (k != null) { zmemo.delete(k); zmemo.set(k, [v, s]); if (zmemo.size > 4) zmemo.delete(zmemo.keys().next().value); }
    return s;
  }
  const rget = k => unpack(raw.get.call(LS, k), k);
  const lget = k => { let v = null; try { v = rget(k); } catch { } return v == null && CK[k] ? ckGet(CK[k]) : v; };
  const readLs = new Set(), setAt = new Map();      // keys this page uses · when a key last changed
  const mayZip = k => !ZNO.test(k) && (ZOK.test(k) || readLs.has(k));
  const zcost = v => ZBITS === 8 && /[^\u0000-\u00ff]/.test(v) ? v.length * 2 : v.length;
  function spaceUsed() { let n = 0; try { for (let i = 0; i < LS.length; i++) { const k = LS.key(i); if (k != null) n += k.length + zcost(raw.get.call(LS, k) || ''); } } catch { } return n; }
  // Packed form of a value, or null when it gains too little (a photo is packed already). Always unpacked again and compared.
  function zipped(v) { try { const z = zip(v, ZBITS); return zcost(z) < zcost(v) * .85 && unzip(z) === v ? z : null; } catch { return null; } }
  const znot = new Map();       // values that did not get smaller (key → length): not tried again until they change
  function zipKey(k) {
    const v = raw.get.call(LS, k); if (v == null || v.length < ZMIN || isZ(v) || znot.get(k) === v.length) return 0;
    const z = zipped(v); if (!z) { znot.set(k, v.length); return 0; }
    if (raw.get.call(LS, k) !== v) return 0;        // another tab wrote it meanwhile
    return put(k, z) ? zcost(v) - zcost(z) : 0;
  }
  function zipList() {
    const a = [];
    for (const k of lsKeys()) if (mayZip(k)) { const v = raw.get.call(LS, k); if (v && v.length >= ZMIN && !isZ(v)) a.push([k, v.length]); }
    return a.sort((x, y) => y[1] - x[1]).map(x => x[0]);
  }
  // Nothing fits any more: pack now, biggest values first, until there is comfortable room for `need` characters.
  function squeeze(need) {
    let freed = 0;
    try { for (const k of zipList()) { freed += zipKey(k); if (freed > need + 262144) break; } } catch { }
    if (freed) console.info('[amatu] penyimpanan browser dipadatkan', freed, 'karakter');
    return freed > 0;
  }
  // Store v under k whatever it takes: drop caches, pack the others, pack this value itself. false = really full.
  function putHard(k, v) {
    if (makeRoom() && put(k, v)) return true;
    if (squeeze(v.length) && put(k, v)) return true;
    if (v.length >= ZMIN && mayZip(k)) { const z = zipped(v); if (z && put(k, z)) return true; }
    return false;
  }
  // In the background: above 60 % pack one value at a time while the page is idle, down to 45 %. A value written in the last
  // minute waits (an app that saves every second would be packed every second), unless it gets tight.
  let zT = 0;
  function tidySoon(ms) { if (!zT) zT = setTimeout(() => { zT = 0; tidy().catch(() => { }); }, ms); }
  async function tidy() {
    if (Date.now() < ZFROM && spaceUsed() < CAP * .85) return;
    const run = async () => {
      let u = spaceUsed(); if (u < CAP * .6) return;
      for (const k of zipList()) {
        if (u < CAP * .45) break;
        if (Date.now() - (setAt.get(k) || 0) < (u > CAP * .8 ? 5000 : 60000)) continue;
        await new Promise(r => window.requestIdleCallback ? requestIdleCallback(r, { timeout: 2000 }) : setTimeout(r, 50));
        u -= zipKey(k);
      }
    };
    if (navigator.locks) await navigator.locks.request('pt-padat', { ifAvailable: true }, l => l && run()); else await run();
  }
  // Other tabs: an event carries the plain text, and a value that was only packed is no change at all.
  // This is the page's first storage listener, so no app handler runs before it.
  if (typeof StorageEvent !== 'undefined') {
    for (const f of ['newValue', 'oldValue']) {
      const d = Object.getOwnPropertyDescriptor(StorageEvent.prototype, f);
      if (d && d.get && d.configurable) Object.defineProperty(StorageEvent.prototype, f, { ...d, get() { return unpack(d.get.call(this)); } });
    }
    addEventListener('storage', e => {
      if (e.storageArea !== LS || !e.key) return;
      if (e.isTrusted && e.newValue != null && e.newValue === e.oldValue) return e.stopImmediatePropagation();
      setAt.set(e.key, Date.now());
    }, true);
  }
  // Still no room after all that: say it once in a while, an app that swallows the error would lose the change silently.
  let fullAt = 0;
  function fullNote(k) {
    console.error('[amatu] penyimpanan browser benar-benar penuh:', k);
    if (Date.now() - fullAt < 60000 || !document.body) return;
    fullAt = Date.now();
    const d = document.createElement('div');
    d.id = 'amatu-full'; d.setAttribute('role', 'alert');
    d.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483602;max-width:calc(100vw - 32px);width:max-content;box-sizing:border-box;padding:10px 14px;border-radius:12px;background:#b91c1c;color:#fff;font:500 13px/1.4 -apple-system,system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.3);cursor:pointer';
    d.textContent = 'Ruang cepat di perangkat ini penuh: perubahan terakhir belum tersimpan. Unduh cadangan, lalu hapus data lama yang tidak dipakai.';
    d.onclick = () => d.remove(); setTimeout(() => d.remove(), 15000);
    document.body.appendChild(d);
  }
  function lset(k, v) {
    v = String(v);
    if (put(k, v) || putHard(k, v)) { if (CK[k] && ckGet(CK[k]) != null) ckSet(CK[k], null); return true; }
    if (!CK[k]) return false;
    try { raw.del.call(LS, k); } catch { }       // an older value left there would win over the cookie
    ckSet(CK[k], v); console.warn('[amatu] penyimpanan browser penuh:', k, 'disimpan di cookie');
    return ckGet(CK[k]) === String(v);
  }
  const ldel = k => { try { raw.del.call(LS, k); } catch { } if (CK[k] && ckGet(CK[k]) != null) ckSet(CK[k], null); };
  const jget = (k, d) => { try { const v = lget(k); return v == null ? d : JSON.parse(v); } catch { return d; } };
  const jset = (k, v) => lset(k, JSON.stringify(v));
  const local = k => k.startsWith('pt.');           // device-only keys of the portal itself
  // Data these apps sync themselves, with their own server copy and merge: the Saku book + its merge base, and the item
  // caches + read cursors of Notes, Planner, Calc, English and Mandarin. Syncing them here as well made one device's merge
  // base or cursor land on another device, so entries vanished and came back. These keys stay on the device.
  const ownSync = /^(sakumac\.u\..+\.(ledger|before-change|syncbase2?|syncq|massok)|sakumac\.ledger\.(v1|before-change)|(notes|planner|calc|english|mandarin)\.(u\..+|admin)\.(items|seq|queue))$/;
  const noSync = k => local(k) || ownSync.test(k);
  const lsKeys = () => { const a = []; try { for (let i = 0; i < LS.length; i++) { const k = LS.key(i); if (k != null) a.push(k); } } catch { } return a; };

  // ---------- no page zoom: the view always stays at its fitted size, in the portal and in every app ----------
  // Only the browser's zoom is cancelled (preventDefault, never stopPropagation), so a canvas app that zooms its own
  // drawing with pinch / Ctrl+wheel / Ctrl+plus still gets those events. Ctrl/⌘+0 stays free: it is the way back to 100%
  // from a zoom Chrome has saved for this site. Keeps the scale an app asks for (Notes & co. use 0.88 on phones).
  (function noZoom() {
    const R = document.documentElement;
    function lockMeta() {
      const m = document.querySelector('meta[name=viewport]'); if (!m) return false;
      const c = m.getAttribute('content') || '', sc = /initial-scale\s*=\s*([\d.]+)/i.exec(c), s = sc ? +sc[1] || 1 : 1;
      const want = 'width=device-width, initial-scale=' + s + ', minimum-scale=' + s + ', maximum-scale=' + s + ', user-scalable=no' +
        (/viewport-fit\s*=\s*cover/i.test(c) ? ', viewport-fit=cover' : '');
      if (c !== want) m.setAttribute('content', want);
      return true;
    }
    lockMeta();
    // the app's own <meta viewport> comes after this script, and some apps rewrite it from an inline script
    if (window.MutationObserver) new MutationObserver(lockMeta).observe(document.head || R, { childList: true, subtree: true, attributes: true, attributeFilter: ['content', 'name'] });
    document.addEventListener('DOMContentLoaded', () => {
      if (lockMeta()) return;
      const m = document.createElement('meta'); m.name = 'viewport'; m.content = 'width=device-width, initial-scale=1'; document.head.appendChild(m);
    });
    const css = document.createElement('style');
    css.id = 'amatu-nozoom';
    css.textContent = 'html{touch-action:pan-x pan-y;-webkit-text-size-adjust:100%;text-size-adjust:100%}';
    (document.head || R).appendChild(css);
    const stop = e => { if (e.cancelable) e.preventDefault(); };
    const live = { passive: false, capture: true };
    addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) stop(e); }, live);   // also a trackpad pinch in Chrome / Edge / Firefox
    addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && (/^(Equal|Minus|NumpadAdd|NumpadSubtract)$/.test(e.code) || /^[+=_-]$/.test(e.key))) stop(e);
    }, true);
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(ev => addEventListener(ev, stop, live));   // Safari pinch (Mac, iPhone, iPad)
    addEventListener('touchmove', e => { if (e.touches.length > 1) stop(e); }, live);                  // iOS ignores user-scalable=no
  })();

  // ---------- page transitions: same-origin navigations cross-fade instead of flashing an empty frame ----------
  // (Chrome / Safari cross-document View Transitions; the portal adds its own app-close zoom on top of this)
  const vt = document.createElement('style');
  vt.id = 'amatu-vt';
  vt.textContent = '@view-transition{navigation:auto}' +
    '::view-transition-group(root){animation-duration:.26s;animation-timing-function:cubic-bezier(.22,.9,.28,1)}' +
    '@media (prefers-reduced-motion:reduce){::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation:none!important}}';
  (document.head || document.documentElement).appendChild(vt);

  // This device's id. Rows it pushed come back to it marked as its own and are not applied again (it has them already).
  // A wipe gives the device a new id: with the old one, the account's rows this device had written were all skipped as
  // "mine" when it read the account again after signing back in, so its own documents never came back (Amatu Docs
  // 2026-12-12: "Dokumen tidak ditemukan atau sudah dihapus" for a document still safe in the account).
  const newDevId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  let DEV = lget('pt.dev') || (() => { const d = newDevId(); lset('pt.dev', d); return d; })();
  function renewDev() { DEV = newDevId(); lset('pt.dev', DEV); if (window.AMATU) window.AMATU.DEV = DEV; }

  // ---------- session ----------
  const sess = () => jget('pt.sess', null);                         // {u, t, c}
  const owner = () => lget('pt.owner');                             // account whose app data lives on this device
  const idleMin = () => { const p = jget('amatu.portal', null), v = p && p.idle; return v === 0 ? Infinity : v || 15; };   // 0 = never lock
  function unlocked() {
    const s = sess(), k = jget('pt.unlock', null);
    return !!(s && k && k.u === s.u && owner() === s.u && Date.now() - k.at < idleMin() * 60000);
  }
  let lastTouch = 0;
  function touch() {
    const now = Date.now();
    if (now - lastTouch < 15000) return;
    lastTouch = now;
    const k = jget('pt.unlock', null), s = sess();
    if (k && s && k.u === s.u && now - k.at < idleMin() * 60000) jset('pt.unlock', { u: k.u, at: now });
  }

  // A request on a bad connection can hang without ever failing: nothing here waits longer than ms (the body included).
  async function timed(url, opt, ms, read) {
    const c = new AbortController(), timer = setTimeout(() => c.abort(), ms);
    try { const r = await fetch(url, { ...opt, signal: c.signal }); return [r, await read(r)]; }
    catch (e) { if (c.signal.aborted) { const x = new Error('net'); x.code = 'net'; x.timeout = true; throw x; } throw e; }
    finally { clearTimeout(timer); }
  }
  async function rpc(fn, args) {
    const [r, txt] = await timed(SB_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(args || {})
    }, 30000, x => x.text());
    let j = null; try { j = txt ? JSON.parse(txt) : null; } catch { }
    if (!r.ok) { const e = new Error((j && j.message) || ('HTTP ' + r.status)); e.code = (j && j.message) || 'net'; throw e; }
    return j;
  }
  const tok = () => { const s = sess(); return s && s.t; };
  async function drive(route, body) {
    const payload = JSON.stringify(body || {}), opt = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload };
    const ms = route === 'push' || route === 'get' ? 120000 : 30000, read = x => x.json().catch(() => null);
    let r, j = null;   // keepalive: a small push still arrives when the page is closed or the phone goes to sleep right after an edit
    if (route === 'push' && payload.length < 50000) { try { [r, j] = await timed(DRIVE_FN + route, { ...opt, keepalive: true }, ms, read); } catch (e) { if (e.timeout) throw e; } }
    if (!r) [r, j] = await timed(DRIVE_FN + route, opt, ms, read);
    if (!r.ok) { const e = new Error((j && j.error) || ('HTTP ' + r.status)); e.code = (j && j.error) || 'net'; throw e; }
    return j;
  }

  // ---------- value encoding (structured-clone values → JSON) ----------
  const b64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  async function enc(v) {
    if (v === undefined) return { $u: 1 };
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : { $n: String(v) };
    if (typeof v === 'bigint') return { $bi: v.toString() };
    if (v instanceof Date) return { $d: v.getTime() };
    if (typeof Blob !== 'undefined' && v instanceof Blob) {
      const o = { $b: v.type, d: b64(await v.arrayBuffer()) };
      if (typeof File !== 'undefined' && v instanceof File) { o.n = v.name; o.m = v.lastModified; }
      return o;
    }
    if (v instanceof ArrayBuffer) return { $ab: b64(v) };
    if (ArrayBuffer.isView(v)) return { $ta: v.constructor.name, d: b64(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)) };
    if (v instanceof Map) { const a = []; for (const [k, x] of v) a.push([await enc(k), await enc(x)]); return { $m: a }; }
    if (v instanceof Set) { const a = []; for (const x of v) a.push(await enc(x)); return { $s: a }; }
    if (v instanceof RegExp) return { $r: [v.source, v.flags] };
    if (Array.isArray(v)) { const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = await enc(v[i]); return a; }
    if (typeof v === 'object') {
      const o = {}; let tagged = false;
      for (const k of Object.keys(v)) { if (k[0] === '$') tagged = true; o[k] = await enc(v[k]); }
      return tagged ? { $o: o } : o;
    }
    return null;
  }
  function dec(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    if ('$u' in v) return undefined;
    if ('$n' in v) return Number(v.$n);
    if ('$bi' in v) return BigInt(v.$bi);
    if ('$d' in v) return new Date(v.$d);
    if ('$b' in v) { const buf = unb64(v.d); return v.n != null && typeof File !== 'undefined' ? new File([buf], v.n, { type: v.$b, lastModified: v.m }) : new Blob([buf], { type: v.$b }); }
    if ('$ab' in v) return unb64(v.$ab);
    if ('$ta' in v) { const C = window[v.$ta]; const buf = unb64(v.d); return C === DataView ? new DataView(buf) : C ? new C(buf) : new Uint8Array(buf); }
    if ('$m' in v) return new Map(v.$m.map(([k, x]) => [dec(k), dec(x)]));
    if ('$s' in v) return new Set(v.$s.map(dec));
    if ('$r' in v) return new RegExp(v.$r[0], v.$r[1]);
    const src = '$o' in v ? v.$o : v, o = {};
    for (const k of Object.keys(src)) o[k] = dec(src[k]);
    return o;
  }
  function encKey(k) {   // IndexedDB keys: number | string | Date | binary | array
    if (k instanceof Date) return { $d: k.getTime() };
    if (k instanceof ArrayBuffer) return { $ab: b64(k) };
    if (ArrayBuffer.isView(k)) return { $ta: k.constructor.name, d: b64(k.buffer.slice(k.byteOffset, k.byteOffset + k.byteLength)) };
    if (Array.isArray(k)) return k.map(encKey);
    return k;
  }
  const E = encodeURIComponent, D = decodeURIComponent;
  const devDbKey = k => /^idb(schema|s|db)?\|pt-/.test(k);   // see syncDbNames
  const idbK = (db, st, key) => 'idb|' + E(db) + '|' + E(st) + '|' + JSON.stringify(encKey(key));

  // ---------- change tracking ----------
  // Every tab keeps its own list (the portal and the apps run in separate tabs and used to overwrite one shared list, so
  // a phone that killed the app tab forgot what was still unsent). A later tab takes over the lists of closed tabs.
  const TAB = Math.random().toString(36).slice(2, 10), DK = 'pt.dirty.' + TAB;
  const dirtyFiles = () => lsKeys().filter(k => k === 'pt.dirty' || k.startsWith('pt.dirty.'));
  const fileMap = v => (v && v.d) || v || {};
  let dirty = {}, dseq = 0, dSaveT = 0, flushT = 0, flushBy = 0, lastWrite = 0;
  function dirtySave() { Object.keys(dirty).length ? jset(DK, { t: Date.now(), d: dirty }) : ldel(DK); }
  function dirtyTake(maxAge) {   // adopt the lists other tabs left behind
    let got = 0;
    for (const f of dirtyFiles()) {
      if (f === DK) continue;
      const v = jget(f, null);
      if (maxAge && v && v.t && Date.now() - v.t < maxAge) continue;
      for (const k of Object.keys(fileMap(v))) if (!(k.startsWith('ls:') && noSync(k.slice(3))) && !(k in dirty)) { dirty[k] = ++dseq; got++; }
      ldel(f);
    }
    if (got) dirtySave();
    return got;
  }
  dirtyTake(0);
  function dirtyAll() { const d = Object.assign({}, dirty); for (const f of dirtyFiles()) if (f !== DK) Object.assign(d, fileMap(jget(f, null))); return d; }
  const tracking = () => { const s = sess(); return !!(s && owner() === s.u); };
  function mark(k) {
    if (!tracking() || gated || waiting(k) || devDbKey(k)) return;
    dirty[k] = ++dseq;
    lastWrite = Date.now();
    clearTimeout(dSaveT); dSaveT = setTimeout(dirtySave, 50);
    // send soon after the last write, and at the latest 2.5 s after the first one (typing never holds it back)
    if (!flushBy) flushBy = lastWrite + 2500;
    clearTimeout(flushT); flushT = setTimeout(flushNow, Math.max(0, Math.min(400, flushBy - lastWrite)));
  }
  function flushNow() { flushBy = 0; clearTimeout(flushT); flush().catch(() => { }); }
  let unloading = false;   // set right before this file reloads the page
  const openedDb = new Set();   // what this page really uses: only those changes need a reload
  SP.getItem = function (k) { if (this === LS) { readLs.add(String(k)); return unpack(raw.get.call(this, k), String(k)); } return raw.get.call(this, k); };
  SP.setItem = function (k, v) {
    if (this !== LS) return raw.set.call(this, k, v);
    if (unloading) return;
    k = String(k); v = String(v);
    const was = raw.get.call(LS, k), same = was != null && unpack(was, k) === v;
    if (!(same && isZ(was))) {                          // the same text is stored already, packed: leave it
      try { raw.set.call(LS, k, v); }
      catch (e) { if (!putHard(k, v)) { fullNote(k); throw e; } }
    }
    lastWrite = Date.now();
    if (!same) { setAt.set(k, lastWrite); if (v.length >= ZMIN) tidySoon(8000); if (!noSync(k)) mark('ls:' + k); }
  };
  SP.removeItem = function (k) { const had = this === LS && raw.get.call(this, k) != null; raw.del.call(this, k); if (had && !noSync(String(k))) mark('ls:' + k); };
  SP.clear = function () {
    if (this !== LS) return raw.clear.call(this);
    for (const k of lsKeys()) if (!local(k)) raw.del.call(LS, k);   // keep the portal's own keys
    mark('lsall');
  };

  const IDB = {};
  const healPics = new Map();   // pictures the repair put back on this page (sha → picture)
  if (typeof IDBObjectStore !== 'undefined') {
    const OS = IDBObjectStore.prototype, CU = IDBCursor.prototype, FA = IDBFactory.prototype;
    Object.assign(IDB, { put: OS.put, add: OS.add, del: OS.delete, clear: OS.clear, cupd: CU.update, cdel: CU.delete, open: FA.open, drop: FA.deleteDatabase });
    const where = st => [st.transaction.db.name, st.name];
    const ok = (req, f) => { try { req.addEventListener('success', f); } catch { } return req; };
    const markRec = (db, st, key) => { mark('idbschema|' + E(db)); mark(idbK(db, st, key)); };
    // While this file reloads the page for another device's change, an app saving its old copy on unload would write
    // that copy back over the change (Collage, Amatu Cut): the page was idle and saved already, so such writes are dropped.
    const stale = st => { if (!unloading) return; try { st.transaction.abort(); } catch { } };
    const markStore = (db, st) => { mark('idbschema|' + E(db)); mark('idbs|' + E(db) + '|' + E(st)); };
    // a page that still holds markers in memory (it read the record before the repair) saves the pictures, not the markers
    const fixArgs = a => { if (healPics.size && a.length) { try { const hs = marksOf(a[0], new Set()); if ([...hs].some(h => healPics.has(h))) a[0] = putBack(a[0], healPics); } catch { } } return a; };
    OS.put = function () { const req = IDB.put.apply(this, fixArgs(Array.from(arguments))); stale(this); const [db, st] = where(this); return ok(req, () => markRec(db, st, req.result)); };
    OS.add = function () { const req = IDB.add.apply(this, fixArgs(Array.from(arguments))); stale(this); const [db, st] = where(this); return ok(req, () => markRec(db, st, req.result)); };
    OS.delete = function (q) {
      const req = IDB.del.apply(this, arguments); stale(this); const [db, st] = where(this);
      return ok(req, () => (q instanceof IDBKeyRange ? markStore(db, st) : markRec(db, st, q)));
    };
    OS.clear = function () { const req = IDB.clear.apply(this, arguments); stale(this); const [db, st] = where(this); return ok(req, () => markStore(db, st)); };
    const curStore = c => { const s = c.source; return s instanceof IDBIndex ? s.objectStore : s; };
    CU.update = function () { const req = IDB.cupd.apply(this, fixArgs(Array.from(arguments))); const s = curStore(this), pk = this.primaryKey, [db, st] = where(s); return ok(req, () => markRec(db, st, pk)); };
    CU.delete = function () { const req = IDB.cdel.apply(this, arguments); const s = curStore(this), pk = this.primaryKey, [db, st] = where(s); return ok(req, () => markRec(db, st, pk)); };
    // A browser can cut a page's database connection while the page keeps running (iPhone after a while in the background,
    // a disk error, another tab that needs a new layout). The apps keep the connection they opened at the start, so every
    // save after that failed without a word. Here each connection is followed: it is opened again by itself, and the app's
    // own handle goes on working through the new one.
    const DBP = IDBDatabase.prototype, natTx = DBP.transaction, natClose = DBP.close, conns = new WeakMap();
    function follow(c, h) {
      conns.set(h, c);
      h.addEventListener('close', () => { if (c.h === h) revive(c); });
      h.addEventListener('versionchange', e => { natClose.call(h); if (c.h === h && e.newVersion !== null) revive(c); });
    }
    function revive(c) {
      if (c.p) return;
      c.p = true;
      const again = () => { c.p = false; if (c.n++ < 6) setTimeout(() => revive(c), 400 * 2 ** c.n); };
      let r; try { r = IDB.open.call(indexedDB, c.name); } catch { return again(); }
      let gone = false;
      r.onupgradeneeded = () => { gone = true; try { r.transaction.abort(); } catch { } };   // deleted meanwhile: never leave an empty one behind
      r.onerror = () => { if (gone) c.p = false; else again(); };
      r.onsuccess = () => { c.h = r.result; c.p = false; c.n = 0; follow(c, c.h); };
    }
    DBP.transaction = function () {
      const c = conns.get(this);
      if (!c) return natTx.apply(this, arguments);
      let t;
      try { t = natTx.apply(c.h, arguments); } catch (e) { if (e && e.name === 'InvalidStateError') { c.n = 0; revive(c); } throw e; }
      let told = false;
      t.addEventListener('error', () => { told = true; });
      t.addEventListener('abort', () => {
        const e = t.error; if (!e) return;                // the app (or a reload) aborted it on purpose
        if (/connection|server lost|closing/i.test(e.message || '')) { c.n = 0; revive(c); }
        // a full disk only fires 'abort'; many apps listen to 'error' alone and would wait for this save for ever
        if (!told && typeof t.onerror === 'function' && !t.onabort) { try { t.onerror.call(t, new Event('error')); } catch { } }
        if (t.mode === 'readwrite' && /Quota|Unknown|Data|Timeout|InvalidState/.test(e.name)) saveFailed(e);
      });
      return t;
    };
    DBP.close = function () { const c = conns.get(this); if (c && c.h !== this) natClose.call(c.h); return natClose.call(this); };
    FA.open = function (name) { openedDb.add(String(name)); const req = IDB.open.apply(this, arguments); return ok(req, () => { const h = req.result; if (h && !conns.has(h)) follow({ name: String(name), h, p: false, n: 0 }, h); }); };
    FA.deleteDatabase = function (name) { const req = IDB.drop.apply(this, arguments); return ok(req, () => mark('idbdb|' + E(name))); };
  }

  // ---------- a save that failed is never silent ----------
  const noticeAt = {};
  function notice(id, text) {
    if (window.top !== window || Date.now() - (noticeAt[id] || 0) < 60000) return;
    noticeAt[id] = Date.now();
    const show = () => {
      const old = document.getElementById('amatu-warn'); if (old) old.remove();
      const d = document.createElement('div'); d.id = 'amatu-warn'; d.setAttribute('role', 'alert');
      d.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483602;display:flex;gap:10px;align-items:center;max-width:min(560px,calc(100vw - 32px));box-sizing:border-box;padding:10px 10px 10px 14px;border-radius:12px;background:#7f1d1d;color:#fff;font:500 13px/1.4 -apple-system,system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.35)';
      const s = document.createElement('span'); s.textContent = text;
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Tutup';
      b.style.cssText = 'font:inherit;border:0;border-radius:8px;padding:6px 12px;background:#fff;color:#111;cursor:pointer;flex:none'; b.onclick = () => d.remove();
      d.append(s, b); document.body.appendChild(d);
    };
    document.body ? show() : addEventListener('DOMContentLoaded', show, { once: true });
  }
  function saveFailed(e) {
    if (unloading) return;
    console.warn('[amatu] gagal menyimpan', e);
    if (e && /quota/i.test((e.name || '') + (e.code || ''))) notice('full', 'Penyimpanan browser di perangkat ini penuh. Perubahan terakhir belum tersimpan. Unduh salinannya, lalu hapus file yang tidak terpakai.');
    else notice('save', 'Perubahan terakhir gagal disimpan di perangkat ini. Unduh salinannya, lalu muat ulang halaman.');
  }
  const must = (k, v) => { if (!jset(k, v)) { const e = new Error('full'); e.code = 'full'; throw e; } };   // bookkeeping that must not get lost

  // ---------- IndexedDB helpers (untracked) ----------
  const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  async function dbNames() { try { return (await indexedDB.databases()).map(d => d.name).filter(n => n && n !== BDB); } catch { return []; } }
  // Is this database here? Throws when the browser cannot tell right now: 'cannot look' must never be taken for 'deleted'.
  async function hasDb(name) {
    if (indexedDB.databases) return (await indexedDB.databases()).some(d => d.name === name);
    return new Promise((res, rej) => {                   // older Firefox has no list: look without creating
      let gone = false; const r = IDB.open.call(indexedDB, name);
      r.onupgradeneeded = () => { gone = true; r.transaction.abort(); };
      r.onsuccess = () => { r.result.close(); res(true); };
      r.onerror = () => gone ? res(false) : rej(r.error);
    });
  }
  // Databases named pt-… are this device's own (Notes keeps its copy there, it syncs itself): never sent, never adopted,
  // only dropped with the rest when another account signs in here.
  const syncDbNames = async () => (await dbNames()).filter(n => !/^pt-/.test(n));
  function openDb(name, version, upgrade) {
    return new Promise((res, rej) => {
      const r = version ? IDB.open.call(indexedDB, name, version) : IDB.open.call(indexedDB, name);
      r.onupgradeneeded = e => { try { upgrade && upgrade(r.result, r.transaction, e.oldVersion); } catch (err) { console.warn('[amatu] upgrade', err); } };
      r.onsuccess = () => { const db = r.result; db.onversionchange = () => db.close(); res(db); };
      r.onerror = () => rej(r.error);
      r.onblocked = () => setTimeout(() => rej(new Error('blocked')), 4000);
    });
  }
  function schemaOf(db) {
    const st = [];
    if (db.objectStoreNames.length) {
      const tx = db.transaction(Array.from(db.objectStoreNames), 'readonly');
      for (const n of db.objectStoreNames) {
        const s = tx.objectStore(n), ix = [];
        for (const i of s.indexNames) { const x = s.index(i); ix.push({ n: i, kp: x.keyPath, u: x.unique, m: x.multiEntry }); }
        st.push({ n, kp: s.keyPath, ai: s.autoIncrement, ix });
      }
    }
    return { v: db.version, st };
  }
  async function storeRows(db, st) {     // [{key, value}] of a whole store
    return new Promise((res, rej) => {
      const out = [], tx = db.transaction(st, 'readonly'), r = tx.objectStore(st).openCursor();
      r.onsuccess = () => { const c = r.result; if (c) { out.push({ key: c.primaryKey, value: c.value }); c.continue(); } else res(out); };
      r.onerror = () => rej(r.error);
    });
  }

  // ---------- pictures as rows of their own (blob|<sha256>) ----------
  let bdbP = null;
  function bdb() {
    return bdbP || (bdbP = openDb(BDB, 1, db => { db.createObjectStore('b'); db.createObjectStore('hold'); }).then(db => {
      db.onversionchange = () => { db.close(); bdbP = null; };
      db.onclose = () => { bdbP = null; };
      return db;
    }, e => { bdbP = null; throw e; }));
  }
  async function btx(st, mode, f) {
    const db = await bdb();
    return new Promise((res, rej) => {
      const tx = db.transaction(st, mode); let out;
      try { out = f(tx.objectStore(st)); } catch (e) { try { tx.abort(); } catch { } rej(e); return; }
      tx.oncomplete = () => res(out); tx.onerror = tx.onabort = () => rej(tx.error);
    });
  }
  const bput = (st, list) => list.length ? btx(st, 'readwrite', s => { for (const [k, v] of list) IDB.put.call(s, v, k); }) : Promise.resolve();
  const bdel = (st, keys) => keys.length ? btx(st, 'readwrite', s => { for (const k of keys) IDB.del.call(s, k); }) : Promise.resolve();
  const bget = (st, keys) => btx(st, 'readonly', s => {
    const m = new Map();
    for (const k of keys) { const r = s.get(k); r.onsuccess = () => { if (r.result !== undefined) m.set(k, r.result); }; }
    return m;
  });
  const bhas = keys => keys.length ? btx('b', 'readonly', s => {
    const m = new Set();
    for (const k of keys) { const r = s.getKey(k); r.onsuccess = () => { if (r.result !== undefined) m.add(k); }; }
    return m;
  }) : Promise.resolve(new Set());
  // The same for pictures that came in parts ('m:'+sha → list of parts): complete ones only.
  async function partsOf(hs) { const m = hs.length ? await bget('b', hs.map(h => 'm:' + h)) : new Map(), o = new Map(); for (const [k, v] of m) o.set(k.slice(2), v); return o; }
  async function bfull(hs) {
    const have = await bhas(hs), man = await partsOf(hs.filter(h => !have.has(h)));
    if (man.size) { const ps = await bhas([...new Set([...man.values()].flat())]); for (const [h, l] of man) if (l.every(p => ps.has(p))) have.add(h); }
    return have;
  }
  async function bfetch(hs) {
    const got = await bget('b', hs), man = await partsOf(hs.filter(h => !got.has(h)));
    for (const [h, l] of man) { const ps = await bget('b', l); if (l.every(p => ps.has(p))) got.set(h, l.map(p => ps.get(p)).join('')); }
    return got;
  }
  async function sha(str) {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)));
    let h = ''; for (const b of d) h += (b < 16 ? '0' : '') + b.toString(16);
    return h;
  }
  // Takes the pictures out of a record (its JSON / text), found: Map sha → picture. The record keeps a marker for each.
  async function split(s, found) {
    if (s.length < SPLIT_MIN) return s;
    const re = new RegExp(BLOB_AT.source, 'g');
    let out = '', at = 0, m;
    while ((m = re.exec(s))) {
      const q = m[0][0] === '"', from = m.index + m[0].length;
      let e = from; while (B64[s.charCodeAt(e)]) e++;       // a plain loop: one pattern over a 20 MB file overflows the browser's matcher
      const n = e - from;
      if (n < BLOB_MIN) { if (e > from) re.lastIndex = e; continue; }
      for (let p = 0; p < 2 && s[e] === '='; p++) e++;
      if (q && s[e] !== '"') { re.lastIndex = e; continue; }
      const body = q ? s.slice(from, e) : s.slice(m.index, e), h = await sha(body);
      found.set(h, body);
      out += s.slice(at, q ? from : m.index) + BTOK + h + BTOK_END;
      at = re.lastIndex = e;
    }
    return at ? out + s.slice(at) : s;
  }
  // Rows from the account: pictures go into the device cache, records get their pictures back. A record whose pictures
  // have not come yet waits (pt.hold + store 'hold') and is applied as soon as the last one is here.
  async function unblob(rows) {
    const hold = jget('pt.hold', {}), out = [], dropHold = [];
    let changed = false, got = 0;
    try {
      const lost = new Set(healWant());                 // pictures this device sent itself and lost are taken back too
      const isPic = k => k.startsWith('blob|') || k.startsWith('blobm|');
      const pics = rows.filter(r => isPic(r.k) && !r.d && r.v != null && (r.o !== DEV || r.fill || lost.has(r.k.slice(r.k.indexOf('|') + 1))));
      if (pics.length) { await bput('b', pics.map(r => r.k[4] === 'm' ? ['m:' + r.k.slice(6), JSON.parse(r.v)] : [r.k.slice(5), r.v])); got = pics.length; }
      const work = rows.filter(r => !isPic(r.k));
      for (const r of work) if (hold[r.k]) { delete hold[r.k]; dropHold.push(r.k); changed = true; }   // a newer state replaces the waiting one
      const waitK = Object.keys(hold);
      if (pics.length && waitK.length) {
        const have = await bfull([...new Set(waitK.flatMap(k => hold[k]))]);
        const free = waitK.filter(k => hold[k].every(h => have.has(h)));
        if (free.length) {
          const got = await bget('hold', free);
          for (const k of free) { delete hold[k]; dropHold.push(k); if (got.has(k)) work.unshift(got.get(k)); }
          changed = true;
        }
      }
      const toHold = [];
      for (const r of work) {
        if ((r.o === DEV && !r.fill) || r.d || typeof r.v !== 'string' || r.v.indexOf(BTOK) < 0) { out.push(r); continue; }
        const hs = [...new Set([...r.v.matchAll(BTOK_RE)].map(m => m[1]))];
        const got = await bfetch(hs);
        if (hs.every(h => got.has(h))) out.push(Object.assign({}, r, { v: r.v.replace(BTOK_RE, (_, h) => got.get(h)) }));
        else { hold[r.k] = hs; toHold.push([r.k, r]); changed = true; }
      }
      await bdel('hold', dropHold.filter(k => !hold[k]));
      await bput('hold', toHold);
    } catch (e) {
      console.warn('[amatu] gambar', e);
      throw e;                                         // the read is repeated later, nothing is skipped
    }
    if (changed) must('pt.hold', hold);
    if (got && healWant().length) healSoon(500);   // pictures a stored record was missing are here now
    return out;
  }

  // Repair: an app page that still ran the sync code from before the picture rows stored the records it pulled with the
  // markers in them (Amatu Docs showed every picture broken). Each page checks the databases it opens and puts the
  // pictures back from the device cache; pictures not on this device are read from the account again.
  const MK = '\u001bAMTB:', MK_RE = /\u001bAMTB:([0-9a-f]{64})\u001b/g;
  const healWant = () => jget('pt.bwant', []);
  const plain = v => v && typeof v === 'object' && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
  function marksOf(v, out, depth = 0) {
    if (typeof v === 'string') { if (v.indexOf(MK) >= 0) for (const m of v.matchAll(MK_RE)) out.add(m[1]); }
    else if (depth < 60) {
      if (plain(v)) for (const k in v) marksOf(v[k], out, depth + 1);
      else if (v instanceof Map) for (const x of v.values()) marksOf(x, out, depth + 1);
    }
    return out;
  }
  function putBack(v, pics, depth = 0) {     // the same value with the pictures in place of the markers (in place for objects)
    if (typeof v === 'string') return v.indexOf(MK) < 0 ? v : v.replace(MK_RE, (m, h) => pics.has(h) ? pics.get(h) : m);
    if (depth < 60) {
      if (plain(v)) for (const k in v) v[k] = putBack(v[k], pics, depth + 1);
      else if (v instanceof Map) for (const [k, x] of v) v.set(k, putBack(x, pics, depth + 1));
    }
    return v;
  }
  let healing = null, healT = 0, healAgain = false, healAt = 0;
  // another tab (maybe one still on the old code) stored something this page uses, or the page is back in front
  function healCheck(keys) {
    if (keys && !keys.some(k => k.startsWith('db:') && openedDb.has(k.slice(3)))) return;
    if (!keys && Date.now() - healAt < 60000) return;
    healAt = Date.now(); healSoon(800);
  }
  function healSoon(ms) { clearTimeout(healT); healT = setTimeout(() => heal().catch(e => console.warn('[amatu] perbaikan gambar', e)), ms); }
  function heal(all) {
    if (healing) { healAgain = true; return healing; }
    return healing = doHeal(all).finally(() => { healing = null; if (healAgain) { healAgain = false; healSoon(300); } });
  }
  async function doHeal(all) {
    const want = new Set(), fixedDb = new Set(), fixedLs = [];
    let fixed = 0;
    for (const name of await syncDbNames()) {
      if (!all && !openedDb.has(name)) continue;
      const db = await openDb(name).catch(() => null); if (!db) continue;
      try {
        for (const st of Array.from(db.objectStoreNames)) {
          const hits = await new Promise((res, rej) => {        // 1. which records hold markers
            const out = [], r = db.transaction(st, 'readonly').objectStore(st).openCursor();
            r.onsuccess = () => { const c = r.result; if (!c) return res(out); const hs = marksOf(c.value, new Set()); if (hs.size) out.push({ key: c.primaryKey, hs }); c.continue(); };
            r.onerror = () => rej(r.error);
          });
          if (!hits.length) continue;
          const pics = await bfetch([...new Set(hits.flatMap(x => [...x.hs]))]);
          for (const [h, b] of pics) healPics.set(h, b);
          for (const x of hits) for (const h of x.hs) if (!pics.has(h)) want.add(h);
          if (!pics.size) continue;
          const n = await new Promise((res, rej) => {           // 2. read again and write in one go: a newer save by the app is never overwritten
            let n = 0; const tx = db.transaction(st, 'readwrite'), s = tx.objectStore(st);
            for (const x of hits) {
              const g = s.get(x.key);
              g.onsuccess = () => {
                const v = g.result; if (v === undefined) return;
                const hs = marksOf(v, new Set());
                if (![...hs].some(h => pics.has(h))) return;
                const nv = putBack(v, pics);
                s.keyPath != null ? IDB.put.call(s, nv) : IDB.put.call(s, nv, x.key);
                n++;
              };
            }
            tx.oncomplete = () => res(n); tx.onerror = tx.onabort = () => rej(tx.error);
          });
          if (n) { fixed += n; fixedDb.add(name); }
        }
      } finally { db.close(); }
    }
    for (const k of lsKeys()) {                                 // localStorage values keep the JSON form of the marker
      if (local(k)) continue;
      const v = lget(k); if (!v || v.indexOf(BTOK) < 0) continue;
      const hs = [...new Set([...v.matchAll(BTOK_RE)].map(m => m[1]))], pics = await bfetch(hs);
      hs.forEach(h => { if (!pics.has(h)) want.add(h); });
      if (!pics.size) continue;
      const nv = v.replace(BTOK_RE, (m, h) => pics.has(h) ? pics.get(h) : m);
      if (put(k, nv) || putHard(k, nv)) { fixedLs.push(k); fixed++; }
    }
    jset('pt.bwant', [...want]);
    if (want.size && Date.now() - (+(lget('pt.bwantAt') || 0)) > 3600000 && tok() && tracking()) {   // read the pictures from the account again
      lset('pt.bwantAt', String(Date.now()));
      if (cur() > BLOB_SINCE) setCur(BLOB_SINCE);
      pull().catch(() => { });
    }
    if (fixed) {
      console.info('[amatu] gambar dipulihkan', fixed);
      bc && bc.postMessage({ t: 'pulled', keys: [...fixedLs.map(k => 'ls:' + k), ...[...fixedDb].map(n => 'db:' + n)] });
      if (!isPortal && ([...fixedDb].some(n => openedDb.has(n)) || fixedLs.some(k => readLs.has(k)))) { wantReload = true; reloadSoon(); }
    }
    return { fixed, missing: want.size };
  }

  // ---------- push ----------
  const cur = () => +(lget('pt.cur') || 0);
  const setCur = n => lset('pt.cur', String(n));
  let flushing = null, flushQueued = null, flushFails = 0, retryT = 0;
  // One push at a time. A call during a push waits for it and then sends what came in meanwhile, and a failed push retries
  // by itself (2 s … 1 min): before, those changes just waited for the next edit or the next visit.
  function flush() {
    if (flushing) return flushQueued || (flushQueued = flushing.catch(() => { }).then(() => { flushQueued = null; return flush(); }));
    clearTimeout(retryT);
    flushing = doFlush().then(r => { flushFails = 0; return r; }, e => {
      flushFails++;
      dirtySave();
      if (/^quota/.test((e && e.code) || '')) notice('cloud', 'Penyimpanan cloud akun penuh. Perubahan tersimpan di perangkat ini saja sampai ada ruang lagi.');
      retryT = setTimeout(flushNow, Math.min(60000, 2000 * 2 ** (flushFails - 1)));
      throw e;
    }).finally(() => {
      flushing = null;
      if (!flushFails && !flushQueued && tok() && tracking() && !fresh() && Object.keys(dirty).length) flushT = setTimeout(flushNow, 200);
    });
    return flushing;
  }
  async function doFlush() {
    const t = tok(); if (!t || !tracking() || fresh()) return { pushed: 0 };   // first the index: doPull flushes when it is done
    const snap = Object.assign({}, dirty), keys = Object.keys(snap);
    if (!keys.length) return { pushed: 0 };
    const rows = [], big = jget('pt.big', {});
    const dbs = {};
    const getDb = async name => {
      if (!(name in dbs)) dbs[name] = (await hasDb(name)) ? await openDb(name) : null;   // null = really not there; a database that cannot be opened throws
      return dbs[name];
    };
    const remoteKeys = async prefix => new Set(await rpc('amt_keys', { p_token: t, p_prefix: prefix }));
    const addVal = (k, s) => { if (!pendFirst(k)) rows.push({ k, v: s }); };
    const stores = new Set(keys.filter(k => k.startsWith('idbs|')).map(k => k.slice(5)));
    // Keys that could not be read now (database busy, connection lost, unreadable file) stay on the list and are tried again;
    // the others go up. Until 2026-12-18 a database that failed to open counted as deleted, and the delete went to the account.
    const stuck = new Set();
    try {
      for (const k of keys) try {
        if (k === 'lsall') {
          const have = new Set();
          for (const lk of lsKeys()) if (!noSync(lk)) { have.add('ls:' + lk); addVal('ls:' + lk, lget(lk) || ''); }
          for (const rk of await remoteKeys('ls:')) if (!have.has(rk) && !noSync(rk.slice(3)) && !pendFirst(rk)) rows.push({ k: rk, d: true });
        } else if (k.startsWith('ls:')) {
          if (snap.lsall) continue;
          const v = lget(k.slice(3));
          v == null ? rows.push({ k, d: true }) : addVal(k, v);
        } else if (k.startsWith('idbschema|')) {
          const db = await getDb(D(k.slice(10)));
          if (db) rows.push({ k, v: JSON.stringify(schemaOf(db)) });      // not there: only deleteDatabase (idbdb|) deletes in the account
        } else if (k.startsWith('idbdb|')) {
          const name = D(k.slice(6));
          if (await getDb(name)) continue;          // re-created since
          for (const rk of await remoteKeys('idb|' + E(name) + '|')) if (!pendFirst(rk)) rows.push({ k: rk, d: true });
          rows.push({ k: 'idbschema|' + E(name), d: true });
        } else if (k.startsWith('idbs|')) {
          const [dbn, stn] = k.slice(5).split('|').map(D);
          const db = await getDb(dbn), have = new Set();
          if (!db || !db.objectStoreNames.contains(stn)) continue;
          for (const r of await storeRows(db, stn)) { const rk = idbK(dbn, stn, r.key); have.add(rk); addVal(rk, JSON.stringify(await enc(r.value))); }
          for (const rk of await remoteKeys('idb|' + E(dbn) + '|' + E(stn) + '|')) if (!have.has(rk) && !pendFirst(rk)) rows.push({ k: rk, d: true });
        } else if (k.startsWith('idb|')) {
          const p = k.split('|'), dbn = D(p[1]), stn = D(p[2]);
          if (stores.has(p[1] + '|' + p[2])) continue;
          const db = await getDb(dbn);
          if (!db || !db.objectStoreNames.contains(stn)) continue;
          const key = dec(JSON.parse(p.slice(3).join('|')));
          const v = await reqP(db.transaction(stn, 'readonly').objectStore(stn).get(key));
          v === undefined ? rows.push({ k, d: true }) : addVal(k, JSON.stringify(await enc(v)));
        }
      } catch (e) {
        if (e && e.code === 'auth') throw e;
        stuck.add(k); console.warn('[amatu] belum terbaca, dicoba lagi', k, e);
      }
    } finally {
      for (const n in dbs) if (dbs[n]) dbs[n].close();
    }
    // pictures out of the records; each one goes up once (the cache holds what the account has already)
    const pics = new Map(), send = [];
    for (const r of rows) {
      if (r.v == null) { send.push(r); continue; }
      const found = new Map();
      r.v = await split(r.v, found);
      if (r.v.length > MAX_ROW || [...found.values()].some(b => b.length > PIC_MAX)) {
        if (!big[r.k]) notice('big', 'Satu file terlalu besar untuk disimpan ke cloud. File itu tersimpan di perangkat ini saja.');
        big[r.k] = r.v.length; continue;
      }
      delete big[r.k];
      for (const [h, b] of found) pics.set(h, b);
      send.push(r);
    }
    jset('pt.big', big);
    let have = new Set(); try { have = await bfull([...pics.keys()]); } catch { }
    const up = [];
    for (const [h, b] of pics) {
      if (have.has(h)) continue;
      if (b.length <= MAX_ROW) { up.push({ k: 'blob|' + h, v: b }); continue; }
      const l = []; for (let a = 0; a < b.length; a += PART) { const v = b.slice(a, a + PART), ph = await sha(v); l.push(ph); up.push({ k: 'blob|' + ph, v }); }
      let got = new Set(); try { got = await bhas(l); } catch { }      // parts an interrupted upload has sent already
      for (let j = up.length - 1; j >= 0; j--) if (got.has(up[j].k.slice(5))) up.splice(j, 1);
      up.push({ k: 'blobm|' + h, v: JSON.stringify(l) });
    }
    const all = up.concat(send);                     // pictures first: a record never arrives before its pictures
    let i = 0, pushed = 0;
    while (i < all.length) {
      const part = []; let size = 0;
      while (i < all.length && part.length < BATCH_ROWS && (!part.length || size + (all[i].v || '').length < BATCH)) { size += (all[i].v || '').length + all[i].k.length; part.push(all[i++]); }
      const before = cur();
      const r = await drive('push', { t, rows: part, after: before, dev: DEV, app: APP });
      if (r && !r.gap && cur() === before && r.last) setCur(r.last);
      pushed += part.length;
      const sent = part.filter(x => x.k.startsWith('blob|')).map(x => [x.k.slice(5), x.v])
        .concat(part.filter(x => x.k.startsWith('blobm|')).map(x => ['m:' + x.k.slice(6), JSON.parse(x.v)]));
      if (sent.length) await bput('b', sent).catch(() => { });
      const hold = jget('pt.hold', {}), mine = part.filter(x => hold[x.k]).map(x => x.k);   // this device's newer state wins over a record still waiting for pictures
      if (mine.length) { mine.forEach(k => delete hold[k]); jset('pt.hold', hold); await bdel('hold', mine).catch(() => { }); }
    }
    // this device's newer state is in the account: an older one still waiting to be downloaded must not come back over it
    const pend = jget('pt.pend', {}), redo = jget('pt.redo', {}); let dp = 0, dr = 0;
    for (const r of send) { if (pend[r.k] && !pend[r.k].f) { delete pend[r.k]; dp++; } if (redo[r.k]) { delete redo[r.k]; dr++; } }
    if (dp) jset('pt.pend', pend);
    if (dr) jset('pt.redo', redo);
    for (const k of keys) if (dirty[k] === snap[k] && !stuck.has(k)) delete dirty[k];
    dirtySave();
    if (pushed) { rtSend(); bc && bc.postMessage({ t: 'pushed' }); }
    if (stuck.size) { const e = new Error('idb'); e.code = 'idb'; throw e; }      // flush() tries these again by itself
    lset('pt.synced', String(Date.now()));
    return { pushed };
  }

  // ---------- pull ----------
  let pulling = null, pullAgain = false, pullRetry = 0;
  function pull() {
    if (pulling) { pullAgain = true; return pulling; }
    return pulling = doPull().finally(() => {
      pulling = null;
      if (pullAgain) { pullAgain = false; pull().catch(() => { }); }
    });
  }
  // Reading the index is quick whatever the size of the account. Values kept in Google Drive are only noted (pt.pend) and
  // downloaded afterwards, in the background, so opening the portal never waits for them.
  async function doPull() {
    const t = tok(); if (!t || !tracking()) return { changed: 0 };
    const g = gen, first = fresh();   // first: this device has no copy of anything yet
    let changed = 0, more = true, guard = 0;
    const keys = new Set();
    while (more && guard++ < 500) {
      const r = await rpc('amt_pull3', { p_token: t, p_after: cur() });
      if (g !== gen) return { changed: 0 };
      const rows = (r.rows || []).filter(x => !(x.k.startsWith('ls:') && noSync(x.k.slice(3))));
      const pend = jget('pt.pend', {}), now = [], dirtyNow = dirtyAll(), wantB = new Set(healWant().map(h => 'blob|' + h));
      for (const x of rows) {
        delete pend[x.k];                                // a newer state of this key replaces the one that was waiting
        if (x.g && !x.d && (x.o !== DEV || wantB.has(x.k))) {   // a picture this device sent itself but lost is read again too
          if (!dirtyNow[x.k]) pend[x.k] = first ? { g: x.g, s: x.s, n: x.n || 0, a: x.a || '', f: 1 } : { g: x.g, s: x.s, n: x.n || 0, a: x.a || '' }; }
        else if (x.d || x.o === DEV || x.v != null) now.push(x);
      }
      must('pt.pend', pend);                             // not written down (storage full): stop here, the cursor stays in front of these rows
      const bad = new Set();
      changed += await apply(now, keys, bad);
      if (g !== gen) return { changed: 0 };
      const redo = jget('pt.redo', {}), had = Object.keys(redo).length;
      for (const x of rows) bad.has(x.k) ? redo[x.k] = x.s : delete redo[x.k];
      if (bad.size || had) { must('pt.redo', redo); redoSoon(); }
      if (r.last > cur()) setCur(r.last);
      more = !!r.more;
    }
    if (first) { ldel('pt.fresh'); if (Object.keys(dirty).length) flushT = setTimeout(flushNow, 0); }
    lset('pt.synced', String(Date.now()));
    told(keys);
    drain();
    return { changed, keys: [...keys] };
  }
  // Rows this device could not store when they came (database busy, storage full). Before, they were simply skipped, and the
  // next edit here sent the old state back over them. They are read from the account again until they are in.
  let redoT = 0, redoFails = 0, redoing = false;
  function redoSoon() {
    clearTimeout(redoT);
    if (Object.keys(jget('pt.redo', {})).length) redoT = setTimeout(() => doRedo().then(() => { redoFails = 0; redoSoon(); }, e => { redoFails++; console.warn('[amatu] dicoba lagi nanti', e); redoSoon(); }), Math.min(300000, 2000 * 2 ** redoFails));
    else redoFails = 0;
  }
  async function doRedo() {
    const t = tok(), want = jget('pt.redo', {}), ks = Object.keys(want);
    if (redoing || !t || !tracking() || fresh() || !ks.length) return;
    redoing = true;
    try {
      const g = gen, keys = new Set(), bad = new Set(), done = new Set(), found = [];
      let after = Math.min(...ks.map(k => want[k])) - 1, guard = 0;
      while (guard++ < 500) {
        const r = await rpc('amt_pull3', { p_token: t, p_after: after });
        if (g !== gen) return;
        for (const x of r.rows || []) if (want[x.k]) found.push(x);
        if (!r.more || !(r.last > after)) break;
        after = r.last;
      }
      const pend = jget('pt.pend', {}), now = []; let queued = 0;
      for (const x of found) if (x.g && !x.d) { if (!dirtyAll()[x.k]) { pend[x.k] = { g: x.g, s: x.s, n: x.n || 0, a: x.a || '' }; queued++; } } else now.push(x);
      if (queued) must('pt.pend', pend);
      await apply(now, keys, bad);
      if (g !== gen) return;
      for (const k of ks) if (!bad.has(k)) done.add(k);
      const left = jget('pt.redo', {}); for (const k of done) if (left[k] === want[k]) delete left[k];
      must('pt.redo', left);
      told(keys);
      if (queued) drain();
      if (bad.size) { const e = new Error('store'); e.code = 'store'; throw e; }
    } finally { redoing = false; }
  }
  function told(keys) {
    if (!keys.size) return;
    const list = [...keys];
    bc && bc.postMessage({ t: 'pulled', keys: list });
    announce(list);
    reloadCheck(list);
  }

  // ---------- downloading what Google Drive holds, after the index ----------
  let gen = 0, gated = false, draining = null, drainAt = 0, drainFails = 0, dlLimit = 3000000;
  const fresh = () => { const o = owner(); return !!o && lget('pt.fresh') === o; };
  // Not on this device yet: a write here must not reach the cloud as if it replaced the account's real data.
  const pendFirst = k => { const p = jget('pt.pend', null); return !!(p && p[k] && p[k].f); };
  const waiting = k => fresh() || pendFirst(k);
  // History the app only reads on request. It may arrive while the app is in use: no reload for it.
  const later = k => { if (!k.startsWith('idb|')) return false; const p = k.split('|'); try { return /^versions$/i.test(D(p[2])); } catch { return false; } };
  const dbApp = k => {
    if (!k.startsWith('idb|')) return '';
    let n = ''; try { n = D(k.split('|')[1]); } catch { return ''; }
    if (n === 'amatu-sheets') return 'spreadsheet';
    const m = /^amatu-(.+)$/.exec(n); return m ? m[1] : '';
  };
  // Does this app need this waiting row before it can start? (a row adopted by the portal page carries app 'portal', so its database name decides)
  // PDF Gallery opens with its shelf (names, covers, text); the PDFs themselves keep downloading behind it. Waiting for a
  // whole library of files on a new device would keep the app shut for minutes.
  const lazy = (k, r) => (r.a === 'pdfgallery' && /^blobm?\|/.test(k)) || k.startsWith('idb|amatu-pdfgallery|files|');
  const needs = (app, k, r) => r.f && !later(k) && !(app === 'pdfgallery' && lazy(k, r)) && (app === 'portal' ? k === 'ls:amatu.portal' || k === 'ls:amatu.layout' : r.a === app || dbApp(k) === app);
  const blockers = app => { const p = jget('pt.pend', {}); return Object.keys(p).filter(k => needs(app, k, p[k])); };
  const ready = app => !fresh() && !blockers(app).length;
  function downloads() {
    const p = jget('pt.pend', {}), ks = Object.keys(p);
    let left = 0, first = false; for (const k of ks) { left += p[k].n || 0; if (p[k].f) first = true; }
    const max = Math.max(left, +(lget('pt.pendmax') || 0));
    if (!ks.length) ldel('pt.pendmax'); else lset('pt.pendmax', String(max));
    return { n: ks.length, left, max: ks.length ? max : 0, first };
  }
  // Downloads the waiting rows that match, two requests at a time, the smallest first and history last.
  async function fetchPend(match, onStep) {
    const t = tok(), g = gen, busyK = new Set(), tried = new Set();
    let stop = null, unstored = 0;
    const take = () => {
      const p = jget('pt.pend', {});
      const list = Object.keys(p).filter(k => !busyK.has(k) && !tried.has(k) && match(k, p[k])).map(k => ({ k, ...p[k] }));
      list.sort((a, b) => (later(a.k) - later(b.k)) || (a.n - b.n));
      const out = []; let size = 0;
      for (const x of list) {
        if (out.length && (size + x.n > dlLimit || out.length >= 30)) break;
        out.push(x); size += x.n; busyK.add(x.k); tried.add(x.k);
      }
      return out;
    };
    const worker = async () => {
      for (;;) {
        if (stop || g !== gen) return;
        const part = take(); if (!part.length) return;
        try {
          const got = await drive('get', { t, ids: part.map(x => x.g) });
          dlLimit = Math.min(3000000, dlLimit * 2);
          if (g !== gen) return;
          unstored += await keep(part, got.v || {}, g) || 0;
          onStep && onStep();
        } catch (e) {
          if (e && e.timeout) dlLimit = Math.max(200000, dlLimit / 2);   // too slow for this much at once
          stop = stop || e;
          return;
        } finally { part.forEach(x => busyK.delete(x.k)); }
      }
    };
    await Promise.all([worker(), worker()]);
    if (stop) throw stop;
    if (unstored) { const e = new Error('store'); e.code = 'store'; throw e; }   // still waiting, downloaded again later
  }
  async function keep(part, vals, g) {
    const p = jget('pt.pend', {}), tries = jget('pt.miss', {}), loud = [], quiet = [];
    for (const x of part) {
      if (!p[x.k] || p[x.k].g !== x.g) continue;         // replaced meanwhile, the newer one is waiting already
      const v = vals[x.g];
      if (v == null) {                                   // try again later; only a file that stays missing is given up on
        tries[x.k] = (tries[x.k] || 0) + 1;
        if (tries[x.k] > 5) { delete p[x.k]; delete tries[x.k]; console.warn('[amatu] berkas tidak ditemukan', x.k); }
        continue;
      }
      delete tries[x.k];
      (later(x.k) ? quiet : loud).push({ k: x.k, v, s: x.s });
    }
    jset('pt.pend', p); jset('pt.miss', tries);
    const keys = new Set(), bad = new Set();
    await apply(loud, keys, bad); await apply(quiet, null, bad);
    if (g !== gen) return 0;
    const q = jget('pt.pend', {});                       // removed only now: a reload in between repeats the download instead of losing it
    for (const x of part) if (q[x.k] && q[x.k].g === x.g && (loud.some(r => r.k === x.k) || quiet.some(r => r.k === x.k)) && !bad.has(x.k)) delete q[x.k];
    jset('pt.pend', q);
    told(keys);
    return bad.size;
  }
  // Background download. Several tabs share one lease, so only one of them does it (a frozen tab's lease simply runs out).
  const wanted = () => { const w = +(lget('pt.want') || 0); return !!w && Date.now() - w < 15000; };   // someone is waiting for an app: all the line is theirs
  function drain() {
    if (draining || !tok() || !tracking() || Date.now() < drainAt) return draining;
    if (!Object.keys(jget('pt.pend', {})).length) { ldel('pt.pendmax'); return null; }
    const l = jget('pt.drainer', null), me = DEV + ':' + TAB_ID;
    if (l && l.id !== me && Date.now() - l.at < 20000) { clearTimeout(drainT); drainT = setTimeout(drain, 21000); return null; }
    const lease = () => jset('pt.drainer', { id: me, at: Date.now() });
    lease(); const li = setInterval(lease, 5000);
    draining = fetchPend(() => !wanted()).then(() => { drainFails = 0; }, e => {
      drainFails++; drainAt = Date.now() + Math.min(e && e.code === 'store' ? 600000 : 60000, 2000 * 2 ** (drainFails - 1));
      console.warn('[amatu] unduh', e);
    }).finally(() => {
      clearInterval(li); ldel('pt.drainer'); draining = null;
      if (tok() && Object.keys(jget('pt.pend', {})).length) { clearTimeout(drainT); drainT = setTimeout(drain, Math.max(4000, drainAt - Date.now())); }
    });
    return draining;
  }
  let drainT = 0;
  const TAB_ID = Math.random().toString(36).slice(2, 10);
  // Everything an app needs before it may start, in front of the rest. onStep({left, total}) reports the bytes.
  async function prepare(app, onStep) {
    const g = gen, beat = () => lset('pt.want', String(Date.now()));
    beat(); const bt = setInterval(beat, 4000);
    try {
      if (fresh()) await pull();
      if (g !== gen) return;
      if (fresh()) await pull();                         // joined a read that started before a retry
      const size = () => { const p = jget('pt.pend', {}); return blockers(app).reduce((a, k) => a + (p[k].n || 0), 0); };
      const total = size();
      onStep && onStep({ left: total, total });
      await fetchPend((k, r) => needs(app, k, r), () => onStep && onStep({ left: size(), total }));
      if (g === gen && !ready(app)) { const e = new Error('net'); e.code = 'net'; throw e; }
    } finally { clearInterval(bt); ldel('pt.want'); }
  }
  async function apply(rows, keys, bad = new Set()) {     // bad: keys that could not be stored here now
    let n = 0;
    rows = await unblob(rows);
    const schemas = jget('pt.schemas', {}), byDb = {}, dirtyNow = dirtyAll();
    const lsAll = !!dirtyNow.lsall;
    for (const r of rows) {
      if (r.o === DEV && !r.fill) continue;              // written by this device (unless this device lost it: fill)
      if (r.k.startsWith('ls:')) {
        if (lsAll || dirtyNow[r.k]) continue;
        const k = r.k.slice(3), before = lget(k);
        if (r.d) { if (before != null) { ldel(k); n++; keys && keys.add(r.k); } }
        else if (before !== r.v) { if (lset(k, r.v)) { n++; keys && keys.add(r.k); } else { bad.add(r.k); notice('full', 'Penyimpanan browser di perangkat ini penuh. Sebagian data dari akun belum bisa dimuat. Hapus file yang tidak terpakai.'); } }
      } else if (r.k.startsWith('idbschema|')) {
        const name = D(r.k.slice(10));
        try { if (r.d) delete schemas[name]; else schemas[name] = JSON.parse(r.v); } catch (e) { console.warn('[amatu] susunan rusak', r.k, e); }
      } else if (r.k.startsWith('idb|')) {
        const p = r.k.split('|');
        if (dirtyNow[r.k] || dirtyNow['idbs|' + p[1] + '|' + p[2]]) continue;
        try { (byDb[D(p[1])] = byDb[D(p[1])] || []).push({ st: D(p[2]), key: dec(JSON.parse(p.slice(3).join('|'))), r }); }
        catch (e) { console.warn('[amatu] kunci rusak', r.k, e); }   // one bad row must not hold up the others
      }
    }
    if (rows.length) must('pt.schemas', schemas);
    for (const name in byDb) {
      const db = await ensureDb(name, schemas[name]).catch(() => null);
      if (!db) { for (const x of byDb[name]) if (!x.r.d) bad.add(x.r.k); continue; }
      try {
        const sts = [...new Set(byDb[name].map(x => x.st))].filter(s => db.objectStoreNames.contains(s));
        if (!sts.length) continue;
        const write = list => new Promise((res, rej) => {
          const tx = db.transaction(sts, 'readwrite');
          for (const x of list) {
            const s = tx.objectStore(x.st);
            try {
              if (x.r.d) IDB.del.call(s, x.key);
              else { const v = dec(JSON.parse(x.r.v)); s.keyPath != null ? IDB.put.call(s, v) : IDB.put.call(s, v, x.key); }
            } catch (e) { console.warn('[amatu] baris rusak', x.r.k, e); }
          }
          tx.oncomplete = () => { n += list.length; keys && keys.add('db:' + name); res(); }; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
        });
        const list = byDb[name].filter(x => sts.includes(x.st));
        try { await write(list); }
        catch (e) {                                        // one by one: a record that does not fit must not keep the others out
          console.warn('[amatu] apply', name, e);
          for (const x of list) try { await write([x]); } catch (e2) {
            bad.add(x.r.k);
            if (e2 && e2.name === 'QuotaExceededError') notice('full', 'Penyimpanan browser di perangkat ini penuh. Sebagian data dari akun belum bisa dimuat. Hapus file yang tidak terpakai.');
          }
        }
      } catch (e) { console.warn('[amatu] apply', name, e); for (const x of byDb[name]) bad.add(x.r.k); }
      finally { db.close(); }
    }
    return n;
  }
  async function ensureDb(name, sc) {
    const exists = await hasDb(name);
    if (!exists && !sc) return null;
    const create = (db) => {
      for (const s of (sc && sc.st) || []) {
        let os;
        if (!db.objectStoreNames.contains(s.n)) os = db.createObjectStore(s.n, { keyPath: s.kp, autoIncrement: s.ai });
        else continue;
        for (const i of s.ix || []) os.createIndex(i.n, i.kp, { unique: i.u, multiEntry: i.m });
      }
    };
    if (!exists) return openDb(name, sc.v || 1, create).catch(() => null);
    let db = await openDb(name).catch(() => null);
    if (!db || !sc) return db;
    const missing = sc.st.some(s => !db.objectStoreNames.contains(s.n));
    if (missing && sc.v > db.version) { db.close(); db = await openDb(name, sc.v, create).catch(() => null); }
    return db;
  }

  // ---------- filling holes: account records missing on this device ----------
  // The cursor (pt.cur) says how far this device has read the account, not what it still holds: a record can be gone
  // here while the cursor is past it (a wipe with the old device id, a download given up after 5 tries, storage the
  // browser cleared). This pass reads the account index up to the cursor and takes only what is missing here. It never
  // overwrites a record this device has, never deletes, and leaves alone what this device changed and has not sent.
  async function present(keys) {          // which of these row keys this device holds now
    const have = new Set(), byStore = {}, blobs = [], schemas = jget('pt.schemas', {});
    for (const k of keys) {
      if (k.startsWith('ls:')) { if (lget(k.slice(3)) != null) have.add(k); }
      else if (k.startsWith('idbschema|')) { let n = null; try { n = D(k.slice(10)); } catch { } if (n == null || schemas[n]) have.add(k); }
      else if (k.startsWith('blob|') || k.startsWith('blobm|')) blobs.push(k);
      else if (k.startsWith('idb|')) { const p = k.split('|'), sk = p[1] + '|' + p[2]; (byStore[sk] = byStore[sk] || []).push(k); }
      else have.add(k);                                  // a kind this pass does not know: leave it alone
    }
    const bk = k => k[4] === 'm' ? 'm:' + k.slice(6) : k.slice(5);
    if (blobs.length) { const got = await bhas(blobs.map(bk)); for (const k of blobs) if (got.has(bk(k))) have.add(k); }
    for (const sk in byStore) {
      let dbn, stn; try { [dbn, stn] = sk.split('|').map(D); } catch { byStore[sk].forEach(k => have.add(k)); continue; }
      let here = true; try { here = await hasDb(dbn); } catch { byStore[sk].forEach(k => have.add(k)); continue; }
      if (!here) continue;                               // the whole database is gone: all of it is missing
      const db = await openDb(dbn).catch(() => null);
      if (!db) { byStore[sk].forEach(k => have.add(k)); continue; }   // cannot look: touch nothing
      try {
        if (!db.objectStoreNames.contains(stn)) continue;
        const ks = await reqP(db.transaction(stn, 'readonly').objectStore(stn).getAllKeys());
        const local = new Set(ks.map(key => idbK(dbn, stn, key)));
        for (const k of byStore[sk]) if (local.has(k)) have.add(k);
      } catch { byStore[sk].forEach(k => have.add(k)); }
      finally { db.close(); }
    }
    return have;
  }
  let filling = null;
  function fill() { return filling || (filling = doFill().finally(() => { filling = null; })); }
  async function doFill() {
    const t = tok(); if (!t || !tracking() || fresh()) return { filled: 0 };
    const to = +(lget('pt.fill') || 0); if (!to) return { filled: 0 };
    lset('pt.fillAt', String(Date.now()));
    const g = gen, found = [];
    let after = 0, guard = 0;
    while (guard++ < 500) {                              // 1. the account's live rows up to the cursor
      const r = await rpc('amt_pull3', { p_token: t, p_after: after });
      if (g !== gen) return { filled: 0 };
      for (const x of r.rows || []) if (x.s <= to && !x.d && !(x.k.startsWith('ls:') && noSync(x.k.slice(3)))) found.push(x);
      if (!r.more || !(r.last > after) || r.last >= to) break;
      after = r.last;
    }
    const have = await present(found.map(x => x.k));    // 2. the ones this device does not hold
    const dirtyNow = dirtyAll(), pend = jget('pt.pend', {}), now = [];
    let queued = 0;
    for (const x of found) {
      if (have.has(x.k) || pend[x.k] || dirtyNow[x.k]) continue;
      if (x.k.startsWith('ls:') && dirtyNow.lsall) continue;
      if (x.k.startsWith('idb|')) { const p = x.k.split('|'); if (dirtyNow['idbs|' + p[1] + '|' + p[2]] || dirtyNow['idbdb|' + p[1]]) continue; }
      if (x.g) { pend[x.k] = { g: x.g, s: x.s, n: x.n || 0, a: x.a || '' }; queued++; }   // kept in Drive: downloaded like any other
      else if (x.v != null) now.push(Object.assign({}, x, { fill: true }));
    }
    if (g !== gen) return { filled: 0 };
    if (queued) jset('pt.pend', pend);
    now.sort((a, b) => (a.k.startsWith('blob') ? 0 : a.k.startsWith('idbschema|') ? 1 : 2) - (b.k.startsWith('blob') ? 0 : b.k.startsWith('idbschema|') ? 1 : 2));
    const keys = new Set();
    const filled = await apply(now, keys);               // 3. put them back (pictures and layouts first)
    if (g !== gen) return { filled: 0 };
    if (+(lget('pt.fill') || 0) === to) ldel('pt.fill');
    if (filled || queued) console.info('[amatu] data yang hilang dari perangkat ini dipulihkan dari akun', { filled, queued });
    told(keys);
    if (queued) drain();
    return { filled, queued };
  }
  // Look for holes up to where this device has read the account (and download them). Used by the apps when a record they
  // know of is not here (Amatu Docs: a document whose body is missing), once on this version, and once a day.
  async function repair() {
    if (!tok() || !tracking() || fresh()) return pull();
    if (pulling) await pulling.catch(() => { });
    const c = cur(); if (c > +(lget('pt.fill') || 0)) lset('pt.fill', String(c));
    const r = await fill();
    await pull().catch(() => { });
    return r;
  }
  async function holesSoon() {      // a database the account has for this device is not here any more
    if (!tracking() || fresh()) return;
    const schemas = jget('pt.schemas', {}), names = await dbNames();
    const gone = Object.keys(schemas).some(n => !/^pt-/.test(n) && !names.includes(n));
    const daily = Date.now() - +(lget('pt.fillAt') || 0) > 86400000;
    if (gone || daily || lget('pt.ownv') !== '2') { lset('pt.ownv', '2'); repair().catch(e => console.warn('[amatu] pemulihan', e)); }
  }

  // ---------- account switching ----------
  async function wipe() {
    gen++;
    for (const k of lsKeys()) if (!local(k)) ldel(k);
    for (const k of ['pt.cur', 'pt.schemas', 'pt.big', 'pt.synced', 'pt.miss', 'pt.pend', 'pt.pendmax', 'pt.fresh', 'pt.want', 'pt.drainer', 'pt.hold', 'pt.redo', 'pt.fill', 'pt.fillAt', ...dirtyFiles()]) ldel(k);
    dirty = {}; dseq = 0;
    renewDev();
    if (bdbP) { try { (await bdbP).close(); } catch { } bdbP = null; }
    await new Promise(res => { const r = IDB.drop.call(indexedDB, BDB); r.onsuccess = r.onerror = res; r.onblocked = () => setTimeout(res, 3000); });
    for (const name of await dbNames()) {
      await new Promise(res => { const r = IDB.drop.call(indexedDB, name); r.onsuccess = r.onerror = res; r.onblocked = () => setTimeout(res, 3000); });
    }
  }
  async function hasLocalData() { return lsKeys().some(k => !local(k)) || (await syncDbNames()).length > 0; }
  async function adopt() {      // first sign-in on a device that already holds unowned app data
    for (const k of lsKeys()) if (!noSync(k)) mark('ls:' + k);
    for (const name of await syncDbNames()) {
      const db = await openDb(name).catch(() => null);
      if (!db) continue;
      mark('idbschema|' + E(name));
      for (const st of db.objectStoreNames) mark('idbs|' + E(name) + '|' + E(st));
      db.close();
    }
  }
  // Called by the portal after the PIN is verified. Returns as soon as the portal can be shown: everything else carries on
  // in the background. A device that has nothing yet waits a moment for the index, so the account's own layout comes up
  // at once on a normal connection, but never longer than that.
  async function enter(u, onStep) {
    const prev = owner(), first = prev !== u;
    jset('pt.unlock', { u, at: Date.now() });
    if (first) {
      // data left by apps opened without signing in (direct access) is this device's only, never the account's
      if (prev || lget('pt.guest') || !(await hasLocalData())) { onStep && onStep('Menyiapkan perangkat'); await wipe(); lset('pt.owner', u); setCur(0); }
      else { lset('pt.owner', u); setCur(0); await adopt(); }
      lset('pt.fresh', u);
    }
    ldel('pt.guest');
    onStep && onStep('Memuat data akun');
    flush().catch(e => console.warn('[amatu] flush', e));
    const read = pull();
    rtStart();
    const done = read.then(() => prepare('portal')).catch(e => {
      console.warn('[amatu] pull', e);
      if (e && e.code === 'auth') listeners.forEach(f => { try { f('auth'); } catch { } });
    });
    if (first) await Promise.race([done, new Promise(res => setTimeout(res, 2500))]);
  }
  // What signing out would delete for good although the account does not have it: changes the self-syncing apps have not sent,
  // records too big for the cloud, and Resume's voice memos and Timestamp's photos (kept on the device on purpose). → app names
  async function unsent() {
    const out = new Set(), names = { planner: 'Planner', calc: 'Kalkulator', english: 'English Course', mandarin: 'Mandarin', notes: 'Notes' };
    for (const k of lsKeys()) {
      const m = /^(planner|calc|english|mandarin|notes)\.u\..+\.queue$/.exec(k);
      try { if (m && JSON.parse(lget(k)).length) out.add(names[m[1]]); else if (/^sakumac\.u\..+\.syncq$/.test(k)) { const b = (JSON.parse(lget(k)) || {}).box; if (b && (b.length || Object.keys(b).length)) out.add('Saku'); } } catch { }
    }
    for (const k of Object.keys(jget('pt.big', {}))) { const p = k.split('|'); out.add(p[1] ? 'file besar di ' + D(p[1]).replace(/^amatu-/, '') : k); }
    const look = async (db, f) => { try { if (await hasDb(db)) { const d = await openDb(db); try { for (const st of d.objectStoreNames) f(st, await storeRows(d, st)); } finally { d.close(); } } } catch { } };
    await look('pt-notes', (st, rs) => { if (rs.some(r => r.value && Array.isArray(r.value.queue) && r.value.queue.length)) out.add('Notes'); });
    await look('pt-resume', (st, rs) => { if (rs.length) out.add('rekaman suara Resume'); });
    await look('pt-pdfgallery', (st, rs) => { if (rs.length) out.add('PDF di atas 50 MB di PDF Gallery'); });
    await look('pt-timestamp', (st, rs) => { if (rs.length) out.add('foto dan video Timestamp'); });
    return [...out];
  }
  const pending = () => Object.keys(dirtyAll()).length;
  async function leave(opts) {       // sign out: push what is left, then clear this device
    const t = tok();
    dirtyTake(0);
    if (!(opts && opts.force)) await flush();
    if (t) await rpc('amt_logout', { p_token: t }).catch(() => { });
    rtStop();
    await wipe();
    for (const k of ['pt.sess', 'pt.owner', 'pt.unlock', 'pt.prev']) ldel(k);
  }
  function lock() { ldel('pt.unlock'); }

  // ---------- realtime (Supabase broadcast over Phoenix websocket) ----------
  let ws = null, wsTopic = '', wsRef = 0, hb = 0, wsRetry = 0, wsStop = false, wsJoined = false, wsSeen = 0, wsOwed = false, wsT = 0;
  const listeners = [];
  function rtStart() {
    wsStop = false;
    livePoll();
    const s = sess(); if (!s || !s.c || ws) return;
    wsTopic = 'realtime:amt-' + s.c; wsJoined = false;
    let sock;
    try { sock = ws = new WebSocket(SB_URL.replace('https', 'wss') + '/realtime/v1/websocket?apikey=' + SB_KEY + '&vsn=1.0.0'); } catch { ws = null; return; }
    sock.onopen = () => {
      wsRetry = 0; wsSeen = Date.now();
      wsSend({ topic: wsTopic, event: 'phx_join', payload: { config: { broadcast: { self: false, ack: false }, presence: { key: '' }, private: false } } });
      clearInterval(hb); hb = setInterval(() => wsSend({ topic: 'phoenix', event: 'heartbeat', payload: {} }), 25000);
    };
    sock.onmessage = e => {
      wsSeen = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.event === 'phx_reply' && m.topic === wsTopic && m.payload && m.payload.status === 'ok' && !wsJoined) { wsJoined = true; if (wsOwed) rtSend(); }
      if (m.event === 'phx_close' || m.event === 'phx_error') { if (m.topic === wsTopic) { try { sock.close(); } catch { } } }
      if (m.event === 'broadcast' && m.payload && m.payload.event === 'sync' && m.payload.payload && m.payload.payload.dev !== DEV) remote();
    };
    sock.onclose = () => {
      if (sock !== ws) return;
      clearInterval(hb); ws = null; wsJoined = false;
      if (!wsStop) { clearTimeout(wsT); wsT = setTimeout(rtStart, Math.min(30000, 2000 * ++wsRetry)); }
    };
    sock.onerror = () => { try { sock.close(); } catch { } };
  }
  function rtStop() { wsStop = true; clearInterval(hb); clearTimeout(wsT); clearTimeout(pollT); pollT = 0; const s = ws; ws = null; wsJoined = false; try { s && s.close(); } catch { } }
  function wsSend(m) { if (ws && ws.readyState === 1) { m.ref = String(++wsRef); ws.send(JSON.stringify(m)); } }
  function rtSend() {
    if (!wsJoined) { wsOwed = true; return; }
    wsOwed = false;
    wsSend({ topic: wsTopic, event: 'broadcast', payload: { type: 'broadcast', event: 'sync', payload: { dev: DEV } } });
  }
  function remote() {
    pull().catch(() => { });
    listeners.forEach(f => { try { f('remote'); } catch { } });
  }
  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('amatu') : null;
  if (bc) bc.onmessage = e => {
    if (e.data && e.data.t === 'pulled' && e.data.keys) { healCheck(e.data.keys); reloadCheck(e.data.keys); }   // another tab of this browser read it first
    listeners.forEach(f => { try { f('tab', e.data); } catch { } });
  };

  // ---------- staying up to date without a message: phones drop the websocket when asleep ----------
  let pollT = 0, wakeAt = 0;
  async function check() {
    const t = tok(); if (!t || !tracking()) return;
    dirtyTake(15000);
    if (Object.keys(dirty).length && !flushing && !flushFails) flushNow();
    const st = await rpc('amt_status', { p_token: t });
    if (st && st.head > cur()) await pull();
    else drain();
  }
  function livePoll() {
    clearTimeout(pollT);
    if (wsStop) return;
    const ms = document.hidden ? 60000 : wsJoined ? 15000 : 4000;
    pollT = setTimeout(() => { check().catch(() => { }).finally(livePoll); }, ms);
  }
  function wake() {   // back from another tab or from sleep, or online again
    if (!tok() || wsStop) return;
    const now = Date.now(); if (now - wakeAt < 800) return; wakeAt = now;
    if (ws && now - wsSeen > 35000) { const s = ws; ws = null; wsJoined = false; clearInterval(hb); try { s.close(); } catch { } }
    if (!ws) { clearTimeout(wsT); rtStart(); }
    flushFails = 0; flushNow();
    check().catch(() => { });
    checkVersion();
    healCheck();
  }
  addEventListener('online', wake);
  addEventListener('focus', wake);
  addEventListener('pageshow', wake);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); else livePoll(); });
  addEventListener('pagehide', () => { dirtySave(); if (Object.keys(dirty).length) flush().catch(() => { }); });

  // ---------- showing changes from another device in the open page ----------
  // Apps read their data once at start, so a change has to reach them: storage events for the apps that listen, otherwise
  // the page reloads itself as soon as nothing is lost by it. Only for data this page really uses.
  // QUIET: apps that update themselves (own server sync, Playlist, Games) or tools where a reload would stop running work.
  // ASK: audio apps, a reload would cut the sound.
  // Collage, PDF, Amatu Cut, Scan, ToText and Fingerprint left QUIET 2026-12-03: they read their data once and never
  // showed another device's work (and Collage wrote its old copy back over it). busy() now also waits for running work.
  // docs: merges a change from another device into the open document itself (no reload — that threw you back to page 1)
  const QUIET = /^(saku|notes|planner|calc|english|mandarin|playlist|games|btcusdt|xauusd|scalping|exness|tradingview|ajaib|translator|paparan|prime|drone|msproject|maps|downloader|background|enhance|shortlink|docs|resume|qrcam|color|count|timestamp|browser|pdfgallery)$/;
  const ASK = /^(guitars|piano)$/;
  function announce(keys) {
    for (const k of keys) if (k.startsWith('ls:')) {
      const key = k.slice(3);
      try { dispatchEvent(new StorageEvent('storage', { key, newValue: lget(key), url: location.href, storageArea: LS })); } catch { }
    }
    try { dispatchEvent(new CustomEvent('amatu:change', { detail: { keys } })); } catch { }
    try { document.dispatchEvent(new CustomEvent('amatu:change', { detail: { keys } })); } catch { }   // some apps listen on document
  }
  let lastInput = 0, lastType = 0, wantReload = false, reloadT = 0, askedAt = 0;
  if (!isPortal) {
    ['pointerdown', 'pointerup', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true }));
    ['input', 'change'].forEach(ev => addEventListener(ev, () => { lastInput = lastType = Date.now(); }, { passive: true, capture: true }));
  }
  const usesKey = k => k.startsWith('ls:') ? readLs.has(k.slice(3)) : k.startsWith('db:') && openedDb.has(k.slice(3));
  function reloadCheck(keys) {
    if (isPortal || QUIET.test(APP) || (window.AMATU && window.AMATU.guest && window.AMATU.guest())) return;
    if (!keys.some(usesKey)) return;
    if (ASK.test(APP)) return banner();
    wantReload = true;
    reloadSoon();
  }
  // Work an app does without the user touching it (export, OCR, AI, upload, recording): a reload would cut it off.
  let netBusy = 0, workAt = 0;
  const recorders = [];
  if (!isPortal) {
    if (nativeFetch) window.fetch = function (input) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      if (String(url).startsWith(SB_URL)) return nativeFetch.apply(this, arguments);
      netBusy++;
      const done = () => { netBusy--; workAt = Date.now(); };
      const p = nativeFetch.apply(this, arguments); p.then(done, done); return p;
    };
    if (NativeWorker) {
      const W = function (...a) {
        const w = new NativeWorker(...a), pm = w.postMessage;
        w.addEventListener('message', () => { workAt = Date.now(); });
        w.postMessage = function () { workAt = Date.now(); return pm.apply(w, arguments); };
        return w;
      };
      W.prototype = NativeWorker.prototype;
      window.Worker = W;
    }
    if (window.MediaRecorder) {
      const NR = window.MediaRecorder, R = function (...a) { const r = new NR(...a); recorders.push(r); return r; };
      R.prototype = NR.prototype; R.isTypeSupported = NR.isTypeSupported.bind(NR);
      window.MediaRecorder = R;
    }
  }
  function busy() {   // is there anything a reload would destroy right now?
    const now = Date.now();
    if (netBusy > 0 || now - workAt < 4000 || recorders.some(r => r.state === 'recording')) return true;
    if ((typeof pinBox !== 'undefined' && pinBox) || document.querySelector('dialog[open],[aria-modal="true"]') || document.fullscreenElement) return true;
    if ([...document.querySelectorAll('audio,video')].some(m => !m.paused && !m.ended)) return true;
    if (lastType > lastWrite) return true;                        // typed something the app has not stored yet
    return now - Math.max(lastInput, lastWrite) < (document.hidden ? 1500 : 5000);   // still working, or the app is saving
  }
  function reloadSoon() {
    clearTimeout(reloadT);
    if (!wantReload) return;
    if (busy() || flushing || Object.keys(dirty).length) {
      const since = askedAt || (askedAt = Date.now());
      if (Date.now() - since > 30000) banner();
      reloadT = setTimeout(reloadSoon, 1000);
      return;
    }
    let log = []; try { log = JSON.parse(sessionStorage.getItem('pt.reloads') || '[]').filter(t => Date.now() - t < 300000); } catch { }
    if (log.length >= 12) { wantReload = false; return banner(); }   // two devices rewriting each other: never loop
    const wait = log.length ? log[log.length - 1] + 6000 - Date.now() : 0;
    if (wait > 0) { reloadT = setTimeout(reloadSoon, wait); return; }
    log.push(Date.now());
    try {
      sessionStorage.setItem('pt.reloads', JSON.stringify(log));
      sessionStorage.setItem('pt.scroll', JSON.stringify({ p: location.pathname, x: scrollX, y: scrollY }));
    } catch { }
    unloading = true;
    addEventListener('pageshow', e => { if (e.persisted) unloading = false; }, { once: true });
    setTimeout(() => { unloading = false; }, 4000);   // still here: the reload was cancelled (a "leave page?" prompt)
    location.reload();
  }
  if (!isPortal) addEventListener('load', () => {
    let v = null; try { v = JSON.parse(sessionStorage.getItem('pt.scroll')); sessionStorage.removeItem('pt.scroll'); } catch { }
    if (v && v.p === location.pathname) requestAnimationFrame(() => scrollTo(v.x, v.y));
  });
  // An open tab keeps running the old sync code for days on a phone: move to a new version of this file by itself.
  let verAt = Date.now();
  function checkVersion() {
    if (isPortal || QUIET.test(APP) || Date.now() - verAt < 600000) return;
    verAt = Date.now();
    fetch('/amatu.js?_=' + verAt, { cache: 'no-store' }).then(r => r.text()).then(t => {
      const m = /const VER = '([^']+)'/.exec(t);
      if (m && m[1] !== VER) { wantReload = true; reloadSoon(); }
    }).catch(() => { });
  }

  // ---------- app pages: guard, home button, update banner ----------
  function goPortal() {
    const next = location.pathname + location.search + location.hash;
    location.replace(PORTAL + '?next=' + encodeURIComponent(next));
  }
  function appGuard() {
    if (!unlocked()) {
      document.documentElement.style.visibility = 'hidden';
      vt.remove();   // nothing was shown yet: no cross-fade from an empty page
      goPortal();
      return;
    }
    // This app's data has not reached this device yet (first sign-in): the portal fetches it first, the app must not
    // start empty. Its scripts have not run, stop() keeps them from running at all.
    if (!ready(APP)) {
      gated = true;
      document.documentElement.style.visibility = 'hidden';
      vt.remove();
      try { window.stop(); } catch { }
      goPortal();
      return;
    }
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, touch, { passive: true, capture: true }));
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { dirtySave(); flush().catch(() => { }); }
      else softLock();
    });
    setInterval(softLock, 30000);
    // Another device may have changed this account since this device last synced: apply (the page follows if it uses it).
    const s = sess();
    rpc('amt_status', { p_token: s.t }).then(async st => {
      if (st && st.head > cur()) await pull(); else drain();
      flush().catch(() => { });
    }).catch(e => { if (e.code === 'auth' || e.code === 'pin') { lock(); goPortal(); } });
    rtStart();
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', homeButton); else homeButton();
    fitInit();
  }
  // Idle lock over the running app instead of a reload: music, live data and open work keep going behind the PIN.
  let pinBox = null;
  function softLock() {
    if (pinBox) { if (unlocked()) unlockBox(); return; }
    if (unlocked() || document.visibilityState !== 'visible') return;
    const s = sess();
    if (!s || owner() !== s.u || lget('pt.haspin') !== s.u) return goPortal();   // signed out, other account, no PIN yet
    let pin = '', busy = false;
    const box = pinBox = document.createElement('div');
    box.id = 'amatu-pin';
    box.innerHTML = `<style>#amatu-pin{position:fixed;inset:0;z-index:2147483646;background:#0b0d12;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:500 15px/1.3 -apple-system,system-ui,sans-serif;touch-action:manipulation;user-select:none;-webkit-user-select:none}
      #amatu-pin .d{display:flex;gap:16px;height:14px}#amatu-pin .d i{width:13px;height:13px;border-radius:50%;border:1.5px solid #fff}#amatu-pin .d i.on{background:#fff}
      #amatu-pin .e{min-height:19px;font-size:13px;color:#ff8a80;text-align:center}
      #amatu-pin .p{display:grid;grid-template-columns:repeat(3,72px);gap:14px}
      #amatu-pin button{width:72px;height:72px;border:0;border-radius:50%;background:rgba(255,255,255,.14);color:#fff;font:400 28px -apple-system,system-ui,sans-serif;cursor:pointer}
      #amatu-pin button:active{background:rgba(255,255,255,.34)}#amatu-pin button.t{background:none;font-size:14px}</style>
      <div>Masukkan Kode Sandi</div><div class="d"><i></i><i></i><i></i><i></i></div><div class="e"></div>
      <div class="p">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-n="${n}">${n}</button>`).join('')}<button class="t" data-a="portal">Portal</button><button data-n="0">0</button><button class="t" data-a="del">Hapus</button></div>`;
    const err = box.querySelector('.e'), dots = [...box.querySelectorAll('.d i')];
    const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < pin.length));
    async function check() {
      busy = true;
      try {
        const r = await rpc('amt_pin', { p_token: s.t, p_pin: pin });
        if (r.locked) { ldel('pt.sess'); return goPortal(); }
        if (!r.ok) { err.textContent = 'Kode sandi salah. Sisa ' + r.left + ' percobaan.'; navigator.vibrate && navigator.vibrate([30, 40, 30]); return; }
        jset('pt.unlock', { u: s.u, at: Date.now() });
        unlockBox();
      } catch (e) {
        if (e.code === 'auth') return goPortal();
        err.textContent = 'Tidak bisa memeriksa kode sandi. Periksa koneksi.';
      } finally { busy = false; pin = ''; paint(); }
    }
    const press = n => { if (busy || pin.length >= 4) return; err.textContent = ''; pin += n; paint(); if (pin.length === 4) setTimeout(check, 120); };
    const del = () => { if (!busy) { pin = pin.slice(0, -1); paint(); } };
    box.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.n) press(b.dataset.n); else if (b.dataset.a === 'del') del(); else goPortal();
    };
    box.keys = e => {   // nothing reaches the app behind the lock
      if (e.metaKey || e.ctrlKey) return;
      e.stopImmediatePropagation(); e.preventDefault();
      if (/^[0-9]$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') del();
    };
    addEventListener('keydown', box.keys, true);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    document.documentElement.appendChild(box);
  }
  function unlockBox() {
    if (!pinBox) return;
    removeEventListener('keydown', pinBox.keys, true);
    pinBox.remove(); pinBox = null; lastTouch = 0;
  }
  function homeButton() {
    const css = document.createElement('style');
    css.textContent = `#amatu-home{position:fixed;left:0;z-index:2147483600;width:22px;height:52px;border-radius:0 14px 14px 0;
      background:rgba(20,22,30,.55);backdrop-filter:blur(14px) saturate(160%);-webkit-backdrop-filter:blur(14px) saturate(160%);
      border:1px solid rgba(255,255,255,.22);border-left:0;display:flex;align-items:center;justify-content:center;cursor:pointer;
      touch-action:none;opacity:.55;transition:opacity .2s,width .2s;box-shadow:0 4px 18px rgba(0,0,0,.25)}
      #amatu-home:hover{opacity:1;width:30px}#amatu-home svg{width:14px;height:14px;color:#fff}
      #amatu-bar{position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483601;font:500 13px/1.3 -apple-system,system-ui,sans-serif;
      background:rgba(20,22,30,.82);color:#fff;padding:9px 10px 9px 14px;border-radius:12px;display:flex;gap:10px;align-items:center;
      backdrop-filter:blur(14px);box-shadow:0 8px 30px rgba(0,0,0,.3)}#amatu-bar button{font:inherit;border:0;border-radius:8px;padding:5px 10px;
      background:#fff;color:#111;cursor:pointer}#amatu-bar button+button{background:transparent;color:#fff}`;
    document.head.appendChild(css);
    const b = document.createElement('div');
    b.id = 'amatu-home'; b.title = 'Portal AMATU';
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
    const key = 'pt.homey', y0 = +(lget(key) || 50);
    b.style.top = 'calc(' + y0 + '% - 26px)';
    let sy = 0, moved = false, startTop = 0;
    b.addEventListener('pointerdown', e => { sy = e.clientY; moved = false; startTop = b.getBoundingClientRect().top; b.setPointerCapture(e.pointerId); });
    b.addEventListener('pointermove', e => {
      if (!b.hasPointerCapture(e.pointerId)) return;
      if (Math.abs(e.clientY - sy) > 5) moved = true;
      if (moved) b.style.top = Math.max(4, Math.min(innerHeight - 56, startTop + e.clientY - sy)) + 'px';
    });
    b.addEventListener('pointerup', e => {
      b.releasePointerCapture(e.pointerId);
      if (moved) { lset(key, String(Math.round((b.getBoundingClientRect().top + 26) / innerHeight * 100))); return; }
      jset('pt.dirty', dirty);
      flush().catch(() => { }).finally(() => {
        // opened by the portal in its own tab: close it, the portal tab is still there
        let o = null;
        try { o = window.opener && !window.opener.closed && window.opener.location.pathname === PORTAL ? window.opener : null; } catch { }
        if (o) { try { o.focus(); } catch { } window.close(); if (window.closed) return; }
        location.href = PORTAL;
      });
    });
    document.body.appendChild(b);
  }
  function banner() {
    if (document.getElementById('amatu-bar')) return;
    const d = document.createElement('div');
    d.id = 'amatu-bar';
    d.innerHTML = '<span>Ada perubahan dari perangkat lain</span><button>Muat ulang</button><button>Nanti</button>';
    const [ok, no] = d.querySelectorAll('button');
    ok.onclick = async () => { ok.disabled = true; wantReload = false; await flush().catch(() => { }); await pull().catch(() => { }); location.reload(); };
    no.onclick = () => { wantReload = false; clearTimeout(reloadT); d.remove(); };
    document.body.appendChild(d);
  }

  // ---------- fit to screen: the whole app visible at browser zoom 100%, desktop and phone ----------
  // A page bigger than the window first gets the full width (centered max-width columns are released),
  // then is scaled down with CSS zoom just enough to fit, per view, like zooming the browser out.
  // Viewport units are rewritten to calc(x / var(--amz)) so 100vh stays the window height under zoom.
  // A page that would need less than ZMIN keeps its normal scroll. On narrow screens toolbars that run
  // past the right edge become horizontal scrollers. ?nofit turns it off.
  // Safe area: on iPhone / iPad (above all when the portal runs as a Home Screen app with a see-through status bar,
  // and with viewport-fit=cover) the status bar, notch / Dynamic Island and home indicator cover the page edges.
  // When app content sits under one of them, that side is kept clear: a page that doesn't scroll gets a frame
  // (body fixed inside the safe area, viewport units shrunk to it), a scrolling page gets html padding.
  function fitInit() {
    if (/[?&]nofit\b/.test(location.search)) return;
    const R = document.documentElement, VU = /(-?(?:\d+\.?\d*|\.\d+))((?:d|s|l)?v(?:h|w|min|max))\b/g;
    const done = new WeakSet();
    let z = 1, longH = -1, t = 0, mo = null, slk = false;
    let ins = null, need = { t: 0, r: 0, b: 0, l: 0 }, skip = {}, mode = '', clip0 = null;   // mode '' | 'box' | 'flow'
    const zmin = () => innerWidth < 760 ? 0.84 : innerWidth >= 1800 ? 0.55 : 0.6;
    const se = () => document.scrollingElement || R;
    function setZ(v) { z = v; R.style.zoom = v === 1 ? '' : String(v); R.style.setProperty('--amz', String(v)); }
    function clips() {
      const a = getComputedStyle(R), b = getComputedStyle(document.body);
      return { y: /hidden|clip/.test(a.overflowY + b.overflowY), x: /hidden|clip/.test(a.overflowX + b.overflowX) };
    }
    // slack: a few px of a 100vh-plus-margin floor (it never shrinks with zoom) shouldn't block fitting
    function over(slack) {
      if (mode === 'box') {   // the app lives in the body frame now
        const b = document.body, sl = slack ? Math.min(60, b.clientHeight * 0.05) : 2;
        return (!clip0.y && b.scrollHeight > b.clientHeight + sl) || (!clip0.x && b.scrollWidth > b.clientWidth + 2);
      }
      const c = clips(), s = se();
      return (!c.y && s.scrollHeight > innerHeight + (slack ? Math.min(60, innerHeight * 0.05) : 2)) || (!c.x && s.scrollWidth > innerWidth + 2);
    }
    // x vh → calc((x vh − x% of the covered top+bottom) / zoom); --amsy etc. are 0 unless the safe frame is on
    const UV = { h: '--amsy', w: '--amsx', min: '--amsn', max: '--amsm' };
    const unit = (m, n, u) => 'calc((' + n + u + ' - ' + n + ' * var(' + UV[u.replace(/^[dsl]?v/, '')] + ', 0px) / 100) / var(--amz, 1))';
    function walk(rules) {
      for (const r of rules) {
        if (r.cssRules && r.cssRules.length) walk(r.cssRules);
        const st = r.style; if (!st) continue;
        for (let i = 0; i < st.length; i++) {
          const p = st[i], v = st.getPropertyValue(p);
          VU.lastIndex = 0;
          if (VU.test(v)) st.setProperty(p, v.replace(VU, unit), st.getPropertyPriority(p));
        }
      }
    }
    function sheets() {
      for (const s of document.styleSheets) {
        if (done.has(s)) continue;
        let rules; try { rules = s.cssRules; } catch { continue; }   // cross-origin sheet
        done.add(s); try { walk(rules); } catch { }
      }
    }
    function widen() {
      if (innerWidth < 1100) return;
      const W = innerWidth / z;
      (function go(el, d) {
        for (const c of el.children) {
          const cs = getComputedStyle(c);
          if (cs.position !== 'fixed' && cs.position !== 'absolute' && cs.maxWidth.endsWith('px')) {
            const mw = parseFloat(cs.maxWidth), ml = parseFloat(cs.marginLeft), mr = parseFloat(cs.marginRight);
            if (mw >= 900 && mw < W - 80 && ml > 30 && Math.abs(ml - mr) < 3) c.style.setProperty('max-width', 'none', 'important');
          }
          if (d < 4) go(c, d + 1);
        }
      })(document.body, 0);
    }
    // desktop: a full-width toolbar whose buttons run past its own box, in a page that clips them, takes a second row.
    // (Not CSS zoom: that breaks canvases sized from getBoundingClientRect, such as the 3D view in Rumah 3D.)
    function wrapBars() {
      for (const el of document.body.querySelectorAll('header,nav,[role=toolbar],[role=menubar],[class*=toolbar],[class*=topbar],[class*=menubar]')) {
        if (el.scrollWidth <= el.clientWidth + 4 || el.clientWidth < innerWidth * 0.5 || el.offsetHeight > 160) continue;
        const cs = getComputedStyle(el);
        if (!/flex/.test(cs.display) || !/^row/.test(cs.flexDirection) || cs.flexWrap !== 'nowrap' || cs.overflowX !== 'visible' || cs.visibility === 'hidden') continue;
        el.dataset.amfit = 'wrap';
        Object.assign(el.style, { flexWrap: 'wrap', height: 'auto', minHeight: cs.height, rowGap: '6px', flexShrink: '0' });
      }
    }
    function toolbars() {
      if (innerWidth >= 1100) return wrapBars();
      const W = innerWidth - (mode === 'box' ? need.r : 0);
      for (const el of document.body.querySelectorAll('*')) {
        if (el.id === 'amatu-home' || el.dataset.amfit) continue;
        const r = el.getBoundingClientRect();
        if (r.height < 16 || r.height > 160 || r.left < -2) continue;
        const past = r.right > W + 2 && r.left < W - 20;   // the bar itself runs past the window …
        const inner = !past && r.right <= W + 2 && r.width >= 120 && el.scrollWidth > el.clientWidth + 2;   // … or only its buttons do
        if (!past && !inner) continue;
        const cs = getComputedStyle(el);
        if (!/flex|grid/.test(cs.display) || cs.position === 'fixed' || cs.position === 'absolute' || /auto|scroll/.test(cs.overflowX)) continue;
        if (inner && (cs.display.indexOf('flex') < 0 || !/^row/.test(cs.flexDirection) || cs.flexWrap !== 'nowrap' || !el.querySelector('button,select,a,input'))) continue;
        const p = el.parentElement;
        if (!p || p.getBoundingClientRect().right > W + 2) continue;
        el.dataset.amfit = 'x';
        Object.assign(el.style, { minWidth: '0', maxWidth: '100%', flexShrink: '1', overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none' });
      }
      // a scroller squeezed to nothing between its neighbours (Amatu Draw's menus on a phone): the whole bar scrolls instead
      for (const el of document.body.querySelectorAll('[data-amfit=x]')) {
        const p = el.parentElement, cs = p && getComputedStyle(p);
        if (el.clientWidth >= 90 || el.scrollWidth <= el.clientWidth + 2 || !cs || cs.display.indexOf('flex') < 0) continue;
        Object.assign(el.style, { flex: 'none', maxWidth: 'none', overflowX: 'visible', overflowY: 'visible' });
        for (const c of p.children) if (getComputedStyle(c).flexShrink !== '0') c.style.flexShrink = '0';
        p.dataset.amfit = 'x';
        Object.assign(p.style, { minWidth: '0', maxWidth: '100%', overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none' });
      }
    }
    // ----- safe area -----
    let probe = null, css = null, ov0 = null;
    const shifted = [];
    function insets() {   // read at zoom 1 (later calls under zoom reuse the last value)
      if (!probe) {
        probe = document.createElement('i');
        probe.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none;padding:' +
          'env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
        R.appendChild(probe);   // beside body: never inside the app or the frame
      }
      if (z !== 1 && ins) return ins;
      const c = getComputedStyle(probe), q = p => Math.round(parseFloat(c[p]) || 0);
      return { t: q('paddingTop'), r: q('paddingRight'), b: q('paddingBottom'), l: q('paddingLeft') };
    }
    const CONTENT = /^(BUTTON|INPUT|SELECT|TEXTAREA|A|IMG|SVG|LABEL|VIDEO|H[1-6])$/;
    function content(el) {   // something to read or tap (not a background, glass panel or drawing canvas)
      if (el.closest('#amatu-home,#amatu-bar')) return false;
      for (let d = 0; el && el !== document.body && d < 4; d++, el = el.parentElement) {
        if (CONTENT.test(el.tagName.toUpperCase()) || /button|tab|menuitem|link/.test(el.getAttribute('role') || '')) return true;
        for (const c of el.childNodes) if (c.nodeType === 3 && c.textContent.trim()) return true;
      }
      return false;
    }
    function hits(s, d) {   // app content found in the covered strip of side s (d px deep)
      const W = innerWidth, H = innerHeight, out = [];
      for (const f of [0.3, 0.65, 1]) {
        const o = Math.max(1, d * f - 1.5);
        const pts = [];
        if (s === 't' || s === 'b') for (let x = 4; x < W; x += 10) pts.push([x, s === 't' ? o : H - o]);
        else for (let y = 4; y < H; y += 10) pts.push([s === 'l' ? o : W - o, y]);
        for (const [x, y] of pts) { const el = document.elementFromPoint(x, y); if (el && content(el) && !out.includes(el)) out.push(el); }
      }
      return out;
    }
    function backdrop(el) {   // background of the full-window layer behind el, for the strips left outside the frame
      for (; el && el !== R; el = el.parentElement) {
        const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
        if (r.width < innerWidth * 0.9 || r.height < innerHeight * 0.9) continue;
        if (cs.backgroundImage !== 'none') return cs.backgroundImage;
        if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)) return cs.backgroundColor;
      }
      for (const w of document.body.children) {   // fixed wallpaper layers (aurora / blobs) beside the app
        const r = w.getBoundingClientRect(), cs = getComputedStyle(w);
        if (cs.position === 'fixed' && r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9) {
          if (cs.backgroundImage !== 'none') return cs.backgroundImage;
          if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)) return cs.backgroundColor;
        }
      }
      return '';
    }
    function frameVars() {
      const px = v => v + 'px', box = mode === 'box';
      const sy = box ? need.t + need.b : 0, sx = box ? need.l + need.r : 0, port = innerWidth < innerHeight;
      for (const [k, v] of [['--amst', need.t], ['--amsr', need.r], ['--amsb', need.b], ['--amsl', need.l],
        ['--amsy', sy], ['--amsx', sx], ['--amsn', port ? sx : sy], ['--amsm', port ? sy : sx]]) R.style.setProperty(k, px(v));
      R.classList.toggle('am-box', box); R.classList.toggle('am-flow', mode === 'flow');
      R.dataset.amsafe = mode ? mode + ' ' + need.t + ',' + need.r + ',' + need.b + ',' + need.l : '';
    }
    function unframe() {
      need = { t: 0, r: 0, b: 0, l: 0 };
      if (ov0) { Object.assign(document.body.style, ov0); ov0 = null; }
      for (const [el, top, bottom] of shifted.splice(0)) { el.style.top = top; el.style.bottom = bottom; }
      mode = ''; frameVars();
    }
    function safe() {   // → true when the frame changed (then fit again)
      const now = insets();
      if (!ins || ['t', 'r', 'b', 'l'].some(s => now[s] !== ins[s])) { ins = now; skip = {}; if (mode) unframe(); }   // rotated
      if (!(ins.t || ins.r || ins.b || ins.l) || !document.body) return false;
      const add = [], found = [];
      for (const s of ['t', 'r', 'b', 'l']) {
        if (!ins[s] || need[s] || skip[s] || s === 't' && mode !== 'box' && se().scrollTop > 0) continue;
        const h = hits(s, ins[s]); if (h.length) { add.push(s); found.push(...h); }
      }
      if (!add.length) return false;
      if (!mode) {
        clip0 = clips();
        // a page that scrolls as a whole keeps its scroll and gets padding; an app-shaped page gets the frame
        mode = over() && z === 1 ? 'flow' : 'box';
        if (mode === 'box') {
          const b = document.body.style;
          ov0 = { overflowX: b.overflowX, overflowY: b.overflowY };
          b.overflowX = clip0.x ? 'hidden' : 'auto'; b.overflowY = clip0.y ? 'hidden' : 'auto';
          const a = getComputedStyle(R), bd = getComputedStyle(document.body), none = cs => cs.backgroundImage === 'none' && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor);
          if (none(a) && none(bd)) { const bg = backdrop(found[0]); if (bg) R.style.background = bg; }
        }
      }
      const sw0 = Math.max(se().scrollWidth, innerWidth);   // (a phone's layout width itself grows with the page)
      for (const s of add) need[s] = ins[s];
      frameVars();
      // a scrolling page whose rows can't get narrower would only grow sideways (and iOS would zoom it out): leave its sides
      if (mode === 'flow' && (add.includes('l') || add.includes('r')) && se().scrollWidth > sw0 + 2) {
        need.l = need.r = 0; skip.l = skip.r = 1; frameVars();
      }
      if (mode === 'flow') {   // padding moved the page; bars pinned to the window edge still sit under the strip
        for (const s of add) for (let el of hits(s, ins[s])) {
          for (; el && el !== document.body; el = el.parentElement) {
            const cs = getComputedStyle(el);
            if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
            if (shifted.some(x => x[0] === el)) break;
            if (s === 't' && cs.top !== 'auto') { shifted.push([el, el.style.top, el.style.bottom]); el.style.top = 'calc(' + cs.top + ' + var(--amst) / var(--amz, 1))'; }
            else if (s === 'b' && cs.bottom !== 'auto') { shifted.push([el, el.style.top, el.style.bottom]); el.style.bottom = 'calc(' + cs.bottom + ' + var(--amsb) / var(--amz, 1))'; }
            break;
          }
        }
      }
      if (mode === 'box') sheets();
      return true;
    }
    function fit() {
      if (!document.body) return;
      toolbars();
      setZ(1);
      if (!over()) return;
      widen();
      if (!over()) return;
      sheets();
      setZ(zmin());
      slk = over() && !over(true);   // only a fixed floor is left: judge with slack
      if (over(slk)) { setZ(1); longH = se().scrollHeight; return; }
      let lo = z, hi = 1;
      for (let i = 0; i < 7; i++) { const m = (lo + hi) / 2; setZ(m); if (over(slk)) hi = m; else lo = m; }
      setZ(Math.floor(lo * 100) / 100);
    }
    function check() {   // after DOM changes: cheap test first, full fit only when the answer changed
      if (ins && ['t', 'r', 'b', 'l'].some(s => ins[s] && !need[s] && !skip[s]) && safe()) return run();
      if (mode === 'box') sheets();   // stylesheets loaded later must shrink to the frame too
      if (z === 1) { if (!over() || se().scrollHeight === longH) return; return run(); }
      if (over(slk)) return run();
      const z0 = z; setZ(Math.min(1, z0 + 0.03));
      if (over(slk)) setZ(z0); else run();
    }
    function run() { try { fit(); if (safe()) fit(); } finally { mo && mo.takeRecords(); } }
    // iOS leaves a page that must not scroll shifted up after the keyboard closes (top cut off): put it back
    function unscroll() {
      if (editable(document.activeElement)) return;
      if (mode === 'box') { const b = document.body; if (clip0.y && b.scrollTop) b.scrollTop = 0; if (clip0.x && b.scrollLeft) b.scrollLeft = 0; return; }
      const c = clips(), s = se();
      const y = scrollY && (c.y || s.scrollHeight <= innerHeight + 2), x = scrollX && (c.x || s.scrollWidth <= innerWidth + 2);
      if (x || y) scrollTo(x ? 0 : scrollX, y ? 0 : scrollY);
    }
    // Never re-zoom while someone is typing: a zoom change re-lays out and repaints the whole page (canvases are
    // cleared and redrawn, glass panels re-blurred), which shows up as a flicker on every pause between keystrokes.
    let typedAt = 0;
    const editable = n => { const el = n && (n.nodeType === 1 ? n : n.parentElement); return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)); };
    const busy = () => Date.now() - typedAt < 1500 || editable(document.activeElement) && innerWidth < 1100;
    // the safe frame is set once per side, so it may come while a field has focus (Sheets keeps its editor focused)
    let st = 0;
    const safeSoon = ms => {
      if (!ins || !['t', 'r', 'b', 'l'].some(s => ins[s] && !need[s] && !skip[s])) return;
      clearTimeout(st);
      st = setTimeout(function go() {
        if (Date.now() - typedAt < 1500) { st = setTimeout(go, 700); return; }
        try { if (safe()) fit(); } finally { mo && mo.takeRecords(); }
      }, ms);
    };
    const soon = (f, ms) => {
      clearTimeout(t);
      t = setTimeout(function go() {
        if (busy()) { t = setTimeout(go, 700); return; }
        try { f(); } finally { mo && mo.takeRecords(); }
      }, ms);
    };
    function start() {
      run();
      addEventListener('keydown', () => { typedAt = Date.now(); }, true);
      addEventListener('compositionupdate', () => { typedAt = Date.now(); }, true);
      // edits inside the document being written (contenteditable / text fields) don't change the app's frame
      mo = new MutationObserver(recs => { if (recs.some(r => !editable(r.target))) { soon(check, 250); safeSoon(300); } });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
      let lastW = innerWidth;
      addEventListener('resize', () => {
        // on-screen keyboard opening/closing (height only, while a field has focus) is not a new layout
        if (innerWidth === lastW && editable(document.activeElement)) return;
        lastW = innerWidth; soon(run, 120);
      });
      addEventListener('hashchange', () => soon(run, 60));
      addEventListener('popstate', () => soon(run, 60));
      addEventListener('load', () => soon(run, 30));
      document.fonts && document.fonts.ready.then(() => soon(run, 30));
      [600, 1500, 3500].forEach(ms => setTimeout(() => soon(check, 0), ms));
      [400, 1200, 2500, 5000].forEach(safeSoon);
      if (matchMedia('(pointer: coarse)').matches) {
        let u = 0; const later = () => { clearTimeout(u); u = setTimeout(unscroll, 350); };
        addEventListener('focusout', later, true);
        window.visualViewport && visualViewport.addEventListener('resize', later);
        addEventListener('orientationchange', () => soon(run, 200));
      }
    }
    R.style.setProperty('--amz', '1');
    css = document.createElement('style');
    css.id = 'amatu-safe';
    css.textContent = 'html.am-box{overflow:hidden!important;height:100%!important}' +
      'html.am-box>body{position:fixed!important;box-sizing:border-box!important;margin:0!important;right:auto!important;bottom:auto!important;' +
      'top:calc(var(--amst) / var(--amz, 1))!important;left:calc(var(--amsl) / var(--amz, 1))!important;' +
      'width:calc((100vw - var(--amsx)) / var(--amz, 1))!important;height:calc((100dvh - var(--amsy)) / var(--amz, 1))!important;' +
      'min-width:0!important;max-width:none!important;min-height:0!important;max-height:none!important;transform:translateZ(0)}' +
      'html.am-flow{padding:calc(var(--amst) / var(--amz, 1)) calc(var(--amsr) / var(--amz, 1)) calc(var(--amsb) / var(--amz, 1)) calc(var(--amsl) / var(--amz, 1))!important}';
    (document.head || R).appendChild(css);
    done.add(css.sheet);
    window.AMATU.fit = { z: () => z, run, setZ, over, sheets, safe: () => ({ mode, need, ins }) };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }

  window.AMATU = {
    SB_URL, SB_KEY, DEV, APP, rpc, drive, usage: () => rpc('amt_usage', { p_token: tok() }), sess, setSess: s => jset('pt.sess', s), owner, unlocked, touch, lock, enter, leave, flush, pull, ready, prepare, downloads,
    pending, unsent, heal: () => heal(true), synced: () => +(lget('pt.synced') || 0), big: () => jget('pt.big', {}), cur, rtStart, rtStop,
    on: f => listeners.push(f), jget, jset, lget, lset, ldel, repair,
    space: () => ({ used: spaceUsed(), cap: CAP, packed: lsKeys().filter(k => isZ(raw.get.call(LS, k))).length, plain: lsKeys().reduce((n, k) => n + k.length + (rget(k) || '').length, 0) }), tidy,
    busyInfo: () => ({ busy: busy(), netBusy, work: Date.now() - workAt, rec: recorders.length, wantReload, input: Date.now() - lastInput, write: Date.now() - lastWrite, typedAfterWrite: lastType > lastWrite, dirty: Object.keys(dirty).length })
  };
  // Docs / Sheets / Slides share links (?share=<key>) open for anyone who has the link, without the portal sign-in.
  const shareGuest = !isPortal && /[?&]share=[\w-]{20,}/.test(location.search);

  // ---------- direct access: amatu-id.github.io/<app> opens without the portal sign-in ----------
  // Portal → Pengaturan → Akses Langsung (admin) = {on, off: [app ids that still need the portal]} in amt_config, cached
  // in pt.cfg. Only a device that holds no account's data (never signed in, or signed out) runs an app this way: nothing
  // syncs, the data stays on this device and is cleared when an account signs in here. A device that holds an account's
  // data keeps its PIN. The back tab leads to the portal, which asks for the sign-in.
  const DIRECT_DEF = { on: true, off: [] };
  const directOk = (app, c) => { const d = (c || jget('pt.cfg', null) || {}).direct || DIRECT_DEF; return !!d.on && !(d.off || []).includes(app); };
  function cfgLoad() {
    const s = sess();
    return rpc('amt_cfg', { p_token: (s && s.t) || null }).then(c => { if (c && c.direct) jset('pt.cfg', { direct: c.direct, admin: !!c.admin, at: Date.now() }); return c; });
  }
  async function cfgSet(direct) {
    const r = await rpc('amt_cfg_set', { p_token: tok(), p_k: 'direct', p_v: direct });
    if (r && r.error) { const e = new Error(r.error); e.code = r.error; throw e; }
    jset('pt.cfg', { direct: r.direct, admin: !!r.admin, at: Date.now() });
    return r;
  }
  const directGuest = !isPortal && !shareGuest && !unlocked() && !sess() && !owner() && directOk(APP);
  Object.assign(window.AMATU, { cfg: () => jget('pt.cfg', null), cfgLoad, cfgSet, directOk, direct: () => directGuest });
  function directMode() {
    gated = true;            // no account on this device: nothing is recorded or sent
    lset('pt.guest', '1');
    const ready = () => { homeButton(); guestNote(); };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready); else ready();
    fitInit();
    // the setting may have changed since this device read it
    cfgLoad().then(c => {
      if (c && c.direct && !directOk(APP, c) && !unlocked()) { document.documentElement.style.visibility = 'hidden'; goPortal(); }
    }).catch(() => { });
    // signed in on the portal in another tab: leave guest mode (this also lets go of the databases the sign-in clears)
    addEventListener('storage', e => { if (e.key === 'pt.sess' || e.key === 'pt.unlock' || e.key === 'pt.owner') location.reload(); });
  }
  function guestNote() {
    try { if (sessionStorage.getItem('pt.gnote')) return; sessionStorage.setItem('pt.gnote', '1'); } catch { }
    const d = document.createElement('div');
    d.id = 'amatu-gnote';
    d.innerHTML = '<style>#amatu-gnote{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483601;display:flex;gap:10px;align-items:center;' +
      'max-width:calc(100vw - 32px);box-sizing:border-box;padding:8px 8px 8px 14px;border-radius:12px;background:rgba(20,22,30,.86);color:#fff;' +
      'font:500 13px/1.35 -apple-system,system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.3);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);transition:opacity .4s}' +
      '#amatu-gnote button{font:inherit;border:0;border-radius:8px;padding:5px 10px;background:#fff;color:#111;cursor:pointer;white-space:nowrap}' +
      '#amatu-gnote button+button{background:transparent;color:#fff;padding:5px 6px}</style>' +
      '<span>Tanpa login · data tersimpan di perangkat ini saja</span><button>Masuk Portal</button><button aria-label="Tutup">✕</button>';
    const [inBtn, xBtn] = d.querySelectorAll('button'), bye = () => { d.style.opacity = '0'; setTimeout(() => d.remove(), 400); };
    inBtn.onclick = () => { location.href = PORTAL; };
    xBtn.onclick = bye;
    setTimeout(bye, 8000);
    document.body.appendChild(d);
  }
  window.AMATU.guest = () => (shareGuest || directGuest) && !unlocked();
  // First run of the picture rows: an older open tab may have stored a record with markers in it, so read the account again
  // from that point; and records that were too big to send before go up now.
  if (tracking()) {
    if (lget('pt.blobv') !== '1') { if (cur() > BLOB_SINCE) setCur(BLOB_SINCE); lset('pt.blobv', '1'); }
    for (const k of Object.keys(jget('pt.big', {}))) mark(k);
    redoSoon();
    // ask the browser to keep this site's data when the disk runs low (Firefox would show a question, so not there)
    try { if (navigator.storage && navigator.storage.persist && !/Firefox\//.test(navigator.userAgent)) navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => { }); } catch { }
  }
  if (!window.AMATU.guest()) {
    // pictures put back where an older page left markers: the databases this page opened, and once per version all of them
    const all = lget('pt.healv') !== VER;
    setTimeout(() => heal(all).then(() => { if (all) lset('pt.healv', VER); }).catch(e => console.warn('[amatu] perbaikan gambar', e)), isPortal ? 2500 : 1200);
    if (!isPortal) setTimeout(() => healSoon(0), 6000);           // databases the app opened a little later
    // records missing on this device although the account has them: once now (devices hit by the old device-id bug),
    // whenever a database disappeared, and once a day
    setTimeout(() => { if (tok()) holesSoon().catch(() => { }); }, isPortal ? 4000 : 3000);
  }
  tidySoon(5000);
  if (!isPortal) {
    if (directGuest) directMode();
    else if (window.AMATU.guest()) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fitInit); else fitInit(); }
    else appGuard();
  }
})();
