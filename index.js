/**
 * 世界书档案弹层 (Worldbook Lore Popup) · SillyTavern 原生第三方扩展主入口
 *
 * 特性：
 * - 纯前端显示层扩展：零 Token 消耗、不改动聊天存档、不注入提示词；
 * - 原生 SillyTavern + Tavern Helper 双通道自动读取当前角色/聊天/全局世界书全量条目；
 * - O(N) 字典树匹配 + 眼前楼层优先 + 历史楼层空闲分帧扫描 + 精准单楼层增量监听，杜绝大世界书与长存档卡顿；
 * - 内置“档案目录与条目开关管理”及古籍羊皮纸 / 夜航黑曜 / 晨光素笺三套阅读皮肤。
 */

import { createOrb, mascotURL } from './orb.js';
import {
  classifyLoreEntry,
  EXTENSION_ID,
  EXTENSION_VERSION,
  MASCOT_NAMES,
  DEFAULT_SETTINGS,
  mergeSettings,
  getCardProfile,
  normalizeRawEntry,
  buildLoreDatabase,
  extractNonEmptyStatData,
  extractLiveStatDataFromChat,
  deepMergeStatData,
  resolveStagedGroupState,
  prepareEntryContent,
  extractSubEntrySlice,
  splitWordList,
  trimQuotes,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
  compareSemver,
  WORLDVIEW_CATEGORIES,
  buildLoreRelationGraph,
  computeGraphLayout,
  auditWorldbookHealth,
  formatAuditMarkdown,
} from './engine.js';

const OVERLAY_ID = 'wblp-overlay';
const SETTINGS_PANEL_ID = 'wblp-extension-settings';
const GLOBAL_API_NAME = 'WorldbookLorePopup';
const REPO_HOMEPAGE = 'https://github.com/qizhanxingyue/st-worldbook-lore-popup';
const RAW_MANIFEST_BASE = 'https://raw.githubusercontent.com/qizhanxingyue/st-worldbook-lore-popup';
// 跳过代码块、按钮、链接、输入框，以及原版单卡脚本已包裹的 [data-wb-lore-link]（和平共处不重包）
const SKIP_SELECTOR = [
  'script', 'style', 'noscript', 'pre', 'code', 'textarea', 'select', 'option',
  'button', 'a', 'iframe', 'summary', 'svg', 'math', '.ap-upd-wrap',
  '[contenteditable="true"]', '[data-wblp-link]', '[data-wblp-skip]',
  '[data-wb-lore-link]', '[data-wb-lore-skip]',
].join(',');

const IMMEDIATE_RECENT_FLOORS = 6;
const IDLE_BUDGET_MS = 8;

const state = {
  activated: false,
  orb: null,
  abort: null,
  editTimer: null,
  running: false,
  streamingUntil: 0,
  stEventsBound: false,
  postRenderTimers: [],
  mutatingDom: false,
  currentCardKey: 'default',
  currentCardLabel: '未选择角色',
  loadedBooks: [],
  rawEntries: [],
  bookCache: new Map(),     // bookName -> rawEntry[]
  charDeepCache: new Map(), // avatar -> deepCharObj | null
  db: {
    entries: [],
    entryMap: new Map(),
    stageGroups: new Map(),
    routing: null,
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
    tab: 'directory',
    tabs: null,
    dirLimit: 80,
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
    viewMode: 'entry',     // 'entry' | 'chooser' | 'directory' | 'worldview' | 'insight' | 'settings'
    currentEntryId: null,
    currentStageGroupKey: '',
    showingRaw: false,
    focusAlias: '',
    showingFullEntry: false,
    activeSlice: null,
    scopeBar: null,
    scopeNoteEl: null,
    scopeToggleBtn: null,
    historyStack: [],      // 页面、选中条目、滚动位置与焦点
    dirFilter: 'all',      // 'all' | 'active' | 'muted' | 'constant' | 'selective'
    dirQuery: '',
    wvMode: 'brief',       // 'brief' | 'detailed'
    wvCategory: 'all',
    wvQuery: '',
    insightMode: 'graph',  // 'graph' | 'audit'
    graphCategory: 'all',
    graphOnlyConnected: false,
    graphQuery: '',
    graphSelectedId: '',
    auditFilter: 'enabled', // 'enabled' | 'constant' | 'selective' | 'all'
    auditQuery: '',
    auditLimit: 40,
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

/**
 * 只读读取当前会话的最新 MVU `stat_data`（自动跳过新楼层空变量壳、合并世界书 `[InitVar]` 初始默认值，不写任何宿主状态）
 */
function readLiveMvuStatData() {
  const base = state.db.routing?.initStatData || null;
  let live = null;

  try {
    const mvu = globalThis.Mvu;
    if (mvu && typeof mvu.getMvuData === 'function') {
      live = extractNonEmptyStatData(mvu.getMvuData({ type: 'message', message_id: 'latest' }));
    }
  } catch {}

  if (!live) {
    try {
      const helper = getHelper();
      if (helper && typeof helper.getVariables === 'function') {
        const lastId = typeof helper.getLastMessageId === 'function' ? helper.getLastMessageId() : 'latest';
        if (lastId !== null && lastId !== undefined) {
          live = extractNonEmptyStatData(helper.getVariables({ type: 'message', message_id: lastId }));
        }
      }
    } catch {}
  }

  if (!live) {
    try {
      const ctx = getSTContext();
      if (ctx) {
        live = extractLiveStatDataFromChat(ctx.chat, null);
      }
    } catch {}
  }

  if (!live) {
    try {
      const helper = getHelper();
      if (helper && typeof helper.getVariables === 'function') {
        live = extractNonEmptyStatData(helper.getVariables({ type: 'chat' }));
      }
    } catch {}
  }

  if (!live) {
    try {
      const mvu = globalThis.Mvu;
      if (mvu && typeof mvu.getMvuData === 'function') {
        live = extractNonEmptyStatData(mvu.getMvuData({ type: 'chat' }));
      }
    } catch {}
  }

  if (!live) {
    try {
      const ctx = getSTContext();
      if (ctx?.chatMetadata) {
        live = extractNonEmptyStatData(ctx.chatMetadata.variables);
      }
    } catch {}
  }

  if (!base && !live) return null;
  return deepMergeStatData(base || {}, live || {});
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

  const epoch = state.reloadSeq;
  const helper = getHelper();
  if (helper && typeof helper.getWorldbook === 'function') {
    try {
      const res = await helper.getWorldbook(bookName);
      const arr = Array.isArray(res) ? res : (res && Array.isArray(res.entries) ? res.entries : null);
      if (arr) {
        if (epoch === state.reloadSeq) state.bookCache.set(bookName, arr);
        return arr;
      }
    } catch {}
  }

  if (epoch !== state.reloadSeq || !state.running) return [];
  const ctx = getSTContext();
  const headers = {
    ...(ctx && typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {}),
    'Content-Type': 'application/json',
  };

  try {
    const resp = await fetch('/api/worldinfo/get', {
      signal: state.abort?.signal,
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
      if (epoch === state.reloadSeq) state.bookCache.set(bookName, arr);
      return arr;
    }
  } catch {}

  return [];
}

function extractCharacterBookFromCharObj(ch) {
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

function readEmbeddedCharacterBookFallback(ctx) {
  if (!ctx || !Array.isArray(ctx.characters) || ctx.characterId === undefined) return null;
  return extractCharacterBookFromCharObj(ctx.characters[ctx.characterId]);
}

async function fetchDeepCharacterFallback(ctx, useCache = true) {
  if (!ctx || ctx.groupId || !Array.isArray(ctx.characters) || ctx.characterId === undefined) return null;
  const ch = ctx.characters[ctx.characterId];
  const avatar = ch && typeof ch.avatar === 'string' ? ch.avatar.trim() : '';
  if (!avatar) return null;
  if (useCache && state.charDeepCache.has(avatar)) {
    return state.charDeepCache.get(avatar);
  }
  const epoch = state.reloadSeq;
  try {
    const resp = await fetch('/api/characters/get', {
      signal: state.abort?.signal,
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ avatar_url: avatar }),
    });
    if (resp.ok) {
      const deep = await resp.json();
      if (deep && typeof deep === 'object') {
        if (epoch === state.reloadSeq) state.charDeepCache.set(avatar, deep);
        return deep;
      }
    }
  } catch {}
  return null;
}

function createEmptyDb() {
  return {
    entries: [],
    entryMap: new Map(),
    stageGroups: new Map(),
    routing: null,
    aliasIndex: new Map(),
    trie: null,
    stats: { totalEntries: 0, activeEntries: 0, mutedEntries: 0, keywordCount: 0 },
  };
}

function isPluginActive(settings = getSettings()) {
  return Boolean(state.running && settings.pluginEnabled !== false);
}

function isLinkingActive(settings = getSettings()) {
  return Boolean(isPluginActive(settings) && settings.enabled);
}

async function reloadWorldbooks(clearCache = false) {
  if (!state.running) return;
  const seq = ++state.reloadSeq;
  if (clearCache) {
    state.bookCache.clear();
    state.charDeepCache.clear();
  }

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  state.currentCardKey = identity.key;
  state.currentCardLabel = identity.label;

  if (settings.pluginEnabled === false) {
    state.loadedBooks = [];
    state.rawEntries = [];
    state.db = createEmptyDb();
    relinkAllMessages();
    updateSettingsPanelUI();
    return;
  }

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

  // 若勾选了角色主书但外部世界书未读到主书（如导入 PNG 卡时未勾选单独导入世界书），依次从内存 character_book 与 /api/characters/get 深读兜底
  const ctx = getSTContext();
  const hasPrimaryLoaded = loadedBooks.some(b => String(b.roleLabel || '').includes('主书'));
  let deepCharObj = null;
  if (!hasPrimaryLoaded && settings.sources?.charPrimary) {
    let embedded = readEmbeddedCharacterBookFallback(ctx);
    if (!embedded) {
      deepCharObj = await fetchDeepCharacterFallback(ctx, !clearCache);
      if (seq !== state.reloadSeq || !state.running) return;
      embedded = extractCharacterBookFromCharObj(deepCharObj);
    }
    if (embedded) {
      loadedBooks.push({ name: embedded.bookName, roleLabel: '卡片内置', count: embedded.entries.length });
      embedded.entries.forEach((raw, idx) => {
        const item = normalizeRawEntry(raw, embedded.bookName, idx);
        if (item) normalized.push(item);
      });
    }
  }

  // 可选：当单人角色卡将主角完整档案写在角色主描述（description）而非世界书中时，自动补充一条主角设定档案
  if (settings.includeCharDescription !== false && ctx && !ctx.groupId && Array.isArray(ctx.characters) && ctx.characterId !== undefined) {
    const ch = ctx.characters[ctx.characterId];
    let desc = String(ch?.data?.description ?? ch?.description ?? '').trim();
    if (!desc && ch?.avatar && !deepCharObj) {
      deepCharObj = await fetchDeepCharacterFallback(ctx, !clearCache);
      if (seq !== state.reloadSeq || !state.running) return;
    }
    if (!desc && deepCharObj) {
      desc = String(deepCharObj?.data?.description ?? deepCharObj?.description ?? '').trim();
    }
    const cleanCharName = trimQuotes(String(identity.charName || '').trim());
    const compactCharName = cleanCharName.replace(/\s+/g, '');
    if (desc.length >= 40 && cleanCharName && cleanCharName !== '角色') {
      const targetNorms = new Set([cleanCharName.toLowerCase(), compactCharName.toLowerCase()].filter(Boolean));
      const alreadyCovered = normalized.some(e => {
        if (!e || !e.enabled) return false;
        const names = [e.display, e.fullName, ...(e.keys || [])].map(x => trimQuotes(String(x || '')).replace(/\s+/g, '').toLowerCase());
        return names.some(n => targetNorms.has(n));
      });
      if (!alreadyCovered) {
        const extraKeys = (compactCharName && compactCharName !== cleanCharName) ? [compactCharName] : [];
        const descEntry = normalizeRawEntry({
          uid: '__char_desc__',
          comment: `[角色档案] ${cleanCharName}`,
          keys: extraKeys,
          constant: true,
          enabled: true,
          content: desc,
          order: -10,
        }, '角色主描述', -1);
        if (descEntry) normalized.unshift(descEntry);
      }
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
    const m = state.modal;
    const y = m.bodyEl.scrollTop;
    if (m.viewMode === 'directory') {
      renderDirectoryView();
      m.bodyEl.scrollTop = y;
    } else if (m.viewMode === 'worldview') {
      renderWorldviewView();
      m.bodyEl.scrollTop = y;
    } else if (m.viewMode === 'insight') {
      renderInsightView();
      m.bodyEl.scrollTop = y;
    } else if (m.viewMode === 'entry') {
      const refreshedGroup = m.currentStageGroupKey ? state.db.stageGroups?.get(m.currentStageGroupKey) : null;
      if (refreshedGroup) {
        m.currentEntryId = refreshedGroup.entries[0]?.id || m.currentEntryId;
      }
      const curEntry = state.db.entryMap.get(m.currentEntryId);
      if (curEntry) {
        m.footLeftEl.textContent = formatBookDisplayName(curEntry.bookName);
        m.footLeftEl.title = curEntry.bookName;
        m.footRightEl.textContent = curEntry.linkActive
          ? '正文画线：已开启'
          : `正文画线：已静默（${curEntry.muteReason || '未启用'}）`;
        renderCurrentEntryBody();
        m.bodyEl.scrollTop = y;
      } else {
        openPage('directory', m.opener);
      }
    }
  }
}

/* ==================== 高性能防卡顿 DOM 扫描与增量队列 ==================== */

function isHostStreaming() {
  if (state.streamingUntil > 0) {
    if (performance.now() < state.streamingUntil) return true;
    state.streamingUntil = 0;
  }
  try {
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
  if (!text.length) return;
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

function scanSingleMesText(mesText, ignoreProcessed = false) {
  const settings = getSettings();
  const trie = state.db.trie;
  if (!isLinkingActive(settings) || !trie || !trie.size || !mesText || !mesText.isConnected) return;

  const walker = document.createTreeWalker(mesText, NodeFilter.SHOW_TEXT, null);
  const targets = [];
  let node = walker.nextNode();
  while (node) {
    if (node.nodeValue && node.nodeValue.trim() && (ignoreProcessed || !state.processedTexts.has(node))) {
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
    if (!isLinkingActive()) {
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
  if (!isLinkingActive() || !mesText) return;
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
function scanAllChatFloors(force = false, ignoreRecentProcessed = false) {
  if (!isLinkingActive()) return;
  const trie = state.db.trie;
  if (!trie || !trie.size) return;

  const chat = document.getElementById('chat');
  if (!chat) return;
  const allNodes = [...chat.querySelectorAll('.mes_text')];
  if (!allNodes.length) return;

  const ctx = getSTContext();
  const recentStart = Math.max(0, allNodes.length - IMMEDIATE_RECENT_FLOORS);

  if (force || !isHostStreaming()) {
    for (let i = allNodes.length - 1; i >= recentStart; i--) {
      const el = allNodes[i];
      if (shouldProcessMesText(el, ctx)) scanSingleMesText(el, ignoreRecentProcessed);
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
  if (isLinkingActive()) {
    scanAllChatFloors();
  }
}

/* ==================== 档案阅读器与目录管理模态框 ==================== */
/* 视图共享同一个模态框、焦点管理及历史栈。 */

const glyphs = {
  book: 'M12 6Q7 2 2 4v14q5-2 10 2 5-4 10-2V4q-5-2-10 2v14M5 8l4 1M5 12l4 1m6-4 4-1m-4 5 4-1',
  compass: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0M17 7l-3 7-7 3 3-7zM11 11l2 2',
  settings: 'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M10 6a2 2 0 11-4 0 2 2 0 014 0M18 12a2 2 0 11-4 0 2 2 0 014 0M12 18a2 2 0 11-4 0 2 2 0 014 0',
  close: 'M5 5l14 14M5 19L19 5',
  search: 'M17 10a7 7 0 11-14 0 7 7 0 0114 0m-2 5 6 6',
  back: 'M21 12H3m7-7-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  reset: 'M3 5v6h6M4 10a8.5 8.5 0 117 11',
  copy: 'M9 8h11v13H9zM6 16H4V3h11v2',
  update: 'M12 2v13l-5-5m5 5 5-5M3 15v5h18v-5',
  check: 'M4 13l5 5 11-12',
  star: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z',
  quill: 'M2 22l14-14M6 18l1-9 7-6 7-1-1 7-4 4-4 1 2 1-3 3z',
  world: 'M22 12a10 10 0 11-20 0 10 10 0 0120 0M12 2q-9 10 0 20 9-10 0-20M2 12h20M4 6q8 4 16 0M4 18q8-4 16 0',
  character: 'M16 8a4 4 0 11-8 0 4 4 0 018 0M4 20q0-6 8-6t8 6zM12 14v6',
  geography: 'M1 19l7-12 3 5 4-8 8 15zM8 18l3-6M5 12l3 1 2-1m2-2 3 1 3-1',
  faction: 'M12 2l8 3v6q0 6-8 11-8-5-8-11V5zM8 8l4 2 4-2m-4 2v6',
  species_item: 'M3 9l5-6h8l5 6-9 12zM3 9h18M8 3l2 6 2 12 2-12 2-6',
  other: 'M5 3h14v18l-7-4-7 4zM9 8h6m-6 4h3',
  moon: 'M21 14A10 10 0 0110 3a9.5 9.5 0 1011 11zm-4-12v6m-3-3h6',
  sun: 'M17 12a5 5 0 11-10 0 5 5 0 0110 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1',
  power: 'M12 2v9m6.36-4.36a9 9 0 11-12.72 0',
  network: 'M6 7a2.5 2.5 0 115 0 2.5 2.5 0 01-5 0zm10 4a2.5 2.5 0 115 0 2.5 2.5 0 01-5 0zM7 18a2.5 2.5 0 115 0 2.5 2.5 0 01-5 0zm3.6-9.6l5.6 1.9M9.3 9.4l.1 6.1m6.9-3.1l-4.6 4.1',
  pulse: 'M3 12h4l2.5-6 4 12 2.5-6H21',
  zoomIn: 'M11 8v6m-3-3h6m4 4l4 4m-2-9a7 7 0 11-14 0 7 7 0 0114 0z',
  zoomOut: 'M8 11h6m4 4l4 4m-2-9a7 7 0 11-14 0 7 7 0 0114 0z',
  warn: 'M12 4L3 19h18L12 4zm0 5v4.5m0 3h.01',
};
function ui(tag, cls, ...children) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...children);
  return el;
}
const block = (cls, ...children) => ui('div', cls, ...children);
const labelText = (cls, text) => ui('span', cls, text);
function glyph(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'wblp-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', glyphs[name] || glyphs.book);
  svg.append(path);
  return svg;
}
function action(cls, title, handler, symbol) {
  const btn = ui('button', cls);
  btn.type = 'button';
  if (symbol) btn.append(glyph(symbol));
  if (title) btn.append(title);
  btn.addEventListener('click', handler);
  return btn;
}
function later(fn, delay) {
  const timer = setTimeout(() => {
    state.timers.delete(timer);
    if (state.running) fn();
  }, delay);
  state.timers.add(timer);
  return timer;
}
function syncModalViewport() {
  const { overlay } = state.modal;
  if (!overlay) return;
  const vp = globalThis.visualViewport;
  const height = vp?.height || globalThis.innerHeight;
  Object.assign(overlay.style, {
    top: (vp?.offsetTop || 0) + 'px',
    left: (vp?.offsetLeft || 0) + 'px',
    width: (vp?.width || globalThis.innerWidth) + 'px',
    height: height + 'px',
  });
  overlay.classList.toggle('wblp-short', height < 485);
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

const pages = [
  ['directory', '档案目录', 'book'],
  ['worldview', '世界观总结', 'compass'],
  ['insight', '图谱与体检', 'network'],
  ['settings', '设置与形象', 'settings'],
];

function openPage(key, opener = null, fromTab = false) {
  if (!state.running) return;
  const m = state.modal;
  if (m.isOpen && m.viewMode === key && fromTab) return;
  if (m.isOpen && ['entry', 'chooser'].includes(m.viewMode) && fromTab) rememberView();
  if (m.isOpen && m.viewMode === 'settings') flushTextChanges();
  openModalShell(opener);
  m.currentEntryId = null;
  m.currentStageGroupKey = '';
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.viewMode = key;
  m.tab = key;
  m.bodyEl.scrollTop = 0;
  if (key === 'directory') renderDirectoryView();
  else if (key === 'worldview') renderWorldviewView();
  else if (key === 'insight') renderInsightView();
  else renderSettings();
  if (fromTab) focusQuiet(m.tabs.get(key));
}
function focusQuiet(node) {
  try { node?.focus({ preventScroll: true }); } catch {}
}
function rememberView() {
  const m = state.modal;
  if (!m.isOpen) return;
  const { viewMode, currentEntryId, currentStageGroupKey, showingRaw, focusAlias, showingFullEntry, tab, chooser } = m;
  const focusIndex = [...m.bodyEl.querySelectorAll('button,[tabindex="0"]')].indexOf(document.activeElement);
  m.historyStack.push({ viewMode, currentEntryId, currentStageGroupKey, showingRaw, focusAlias, showingFullEntry, tab, chooser, focusIndex, top: m.bodyEl.scrollTop });
  if (m.historyStack.length > 60) m.historyStack.shift();
}
function restoreView() {
  const m = state.modal;
  let prev;
  do { prev = m.historyStack.pop(); }
  while (prev?.viewMode === 'entry' && !state.db.entryMap.has(prev.currentEntryId));
  if (!prev) return openPage('directory');
  if (m.viewMode === 'settings') flushTextChanges();
  m.tab = prev.tab;
  if (prev.viewMode === 'entry') {
    const singleLayer = !prev.currentStageGroupKey;
    showEntryById(prev.currentEntryId, m.opener, false, prev.focusAlias || '', singleLayer);
    if (prev.showingRaw || prev.showingFullEntry) {
      m.showingRaw = Boolean(prev.showingRaw);
      m.showingFullEntry = Boolean(prev.showingFullEntry);
      renderCurrentEntryBody();
    }
  } else if (prev.viewMode === 'chooser') {
    openChooserModal(prev.chooser.alias, prev.chooser.candidateIds);
  } else openPage(prev.viewMode);
  m.bodyEl.scrollTop = prev.top;
  const prevNode = m.bodyEl.querySelectorAll('button,[tabindex="0"]')[prev.focusIndex];
  focusQuiet(prevNode || m.tabs.get(m.tab));
}
function updateHeader() {
  const m = state.modal;
  if (!m.overlay) return;
  m.overlay.dataset.view = m.viewMode;
  m.backBtn.hidden = !m.historyStack.length;
  m.rawToggleBtn.hidden = m.viewMode !== 'entry';
  if (m.viewMode !== 'entry' && m.scopeBar) {
    m.scopeBar.hidden = true;
    m.scopeToggleBtn.hidden = true;
  }
  for (const [key, btn] of m.tabs) {
    btn.setAttribute('aria-selected', String(m.tab === key));
    btn.tabIndex = m.tab === key ? 0 : -1;
  }
  m.bodyEl.setAttribute('aria-labelledby', m.tabs.get(m.tab).id);
  const main = m.viewMode === m.tab;
  if (main) {
    m.kickerEl.textContent = state.currentCardLabel;
    m.kickerEl.title = state.currentCardLabel;
    m.titleEl.textContent = '世界书档案';
    m.subtitleEl.hidden = true;
    m.footLeftEl.textContent = '';
    m.footRightEl.textContent = '';
  }
  m.footer.hidden = main;
}

function ensureModal() {
  const m = state.modal;
  if (m.overlay?.isConnected) return;
  document.getElementById(OVERLAY_ID)?.remove();
  const overlay = block();
  overlay.id = OVERLAY_ID;
  overlay.hidden = true;
  const dialog = block('wblp-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'wblp-dialog-title');
  dialog.tabIndex = -1;
  const backBtn = action('wblp-action-btn wblp-back', '返回', restoreView, 'back');
  const rawToggleBtn = action('wblp-action-btn', '', () => {
    m.showingRaw = !m.showingRaw;
    renderCurrentEntryBody();
  });
  const closeBtn = action('wblp-close', '', closeModal, 'close');
  closeBtn.setAttribute('aria-label', '关闭弹窗');
  const titleEl = ui('h2', 'wblp-title');
  titleEl.id = 'wblp-dialog-title';
  const kickerEl = block('wblp-kicker');
  const subtitleEl = block('wblp-subtitle');
  const seal = block('wblp-seal', glyph('book'));
  const head = block('wblp-head', block('wblp-head-top', seal,
    block('wblp-caption', titleEl, kickerEl),
    block('wblp-head-actions', backBtn, rawToggleBtn, closeBtn)), subtitleEl);
  const tabs = new Map();
  const strip = block('wblp-tabs');
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', '世界书档案');
  for (const [i, [key, title, icon]] of pages.entries()) {
    const btn = action('wblp-tab', title, () => openPage(key, m.opener, true), icon);
    btn.setAttribute('role', 'tab');
    btn.id = 'wblp-tab-' + key;
    btn.setAttribute('aria-controls', 'wblp-page');
    btn.addEventListener('keydown', ev => {
      const len = pages.length;
      const idx = { ArrowRight: (i + 1) % len, ArrowLeft: (i + len - 1) % len, Home: 0, End: len - 1 }[ev.key];
      if (typeof idx !== 'number') return;
      ev.preventDefault();
      openPage(pages[idx][0], m.opener, true);
    });
    tabs.set(key, btn);
    strip.append(btn);
  }
  const scopeNoteEl = labelText('wblp-scope-note', '');
  const scopeToggleBtn = action('wblp-scope-btn', '', () => {
    m.showingFullEntry = !m.showingFullEntry;
    renderCurrentEntryBody();
  });
  scopeToggleBtn.hidden = true;
  const scopeBar = block('wblp-scope-bar', scopeNoteEl, scopeToggleBtn);
  scopeBar.hidden = true;
  const bodyEl = block('wblp-body');
  bodyEl.id = 'wblp-page';
  bodyEl.tabIndex = 0;
  bodyEl.setAttribute('role', 'tabpanel');
  const footLeftEl = ui('span');
  const footRightEl = ui('span');
  const footer = block('wblp-foot', footLeftEl, footRightEl);
  dialog.append(head, strip, scopeBar, bodyEl, footer);
  overlay.append(dialog);
  overlay.addEventListener('click', ev => {
    if (ev.target === overlay) return closeModal();
    const choice = closestFromTarget(ev.target, '[data-wblp-choose]');
    if (choice) {
      const chosenAlias = m.chooser?.alias || '';
      rememberView();
      showEntryById(choice.dataset.wblpChoose, m.opener, false, chosenAlias);
      return;
    }
    const inner = closestFromTarget(ev.target, '[data-wblp-inner]');
    if (inner) activateAlias(inner.dataset.wblpInner, m.opener, m.currentEntryId);
  });
  document.body.append(overlay);
  Object.assign(m, { overlay, dialog, kickerEl, backBtn, rawToggleBtn, tabs, closeBtn,
    titleEl, subtitleEl, scopeBar, scopeNoteEl, scopeToggleBtn, bodyEl, footer, footLeftEl, footRightEl });
  applyRootAttributes();
}

function openModalShell(opener) {
  ensureModal();
  const m = state.modal;
  if (m.isOpen) return;
  m.opener = opener || document.activeElement;
  m.tab = 'directory';
  m.prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  m.overlay.hidden = false;
  m.isOpen = true;
  syncModalViewport();
  bindModalViewport();
  focusQuiet(m.dialog);
}

function closeModal() {
  const m = state.modal;
  if (!m.isOpen) return;
  const opener = m.opener;
  m.isOpen = false;
  flushTextChanges();
  m.historyStack = [];
  m.chooser = null;
  m.currentEntryId = null;
  m.currentStageGroupKey = '';
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.vpCleanup?.();
  m.overlay.hidden = true;
  m.bodyEl.replaceChildren();
  document.body.style.overflow = m.prevOverflow || '';
  m.opener = null;
  if (opener?.isConnected) focusQuiet(opener);
}
/* ---------- 安全富文本排版 + 弹窗内关联词互跳 ---------- */

function appendInlineWithLinks(parent, text, currentEntryId, linkContext = null) {
  const settings = getSettings();
  const trie = (settings.enableInnerLinks && state.db.trie && currentEntryId) ? state.db.trie : null;
  const allowSiblings = Boolean(linkContext && linkContext.allowSameEntrySiblings);
  const selfTokens = (linkContext && linkContext.selfTokens) || null;
  const extraExcludeIds = (linkContext && Array.isArray(linkContext.extraExcludeIds)) ? linkContext.extraExcludeIds : [];
  const excludeSet = (!allowSiblings && (currentEntryId || extraExcludeIds.length))
    ? new Set([currentEntryId, ...extraExcludeIds].filter(Boolean))
    : null;

  const isSelfSliceAlias = alias => {
    if (!allowSiblings || !currentEntryId) return false;
    const ids = state.db.aliasIndex.get(alias) || [];
    if (!ids.length || ids.some(id => id !== currentEntryId)) return false;
    if (!selfTokens) return false;
    return selfTokens.has(trimQuotes(alias).replace(/\s+/g, '').toLowerCase());
  };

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
      if (isSelfSliceAlias(h.alias)) continue;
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

function renderRichLoreText(container, text, currentEntryId, linkContext = null) {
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
      appendInlineWithLinks(h, heading[2], currentEntryId, linkContext);
      container.appendChild(h);
      continue;
    }

    const section = /^【(.+)】$/.exec(trimmed);
    if (section) {
      closeList();
      const div = document.createElement('div');
      div.className = 'wblp-section';
      appendInlineWithLinks(div, section[0], currentEntryId, linkContext);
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
      appendInlineWithLinks(li, ulMatch[1], currentEntryId, linkContext);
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
      appendInlineWithLinks(li, olMatch[1], currentEntryId, linkContext);
      list.appendChild(li);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      closeList();
      const q = document.createElement('blockquote');
      appendInlineWithLinks(q, quote[1], currentEntryId, linkContext);
      container.appendChild(q);
      continue;
    }

    closeList();
    const p = document.createElement('p');
    appendInlineWithLinks(p, trimmed, currentEntryId, linkContext);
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

function highlightAndScrollToAlias(container, alias, preferredHeading = '') {
  const needle = trimQuotes(String(alias || '').trim());
  if (!container || !needle) return false;
  const lowerNeedle = needle.toLowerCase();
  const lowerPref = String(preferredHeading || '').trim().toLowerCase();

  const findInRoot = root => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest('.wblp-whole-title, pre, code')) continue;
      const idx = (node.nodeValue || '').toLowerCase().indexOf(lowerNeedle);
      if (idx !== -1) return { node, idx };
    }
    return null;
  };

  let hit = null;
  if (lowerPref) {
    for (const blockEl of container.querySelectorAll('h3, h4, h5, h6, .wblp-section, li, p')) {
      if ((blockEl.textContent || '').toLowerCase().includes(lowerPref)) {
        hit = findInRoot(blockEl);
        if (hit) break;
      }
    }
  }
  if (!hit) hit = findInRoot(container);
  if (!hit) return false;

  const targetNode = hit.idx > 0 ? hit.node.splitText(hit.idx) : hit.node;
  if (targetNode.nodeValue.length > needle.length) {
    targetNode.splitText(needle.length);
  }
  const mark = document.createElement('mark');
  mark.className = 'wblp-focus-hit';
  targetNode.parentNode.replaceChild(mark, targetNode);
  mark.appendChild(targetNode);

  // 仅滚动弹窗内部容器，避免在 iOS Safari 下带动底层酒馆聊天页面位移
  const cRect = container.getBoundingClientRect();
  const mRect = mark.getBoundingClientRect();
  if (cRect.height > 0) {
    const offset = (mRect.top - cRect.top) + container.scrollTop - Math.min(72, cRect.height * 0.22);
    container.scrollTop = Math.max(0, Math.round(offset));
  }
  return true;
}

function buildSelfSliceTokens(focusAlias, slice) {
  const set = new Set();
  const add = raw => {
    const s = trimQuotes(String(raw || '').trim()).replace(/\s+/g, '').toLowerCase();
    if (s) set.add(s);
  };
  add(focusAlias);
  if (slice) {
    add(slice.shortTitle);
    add(slice.subTitle);
    const cleanSub = String(slice.subTitle || '').replace(/^\s*\(?[0-9一二三四五六七八九十]+\)?[.、)）]\s*/, '');
    for (const seg of cleanSub.split(/[·\/｜|与和&＆、]/)) {
      if (seg && seg.trim().length >= 2) add(seg);
    }
    for (const m of String(slice.subTitle || '').matchAll(/[「『“"（(]([^」』”"）)\n]{1,24})[」』”"）)]/g)) {
      add(m[1]);
    }
  }
  return set;
}

function renderCurrentEntryBody() {
  const m = state.modal;
  const entry = state.db.entryMap.get(m.currentEntryId);
  if (!entry || !m.bodyEl) return;

  const settings = getSettings();
  const identity = resolveCurrentCardIdentity();
  const statData = readLiveMvuStatData();
  const lockSpoilers = Boolean(settings.lockAffectionSpoilers);

  // 分层好感度档案组（如 `角色档｜沈知夏｜01表层/02中层/03底层`）合并展示视图
  const activeGroup = m.currentStageGroupKey
    ? state.db.stageGroups?.get(m.currentStageGroupKey)
    : null;

  if (activeGroup) {
    m.activeSlice = null;
    const tierState = resolveStagedGroupState(activeGroup, statData, state.db.routing, lockSpoilers);
    const lead = activeGroup.entries[0] || entry;
    const rawCombined = tierState.unlockedEntries.map(le => `【${le.fullName}】\n${le.content}`).join('\n\n---\n\n');
    const cleanLayers = [];
    let hasDiff = false;
    let hasConditional = false;
    for (const le of tierState.unlockedEntries) {
      const prep = prepareEntryContent(le.content, {
        userName: identity.userName,
        charName: identity.charName,
        cleanPromptNoise: settings.cleanPromptNoise && !m.showingRaw,
        statData,
        lockAffectionSpoilers: lockSpoilers,
      });
      if (prep.hasCleanedDiff) hasDiff = true;
      if (prep.hasEjsConditional) hasConditional = true;
      if (prep.text) cleanLayers.push(prep.text);
    }

    // 开启好感防剧透锁时隐藏“查看原文”，防止点出未触发的 EJS 隐藏分支源码
    if (!lockSpoilers && settings.cleanPromptNoise && (hasDiff || hasConditional)) {
      m.rawToggleBtn.hidden = false;
      m.rawToggleBtn.textContent = m.showingRaw ? '净读视图' : '查看原文';
    } else {
      m.rawToggleBtn.hidden = true;
      if (lockSpoilers) m.showingRaw = false;
    }

    m.titleEl.textContent = activeGroup.title;
    const kickerParts = [formatBookDisplayName(activeGroup.bookName)];
    if (activeGroup.category) kickerParts.push(activeGroup.category);
    kickerParts.push('好感度分层档案');
    m.kickerEl.textContent = kickerParts.join(' · ');

    const allOtherNames = [...new Set([...lead.parts.slice(1), ...lead.aliases, ...lead.derivedAliases])]
      .filter(n => n && n !== activeGroup.title)
      .slice(0, 8);
    if (allOtherNames.length) {
      m.subtitleEl.textContent = `关联词：${allOtherNames.join(' / ')}`;
      m.subtitleEl.hidden = false;
    } else {
      m.subtitleEl.textContent = '';
      m.subtitleEl.hidden = true;
    }

    if (m.scopeBar) {
      m.scopeBar.hidden = false;
      m.scopeToggleBtn.hidden = true;
      if (lockSpoilers) {
        const favPrefix = tierState.affection !== null
          ? `当前好感度 ${tierState.affection}${tierState.mindStage ? `（${tierState.mindStage}）` : ''} · `
          : '';
        const layerNote = tierState.unlockedCount < tierState.totalCount
          ? `已解锁 ${tierState.unlockedCount}/${tierState.totalCount} 层${tierState.nextGate !== null ? `（下一层需好感 ${tierState.nextGate}）` : '（深层待解锁）'}`
          : `已解锁全部 ${tierState.totalCount}/${tierState.totalCount} 层`;
        m.scopeNoteEl.textContent = favPrefix + layerNote;
      } else {
        m.scopeNoteEl.textContent = `好感防剧透已关闭 · 正在显示全部 ${tierState.totalCount}/${tierState.totalCount} 层设定`;
      }
    }

    if (m.showingRaw) {
      m.bodyEl.replaceChildren(ui('pre', 'wblp-codeblock', rawCombined));
    } else {
      renderRichLoreText(m.bodyEl, cleanLayers.join('\n\n---\n\n'), lead.id, {
        extraExcludeIds: activeGroup.entryIds,
      });
    }

    if (m.titleEl.scrollWidth > m.titleEl.clientWidth) {
      m.bodyEl.prepend(ui('h3', 'wblp-whole-title', activeGroup.title));
    }
    m.bodyEl.scrollTop = 0;
    return;
  }

  const prepared = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: settings.cleanPromptNoise && !m.showingRaw,
    statData,
    lockAffectionSpoilers: lockSpoilers,
  });

  // 只有当条目确实含有被清洗掉的模板/标签噪声，且未处于 EJS 条件分支防剧透保护中时，才展示“查看原文”切换按钮
  const probeClean = prepareEntryContent(entry.content, {
    userName: identity.userName,
    charName: identity.charName,
    cleanPromptNoise: true,
    statData,
    lockAffectionSpoilers: lockSpoilers,
  });

  if (settings.cleanPromptNoise && probeClean.hasCleanedDiff && !(lockSpoilers && probeClean.hasEjsConditional)) {
    m.rawToggleBtn.hidden = false;
    m.rawToggleBtn.textContent = m.showingRaw ? '净读视图' : '查看原文';
  } else {
    m.rawToggleBtn.hidden = true;
    if (lockSpoilers && probeClean.hasEjsConditional) m.showingRaw = false;
  }

  const sliceSourceText = m.showingRaw ? probeClean.text : prepared.text;
  const slice = (settings.focusSubEntries && m.focusAlias)
    ? extractSubEntrySlice(sliceSourceText, m.focusAlias, entry.title, {
        entryDisplay: entry.display,
        entryFullName: entry.fullName,
        honorificSuffixes: splitWordList(settings.honorificSuffixes),
      })
    : { matched: false, sliceText: '', subTitle: '', shortTitle: '' };
  m.activeSlice = slice;

  const isFocusedView = Boolean(slice.matched && !m.showingFullEntry && !m.showingRaw);
  const allOtherNames = [...new Set([...entry.parts.slice(1), ...entry.aliases, ...entry.derivedAliases])]
    .filter(n => n && n !== entry.title);

  if (isFocusedView) {
    m.titleEl.textContent = slice.subTitle;
    m.kickerEl.textContent = `摘自：${entry.title} · ${formatBookDisplayName(entry.bookName)}`;
    const selfSet = buildSelfSliceTokens(m.focusAlias, slice);
    const localNames = allOtherNames
      .filter(n => !selfSet.has(trimQuotes(n).replace(/\s+/g, '').toLowerCase()) && slice.sliceText.includes(n))
      .slice(0, 6);
    if (localNames.length) {
      m.subtitleEl.textContent = `本节关联词：${localNames.join(' / ')}`;
      m.subtitleEl.hidden = false;
    } else {
      m.subtitleEl.textContent = '';
      m.subtitleEl.hidden = true;
    }
  } else {
    m.titleEl.textContent = entry.title;
    const kickerParts = [formatBookDisplayName(entry.bookName)];
    if (entry.category) kickerParts.push(entry.category);
    kickerParts.push(entry.strategyType === 'constant' ? '常驻设定' : '触发词条');
    m.kickerEl.textContent = kickerParts.join(' · ');
    const topNames = allOtherNames.slice(0, 8);
    if (topNames.length) {
      m.subtitleEl.textContent = `关联词：${topNames.join(' / ')}`;
      m.subtitleEl.hidden = false;
    } else {
      m.subtitleEl.textContent = '';
      m.subtitleEl.hidden = true;
    }
  }

  if (m.scopeBar) {
    if (slice.matched && !m.showingRaw) {
      m.scopeBar.hidden = false;
      m.scopeToggleBtn.hidden = false;
      if (!m.showingFullEntry) {
        m.scopeNoteEl.textContent = `仅显示「${slice.shortTitle}」相关设定（合集：${entry.title}）`;
        m.scopeToggleBtn.textContent = '查看合集全篇';
      } else {
        m.scopeNoteEl.textContent = `正在显示《${entry.title}》完整合集`;
        m.scopeToggleBtn.textContent = `只看「${slice.shortTitle}」`;
      }
    } else {
      m.scopeBar.hidden = true;
      m.scopeToggleBtn.hidden = true;
    }
  }

  if (m.showingRaw) {
    m.bodyEl.replaceChildren(ui('pre', 'wblp-codeblock', probeClean.rawText));
  } else if (isFocusedView) {
    renderRichLoreText(m.bodyEl, slice.sliceText, entry.id, {
      allowSameEntrySiblings: true,
      selfTokens: buildSelfSliceTokens(m.focusAlias, slice),
    });
  } else if (!prepared.text && probeClean.hasCleanedDiff) {
    m.bodyEl.replaceChildren(block('wblp-empty', '净读已隐藏脚本和注释。可切换到原文查看。'));
  } else {
    renderRichLoreText(m.bodyEl, prepared.text, entry.id);
  }

  const currentHeading = m.titleEl.textContent || entry.title;
  if (m.titleEl.scrollWidth > m.titleEl.clientWidth) {
    m.bodyEl.prepend(ui('h3', 'wblp-whole-title', currentHeading));
  }
  m.bodyEl.scrollTop = 0;

  // 若在合集全篇模式或未分段散文合集中打开了具体子词条，自动高亮并滚至对应角色位置
  if (!m.showingRaw && !isFocusedView && m.focusAlias) {
    const normFocus = trimQuotes(m.focusAlias).replace(/\s+/g, '').toLowerCase();
    const normTitle = trimQuotes(entry.title).replace(/\s+/g, '').toLowerCase();
    const normDisplay = trimQuotes(entry.display).replace(/\s+/g, '').toLowerCase();
    if (normFocus && normFocus !== normTitle && normFocus !== normDisplay) {
      highlightAndScrollToAlias(m.bodyEl, m.focusAlias, slice.subTitle);
    }
  }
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

function showEntryById(entryId, opener, pushCurrentToHistory = false, clickedAlias = '', singleLayerMode = false) {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;

  const m = state.modal;
  if (pushCurrentToHistory) rememberView();
  if (!state.running) return;
  openModalShell(opener);
  m.viewMode = 'entry';

  const settings = getSettings();
  const group = entry.stageGroupKey ? state.db.stageGroups?.get(entry.stageGroupKey) : null;
  if (group && (!singleLayerMode || settings.lockAffectionSpoilers)) {
    m.currentStageGroupKey = group.key;
    m.currentEntryId = group.entries[0]?.id || entryId;
  } else {
    m.currentStageGroupKey = '';
    m.currentEntryId = entryId;
  }

  m.showingRaw = false;
  m.focusAlias = String(clickedAlias || '').trim();
  m.showingFullEntry = false;
  m.kickerEl.title = entry.bookName || '';

  updateHeader();

  m.footLeftEl.textContent = formatBookDisplayName(entry.bookName);
  m.footLeftEl.title = entry.bookName;
  m.footRightEl.textContent = entry.linkActive ? '正文画线：已开启' : `正文画线：已静默（${entry.muteReason || '未启用'}）`;

  renderCurrentEntryBody();
  syncModalViewport();
  focusQuiet(m.bodyEl);
}

function openChooserModal(alias, candidateIds, opener) {
  openModalShell(opener);
  const m = state.modal;
  m.viewMode = 'chooser';
  m.currentEntryId = null;
  m.currentStageGroupKey = '';
  m.focusAlias = '';
  m.showingFullEntry = false;
  m.activeSlice = null;
  m.chooser = { alias, candidateIds };
  updateHeader();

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
    const group = entry.stageGroupKey ? state.db.stageGroups?.get(entry.stageGroupKey) : null;
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wblp-choice-btn';
    btn.setAttribute('data-wblp-choose', entry.id);

    const nameSpan = document.createElement('span');
    nameSpan.className = 'wblp-choice-name';
    nameSpan.textContent = group ? group.title : entry.fullName;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'wblp-choice-meta';
    metaSpan.textContent = [
      formatBookDisplayName(entry.bookName),
      entry.category,
      group ? '好感度分层档案' : '',
    ].filter(Boolean).join(' · ');
    metaSpan.title = entry.bookName || '';

    btn.append(nameSpan, metaSpan);
    li.appendChild(btn);
    ul.appendChild(li);
  }

  m.bodyEl.appendChild(ul);
  m.bodyEl.scrollTop = 0;
  m.footLeftEl.textContent = '可在档案目录中关闭同名条目的画线。';
  m.footLeftEl.title = '';
  focusQuiet(m.bodyEl);
  m.footRightEl.textContent = '';
  syncModalViewport();
}

function activateAlias(alias, opener, fromEntryId = null) {
  const trimmed = String(alias || '').trim();
  if (!trimmed) return;
  const allIds = state.db.aliasIndex.get(trimmed) || [];
  const activeGroupIds = state.modal.currentStageGroupKey
    ? new Set(state.db.stageGroups?.get(state.modal.currentStageGroupKey)?.entryIds || [])
    : null;
  let candidates = allIds.filter(id => id !== fromEntryId && (!activeGroupIds || !activeGroupIds.has(id)));
  // 若当前正在阅读合集条目的某个单角色切片，允许点击同一合集内的其他角色直接切换至对方切片
  if (!candidates.length && fromEntryId && allIds.includes(fromEntryId) && !activeGroupIds) {
    const m = state.modal;
    if (m.viewMode === 'entry' && m.currentEntryId === fromEntryId && m.activeSlice?.matched && !m.showingFullEntry) {
      const selfSet = buildSelfSliceTokens(m.focusAlias, m.activeSlice);
      if (!selfSet.has(trimQuotes(trimmed).replace(/\s+/g, '').toLowerCase())) {
        candidates = [fromEntryId];
      }
    }
  }

  // 将同一好感度分层角色组（如 01表层/02中层/03底层）折叠为单一代表条目，直接进入好感合并档案
  if (candidates.length > 1) {
    const seenGroups = new Set();
    const collapsed = [];
    for (const id of candidates) {
      const e = state.db.entryMap.get(id);
      if (e && e.stageGroupKey) {
        if (seenGroups.has(e.stageGroupKey)) continue;
        seenGroups.add(e.stageGroupKey);
        const leadId = state.db.stageGroups?.get(e.stageGroupKey)?.entries[0]?.id || id;
        collapsed.push(leadId);
      } else {
        collapsed.push(id);
      }
    }
    candidates = collapsed;
  }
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
    showEntryById(candidates[0], opener, state.modal.isOpen, trimmed);
  } else {
    if (state.modal.isOpen) rememberView();
    openChooserModal(trimmed, candidates, opener);
  }
}

/* ---------- 档案目录 & 单条目开关管理视图 ---------- */

function toggleSingleEntryOverride(entryId) {
  const entry = state.db.entryMap.get(entryId);
  if (!entry) return;
  const profile = ensureCardProfileMut(state.currentCardKey);
  const nextActive = !entry.linkActive;
  if (entry.stageGroupKey && state.db.stageGroups?.has(entry.stageGroupKey)) {
    const group = state.db.stageGroups.get(entry.stageGroupKey);
    profile.entryOverrides[group.key] = nextActive ? 'on' : 'off';
    for (const gid of group.entryIds) delete profile.entryOverrides[gid];
  } else {
    profile.entryOverrides[entryId] = nextActive ? 'on' : 'off';
  }
  saveSettings();
  rebuildDatabaseAndRelink();
}

function resetCardEntryOverrides() {
  const profile = ensureCardProfileMut(state.currentCardKey);
  profile.entryOverrides = {};
  saveSettings();
  rebuildDatabaseAndRelink();
}

function makeSearch(value, placeholder, onSearch) {
  const input = ui('input', 'wblp-dir-search');
  input.type = 'search';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  input.value = value;
  input.addEventListener('input', () => onSearch(input.value));
  return block('wblp-search', glyph('search'), input);
}

function makeChip(key, label, total, selected, onSelect) {
  const chip = action('wblp-chip', label, () => onSelect(key));
  chip.setAttribute('aria-pressed', String(key === selected));
  chip.dataset.filter = key;
  chip.append(labelText('wblp-number', String(total)));
  return chip;
}

function directoryCard(entry, lockedByAffection = false) {
  const m = state.modal;
  const settings = getSettings();
  const main = action('wblp-dir-main', '', () => {
    rememberView();
    showEntryById(entry.id, m.opener, false, '', !settings.lockAffectionSpoilers);
  });
  const badge = labelText('wblp-lamp ' + (!entry.enabled && !entry.routedDormant ? 'is-disabled' :
    entry.strategyType === 'constant' ? 'is-constant' : 'is-selective'), '');
  badge.title = entry.routedDormant
    ? '受控休眠条目（由检索脚本按好感度动态调用）'
    : (!entry.enabled ? '世界书中已停用' : entry.strategyType === 'constant' ? '常驻蓝灯' : '触发绿灯');
  const titleText = entry.stageLabel ? `${entry.display} · ${entry.stageLabel}` : entry.display;
  const titleRow = block('wblp-dir-title-row', badge, labelText('wblp-dir-name', titleText));
  const details = block('wblp-sources');
  if (entry.category) details.append(labelText('wblp-dir-tag', entry.category));
  if (entry.routedDormant) details.append(labelText('wblp-dir-tag', lockedByAffection ? '好感待解锁' : '好感已解锁'));
  if (state.loadedBooks.length > 1) {
    const book = labelText('wblp-source', formatBookDisplayName(entry.bookName));
    book.title = entry.bookName;
    details.append(book);
  }
  const words = [...entry.aliases, ...entry.derivedAliases];
  const caption = lockedByAffection
    ? '未达当前好感度门槛（防剧透锁定中，点击仅展示已解锁层级）'
    : (entry.linkActive ? (words.slice(0, 6).join('、') || '暂无符合字数的关键词') : (entry.muteReason || '已关闭画线'));
  const sub = block('wblp-dir-sub', caption + (!lockedByAffection && entry.linkActive && words.length > 6 ? ' …' : ''));
  sub.title = (!lockedByAffection && entry.linkActive) ? words.join('、') : caption;
  const kind = classifyLoreEntry(entry);
  const icon = block('wblp-bestiary', glyph(kind));
  main.append(icon, block('wblp-dir-info', titleRow, details, sub));
  const toggleBtn = action('wblp-toggle-btn wblp-line-switch', '', () => {
    const index = [...m.bodyEl.querySelectorAll('.wblp-line-switch')].indexOf(toggleBtn);
    const top = m.bodyEl.scrollTop;
    toggleSingleEntryOverride(entry.id);
    m.bodyEl.scrollTop = top;
    const switches = m.bodyEl.querySelectorAll('.wblp-line-switch');
    focusQuiet(switches[Math.min(index, switches.length - 1)] || m.bodyEl);
  });
  toggleBtn.setAttribute('aria-pressed', String(entry.linkActive));
  toggleBtn.setAttribute('aria-label', titleText + ' 正文画线');
  toggleBtn.append(labelText('', '画线' + (entry.linkActive ? '开' : '关')), labelText('wblp-switch', ''));
  return block('wblp-dir-item' + (entry.linkActive ? '' : ' is-muted'), main, toggleBtn);
}

function renderSleepingPlaceholder(container) {
  const wakeBtn = action('wblp-toggle-btn is-primary', '立即开启插件', () => {
    void setPluginEnabled(true);
  }, 'power');
  container.replaceChildren(
    block('wblp-empty wblp-sleeping-empty',
      block('wblp-sleeping-text', '插件当前处于休眠关闭状态，正文画线与后台世界书读取已暂停。'),
      wakeBtn),
  );
}

function renderDirectoryView() {
  const m = state.modal;
  updateHeader();
  const settings = getSettings();
  if (settings.pluginEnabled === false) {
    renderSleepingPlaceholder(m.bodyEl);
    return;
  }
  const { entries, stats } = state.db;
  const profile = getCardProfile(settings, state.currentCardKey);
  const lockedEntryIds = new Set();
  if (settings.lockAffectionSpoilers && state.db.stageGroups?.size) {
    const statData = readLiveMvuStatData();
    for (const group of state.db.stageGroups.values()) {
      const ts = resolveStagedGroupState(group, statData, state.db.routing, true);
      for (const le of ts.lockedEntries) lockedEntryIds.add(le.id);
    }
  }
  const list = block('wblp-choices');
  const result = labelText('wblp-count', '');
  result.setAttribute('role', 'status');
  const reset = action('wblp-text-btn', '恢复默认判断', resetCardEntryOverrides, 'reset');
  reset.disabled = !Object.keys(profile.entryOverrides).length;
  const filterRow = block('wblp-dir-filters');
  const blue = entries.filter(e => e.strategyType === 'constant').length;
  const filters = [
    ['all', '全部', stats.totalEntries],
    ['active', '已画线', stats.activeEntries],
    ['muted', '已静默', stats.mutedEntries],
    ['constant', '蓝灯', blue],
    ['selective', '绿灯', entries.length - blue],
  ];
  function renderList() {
    const q = m.dirQuery.trim().toLowerCase();
    const filtered = entries.filter(e => {
      if (m.dirFilter === 'active' && !e.linkActive) return false;
      if (m.dirFilter === 'muted' && e.linkActive) return false;
      if (m.dirFilter === 'constant' && e.strategyType !== 'constant') return false;
      if (m.dirFilter === 'selective' && e.strategyType === 'constant') return false;
      if (!q) return true;
      const fields = [e.fullName, e.bookName, e.category, ...e.keys, ...e.aliases, ...e.derivedAliases];
      if (!lockedEntryIds.has(e.id)) fields.push(e.content);
      return fields.some(word => word.toLowerCase().includes(q));
    });
    result.textContent = filtered.length + ' 条档案 · ' + stats.keywordCount + ' 个关联词';
    list.replaceChildren();
    if (!filtered.length) {
      list.append(block('wblp-empty', entries.length ? '没有匹配的档案，试试其他关键词或分类。' : '暂无档案，请在设置中检查世界书范围。'));
      return;
    }
    // 分批创建目录节点，大型词库无需为首屏一次渲染上千行。
    let offset = 0;
    function more() {
      const frag = document.createDocumentFragment();
      const limit = Math.min(offset ? offset + 80 : m.dirLimit, filtered.length);
      m.dirLimit = Math.max(80, limit);
      while (offset < limit) {
        const cur = filtered[offset++];
        frag.append(directoryCard(cur, lockedEntryIds.has(cur.id)));
      }
      if (offset < filtered.length) {
        const next = action('wblp-toggle-btn wblp-more', '继续显示（剩余 ' + (filtered.length - offset) + ' 条）', () => {
          next.remove();
          more();
        });
        frag.append(next);
      }
      list.append(frag);
    }
    more();
  }
  const select = key => {
    m.dirFilter = key;
    m.dirLimit = 80;
    for (const chip of filterRow.children) chip.setAttribute('aria-pressed', String(chip.dataset.filter === key));
    renderList();
  };
  for (const [key, label, total] of filters) filterRow.append(makeChip(key, label, total, m.dirFilter, select));
  const search = makeSearch(m.dirQuery, '搜索档案、触发词或正文', val => {
    m.dirLimit = 80;
    m.dirQuery = val;
    renderList();
  });
  m.bodyEl.replaceChildren(block('wblp-dir-toolbar', search, filterRow), block('wblp-result-row', result, reset), list);
  renderList();
}

function openDirectoryModal(opener = null) {
  openPage('directory', opener);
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
    const ta = ui('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px';
    state.modal.overlay.append(ta);
    try {
      ta.select();
      return Boolean(document.execCommand('copy'));
    } finally { ta.remove(); }
  } catch {
    return false;
  }
}

function renderWorldviewView() {
  const m = state.modal;
  if (!m.bodyEl) return;

  const settings = getSettings();
  if (settings.pluginEnabled === false) {
    updateHeader();
    renderSleepingPlaceholder(m.bodyEl);
    syncModalViewport();
    return;
  }
  const identity = resolveCurrentCardIdentity();
  const summary = buildWorldviewSummary(state.db.entries, {
    userName: identity.userName,
    charName: identity.charName,
    statData: readLiveMvuStatData(),
    routing: state.db.routing,
    stageGroups: state.db.stageGroups,
    lockAffectionSpoilers: settings.lockAffectionSpoilers,
  });

  updateHeader();
  m.bodyEl.replaceChildren();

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
  copyBtn.append(glyph('copy'), '复制 Markdown');
  copyBtn.addEventListener('click', async () => {
    const md = formatWorldviewMarkdown(summary, m.wvMode);
    const ok = await copyTextToClipboard(md);
    copyBtn.textContent = ok ? '已复制 ✓' : '复制失败';
    if (copyBtn.isConnected && state.running) later(() => { copyBtn.replaceChildren(glyph('copy'), '复制 Markdown'); }, 1600);
  });

  topRow.append(segGroup, copyBtn);

  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'wblp-dir-search';
  searchInput.placeholder = '搜索世界观、关联词或设定描述';
  searchInput.setAttribute('aria-label', searchInput.placeholder);
  searchInput.value = m.wvQuery || '';

  const filterRow = document.createElement('div');
  filterRow.className = 'wblp-dir-filters';

  const catFilters = [
    ['all', '全部', summary.includedCount],
    ...summary.categories.map(c => [c.key, c.shortLabel, c.items.length]),
  ];
  for (const [catKey, catLabel, count] of catFilters) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wblp-chip';
    chip.setAttribute('aria-pressed', m.wvCategory === catKey ? 'true' : 'false');
    chip.append(catLabel, labelText('wblp-number', String(count)));
    chip.addEventListener('click', () => {
      m.wvCategory = catKey;
      renderWorldviewView();
    });
    filterRow.appendChild(chip);
  }

  toolbar.append(topRow, block('wblp-search', glyph('search'), searchInput), filterRow);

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
      const sec = document.createElement('div');
      sec.className = 'wblp-wv-section';

      const head = document.createElement('h3');
      head.className = 'wblp-wv-cat-head';
      const headTitle = document.createElement('span');
      headTitle.textContent = group.label;
      const headCount = document.createElement('span');
      headCount.className = 'wblp-wv-cat-count';
      headCount.textContent = `${group.items.length} 条`;
      head.append(glyph(group.key), headTitle, headCount);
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
            rememberView();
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
          openBtn.textContent = '查看原文';
          openBtn.addEventListener('click', () => {
            rememberView();
            showEntryById(item.id, m.opener, false);
          });
          const cardBody = document.createElement('div');
          cardBody.className = 'wblp-wv-detail-body';
          let rendered = false;
          const ensureBodyRendered = () => {
            if (rendered) return;
            rendered = true;
            const extraExcludeIds = item.stageGroupKey
              ? (state.db.stageGroups?.get(item.stageGroupKey)?.entryIds || [])
              : [];
            renderRichLoreText(
              cardBody,
              item.detailText,
              item.id,
              extraExcludeIds.length ? { extraExcludeIds } : null,
            );
          };
          if (!startCollapsed) ensureBodyRendered();

          const fold = action('wblp-fold', '', () => {
            const collapsed = card.classList.toggle('is-collapsed');
            if (!collapsed) ensureBodyRendered();
            fold.setAttribute('aria-expanded', String(!collapsed));
          });
          fold.setAttribute('aria-expanded', String(!startCollapsed));
          fold.append(glyph('next'), titleRow);
          cardHead.append(fold, openBtn);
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

  syncModalViewport();
}

function openWorldviewModal(opener = null, preferredMode = null) {
  if (preferredMode === 'brief' || preferredMode === 'detailed') state.modal.wvMode = preferredMode;
  openPage('worldview', opener);
}

/* ==================== 零 AI 设定关系图谱 & 世界书体检（第 4 标签：图谱与体检） ==================== */

const GRAPH_CAT_META = Object.freeze({
  character: { label: '人物', shortLabel: '人物' },
  faction: { label: '势力', shortLabel: '势力' },
  geography: { label: '地理', shortLabel: '地理' },
  world: { label: '世界', shortLabel: '世界' },
  species_item: { label: '事物', shortLabel: '事物' },
  other: { label: '其他', shortLabel: '其他' },
});

function svgEl(tag, attrs = {}, text = '') {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text) node.textContent = text;
  return node;
}

function trimNodeLabel(text, maxChars = 9) {
  const s = String(text || '').trim();
  if (s.length <= maxChars) return s;
  return s.slice(0, maxChars - 1) + '…';
}

function formatNum(n) {
  return (Number(n) || 0).toLocaleString('en-US');
}

function renderGraphSubView(host, identity, settings) {
  const m = state.modal;
  const statData = readLiveMvuStatData();
  const baseOptions = {
    userName: identity.userName,
    charName: identity.charName,
    statData,
    routing: state.db.routing,
    lockAffectionSpoilers: settings.lockAffectionSpoilers,
    maxNodes: 42,
  };

  // 先用无筛选快照拿到全局分类计数
  const baseGraph = buildLoreRelationGraph(state.db, baseOptions);
  if (m.graphCategory !== 'all' && !(baseGraph.categoryCounts[m.graphCategory] > 0)) {
    m.graphCategory = 'all';
  }

  const filterRow = block('wblp-dir-filters wblp-graph-filters');
  const catOrder = ['character', 'faction', 'geography', 'world', 'species_item', 'other'];
  const catChipEntries = [
    ['all', '全部', baseGraph.allNodeCount],
    ...catOrder
      .filter(k => (baseGraph.categoryCounts[k] || 0) > 0)
      .map(k => [k, GRAPH_CAT_META[k]?.shortLabel || k, baseGraph.categoryCounts[k]]),
  ];

  const onlyConnBtn = action('wblp-chip wblp-graph-conn-toggle', '仅看有关联', () => {
    m.graphOnlyConnected = !m.graphOnlyConnected;
    onlyConnBtn.setAttribute('aria-pressed', String(m.graphOnlyConnected));
    renderGraphStage();
  });
  onlyConnBtn.setAttribute('aria-pressed', String(Boolean(m.graphOnlyConnected)));
  onlyConnBtn.append(labelText('wblp-number', String(baseGraph.connectedCount)));

  const selectCat = key => {
    m.graphCategory = key;
    for (const chip of filterRow.children) {
      if (chip.dataset.filter) chip.setAttribute('aria-pressed', String(chip.dataset.filter === key));
    }
    renderGraphStage();
  };
  for (const [k, lbl, cnt] of catChipEntries) {
    const chip = makeChip(k, lbl, cnt, m.graphCategory || 'all', selectCat);
    if (k !== 'all') chip.dataset.graphCat = k;
    filterRow.append(chip);
  }
  filterRow.append(onlyConnBtn);

  const search = makeSearch(m.graphQuery || '', '搜索节点名称、别名或简介（自动展开直连星群）', val => {
    m.graphQuery = val;
    renderGraphStage();
  });

  const stageHost = block('wblp-graph-content');
  host.append(block('wblp-graph-toolbar', search, filterRow), stageHost);

  function renderGraphStage() {
    stageHost.replaceChildren();
    const graph = buildLoreRelationGraph(state.db, {
      ...baseOptions,
      categoryFilter: m.graphCategory || 'all',
      onlyConnected: Boolean(m.graphOnlyConnected),
      query: m.graphQuery || '',
    });

    if (!graph.allNodeCount) {
      stageHost.append(block('wblp-empty', '当前会话暂无可分析的设定词条，请在设置中核对世界书来源。'));
      return;
    }
    if (!graph.nodes.length) {
      stageHost.append(block('wblp-empty', m.graphOnlyConnected
        ? '当前筛选条件下没有正文互提的关联节点，可关闭「仅看有关联」查看全部设定节点。'
        : '没有找到匹配的设定节点，试试换个关键词或分类。'));
      return;
    }

    const layout = computeGraphLayout(graph.nodes, graph.edges, 680, 410);
    const nodeById = new Map(layout.nodes.map(n => [n.id, n]));
    if (m.graphSelectedId && !nodeById.has(m.graphSelectedId)) {
      m.graphSelectedId = '';
    }

    // 1) 顶部汇总信息条
    const statLine = `当前画布 ${layout.nodes.length} 个设定节点 · ${layout.edges.length} 条正文关联` +
      (graph.mutualEdgeCount ? `（其中 ${graph.mutualEdgeCount} 条双向互提）` : '') +
      (graph.truncatedCount > 0 ? ` · 已按枢纽度优选前 ${layout.nodes.length} 项（另有 ${graph.truncatedCount} 项可用搜索定位）` : '');
    const metaBar = block('wblp-graph-meta', labelText('', statLine));

    // 2) 星图交互画布
    const stage = block('wblp-graph-stage');
    const svg = svgEl('svg', {
      class: 'wblp-graph-svg',
      viewBox: `0 0 ${layout.width} ${layout.height}`,
      role: 'img',
      'aria-label': '世界书设定关系星图',
    });

    // 天文星盘背景同心圆与坐标十字线
    const bgGroup = svgEl('g', { class: 'wblp-graph-bg', 'aria-hidden': 'true' });
    const midX = layout.width / 2;
    const midY = layout.height / 2;
    for (const ratio of [0.22, 0.36, 0.47]) {
      bgGroup.append(svgEl('circle', {
        class: 'wblp-graph-orbit',
        cx: midX,
        cy: midY,
        r: Math.round(Math.min(layout.width, layout.height) * ratio),
      }));
    }
    bgGroup.append(
      svgEl('line', { class: 'wblp-graph-axis', x1: 24, y1: midY, x2: layout.width - 24, y2: midY }),
      svgEl('line', { class: 'wblp-graph-axis', x1: midX, y1: 20, x2: midX, y2: layout.height - 20 }),
    );
    svg.append(bgGroup);

    const viewport = svgEl('g', { class: 'wblp-graph-viewport' });
    const edgesLayer = svgEl('g', { class: 'wblp-graph-edges' });
    const edgeLabelsLayer = svgEl('g', { class: 'wblp-graph-edge-labels' });
    const nodesLayer = svgEl('g', { class: 'wblp-graph-nodes' });
    viewport.append(edgesLayer, edgeLabelsLayer, nodesLayer);
    svg.append(viewport);

    // 渲染边
    const edgeDomList = [];
    for (const edge of layout.edges) {
      const pathD = `M ${edge.x1} ${edge.y1} Q ${edge.cx} ${edge.cy} ${edge.x2} ${edge.y2}`;
      const pathEl = svgEl('path', {
        class: 'wblp-graph-edge' + (edge.mutual ? ' is-mutual' : ''),
        d: pathD,
        'data-source': edge.source,
        'data-target': edge.target,
        'stroke-width': edge.mutual ? 2.1 : Math.min(2.2, 1.25 + edge.weight * 0.2),
      });
      const tipText = edge.mutual
        ? `双向互提（${edge.keywords.join(' / ') || '正文关联'}）`
        : `正文提及（${edge.keywords.join(' / ') || '正文关联'}）`;
      pathEl.append(svgEl('title', {}, tipText));
      edgesLayer.append(pathEl);

      // 聚焦选中节点时才显示弧线中点的关键词微标，避免画布杂乱
      const kwLabel = edge.keywords[0] ? trimNodeLabel(edge.keywords[0], 7) : '';
      let labelEl = null;
      if (kwLabel) {
        labelEl = svgEl('text', {
          class: 'wblp-graph-edge-label',
          x: Math.round((edge.x1 + 2 * edge.cx + edge.x2) / 4),
          y: Math.round((edge.y1 + 2 * edge.cy + edge.y2) / 4) - 4,
          'text-anchor': 'middle',
        }, kwLabel);
        edgeLabelsLayer.append(labelEl);
      }
      edgeDomList.push({ edge, pathEl, labelEl });
    }

    // 渲染节点
    const nodeDomMap = new Map();
    for (const node of layout.nodes) {
      const g = svgEl('g', {
        class: 'wblp-graph-node' + (node.degree >= 2 ? ' is-hub' : '') + (node.degree === 0 ? ' is-isolated' : ''),
        transform: `translate(${node.x}, ${node.y})`,
        'data-node-id': node.id,
        'data-cat': node.categoryKey,
        role: 'button',
        tabindex: '0',
        'aria-label': `${node.title}，${GRAPH_CAT_META[node.categoryKey]?.label || '设定'}，${node.degree} 处关联`,
      });
      g.append(svgEl('title', {}, `${node.title}（${GRAPH_CAT_META[node.categoryKey]?.label || '设定'} · ${node.degree} 处关联）\n单击聚焦关系，双击阅读全文`));
      g.append(svgEl('circle', { class: 'wblp-node-halo', r: node.r + 6 }));
      if (node.degree >= 2) {
        g.append(svgEl('circle', { class: 'wblp-node-orbit', r: node.r + 3.5 }));
      }
      g.append(svgEl('circle', { class: 'wblp-node-core', r: node.r }));
      g.append(svgEl('circle', { class: 'wblp-node-spark', cx: -node.r * 0.28, cy: -node.r * 0.28, r: Math.max(2, node.r * 0.22) }));
      g.append(svgEl('text', {
        class: 'wblp-node-label',
        y: node.r + 14,
        'text-anchor': 'middle',
      }, trimNodeLabel(node.title, 9)));

      g.addEventListener('click', ev => {
        ev.stopPropagation();
        selectGraphNode(m.graphSelectedId === node.id ? '' : node.id);
      });
      g.addEventListener('dblclick', ev => {
        ev.stopPropagation();
        rememberView();
        showEntryById(node.id, m.opener, false);
      });
      g.addEventListener('keydown', ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectGraphNode(m.graphSelectedId === node.id ? '' : node.id);
        }
      });

      nodesLayer.append(g);
      nodeDomMap.set(node.id, g);
    }

    // 平移与缩放状态（按钮 + 拖动画布，滚轮留给弹窗正文滚动不劫持）
    let zoom = 1;
    let panX = 0;
    let panY = 0;
    const applyTransform = () => {
      viewport.setAttribute(
        'transform',
        `translate(${midX + panX}, ${midY + panY}) scale(${zoom}) translate(${-midX}, ${-midY})`,
      );
    };
    const setZoom = next => {
      zoom = Math.max(0.65, Math.min(2.4, Math.round(next * 100) / 100));
      applyTransform();
    };
    const resetView = () => {
      zoom = 1;
      panX = 0;
      panY = 0;
      applyTransform();
    };

    let dragState = null;
    svg.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.target.closest?.('.wblp-graph-node')) return;
      dragState = { id: ev.pointerId, startX: ev.clientX, startY: ev.clientY, baseX: panX, baseY: panY, moved: false };
      try { svg.setPointerCapture(ev.pointerId); } catch {}
    });
    svg.addEventListener('pointermove', ev => {
      if (!dragState || ev.pointerId !== dragState.id) return;
      const dx = ev.clientX - dragState.startX;
      const dy = ev.clientY - dragState.startY;
      if (Math.hypot(dx, dy) > 4) dragState.moved = true;
      if (!dragState.moved) return;
      const rect = svg.getBoundingClientRect();
      const scaleX = rect.width ? (layout.width / rect.width) : 1;
      const scaleY = rect.height ? (layout.height / rect.height) : 1;
      panX = dragState.baseX + dx * scaleX;
      panY = dragState.baseY + dy * scaleY;
      applyTransform();
    });
    const endDrag = ev => {
      if (!dragState || ev.pointerId !== dragState.id) return;
      const wasMoved = dragState.moved;
      dragState = null;
      try { svg.releasePointerCapture(ev.pointerId); } catch {}
      if (!wasMoved) selectGraphNode('');
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);
    svg.addEventListener('wheel', ev => {
      if (!ev.ctrlKey && !ev.metaKey) return;
      ev.preventDefault();
      setZoom(zoom + (ev.deltaY < 0 ? 0.16 : -0.16));
    }, { passive: false });

    const legend = block('wblp-graph-legend',
      labelText('wblp-legend-item is-solid', '双向互提'),
      labelText('wblp-legend-item is-dash', '单向提及'),
      labelText('wblp-legend-tip', '点节点聚焦 · 双击读全文'),
    );
    const controls = block('wblp-graph-ctrls',
      action('wblp-graph-ctrl', '', () => setZoom(zoom + 0.22), 'zoomIn'),
      action('wblp-graph-ctrl', '', () => setZoom(zoom - 0.22), 'zoomOut'),
      action('wblp-graph-ctrl', '', () => { resetView(); selectGraphNode(''); }, 'reset'),
    );
    controls.children[0].setAttribute('aria-label', '放大星图');
    controls.children[1].setAttribute('aria-label', '缩小星图');
    controls.children[2].setAttribute('aria-label', '重置星图视角');

    stage.append(legend, controls, svg);

    // 3) 底部节点详情检查卡（未选中时展示枢纽快选，选中时展示直连关系与直达档案按钮）
    const inspector = block('wblp-graph-inspector');

    function selectGraphNode(nodeId) {
      m.graphSelectedId = nodeId && nodeById.has(nodeId) ? nodeId : '';
      const activeNode = m.graphSelectedId ? nodeById.get(m.graphSelectedId) : null;
      const connectedIds = new Set();
      if (activeNode) {
        connectedIds.add(activeNode.id);
        for (const e of layout.edges) {
          if (e.source === activeNode.id) connectedIds.add(e.target);
          else if (e.target === activeNode.id) connectedIds.add(e.source);
        }
      }

      svg.classList.toggle('has-focus', Boolean(activeNode));
      for (const [id, g] of nodeDomMap) {
        g.classList.toggle('is-selected', activeNode?.id === id);
        g.classList.toggle('is-linked', Boolean(activeNode && connectedIds.has(id) && activeNode.id !== id));
        g.classList.toggle('is-dim', Boolean(activeNode && !connectedIds.has(id)));
      }
      for (const { edge, pathEl, labelEl } of edgeDomList) {
        const hit = Boolean(activeNode && (edge.source === activeNode.id || edge.target === activeNode.id));
        pathEl.classList.toggle('is-focus', hit);
        pathEl.classList.toggle('is-dim', Boolean(activeNode && !hit));
        if (labelEl) labelEl.classList.toggle('is-visible', hit);
      }

      renderInspector(activeNode);
    }

    function renderInspector(node) {
      inspector.replaceChildren();
      if (!node) {
        const title = block('wblp-insp-head',
          ui('strong', 'wblp-insp-title', '点选星图中的任意节点查看关联脉络'),
          labelText('wblp-dir-tag', layout.edges.length ? '零 AI 自动识别' : '暂无正文互提'));
        inspector.append(title);
        if (graph.topHubs.length) {
          const hubRow = block('wblp-insp-chips', labelText('wblp-insp-sublabel', '核心枢纽：'));
          for (const hub of graph.topHubs) {
            if (!nodeById.has(hub.id)) continue;
            const btn = action('wblp-chip wblp-insp-chip', hub.title, () => selectGraphNode(hub.id));
            btn.dataset.graphCat = hub.categoryKey;
            btn.append(labelText('wblp-number', String(hub.degree)));
            hubRow.append(btn);
          }
          inspector.append(hubRow);
        } else {
          inspector.append(block('wblp-insp-brief', '当前条目之间尚未检测到彼此正文互提（或处于同词歧义过滤）；仍可点击上方节点直接阅读任意档案。'));
        }
        return;
      }

      const openBtn = action('wblp-toggle-btn is-primary', '阅读完整档案', () => {
        rememberView();
        showEntryById(node.id, m.opener, false);
      }, 'book');
      const catBadge = labelText('wblp-dir-tag wblp-cat-badge', GRAPH_CAT_META[node.categoryKey]?.label || '设定');
      catBadge.dataset.graphCat = node.categoryKey;
      const head = block('wblp-insp-head',
        block('wblp-dir-title-row',
          labelText('wblp-lamp ' + (node.strategyType === 'constant' ? 'is-constant' : 'is-selective'), ''),
          ui('strong', 'wblp-insp-title', node.title),
          catBadge,
        ),
        openBtn,
      );
      const statsRow = block('wblp-insp-stats',
        `关联 ${node.degree} 项（双向互提 ${node.mutualCount} · 提及他人 ${node.outDegree} · 被提及 ${node.inDegree}）· 来源：${formatBookDisplayName(node.bookName)}`,
      );
      const briefEl = block('wblp-insp-brief', node.brief);
      inspector.append(head, statsRow, briefEl);

      if (node.neighbors.length) {
        const nbWrap = block('wblp-insp-chips', labelText('wblp-insp-sublabel', '直连关系：'));
        for (const nb of node.neighbors.slice(0, 12)) {
          const sym = nb.relation === 'mutual' ? '⇄' : (nb.relation === 'mentions' ? '→' : '←');
          const kwText = nb.keywords.length ? `（${nb.keywords.slice(0, 2).join('/')}）` : '';
          const chip = action('wblp-chip wblp-insp-chip', `${sym} ${nb.title}${kwText}`, () => {
            if (nodeById.has(nb.id)) selectGraphNode(nb.id);
            else {
              rememberView();
              showEntryById(nb.id, m.opener, false);
            }
          });
          chip.dataset.graphCat = nb.categoryKey;
          nbWrap.append(chip);
        }
        inspector.append(nbWrap);
      } else {
        inspector.append(block('wblp-insp-sublabel', '该条目与其他设定之间暂无正文互提，点击右侧「阅读完整档案」可直接翻阅。'));
      }
    }

    stageHost.append(metaBar, stage, inspector);

    // 4) 强关联速览列表（手机窄屏与大世界书的文字互补视图）
    if (graph.strongPairs.length) {
      const pairsList = block('wblp-pairs-list');
      for (const pair of graph.strongPairs) {
        const sym = pair.mutual ? '⇄ 双向互提' : '→ 正文提及';
        const leftBtn = action('wblp-text-btn wblp-pair-node', pair.sourceTitle, () => {
          if (nodeById.has(pair.source)) {
            selectGraphNode(pair.source);
            stage.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          } else {
            rememberView();
            showEntryById(pair.source, m.opener, false);
          }
        });
        const rightBtn = action('wblp-text-btn wblp-pair-node', pair.targetTitle, () => {
          if (nodeById.has(pair.target)) {
            selectGraphNode(pair.target);
            stage.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          } else {
            rememberView();
            showEntryById(pair.target, m.opener, false);
          }
        });
        const kwSpan = labelText('wblp-pair-kw', pair.keywords.length ? `关联词：${pair.keywords.join(' / ')}` : '');
        pairsList.append(block('wblp-pair-row',
          block('wblp-pair-main', leftBtn, labelText('wblp-dir-tag' + (pair.mutual ? ' is-mutual' : ''), sym), rightBtn),
          kwSpan,
        ));
      }
      stageHost.append(block('wblp-audit-section',
        ui('h3', 'wblp-pref-title', glyph('network'), '高频设定关联速览'),
        pairsList,
      ));
    }

    selectGraphNode(m.graphSelectedId || '');
  }

  renderGraphStage();
}

function renderAuditSubView(host, identity) {
  const m = state.modal;
  const audit = auditWorldbookHealth(state.db.entries, { cardName: identity.charName });
  const t = audit.totals;

  if (!t.totalEntries) {
    host.append(block('wblp-empty', '当前会话暂无加载任何世界书条目，请在「设置与形象」检查世界书来源范围。'));
    return;
  }

  // 1) 体检状态总横幅
  const badgeText = audit.level === 'good' ? '体检良好' : (audit.level === 'notice' ? '可小幅优化' : '建议重点排查');
  const banner = block(`wblp-audit-banner is-${audit.level}`,
    block('wblp-audit-banner-top',
      labelText(`wblp-audit-badge is-${audit.level}`, badgeText),
      ui('strong', 'wblp-audit-headline', audit.headline),
    ),
    block('wblp-audit-footnote', '全程只读扫描，绝不改动世界书本体。Token 数为本地中英混排经验估算（不同大模型分词略有差异），同时给出精确字数对照。'),
  );

  // 2) 四格核心指标卡
  const kpiGrid = block('wblp-audit-kpis',
    block('wblp-kpi-card is-accent',
      labelText('wblp-kpi-label', '常驻蓝灯底噪（每轮必发）'),
      ui('strong', 'wblp-kpi-val', `≈ ${formatNum(t.constantTokens)}`),
      labelText('wblp-kpi-sub', `${t.constantCount} 条蓝灯 · ${formatNum(t.constantChars)} 字`),
    ),
    block('wblp-kpi-card',
      labelText('wblp-kpi-label', '绿灯触发总池（按需加载）'),
      ui('strong', 'wblp-kpi-val', `≈ ${formatNum(t.selectiveTokens)}`),
      labelText('wblp-kpi-sub', `${t.selectiveCount} 条绿灯 · ${formatNum(t.selectiveChars)} 字`),
    ),
    block('wblp-kpi-card',
      labelText('wblp-kpi-label', '启用条目总计'),
      ui('strong', 'wblp-kpi-val', `≈ ${formatNum(t.activeTokens)}`),
      labelText('wblp-kpi-sub', `启用 ${t.enabledCount} 条 · 停用 ${t.disabledCount} 条`),
    ),
    block('wblp-kpi-card',
      labelText('wblp-kpi-label', '体检提醒项'),
      ui('strong', 'wblp-kpi-val', `${audit.issueCount} 项`),
      labelText('wblp-kpi-sub', `空词 ${audit.issues.emptySelectiveKeys.length} · 撞车 ${audit.issues.keyCollisions.length} · 超重 ${audit.issues.heavyConstants.length}`),
    ),
  );

  // 3) 上下文结构占比条（蓝灯常驻 vs 绿灯按需 vs 已停用）
  const grandTokens = Math.max(1, t.constantTokens + t.selectiveTokens + t.disabledTokens);
  const pctConst = Math.round((t.constantTokens / grandTokens) * 1000) / 10;
  const pctSel = Math.round((t.selectiveTokens / grandTokens) * 1000) / 10;
  const pctDis = Math.max(0, Math.round((100 - pctConst - pctSel) * 10) / 10);
  const segConst = block('wblp-stack-seg is-constant');
  segConst.style.width = pctConst + '%';
  const segSel = block('wblp-stack-seg is-selective');
  segSel.style.width = pctSel + '%';
  const segDis = block('wblp-stack-seg is-disabled');
  segDis.style.width = pctDis + '%';

  const propCard = block('wblp-audit-prop-card',
    block('wblp-audit-prop-head',
      labelText('', 'Token 结构分布'),
      labelText('wblp-audit-prop-legend', `蓝灯 ${pctConst}% · 绿灯 ${pctSel}%${t.disabledTokens ? ` · 停用 ${pctDis}%` : ''}`),
    ),
    block('wblp-stack-bar', segConst, segSel, segDis),
  );
  if (audit.bookBreakdown.length > 1) {
    const bookChips = block('wblp-audit-books');
    for (const bk of audit.bookBreakdown) {
      bookChips.append(labelText('wblp-dir-tag',
        `${formatBookDisplayName(bk.bookName)}：${bk.entryCount} 条 · ≈${formatNum(bk.activeTokens)} Tok（蓝灯 ${formatNum(bk.constantTokens)}）`));
    }
    propCard.append(bookChips);
  }

  // 4) 四类异常体检卡片
  const issuesWrap = block('wblp-audit-section', ui('h3', 'wblp-pref-title', glyph('warn'), '异常体检与优化建议'));
  const { emptySelectiveKeys, keyCollisions, heavyConstants, emptyContents } = audit.issues;

  if (!audit.issueCount) {
    issuesWrap.append(block('wblp-audit-ok', glyph('check'), '全部 4 项体检均通过：未发现绿灯空触发词、触发词撞车、超重常驻蓝灯或空正文占位。'));
  } else {
    const issueCards = block('wblp-audit-issue-list');
    const makeEntryChip = row => action('wblp-chip wblp-audit-entry-btn', row.title, () => {
      rememberView();
      showEntryById(row.id, m.opener, false);
    });

    if (emptySelectiveKeys.length) {
      const chips = block('wblp-dir-filters');
      for (const r of emptySelectiveKeys) chips.append(makeEntryChip(r));
      issueCards.append(block('wblp-issue-card is-warn',
        block('wblp-issue-title', ui('strong', '', `绿灯空触发词（${emptySelectiveKeys.length} 条）`), labelText('wblp-dir-tag', '可能永远无法触发')),
        block('wblp-issue-desc', '以下条目开启了绿灯触发但未填任何关键词（且未检测到 EJS 路由引用），原生酒馆匹配机制下不会注入上下文。'),
        chips,
      ));
    }

    if (keyCollisions.length) {
      const colList = block('wblp-collision-list');
      for (const col of keyCollisions.slice(0, 14)) {
        const rowBtns = block('wblp-dir-filters');
        for (const e of col.entries) {
          const btn = makeEntryChip(e);
          btn.prepend(labelText('wblp-lamp ' + (e.isConstant ? 'is-constant' : 'is-selective'), ''));
          rowBtns.append(btn);
        }
        colList.append(block('wblp-collision-item',
          block('wblp-collision-head',
            ui('strong', '', `关键词「${col.keyword}」`),
            labelText('wblp-dir-tag', `命中 ${col.count} 条 · 合并 ≈${formatNum(col.combinedTokens)} Token`),
          ),
          rowBtns,
        ));
      }
      issueCards.append(block('wblp-issue-card is-notice',
        block('wblp-issue-title', ui('strong', '', `触发词撞车（${keyCollisions.length} 组）`), labelText('wblp-dir-tag', '可能同时注入或重名')),
        block('wblp-issue-desc', '多条不同设定共用了完全相同的触发词（已自动排除同一好感度分层角色组），正文提到该词时会同时触发多条。'),
        colList,
      ));
    }

    if (heavyConstants.length) {
      const chips = block('wblp-dir-filters');
      for (const r of heavyConstants) {
        const btn = makeEntryChip(r);
        btn.append(labelText('wblp-number', `≈${formatNum(r.estTokens)}`));
        chips.append(btn);
      }
      issueCards.append(block('wblp-issue-card is-notice',
        block('wblp-issue-title', ui('strong', '', `高占用常驻蓝灯（${heavyConstants.length} 条 ≥ ${audit.heavyThreshold} Token）`), labelText('wblp-dir-tag', '每轮必发')),
        block('wblp-issue-desc', '常驻蓝灯每轮聊天都会全量发给 AI；若其中有非核心场景或配角档案，改绿灯按需触发可立刻节省上下文开销。'),
        chips,
      ));
    }

    if (emptyContents.length) {
      const chips = block('wblp-dir-filters');
      for (const r of emptyContents) chips.append(makeEntryChip(r));
      issueCards.append(block('wblp-issue-card is-info',
        block('wblp-issue-title', ui('strong', '', `空正文或极短占位（${emptyContents.length} 条 < 10 字）`), labelText('wblp-dir-tag', '可清理')),
        block('wblp-issue-desc', '这些条目处于启用状态但正文几乎为空，可能是建书时留下的占位项。'),
        chips,
      ));
    }

    issuesWrap.append(issueCards);
  }

  // 5) Token 占用排行榜（支持筛选与分页，零卡顿）
  const rankSection = block('wblp-audit-section', ui('h3', 'wblp-pref-title', glyph('pulse'), '条目 Token 占用排行'));
  const rankFilters = block('wblp-dir-filters');
  const filterDefs = [
    ['enabled', '全部启用', t.enabledCount],
    ['constant', '仅常驻蓝灯', t.constantCount],
    ['selective', '仅绿灯触发', t.selectiveCount],
    ['all', '含停用条目', t.totalEntries],
  ];
  const rankList = block('wblp-rank-list');

  function renderRankList() {
    rankList.replaceChildren();
    const q = (m.auditQuery || '').trim().toLowerCase();
    const rows = audit.tokenRanking.filter(r => {
      if (m.auditFilter === 'enabled' && !r.enabled) return false;
      if (m.auditFilter === 'constant' && (!r.enabled || !r.isConstant)) return false;
      if (m.auditFilter === 'selective' && (!r.enabled || r.isConstant)) return false;
      if (!q) return true;
      return r.title.toLowerCase().includes(q) || r.bookName.toLowerCase().includes(q) || r.fullName.toLowerCase().includes(q);
    });
    if (!rows.length) {
      rankList.append(block('wblp-empty', '没有匹配的条目。'));
      return;
    }

    const maxTokens = Math.max(1, rows[0].estTokens);
    let offset = 0;
    const renderMore = () => {
      const frag = document.createDocumentFragment();
      const limit = Math.min(offset ? offset + 40 : (m.auditLimit || 40), rows.length);
      m.auditLimit = Math.max(40, limit);
      while (offset < limit) {
        const r = rows[offset++];
        const rankNo = offset;
        const barPct = Math.max(2, Math.round((r.estTokens / maxTokens) * 100));
        const lampCls = !r.enabled ? 'is-disabled' : (r.isConstant ? 'is-constant' : 'is-selective');

        const itemBtn = action('wblp-rank-row', '', () => {
          rememberView();
          showEntryById(r.id, m.opener, false);
        });
        const topLine = block('wblp-rank-top',
          block('wblp-rank-left',
            labelText('wblp-rank-no', `#${rankNo}`),
            labelText(`wblp-lamp ${lampCls}`, ''),
            labelText('wblp-rank-name', r.title),
            ...(r.isSystem ? [labelText('wblp-dir-tag', '系统')] : []),
            ...(r.isEjsRouted ? [labelText('wblp-dir-tag', 'EJS路由')] : []),
          ),
          block('wblp-rank-nums',
            ui('strong', 'wblp-rank-tok', `≈ ${formatNum(r.estTokens)} Token`),
            labelText('wblp-rank-chars', `${formatNum(r.charCount)} 字${r.enabled && r.shareOfActive ? ` · ${r.shareOfActive}%` : ''}`),
          ),
        );
        const fill = block(`wblp-rank-bar-fill ${lampCls}`);
        fill.style.width = barPct + '%';
        const subLine = block('wblp-rank-sub',
          labelText('wblp-source', formatBookDisplayName(r.bookName)),
          block('wblp-rank-bar', fill),
        );
        itemBtn.append(topLine, subLine);
        frag.append(itemBtn);
      }
      if (offset < rows.length) {
        const moreBtn = action('wblp-toggle-btn wblp-more', `继续显示（剩余 ${rows.length - offset} 条）`, () => {
          moreBtn.remove();
          renderMore();
        });
        frag.append(moreBtn);
      }
      rankList.append(frag);
    };
    renderMore();
  }

  const pickFilter = key => {
    m.auditFilter = key;
    m.auditLimit = 40;
    for (const chip of rankFilters.children) chip.setAttribute('aria-pressed', String(chip.dataset.filter === key));
    renderRankList();
  };
  for (const [k, lbl, cnt] of filterDefs) rankFilters.append(makeChip(k, lbl, cnt, m.auditFilter || 'enabled', pickFilter));
  const rankSearch = makeSearch(m.auditQuery || '', '筛选条目名或世界书名', val => {
    m.auditQuery = val;
    m.auditLimit = 40;
    renderRankList();
  });

  rankSection.append(block('wblp-dir-toolbar', rankSearch, rankFilters), rankList);
  renderRankList();

  host.append(banner, kpiGrid, propCard, issuesWrap, rankSection);
  return audit;
}

function renderInsightView() {
  const m = state.modal;
  if (!m.bodyEl) return;
  updateHeader();
  const settings = getSettings();
  if (settings.pluginEnabled === false) {
    renderSleepingPlaceholder(m.bodyEl);
    syncModalViewport();
    return;
  }

  const identity = resolveCurrentCardIdentity();
  const segGroup = block('wblp-seg-group');
  for (const [modeKey, modeLabel] of [['graph', '设定关系网'], ['audit', '体检与 Token']]) {
    const btn = action('wblp-seg-btn', modeLabel, () => {
      if (m.insightMode === modeKey) return;
      m.insightMode = modeKey;
      renderInsightView();
    });
    btn.setAttribute('aria-pressed', String(m.insightMode === modeKey));
    segGroup.append(btn);
  }

  const topRow = block('wblp-wv-toprow wblp-insight-toprow', segGroup);
  const contentHost = block('wblp-insight-host');
  let latestAudit = null;

  if (m.insightMode === 'audit') {
    const copyBtn = action('wblp-toggle-btn', '复制体检报告', async () => {
      const md = formatAuditMarkdown(latestAudit || auditWorldbookHealth(state.db.entries, { cardName: identity.charName }));
      const ok = await copyTextToClipboard(md);
      copyBtn.textContent = ok ? '已复制 ✓' : '复制失败';
      if (copyBtn.isConnected && state.running) later(() => { copyBtn.replaceChildren(glyph('copy'), '复制体检报告'); }, 1600);
    }, 'copy');
    topRow.append(copyBtn);
    latestAudit = renderAuditSubView(contentHost, identity);
  } else {
    topRow.append(labelText('wblp-dir-tag', '纯本地零 AI 分析'));
    renderGraphSubView(contentHost, identity, settings);
  }

  m.bodyEl.replaceChildren(topRow, contentHost);
  m.bodyEl.scrollTop = 0;
  syncModalViewport();
}

function openInsightModal(opener = null, preferredMode = null) {
  if (preferredMode === 'graph' || preferredMode === 'audit') state.modal.insightMode = preferredMode;
  openPage('insight', opener);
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
  const signal = state.abort?.signal;
  if (!signal || signal.aborted || state.updater.discovered) return state.updater;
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
    const resp = await fetch('/api/extensions/discover', { method: 'GET', headers, signal });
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
            if (signal.aborted) return;
            try {
              const mResp = await fetch(`/scripts/extensions/${item.name}/manifest.json`, { signal });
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
        if (!signal.aborted && hit && typeof hit.name === 'string') {
          state.updater.folderName = hit.name.replace(/^third-party\//, '');
          state.updater.isGlobal = hit.type === 'global';
          state.updater.discovered = true;
          return state.updater;
        }
      }
    }
  } catch {}

  if (domHintFolder && !signal.aborted) state.updater.folderName = domHintFolder;
  return state.updater;
}

async function fetchRemoteManifestVersion(branch = 'main') {
  const signal = state.abort?.signal;
  if (!signal || signal.aborted) return '';
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  const timer = later(abort, 3800);
  try {
    const url = `${RAW_MANIFEST_BASE}/${encodeURIComponent(branch || 'main')}/manifest.json?t=${Date.now()}`;
    const resp = await fetch(url, controller ? { signal: controller.signal, cache: 'no-store' } : { cache: 'no-store' });
    if (resp.ok) {
      const data = await resp.json();
      if (data && typeof data.version === 'string') return data.version.trim();
    }
  } catch {} finally {
    clearTimeout(timer);
    state.timers.delete(timer);
    signal.removeEventListener('abort', abort);
  }
  return '';
}

async function checkExtensionUpdate(manual = false) {
  const u = state.updater;
  if (!state.running || ['checking', 'updating', 'updated-need-reload'].includes(u.status)) return u;

  u.status = 'checking';
  u.message = '正在检查 GitHub 更新…';
  updateUpdaterUI();

  await discoverSelfExtension();
  if (!state.running || u !== state.updater) return;

  try {
    const resp = await fetch('/api/extensions/version', {
      method: 'POST',
      signal: state.abort.signal,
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
    if (!state.running || u !== state.updater) return;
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
        u.message = '手动安装，未检测到 Git 提交';
      }
      updateUpdaterUI();
      return u;
    }

    if (data && data.isUpToDate === false) {
      const remoteVer = await fetchRemoteManifestVersion(branch);
      u.remoteVersion = remoteVer;
      u.status = 'update-available';
      u.message = (remoteVer && compareSemver(remoteVer, EXTENSION_VERSION) > 0)
        ? `发现新版 ${remoteVer}`
        : '仓库有新提交';
    } else {
      u.status = 'up-to-date';
      u.message = '已是最新版本';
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
  if (!state.running || u.status !== 'update-available') return;

  u.status = 'updating';
  u.message = '正在从 GitHub 拉取最新代码…';
  updateUpdaterUI();

  await discoverSelfExtension();
  if (!state.running || u !== state.updater) return;

  try {
    const resp = await fetch('/api/extensions/update', {
      method: 'POST',
      signal: state.abort.signal,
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
    if (!state.running || u !== state.updater) return;
    if (data && data.shortCommitHash) u.shortHash = data.shortCommitHash;
    u.status = 'updated-need-reload';
    u.message = '更新已下载，刷新后生效';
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

function needsUpdate() {
  const u = state.updater;
  return u.status === 'update-available' ||
    (u.status === 'not-git' && compareSemver(u.remoteVersion, EXTENSION_VERSION) > 0);
}

function updateUpdaterUI() {
  if (!state.running) return;
  const u = state.updater;
  const available = needsUpdate();
  const ready = u.status === 'updated-need-reload';
  state.orb?.setUpdate(available);
  const badge = document.getElementById('wblp-drawer-update-badge');
  if (badge) {
    badge.hidden = !available && !ready;
    badge.textContent = ready ? '待刷新' : '有新版本';
  }
  const nav = state.modal.tabs?.get('settings');
  nav?.classList.toggle('wblp-notice', available || ready);
  for (const host of [document.getElementById(SETTINGS_PANEL_ID), state.modal.overlay]) {
    const bar = host?.querySelector('.wblp-update-bar');
    if (!bar) continue;
    const check = bar.querySelector('[data-update="check"]');
    const pull = bar.querySelector('[data-update="install"]');
    const reload = bar.querySelector('[data-update="reload"]');
    const note = bar.querySelector('.wblp-version-note');
    const version = bar.querySelector('.wblp-version');
    version.textContent = '版本 ' + EXTENSION_VERSION + (u.shortHash ? ' · ' + u.shortHash : '');
    note.textContent = u.message || '可从 GitHub 检查更新';
    bar.classList.toggle('has-update', available || ready);
    check.hidden = ready || u.status === 'updating' || u.status === 'update-available';
    check.disabled = u.status === 'checking';
    check.textContent = check.disabled ? '检查中…' : '检查更新';
    pull.hidden = !['update-available', 'updating'].includes(u.status);
    pull.disabled = u.status === 'updating';
    pull.textContent = pull.disabled ? '正在更新…' : '立即更新';
    reload.hidden = !ready;
    reload.textContent = '刷新页面生效';
  }
}

function versionCard(native = false) {
  const info = block('wblp-version-info', ui('strong', 'wblp-version'), block('wblp-version-note'));
  info.setAttribute('aria-live', 'polite');
  const controls = block('wblp-update-actions');
  for (const [name, id, handler] of [
    ['check', 'check-update', () => checkExtensionUpdate(true)],
    ['install', 'do-update', performExtensionUpdate],
    ['reload', 'reload-page', () => globalThis.location.reload()],
  ]) {
    const btn = action(native ? 'menu_button' : 'wblp-toggle-btn', '', handler);
    btn.dataset.update = name;
    if (native) btn.id = 'wblp-btn-' + id;
    controls.append(btn);
  }
  const card = block('wblp-update-bar', info, controls);
  if (!native) card.prepend(block('wblp-bestiary', glyph('update')));
  return card;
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

/* ==================== 插件总开关、阅读与挂件偏好 ==================== */

async function setPluginEnabled(nextEnabled) {
  const s = getSettings();
  const target = Boolean(nextEnabled);
  if (Boolean(s.pluginEnabled) === target) {
    updateSettingsPanelUI();
    return target;
  }
  s.pluginEnabled = target;
  saveSettings();

  if (!state.running) return target;

  if (!target) {
    state.reloadSeq++;
    state.streamingUntil = 0;
    clearPostRenderTimers();
    cancelIdleQueue();
    unwrapAllLinks();
    state.processedTexts = new WeakSet();
    state.bookCache.clear();
    state.charDeepCache.clear();
    state.loadedBooks = [];
    state.rawEntries = [];
    state.db = createEmptyDb();
    state.orb?.sync();
    if (state.modal.isOpen) {
      if (state.modal.viewMode === 'directory') renderDirectoryView();
      else if (state.modal.viewMode === 'worldview') renderWorldviewView();
      else if (state.modal.viewMode === 'insight') renderInsightView();
      else if (['entry', 'chooser'].includes(state.modal.viewMode)) openPage('settings', state.modal.opener);
    }
    updateSettingsPanelUI();
    return false;
  }

  state.orb?.sync();
  observeChatContainer();
  updateSettingsPanelUI();
  await reloadWorldbooks(true);
  return true;
}

function togglePluginEnabled() {
  return setPluginEnabled(getSettings().pluginEnabled === false);
}

function powerCard(native = false) {
  const dot = labelText('wblp-power-dot', '');
  const titleText = labelText('wblp-power-label', '');
  const heading = ui('strong', 'wblp-power-title', dot, titleText);
  const note = block('wblp-power-note');
  const info = block('wblp-power-info', heading, note);
  info.setAttribute('aria-live', 'polite');

  const btn = action(native ? 'menu_button wblp-power-btn' : 'wblp-toggle-btn wblp-power-btn', '', () => {
    void togglePluginEnabled();
  }, native ? undefined : 'power');
  btn.dataset.powerToggle = 'true';
  if (native) btn.id = 'wblp-btn-toggle-plugin';

  const card = block('wblp-power-bar', info, block('wblp-power-actions', btn));
  if (!native) card.prepend(block('wblp-bestiary', glyph('power')));
  return card;
}

function updatePowerUI() {
  const active = getSettings().pluginEnabled !== false;
  const drawerBadge = document.getElementById('wblp-drawer-power-badge');
  if (drawerBadge) {
    drawerBadge.hidden = active;
    drawerBadge.textContent = '已休眠';
  }
  for (const host of [document.getElementById(SETTINGS_PANEL_ID), state.modal.overlay]) {
    const bar = host?.querySelector('.wblp-power-bar');
    if (!bar) continue;
    bar.classList.toggle('is-dormant', !active);
    const label = bar.querySelector('.wblp-power-label');
    const note = bar.querySelector('.wblp-power-note');
    const btn = bar.querySelector('[data-power-toggle]');
    if (label) label.textContent = active ? '插件总开关 · 运行中' : '插件总开关 · 已关闭（休眠中）';
    if (note) {
      note.textContent = active
        ? '关闭后将撤掉聊天画线并暂停后台世界书扫描，悬浮小人保留半透明休眠态以便随时重开。'
        : '正文画线与后台世界书监听已全部暂停（零性能占用），点击右侧按钮即可立即恢复。';
    }
    if (btn) {
      btn.setAttribute('aria-pressed', String(active));
      btn.classList.toggle('is-primary', !active);
      const textSpan = [...btn.childNodes].find(n => n.nodeType === Node.TEXT_NODE);
      const btnText = active ? '关闭插件' : '开启插件';
      if (textSpan) textSpan.nodeValue = btnText;
      else btn.append(btnText);
    }
  }
}

function setPreference(key, value, effect) {
  const s = getSettings();
  if (effect === 'source') s.sources[key] = value;
  else s[key] = value;
  if (key === 'mascotId') s.mascotRandom = false;
  saveSettings();
  if (effect === 'source') void reloadWorldbooks(false);
  else if (effect === 'index') rebuildDatabaseAndRelink();
  else if (effect === 'orb') state.orb?.sync();
  else applyRootAttributes();
  updateSettingsPanelUI();
}

function flag(key, title, effect, id = key) {
  const input = ui('input');
  input.type = 'checkbox';
  input.id = 'wblp-opt-' + id;
  input.dataset.flag = key;
  if (effect === 'source') input.dataset.source = 'true';
  input.addEventListener('change', () => setPreference(key, input.checked, effect));
  return ui('label', 'wblp-flag', labelText('', title), input);
}

function segments(key, title, labels, effect = 'view') {
  const box = block('wblp-seg-group');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', title);
  for (const [value, label] of Object.entries(labels)) {
    const btn = action('wblp-seg-btn', label, () => setPreference(key, value, effect));
    btn.dataset.pref = key;
    btn.dataset.value = value;
    box.append(btn);
  }
  return block('wblp-field', labelText('', title), box);
}

function prefGroup(icon, title, ...parts) {
  return block('wblp-pref', ui('h3', 'wblp-pref-title', glyph(icon), title), ...parts);
}

function orbGallery() {
  const gallery = block('wblp-gallery');
  MASCOT_NAMES.forEach((name, i) => {
    const btn = action('wblp-mascot', '', () => setPreference('mascotId', i + 1, 'orb'));
    btn.dataset.mascotId = String(i + 1);
    btn.title = '选用' + name;
    const img = ui('img');
    img.alt = '';
    img.draggable = false;
    img.src = mascotURL(i + 1);
    btn.append(img, labelText('', name), glyph('check'));
    gallery.append(btn);
  });
  const reset = action('wblp-text-btn', '重置位置', () => state.orb?.reset(), 'reset');
  const tip = block('wblp-orb-hint', labelText('', '贴边长按半秒可收起或展开。'), reset);
  return prefGroup('star', '悬浮窗形象', gallery,
    block('wblp-check-grid', flag('orbEnabled', '显示悬浮窗', 'orb', 'orb'), flag('mascotRandom', '每次随机形象', 'orb')),
    segments('orbSize', '挂件尺寸', { small: '小巧', medium: '标准', large: '偏大' }, 'orb'), tip);
}

function readerChoices() {
  const themes = block('wblp-themes');
  for (const [key, title, icon] of [
    ['parchment', '古籍羊皮纸', 'quill'], ['obsidian', '夜航黑曜', 'moon'], ['daylight', '晨光素笺', 'sun'],
  ]) {
    const sample = action('wblp-skin', '', () => setPreference('theme', key, 'view'));
    sample.dataset.skin = key;
    sample.append(block('wblp-page-sample', glyph(icon)), labelText('', title), glyph('check'));
    themes.append(sample);
  }
  return prefGroup('quill', '阅读外观', themes,
    segments('underlineStyle', '正文标注', { dotted: '虚线', solid: '细实线', pill: '胶囊' }),
    segments('fontSize', '正文字号', { normal: '标准', large: '偏大' }),
    block('wblp-check-grid',
      flag('focusSubEntries', '合集条目聚焦单人', 'view'),
      flag('lockAffectionSpoilers', '按好感度锁定分层档案（防剧透）', 'view'),
      flag('cleanPromptNoise', '净读隐藏脚本块', 'view'),
      flag('enableInnerLinks', '弹窗内关联词互跳', 'view')));
}

function flushTextChanges() {
  if (state.editTimer == null) return;
  clearTimeout(state.editTimer);
  state.timers.delete(state.editTimer);
  state.editTimer = null;
  if (state.running) rebuildDatabaseAndRelink();
}

function textSetting(id, key, title, hint, global = false) {
  const ta = ui('textarea', 'wblp-textarea');
  const card = state.currentCardKey;
  ta.id = 'wblp-' + id;
  ta.rows = 2;
  ta.placeholder = hint;
  const settings = getSettings();
  ta.value = global ? settings[key] : getCardProfile(settings, card)[key];
  ta.addEventListener('input', () => {
    // 输入即按原卡保存，仅延后重建索引，切换编辑框/角色不会丢失上一项。
    const target = global ? getSettings() : ensureCardProfileMut(card);
    target[key] = ta.value;
    saveSettings();
    clearTimeout(state.editTimer);
    state.timers.delete(state.editTimer);
    state.editTimer = later(() => {
      state.editTimer = null;
      if (state.currentCardKey === card || global) rebuildDatabaseAndRelink();
    }, 320);
  });
  return ui('label', 'wblp-long-field', labelText('', title), ta);
}

function renderSettings() {
  const m = state.modal;
  updateHeader();
  const min = ui('input');
  min.type = 'number';
  min.min = '1';
  min.max = '20';
  min.step = '1';
  min.value = String(getSettings().minAliasLength);
  min.id = 'wblp-opt-minlen';
  min.addEventListener('change', () => {
    const value = Math.max(1, Math.min(20, Math.round(Number(min.value)) || 2));
    min.value = String(value);
    setPreference('minAliasLength', value, 'index');
  });
  const rescan = action('wblp-toggle-btn', '重新扫描', async () => {
    rescan.disabled = true;
    rescan.textContent = '扫描中…';
    try {
      await reloadWorldbooks(true);
      rescan.textContent = '已扫描';
    } catch {
      rescan.textContent = '扫描失败';
    } finally {
      if (rescan.isConnected && state.running) {
        rescan.disabled = false;
        later(() => { rescan.textContent = '重新扫描'; }, 1500);
      }
    }
  });
  const scope = prefGroup('compass', '词源与范围',
    flag('enabled', '在回复中标注关键词', 'index', 'enabled'),
    block('wblp-check-grid', ...[
      ['includeConstant','常驻蓝灯'], ['includeSelective','触发绿灯'],
      ['includeDisabled','收录停用条目'], ['autoMuteCodeEntries','自动静默系统规则'],
      ['useEntryTitle','匹配标题'], ['useEntryKeys','匹配触发词'],
      ['extractSubEntriesFromBody','提取合集内子角色与地点'], ['includeCharDescription','收录角色主描述档案'],
      ['splitSlashAliases','按斜杠拆分别名'], ['deriveDotPrefixAlias','取译名中点前的简称'],
    ].map(([k, name]) => flag(k, name, 'index'))),
    ui('label', 'wblp-field', '最短匹配字数', min),
    ui('h4', 'wblp-subhead', '读取世界书'),
    block('wblp-check-grid',
      flag('charPrimary', '角色主书', 'source'), flag('charAdditional', '附加书', 'source'),
      flag('chatBook', '聊天书', 'source'), flag('globalBooks', '全局书', 'source')),
    block('wblp-scan-row', labelText('wblp-scan-status', ''), rescan));
  const custom = prefGroup('character', '别名与屏蔽词',
    block('wblp-card-context', '当前角色卡 · ' + state.currentCardLabel),
    textSetting('card-aliases', 'extraAliasesText', '本卡额外别名', '每行一条，例如 茶棘 = 棘茶龙，龙娘'),
    textSetting('card-excludes', 'excludedWordsText', '本卡屏蔽词', '用逗号或换行分隔'),
    textSetting('global-excludes', 'globalExcludedWords', '全局屏蔽词', '所有角色卡都不画线的词'));
  m.bodyEl.replaceChildren(powerCard(false), versionCard(), orbGallery(), readerChoices(), scope, custom);
  updateSettingsPanelUI();
}

function mountSettingsPanel() {
  if (document.getElementById(SETTINGS_PANEL_ID)) return updateSettingsPanelUI();
  const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (!host) return;
  const wrapper = block('wblp-settings-root');
  wrapper.id = SETTINGS_PANEL_ID;
  const powerBadge = labelText('wblp-power-badge', '已休眠');
  powerBadge.id = 'wblp-drawer-power-badge';
  powerBadge.hidden = true;
  const badge = labelText('wblp-update-badge', '');
  badge.id = 'wblp-drawer-update-badge';
  const toggle = block('inline-drawer-toggle inline-drawer-header',
    ui('b', '', '世界书档案弹层'), powerBadge, badge, block('inline-drawer-icon fa-solid fa-circle-chevron-down down'));
  const launch = action('menu_button', '打开主面板', () => {
    if (getSettings().pluginEnabled === false) openPage('settings', launch);
    else openDirectoryModal(launch);
  });
  launch.id = 'wblp-btn-directory';
  const recover = ui('input');
  recover.type = 'checkbox';
  recover.id = 'wblp-recover-orb';
  recover.addEventListener('change', () => setPreference('orbEnabled', recover.checked, 'orb'));
  const reset = action('menu_button', '重置悬浮窗位置', () => {
    state.orb?.reset();
    setPreference('orbEnabled', true, 'orb');
  });
  reset.id = 'wblp-btn-reset-orb';
  const content = block('inline-drawer-content', powerCard(true), versionCard(true),
    block('wblp-recovery', launch, ui('label', '', recover, '显示悬浮窗'), reset));
  wrapper.append(block('inline-drawer', toggle, content));
  host.append(wrapper);
  updateSettingsPanelUI();
}

function updateSettingsPanelUI() {
  if (!state.running) return;
  const settings = getSettings();
  const toggle = document.getElementById('wblp-recover-orb');
  if (toggle) toggle.checked = settings.orbEnabled;
  const m = state.modal;
  if (m.isOpen && m.viewMode === 'settings') {
    const root = m.bodyEl;
    root.querySelectorAll('[data-flag]').forEach(node => {
      node.checked = (node.dataset.source ? settings.sources : settings)[node.dataset.flag];
    });
    root.querySelectorAll('[data-mascot-id]').forEach(btn => {
      const current = settings.mascotRandom ? Number(document.getElementById('wblp-orb-root')?.dataset.mascot) : settings.mascotId;
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.mascotId) === current));
    });
    root.querySelectorAll('[data-pref],[data-skin]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.skin
        ? btn.dataset.skin === settings.theme : btn.dataset.value === settings[btn.dataset.pref]));
    });
    const stats = root.querySelector('.wblp-scan-status');
    if (stats) {
      stats.textContent = settings.pluginEnabled === false
        ? '插件已休眠 · 后台扫描已暂停'
        : (state.loadedBooks.length + ' 本世界书 · ' + state.db.stats.totalEntries + ' 条档案');
    }
  }
  updatePowerUI();
  updateUpdaterUI();
}
/* ==================== 事件绑定、焦点管理与精准增量监听 ==================== */

function getFocusableElements() {
  const dialog = state.modal.dialog;
  if (!dialog) return [];
  const nodes = dialog.querySelectorAll('button:not([hidden]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  return [...nodes].filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0);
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
    if (active === first || active === state.modal.dialog || !state.modal.dialog.contains(active)) {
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
  if (!isPluginActive() || state.modal.isOpen) return;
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
  state.stListeners.push([ctx.eventSource, eventName, handler]);
}

function observeChatContainer() {
  if (!state.running) return;
  const root = document.getElementById('chat');
  if (!root) return;
  if (state.observer && state.observedRoot === root && root.isConnected) return;
  if (state.observer) state.observer.disconnect();

  state.observedRoot = root;
  state.observer = new MutationObserver(mutations => {
    if (!state.running || state.mutatingDom || !isLinkingActive()) return;
    const dirtyFloors = new Set();

    for (const m of mutations) {
      const targetNode = m.target;
      if (!targetNode) continue;
      const el = targetNode.nodeType === Node.ELEMENT_NODE ? targetNode : targetNode.parentElement;
      if (!el || typeof el.closest !== 'function') continue;
      if (el.closest(`#${OVERLAY_ID}`)) continue;

      if (m.type === 'characterData' && !el.closest('[data-wblp-link]')) state.processedTexts.delete(targetNode);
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
    // 若当前确实处于前台流式吐字窗口，每次正文跳字只顺延 340ms 短租约；一旦停止吐字会自动过期解锁
    if (state.streamingUntil > performance.now()) {
      state.streamingUntil = Math.max(state.streamingUntil, performance.now() + 340);
    }
    const immediate = dirtyFloors.size <= 2 && !isHostStreaming();
    for (const mt of dirtyFloors) {
      enqueueMesText(mt, immediate);
    }
  });

  state.observer.observe(root, { childList: true, subtree: true, characterData: true });
}

function clearPostRenderTimers() {
  for (const t of state.postRenderTimers) {
    clearTimeout(t);
    state.timers.delete(t);
  }
  state.postRenderTimers.length = 0;
}

function maybeSyncDynamicChatBook() {
  if (!isPluginActive()) return false;
  const settings = getSettings();
  if (!settings.sources?.chatBook) return false;
  const ctx = getSTContext();
  const chatBook = String(ctx?.chatMetadata?.world_info || '').trim();
  if (chatBook && !state.loadedBooks.some(b => b.name === chatBook)) {
    void reloadWorldbooks(false);
    return true;
  }
  return false;
}

function scanTargetOrRecent(messageId = null, force = true) {
  if (!isLinkingActive()) return;
  observeChatContainer();
  if (typeof messageId === 'number' || (typeof messageId === 'string' && /^\d+$/.test(messageId))) {
    const target = document.querySelector(`#chat .mes[mesid="${messageId}"] .mes_text`);
    if (target) {
      if (force || !isHostStreaming()) {
        if (shouldProcessMesText(target, getSTContext())) {
          scanSingleMesText(target, true);
        }
      } else {
        enqueueMesText(target, false);
      }
      return;
    }
  }
  scanAllChatFloors(force, true);
}

function schedulePostRenderScan(messageId = null, clearStreaming = true) {
  if (!isPluginActive()) return;
  if (clearStreaming) state.streamingUntil = 0;
  if (!state.rawEntries.length) {
    void reloadWorldbooks(false);
  } else {
    maybeSyncDynamicChatBook();
  }
  scanTargetOrRecent(messageId, true);
  clearPostRenderTimers();
  // 在 120ms、420ms 与 950ms 后各做一次轻量补扫，兼容正则美化、状态栏/音乐 iframe 挂载或 MVU 在生成结束后异步重绘消息 DOM
  for (const delay of [120, 420, 950]) {
    const t = setTimeout(() => {
      state.timers.delete(t);
      const idx = state.postRenderTimers.indexOf(t);
      if (idx !== -1) state.postRenderTimers.splice(idx, 1);
      if (!state.running) return;
      if (!maybeSyncDynamicChatBook()) {
        scanAllChatFloors(!isHostStreaming(), true);
      }
    }, delay);
    state.postRenderTimers.push(t);
    state.timers.add(t);
  }
}

function ensureSTEventsBound() {
  if (state.stEventsBound) return;
  const ctx = getSTContext();
  if (!ctx || !ctx.eventSource) return;
  state.stEventsBound = true;
  const ev = ctx.eventTypes || ctx.event_types || {};

  addSTEvent(ev.APP_READY || 'app_ready', () => {
    mountSettingsPanel();
    observeChatContainer();
    void reloadWorldbooks(false);
    scheduleAutoUpdateCheck();
  });

  addSTEvent(ev.CHAT_CHANGED || 'chat_id_changed', () => {
    state.streamingUntil = 0;
    clearPostRenderTimers();
    closeModal();
    Object.assign(state.modal, {
      dirQuery: '', dirFilter: 'all', dirLimit: 80,
      wvCategory: 'all', wvQuery: '',
      graphCategory: 'all', graphOnlyConnected: false, graphQuery: '', graphSelectedId: '',
      auditFilter: 'enabled', auditQuery: '', auditLimit: 40,
    });
    observeChatContainer();
    void reloadWorldbooks(false);
  });

  addSTEvent(ev.CHARACTER_EDITED || 'character_edited', () => { if (isPluginActive()) void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_UPDATED || 'worldinfo_updated', () => { if (isPluginActive()) void reloadWorldbooks(true); });
  addSTEvent(ev.WORLDINFO_SETTINGS_UPDATED || 'worldinfo_settings_updated', () => { if (isPluginActive()) void reloadWorldbooks(false); });

  addSTEvent(ev.GENERATION_STARTED || 'generation_started', (type, _options, dryRun) => {
    if (!isPluginActive()) return;
    // 忽略酒馆后台算 Token 空跑 (dryRun) 与后台静默生成 (quiet)，避免无结束事件导致流式锁卡死
    if (dryRun === true || type === 'quiet') return;
    state.streamingUntil = performance.now() + 1800;
  });
  addSTEvent(ev.STREAM_TOKEN_RECEIVED || 'stream_token_received', () => {
    if (!isPluginActive()) return;
    state.streamingUntil = performance.now() + 420;
  });

  const onGenEnd = () => schedulePostRenderScan(null, true);
  addSTEvent(ev.GENERATION_ENDED || 'generation_ended', onGenEnd);
  addSTEvent(ev.GENERATION_STOPPED || 'generation_stopped', onGenEnd);

  const onFloorEvent = messageId => schedulePostRenderScan(messageId, true);
  addSTEvent(ev.CHARACTER_MESSAGE_RENDERED || 'character_message_rendered', onFloorEvent);
  addSTEvent(ev.MESSAGE_RECEIVED || 'message_received', onFloorEvent);
  addSTEvent(ev.MESSAGE_UPDATED || 'message_updated', onFloorEvent);
  addSTEvent(ev.MESSAGE_EDITED || 'message_edited', onFloorEvent);
  addSTEvent(ev.MESSAGE_SWIPED || 'message_swiped', onFloorEvent);
  addSTEvent(ev.MORE_MESSAGES_LOADED || 'more_messages_loaded', () => {
    observeChatContainer();
    scanAllChatFloors(true, false);
  });
}

function bindHostEvents() {
  addDocListener('click', onDocumentClick, true);
  addDocListener('keydown', onDocumentKeydown, true);
  ensureSTEventsBound();
}

/* ==================== 扩展生命周期钩子与公开接口 ==================== */

function startRuntime() {
  if (state.running) return;
  state.running = true;
  state.activated = true;
  cancelBoot();
  state.abort = new AbortController();
  state.updater = { ...state.updater, status: 'idle', autoChecked: false, message: '', remoteVersion: '' };
  getSettings();
  applyRootAttributes();
  mountSettingsPanel();
  ensureModal();
  state.orb = createOrb({
    getSettings,
    saveSettings,
    onOpen: opener => (getSettings().pluginEnabled === false ? openPage('settings', opener) : openDirectoryModal(opener)),
  });
  updateUpdaterUI();
  bindHostEvents();
  observeChatContainer();
  void reloadWorldbooks(false);
  scheduleAutoUpdateCheck();

  // 兼容页面初次渲染延迟挂载 DOM 的情况
  const t = setTimeout(() => {
    state.timers.delete(t);
    if (!state.running) return;
    ensureSTEventsBound();
    mountSettingsPanel();
    if (isPluginActive()) {
      observeChatContainer();
      if (!state.rawEntries.length) void reloadWorldbooks(false);
      else scanAllChatFloors();
    }
  }, 900);
  state.timers.add(t);
}

function stopRuntime(removeSettingsPanel = true) {
  if (!state.running) return;
  state.running = false;
  state.abort?.abort();
  state.abort = null;
  state.orb?.destroy();
  state.orb = null;
  state.editTimer = null;
  state.bookCache.clear();
  state.charDeepCache.clear();
  state.streamingUntil = 0;
  state.stEventsBound = false;
  clearPostRenderTimers();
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

  for (const [source, name, handler] of state.stListeners) {
    try { (source.removeListener || source.off)?.call(source, name, handler); } catch {}
  }
  state.stListeners.length = 0;

  closeModal();
  unwrapAllLinks();
  state.processedTexts = new WeakSet();

  if (state.modal.overlay) {
    state.modal.overlay.remove();
    for (const key of Object.keys(state.modal)) {
      if (state.modal[key] instanceof Node || key === 'tabs') state.modal[key] = null;
    }
    document.documentElement.removeAttribute('data-wblp-theme');
    document.documentElement.removeAttribute('data-wblp-underline');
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
  setPluginEnabled: enabled => setPluginEnabled(enabled),
  togglePlugin: () => togglePluginEnabled(),
  isPluginEnabled: () => getSettings().pluginEnabled !== false,
  openDirectory: () => openDirectoryModal(null),
  openSettings: () => openPage('settings'),
  openWorldview: mode => openWorldviewModal(null, mode),
  openInsight: mode => openInsightModal(null, mode),
  openGraph: () => openInsightModal(null, 'graph'),
  openAudit: () => openInsightModal(null, 'audit'),
  openEntry: entryId => showEntryById(entryId, null, false),
  checkUpdate: () => checkExtensionUpdate(true),
  getStats: () => ({ ...state.db.stats, books: state.loadedBooks.slice() }),
  destroy: () => onDisable(),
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
  state.activated = true;
  cancelBoot();
  stopRuntime(true);
  if (globalThis[GLOBAL_API_NAME] === publicApi) {
    delete globalThis[GLOBAL_API_NAME];
  }
}

export async function onClean() {
  state.bookCache.clear();
  state.charDeepCache.clear();
  const ctx = getSTContext();
  if (ctx && ctx.extensionSettings && ctx.extensionSettings[EXTENSION_ID]) {
    ctx.extensionSettings[EXTENSION_ID] = mergeSettings(DEFAULT_SETTINGS);
    saveSettings();
  }
  state.fallbackSettings = mergeSettings(DEFAULT_SETTINGS);
  if (state.running) {
    closeModal();
    state.orb?.sync();
    await reloadWorldbooks(true);
  }
}

// 兼容尚未调用 manifest 生命周期的宿主，也允许在延迟启动前停用。
let bootTimer;
function cancelBoot() {
  clearTimeout(bootTimer);
  if (typeof document !== 'undefined') document.removeEventListener('DOMContentLoaded', deferBoot);
}
function deferBoot() {
  bootTimer = setTimeout(() => {
    if (!state.activated && !state.running && globalThis.SillyTavern) onActivate();
  }, 120);
}
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', deferBoot, { once: true });
  else deferBoot();
}
