// Tiling-window desktop for the MissingNo workspace.
// There are no preset window slots: the layout is a binary-space-partition
// tree that grows as windows open. A new window splits the focused tile along
// its longer edge, closing a window hands its space back to its sibling, and
// the gutters between tiles can be dragged (or double-clicked to even out).

const WINDOW_IDS = ['library', 'screen', 'cartridge', 'saves', 'settings'];
const WINDOW_TITLES = {
  library: 'Library',
  screen: 'Screen',
  cartridge: 'Cartridge',
  saves: 'Saves',
  settings: 'Settings',
};
const HOME_ID = 'library';

const GUTTER = 12;
const SLIVER = 12;
const MIN_TILE = 160;

// Window geometry follows a critically damped spring: fast initial response,
// a soft settle, and no overshoot, so tiled edges never cross their gutters.
const SPRING = {
  stiffness: 560,
  introStiffness: 460,
  exitStiffness: 760,
  mass: 1,
  settlePx: 0.5,
  minSeconds: 0.16,
  maxSeconds: 0.52,
};

const compactMq = window.matchMedia('(max-width: 1260px)');
const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');

function leaf(id) {
  return { type: 'leaf', id };
}

function split(dir, first, second, firstWeight = 1, secondWeight = 1) {
  return {
    type: 'split',
    dir,
    children: [
      { weight: firstWeight, node: first },
      { weight: secondWeight, node: second },
    ],
  };
}

function treeContains(node, id) {
  if (!node) return false;
  if (node.type === 'leaf') return node.id === id;
  return node.children.some((child) => treeContains(child.node, id));
}

function firstLeafId(node) {
  if (!node) return null;
  if (node.type === 'leaf') return node.id;
  for (const child of node.children) {
    const id = firstLeafId(child.node);
    if (id) return id;
  }
  return null;
}

function splitAreas(node, area) {
  const horizontal = node.dir === 'row';
  const usable = Math.max(0, (horizontal ? area.w : area.h) - GUTTER);
  const total = node.children[0].weight + node.children[1].weight;
  const aLen = total > 0 ? Math.round(usable * (node.children[0].weight / total)) : 0;

  if (horizontal) {
    return {
      usable,
      aLen,
      aArea: { x: area.x, y: area.y, w: aLen, h: area.h },
      gutter: { x: area.x + aLen, y: area.y, w: GUTTER, h: area.h },
      bArea: {
        x: area.x + aLen + GUTTER,
        y: area.y,
        w: Math.max(0, usable - aLen),
        h: area.h,
      },
    };
  }

  return {
    usable,
    aLen,
    aArea: { x: area.x, y: area.y, w: area.w, h: aLen },
    gutter: { x: area.x, y: area.y + aLen, w: area.w, h: GUTTER },
    bArea: {
      x: area.x,
      y: area.y + aLen + GUTTER,
      w: area.w,
      h: Math.max(0, usable - aLen),
    },
  };
}

function tileNode(node, area, out) {
  if (!node) return;
  if (node.type === 'leaf') {
    out[node.id] = area;
    return;
  }
  const parts = splitAreas(node, area);
  tileNode(node.children[0].node, parts.aArea, out);
  tileNode(node.children[1].node, parts.bArea, out);
}

function collectSplitters(node, area, out) {
  if (!node || node.type === 'leaf') return;
  const parts = splitAreas(node, area);
  out.push({
    node,
    dir: node.dir,
    gutter: parts.gutter,
    usable: parts.usable,
    aLen: parts.aLen,
  });
  collectSplitters(node.children[0].node, parts.aArea, out);
  collectSplitters(node.children[1].node, parts.bArea, out);
}

function replaceLeaf(node, targetId, replacement) {
  if (node.type === 'leaf') {
    return node.id === targetId ? replacement : node;
  }
  return {
    type: 'split',
    dir: node.dir,
    children: [
      {
        weight: node.children[0].weight,
        node: replaceLeaf(node.children[0].node, targetId, replacement),
      },
      {
        weight: node.children[1].weight,
        node: replaceLeaf(node.children[1].node, targetId, replacement),
      },
    ],
  };
}

/**
 * Insert `newId` by splitting `targetId`'s tile along its longer edge. The
 * existing window keeps the first half and the new window takes the second.
 */
function insertLeaf(tree, targetId, newId, W, H) {
  if (!tree) return leaf(newId);

  const rects = {};
  tileNode(tree, { x: 0, y: 0, w: W, h: H }, rects);
  const target = targetId && rects[targetId] ? targetId : firstLeafId(tree);
  const rect = rects[target] || { x: 0, y: 0, w: W, h: H };
  const dir = rect.w >= rect.h ? 'row' : 'col';
  return replaceLeaf(tree, target, split(dir, leaf(target), leaf(newId)));
}

/** Remove a leaf; its sibling (or the surviving subtree) takes the parent's space. */
function removeLeaf(node, id) {
  if (!node) return null;
  if (node.type === 'leaf') return node.id === id ? null : node;

  const first = removeLeaf(node.children[0].node, id);
  const second = removeLeaf(node.children[1].node, id);
  if (!first) return second;
  if (!second) return first;
  return {
    type: 'split',
    dir: node.dir,
    children: [
      { weight: node.children[0].weight, node: first },
      { weight: node.children[1].weight, node: second },
    ],
  };
}

export function createDesktop() {
  const stage = document.getElementById('stage');
  const emptyEl = document.getElementById('empty');
  const liveEl = document.getElementById('live');

  const winEls = new Map();
  const innerEls = new Map();
  WINDOW_IDS.forEach((id) => {
    const el = document.querySelector(`.window[data-window="${id}"]`);
    winEls.set(id, el);
    innerEls.set(id, el.querySelector('.window__inner'));
  });

  const state = {
    tree: null,
    active: null,
    maximized: null,
    introRunning: false,
    compact: compactMq.matches,
    ready: false,
  };

  const activeAnims = new Map();
  let layoutToken = 0;
  let lastLayoutSig = '';
  let introRun = 0;
  let introTimers = [];
  let liveTimer = 0;
  let resizeRaf = 0;
  let splitterDrag = null;

  function isOpen(id) {
    return treeContains(state.tree, id);
  }

  function getTargets(w, h) {
    if (!state.tree) return {};
    if (state.maximized && isOpen(state.maximized)) {
      return { [state.maximized]: { x: 0, y: 0, w, h } };
    }
    const out = {};
    tileNode(state.tree, { x: 0, y: 0, w, h }, out);
    return out;
  }

  function stageSize() {
    return { W: stage.clientWidth, H: stage.clientHeight };
  }

  function stageSig() {
    return `${stage.clientWidth}x${stage.clientHeight}`;
  }

  function defaultEnterRect(target) {
    const w = Math.min(SLIVER, target.w);
    return { x: target.x + target.w - w, y: target.y, w, h: target.h };
  }

  function exitRect(from, w) {
    const sliver = Math.min(SLIVER, from.w);
    const goesLeft = from.x + from.w / 2 < w / 2;
    return {
      x: goesLeft ? from.x : from.x + from.w - sliver,
      y: from.y,
      w: sliver,
      h: from.h,
    };
  }

  function rectsDiffer(a, b) {
    return (
      Math.abs(a.x - b.x) > 0.5 ||
      Math.abs(a.y - b.y) > 0.5 ||
      Math.abs(a.w - b.w) > 0.5 ||
      Math.abs(a.h - b.h) > 0.5
    );
  }

  function setGeometry(el, r) {
    el.style.left = `${r.x}px`;
    el.style.top = `${r.y}px`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
  }

  function clearGeometry(el) {
    el.style.left = '';
    el.style.top = '';
    el.style.width = '';
    el.style.height = '';
  }

  function clearInnerSize(id) {
    const inner = innerEls.get(id);
    inner.style.width = '';
    inner.style.height = '';
  }

  function snapshot(el) {
    const stageBox = stage.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return {
      x: box.left - stageBox.left,
      y: box.top - stageBox.top,
      w: box.width,
      h: box.height,
    };
  }

  function prefersReduced() {
    return reducedMq.matches;
  }

  /* ----------------------------------------------------------------------
     Window motion
     ---------------------------------------------------------------------- */

  function cancelAllAnimations() {
    activeAnims.forEach((anim) => {
      try {
        anim.cancel();
      } catch {
        /* already finished */
      }
    });
    activeAnims.clear();
  }

  function springDecay(u) {
    return (1 + u) * Math.exp(-u);
  }

  function springDurationMs(maxDistance, stiffness) {
    const omega = Math.sqrt(stiffness / SPRING.mass);
    const eps = Math.min(0.02, SPRING.settlePx / Math.max(maxDistance, 1));

    let lo = 0;
    let hi = 1;
    while (springDecay(hi) > eps && hi < 64) hi *= 2;
    for (let i = 0; i < 24; i += 1) {
      const mid = (lo + hi) / 2;
      if (springDecay(mid) > eps) lo = mid;
      else hi = mid;
    }

    const seconds = Math.max(SPRING.minSeconds, Math.min(SPRING.maxSeconds, hi / omega));
    return seconds * 1000;
  }

  function springKeyframes(from, to, stiffness) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const dw = from.w - to.w;
    const dh = from.h - to.h;
    const maxDistance = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dw), Math.abs(dh));
    const duration = springDurationMs(maxDistance, stiffness);
    const omega = Math.sqrt(stiffness / SPRING.mass);
    const steps = Math.max(12, Math.ceil(duration / (1000 / 60)));

    const frames = [];
    for (let i = 0; i <= steps; i += 1) {
      const p = i / steps;
      const factor = i === steps ? 0 : springDecay(omega * (duration / 1000) * p);
      frames.push({
        offset: p,
        left: `${to.x + dx * factor}px`,
        top: `${to.y + dy * factor}px`,
        width: `${to.w + dw * factor}px`,
        height: `${to.h + dh * factor}px`,
      });
    }
    return { frames, duration };
  }

  function startGeometryAnimation(id, from, to, options) {
    const { token, onDone, exit = false, stiffness } = options;
    const el = winEls.get(id);
    const inner = innerEls.get(id);

    const cs = getComputedStyle(el);
    const borderW = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const borderH = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);

    inner.style.width = `${Math.max(0, Math.max(from.w, to.w) - borderW)}px`;
    inner.style.height = `${Math.max(0, Math.max(from.h, to.h) - borderH)}px`;

    if (!exit) setGeometry(el, to);

    const { frames, duration } = springKeyframes(
      from,
      to,
      stiffness || (exit ? SPRING.exitStiffness : SPRING.stiffness)
    );
    const anim = el.animate(frames, { duration, easing: 'linear', fill: 'both' });

    activeAnims.set(id, anim);

    anim.finished
      .then(() => {
        if (activeAnims.get(id) === anim) activeAnims.delete(id);
        if (token !== layoutToken) return;
        anim.cancel();
        inner.style.width = '';
        inner.style.height = '';
        if (onDone) onDone();
      })
      .catch(() => {
        /* animation was cancelled by a newer layout */
      });
  }

  function relayout({
    animate = true,
    stiffness = SPRING.stiffness,
    enter = {},
    exitStiffness = SPRING.exitStiffness,
  } = {}) {
    if (state.compact) return false;

    const { W, H } = stageSize();
    if (W < 2 || H < 2) return false;

    lastLayoutSig = `${W}x${H}`;

    const painted = new Map();
    WINDOW_IDS.forEach((id) => {
      const el = winEls.get(id);
      if (!el.hidden) painted.set(id, snapshot(el));
    });

    cancelAllAnimations();
    WINDOW_IDS.forEach(clearInnerSize);
    applyActiveUI();

    const targets = getTargets(W, H);
    const canAnimate = animate && !prefersReduced();
    const token = ++layoutToken;
    let started = false;

    WINDOW_IDS.forEach((id) => {
      const el = winEls.get(id);
      const target = targets[id];
      const from = painted.get(id);

      if (target) {
        el.hidden = false;
        setGeometry(el, target);

        if (!from) {
          const start = enter[id] || defaultEnterRect(target);
          if (canAnimate && rectsDiffer(start, target)) {
            started = true;
            startGeometryAnimation(id, start, target, { token, stiffness });
          }
        } else if (canAnimate && rectsDiffer(from, target)) {
          started = true;
          startGeometryAnimation(id, from, target, { token, stiffness });
        }
      } else if (from) {
        if (canAnimate) {
          const exit = exitRect(from, W);
          started = true;
          startGeometryAnimation(id, from, exit, {
            stiffness: exitStiffness,
            token,
            exit: true,
            onDone: () => {
              if (!targets[id]) {
                el.hidden = true;
                clearGeometry(el);
              }
            },
          });
        } else {
          el.hidden = true;
          clearGeometry(el);
        }
      } else {
        el.hidden = true;
        clearGeometry(el);
      }
    });

    updateEmptyState();
    updateControls();
    return started;
  }

  /* ----------------------------------------------------------------------
     Active window, empty state, controls
     ---------------------------------------------------------------------- */

  function applyActiveUI() {
    WINDOW_IDS.forEach((id) => {
      winEls.get(id).classList.toggle('is-active', state.active === id);
    });

    document.querySelectorAll('[data-open]').forEach((el) => {
      const id = el.dataset.open;
      const isCurrent = id === state.active;
      if (el.classList.contains('nav__item') || el.classList.contains('minimap__tile')) {
        el.classList.toggle('is-active', isCurrent);
        el.classList.toggle('is-closed', !isOpen(id));
        if (isCurrent) el.setAttribute('aria-current', 'true');
        else el.removeAttribute('aria-current');
      }
    });
  }

  function setActive(id, { announce = true } = {}) {
    if (id && !isOpen(id)) return;
    state.active = id;
    applyActiveUI();
    if (announce && id) announceLive(`${WINDOW_TITLES[id]} window focused.`);
  }

  function pickNextActive(excludingId) {
    const start = WINDOW_IDS.indexOf(excludingId);
    for (let step = 1; step <= WINDOW_IDS.length; step += 1) {
      const candidate = WINDOW_IDS[(start + step) % WINDOW_IDS.length];
      if (candidate !== excludingId && isOpen(candidate)) return candidate;
    }
    return null;
  }

  function updateEmptyState() {
    const hasWindows = Boolean(state.tree);
    emptyEl.hidden = hasWindows;
    stage.classList.toggle('is-empty', !hasWindows);
  }

  function updateControls() {
    WINDOW_IDS.forEach((id) => {
      const btn = winEls.get(id).querySelector('[data-action="maximize"]');
      const use = btn.querySelector('use');
      const isMax = state.maximized === id;
      use.setAttribute('href', isMax ? '#i-restore' : '#i-max');
      btn.title = isMax ? 'Restore' : 'Maximize';
      btn.setAttribute('aria-label', `${isMax ? 'Restore' : 'Maximize'} the ${WINDOW_TITLES[id]} window`);
    });
  }

  function announceLive(message) {
    window.clearTimeout(liveTimer);
    liveEl.textContent = '';
    liveTimer = window.setTimeout(() => {
      liveEl.textContent = message;
    }, 40);
  }

  /* ----------------------------------------------------------------------
     Intro sequence — opens the home window and nothing else
     ---------------------------------------------------------------------- */

  function stopIntroTimers() {
    introTimers.forEach((timer) => window.clearTimeout(timer));
    introTimers = [];
  }

  function cancelIntro() {
    stopIntroTimers();
    introRun += 1;
    state.introRunning = false;
    stage.classList.remove('is-intro');
  }

  function queueIntro(run, delay, fn) {
    introTimers.push(
      window.setTimeout(() => {
        if (run !== introRun || !state.introRunning) return;
        fn();
      }, delay)
    );
  }

  function resetDesktop() {
    cancelAllAnimations();
    layoutToken += 1;
    state.tree = null;
    state.maximized = null;
    state.active = null;

    WINDOW_IDS.forEach((id) => {
      const el = winEls.get(id);
      el.hidden = true;
      el.classList.remove('is-active');
      clearGeometry(el);
      clearInnerSize(id);
    });

    applyActiveUI();
    updateControls();
    emptyEl.hidden = true;
    stage.classList.remove('is-empty');
  }

  function runCompactIntro() {
    state.introRunning = true;
    state.tree = leaf(HOME_ID);
    state.maximized = null;
    state.active = HOME_ID;

    WINDOW_IDS.forEach((id) => {
      const el = winEls.get(id);
      el.hidden = id !== HOME_ID;
      el.classList.toggle('is-active', id === HOME_ID);
      clearGeometry(el);
      clearInnerSize(id);
    });
    applyActiveUI();
    updateControls();
    updateEmptyState();

    if (prefersReduced()) {
      state.introRunning = false;
      return;
    }

    const run = introRun;
    stage.classList.remove('is-intro');
    void stage.offsetWidth;
    stage.classList.add('is-intro');

    queueIntro(run, 620, () => {
      state.introRunning = false;
      stage.classList.remove('is-intro');
    });
  }

  function runIntro() {
    cancelIntro();
    resetDesktop();
    state.introRunning = true;

    if (state.compact) {
      runCompactIntro();
      return;
    }

    state.tree = leaf(HOME_ID);
    state.active = HOME_ID;
    applyActiveUI();

    if (prefersReduced()) {
      state.introRunning = false;
      setActive(HOME_ID, { announce: false });
      relayout({ animate: false });
      return;
    }

    const run = introRun;

    // The home window pops in from a titlebar-sized box at the centre, then
    // settles into the full desktop. Everything else stays closed until asked.
    queueIntro(run, 180, () => {
      const { W, H } = stageSize();
      const w = Math.min(320, Math.max(200, W - 32));
      const h = 40;
      const enter = {
        [HOME_ID]: { x: Math.round((W - w) / 2), y: Math.round((H - h) / 2), w, h },
      };
      setActive(HOME_ID, { announce: false });
      relayout({ animate: true, stiffness: SPRING.introStiffness, enter });
    });

    queueIntro(run, 760, () => {
      state.introRunning = false;
      stage.classList.remove('is-intro');
      if (stageSig() !== lastLayoutSig) relayout({ animate: false });
    });
  }

  function settleDesktopIntro() {
    if (!state.introRunning || state.compact) return;
    stopIntroTimers();
    introRun += 1;
    state.introRunning = false;
    stage.classList.remove('is-intro');
    state.maximized = null;
    if (!state.tree) state.tree = leaf(HOME_ID);
    setActive(isOpen(state.active) ? state.active : HOME_ID, { announce: false });
    relayout({ animate: false });
  }

  function ensureReady() {
    if (!state.introRunning) return;

    if (state.compact) {
      stopIntroTimers();
      introRun += 1;
      state.introRunning = false;
      stage.classList.remove('is-intro');
      if (!state.active || !isOpen(state.active)) {
        setActive(firstLeafId(state.tree), { announce: false });
      }
      return;
    }

    settleDesktopIntro();
  }

  /* ----------------------------------------------------------------------
     Desktop actions
     ---------------------------------------------------------------------- */

  function restoreAll() {
    if (state.introRunning) ensureReady();
    cancelIntro();
    cancelAllAnimations();
    layoutToken += 1;
    window.cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;

    const { W, H } = stageSize();
    const fitW = state.compact ? 1200 : Math.max(W, 320);
    const fitH = state.compact ? 720 : Math.max(H, 240);

    state.maximized = null;
    state.tree = leaf(HOME_ID);
    state.tree = insertLeaf(state.tree, HOME_ID, 'screen', fitW, fitH);
    state.tree = insertLeaf(state.tree, 'screen', 'cartridge', fitW, fitH);
    state.tree = insertLeaf(state.tree, 'cartridge', 'saves', fitW, fitH);
    state.tree = insertLeaf(state.tree, 'cartridge', 'settings', fitW, fitH);
    state.active = HOME_ID;
    applyActiveUI();

    if (state.compact) {
      WINDOW_IDS.forEach((id) => {
        const el = winEls.get(id);
        el.hidden = false;
        clearGeometry(el);
        clearInnerSize(id);
      });
      updateEmptyState();
      updateControls();
      winEls.get(HOME_ID).scrollIntoView({
        behavior: prefersReduced() ? 'auto' : 'smooth',
        block: 'start',
      });
    } else {
      relayout({ animate: true });
    }
    announceLive('All windows restored.');
  }

  function openWindow(id) {
    if (!WINDOW_IDS.includes(id)) return;
    ensureReady();

    if (state.compact) {
      const wasClosed = !isOpen(id);
      if (wasClosed) state.tree = insertLeaf(state.tree, state.active, id, 1280, 720);
      state.maximized = null;
      const el = winEls.get(id);
      el.hidden = false;
      setActive(id, { announce: false });
      applyActiveUI();
      updateEmptyState();
      updateControls();
      el.scrollIntoView({
        behavior: prefersReduced() ? 'auto' : 'smooth',
        block: 'start',
      });
      announceLive(`${WINDOW_TITLES[id]} window focused.`);
      return;
    }

    if (isOpen(id)) {
      setActive(id);
      return;
    }

    if (state.maximized && state.maximized !== id) state.maximized = null;

    const { W, H } = stageSize();
    state.tree = insertLeaf(state.tree, state.active, id, Math.max(W, 2), Math.max(H, 2));
    setActive(id, { announce: false });
    applyActiveUI();
    relayout({ animate: true });
    announceLive(`${WINDOW_TITLES[id]} window focused.`);
  }

  function closeWindow(id) {
    if (!isOpen(id)) return;
    ensureReady();

    if (state.compact) {
      state.tree = removeLeaf(state.tree, id);
      const el = winEls.get(id);
      el.hidden = true;
      clearGeometry(el);
      clearInnerSize(id);
      state.maximized = null;
      if (state.active === id || !isOpen(state.active)) state.active = pickNextActive(id);
      applyActiveUI();
      updateEmptyState();
      updateControls();
      return;
    }

    const wasMaximized = state.maximized === id;
    state.tree = removeLeaf(state.tree, id);
    if (wasMaximized) state.maximized = null;
    if (state.active === id || !isOpen(state.active)) {
      state.active =
        state.maximized && isOpen(state.maximized) ? state.maximized : pickNextActive(id);
    }

    applyActiveUI();
    relayout({ animate: true });
    if (wasMaximized) updateControls();

    if (state.active) {
      announceLive(`${WINDOW_TITLES[id]} window closed. ${WINDOW_TITLES[state.active]} window focused.`);
    } else {
      announceLive(`${WINDOW_TITLES[id]} window closed. Desktop empty.`);
    }
  }

  function toggleMaximize(id) {
    if (!isOpen(id)) return;
    if (state.compact) {
      openWindow(id);
      return;
    }
    ensureReady();

    if (state.maximized === id) {
      state.maximized = null;
      setActive(id, { announce: false });
      relayout({ animate: true });
      announceLive(`${WINDOW_TITLES[id]} window restored.`);
    } else {
      state.maximized = id;
      setActive(id, { announce: false });
      relayout({ animate: true });
      announceLive(`${WINDOW_TITLES[id]} window maximized.`);
    }
    updateControls();
  }

  function maximizeWindow(id) {
    if (!WINDOW_IDS.includes(id)) return;
    ensureReady();

    if (state.compact) {
      openWindow(id);
      return;
    }

    if (!isOpen(id)) {
      const { W, H } = stageSize();
      state.tree = insertLeaf(state.tree, state.active, id, Math.max(W, 2), Math.max(H, 2));
    }
    state.maximized = id;
    state.active = id;
    applyActiveUI();
    relayout({ animate: true });
    updateControls();
    announceLive(`${WINDOW_TITLES[id]} window maximized.`);
  }

  function unmaximize() {
    if (state.compact || !state.maximized) return;
    const id = state.maximized;
    state.maximized = null;
    setActive(id, { announce: false });
    relayout({ animate: true });
    updateControls();
  }

  /* ----------------------------------------------------------------------
     Gutter drag — resize adjacent tiles directly
     ---------------------------------------------------------------------- */

  function stagePoint(event) {
    const box = stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function splitters() {
    if (!state.tree || state.compact || state.maximized) return [];
    const { W, H } = stageSize();
    const out = [];
    collectSplitters(state.tree, { x: 0, y: 0, w: W, h: H }, out);
    return out;
  }

  function splitterAt(x, y) {
    return (
      splitters().find(
        ({ gutter }) =>
          x >= gutter.x &&
          x <= gutter.x + gutter.w &&
          y >= gutter.y &&
          y <= gutter.y + gutter.h
      ) || null
    );
  }

  function setResizeCursor(dir) {
    if (dir === 'row') stage.style.cursor = 'col-resize';
    else if (dir === 'col') stage.style.cursor = 'row-resize';
    else stage.style.cursor = '';
  }

  function onStagePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target !== stage) return;
    if (state.introRunning) ensureReady();
    if (state.compact || state.maximized) return;

    const point = stagePoint(event);
    const hit = splitterAt(point.x, point.y);
    if (!hit) return;

    event.preventDefault();
    splitterDrag = {
      pointerId: event.pointerId,
      node: hit.node,
      dir: hit.dir,
      usable: hit.usable,
      startLength: hit.aLen,
      start: hit.dir === 'row' ? point.x : point.y,
    };
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture may be unavailable */
    }
    setResizeCursor(hit.dir);
    document.body.classList.add(hit.dir === 'row' ? 'is-resizing-col' : 'is-resizing-row');
  }

  function onStagePointerMove(event) {
    if (splitterDrag) {
      if (event.pointerId !== splitterDrag.pointerId) return;
      const point = stagePoint(event);
      const here = splitterDrag.dir === 'row' ? point.x : point.y;
      const usable = splitterDrag.usable;
      const min = Math.min(MIN_TILE, usable / 2);
      const max = Math.max(min, usable - min);
      const next = Math.min(
        max,
        Math.max(min, splitterDrag.startLength + (here - splitterDrag.start))
      );
      if (Math.abs(next - splitterDrag.node.children[0].weight) < 0.5) return;
      splitterDrag.node.children[0].weight = next;
      splitterDrag.node.children[1].weight = Math.max(1, usable - next);
      relayout({ animate: false });
      return;
    }

    if (event.target !== stage || state.compact || state.maximized) {
      if (stage.style.cursor) setResizeCursor(null);
      return;
    }
    const point = stagePoint(event);
    const hit = splitterAt(point.x, point.y);
    setResizeCursor(hit ? hit.dir : null);
  }

  function endSplitterDrag(event) {
    if (!splitterDrag) return;
    if (event && event.pointerId !== undefined && event.pointerId !== splitterDrag.pointerId) {
      return;
    }
    try {
      stage.releasePointerCapture(splitterDrag.pointerId);
    } catch {
      /* ignore */
    }
    splitterDrag = null;
    setResizeCursor(null);
    document.body.classList.remove('is-resizing-col', 'is-resizing-row');
  }

  function onStageDoubleClick(event) {
    if (event.target !== stage || state.compact || state.maximized) return;
    const point = stagePoint(event);
    const hit = splitterAt(point.x, point.y);
    if (!hit) return;
    event.preventDefault();
    hit.node.children[0].weight = 1;
    hit.node.children[1].weight = 1;
    relayout({ animate: true });
  }

  /* ----------------------------------------------------------------------
     Events
     ---------------------------------------------------------------------- */

  function onDocumentClick(event) {
    if (state.introRunning) ensureReady();

    const opener = event.target.closest('[data-open]');
    if (opener) {
      event.preventDefault();
      openWindow(opener.dataset.open);
      return;
    }

    if (event.target.closest('#replay')) {
      runIntro();
      return;
    }

    if (event.target.closest('#restore')) {
      restoreAll();
      return;
    }

    const actionEl = event.target.closest('[data-action]');
    if (actionEl) {
      const action = actionEl.dataset.action;
      const winEl = actionEl.closest('.window');
      const id = winEl ? winEl.dataset.window : null;

      if (action === 'focus' && id) {
        if (state.active !== id) setActive(id, { announce: true });
      } else if (action === 'maximize' && id) {
        toggleMaximize(id);
      } else if (action === 'close' && id) {
        closeWindow(id);
      }
      return;
    }

    const winEl = event.target.closest('.window');
    if (winEl && !event.target.closest('a, button, input, textarea, select, label, dialog')) {
      const id = winEl.dataset.window;
      if (state.active !== id) setActive(id, { announce: true });
    }
  }

  function onKeydown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (document.querySelector('dialog[open]')) return;
    if (state.introRunning) {
      event.preventDefault();
      ensureReady();
      return;
    }
    if (state.maximized) {
      event.preventDefault();
      toggleMaximize(state.maximized);
    }
  }

  function onStageResize() {
    if (state.compact || state.introRunning) return;
    if (stageSig() === lastLayoutSig) return;
    if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      if (state.compact || state.introRunning) return;
      if (stageSig() === lastLayoutSig) return;
      relayout({ animate: true });
    });
  }

  function handleModeChange() {
    const nextCompact = compactMq.matches;
    if (nextCompact === state.compact) return;

    const wasIntroRunning = state.introRunning;
    cancelIntro();
    cancelAllAnimations();
    endSplitterDrag();
    layoutToken += 1;
    window.cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;

    if (nextCompact) {
      state.compact = true;
      state.maximized = null;
      WINDOW_IDS.forEach((id) => {
        const el = winEls.get(id);
        clearGeometry(el);
        clearInnerSize(id);
        el.hidden = !isOpen(id);
      });
      if (state.active && !isOpen(state.active)) state.active = null;
      if (!state.active) state.active = firstLeafId(state.tree);
    } else {
      state.compact = false;
      WINDOW_IDS.forEach((id) => {
        const el = winEls.get(id);
        clearGeometry(el);
        clearInnerSize(id);
        el.hidden = true;
      });
      if (state.active && !isOpen(state.active)) state.active = null;
      if (!state.active) state.active = firstLeafId(state.tree);
    }

    applyActiveUI();
    updateControls();
    updateEmptyState();

    if (wasIntroRunning) runIntro();
    else if (!nextCompact) relayout({ animate: true });
  }

  function boot() {
    WINDOW_IDS.forEach((id, index) => {
      winEls.get(id).style.setProperty('--intro-i', String(index));
    });

    document.addEventListener('click', onDocumentClick);
    document.addEventListener('keydown', onKeydown);
    compactMq.addEventListener('change', handleModeChange);

    stage.addEventListener('pointerdown', onStagePointerDown);
    stage.addEventListener('pointermove', onStagePointerMove);
    stage.addEventListener('pointerup', endSplitterDrag);
    stage.addEventListener('pointercancel', endSplitterDrag);
    stage.addEventListener('pointerleave', () => {
      if (!splitterDrag) setResizeCursor(null);
    });
    stage.addEventListener('dblclick', onStageDoubleClick);
    window.addEventListener('blur', () => endSplitterDrag());

    WINDOW_IDS.forEach((id) => {
      const grip = winEls.get(id).querySelector('.titlebar__grip');
      grip.addEventListener('dblclick', (event) => {
        event.preventDefault();
        if (state.introRunning) ensureReady();
        toggleMaximize(id);
      });
    });

    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(onStageResize);
      observer.observe(stage);
    } else {
      window.addEventListener('resize', onStageResize);
    }

    state.ready = true;

    if (document.fonts && document.fonts.ready) {
      let started = false;
      const start = () => {
        if (started) return;
        started = true;
        runIntro();
      };
      document.fonts.ready.then(start);
      window.setTimeout(start, 350);
    } else {
      runIntro();
    }
  }

  return {
    boot,
    open: openWindow,
    close: closeWindow,
    maximize: maximizeWindow,
    toggleMaximize,
    unmaximize,
    ensureReady,
    runIntro,
    announce: announceLive,
    isCompact: () => state.compact,
    isMaximized: () => Boolean(state.maximized),
    maximizedWindow: () => state.maximized,
  };
}
