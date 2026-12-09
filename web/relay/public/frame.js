// web/relay/public/frame.js — the first and only script the sandboxed frame loads from this
// origin. A classic script, not a module: a module from another origin needs CORS, and to the
// frame (an opaque origin) this page's origin is another one.
//
// It waits for ONE message from the page that holds the frame, carrying the machine's document
// and a MessagePort (src/loader.js mount). It gives the document that port as `window.gfBridge`,
// which cannot be replaced, and writes the document over itself. Any other message, from anyone
// else or after the first, is not read; the port is the frame's only way out, and the page reads
// nothing the frame posts to it any other way.
(function () {
  'use strict';
  var taken = false;
  function take(e) {
    var d = e.data;
    if (taken || e.source !== window.parent || !d || d.t !== 'gf-doc' || typeof d.doc !== 'string' || !e.ports || !e.ports[0]) return;
    taken = true;
    window.removeEventListener('message', take);
    var port = e.ports[0], subs = [];
    port.onmessage = function (ev) { for (var i = 0; i < subs.length; i++) { try { subs[i](ev.data); } catch (err) {} } };
    var bridge = Object.freeze({
      post: function (msg) { port.postMessage(msg); },
      on: function (f) { subs.push(f); return function () { var i = subs.indexOf(f); if (i >= 0) subs.splice(i, 1); }; },
    });
    Object.defineProperty(window, 'gfBridge', { value: bridge, writable: false, configurable: false, enumerable: false });
    document.open();
    document.write(d.doc);
    document.close();
  }
  window.addEventListener('message', take);
})();
