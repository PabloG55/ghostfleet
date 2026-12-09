// web/relay/public/frame.js — the first and only script the sandboxed frame loads from this
// origin. A classic script, not a module: a module from another origin needs CORS, and to the
// frame (an opaque origin) this page's origin is another one.
//
// It waits for ONE message from the page that holds the frame, carrying the machine's document
// and a MessagePort (src/loader.js mount). It gives the document that port as `window.gfBridge`,
// which cannot be replaced, and writes the document over itself. Any other message, from anyone
// else or after the first, is not read; the port is the frame's only way out, and the page reads
// nothing the frame posts to it any other way.
//
// WHAT THE FRAME CANNOT HAVE, IT IS GIVEN HERE, before the document runs (docs/relay.md §7):
//   - localStorage: an opaque origin has none, and reading it throws. The phone client keeps its
//     settings there (language, the terminal's font, what it last showed), so this is a Storage
//     of the page's making: seeded with what the page kept FOR THIS MACHINE, and every write is
//     posted back for the page to keep the same way. Capped here and again by the page, which is
//     also the half that refuses a name that could hold a secret (loader.js). Nothing the frame
//     holds is one: the session, the device key and the credential stay in the page.
//   - sessionStorage: memory only, for the life of the frame, which is all it ever promised.
//   - a link: the sandbox opens no window and the frame must not navigate (a load this port does
//     not answer for closes it, loader.js). A tap on an http(s) link is handed to the page, which
//     asks before opening.
(function () {
  'use strict';
  var taken = false;
  var CAP = 1024 * 1024;                 // characters of names and values, as the page counts them

  function storage(seed, write) {
    var data = Object.create(null), keys = [], used = 0;
    function size(k, v) { return k.length + v.length; }
    if (seed && typeof seed === 'object') {
      for (var k in seed) {
        if (typeof seed[k] !== 'string' || used + size(k, seed[k]) > CAP) continue;
        data[k] = seed[k]; keys.push(k); used += size(k, seed[k]);
      }
    }
    var s = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) {
        k = String(k); v = String(v);
        var had = Object.prototype.hasOwnProperty.call(data, k);
        var next = used - (had ? size(k, data[k]) : 0) + size(k, v);
        if (next > CAP) throw new DOMException('this machine\'s settings are full', 'QuotaExceededError');
        if (!had) keys.push(k);
        data[k] = v; used = next;
        if (write) write('set', k, v);
      },
      removeItem: function (k) {
        k = String(k);
        if (!Object.prototype.hasOwnProperty.call(data, k)) return;
        used -= size(k, data[k]); delete data[k]; keys.splice(keys.indexOf(k), 1);
        if (write) write('remove', k);
      },
      clear: function () { data = Object.create(null); keys = []; used = 0; if (write) write('clear'); },
      key: function (i) { return i >= 0 && i < keys.length ? keys[i] : null; },
    };
    Object.defineProperty(s, 'length', { get: function () { return keys.length; } });
    return Object.freeze(s);
  }

  function take(e) {
    var d = e.data;
    if (taken || e.source !== window.parent || !d || d.t !== 'gf-doc' || typeof d.doc !== 'string' || !e.ports || !e.ports[0]) return;
    taken = true;
    window.removeEventListener('message', take);
    var port = e.ports[0], subs = [], n = 0;
    port.onmessage = function (ev) {
      var x = ev.data;
      // After a load of this frame the page asks whether this is still the document it handed
      // over (loader.js mount). This port answers, so the document is never mistaken for a page
      // the frame navigated to, which has no port to answer from. The document is not shown it.
      if (x && x.t === 'alive' && typeof x.id === 'string') { port.postMessage({ t: 'alive', id: x.id }); return; }
      for (var i = 0; i < subs.length; i++) { try { subs[i](x); } catch (err) {} }
    };
    var b = d.boot && typeof d.boot === 'object' ? d.boot : {};
    var m = b.machine && typeof b.machine === 'object' ? b.machine : {};
    var bridge = Object.freeze({
      post: function (msg) { port.postMessage(msg); },
      on: function (f) { subs.push(f); return function () { var i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }; },
      boot: Object.freeze({ machine: Object.freeze({ id: String(m.id || ''), name: String(m.name || '') }),
                            unlocked: b.unlocked === true, exp: Number(b.exp) || 0,
                            lang: b.lang === 'en' || b.lang === 'es' ? b.lang : '' }),
    });
    Object.defineProperty(window, 'gfBridge', { value: bridge, writable: false, configurable: false, enumerable: false });
    var local = storage(b.settings, function (op, k, v) { port.postMessage({ t: 'store', id: 'k' + (++n), op: op, k: k, v: v }); });
    Object.defineProperty(window, 'localStorage', { value: local, writable: false, configurable: false, enumerable: true });
    Object.defineProperty(window, 'sessionStorage', { value: storage(null, null), writable: false, configurable: false, enumerable: true });
    document.open();
    document.write(d.doc);
    document.close();
    // After the write: document.open() erases the listeners the old document had.
    window.addEventListener('click', function (ev) {
      var t = ev.target, a = t && t.closest ? t.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (href.charAt(0) === '#') return;                 // the client's own routes
      ev.preventDefault();
      if (/^https?:\/\//i.test(href)) port.postMessage({ t: 'open', id: 'o' + (++n), url: href });
    }, true);
  }
  window.addEventListener('message', take);
})();
