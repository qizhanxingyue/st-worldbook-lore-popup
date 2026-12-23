import { MASCOT_COUNT } from './engine.js';

/** 悬浮入口与阅读器共享图片地址。离线预览内嵌同一份 WebP，正式扩展相对模块解析。 */
export function mascotURL(id) {
  const n = Number.isInteger(id) && id >= 1 && id <= MASCOT_COUNT ? id : 1;
  return globalThis.__WBLP_PREVIEW_MASCOTS__?.[n - 1]
    ?? new URL('./assets/mascots/mascot-' + n + '.webp', import.meta.url).href;
}

export function createOrb({ getSettings, saveSettings, onOpen }) {
  const root = document.createElement('div');
  root.id = 'wblp-orb-root';
  root.hidden = true;
  root.dataset.dragging = 'false';

  const button = document.createElement('button');
  button.id = 'wblp-orb';
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-controls', 'wblp-overlay');
  const image = document.createElement('img');
  image.alt = '';
  image.draggable = false;
  const badge = document.createElement('span');
  badge.id = 'wblp-orb-update';
  badge.setAttribute('aria-hidden', 'true');
  badge.hidden = true;
  const safe = document.createElement('span');
  safe.className = 'wblp-orb-insets';
  safe.setAttribute('aria-hidden', 'true');
  button.append(image, badge);
  root.append(button, safe);
  document.body.append(root);

  const clamp = (n, max = 1) => Math.max(0, Math.min(n, max));
  const widths = { small: 68, medium: 92, large: 120 };
  let position, size, random = false;
  let gesture = null, frame = null, disposed = false;
  const listeners = [];
  function listen(node, type, fn, capture = false) {
    node.addEventListener(type, fn, capture);
    listeners.push(() => node.removeEventListener(type, fn, capture));
  }

  // 以可见视口中的可移动距离为分母。仅落位、收纳或手动复位时写回，
  // 手机键盘临时改变了视口高度时，保留原有偏好。
  const observed = new Set();
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleLayout) : null;
  function bounds() {
    const vv = window.visualViewport;
    const sx = vv?.offsetLeft || 0;
    const sy = vv?.offsetTop || 0;
    const vw = vv?.width || document.documentElement.clientWidth || window.innerWidth;
    const vh = vv?.height || document.documentElement.clientHeight || window.innerHeight;
    const style = getComputedStyle(safe);
    const left = sx + (parseFloat(style.paddingLeft) || 0);
    const right = sx + vw - (parseFloat(style.paddingRight) || 0);
    let top = sy + (parseFloat(style.paddingTop) || 0) + 5;
    let bottom = sy + vh - (parseFloat(style.paddingBottom) || 0) - 5;

    const bars = document.querySelectorAll('#top-bar, #top-settings-holder, #send_form, #send_textarea, #form_sheld');
    for (const bar of observed) {
      if (!bar.isConnected) {
        resize.unobserve(bar);
        observed.delete(bar);
      }
    }
    for (const bar of bars) {
      if (resize && !observed.has(bar)) {
        resize.observe(bar);
        observed.add(bar);
      }
      const r = bar.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= left || r.left >= right ||
          r.bottom <= top || r.top >= bottom || getComputedStyle(bar).visibility === 'hidden') continue;
      if (bar.id.startsWith('top-')) {
        if (r.bottom + 49 <= bottom) top = r.bottom + 5;
      } else if (r.top - 49 >= top) {
        bottom = r.top - 5;
      }
    }
    const width = Math.max(44, Math.min(size, right - left, Math.floor((bottom - top) / 1.16)));
    const height = Math.max(44, Math.min(Math.round(width * 1.16), bottom - top));
    return { left, top, width, height, dx: Math.max(0, right - left - width), dy: Math.max(0, bottom - top - height) };
  }

  function paint(pos = position, box = bounds()) {
    const edge = pos.x === 0 ? 'left' : pos.x === 1 ? 'right' : 'free';
    const tucked = pos.tucked && edge !== 'free';
    const dormant = root.dataset.dormant === 'true';
    // 收纳时向内保留独立的完整点击区，避免负定位产生横向滚动条。
    const visible = tucked ? Math.max(44, Math.round(box.width * 0.53)) : box.width;
    const x = box.left + box.dx * pos.x + (edge === 'right' ? box.width - visible : 0);
    const y = box.top + box.dy * pos.y;
    root.dataset.edge = edge;
    root.dataset.tucked = String(tucked);
    root.style.width = visible + 'px';
    root.style.height = box.height + 'px';
    root.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    image.style.width = box.width + 'px';
    button.title = (dormant ? '世界书档案（已休眠 · 点击可重新开启）' : '打开世界书档案') +
      ' · 拖动调整位置，贴边长按' + (tucked ? '展开' : '收起');
  }

  function scheduleLayout() {
    if (frame !== null || disposed || root.hidden) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!disposed && !root.hidden && !gesture) paint();
    });
  }

  function commit(pos) {
    position = pos;
    const s = getSettings();
    s.orbX = pos.x;
    s.orbY = pos.y;
    s.orbTucked = pos.tucked;
    saveSettings();
    if (!root.hidden) paint();
  }

  function release() {
    const g = gesture;
    if (!g) return;
    gesture = null;
    clearTimeout(g.timer);
    root.dataset.dragging = 'false';
    if (button.hasPointerCapture?.(g.id)) button.releasePointerCapture(g.id);
    return g;
  }

  function cancel(ev) {
    if (!gesture || (ev?.pointerId != null && ev.pointerId !== gesture.id)) return;
    release();
    if (!root.hidden) paint();
  }

  function press(ev) {
    if (gesture || ev.button !== 0 || root.hidden) return;
    ev.preventDefault();
    const g = {
      id: ev.pointerId, x: ev.clientX, y: ev.clientY, box: bounds(),
      phase: 'press', timer: null,
    };
    gesture = g;
    try {
      button.setPointerCapture(g.id);
    } catch {
      // 部分 WebView 可能拒绝捕获。窗口上的同一套指针监听仍可完成手势。
    }
    if (position.x === 0 || position.x === 1) {
      g.timer = setTimeout(() => {
        if (gesture !== g || g.phase !== 'press') return;
        g.phase = 'hold';
        commit({ ...position, tucked: !position.tucked });
      }, 500);
    }
  }

  function move(ev) {
    const g = gesture;
    if (!g || ev.pointerId !== g.id || g.phase === 'hold') return;
    const mx = ev.clientX - g.x, my = ev.clientY - g.y;
    if (g.phase === 'press') {
      if (Math.hypot(mx, my) <= 6) return;
      clearTimeout(g.timer);
      g.phase = 'drag';
      root.dataset.dragging = 'true';
    }
    const { dx, dy } = g.box;
    g.pos = {
      x: dx ? clamp(position.x + mx / dx) : position.x,
      y: dy ? clamp(position.y + my / dy) : position.y,
      tucked: false,
    };
    paint(g.pos, g.box);
  }

  function lift(ev) {
    if (!gesture || ev.pointerId !== gesture.id) return;
    move(ev); // 某些触屏只在松手时报告最终位移。
    const g = release();
    if (g.phase === 'drag') {
      const { x } = g.pos;
      if (Math.min(x, 1 - x) * g.box.dx <= 36) g.pos.x = x < 0.5 ? 0 : 1;
      commit(g.pos);
    } else if (g.phase === 'press') {
      onOpen(button);
    }
  }

  listen(button, 'pointerdown', press);
  listen(window, 'pointermove', move, true);
  listen(window, 'pointerup', lift, true);
  listen(window, 'pointercancel', cancel, true);
  listen(button, 'lostpointercapture', cancel);
  listen(window, 'blur', cancel);
  listen(button, 'contextmenu', ev => ev.preventDefault());
  listen(button, 'click', ev => {
    ev.stopPropagation();
    ev.preventDefault();
    // 指针已在 lift 处理，只接收键盘和辅助技术发出的无指针点击。
    if (ev.detail === 0 && !ev.pointerType && !gesture && !root.hidden) onOpen(button);
  });
  listen(button, 'keydown', ev => {
    if (gesture || ev.altKey || ev.metaKey || ev.ctrlKey) return;
    const { x, y } = position;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      commit({ x: ev.key === 'ArrowLeft' ? 0 : 1, y, tucked: false });
    } else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
      commit({ ...position, y: clamp(y + (ev.key === 'ArrowUp' ? -0.05 : 0.05)) });
    } else if (ev.key === 'Home' && (x === 0 || x === 1)) {
      commit({ ...position, tucked: !position.tucked });
    } else return;
    ev.preventDefault();
  });
  listen(window, 'resize', scheduleLayout);
  listen(window, 'orientationchange', scheduleLayout);
  if (window.visualViewport) {
    listen(window.visualViewport, 'resize', scheduleLayout);
    listen(window.visualViewport, 'scroll', scheduleLayout);
  }

  function updateAriaLabel() {
    const dormant = root.dataset.dormant === 'true';
    const hasUpd = !badge.hidden;
    if (dormant) {
      button.setAttribute('aria-label', hasUpd ? '世界书档案已休眠，点击可重新开启（有新版本）' : '世界书档案已休眠，点击可重新开启');
    } else {
      button.setAttribute('aria-label', hasUpd ? '打开世界书档案，有新版本' : '打开世界书档案');
    }
  }

  function setUpdate(available) {
    badge.hidden = !available;
    updateAriaLabel();
  }

  function sync() {
    if (disposed) return;
    const s = getSettings();
    const dormant = s.pluginEnabled === false;
    root.dataset.dormant = String(dormant);
    const showing = root.hidden && s.orbEnabled;
    root.hidden = !s.orbEnabled;
    release();
    position = { x: s.orbX, y: s.orbY, tucked: s.orbTucked };
    size = widths[s.orbSize] || widths.medium;
    updateAriaLabel();
    if (root.hidden) return;
    // 抽签只在首次显示或刚开启随机时发生，普通设置刷新不会更换形象。
    if (!s.mascotRandom || !random || showing) {
      const n = s.mascotRandom ? 1 + Math.floor(Math.random() * MASCOT_COUNT) : s.mascotId;
      if (root.dataset.mascot !== String(n)) {
        root.dataset.mascot = String(n);
        image.src = mascotURL(n);
      }
    }
    random = s.mascotRandom;
    paint();
  }

  function reset() {
    release();
    commit({ x: 1, y: 0.7, tucked: false });
  }

  function destroy() {
    disposed = true;
    release();
    if (frame !== null) cancelAnimationFrame(frame);
    resize?.disconnect();
    observed.clear();
    listeners.splice(0).forEach(off => off());
    root.remove();
  }

  setUpdate(false);
  sync();
  return { sync, setUpdate, reset, destroy };
}
