/**
 * 世界书档案弹层 · 通用核心引擎（零 DOM 依赖，可供宿主扩展、离线沙盒与自动化测试共用）
 *
 * 核心职责：
 * 1. 兼容 SillyTavern 原生 /api/worldinfo/get、卡片内置 character_book 与 Tavern Helper 三种条目结构；
 * 2. 默认收录全部条目（常驻蓝灯 + 关键词绿灯），自动识别纯脚本/初始化条目做防呆静默，并支持按卡手动覆盖；
 * 3. 使用基于字符编码的前缀字典树（AliasTrie）做 O(N) 最长词优先匹配，消除超长标题与数千关键词下的字符串切片卡顿；
 * 4. 提供安全的结构化正文清洗与轻量排版解析，支持隐藏 EJS 模板噪声与一键切换原文。
 */

export const EXTENSION_ID = 'st-worldbook-lore-popup';
export const EXTENSION_VERSION = '1.0.1';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  includeConstant: true,
  includeSelective: true,
  includeDisabled: false,
  useEntryTitle: true,
  useEntryKeys: true,
  splitSlashAliases: true,
  deriveDotPrefixAlias: true,
  autoMuteCodeEntries: true,
  minAliasLength: 2,
  theme: 'parchment',        // 'parchment' | 'obsidian' | 'daylight'
  underlineStyle: 'dotted',  // 'dotted' | 'solid' | 'pill'
  fontSize: 'normal',        // 'normal' | 'large'
  cleanPromptNoise: true,
  enableInnerLinks: true,
  sources: {
    charPrimary: true,
    charAdditional: true,
    chatBook: true,
    globalBooks: false,
  },
  globalExcludedWords: '',
  honorificSuffixes: '',
  cardProfiles: {},
});

const CATEGORY_WORDS = new Set([
  '人物', '角色', '女主', '男主', '配角', '核心人物', '主要人物', '重要人物', 'NPC', 'npc',
  '地点', '地区', '区域', '场景', '地图', '地名', '建筑', '据点',
  '势力', '组织', '阵营', '宗门', '家族', '门派', '国家', '城邦',
  '物品', '道具', '武器', '装备', '法宝', '奇物', '材料',
  '技能', '能力', '魔法', '功法', '招式', '神通',
  '种族', '怪物', '魔物', '生物', '龙种', '灵兽',
  '历史', '事件', '传闻', '设定', '名词', '词条', '档案', '百科', '世界观',
]);

const SYSTEM_TITLE_PATTERNS = [
  /^\s*\[?\s*(?:initvar|initialvariables|mvu[_\s-]*update|mvu[_\s-]*schema|mvu[_\s-]*init|ejs|regex|css|style|script)\b/i,
  /^(?:系统规则|扮演规则|输出格式|输出规范|写作规范|文风规范|防跑偏|防代写|状态栏|状态栏格式|变量更新|变量规则|思维链|破限|全局指令|作者的话|更新日志|cot|system\s*prompt|jailbreak|format\s*rules?)$/i,
  /(?:变量初始化|输出格式要求|禁止扮演玩家|状态栏渲染|正则说明)/i,
];

const XML_SECTION_LABELS = Object.freeze({
  appearance: '外貌特征',
  personality: '性格特点',
  background: '背景经历',
  history: '历史经历',
  abilities: '能力与专长',
  ability: '能力与专长',
  skills: '技能',
  relationships: '人际关系',
  relationship: '人际关系',
  equipment: '装备与持有物',
  items: '相关物品',
  description: '概述',
  overview: '概述',
  profile: '基本档案',
  notes: '补充记录',
  trivia: '轶事与细节',
  traits: '特征',
  speech: '言谈举止',
  quotes: '代表台词',
  location: '所在位置',
  geography: '地理环境',
  faction: '所属势力',
  rules: '运作规则',
});

const XML_WRAPPER_TAGS = new Set([
  'character', 'character_profile', 'npc', 'entry', 'lore', 'world_info',
  'location', 'region', 'item', 'faction', 'archive', 'document', 'record', 'info',
]);

/**
 * 合并用户设置与默认设置，保留未知字段，确保结构完整
 */
export function mergeSettings(raw) {
  const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  const sources = (src.sources && typeof src.sources === 'object' && !Array.isArray(src.sources))
    ? src.sources
    : {};
  const cardProfiles = (src.cardProfiles && typeof src.cardProfiles === 'object' && !Array.isArray(src.cardProfiles))
    ? src.cardProfiles
    : {};

  return {
    ...DEFAULT_SETTINGS,
    ...src,
    minAliasLength: Math.max(1, Math.min(20, Number(src.minAliasLength) || DEFAULT_SETTINGS.minAliasLength)),
    sources: {
      ...DEFAULT_SETTINGS.sources,
      ...sources,
    },
    cardProfiles,
  };
}

export function getCardProfile(settings, cardKey) {
  const key = String(cardKey || 'default').trim() || 'default';
  const profiles = (settings && settings.cardProfiles) || {};
  const raw = profiles[key];
  if (!raw || typeof raw !== 'object') {
    return { entryOverrides: {}, extraAliasesText: '', excludedWordsText: '' };
  }
  return {
    entryOverrides: (raw.entryOverrides && typeof raw.entryOverrides === 'object') ? raw.entryOverrides : {},
    extraAliasesText: typeof raw.extraAliasesText === 'string' ? raw.extraAliasesText : '',
    excludedWordsText: typeof raw.excludedWordsText === 'string' ? raw.excludedWordsText : '',
  };
}

export function trimQuotes(str) {
  return String(str || '').replace(/^[“”"'「『【《（(]+|[“”"'」』】》）)]+$/g, '').trim();
}

export function splitWordList(text) {
  if (!text) return [];
  return String(text)
    .split(/[,，、;；\r\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 解析单卡手动配置的额外别名文本：
 * 每行格式：`条目标题 = 别名1, 别名2` 或 `条目标题: 别名1, 别名2`
 */
export function parseExtraAliasesText(text) {
  const map = new Map();
  if (!text) return map;
  const lines = String(text).split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const match = /^([^=:：]+?)\s*[=:：]\s*(.+)$/.exec(line);
    if (!match) continue;
    const target = match[1].trim();
    const aliases = splitWordList(match[2]);
    if (!target || !aliases.length) continue;
    if (!map.has(target)) map.set(target, []);
    map.get(target).push(...aliases);
  }
  return map;
}

/**
 * 智能拆解世界书条目标题中的分类/编号前缀
 * 兼容：
 * - `CL-01｜茶棘`、`REGION | 南侧·苍翠林苑`
 * - `[人物] 爱丽丝`、`【地点】王都`
 * - `人物：爱丽丝`、`NPC - 老杰克`（仅当冒号/短横线前是常见分类词或简短字母编号时拆分）
 */
export function parseEntryTitle(rawTitle) {
  const fullName = String(rawTitle || '').trim();
  if (!fullName) return { fullName: '', category: '', display: '' };

  // 1. 竖线分隔：`CL-01｜茶棘` 或 `地区 | 王都`
  const pipeMatch = /^([^｜|]{1,24}?)\s*[｜|]\s*(.+)$/.exec(fullName);
  if (pipeMatch) {
    return {
      fullName,
      category: pipeMatch[1].trim(),
      display: pipeMatch[2].trim(),
    };
  }

  // 2. 方括号/书名号前缀：`[人物] 爱丽丝`、`【势力】拂晓`
  const bracketMatch = /^(?:\[([^\]]{1,16})\]|【([^】]{1,16})】)\s*(.+)$/.exec(fullName);
  if (bracketMatch) {
    const cat = (bracketMatch[1] || bracketMatch[2] || '').trim();
    const rest = bracketMatch[3].trim();
    if (rest) {
      return { fullName, category: cat, display: rest };
    }
  }

  // 3. 分类词 + 冒号/短横线：`人物：爱丽丝`、`CHR-02: 薇尔莉特`
  const colonMatch = /^([^\s:：\-—]{1,14})\s*(?:[:：]|-\s+|—\s*)\s*(.+)$/.exec(fullName);
  if (colonMatch) {
    const prefix = colonMatch[1].trim();
    const rest = colonMatch[2].trim();
    const isCodePrefix = /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(prefix);
    if (rest && (CATEGORY_WORDS.has(prefix) || isCodePrefix)) {
      return { fullName, category: prefix, display: rest };
    }
  }

  return { fullName, category: '', display: fullName };
}

/**
 * 判断条目是否为纯脚本、变量初始化或纯系统控制指令（用于默认防呆静默）
 */
export function detectCodeOrSystemEntry(fullName, display, content) {
  const titleCheck = String(fullName || '').trim();
  const displayCheck = String(display || '').trim();
  for (const re of SYSTEM_TITLE_PATTERNS) {
    if (re.test(titleCheck) || re.test(displayCheck)) {
      return { autoMuted: true, reason: '系统规则或初始化条目' };
    }
  }

  const rawBody = String(content || '').trim();
  if (!rawBody) {
    return { autoMuted: true, reason: '条目正文为空' };
  }

  // 整段是 JSON 对象/数组（常见于 MVU 变量表）
  if ((rawBody.startsWith('{') && rawBody.endsWith('}')) || (rawBody.startsWith('[') && rawBody.endsWith(']'))) {
    try {
      JSON.parse(rawBody);
      return { autoMuted: true, reason: '纯 JSON 数据条目' };
    } catch {
      // 非纯 JSON，继续按普通文本判断
    }
  }

  // 剥离 EJS 脚本、HTML 注释和围栏代码块后，看是否还有自然语言正文
  const stripped = rawBody
    .replace(/<%[\s\S]*?%>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .trim();

  if (stripped.length < 2) {
    return { autoMuted: true, reason: '纯模板脚本或注释条目' };
  }

  return { autoMuted: false, reason: '' };
}

function isRegexLiteralKey(key) {
  const s = String(key || '').trim();
  return /^\/.+\/[gimsuy]*$/.test(s);
}

function extractRawKeys(raw) {
  const out = [];
  if (!raw || typeof raw !== 'object') return out;
  const pushList = list => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || isRegexLiteralKey(trimmed)) continue;
      // 兼容部分旧世界书把多个触发词写在同一字符串并用逗号分隔的情况
      if (/[,，]/.test(trimmed) && trimmed.length > 6) {
        splitWordList(trimmed).forEach(part => {
          if (!isRegexLiteralKey(part)) out.push(part);
        });
      } else {
        out.push(trimmed);
      }
    }
  };

  // Tavern Helper 格式: strategy.keys
  if (raw.strategy && Array.isArray(raw.strategy.keys)) {
    pushList(raw.strategy.keys);
  }
  // SillyTavern 原生格式: key (string[])
  pushList(raw.key);
  // Character Card V2/V3 character_book 格式: keys (string[])
  pushList(raw.keys);

  return [...new Set(out)];
}

/**
 * 将三种来源（ST 原生 /api/worldinfo/get、character_book、Tavern Helper）统一为标准结构
 */
export function normalizeRawEntry(raw, bookName = '当前世界书', fallbackIndex = 0) {
  if (!raw || typeof raw !== 'object') return null;

  const uid = raw.uid !== undefined && raw.uid !== null
    ? String(raw.uid)
    : (raw.id !== undefined && raw.id !== null ? String(raw.id) : String(fallbackIndex));

  const keys = extractRawKeys(raw);
  const rawTitle = String(raw.comment ?? raw.name ?? raw.title ?? '').trim() || keys[0] || `条目 #${uid}`;
  const content = String(raw.content !== undefined ? raw.content : (raw.text !== undefined ? raw.text : ''));

  // 启用状态兼容：原生 ST 用 disable: true，Tavern Helper 与 V2 卡用 enabled: false
  const enabled = (raw.disable === true || raw.enabled === false) ? false : true;

  // 常驻蓝灯 vs 关键词绿灯兼容
  const isConstant = Boolean(
    raw.constant === true ||
    (raw.strategy && raw.strategy.type === 'constant')
  );
  const isVectorized = Boolean(
    raw.vectorized === true ||
    (raw.strategy && raw.strategy.type === 'vectorized')
  );
  const strategyType = isConstant ? 'constant' : (isVectorized ? 'vectorized' : 'selective');

  const { fullName, category, display } = parseEntryTitle(rawTitle);
  const id = `${bookName}::${uid}`;

  return {
    id,
    uid,
    bookName: String(bookName || '当前世界书'),
    fullName: fullName || rawTitle,
    category,
    display: display || rawTitle,
    keys,
    content,
    enabled,
    strategyType,
    order: Number.isFinite(Number(raw.order ?? raw.insertion_order))
      ? Number(raw.order ?? raw.insertion_order)
      : fallbackIndex,
  };
}

function isValidKeyword(word, minLen, excludedSet) {
  if (typeof word !== 'string') return false;
  const w = word.trim();
  if (w.length < minLen || w.length > 60) return false;
  if (excludedSet && (excludedSet.has(w) || excludedSet.has(w.toLowerCase()))) return false;
  if (isRegexLiteralKey(w)) return false;
  if (/[{}\n\r]|<%|%>/.test(w)) return false;
  // 纯数字或不含任何文字/字母的纯符号不建链
  if (/^\d+$/.test(w)) return false;
  if (!/[\p{L}\p{N}]/u.test(w)) return false;
  return true;
}

function isChineseWord(word, minLen) {
  return typeof word === 'string' && word.length >= Math.max(2, minLen) && /^[\u4e00-\u9fff]+$/.test(word);
}

/**
 * 根据归一化条目与当前设置构建完整档案库（Roster）和字典树（Trie）
 */
export function buildLoreDatabase(normalizedEntries, settingsInput, cardKey = 'default') {
  const settings = mergeSettings(settingsInput);
  const profile = getCardProfile(settings, cardKey);
  const minLen = settings.minAliasLength;

  const excludedWords = new Set([
    ...splitWordList(settings.globalExcludedWords),
    ...splitWordList(profile.excludedWordsText),
    '无', '暂无', '未知', 'null', 'undefined', 'none',
  ]);
  for (const w of [...excludedWords]) excludedWords.add(w.toLowerCase());

  const extraAliasesMap = parseExtraAliasesText(profile.extraAliasesText);
  const honorifics = splitWordList(settings.honorificSuffixes);

  const entries = [];
  const entryMap = new Map();       // entry.id -> entryRecord
  const directAliases = new Map();  // alias -> Set<entry.id>

  for (const item of normalizedEntries || []) {
    if (!item || !item.id || entryMap.has(item.id)) continue;

    // 1. 按启用状态与蓝绿灯类型筛选是否进入当前列表
    if (!item.enabled && !settings.includeDisabled) continue;
    if (item.strategyType === 'constant' && !settings.includeConstant) continue;
    if (item.strategyType !== 'constant' && !settings.includeSelective) continue;

    // 2. 判断智能防呆状态与用户手动覆盖开关
    const codeCheck = detectCodeOrSystemEntry(item.fullName, item.display, item.content);
    const override = profile.entryOverrides[item.id] || null; // 'on' | 'off' | null
    let linkActive = true;
    let muteReason = '';

    if (override === 'off') {
      linkActive = false;
      muteReason = '已手动关闭正文画线';
    } else if (override === 'on') {
      linkActive = true;
      muteReason = '';
    } else if (settings.autoMuteCodeEntries && codeCheck.autoMuted) {
      linkActive = false;
      muteReason = codeCheck.reason;
    }

    // 3. 收集候选关键词（标题、/ 拆分、世界书触发词、单卡自定义额外别名）
    const titleParts = (settings.splitSlashAliases ? item.display.split(/\s*\/\s*/) : [item.display])
      .map(s => s.trim())
      .filter(Boolean);
    const primaryTitle = titleParts[0] || item.display;

    const candidateAliases = new Set();
    if (settings.useEntryTitle) {
      for (const part of titleParts) {
        if (isValidKeyword(part, minLen, excludedWords)) candidateAliases.add(part);
        const unquoted = trimQuotes(part);
        if (unquoted && isValidKeyword(unquoted, minLen, excludedWords)) candidateAliases.add(unquoted);
      }
    }

    if (settings.useEntryKeys && Array.isArray(item.keys)) {
      for (const k of item.keys) {
        if (isValidKeyword(k, minLen, excludedWords)) candidateAliases.add(k);
        const unquoted = trimQuotes(k);
        if (unquoted && isValidKeyword(unquoted, minLen, excludedWords)) candidateAliases.add(unquoted);
      }
    }

    // 匹配单卡手动额外别名（支持填完整标题或去前缀后的显示标题）
    const manualExtras = [
      ...(extraAliasesMap.get(item.fullName) || []),
      ...(extraAliasesMap.get(item.display) || []),
      ...(extraAliasesMap.get(primaryTitle) || []),
    ];
    for (const extra of manualExtras) {
      if (isValidKeyword(extra, minLen, excludedWords)) candidateAliases.add(extra);
    }

    const record = {
      ...item,
      title: primaryTitle,
      parts: titleParts,
      aliases: [...candidateAliases],
      derivedAliases: [],
      linkActive,
      override,
      autoMuted: codeCheck.autoMuted,
      muteReason,
    };

    entries.push(record);
    entryMap.set(record.id, record);

    if (record.linkActive) {
      for (const alias of record.aliases) {
        if (!directAliases.has(alias)) directAliases.set(alias, new Set());
        directAliases.get(alias).add(record.id);
      }
    }
  }

  // 4. 西幻/译名中间点首段简称（如“克莱恩·莫雷蒂” -> “克莱恩”），撞上已有正式别名则自动避让
  if (settings.deriveDotPrefixAlias && settings.useEntryTitle) {
    for (const record of entries) {
      if (!record.linkActive) continue;
      for (const part of record.parts) {
        const cleanPart = trimQuotes(part);
        const dotIdx = cleanPart.indexOf('·');
        if (dotIdx <= 0) continue;
        const prefix = cleanPart.slice(0, dotIdx).trim();
        if (!isValidKeyword(prefix, minLen, excludedWords)) continue;
        if (record.aliases.includes(prefix)) continue;
        if (directAliases.has(prefix)) continue;
        record.derivedAliases.push(prefix);
      }
    }
  }

  const aliasIndex = new Map(); // alias -> string[] (entryIds)
  for (const [alias, idSet] of directAliases) {
    aliasIndex.set(alias, [...idSet]);
  }
  for (const record of entries) {
    if (!record.linkActive) continue;
    for (const alias of record.derivedAliases) {
      if (!aliasIndex.has(alias)) aliasIndex.set(alias, []);
      const arr = aliasIndex.get(alias);
      if (!arr.includes(record.id)) arr.push(record.id);
    }
  }

  // 5. 可选称谓后缀扩展（如“五条” -> “五条老师”）
  if (honorifics.length) {
    const expanded = new Map();
    for (const [alias, ids] of aliasIndex) {
      if (!isChineseWord(alias, minLen)) continue;
      if (honorifics.some(sfx => alias.endsWith(sfx))) continue;
      for (const sfx of honorifics) {
        const combined = alias + sfx;
        if (!isValidKeyword(combined, minLen, excludedWords)) continue;
        if (!expanded.has(combined)) expanded.set(combined, new Set());
        ids.forEach(id => expanded.get(combined).add(id));
      }
    }
    for (const [alias, idSet] of expanded) {
      const prev = aliasIndex.get(alias) || [];
      aliasIndex.set(alias, [...new Set([...prev, ...idSet])]);
    }
  }

  // 6. 构建高性能字典树
  const trie = new AliasTrie();
  for (const [alias, ids] of aliasIndex) {
    if (ids.length) trie.insert(alias, ids);
  }

  return {
    entries,
    entryMap,
    aliasIndex,
    trie,
    stats: {
      totalEntries: entries.length,
      activeEntries: entries.filter(e => e.linkActive).length,
      mutedEntries: entries.filter(e => !e.linkActive).length,
      keywordCount: aliasIndex.size,
    },
  };
}

function isAsciiAlnumCode(code) {
  return (
    (code >= 48 && code <= 57) ||  // 0-9
    (code >= 65 && code <= 90) ||  // A-Z
    (code >= 97 && code <= 122)    // a-z
  );
}

function checkWordBoundary(text, start, end) {
  if (start > 0 && isAsciiAlnumCode(text.charCodeAt(start)) && isAsciiAlnumCode(text.charCodeAt(start - 1))) {
    return false;
  }
  if (end < text.length && isAsciiAlnumCode(text.charCodeAt(end - 1)) && isAsciiAlnumCode(text.charCodeAt(end))) {
    return false;
  }
  return true;
}

/**
 * 基于 UTF-16 字符编码跳转的前缀字典树（O(N) 扫描，零 slice 内存分配，最长词优先）
 */
export class AliasTrie {
  constructor() {
    this.root = new Map();
    this.size = 0;
  }

  insert(word, entryIds) {
    if (typeof word !== 'string' || !word.length) return;
    let map = this.root;
    let node = null;
    for (let i = 0; i < word.length; i++) {
      const code = word.charCodeAt(i);
      node = map.get(code);
      if (!node) {
        node = { children: new Map(), word: null, ids: null };
        map.set(code, node);
      }
      map = node.children;
    }
    if (node) {
      if (node.word === null) this.size++;
      node.word = word;
      node.ids = Array.isArray(entryIds) ? entryIds : [];
    }
  }

  /**
   * 扫描一段纯文本并返回所有不重叠的最长词命中区间
   * @param {string} text
   * @param {Set<string>|null} [excludeEntryIds] 可选：在弹窗内部互跳时排除当前正在浏览的词条自身
   */
  scan(text, excludeEntryIds = null) {
    const out = [];
    if (!text || !this.size) return out;
    const len = text.length;
    let i = 0;

    while (i < len) {
      let node = this.root.get(text.charCodeAt(i));
      if (!node) {
        i++;
        continue;
      }

      let j = i;
      let bestEnd = -1;
      let bestWord = null;

      while (node) {
        const endPos = j + 1;
        if (node.word !== null && checkWordBoundary(text, i, endPos)) {
          const usable = !excludeEntryIds || (node.ids && node.ids.some(id => !excludeEntryIds.has(id)));
          if (usable) {
            bestEnd = endPos;
            bestWord = node.word;
          }
        }
        j++;
        if (j >= len) break;
        node = node.children.get(text.charCodeAt(j));
      }

      if (bestEnd !== -1) {
        out.push({ start: i, end: bestEnd, alias: bestWord });
        i = bestEnd;
      } else {
        i++;
      }
    }

    return out;
  }
}

/**
 * 替换基础酒馆宏并按设置清洗世界书正文中的模板/XML标签噪声
 */
export function prepareEntryContent(rawContent, options = {}) {
  const user = options.userName || '你';
  const charName = options.charName || '角色';
  const cleanNoise = options.cleanPromptNoise !== false;

  const macroReplaced = String(rawContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\{\{\s*user\s*\}\}/gi, user)
    .replace(/\{\{\s*char\s*\}\}/gi, charName);

  if (!cleanNoise) {
    return { text: macroReplaced.trim(), hasCleanedDiff: false, rawText: macroReplaced.trim() };
  }

  let cleaned = macroReplaced
    // 移除 EJS 模板逻辑块
    .replace(/<%[\s\S]*?%>/g, '')
    // 移除 HTML 注释
    .replace(/<!--[\s\S]*?-->/g, '');

  // 处理单独占一行的 XML/伪标签，将外层空壳剥离、字段标签转为可读小节标题
  const lines = cleaned.split('\n').map(line => {
    const trimmed = line.trim();
    const openOnly = /^<([A-Za-z\u4e00-\u9fff][\w\u4e00-\u9fff.-]{0,30})>$/.exec(trimmed);
    if (openOnly) {
      const tag = openOnly[1];
      const lower = tag.toLowerCase();
      if (XML_WRAPPER_TAGS.has(lower)) return '';
      if (XML_SECTION_LABELS[lower]) return `【${XML_SECTION_LABELS[lower]}】`;
      if (/^[\u4e00-\u9fff]+$/.test(tag)) return `【${tag}】`;
      return `【${tag.replace(/_/g, ' ')}】`;
    }
    const closeOnly = /^<\/([A-Za-z\u4e00-\u9fff][\w\u4e00-\u9fff.-]{0,30})>$/.exec(trimmed);
    if (closeOnly) return '';

    // 单行 `<tag>内容</tag>` 转为 `**标签**：内容`
    const inlinePair = /^<([A-Za-z\u4e00-\u9fff][\w\u4e00-\u9fff.-]{0,24})>([^<\n]+)<\/\1>$/.exec(trimmed);
    if (inlinePair) {
      const rawTag = inlinePair[1];
      const lower = rawTag.toLowerCase();
      const label = XML_SECTION_LABELS[lower] || rawTag;
      return `**${label}**：${inlinePair[2].trim()}`;
    }
    return line;
  });

  cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const rawTrimmed = macroReplaced.trim();

  return {
    text: cleaned || rawTrimmed,
    rawText: rawTrimmed,
    hasCleanedDiff: Boolean(cleaned && cleaned !== rawTrimmed),
  };
}
