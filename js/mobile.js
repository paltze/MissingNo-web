// Detects touch-first mobile devices so the shell can enable its mobile
// layout and on-screen controls without affecting the desktop workspace.

const UA_MOBILE = /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile|Windows Phone/i;
const coarseMq = window.matchMedia('(pointer: coarse)');
const noHoverMq = window.matchMedia('(hover: none)');

let mobile = false;
let started = false;
const listeners = new Set();

function detectMobile() {
  const uaData = navigator.userAgentData;
  if (uaData && typeof uaData.mobile === 'boolean' && uaData.mobile) return true;
  if (UA_MOBILE.test(navigator.userAgent || '')) return true;
  // Tablets, devtools device emulation, and phones that report a desktop user
  // agent still expose a coarse pointer or touch points without hover.
  if (coarseMq.matches && noHoverMq.matches) return true;
  if ((navigator.maxTouchPoints || 0) > 0 && coarseMq.matches) return true;
  return false;
}

function apply() {
  const next = detectMobile();
  document.documentElement.classList.toggle('is-mobile', next);
  document.body.classList.toggle('is-mobile', next);
  if (next === mobile) return;
  mobile = next;
  listeners.forEach((listener) => listener(mobile));
}

let raf = 0;
function scheduleApply() {
  if (raf) return;
  raf = window.requestAnimationFrame(() => {
    raf = 0;
    apply();
  });
}

function start() {
  if (started) return;
  started = true;
  apply();
  [coarseMq, noHoverMq].forEach((mq) => {
    if (mq.addEventListener) mq.addEventListener('change', scheduleApply);
    else if (mq.addListener) mq.addListener(scheduleApply);
  });
  window.addEventListener('resize', scheduleApply);
  window.addEventListener('orientationchange', scheduleApply);
  // Some browsers fill in userAgentData or pointer capabilities slightly
  // after the first module evaluation.
  window.setTimeout(apply, 250);
}

if (document.body) start();
else window.addEventListener('DOMContentLoaded', start);

export function isMobile() {
  return mobile;
}

export function onMobileChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
