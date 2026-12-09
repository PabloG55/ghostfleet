// web/relay-ui/frame-ui.js — the script of the document the bootstrap mounts (index.html beside).
// It runs in a sandboxed frame with an opaque origin and no network: the one thing it can reach
// is window.gfBridge, the port the bootstrap gave it (web/relay/public/frame.js).
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var B = window.gfBridge;
  if (!B) { $('line').textContent = 'Open this from the ghostfleet app.'; return; }
  var n = 0, waiting = 0;
  function ping() {
    waiting = ++n;
    $('again').disabled = true;
    $('line').textContent = 'Checking…';
    B.post({ t: 'ping', n: n });
  }
  B.on(function (m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello' && m.machine) {
      $('title').textContent = 'Connected to ' + m.machine.name;
      document.title = m.machine.name;
      ping();
    } else if (m.t === 'pong' && m.n === waiting) {
      $('rtt').textContent = m.ms + ' ms';
      $('line').textContent = 'The machine answered.';
      $('again').disabled = false;
    } else if (m.t === 'error' && m.n === waiting) {
      $('line').textContent = 'The machine did not answer (' + m.code + ').';
      $('again').disabled = false;
    }
  });
  $('again').addEventListener('click', ping);
  B.post({ t: 'hello' });
})();
