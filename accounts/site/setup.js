// The car's set-up page (/api/setup/<code>, served by the accounts function): tapping Download also copies the
// registration code, so RallyDash Controller (2.7.8 and later) can fill it in when it's first opened. (1.23.0)
document.addEventListener('DOMContentLoaded', function () {
  var dl = document.getElementById('dl');
  if (!dl) return;
  dl.addEventListener('click', function () {
    var code = dl.getAttribute('data-code') || '';
    try { if (navigator.clipboard && code) navigator.clipboard.writeText(code).catch(function () {}); } catch (e) { /* typed in instead */ }
  });
});
