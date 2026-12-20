/**
 * 世界书档案弹层 (Worldbook Lore Popup) · SillyTavern 原生第三方扩展主入口
 *
 * 特性：
 * - 纯前端显示层扩展：零 Token 消耗、不改动聊天存档、不注入提示词；
 * - 原生 SillyTavern + Tavern Helper 双通道自动读取当前角色/聊天/全局世界书全量条目；
 * - O(N) 字典树匹配 + 眼前楼层优先 + 历史楼层空闲分帧扫描 + 精准单楼层增量监听，杜绝大世界书与长存档卡顿；
 * - 内置“档案目录与条目开关管理”及古籍羊皮纸 / 夜航黑曜 / 晨光素笺三套阅读皮肤。
 */

import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  DEFAULT_SETTINGS,
  mergeSettings,
  getCardProfile,
  normalizeRawEntry,
  buildLoreDatabase,
  prepareEntryContent,
  trimQuotes,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
  compareSemver,
} from './engine.js';

const OVERLAY_ID = 'wblp-overlay';
const SETTINGS_PANEL_ID = 'wblp-extension-settings';
const GLOBAL_API_NAME = 'WorldbookLorePopup';
const REPO_HOMEPAGE = 'https://github.com/qizhanxingyue/st-worldbook-lore-popup';
const RAW_MANIFEST_BASE = 'https://raw.githubusercontent.com/qizhanxingyue/st-worldbook-lore-popup';
// 跳过代码块、按钮、链接、输入框，以及原版单卡脚本已包裹的 [data-wb-lore-link]（和平共处不重包）
const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'pre', 'code', 'textarea', 'select', 'option',
  'button', 'a', 'iframe', 'summary', '.ap-upd-wrap',
  '[contenteditable="true"]', '[data-wblp-link]', '[data-wblp-skip]',
  '[data-wb-lore-link]', '[data-wb-lore-skip]',
].join(',');

const IMMEDIATE_RECENT_FLOORS = 6;
const IDLE_BUDGET_MS = 8;

const state = {
  activated: false,
  running: false,
  streaming: false,
  mutatingDom: false,
  currentCardKey: 'default',
  currentCardLabel: '未选择角色',
  loadedBooks: [],
  rawEntries: [],
  bookCache: new Map(), // bookName -> rawEntry[]
  db: {
    entries: [],
    entryMap: new Map(),
    aliasIndex: new Map(),
    trie: null,
    stats: { totalEntries: 0, activeEntries: 0, mutedEntries: 0, keywordCount: 0 },
  },
  processedTexts: new WeakSet(),
  idleQueue: [],
  idleQueuedSet: new Set(),
  idleHandle: null,
  idleUsingRIC: false,
  timers: new Set(),
  docListeners: [],
  stListeners: [],
  observer: null,
  observedRoot: null,
  reloadSeq: 0,
  updater: {
    discovered: false,
    folderName: EXTENSION_ID,
    isGlobal: false,
    autoChecked: false,
    status: 'idle',        // 'idle' | 'checking' | 'up-to-date' | 'update-available' | 'updating' | 'updated-need-reload' | 'not-git' | 'error'
    remoteVersion: '',
    shortHash: '',
    branch: 'main',
    message: '',
  },
  modal: {
    overlay: null,
    dialog: null,
    kickerEl: null,
    backBtn: null,
    rawToggleBtn: null,
    wvBtn: null,
    dirBtn: null,
    closeBtn: null,
    titleEl: null,
    subtitleEl: null,
    bodyEl: null,
    footLeftEl: null,
    footRightEl: null,
    opener: null,
    isOpen: false,
    prevOverflow: '',
    vpCleanup: null,
    viewMode: 'entry',     // 'entry' | 'chooser' | 'directory' | 'worldview'
    currentEntryId: null,
    showingRaw: false,
    historyStack: [],      // (entryId | '::directory' | '::worldview')[]
    dirFilter: 'all',      // 'all' | 'active' | 'muted' | 'constant' | 'selective'
    dirQuery: '',
    wvMode: 'brief',       // 'brief' | 'detailed'
    wvCategory: 'all',
    wvQuery: '',
  },
};

/* ==================== 宿主上下文与设置持久化 ==================== */

function getSTContext() {
  try {
    const st = globalThis.SillyTavern;
    if (st && typeof st.getContext === 'function') return st.getContext();
  } catch {}
  return null;
}

function getHelper() {
  try {
    return globalThis.TavernHelper || null;
  } catch {
    return null;
  }
}

function getSettings() {
  const ctx = getSTContext();
  if (!ctx || !ctx.extensionSettings) {
    if (!state.fallbackSettings) state.fallbackSettings = mergeSettings(DEFAULT_SETTINGS);
    return state.fallbackSettings;
  }
  const merged = mergeSettings(ctx.extensionSettings[EXTENSION_ID]);
  ctx.extensionSettings[EXTENSION_ID] = merged;
  return merged;
}

function saveSettings() {
  const ctx = getSTContext();
  if (ctx && typeof ctx.saveSettingsDebounced === 'function') {
    ctx.saveSettingsDebounced();
  }
}

function ensureCardProfileMut(cardKey) {
  const settings = getSettings();
  const key = String(cardKey || state.currentCardKey || 'default').trim() || 'default';
  if (!settings.cardProfiles || typeof settings.cardProfiles !== 'object') {
    settings.cardProfiles = {};
  }
  const normalized = getCardProfile(settings, key);
  settings.cardProfiles[key] = normalized;
  return normalized;
}

function applyRootAttributes() {
  const settings = getSettings();
  const root = document.documentElement;
  if (!root) return;
  root.setAttribute('data-wblp-theme', settings.theme || 'parchment');
  root.setAttribute('data-wblp-underline', settings.underlineStyle || 'dotted');
  if (state.modal.overlay) {
    state.modal.overlay.setAttribute('data-theme', settings.theme || 'parchment');
    state.modal.overlay.setAttribute('data-fontsize', settings.fontSize || 'normal');
  }
}

function resolveCurrentCardIdentity() {
  const ctx = getSTContext();
  if (!ctx) return { key: 'default', label: '当前会话', charName: '角色', userName: '你' };
  const userName = ctx.name1 || ctx.username || '你';

  if (ctx.groupId && Array.isArray(ctx.groups)) {
    const grp = ctx.groups.find(g => String(g.id) === String(ctx.groupId));
    const grpName = (grp && grp.name) ? grp.name : String(ctx.groupId);
    return {
      key: `group::${ctx.groupId}`,
      label: `群聊 · ${grpName}`,
      charName: grpName,
      userName,
    };
  }

  const ch = Array.isArray(ctx.characters) && ctx.characterId !== undefined
    ? ctx.characters[ctx.characterId]
    : null;

  if (ch) {
    const idKey = ch.avatar || ch.name || String(ctx.characterId);
    return {
      key: `char::${idKey}`,
      label: ch.name || idKey,
      charName: ch.name || ctx.name2 || '角色',
      userName,
    };
  }

  return {
    key: 'default',
    label: ctx.name2 || '未选择角色',
    charName: ctx.name2 || '角色',
    userName,
  };
}

/* ==================== 双通道世界书读取（原生 ST + Tavern Helper） ==================== */

function addBookTarget(list, seen, name, roleLabel) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || seen.has(trimmed)) return;
  seen.add(trimmed);
  list.push({ name: trimmed, roleLabel });
}

async function discoverTargetWorldbooks(settings) {
  const ctx = getSTContext();
  const helper = getHelper();
  const targets = [];
  const seen = new Set();
  const srcCfg = settings.sources || DEFAULT_SETTINGS.sources;

  // 通道 1：若安装了 Tavern Helper，优先读取其封装的绑定关系
  if (helper) {
    try {
      if ((srcCfg.charPrimary || srcCfg.charAdditional) && typeof helper.getCharWorldbookNames === 'function') {
        const cw = await helper.getCharWorldbookNames('current');
        if (typeof cw === 'string') {
          if (srcCfg.charPrimary) addBookTarget(targets, seen, cw, '角色主书');
        } else if (cw && typeof cw === 'object') {
          if (srcCfg.charPrimary && cw.primary) addBookTarget(targets, seen, cw.primary, '角色主书');
          if (srcCfg.charAdditional) {
            const extra = cw.additional || cw.secondary || [];
            if (Array.isArray(extra)) extra.forEach(n => addBookTarget(targets, seen, n, '附加世界书'));
          }
        }
      }
    } catch {}

    try {
      if (srcCfg.chatBook && typeof helper.getChatWorldbookName === 'function') {
        const chatBook = await helper.getChatWorldbookName('current');
        if (chatBook) addBookTarget(targets, seen, chatBook, '聊天世界书');
      }
    } catch {}

    try {
      if (srcCfg.globalBooks && typeof helper.getGlobalWorldbookNames === 'function') {
        const globals = await helper.getGlobalWorldbookNames();
        if (Array.isArray(globals)) globals.forEach(n => addBookTarget(targets, seen, n, '全局世界书'));
      }
    } catch {}
  }

  // 通道 2：原生 SillyTavern 上下文（无酒馆助手时完全独立工作，同时补齐群聊成员主书）
  if (ctx) {
    const findCharExtraBooks = ch => {
      if (!ch || !srcCfg.charAdditional) return;
      const wiSettings = ctx.worldInfo || globalThis.world_info;
      const charLore = wiSettings && Array.isArray(wiSettings.charLore) ? wiSettings.charLore : [];
      for (const item of charLore) {
        if (!item) continue;
        if (item.name === ch.avatar || item.name === ch.name) {
          if (Array.isArray(item.extraBooks)) {
            item.extraBooks.forEach(n => addBookTarget(targets, seen, n, '附加世界书'));
          }
        }
      }
    };

    if (ctx.groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find(g => String(g.id) === String(ctx.groupId));
      const members = (grp && Array.isArray(grp.members)) ? grp.members : [];
      for (const memberAvatar of members) {
        const ch = ctx.characters.find(c => c && (c.avatar === memberAvatar || c.name === memberAvatar));
        if (!ch) continue;
        if (srcCfg.charPrimary) {
          const primary = ch?.data?.extensions?.world;
          addBookTarget(targets, seen, primary, `${ch.name || '成员'}主书`);
        }
        findCharExtraBooks(ch);
      }
    } else if (Array.isArray(ctx.characters) && ctx.characterId !== undefined) {
      const ch = ctx.characters[ctx.characterId];
      if (ch) {
        if (srcCfg.charPrimary) {
          const primary = ch?.data?.extensions?.world;
          addBookTarget(targets, seen, primary, '角色主书');
        }
        findCharExtraBooks(ch);
      }
    }

    if (srcCfg.chatBook && ctx.chatMetadata && ctx.chatMetadata.world_info) {
      addBookTarget(targets, seen, ctx.chatMetadata.world_info, '聊天世界书');
    }

    if (srcCfg.globalBooks) {
      const wiSettings = ctx.worldInfo || globalThis.world_info;
      const globalList = (wiSettings && Array.isArray(wiSettings.globalSelect))
        ? wiSettings.globalSelect
        : (Array.isArray(globalThis.selected_world_info) ? globalThis.selected_world_info : null);
      if (globalList) {
        globalList.forEach(n => addBookTarget(targets, seen, n, '全局世界书'));
      } else {
        const domOpts = document.querySelectorAll('#world_info option:checked');
        domOpts.forEach(opt => {
          const text = (opt.textContent || '').trim();
          if (text && text !== '--- None ---') addBookTarget(targets, seen, text, '全局世界书');
        });
      }
    }
  }

  return targets;
}

async function fetchWorldbookRawEntries(bookName, useCache = true) {
  if (!bookName) return [];
  if (useCache && state.bookCache.has(bookName)) {
    return state.bookCache.get(bookName);
  }

  const helper = getHelper();
  if (helper && typeof helper.getWorldbook === 'function') {
    try {
      const res = await helper.getWorldbook(bookName);
      const arr = Array.isArray(res) ? res : (res && Array.isArray(res.entries) ? res.entries : null);
      if (arr) {
        state.bookCache.set(bookName, arr);
        return arr;
      }
    } catch {}
  }

  const ctx = getSTContext();
  const headers = {
    ...(ctx && typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {}),
    'Content-Type': 'application/json',
  };

  try {
    const resp = await fetch('/api/worldinfo/get', {
      method: 'POST',
      headers,
      body: JSON.stringify({ name: bookName }),
    });
    if (resp.ok) {
      const data = await resp.json();
      let arr = [];
      if (Array.isArray(data)) arr = data;
      else if (data && Array.isArray(data.entries)) arr = data.entries;
      else if (data && data.entries && typeof data.entries === 'object') arr = Object.values(data.entries);
      state.bookCache.set(bookName, arr);
      return arr;
    }
  } catch {}

  return [];
}

function readEmbeddedCharacterBookFallback(ctx) {
  if (!ctx || !Array.isArray(ctx.characters) || ctx.characterId === undefined) return null;
  const ch = ctx.characters[ctx.characterId];
  const cb = ch && ch.data && ch.data.character_book;
  if (!cb || !cb.entries) return null;
  const entries = Array.isArray(cb.entries)
    ? cb.entries
    : (typeof cb.entries === 'object' ? Object.values(cb.entries) : []);
  if (!entries.length) return null;
  return {
    bookName: cb.name || `${ch.name || '角色'}内置世界书`,
    entries,
  };
}

async function reloadWorldbooks(clearCache = false) {
  if (!state.running) return;
  const seq = ++state.reloadSeq;
  if (clearCache) state.bookCache.clear();

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  state.currentCardKey = identity.key;
  state.currentCardLabel = identity.label;

  const targets = await discoverTargetWorldbooks(settings);
  if (seq !== state.reloadSeq || !state.running) return;

  const normalized = [];
  const loadedBooks = [];

  for (const target of targets) {
    const rawList = await fetchWorldbookRawEntries(target.name, !clearCache);
    if (seq !== state.reloadSeq || !state.running) return;
    if (rawList.length) {
      loadedBooks.push({ name: target.name, roleLabel: target.roleLabel, count: rawList.length });
      rawList.forEach((raw, idx) => {
        const item = normalizeRawEntry(raw, target.name, idx);
        if (item) normalized.push(item);
      });
    }
  }

  // 若外部世界书一本书都没读到，且勾选了角色主世界书，则回退读取角色卡内置的 character_book
  if (!normalized.length && settings.sources?.charPrimary) {
    const embedded = readEmbeddedCharacterBookFallback(getSTContext());
    if (embedded) {
      loadedBooks.push({ name: embedded.bookName, roleLabel: '卡片内置', count: embedded.entries.length });
      embedded.entries.forEach((raw, idx) => {
        const item = normalizeRawEntry(raw, embedded.bookName, idx);
        if (item) normalized.push(item);
      });
    }
  }

  state.loadedBooks = loadedBooks;
  state.rawEntries = normalized;
  rebuildDatabaseAndRelink();
}

function rebuildDatabaseAndRelink() {
  const settings = getSettings();
  applyRootAttributes();
  state.db = buildLoreDatabase(state.rawEntries, settings, state.currentCardKey);
  updateSettingsPanelUI();
  relinkAllMessages();
  if (state.modal.isOpen) {
    if (state.modal.viewMode === 'directory') renderDirectoryView();
    else if (state.modal.viewMode === 'worldview') renderWorldviewView();
  }
}

/* ==================== 高性能防卡顿 DOM 扫描与增量队列 ==================== */

function isHostStreaming() {
  if (state.streaming) return true;
  try {
    if (globalThis.is_send_press === true) return true;
    const stopBtn = document.getElementById('mes_stop');
    if (stopBtn && stopBtn.offsetParent !== null && !stopBtn.hidden) return true;
    if (document.querySelector('#chat .mes.streaming')) return true;
  } catch {}
  return false;
}

function shouldProcessMesText(mesText, ctx) {
  if (!mesText || !mesText.isConnected) return false;
  const mes = mesText.closest ? mesText.closest('.mes') : null;
  if (!mes) return true;
  const idAttr = mes.getAttribute('mesid');
  const id = idAttr !== null ? Number(idAttr) : NaN;
  if (ctx && Array.isArray(ctx.chat) && Number.isFinite(id) && ctx.chat[id]) {
    if (ctx.chat[id].is_user || ctx.chat[id].is_system) return false;
    return true;
  }
  if (mes.getAttribute('is_user') === 'true') return false;
  if (mes.getAttribute('is_system') === 'true') return false;
  if (mes.classList && mes.classList.contains('user-mes')) return false;
  return true;
}

function wrapTextNode(textNode, trie) {
  const text = textNode.nodeValue || '';
  if (text.length < 2) return;
  const matches = trie.scan(text);
  if (!matches.length) return;

  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of matches) {
    if (m.start > last) {
      const plain = document.createTextNode(text.slice(last, m.start));
      state.processedTexts.add(plain);
      frag.appendChild(plain);
    }
    const span = document.createElement('span');
    span.setAttribute('data-wblp-link', m.alias);
    span.setAttribute('role', 'button');
    span.setAttribute('tabindex', '0');
    span.setAttribute('aria-haspopup', 'dialog');
    span.setAttribute('aria-label', `${m.alias}，查看世界书档案`);
    span.setAttribute('title', '点击查看世界书档案');
    span.textContent = text.slice(m.start, m.end);
    if (span.firstChild) state.processedTexts.add(span.firstChild);
    frag.appendChild(span);
    last = m.end;
  }
  if (last < text.length) {
    const tail = document.createTextNode(text.slice(last));
    state.processedTexts.add(tail);
    frag.appendChild(tail);
  }
  if (textNode.parentNode) {
    textNode.parentNode.replaceChild(frag, textNode);
  }
}

function scanSingleMesText(mesText) {
  const settings = getSettings();
  const trie = state.db.trie;
  if (!settings.enabled || !trie || !trie.size || !mesText || !mesText.isConnected) return;

  const walker = document.createTreeWalker(mesText, NodeFilter.SHOW_TEXT, null);
  const targets = [];
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.trim() && !state.processedTexts.has(node)) {
      const parent = node.parentElement;
      if (parent && typeof parent.closest === 'function' && !parent.closest(SKIP_SELECTOR)) {
        targets.push(node);
      }
    }
    node = walker.nextNode();
  }

  if (!targets.length) return;
  state.mutatingDom = true;
  try {
    for (const textNode of targets) {
      if (!textNode.isConnected) continue;
      state.processedTexts.add(textNode);
      wrapTextNode(textNode, trie);
    }
  } finally {
    state.mutatingDom = false;
  }
}

function cancelIdleQueue() {
  if (state.idleHandle !== null) {
    if (state.idleUsingRIC && typeof globalThis.cancelIdleCallback === 'function') {
      globalThis.cancelIdleCallback(state.idleHandle);
    } else {
      clearTimeout(state.idleHandle);
    }
    state.idleHandle = null;
  }
  state.idleQueue.length = 0;
  state.idleQueuedSet.clear();
}

function scheduleIdleDrain() {
  if (state.idleHandle !== null || !state.idleQueue.length) return;

  const runBatch = deadline => {
    state.idleHandle = null;
    if (!state.running || !getSettings().enabled) {
      cancelIdleQueue();
      return;
    }
    if (isHostStreaming()) {
      // 流式输出中暂缓，稍后再试
      const t = setTimeout(() => {
        state.timers.delete(t);
        scheduleIdleDrain();
      }, 240);
      state.timers.add(t);
      return;
    }

    const start = performance.now();
    const ctx = getSTContext();
    let processedCount = 0;

    while (state.idleQueue.length > 0) {
      const el = state.idleQueue.shift();
      state.idleQueuedSet.delete(el);
      if (shouldProcessMesText(el, ctx)) {
        scanSingleMesText(el);
      }
      processedCount++;
      const elapsed = performance.now() - start;
      const outOfTime = deadline && typeof deadline.timeRemaining === 'function'
        ? (deadline.timeRemaining() < 2 && processedCount >= 2)
        : (elapsed >= IDLE_BUDGET_MS && processedCount >= 2);
      if (outOfTime) break;
    }

    if (state.idleQueue.length > 0) {
      scheduleIdleDrain();
    }
  };

  if (typeof globalThis.requestIdleCallback === 'function') {
    state.idleUsingRIC = true;
    state.idleHandle = globalThis.requestIdleCallback(runBatch, { timeout: 300 });
  } else {
    state.idleUsingRIC = false;
    state.idleHandle = setTimeout(() => runBatch(null), 16);
  }
}

function enqueueMesText(mesText, immediate = false) {
  if (!state.running || !getSettings().enabled || !mesText) return;
  if (immediate && !isHostStreaming()) {
    if (shouldProcessMesText(mesText, getSTContext())) {
      scanSingleMesText(mesText);
    }
    return;
  }
  if (!state.idleQueuedSet.has(mesText)) {
    state.idleQueuedSet.add(mesText);
    state.idleQueue.push(mesText);
  }
  scheduleIdleDrain();
}

/**
 * 扫描当前聊天区：最新 6 层（屏幕可视区）立即完成，更早的历史楼层按倒序放入空闲帧分批补齐
 */
function scanAllChatFloors() {
  if (!state.running || !getSettings().enabled) return;
  const trie = state.db.trie;
  if (!trie || !trie.size) return;

  const chat = document.getElementById('chat');
  if (!chat) return;
  const allNodes = [...chat.querySelectorAll('.mes_text')];
  if (!allNodes.length) return;

  const ctx = getSTContext();
  const recentStart = Math.max(0, allNodes.length - IMMEDIATE_RECENT_FLOORS);

  if (!isHostStreaming()) {
    for (let i = allNodes.length - 1; i >= recentStart; i--) {
      const el = allNodes[i];
      if (shouldProcessMesText(el, ctx)) scanSingleMesText(el);
    }
  } else {
    for (let i = allNodes.length - 1; i >= recentStart; i--) {
      enqueueMesText(allNodes[i], false);
    }
  }

  // 更早的历史楼层从近到远塞入空闲分帧队列
  for (let i = recentStart - 1; i >= 0; i--) {
    enqueueMesText(allNodes[i], false);
  }
}

function unwrapAllLinks() {
  const links = document.querySelectorAll('#chat [data-wblp-link]');
  if (!links.length) return;
  state.mutatingDom = true;
  try {
    const parentsToNormalize = new Set();
    for (const link of links) {
      const parent = link.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(link.textContent || ''), link);
      parentsToNormalize.add(parent);
    }
    // 合并相邻纯文本节点，确保重新建链时跨词不断裂
    for (const parent of parentsToNormalize) {
      try { parent.normalize(); } catch {}
    }
  } finally {
    state.mutatingDom = false;
  }
}

function relinkAllMessages() {
  cancelIdleQueue();
  unwrapAllLinks();
  state.processedTexts = new WeakSet();
  if (state.running && getSettings().enabled) {
    scanAllChatFloors();
  }
}

/* ==================== 档案阅读器与目录管理模态框 ==================== */

function isTouchDevice() {
  try {
    return Boolean(globalThis.matchMedia && globalThis.matchMedia('(pointer: coarse)').matches);
  } catch {
    return false;
  }
}

function syncModalViewport() {
  const overlay = state.modal.overlay;
  const dialog = state.modal.dialog;
  if (!overlay || !dialog) return;
  try {
    const vv = globalThis.visualViewport;
    const vpTop = vv ? Math.max(0, Math.round(vv.offsetTop)) : 0;
    const vpLeft = vv ? Math.max(0, Math.round(vv.offsetLeft)) : 0;
    const vpW = (vv && vv.width) ? Math.round(vv.width) : (globalThis.innerWidth || document.documentElement.clientWidth || 360);
    const vpH = (vv && vv.height) ? Math.round(vv.height) : (globalThis.innerHeight || document.documentElement.clientHeight || 640);
    const isMobile = vpW <= 600;

    let topBarClear = 0;
    const tb = document.getElementById('top-bar') || document.getElementById('top-settings-holder');
    if (tb) {
      const r = tb.getBoundingClientRect();
      if (r.height > 0 && r.height < 120 && r.top >= -4 && r.top < 40) {
        topBarClear = Math.round(r.bottom);
      }
    }

    const padX = isMobile ? 10 : 16;
    const padTop = isMobile ? Math.max(20, Math.min(topBarClear + 10, 68)) : 20;
    const padBottom = isMobile ? 20 : 20;

    overlay.style.top = `${vpTop}px`;
    overlay.style.left = `${vpLeft}px`;
    overlay.style.width = `${vpW}px`;
    overlay.style.height = `${vpH}px`;
    overlay.style.padding = `${padTop}px ${padX}px ${padBottom}px`;

    const availH = Math.max(240, vpH - padTop - padBottom);
    const maxH = isMobile ? Math.min(availH, Math.round(vpH * 0.82)) : Math.min(availH, 800);
    dialog.style.maxHeight = `${maxH}px`;
    dialog.style.width = `${Math.max(250, Math.min(650, vpW - padX * 2))}px`;
  } catch {}
}

function bindModalViewport() {
  if (state.modal.vpCleanup) return;
  const onResize = () => { if (state.modal.isOpen) syncModalViewport(); };
  globalThis.addEventListener('resize', onResize, { passive: true });
  if (globalThis.visualViewport) {
    globalThis.visualViewport.addEventListener('resize', onResize, { passive: true });
    globalThis.visualViewport.addEventListener('scroll', onResize, { passive: true });
  }
  state.modal.vpCleanup = () => {
    globalThis.removeEventListener('resize', onResize);
    if (globalThis.visualViewport) {
      globalThis.visualViewport.removeEventListener('resize', onResize);
      globalThis.visualViewport.removeEventListener('scroll', onResize);
    }
    state.modal.vpCleanup = null;
  };
}

function ensureModal() {
  if (state.modal.overlay && state.modal.overlay.isConnected) return;
  const existing = document.getElementById(OVERLAY_ID);
  if (existing) existing.remove();

  const settings = getSettings();
  const overlay = document.createElement('div');
  overlay.id = OVERLAY_ID;
  overlay.hidden = true;
  overlay.setAttribute('data-theme', settings.theme || 'parchment');
  overlay.setAttribute('data-fontsize', settings.fontSize || 'normal');

  const dialog = document.createElement('div');
  dialog.className = 'wblp-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'wblp-dialog-title');
  dialog.setAttribute('tabindex', '-1');

  const head = document.createElement('header');
  head.className = 'wblp-head';

  const headTop = document.createElement('div');
  headTop.className = 'wblp-head-top';

  const kicker = document.createElement('div');
  kicker.className = 'wblp-kicker';

  const actions = document.createElement('div');
  actions.className = 'wblp-head-actions';

  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'wblp-action-btn';
  backBtn.textContent = '← 返回';
  backBtn.hidden = true;
  backBtn.addEventListener('click', () => {
    const prevTarget = state.modal.historyStack.pop();
    if (!prevTarget) return;
    if (prevTarget === '::worldview') {
      openWorldviewModal(state.modal.opener);
    } else if (prevTarget === '::directory') {
      openDirectoryModal(state.modal.opener);
    } else if (state.db.entryMap.has(prevTarget)) {
      showEntryById(prevTarget, state.modal.opener, false);
    }
  });

  const rawToggleBtn = document.createElement('button');
  rawToggleBtn.type = 'button';
  rawToggleBtn.className = 'wblp-action-btn';
  rawToggleBtn.textContent = '查看原文';
  rawToggleBtn.hidden = true;
  rawToggleBtn.addEventListener('click', () => {
    state.modal.showingRaw = !state.modal.showingRaw;
    if (state.modal.currentEntryId) {
      renderCurrentEntryBody();
    }
  });

  const wvBtn = document.createElement('button');
  wvBtn.type = 'button';
  wvBtn.className = 'wblp-action-btn';
  wvBtn.textContent = '世界观';
  wvBtn.addEventListener('click', () => {
    if (state.modal.viewMode === 'entry' && state.modal.currentEntryId) {
      state.modal.historyStack.push(state.modal.currentEntryId);
    }
    openWorldviewModal(state.modal.opener);
  });

  const dirBtn = document.createElement('button');
  dirBtn.type = 'button';
  dirBtn.className = 'wblp-action-btn';
  dirBtn.textContent = '目录';
  dirBtn.addEventListener('click', () => {
    if (state.modal.viewMode === 'entry' && state.modal.currentEntryId) {
      state.modal.historyStack.push(state.modal.currentEntryId);
    }
    openDirectoryModal(state.modal.opener);
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'wblp-close';
  closeBtn.setAttribute('aria-label', '关闭弹窗');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => closeModal());

  actions.append(backBtn, rawToggleBtn, wvBtn, dirBtn, closeBtn);
  headTop.append(kicker, actions);

  const titleEl = document.createElement('h2');
  titleEl.className = 'wblp-title';
  titleEl.id = 'wblp-dialog-title';

  const subtitleEl = document.createElement('div');
  subtitleEl.className = 'wblp-subtitle';
  subtitleEl.hidden = true;

  head.append(headTop, titleEl, subtitleEl);

  const body = document.createElement('div');
  body.className = 'wblp-body';
  body.setAttribute('tabindex', '0');
  body.setAttribute('aria-label', '档案内容');

  const foot = document.createElement('footer');
  foot.className = 'wblp-foot';
  const footLeft = document.createElement('span');
  const footRight = document.createElement('span');
  foot.append(footLeft, footRight);

  dialog.append(head, body, foot);
  overlay.appendChild(dialog);

  overlay.addEventListener('click', ev => {
    if (ev.target === overlay) {
      closeModal();
      return;
    }

    const chooseBtn = closestFromTarget(ev.target, '[data-wblp-choose]');
    if (chooseBtn) {
      ev.preventDefault();
      const entryId = chooseBtn.getAttribute('data-wblp-choose');
      if (entryId) showEntryById(entryId, state.modal.opener, false);
      return;
    }

    const innerLink = closestFromTarget(ev.target, '[data-wblp-inner]');
    if (innerLink) {
      ev.preventDefault();
      const alias = innerLink.getAttribute('data-wblp-inner');
      if (alias) activateAlias(alias, state.modal.opener, state.modal.currentEntryId);
    }
  });

  (document.documentElement || document.body).appendChild(overlay);
  Object.assign(state.modal, {
    overlay,
    dialog,
    kickerEl: kicker,
    backBtn,
    rawToggleBtn,
    wvBtn,
    dirBtn,
    closeBtn,
    titleEl,
    subtitleEl,
    bodyEl: body,
    footLeftEl: footLeft,
    footRightEl: footRight,
  });
}

function openModalShell(opener) {
  ensureModal();
  applyRootAttributes();
  const m = state.modal;
  if (!m.overlay) return;
  if (!m.isOpen) {
    m.opener = opener || null;
    m.prevOverflow = document.body ? document.body.style.overflow : '';
    if (document.body) document.body.style.overflow = 'hidden';
    m.overlay.hidden = false;
    m.isOpen = true;
    syncModalViewport();
    bindModalViewport();
  } else if (opener) {
    m.opener = opener;
    syncModalViewport();
  }
}

function closeModal() {
  const m = state.modal;
  if (!m.isOpen) return;
  const opener = m.opener;
  m.isOpen = false;
  m.historyStack = [];
  m.currentEntryId = null;
  if (m.vpCleanup) m.vpCleanup();
  if (m.overlay) m.overlay.hidden = true;
  if (m.bodyEl) m.bodyEl.textContent = '';
  if (document.body) document.body.style.overflow = m.prevOverflow || '';
  m.opener = null;
  if (!isTouchDevice() && opener && opener.isConnected && typeof opener.focus === 'function') {
    try { opener.focus({ preventScroll: true }); } catch {}
  }
}

/* ---------- 安全富文本排版 + 弹窗内关联词互跳 ---------- */

function appendInlineWithLinks(parent, text, currentEntryId) {
  const settings = getSettings();
  const trie = (settings.enableInnerLinks && state.db.trie && currentEntryId) ? state.db.trie : null;
  const excludeSet = currentEntryId ? new Set([currentEntryId]) : null;

  const appendPlainWithInnerLinks = segment => {
    if (!segment) return;
    if (!trie) {
      parent.appendChild(document.createTextNode(segment));
      return;
    }
    const hits = trie.scan(segment, excludeSet);
    if (!hits.length) {
      parent.appendChild(document.createTextNode(segment));
      return;
    }
    let pos = 0;
    for (const h of hits) {
      if (h.start > pos) {
        parent.appendChild(document.createTextNode(segment.slice(pos, h.start)));
      }
      const span = document.createElement('span');
      span.className = 'wblp-inner-link';
      span.setAttribute('data-wblp-inner', h.alias);
      span.setAttribute('role', 'button');
      span.setAttribute('tabindex', '0');
      span.setAttribute('title', `跳转查看：${h.alias}`);
      span.textContent = segment.slice(h.start, h.end);
      parent.appendChild(span);
      pos = h.end;
    }
    if (pos < segment.length) {
      parent.appendChild(document.createTextNode(segment.slice(pos)));
    }
  };

  const src = String(text || '');
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) appendPlainWithInnerLinks(src.slice(last, m.index));
    const token = m[0];
    if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      appendPlainWithInnerLinks.call(null, ''); // 保持结构清晰
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    }
    last = m.index + token.length;
  }
  if (last < src.length) appendPlainWithInnerLinks(src.slice(last));
}

function renderRichLoreText(container, text, currentEntryId) {
  container.textContent = '';
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let list = null;
  let inFence = false;
  let fenceLines = [];

  const closeList = () => { list = null; };
  const flushFence = () => {
    if (!fenceLines.length) return;
    const pre = document.createElement('pre');
    pre.className = 'wblp-codeblock';
    pre.textContent = fenceLines.join('\n');
    container.appendChild(pre);
    fenceLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      closeList();
      if (inFence) {
        flushFence();
        inFence = false;
      } else {
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      fenceLines.push(rawLine);
      continue;
    }

    if (!trimmed) {
      closeList();
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (heading) {
      closeList();
      const level = Math.min(6, heading[1].length + 2);
      const h = document.createElement(`h${level}`);
      appendInlineWithLinks(h, heading[2], currentEntryId);
      container.appendChild(h);
      continue;
    }

    const section = /^【(.+)】$/.exec(trimmed);
    if (section) {
      closeList();
      const div = document.createElement('div');
      div.className = 'wblp-section';
      appendInlineWithLinks(div, section[0], currentEntryId);
      container.appendChild(div);
      continue;
    }

    if (/^-{3,}$/.test(trimmed)) {
      closeList();
      container.appendChild(document.createElement('hr'));
      continue;
    }

    const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      if (!list || list.tagName !== 'UL') {
        list = document.createElement('ul');
        container.appendChild(list);
      }
      const li = document.createElement('li');
      appendInlineWithLinks(li, ulMatch[1], currentEntryId);
      list.appendChild(li);
      continue;
    }

    const olMatch = /^\d+[.、)]\s*(.+)$/.exec(trimmed);
    if (olMatch) {
      if (!list || list.tagName !== 'OL') {
        list = document.createElement('ol');
        container.appendChild(list);
      }
      const li = document.createElement('li');
      appendInlineWithLinks(li, olMatch[1], currentEntryId);
      list.appendChild(li);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      closeList();
      const q = document.createElement('blockquote');
      appendInlineWithLinks(q, quote[1], currentEntryId);
      container.appendChild(q);
      continue;
    }

    closeList();
    const p = document.createElement('p');
    appendInlineWithLinks(p, trimmed, currentEntryId);
    container.appendChild(p);
  }

  if (inFence) flushFence();
  if (!container.childNodes.length) {
    const empty = document.createElement('div');
    empty.className = 'wblp-empty';
    empty.textContent = '该条目暂无正文内容。';
    container.appendChild(empty);
  }
}

function renderCurrentEntryBody() {
  const m = state.modal;
  const entry = state.db.entryMap.get(m.currentEntryId);
  if (!entry || !m.bodyEl) return;

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  const prepared = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: settings.cleanPromptNoise && !m.showingRaw,
  });

  // 只有当条目确实含有被清洗掉的模板/标签噪声时，才展示“查看原文/净读视图”切换按钮
  const probeClean = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: true,
  });

  if (settings.cleanPromptNoise && probeClean.hasCleanedDiff) {
    m.rawToggleBtn.hidden = false;
    m.rawToggleBtn.textContent = m.showingRaw ? '净读视图' : '查看原文';
  } else {
    m.rawToggleBtn.hidden = true;
  }

  renderRichLoreText(m.bodyEl, m.showingRaw ? probeClean.rawText : prepared.text, entry.id);
  m.bodyEl.scrollTop = 0;
}

function formatBookDisplayName(bookName) {
  const raw = String(bookName || '').trim();
  if (!raw) return '世界书档案';
  // 精简酒馆自动生成的聊天世界书毫秒时间戳（如 "角色名 - 2026-12-20@10h17m35s601ms" -> "角色名（聊天书）"）
  const cleaned = raw.replace(/\s*-\s*\d{4}-\d{1,2}-\d{1,2}@\d{1,2}h\s*\d{1,2}m\s*\d{1,2}s(?:\s*\d+ms)?$/i, '');
  if (cleaned && cleaned !== raw) {
    return `${cleaned}（聊天书）`;
  }
  return raw;
}

function showEntryById(entryId, opener, pushCurrentToHistory = false) {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;

  const m = state.modal;
  if (pushCurrentToHistory && m.isOpen && m.viewMode === 'entry' && m.currentEntryId && m.currentEntryId !== entryId) {
    m.historyStack.push(m.currentEntryId);
  }

  openModalShell(opener);
  m.viewMode = 'entry';
  m.currentEntryId = entryId;
  m.showingRaw = false;

  const kickerParts = [formatBookDisplayName(entry.bookName)];
  if (entry.category) kickerParts.push(entry.category);
  kickerParts.push(entry.strategyType === 'constant' ? '常驻设定' : '触发词条');
  m.kickerEl.textContent = kickerParts.join(' · ');
  m.kickerEl.title = entry.bookName || '';

  m.backBtn.hidden = m.historyStack.length === 0;
  m.wvBtn.hidden = false;
  m.dirBtn.hidden = false;
  m.titleEl.textContent = entry.title;

  const otherNames = [...new Set([...entry.parts.slice(1), ...entry.aliases, ...entry.derivedAliases])]
    .filter(n => n && n !== entry.title)
    .slice(0, 8);
  if (otherNames.length) {
    m.subtitleEl.textContent = `关联词：${otherNames.join(' / ')}`;
    m.subtitleEl.hidden = false;
  } else {
    m.subtitleEl.textContent = '';
    m.subtitleEl.hidden = true;
  }

  m.footLeftEl.textContent = '资料取自当前绑定世界书，纯本地展示，不消耗模型上下文。';
  m.footRightEl.textContent = entry.linkActive ? '正文画线：已开启' : `正文画线：已静默（${entry.muteReason || '未启用'}）`;

  renderCurrentEntryBody();
  syncModalViewport();
  if (!isTouchDevice() && m.closeBtn) {
    try { m.closeBtn.focus({ preventScroll: true }); } catch {}
  }
}

function openChooserModal(alias, candidateIds, opener) {
  openModalShell(opener);
  const m = state.modal;
  m.viewMode = 'chooser';
  m.currentEntryId = null;
  m.backBtn.hidden = m.historyStack.length === 0;
  m.rawToggleBtn.hidden = true;
  m.wvBtn.hidden = false;
  m.dirBtn.hidden = false;

  m.kickerEl.textContent = '同名档案选择';
  m.titleEl.textContent = alias;
  m.subtitleEl.textContent = `共有 ${candidateIds.length} 条世界书档案匹配该词，请选择要查阅的条目：`;
  m.subtitleEl.hidden = false;

  m.bodyEl.textContent = '';
  const ul = document.createElement('ul');
  ul.className = 'wblp-choices';

  for (const id of candidateIds) {
    const entry = state.db.entryMap.get(id);
    if (!entry) continue;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wblp-choice-btn';
    btn.setAttribute('data-wblp-choose', entry.id);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'wblp-choice-name';
    nameSpan.textContent = entry.fullName;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'wblp-choice-meta';
    metaSpan.textContent = [formatBookDisplayName(entry.bookName), entry.category].filter(Boolean).join(' · ');
    metaSpan.title = entry.bookName || '';

    btn.append(nameSpan, metaSpan);
    li.appendChild(btn);
    ul.appendChild(li);
  }

  m.bodyEl.appendChild(ul);
  m.bodyEl.scrollTop = 0;
  m.footLeftEl.textContent = '提示：可在“档案目录”中关闭不需要参与画线的同名条目。';
  m.footRightEl.textContent = '';
  syncModalViewport();
}

function activateAlias(alias, opener, fromEntryId = null) {
  const trimmed = String(alias || '').trim();
  if (!trimmed) return;
  let candidates = (state.db.aliasIndex.get(trimmed) || []).filter(id => id !== fromEntryId);
  if (!candidates.length) return;

  // 若有多个候选，优先精确匹配显示标题的条目
  if (candidates.length > 1) {
    const exact = candidates.filter(id => {
      const e = state.db.entryMap.get(id);
      return e && (e.title === trimmed || e.display === trimmed);
    });
    if (exact.length === 1) candidates = exact;
  }

  if (candidates.length === 1) {
    showEntryById(candidates[0], opener, Boolean(fromEntryId));
  } else {
    if (fromEntryId) state.modal.historyStack.push(fromEntryId);
    openChooserModal(trimmed, candidates, opener);
  }
}

/* ---------- 档案目录 & 单条目开关管理视图 ---------- */

function toggleSingleEntryOverride(entryId) {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;
  const profile = ensureCardProfileMut(state.currentCardKey);
  const nextActive = !entry.linkActive;
  profile.entryOverrides[entryId] = nextActive ? 'on' : 'off';
  saveSettings();
  rebuildDatabaseAndRelink();
}

function resetCardEntryOverrides() {
  const profile = ensureCardProfileMut(state.currentCardKey);
  profile.entryOverrides = {};
  saveSettings();
  rebuildDatabaseAndRelink();
}

function renderDirectoryView() {
  const m = state.modal;
  if (!m.bodyEl) return;

  const entries = state.db.entries;
  const stats = state.db.stats;
  const profile = getCardProfile(getSettings(), state.currentCardKey);
  const hasManualOverrides = Object.keys(profile.entryOverrides || {}).length > 0;

  m.kickerEl.textContent = `档案目录 · ${state.currentCardLabel}`;
  m.titleEl.textContent = '世界书条目总览与画线开关';
  m.subtitleEl.textContent = `共收录 ${stats.totalEntries} 条设定（已开启画线 ${stats.activeEntries} 条，已静默 ${stats.mutedEntries} 条，合计 ${stats.keywordCount} 个可点击词）`;
  m.subtitleEl.hidden = false;
  m.backBtn.hidden = m.historyStack.length === 0;
  m.rawToggleBtn.hidden = true;
  m.wvBtn.hidden = false;
  m.dirBtn.hidden = true;

  m.bodyEl.textContent = '';

  const toolbar = document.createElement('div');
  toolbar.className = 'wblp-dir-toolbar';

  const searchRow = document.createElement('div');
  searchRow.className = 'wblp-dir-search-row';

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'wblp-dir-search';
  searchInput.placeholder = '搜索条目标题、触发词、分类或所属世界书…';
  searchInput.value = m.dirQuery || '';

  searchRow.appendChild(searchInput);
  if (hasManualOverrides) {
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'wblp-toggle-btn';
    resetBtn.textContent = '恢复默认判断';
    resetBtn.addEventListener('click', () => resetCardEntryOverrides());
    searchRow.appendChild(resetBtn);
  }

  const filterRow = document.createElement('div');
  filterRow.className = 'wblp-dir-filters';
  const filters = [
    ['all', `全部 (${stats.totalEntries})`],
    ['active', `已画线 (${stats.activeEntries})`],
    ['muted', `已静默 (${stats.mutedEntries})`],
    ['constant', `蓝灯常驻 (${entries.filter(e => e.strategyType === 'constant').length})`],
    ['selective', `绿灯触发 (${entries.filter(e => e.strategyType !== 'constant').length})`],
  ];

  const listWrap = document.createElement('div');
  listWrap.className = 'wblp-choices';

  const renderListItems = () => {
    listWrap.textContent = '';
    const q = (m.dirQuery || '').trim().toLowerCase();
    const filtered = entries.filter(e => {
      if (m.dirFilter === 'active' && !e.linkActive) return false;
      if (m.dirFilter === 'muted' && e.linkActive) return false;
      if (m.dirFilter === 'constant' && e.strategyType !== 'constant') return false;
      if (m.dirFilter === 'selective' && e.strategyType === 'constant') return false;
      if (!q) return true;
      return (
        e.fullName.toLowerCase().includes(q) ||
        e.bookName.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q) ||
        e.aliases.some(a => a.toLowerCase().includes(q)) ||
        e.derivedAliases.some(a => a.toLowerCase().includes(q))
      );
    });

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'wblp-empty';
      empty.textContent = entries.length
        ? '没有符合当前筛选条件的世界书条目。'
        : '当前角色/会话尚未检测到绑定的世界书条目。';
      listWrap.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
      const row = document.createElement('div');
      row.className = `wblp-dir-item${entry.linkActive ? '' : ' is-muted'}`;

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'wblp-dir-main';
      mainBtn.setAttribute('title', '点击查阅该条目正文');
      mainBtn.addEventListener('click', () => {
        m.historyStack.push('::directory');
        showEntryById(entry.id, m.opener, false);
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'wblp-dir-title-row';

      const lamp = document.createElement('span');
      lamp.className = `wblp-lamp ${!entry.enabled ? 'is-disabled' : (entry.strategyType === 'constant' ? 'is-constant' : 'is-selective')}`;
      lamp.setAttribute('title', !entry.enabled ? '世界书中已停用' : (entry.strategyType === 'constant' ? '蓝灯常驻条目' : '绿灯关键词条目'));

      const nameEl = document.createElement('span');
      nameEl.className = 'wblp-dir-name';
      nameEl.textContent = entry.display;

      titleRow.append(lamp, nameEl);
      if (entry.category) {
        const catTag = document.createElement('span');
        catTag.className = 'wblp-dir-tag';
        catTag.textContent = entry.category;
        titleRow.appendChild(catTag);
      }
      if (state.loadedBooks.length > 1) {
        const bookTag = document.createElement('span');
        bookTag.className = 'wblp-dir-tag';
        bookTag.textContent = formatBookDisplayName(entry.bookName);
        bookTag.title = entry.bookName || '';
        titleRow.appendChild(bookTag);
      }

      const subRow = document.createElement('div');
      subRow.className = 'wblp-dir-sub';
      const allWords = [...entry.aliases, ...entry.derivedAliases];
      if (!entry.linkActive) {
        subRow.textContent = `未参与画线（${entry.muteReason || '已关闭'}）` + (allWords.length ? ` · 候选词：${allWords.slice(0, 6).join('、')}` : '');
      } else if (allWords.length) {
        subRow.textContent = `可点击词：${allWords.slice(0, 8).join('、')}${allWords.length > 8 ? ` 等 ${allWords.length} 个` : ''}`;
      } else {
        subRow.textContent = '暂无满足字数门槛的触发词（可在扩展面板添加额外别名）';
      }

      mainBtn.append(titleRow, subRow);

      const side = document.createElement('div');
      side.className = 'wblp-dir-side';
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'wblp-toggle-btn';
      toggleBtn.setAttribute('aria-pressed', entry.linkActive ? 'true' : 'false');
      toggleBtn.textContent = entry.linkActive ? '画线：开' : '画线：关';
      toggleBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        toggleSingleEntryOverride(entry.id);
      });
      side.appendChild(toggleBtn);

      row.append(mainBtn, side);
      frag.appendChild(row);
    }
    listWrap.appendChild(frag);
  };

  for (const [key, label] of filters) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wblp-chip';
    chip.setAttribute('aria-pressed', m.dirFilter === key ? 'true' : 'false');
    chip.textContent = label;
    chip.addEventListener('click', () => {
      m.dirFilter = key;
      renderDirectoryView();
    });
    filterRow.appendChild(chip);
  }

  searchInput.addEventListener('input', () => {
    m.dirQuery = searchInput.value;
    renderListItems();
  });

  toolbar.append(searchRow, filterRow);
  m.bodyEl.append(toolbar, listWrap);
  renderListItems();

  m.footLeftEl.textContent = '点击左侧标题可直接阅读设定；右侧开关会自动按当前角色卡保存。';
  m.footRightEl.textContent = state.loadedBooks.map(b => b.name).join(' / ');
  syncModalViewport();
}

function openDirectoryModal(opener = null) {
  openModalShell(opener);
  state.modal.viewMode = 'directory';
  state.modal.currentEntryId = null;
  renderDirectoryView();
}

/* ---------- 零 AI 纯本地《世界观总结》（简明版 / 详细版）视图 ---------- */

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function renderWorldviewView() {
  const m = state.modal;
  if (!m.bodyEl) return;

  const identity = resolveCurrentCardIdentity();
  const summary = buildWorldviewSummary(state.db.entries, {
    userName: identity.userName,
    charName: identity.charName,
  });

  m.kickerEl.textContent = `世界观总结 · ${state.currentCardLabel}`;
  m.titleEl.textContent = m.wvMode === 'detailed' ? '世界观设定汇编（详细版）' : '世界观设定导览（简明版）';
  m.subtitleEl.textContent = summary.includedCount
    ? `纯本地零 AI 提炼：共整理 ${summary.includedCount} 条世界观设定，归为 ${summary.categories.length} 类` +
      (summary.excludedSystemCount ? `（已自动剔除 ${summary.excludedSystemCount} 条代码/规则指令）` : '')
    : '当前暂无可提炼的世界观设定条目。';
  m.subtitleEl.hidden = false;

  m.backBtn.hidden = m.historyStack.length === 0;
  m.rawToggleBtn.hidden = true;
  m.wvBtn.hidden = true;
  m.dirBtn.hidden = false;

  m.bodyEl.textContent = '';

  // 若选中的分类在新卡中不存在，重置回全部
  if (m.wvCategory !== 'all' && !summary.categories.some(c => c.key === m.wvCategory)) {
    m.wvCategory = 'all';
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'wblp-wv-toolbar';

  const topRow = document.createElement('div');
  topRow.className = 'wblp-wv-toprow';

  const segGroup = document.createElement('div');
  segGroup.className = 'wblp-seg-group';
  for (const [modeKey, modeLabel] of [['brief', '简明版'], ['detailed', '详细版']]) {
    const segBtn = document.createElement('button');
    segBtn.type = 'button';
    segBtn.className = 'wblp-seg-btn';
    segBtn.setAttribute('aria-pressed', m.wvMode === modeKey ? 'true' : 'false');
    segBtn.textContent = modeLabel;
    segBtn.addEventListener('click', () => {
      if (m.wvMode === modeKey) return;
      m.wvMode = modeKey;
      renderWorldviewView();
    });
    segGroup.appendChild(segBtn);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'wblp-toggle-btn';
  copyBtn.textContent = '复制总结';
  copyBtn.addEventListener('click', async () => {
    const md = formatWorldviewMarkdown(summary, m.wvMode);
    const ok = await copyTextToClipboard(md);
    copyBtn.textContent = ok ? '已复制 ✓' : '复制失败';
    setTimeout(() => { copyBtn.textContent = '复制总结'; }, 1600);
  });

  topRow.append(segGroup, copyBtn);

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'wblp-dir-search';
  searchInput.placeholder = '搜索世界观词条、关联词或设定描述…';
  searchInput.value = m.wvQuery || '';

  const filterRow = document.createElement('div');
  filterRow.className = 'wblp-dir-filters';

  const catFilters = [
    ['all', `全部类别 (${summary.includedCount})`],
    ...summary.categories.map(c => [c.key, `${c.shortLabel} (${c.items.length})`]),
  ];
  for (const [catKey, catLabel] of catFilters) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wblp-chip';
    chip.setAttribute('aria-pressed', m.wvCategory === catKey ? 'true' : 'false');
    chip.textContent = catLabel;
    chip.addEventListener('click', () => {
      m.wvCategory = catKey;
      renderWorldviewView();
    });
    filterRow.appendChild(chip);
  }

  toolbar.append(topRow, searchInput, filterRow);

  const contentWrap = document.createElement('div');

  const renderSections = () => {
    contentWrap.textContent = '';
    if (!summary.includedCount) {
      const empty = document.createElement('div');
      empty.className = 'wblp-empty';
      empty.textContent = '当前角色/会话暂未检测到可归纳的世界书设定。';
      contentWrap.appendChild(empty);
      return;
    }

    const q = (m.wvQuery || '').trim().toLowerCase();
    const matchedGroups = [];
    let totalVisible = 0;

    for (const cat of summary.categories) {
      if (m.wvCategory !== 'all' && cat.key !== m.wvCategory) continue;
      const items = q
        ? cat.items.filter(it =>
          it.title.toLowerCase().includes(q) ||
          it.brief.toLowerCase().includes(q) ||
          it.detailText.toLowerCase().includes(q) ||
          it.keywords.some(k => k.toLowerCase().includes(q))
        )
        : cat.items;
      if (items.length) {
        matchedGroups.push({ ...cat, items });
        totalVisible += items.length;
      }
    }

    if (!matchedGroups.length) {
      const empty = document.createElement('div');
      empty.className = 'wblp-empty';
      empty.textContent = '没有找到匹配该搜索词的世界观设定。';
      contentWrap.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    let globalIndex = 0;
    // 详细版在条目极多时（> 20 条）仅默认展开前 14 条，其余点击即懒渲染展开，防止超大世界书在手机上一次性排版卡顿
    const autoCollapseThreshold = totalVisible > 20 ? 14 : Infinity;

    for (const group of matchedGroups) {
      const sec = document.createElement('section');
      sec.className = 'wblp-wv-section';

      const head = document.createElement('h3');
      head.className = 'wblp-wv-cat-head';
      const headTitle = document.createElement('span');
      headTitle.textContent = group.label;
      const headCount = document.createElement('span');
      headCount.className = 'wblp-wv-cat-count';
      headCount.textContent = `${group.items.length} 条`;
      head.append(headTitle, headCount);
      sec.appendChild(head);

      const list = document.createElement('div');
      list.className = 'wblp-wv-list';

      for (const item of group.items) {
        globalIndex++;
        if (m.wvMode === 'brief') {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'wblp-wv-brief-card';
          card.setAttribute('title', '点击查阅该设定完整原文');
          card.addEventListener('click', () => {
            m.historyStack.push('::worldview');
            showEntryById(item.id, m.opener, false);
          });

          const titleRow = document.createElement('div');
          titleRow.className = 'wblp-dir-title-row';

          const lamp = document.createElement('span');
          lamp.className = `wblp-lamp ${item.strategyType === 'constant' ? 'is-constant' : 'is-selective'}`;
          const nameEl = document.createElement('span');
          nameEl.className = 'wblp-dir-name';
          nameEl.textContent = item.title;
          titleRow.append(lamp, nameEl);

          for (const kw of item.keywords.slice(0, 3)) {
            const tag = document.createElement('span');
            tag.className = 'wblp-dir-tag';
            tag.textContent = kw;
            titleRow.appendChild(tag);
          }

          const briefEl = document.createElement('div');
          briefEl.className = 'wblp-wv-brief-text';
          briefEl.textContent = item.brief;

          card.append(titleRow, briefEl);
          list.appendChild(card);
        } else {
          const startCollapsed = globalIndex > autoCollapseThreshold;
          const card = document.createElement('div');
          card.className = `wblp-wv-detail-card${startCollapsed ? ' is-collapsed' : ''}`;

          const cardHead = document.createElement('div');
          cardHead.className = 'wblp-wv-detail-head';

          const titleRow = document.createElement('div');
          titleRow.className = 'wblp-dir-title-row';
          const lamp = document.createElement('span');
          lamp.className = `wblp-lamp ${item.strategyType === 'constant' ? 'is-constant' : 'is-selective'}`;
          const nameEl = document.createElement('span');
          nameEl.className = 'wblp-dir-name';
          nameEl.textContent = item.title;
          titleRow.append(lamp, nameEl);
          for (const kw of item.keywords.slice(0, 2)) {
            const tag = document.createElement('span');
            tag.className = 'wblp-dir-tag';
            tag.textContent = kw;
            titleRow.appendChild(tag);
          }

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'wblp-wv-open-link';
          openBtn.textContent = startCollapsed ? '展开详情' : '单页查看';

          const cardBody = document.createElement('div');
          cardBody.className = 'wblp-wv-detail-body';
          let rendered = false;
          const ensureBodyRendered = () => {
            if (rendered) return;
            rendered = true;
            renderRichLoreText(cardBody, item.detailText, item.id);
          };
          if (!startCollapsed) ensureBodyRendered();

          cardHead.addEventListener('click', ev => {
            if (closestFromTarget(ev.target, '.wblp-wv-open-link') && !card.classList.contains('is-collapsed')) {
              ev.stopPropagation();
              m.historyStack.push('::worldview');
              showEntryById(item.id, m.opener, false);
              return;
            }
            const willExpand = card.classList.contains('is-collapsed');
            if (willExpand) {
              ensureBodyRendered();
              card.classList.remove('is-collapsed');
              openBtn.textContent = '单页查看';
            } else {
              card.classList.add('is-collapsed');
              openBtn.textContent = '展开详情';
            }
          });

          cardHead.append(titleRow, openBtn);
          card.append(cardHead, cardBody);
          list.appendChild(card);
        }
      }

      sec.appendChild(list);
      frag.appendChild(sec);
    }

    contentWrap.appendChild(frag);
  };

  searchInput.addEventListener('input', () => {
    m.wvQuery = searchInput.value;
    renderSections();
  });

  m.bodyEl.append(toolbar, contentWrap);
  renderSections();
  m.bodyEl.scrollTop = 0;

  m.footLeftEl.textContent = m.wvMode === 'brief'
    ? '点击任意词条卡片可直接阅读完整原文；零 AI 纯本地提炼，不耗任何 Token。'
    : '详细版保留结构化要点与关联词互跳；点击卡片标题栏可折叠或展开。';
  m.footRightEl.textContent = `共 ${summary.includedCount} 条设定`;
  syncModalViewport();
}

function openWorldviewModal(opener = null, preferredMode = null) {
  openModalShell(opener);
  if (preferredMode === 'brief' || preferredMode === 'detailed') {
    state.modal.wvMode = preferredMode;
  }
  state.modal.viewMode = 'worldview';
  state.modal.currentEntryId = null;
  renderWorldviewView();
}

/* ==================== 扩展版本检测与面板内一键更新（对接酒馆原生接口） ==================== */

function getAuthHeaders() {
  const ctx = getSTContext();
  return {
    ...(ctx && typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {}),
    'Content-Type': 'application/json',
  };
}

async function discoverSelfExtension() {
  if (state.updater.discovered) return state.updater;
  const headers = getAuthHeaders();

  // 先尝试从页面已挂载的 <link> / <script> URL 中嗅探真实文件夹名
  let domHintFolder = '';
  try {
    const assets = document.querySelectorAll('link[href*="/extensions/third-party/"], script[src*="/extensions/third-party/"]');
    for (const el of assets) {
      const url = el.getAttribute('href') || el.getAttribute('src') || '';
      const m = /\/extensions\/third-party\/([^/?#]+)\/(?:index\.js|style\.css)/i.exec(url);
      if (m && m[1] && m[1].toLowerCase().includes('lore-popup')) {
        domHintFolder = decodeURIComponent(m[1]);
        break;
      }
    }
  } catch {}

  try {
    const resp = await fetch('/api/extensions/discover', { method: 'GET', headers });
    if (resp.ok) {
      const list = await resp.json();
      if (Array.isArray(list)) {
        const candidates = [EXTENSION_ID, domHintFolder, 'worldbook-lore-popup'].filter(Boolean);
        let hit = null;
        for (const folder of candidates) {
          hit = list.find(item => item && (item.name === `third-party/${folder}` || item.name === folder));
          if (hit) break;
        }
        // 若用户克隆时自定义了文件夹名，则核对第三方扩展的 manifest.homePage
        if (!hit) {
          const thirdParties = list.filter(item => item && typeof item.name === 'string' && item.name.startsWith('third-party/'));
          for (const item of thirdParties) {
            try {
              const mResp = await fetch(`/scripts/extensions/${item.name}/manifest.json`);
              if (mResp.ok) {
                const mJson = await mResp.json();
                if (mJson && mJson.homePage === REPO_HOMEPAGE) {
                  hit = item;
                  break;
                }
              }
            } catch {}
          }
        }
        if (hit && typeof hit.name === 'string') {
          state.updater.folderName = hit.name.replace(/^third-party\//, '');
          state.updater.isGlobal = hit.type === 'global';
          state.updater.discovered = true;
          return state.updater;
        }
      }
    }
  } catch {}

  if (domHintFolder) state.updater.folderName = domHintFolder;
  return state.updater;
}

async function fetchRemoteManifestVersion(branch = 'main') {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 3800) : null;
  try {
    const url = `${RAW_MANIFEST_BASE}/${encodeURIComponent(branch || 'main')}/manifest.json?t=${Date.now()}`;
    const resp = await fetch(url, controller ? { signal: controller.signal, cache: 'no-store' } : { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      if (data && typeof data.version === 'string') return data.version.trim();
    }
  } catch {} finally {
    if (timer) clearTimeout(timer);
  }
  return '';
}

async function checkExtensionUpdate(manual = false) {
  const u = state.updater;
  if (u.status === 'checking' || u.status === 'updating') return u;

  u.status = 'checking';
  u.message = '正在检查 GitHub 更新…';
  updateUpdaterUI();

  await discoverSelfExtension();

  try {
    const resp = await fetch('/api/extensions/version', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({
        extensionName: u.folderName,
        global: u.isGlobal,
      }),
    });

    if (!resp.ok) {
      const remoteVer = await fetchRemoteManifestVersion('main');
      if (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0) {
        u.status = 'not-git';
        u.remoteVersion = remoteVer;
        u.message = `发现新版本 v${remoteVer}（当前环境不支持自动拉取，请手动更新）`;
      } else {
        u.status = manual ? 'error' : 'idle';
        u.message = manual ? `检查失败（状态码 ${resp.status}）` : '';
      }
      updateUpdaterUI();
      return u;
    }

    const data = await resp.json();
    const branch = (data && data.currentBranchName) || 'main';
    const commitHash = String((data && data.currentCommitHash) || '');
    u.branch = branch;
    u.shortHash = commitHash ? commitHash.slice(0, 7) : '';

    // 手动复制文件夹安装（无 .git 仓库记录）
    if (!commitHash) {
      const remoteVer = await fetchRemoteManifestVersion('main');
      u.remoteVersion = remoteVer;
      if (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0) {
        u.status = 'not-git';
        u.message = `发现新版本 v${remoteVer}（当前为手动文件夹安装，请用 GitHub 链接安装或手动覆盖）`;
      } else {
        u.status = 'not-git';
        u.message = `当前 v${EXTENSION_VERSION}（本地文件夹安装）`;
      }
      updateUpdaterUI();
      return u;
    }

    if (data && data.isUpToDate === false) {
      const remoteVer = await fetchRemoteManifestVersion(branch);
      u.remoteVersion = remoteVer;
      u.status = 'update-available';
      u.message = (remoteVer && remoteVer !== EXTENSION_VERSION)
        ? `发现新版本 v${remoteVer}（当前 v${EXTENSION_VERSION}），可一键更新`
        : `GitHub 仓库有新提交可更新（当前 v${EXTENSION_VERSION}）`;
    } else {
      u.status = 'up-to-date';
      u.message = `当前 v${EXTENSION_VERSION}${u.shortHash ? ` (#${u.shortHash})` : ''} · 已是最新`;
    }
  } catch {
    u.status = manual ? 'error' : 'idle';
    u.message = manual ? '检查更新失败，请确认酒馆后台与网络连接正常' : '';
  }

  updateUpdaterUI();
  return u;
}

async function performExtensionUpdate() {
  const u = state.updater;
  if (u.status === 'updating') return;

  u.status = 'updating';
  u.message = '正在从 GitHub 拉取最新代码…';
  updateUpdaterUI();

  await discoverSelfExtension();

  try {
    const resp = await fetch('/api/extensions/update', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({
        extensionName: u.folderName,
        global: u.isGlobal,
      }),
    });

    if (resp.status === 403) {
      u.status = 'error';
      u.message = '更新被拒绝：全局扩展目录需要酒馆管理员账号权限。';
      updateUpdaterUI();
      return;
    }

    if (!resp.ok) {
      u.status = 'error';
      u.message = `更新失败（状态码 ${resp.status}），可在酒馆服务端终端查看 Git 日志。`;
      updateUpdaterUI();
      return;
    }

    const data = await resp.json();
    if (data && data.shortCommitHash) u.shortHash = data.shortCommitHash;
    u.status = 'updated-need-reload';
    u.message = `已更新至最新代码${u.shortHash ? ` (#${u.shortHash})` : ''}，刷新网页即可生效！`;
    try {
      if (globalThis.toastr && typeof globalThis.toastr.success === 'function') {
        globalThis.toastr.success('世界书档案弹层已更新完成，请刷新页面生效。');
      }
    } catch {}
  } catch {
    u.status = 'error';
    u.message = '拉取更新时发生网络异常，请稍后重试。';
  }

  updateUpdaterUI();
}

function updateUpdaterUI() {
  const root = document.getElementById(SETTINGS_PANEL_ID);
  if (!root) return;
  const u = state.updater;
  const badge = root.querySelector('#wblp-drawer-update-badge');
  const bar = root.querySelector('#wblp-update-bar');
  const textEl = root.querySelector('#wblp-update-text');
  const checkBtn = root.querySelector('#wblp-btn-check-update');
  const doBtn = root.querySelector('#wblp-btn-do-update');
  const reloadPageBtn = root.querySelector('#wblp-btn-reload-page');

  if (badge) {
    if (u.status === 'update-available') {
      badge.hidden = false;
      badge.className = 'wblp-update-badge';
      badge.textContent = u.remoteVersion && u.remoteVersion !== EXTENSION_VERSION
        ? `有新版 v${u.remoteVersion}`
        : '有新版本';
    } else if (u.status === 'updated-need-reload') {
      badge.hidden = false;
      badge.className = 'wblp-update-badge is-ready';
      badge.textContent = '待刷新';
    } else {
      badge.hidden = true;
    }
  }

  if (bar) {
    bar.classList.toggle('has-update', u.status === 'update-available');
    bar.classList.toggle('is-updated', u.status === 'updated-need-reload');
  }

  if (textEl) {
    textEl.textContent = u.message || `当前版本 v${EXTENSION_VERSION}`;
  }

  if (checkBtn) {
    const showCheck = u.status !== 'updating' && u.status !== 'updated-need-reload';
    checkBtn.hidden = !showCheck;
    checkBtn.disabled = u.status === 'checking';
    checkBtn.value = u.status === 'checking' ? '检查中…' : '检查更新';
  }

  if (doBtn) {
    const showUpdate = u.status === 'update-available' || u.status === 'updating';
    doBtn.hidden = !showUpdate;
    doBtn.disabled = u.status === 'updating';
    doBtn.value = u.status === 'updating' ? '正在更新…' : '立即更新';
  }

  if (reloadPageBtn) {
    reloadPageBtn.hidden = u.status !== 'updated-need-reload';
  }
}

function scheduleAutoUpdateCheck() {
  if (state.updater.autoChecked) return;
  state.updater.autoChecked = true;
  const t = setTimeout(() => {
    state.timers.delete(t);
    if (!state.running) return;
    void checkExtensionUpdate(false);
  }, 2400);
  state.timers.add(t);
}

/* ==================== 酒馆扩展设置面板 UI ==================== */

function mountSettingsPanel() {
  if (document.getElementById(SETTINGS_PANEL_ID)) {
    updateSettingsPanelUI();
    return;
  }
  const hostContainer = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!hostContainer) return;

  const wrapper = document.createElement('div');
  wrapper.id = SETTINGS_PANEL_ID;
  wrapper.className = 'wblp-settings-root';
  wrapper.innerHTML = `
    <div class="inline-drawer">
      <div class="inline-drawer-toggle inline-drawer-header">
        <span class="wblp-drawer-title-wrap">
          <b>世界书档案弹层</b>
          <span class="wblp-ver-tag">v${EXTENSION_VERSION}</span>
          <span id="wblp-drawer-update-badge" class="wblp-update-badge" hidden>有新版本</span>
        </span>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content">
        <div id="wblp-update-bar" class="wblp-update-bar">
          <span id="wblp-update-text">当前版本 v${EXTENSION_VERSION}</span>
          <div class="wblp-update-actions">
            <input id="wblp-btn-do-update" class="menu_button wblp-btn-highlight" type="button" value="立即更新" hidden />
            <input id="wblp-btn-reload-page" class="menu_button wblp-btn-highlight" type="button" value="刷新页面生效" hidden />
            <input id="wblp-btn-check-update" class="menu_button" type="button" value="检查更新" />
          </div>
        </div>
        <div id="wblp-status-summary" class="wblp-status-box">正在等待世界书加载…</div>
        <div class="wblp-btn-row">
          <input id="wblp-btn-worldview" class="menu_button" type="button" value="世界观总结（简明 / 详细）" />
          <input id="wblp-btn-directory" class="menu_button" type="button" value="查阅档案 / 条目开关" />
          <input id="wblp-btn-reload" class="menu_button" type="button" value="重新扫描" />
        </div>

        <label class="wblp-check-item" style="margin-bottom:8px;font-weight:600;">
          <input id="wblp-opt-enabled" type="checkbox" />
          <span>启用 AI 回复正文关键词点击弹层</span>
        </label>

        <div class="wblp-group-title">收录条目与关键词来源</div>
        <div class="wblp-check-grid">
          <label class="wblp-check-item"><input id="wblp-opt-constant" type="checkbox" /><span>常驻蓝灯条目</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-selective" type="checkbox" /><span>关键词绿灯条目</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-disabled" type="checkbox" /><span>包含已停用条目</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-automute" type="checkbox" /><span>自动静默代码/规则条目</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-usetitle" type="checkbox" /><span>匹配条目标题</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-usekeys" type="checkbox" /><span>匹配世界书触发词</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-slash" type="checkbox" /><span>拆分标题 / 别名</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-dot" type="checkbox" /><span>提取译名“·”首段简称</span></label>
        </div>

        <div class="wblp-group-title">读取的世界书绑定范围</div>
        <div class="wblp-check-grid">
          <label class="wblp-check-item"><input id="wblp-src-primary" type="checkbox" /><span>角色主世界书</span></label>
          <label class="wblp-check-item"><input id="wblp-src-additional" type="checkbox" /><span>角色附加世界书</span></label>
          <label class="wblp-check-item"><input id="wblp-src-chat" type="checkbox" /><span>当前聊天世界书</span></label>
          <label class="wblp-check-item"><input id="wblp-src-global" type="checkbox" /><span>全局启用世界书</span></label>
        </div>

        <div class="wblp-group-title">阅读外观与交互</div>
        <div class="wblp-field-row">
          <label for="wblp-opt-theme">档案弹窗皮肤</label>
          <select id="wblp-opt-theme" class="text_pole">
            <option value="parchment">古籍羊皮纸（奇幻/古风）</option>
            <option value="obsidian">夜航黑曜（深色护眼/现代）</option>
            <option value="daylight">晨光素笺（清爽亮色/日常）</option>
          </select>
        </div>
        <div class="wblp-field-row">
          <label for="wblp-opt-underline">正文标注样式</label>
          <select id="wblp-opt-underline" class="text_pole">
            <option value="dotted">虚线下划线（低调推荐）</option>
            <option value="solid">细实线下划线</option>
            <option value="pill">柔和底纹胶囊</option>
          </select>
        </div>
        <div class="wblp-field-row">
          <label for="wblp-opt-fontsize">弹窗正文字号</label>
          <select id="wblp-opt-fontsize" class="text_pole">
            <option value="normal">标准字号</option>
            <option value="large">偏大字号</option>
          </select>
        </div>
        <div class="wblp-field-row">
          <label for="wblp-opt-minlen">最短匹配字数</label>
          <input id="wblp-opt-minlen" class="text_pole" type="number" min="1" max="12" step="1" />
        </div>
        <div class="wblp-check-grid" style="margin-top:6px;">
          <label class="wblp-check-item"><input id="wblp-opt-clean" type="checkbox" /><span>自动隐藏模板脚本块</span></label>
          <label class="wblp-check-item"><input id="wblp-opt-innerlink" type="checkbox" /><span>弹窗内关联词点击互跳</span></label>
        </div>

        <div class="wblp-group-title">当前角色专属补充（自动按卡保存）</div>
        <label for="wblp-card-aliases" style="font-size:12.5px;">额外别名绑定（每行一条：<code>条目标题 = 别名1, 别名2</code>）</label>
        <textarea id="wblp-card-aliases" class="text_pole wblp-textarea" placeholder="例如：茶棘 = 棘茶龙, 荆棘龙娘"></textarea>
        <div class="wblp-hint">当正文中出现的称呼既不在标题里也不在世界书触发词里时，可在此补充。</div>

        <label for="wblp-card-excludes" style="font-size:12.5px;">当前卡不画线的屏蔽词（逗号或换行分隔）</label>
        <textarea id="wblp-card-excludes" class="text_pole wblp-textarea" style="min-height:44px;" placeholder="例如：时间, 状态, 学院"></textarea>

        <label for="wblp-global-excludes" style="font-size:12.5px;display:block;margin-top:6px;">全局屏蔽词（对所有卡生效）</label>
        <textarea id="wblp-global-excludes" class="text_pole wblp-textarea" style="min-height:44px;" placeholder="所有角色卡都不画线的日常高频词"></textarea>
      </div>
    </div>
  `;

  hostContainer.appendChild(wrapper);
  bindSettingsPanelControls(wrapper);
  updateSettingsPanelUI();
}

function bindSettingsPanelControls(root) {
  const byId = id => root.querySelector(`#${id}`);

  byId('wblp-btn-worldview')?.addEventListener('click', () => openWorldviewModal(byId('wblp-btn-worldview')));
  byId('wblp-btn-directory')?.addEventListener('click', () => openDirectoryModal(byId('wblp-btn-directory')));
  byId('wblp-btn-reload')?.addEventListener('click', () => { void reloadWorldbooks(true); });
  byId('wblp-btn-check-update')?.addEventListener('click', () => { void checkExtensionUpdate(true); });
  byId('wblp-btn-do-update')?.addEventListener('click', () => { void performExtensionUpdate(); });
  byId('wblp-btn-reload-page')?.addEventListener('click', () => { globalThis.location?.reload?.(); });

  const bindCheck = (id, applyFn, needReloadBooks = false) => {
    const el = byId(id);
    if (!el) return;
    el.addEventListener('change', () => {
      const settings = getSettings();
      applyFn(settings, Boolean(el.checked));
      saveSettings();
      if (needReloadBooks) void reloadWorldbooks(false);
      else rebuildDatabaseAndRelink();
    });
  };

  bindCheck('wblp-opt-enabled', (s, v) => { s.enabled = v; });
  bindCheck('wblp-opt-constant', (s, v) => { s.includeConstant = v; });
  bindCheck('wblp-opt-selective', (s, v) => { s.includeSelective = v; });
  bindCheck('wblp-opt-disabled', (s, v) => { s.includeDisabled = v; });
  bindCheck('wblp-opt-automute', (s, v) => { s.autoMuteCodeEntries = v; });
  bindCheck('wblp-opt-usetitle', (s, v) => { s.useEntryTitle = v; });
  bindCheck('wblp-opt-usekeys', (s, v) => { s.useEntryKeys = v; });
  bindCheck('wblp-opt-slash', (s, v) => { s.splitSlashAliases = v; });
  bindCheck('wblp-opt-dot', (s, v) => { s.deriveDotPrefixAlias = v; });
  bindCheck('wblp-opt-clean', (s, v) => { s.cleanPromptNoise = v; });
  bindCheck('wblp-opt-innerlink', (s, v) => { s.enableInnerLinks = v; });

  bindCheck('wblp-src-primary', (s, v) => { s.sources.charPrimary = v; }, true);
  bindCheck('wblp-src-additional', (s, v) => { s.sources.charAdditional = v; }, true);
  bindCheck('wblp-src-chat', (s, v) => { s.sources.chatBook = v; }, true);
  bindCheck('wblp-src-global', (s, v) => { s.sources.globalBooks = v; }, true);

  byId('wblp-opt-theme')?.addEventListener('change', ev => {
    getSettings().theme = ev.target.value;
    saveSettings();
    applyRootAttributes();
  });

  byId('wblp-opt-underline')?.addEventListener('change', ev => {
    getSettings().underlineStyle = ev.target.value;
    saveSettings();
    applyRootAttributes();
  });

  byId('wblp-opt-fontsize')?.addEventListener('change', ev => {
    getSettings().fontSize = ev.target.value;
    saveSettings();
    applyRootAttributes();
  });

  byId('wblp-opt-minlen')?.addEventListener('change', ev => {
    const val = Math.max(1, Math.min(12, Number(ev.target.value) || 2));
    ev.target.value = String(val);
    getSettings().minAliasLength = val;
    saveSettings();
    rebuildDatabaseAndRelink();
  });

  let textDebounce = null;
  const scheduleTextApply = fn => {
    if (textDebounce) clearTimeout(textDebounce);
    textDebounce = setTimeout(() => {
      textDebounce = null;
      fn();
      saveSettings();
      rebuildDatabaseAndRelink();
    }, 320);
  };

  byId('wblp-card-aliases')?.addEventListener('input', ev => {
    const value = ev.target.value;
    scheduleTextApply(() => {
      ensureCardProfileMut(state.currentCardKey).extraAliasesText = value;
    });
  });

  byId('wblp-card-excludes')?.addEventListener('input', ev => {
    const value = ev.target.value;
    scheduleTextApply(() => {
      ensureCardProfileMut(state.currentCardKey).excludedWordsText = value;
    });
  });

  byId('wblp-global-excludes')?.addEventListener('input', ev => {
    const value = ev.target.value;
    scheduleTextApply(() => {
      getSettings().globalExcludedWords = value;
    });
  });
}

function updateSettingsPanelUI() {
  const root = document.getElementById(SETTINGS_PANEL_ID);
  if (!root) return;
  const settings = getSettings();
  const profile = getCardProfile(settings, state.currentCardKey);
  const byId = id => root.querySelector(`#${id}`);

  const summary = byId('wblp-status-summary');
  if (summary) {
    const { totalEntries, activeEntries, keywordCount } = state.db.stats;
    const bookNames = state.loadedBooks.map(b => b.name);
    if (!bookNames.length) {
      summary.textContent = `当前会话（${state.currentCardLabel}）：暂未检测到绑定的世界书。`;
    } else {
      summary.textContent = `当前会话（${state.currentCardLabel}）：已加载 ${bookNames.length} 本世界书（${bookNames.join('、')}），共收录 ${totalEntries} 条档案，其中 ${activeEntries} 条参与画线（${keywordCount} 个可点击词）。`;
    }
  }

  const setChecked = (id, val) => { const el = byId(id); if (el) el.checked = Boolean(val); };
  const setVal = (id, val) => {
    const el = byId(id);
    if (el && document.activeElement !== el) el.value = String(val ?? '');
  };

  setChecked('wblp-opt-enabled', settings.enabled);
  setChecked('wblp-opt-constant', settings.includeConstant);
  setChecked('wblp-opt-selective', settings.includeSelective);
  setChecked('wblp-opt-disabled', settings.includeDisabled);
  setChecked('wblp-opt-automute', settings.autoMuteCodeEntries);
  setChecked('wblp-opt-usetitle', settings.useEntryTitle);
  setChecked('wblp-opt-usekeys', settings.useEntryKeys);
  setChecked('wblp-opt-slash', settings.splitSlashAliases);
  setChecked('wblp-opt-dot', settings.deriveDotPrefixAlias);
  setChecked('wblp-opt-clean', settings.cleanPromptNoise);
  setChecked('wblp-opt-innerlink', settings.enableInnerLinks);

  setChecked('wblp-src-primary', settings.sources.charPrimary);
  setChecked('wblp-src-additional', settings.sources.charAdditional);
  setChecked('wblp-src-chat', settings.sources.chatBook);
  setChecked('wblp-src-global', settings.sources.globalBooks);

  setVal('wblp-opt-theme', settings.theme);
  setVal('wblp-opt-underline', settings.underlineStyle);
  setVal('wblp-opt-fontsize', settings.fontSize);
  setVal('wblp-opt-minlen', settings.minAliasLength);
  setVal('wblp-card-aliases', profile.extraAliasesText);
  setVal('wblp-card-excludes', profile.excludedWordsText);
  setVal('wblp-global-excludes', settings.globalExcludedWords);
  updateUpdaterUI();
}

/* ==================== 事件绑定、焦点管理与精准增量监听 ==================== */

function getFocusableElements() {
  const dialog = state.modal.dialog;
  if (!dialog) return [];
  const nodes = dialog.querySelectorAll('button:not([hidden]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  return [...nodes].filter(el => el.getClientRects().length > 0);
}

function trapModalFocus(ev) {
  const list = getFocusableElements();
  if (!list.length) {
    ev.preventDefault();
    state.modal.dialog?.focus();
    return;
  }
  const first = list[0];
  const last = list[list.length - 1];
  const active = document.activeElement;
  if (ev.shiftKey) {
    if (active === first || !state.modal.dialog.contains(active)) {
      ev.preventDefault();
      last.focus();
    }
  } else if (active === last) {
    ev.preventDefault();
    first.focus();
  }
}

function closestFromTarget(target, selector) {
  if (!target) return null;
  const el = target.nodeType === 1 ? target : target.parentElement;
  return (el && typeof el.closest === 'function') ? el.closest(selector) : null;
}

function onDocumentClick(ev) {
  if (!state.running || state.modal.isOpen) return;
  const link = closestFromTarget(ev.target, '#chat [data-wblp-link]');
  if (!link) return;
  ev.preventDefault();
  ev.stopPropagation();
  const alias = link.getAttribute('data-wblp-link') || trimQuotes(link.textContent || '');
  activateAlias(alias, link, null);
}

function onDocumentKeydown(ev) {
  if (!state.running) return;
  if (state.modal.isOpen) {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      closeModal();
      return;
    }
    if (ev.key === 'Tab') {
      trapModalFocus(ev);
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      const inner = closestFromTarget(ev.target, '[data-wblp-inner]');
      if (inner) {
        ev.preventDefault();
        activateAlias(inner.getAttribute('data-wblp-inner'), state.modal.opener, state.modal.currentEntryId);
      }
    }
    return;
  }

  if (ev.key !== 'Enter' && ev.key !== ' ') return;
  const link = closestFromTarget(ev.target, '#chat [data-wblp-link]');
  if (!link) return;
  ev.preventDefault();
  ev.stopPropagation();
  const alias = link.getAttribute('data-wblp-link') || trimQuotes(link.textContent || '');
  activateAlias(alias, link, null);
}

function addDocListener(type, fn, capture = false) {
  document.addEventListener(type, fn, capture);
  state.docListeners.push([type, fn, capture]);
}

function addSTEvent(eventName, handler) {
  const ctx = getSTContext();
  if (!ctx || !ctx.eventSource || !eventName) return;
  ctx.eventSource.on(eventName, handler);
  state.stListeners.push([eventName, handler]);
}

function observeChatContainer() {
  if (!state.running) return;
  const root = document.getElementById('chat');
  if (!root) return;
  if (state.observer && state.observedRoot === root) return;
  if (state.observer) state.observer.disconnect();

  state.observedRoot = root;
  state.observer = new MutationObserver(mutations => {
    if (!state.running || state.mutatingDom || !getSettings().enabled) return;
    const dirtyFloors = new Set();

    for (const m of mutations) {
      const targetNode = m.target;
      if (!targetNode) continue;
      const el = targetNode.nodeType === Node.ELEMENT_NODE ? targetNode : targetNode.parentElement;
      if (!el || typeof el.closest !== 'function') continue;
      if (el.closest(`#${OVERLAY_ID}`)) continue;

      const mesText = el.closest('.mes_text');
      if (mesText) {
        dirtyFloors.add(mesText);
        continue;
      }

      if (m.type === 'childList' && m.addedNodes && m.addedNodes.length) {
        for (const added of m.addedNodes) {
          if (added.nodeType !== Node.ELEMENT_NODE) continue;
          if (added.matches && added.matches('.mes_text')) {
            dirtyFloors.add(added);
          } else if (added.querySelectorAll) {
            added.querySelectorAll('.mes_text').forEach(mt => dirtyFloors.add(mt));
          }
        }
      }
    }

    if (!dirtyFloors.size) return;
    // 若仅变动了 1~2 层（如新消息到达或某层被编辑），立即精准扫描该层；若批量载入很多层，走分帧队列
    const immediate = dirtyFloors.size <= 2 && !isHostStreaming();
    for (const mt of dirtyFloors) {
      enqueueMesText(mt, immediate);
    }
  });

  state.observer.observe(root, { childList: true, subtree: true, characterData: true });
}

function bindHostEvents() {
  addDocListener('click', onDocumentClick, true);
  addDocListener('keydown', onDocumentKeydown, true);

  const ctx = getSTContext();
  const ev = (ctx && (ctx.eventTypes || ctx.event_types)) || {};

  const onFloorEvent = messageId => {
    observeChatContainer();
    if (typeof messageId === 'number' || (typeof messageId === 'string' && /^\d+$/.test(messageId))) {
      const target = document.querySelector(`#chat .mes[mesid="${messageId}"] .mes_text`);
      if (target) {
        enqueueMesText(target, !isHostStreaming());
        return;
      }
    }
    scanAllChatFloors();
  };

  addSTEvent(ev.APP_READY || 'app_ready', () => {
    mountSettingsPanel();
    observeChatContainer();
    void reloadWorldbooks(false);
    scheduleAutoUpdateCheck();
  });

  addSTEvent(ev.CHAT_CHANGED || 'chat_id_changed', () => {
    state.streaming = false;
    closeModal();
    observeChatContainer();
    void reloadWorldbooks(false);
  });

  addSTEvent(ev.CHARACTER_EDITED || 'character_edited', () => { void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_UPDATED || 'worldinfo_updated', () => { void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_SETTINGS_UPDATED || 'worldinfo_settings_updated', () => { void reloadWorldbooks(false); });

  addSTEvent(ev.GENERATION_STARTED || 'generation_started', () => { state.streaming = true; });
  const onGenEnd = () => {
    state.streaming = false;
    scanAllChatFloors();
  };
  addSTEvent(ev.GENERATION_ENDED || 'generation_ended', onGenEnd);
  addSTEvent(ev.GENERATION_STOPPED || 'generation_stopped', onGenEnd);

  addSTEvent(ev.CHARACTER_MESSAGE_RENDERED || 'character_message_rendered', onFloorEvent);
  addSTEvent(ev.MESSAGE_UPDATED || 'message_updated', onFloorEvent);
  addSTEvent(ev.MESSAGE_EDITED || 'message_edited', onFloorEvent);
  addSTEvent(ev.MESSAGE_SWIPED || 'message_swiped', onFloorEvent);
  addSTEvent(ev.MORE_MESSAGES_LOADED || 'more_messages_loaded', () => scanAllChatFloors());
}

/* ==================== 扩展生命周期钩子与公开接口 ==================== */

function startRuntime() {
  if (state.running) return;
  state.running = true;
  getSettings();
  applyRootAttributes();
  mountSettingsPanel();
  ensureModal();
  bindHostEvents();
  observeChatContainer();
  void reloadWorldbooks(false);
  scheduleAutoUpdateCheck();

  // 兼容页面初次渲染延迟挂载 DOM 的情况
  const t = setTimeout(() => {
    state.timers.delete(t);
    if (!state.running) return;
    mountSettingsPanel();
    observeChatContainer();
    if (!state.rawEntries.length) void reloadWorldbooks(false);
    else scanAllChatFloors();
  }, 900);
  state.timers.add(t);
}

function stopRuntime(removeSettingsPanel = true) {
  if (!state.running) return;
  state.running = false;
  state.streaming = false;
  state.reloadSeq++;

  cancelIdleQueue();
  for (const t of state.timers) clearTimeout(t);
  state.timers.clear();

  if (state.observer) {
    state.observer.disconnect();
    state.observer = null;
    state.observedRoot = null;
  }

  for (const [type, fn, capture] of state.docListeners) {
    document.removeEventListener(type, fn, capture);
  }
  state.docListeners.length = 0;

  const ctx = getSTContext();
  if (ctx && ctx.eventSource && typeof ctx.eventSource.removeListener === 'function') {
    for (const [eventName, handler] of state.stListeners) {
      try { ctx.eventSource.removeListener(eventName, handler); } catch {}
    }
  }
  state.stListeners.length = 0;

  closeModal();
  unwrapAllLinks();
  state.processedTexts = new WeakSet();

  if (state.modal.overlay) {
    state.modal.overlay.remove();
    state.modal.overlay = null;
  }

  if (removeSettingsPanel) {
    document.getElementById(SETTINGS_PANEL_ID)?.remove();
  }
}

const publicApi = {
  id: EXTENSION_ID,
  version: EXTENSION_VERSION,
  reload: () => reloadWorldbooks(true),
  refresh: () => rebuildDatabaseAndRelink(),
  openDirectory: () => openDirectoryModal(null),
  openWorldview: mode => openWorldviewModal(null, mode),
  openEntry: entryId => showEntryById(entryId, null, false),
  checkUpdate: () => checkExtensionUpdate(true),
  getStats: () => ({ ...state.db.stats, books: state.loadedBooks.slice() }),
  destroy: () => stopRuntime(true),
};

export function onInstall() {
  getSettings();
  saveSettings();
}

export function onActivate() {
  state.activated = true;
  globalThis[GLOBAL_API_NAME] = publicApi;
  startRuntime();
}

export function onEnable() {
  globalThis[GLOBAL_API_NAME] = publicApi;
  startRuntime();
}

export function onDisable() {
  stopRuntime(true);
  if (globalThis[GLOBAL_API_NAME] === publicApi) {
    delete globalThis[GLOBAL_API_NAME];
  }
}

export async function onClean() {
  state.bookCache.clear();
  const ctx = getSTContext();
  if (ctx && ctx.extensionSettings && ctx.extensionSettings[EXTENSION_ID]) {
    ctx.extensionSettings[EXTENSION_ID] = mergeSettings(DEFAULT_SETTINGS);
    saveSettings();
  }
  rebuildDatabaseAndRelink();
}

// 兼容未实现 manifest.hooks.activate 的旧版 SillyTavern（v1.14 ~ v1.16）：DOM 就绪后若尚未激活则自动幂等启动一次
if (typeof document !== 'undefined') {
  const fallbackBoot = () => {
    if (!state.activated && !state.running && globalThis.SillyTavern) {
      onActivate();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(fallbackBoot, 120), { once: true });
  } else {
    setTimeout(fallbackBoot, 120);
  }
}
