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
export const EXTENSION_VERSION = '1.2.2';

export const MASCOT_NAMES = Object.freeze([
  '星卷法师', '银盾骑士', '森语精灵', '赤狐巫女', '观星学者', '幻彩药师',
  '暗夜龙姬', '霜晶龙姬', '绯冕龙姬', '暖杏猫娘', '圣辉龙姬', '黑角龙娘',
]);
export const MASCOT_COUNT = MASCOT_NAMES.length;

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
  focusSubEntries: true,
  mascotId: 1,
  mascotRandom: false,
  orbEnabled: true,
  orbSize: 'medium',
  orbX: 1,
  orbY: 0.7,
  orbTucked: false,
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
  // 1. 变量初始化、MVU、模板与脚本配置标题
  /^\s*\[?\s*(?:initvar|initialvariables|mvu[_\s-]*update|mvu[_\s-]*schema|mvu[_\s-]*init|stat[_\s-]*data|ejs|regex|css|style|script)\b/i,
  /(?:变量初始化|初始变量|变量结构|变量表|变量更新|变量规则|变量说明|状态初始化|正则说明|代码块格式)/i,
  // 2. 支持带任意角色名前缀/序号后缀的状态栏、叙事权限、文风与扮演控制标题（如“沈知夏状态栏”“玩家设定与叙事权限”）
  /(?:状态栏|控制栏|悬浮窗|顶部栏|底部栏|叙事权限|叙事规范|叙事规则|叙事要求|叙事视角|叙事风格|叙事节奏|行文规范|文风规范|文风要求|写作规范|写作要求|写作指导|扮演规则|扮演规范|扮演要求|扮演须知|防代写|防跑偏|防神转折|防OOC|禁止代写|禁止扮演玩家|输出格式|输出规范|输出要求|回复格式|回复要求|字数要求|字数限制|系统规则|系统提示|系统指令|全局指令|全局规则|核心指令|控制指令|思维链|破限|越狱|作者的话|更新日志|食用指南|使用说明)/i,
  /\b(?:cot|ooc|jailbreak|system\s*prompt|output\s*format|format\s*rules?|writing\s*style|status\s*bar)\b/i,
  // 3. 单纯以通用控制词命名的条目（整词匹配，避免误伤“魔法规则”等世界观词条）
  /^(?:规则|格式|指令|提示词|文风|视角|人称|权限|注意事项|补充说明|prompt|rules?|instructions?|guidelines?)$/i,
];

const JSON_KEY_LABELS = Object.freeze({
  name: '名称',
  fullname: '全名',
  alias: '别名',
  aliases: '别名',
  title: '称号',
  age: '年龄',
  gender: '性别',
  sex: '性别',
  height: '身高',
  birthday: '生日',
  role: '定位',
  identity: '身份',
  occupation: '职业',
  job: '职业',
  affiliation: '所属',
  likes: '喜好',
  dislikes: '厌恶',
  hobby: '爱好',
  hobbies: '爱好',
  goal: '目标',
  goals: '目标',
  secret: '秘密',
  secrets: '秘密',
  weakness: '弱点',
  tone: '语气',
});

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
  const cardProfiles = (src.cardProfiles && typeof src.cardProfiles === 'object' &&
    src.cardProfiles !== DEFAULT_SETTINGS.cardProfiles && !Array.isArray(src.cardProfiles))
    ? src.cardProfiles
    : {};
  const flag = key => typeof src[key] === 'boolean' ? src[key] : DEFAULT_SETTINGS[key];
  const coordinate = key => Number.isFinite(src[key])
    ? Math.max(0, Math.min(1, src[key])) : DEFAULT_SETTINGS[key];

  return {
    ...DEFAULT_SETTINGS,
    ...src,
    cleanPromptNoise: flag('cleanPromptNoise'),
    enableInnerLinks: flag('enableInnerLinks'),
    focusSubEntries: flag('focusSubEntries'),
    mascotId: Number.isInteger(src.mascotId) && src.mascotId >= 1 && src.mascotId <= MASCOT_COUNT
      ? src.mascotId : DEFAULT_SETTINGS.mascotId,
    mascotRandom: flag('mascotRandom'),
    orbEnabled: flag('orbEnabled'),
    orbSize: ['small', 'medium', 'large'].includes(src.orbSize) ? src.orbSize : DEFAULT_SETTINGS.orbSize,
    orbX: coordinate('orbX'),
    orbY: coordinate('orbY'),
    orbTucked: flag('orbTucked'),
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
 * 尝试解析整段 JSON（或仅由单个 ```json ... ``` 代码块包裹的 JSON）
 */
function tryParseWholeJson(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;
  let candidate = trimmed;
  const fenceMatch = /^```(?:json|jsonc)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  if (fenceMatch) {
    candidate = fenceMatch[1].trim();
  }
  if (!((candidate.startsWith('{') && candidate.endsWith('}')) || (candidate.startsWith('[') && candidate.endsWith(']')))) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidate);
    return (parsed && typeof parsed === 'object') ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 统计 JSON 结构中的自然语言文本丰富度，用于区分：
 * - 纯状态计数器初始化表（如 {"时间":"黄昏","好感度":0,"背包":[]} -> 无自然描述长句 -> 自动静默）
 * - 用 JSON 编写的人物/世界观设定（如 {"姓名":"沈知夏","性格":"...","背景":"..."} -> 含描述语句 -> 正常开启）
 */
function hasDescriptiveProseInJson(node) {
  let maxStrLen = 0;
  let totalCjkChars = 0;
  const walk = val => {
    if (typeof val === 'string') {
      const s = val.trim();
      if (s.length > maxStrLen) maxStrLen = s.length;
      const cjk = s.match(/[\u4e00-\u9fffA-Za-z]/g);
      if (cjk) totalCjkChars += cjk.length;
      return;
    }
    if (Array.isArray(val)) {
      for (const item of val) walk(item);
      return;
    }
    if (val && typeof val === 'object') {
      for (const v of Object.values(val)) walk(v);
    }
  };
  walk(node);
  return maxStrLen >= 8 || totalCjkChars >= 24;
}

const META_DIRECTIVE_CUES = [
  /禁止(?:扮演|代写|代替)/,
  /不要(?:替|代替).*?(?:说话|发言|行动|决定)/,
  /每次(?:回复|输出)(?:必须|末尾|都要|需)/,
  /状态栏(?:格式|模板|必须|输出)/,
  /叙事(?:权限|视角|人称)/,
  /保持(?:第三人称|第一人称|第二人称)/,
  /代码块包裹/,
];

/**
 * 判断条目是否为纯脚本、变量初始化或纯系统控制指令（用于默认防呆静默）
 */
export function detectCodeOrSystemEntry(fullName, display, content) {
  const titleCheck = String(fullName || '').trim();
  const displayCheck = String(display || '').trim();
  for (const re of SYSTEM_TITLE_PATTERNS) {
    if (re.test(titleCheck) || re.test(displayCheck)) {
      return { autoMuted: true, reason: '状态栏或系统规则条目' };
    }
  }

  const rawBody = String(content || '').trim();
  if (!rawBody) {
    return { autoMuted: true, reason: '条目正文为空' };
  }

  // 若正文是 JSON，区分“纯状态数值初始化表”与“JSON 格式人物/世界观设定”
  const parsedJson = tryParseWholeJson(rawBody);
  if (parsedJson) {
    if (!hasDescriptiveProseInJson(parsedJson)) {
      return { autoMuted: true, reason: '状态变量初始化数据' };
    }
    return { autoMuted: false, reason: '' };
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

  // 正文语义兜底：短篇幅内密集出现 3 类以上扮演控制/状态栏格式指令
  if (stripped.length < 1200) {
    let cueHits = 0;
    for (const re of META_DIRECTIVE_CUES) {
      if (re.test(stripped)) cueHits++;
    }
    if (cueHits >= 3) {
      return { autoMuted: true, reason: '扮演控制或格式指令条目' };
    }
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

function prettyJsonKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return '';
  const lower = k.toLowerCase().replace(/[\s_-]+/g, '');
  if (XML_SECTION_LABELS[lower]) return XML_SECTION_LABELS[lower];
  if (JSON_KEY_LABELS[lower]) return JSON_KEY_LABELS[lower];
  if (XML_SECTION_LABELS[k.toLowerCase()]) return XML_SECTION_LABELS[k.toLowerCase()];
  if (JSON_KEY_LABELS[k.toLowerCase()]) return JSON_KEY_LABELS[k.toLowerCase()];
  return k.replace(/_/g, ' ');
}

function isPrimitiveJsonVal(v) {
  return v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
}

function formatPrimitiveVal(v) {
  if (typeof v === 'boolean') return v ? '是' : '否';
  return String(v ?? '').trim();
}

function flattenObjectInline(obj) {
  const parts = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === null || v === undefined || v === '') continue;
    const label = prettyJsonKey(k);
    if (isPrimitiveJsonVal(v)) {
      const s = formatPrimitiveVal(v);
      if (s) parts.push(`${label}：${s}`);
    } else if (Array.isArray(v)) {
      const items = v.map(x => (isPrimitiveJsonVal(x) ? formatPrimitiveVal(x) : JSON.stringify(x))).filter(Boolean);
      if (items.length) parts.push(`${label}：${items.join('、')}`);
    } else if (typeof v === 'object') {
      const nested = flattenObjectInline(v);
      if (nested) parts.push(`${label}（${nested}）`);
    }
  }
  return parts.join('；');
}

/**
 * 将用 JSON 编写的角色/世界观设定自动转换为易读的中文档案排版
 */
export function formatJsonLoreToMarkdown(parsed) {
  if (!parsed || typeof parsed !== 'object') return '';

  // 若外层仅有单一包裹根键（如 { "character": { ... } } 或 { "沈知夏": { ... } }），自动解包一层
  let root = parsed;
  if (!Array.isArray(root)) {
    const keys = Object.keys(root);
    if (keys.length === 1 && root[keys[0]] && typeof root[keys[0]] === 'object' && !Array.isArray(root[keys[0]])) {
      root = root[keys[0]];
    }
  }

  const out = [];

  if (Array.isArray(root)) {
    for (const item of root) {
      if (item === null || item === undefined || item === '') continue;
      if (isPrimitiveJsonVal(item)) {
        const s = formatPrimitiveVal(item);
        if (s) out.push(`- ${s}`);
      } else if (typeof item === 'object' && !Array.isArray(item)) {
        const summary = flattenObjectInline(item);
        if (summary) out.push(`- ${summary}`);
      }
    }
    return out.join('\n').trim();
  }

  for (const [rawKey, val] of Object.entries(root)) {
    if (val === null || val === undefined || val === '') continue;
    const label = prettyJsonKey(rawKey);

    if (isPrimitiveJsonVal(val)) {
      const str = formatPrimitiveVal(val);
      if (!str) continue;
      if (str.length > 64 || str.includes('\n')) {
        out.push('', `【${label}】`, str, '');
      } else {
        out.push(`- **${label}**：${str}`);
      }
      continue;
    }

    if (Array.isArray(val)) {
      if (!val.length) continue;
      const allPrim = val.every(isPrimitiveJsonVal);
      if (allPrim) {
        const strs = val.map(formatPrimitiveVal).filter(Boolean);
        if (!strs.length) continue;
        const shortEnough = strs.every(s => s.length <= 22 && !s.includes('\n')) && strs.join('、').length <= 68;
        if (shortEnough) {
          out.push(`- **${label}**：${strs.join('、')}`);
        } else {
          out.push('', `【${label}】`, ...strs.map(s => `- ${s}`), '');
        }
      } else {
        const rows = [];
        for (const elem of val) {
          if (!elem || typeof elem !== 'object') {
            const s = formatPrimitiveVal(elem);
            if (s) rows.push(`- ${s}`);
            continue;
          }
          const entries = Object.entries(elem).filter(([, v]) => v !== null && v !== undefined && v !== '');
          if (!entries.length) continue;
          const headIdx = entries.findIndex(([k, v]) => isPrimitiveJsonVal(v) && /^(?:name|title|target|姓名|名称|对象|角色|标题|地点)$/i.test(k.trim()));
          if (headIdx >= 0 && entries.length > 1) {
            const headText = formatPrimitiveVal(entries[headIdx][1]);
            const restObj = Object.fromEntries(entries.filter((_, idx) => idx !== headIdx));
            const restStr = flattenObjectInline(restObj);
            rows.push(restStr ? `- **${headText}**：${restStr}` : `- **${headText}**`);
          } else {
            const line = flattenObjectInline(elem);
            if (line) rows.push(`- ${line}`);
          }
        }
        if (rows.length) out.push('', `【${label}】`, ...rows, '');
      }
      continue;
    }

    if (typeof val === 'object') {
      const subEntries = Object.entries(val).filter(([, v]) => v !== null && v !== undefined && v !== '');
      if (!subEntries.length) continue;
      out.push('', `【${label}】`);
      for (const [subK, subV] of subEntries) {
        const subLabel = prettyJsonKey(subK);
        if (isPrimitiveJsonVal(subV)) {
          const s = formatPrimitiveVal(subV);
          if (s) out.push(`- **${subLabel}**：${s}`);
        } else if (Array.isArray(subV) && subV.every(isPrimitiveJsonVal)) {
          const items = subV.map(formatPrimitiveVal).filter(Boolean);
          if (items.length) out.push(`- **${subLabel}**：${items.join('、')}`);
        } else if (typeof subV === 'object') {
          const flat = flattenObjectInline(subV);
          if (flat) out.push(`- **${subLabel}**：${flat}`);
        }
      }
      out.push('');
    }
  }

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 替换基础酒馆宏并按设置清洗世界书正文中的模板/XML标签噪声（支持 JSON 设定可读化排版）
 */
export function prepareEntryContent(rawContent, options = {}) {
  const user = options.userName || '你';
  const charName = options.charName || '角色';
  const cleanNoise = options.cleanPromptNoise !== false;

  const macroReplaced = String(rawContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\{\{\s*user\s*\}\}/gi, user)
    .replace(/\{\{\s*char\s*\}\}/gi, charName);

  const rawTrimmed = macroReplaced.trim();
  if (!cleanNoise) {
    return { text: rawTrimmed, hasCleanedDiff: false, rawText: rawTrimmed };
  }

  let cleaned = macroReplaced
    // 移除 EJS 模板逻辑块
    .replace(/<%[\s\S]*?%>/g, '')
    // 移除 HTML 注释
    .replace(/<!--[\s\S]*?-->/g, '');

  // 若清洗脚本/注释后整段是 JSON 设定对象，则自动转为清爽的中文档案排版
  const parsedJson = tryParseWholeJson(cleaned);
  if (parsedJson) {
    const formatted = formatJsonLoreToMarkdown(parsedJson);
    if (formatted) {
      return {
        text: formatted,
        rawText: rawTrimmed,
        hasCleanedDiff: formatted !== rawTrimmed,
      };
    }
  }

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

  return {
    // 纯脚本/注释清洗为空时，只能由“查看原文”主动恢复。
    text: cleaned,
    rawText: rawTrimmed,
    hasCleanedDiff: cleaned !== rawTrimmed,
  };
}

/* ==================== 合集条目零 AI 单角色 / 单子项精准切片引擎 ==================== */

const ATTRIBUTE_FIELD_NAMES = new Set([
  '性别', '年龄', '身高', '体重', '生日', '生辰', '种族', '血统', '出身', '籍贯',
  '身份', '职业', '职务', '职位', '定位', '头衔', '称号', '别名', '外号',
  '所属', '阵营', '势力', '组织', '部门', '派系', '等级', '阶位', '序列', '境界', '实力',
  '外貌', '外貌特征', '容貌', '长相', '体型', '身材', '发色', '瞳色',
  '装束', '衣装', '衣着', '穿搭', '服饰', '穿着', '打扮', '常态装束',
  '性格', '性格特点', '性格特征', '脾气', '作风', '行事风格', '属性', '萌点',
  '武器', '装备', '佩剑', '法宝', '持有物', '随身物品', '道具', '装备与持有物', '相关物品',
  '能力', '能力与专长', '技能', '天赋', '专长', '魔法', '术式', '功法', '神通', '特长', '战斗方式',
  '背景', '背景故事', '背景经历', '历史经历', '经历', '生平', '过去', '往事', '简介', '概述', '基本档案',
  '关系', '人际关系', '人物关系', '羁绊', '亲属', '同伴', '盟友', '敌对', '态度', '对玩家态度',
  '喜好', '喜欢', '爱好', '厌恶', '讨厌', '畏惧', '弱点', '缺点', '秘密', '隐患', '目标', '愿望', '动机',
  '台词', '代表台词', '口头禅', '口癖', '语气', '语调', '说话方式', '言谈举止', '习惯', '习惯细节',
  '位置', '地理位置', '所在位置', '地形', '地貌', '气候', '环境', '地理环境', '建筑', '地标', '代表街区',
  '缓冲区', '特产', '资源', '人口', '驻军', '防务', '统治者', '领主', '首领', '领袖', '总部', '据点', '下辖', '宗旨',
  '规则', '运作规则', '特性', '特征', '效果', '副作用', '材质', '产地', '危险度', '警戒度', '习性',
  '备注', '补充', '补充记录', '注意事项', '注', '说明', '其他', '轶事', '轶事与细节',
]);

const ATTRIBUTE_FIELD_EN_RE = /^(?:age|gender|sex|height|weight|race|role|class|title|aliases?|affiliation|appearance|outfit|clothing|personality|weapons?|equipment|abilities|skills|background|history|relationships?|likes|dislikes|weakness|secrets?|quotes?|speech|tone|location|terrain|climate|notes?|trivia|overview|description|profile)$/i;
const NAME_STARTER_LABEL_RE = /^(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|name|fullname)$/i;

function normalizeSubjectToken(str) {
  return trimQuotes(String(str || '').replace(/\*\*|`/g, '').trim())
    .replace(/\s+/g, '')
    .toLowerCase();
}

function normalizeWholeTitleToken(str) {
  return normalizeSubjectToken(str).replace(/[&＆与和、·]/g, '&');
}

function cleanFieldLabel(raw) {
  return trimQuotes(
    String(raw || '')
      .replace(/\*\*|`/g, '')
      .replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '')
      .replace(/[:：]\s*$/, '')
      .trim()
  ).replace(/\s+/g, '');
}

function isAttributeFieldLabel(raw) {
  const clean = cleanFieldLabel(raw);
  if (!clean) return false;
  return ATTRIBUTE_FIELD_NAMES.has(clean) || ATTRIBUTE_FIELD_EN_RE.test(clean);
}

function isNameStarterLabel(raw) {
  const clean = cleanFieldLabel(raw);
  return Boolean(clean) && NAME_STARTER_LABEL_RE.test(clean);
}

function trimPairedOuterQuotes(str) {
  let s = String(str || '').trim();
  const pairs = [
    ['「', '」'], ['『', '』'], ['【', '】'], ['〖', '〗'], ['《', '》'],
    ['“', '”'], ['（', '）'], ['(', ')'], ['[', ']'], ['"', '"'], ["'", "'"],
  ];
  let changed = true;
  while (changed && s.length >= 2) {
    changed = false;
    for (const [open, close] of pairs) {
      if (s.startsWith(open) && s.endsWith(close)) {
        const inner = s.slice(open.length, s.length - close.length);
        if (open === close || !inner.includes(close)) {
          s = inner.trim();
          changed = true;
          break;
        }
      }
    }
  }
  return s;
}

function matchSubjectHeader(rawHeader, targetNorms, allowParenAlias = false) {
  const stripped = String(rawHeader || '')
    .replace(/\*\*|`/g, '')
    .replace(/^\s*\(?[0-9一二三四五六七八九十百]+\)?[.、)）]\s*/, '')
    .replace(/[:：]\s*$/, '')
    .trim();
  if (!stripped || isAttributeFieldLabel(stripped) || isNameStarterLabel(stripped)) {
    return { matched: false };
  }

  const parsed = parseEntryTitle(stripped);
  const base = (parsed.display || stripped).trim();
  if (!base || isAttributeFieldLabel(base) || isNameStarterLabel(base)) {
    return { matched: false };
  }

  const primarySet = new Set();
  const parenSet = new Set();

  // 提取「嫉妒」、『贪婪』、“愚者”等角色称号/代号作为一级主体标识
  for (const m of base.matchAll(/[「『“"]([^」』”"\n]{1,24})[」』”"]/g)) {
    for (const part of m[1].split(/[\/｜|、,，]/)) {
      const tok = normalizeSubjectToken(part);
      if (tok) primarySet.add(tok);
    }
  }

  // 提取（棘茶龙娘）、(玛门) 等圆括号补充信息作为二级括号标识
  for (const m of base.matchAll(/[（(]([^）)\n]{1,28})[）)]/g)) {
    for (const part of m[1].split(/[\/｜|、,，]/)) {
      const tok = normalizeSubjectToken(part);
      if (tok) parenSet.add(tok);
    }
  }

  const core = base
    .replace(/[「『“"][^」』”"\n]{1,24}[」』”"]/g, ' ')
    .replace(/[（(][^）)\n]{1,28}[）)]/g, ' ')
    .trim();

  const coreParts = (core || base).split(/\s*[\/｜|]\s*/).map(s => s.trim()).filter(Boolean);
  for (const part of coreParts) {
    const tok = normalizeSubjectToken(part);
    if (tok) primarySet.add(tok);
    if (part.includes('·')) {
      const segs = part.split('·').map(s => s.trim()).filter(Boolean);
      if (segs.length >= 2) {
        if (/^(?:npc|人物|角色|配角|女主|男主|明细|档案)$/i.test(segs[0])) {
          const tail = normalizeSubjectToken(segs[segs.length - 1]);
          if (tail) primarySet.add(tail);
        } else {
          const lead = normalizeSubjectToken(segs[0]);
          if (lead) primarySet.add(lead);
        }
      }
    }
  }

  const subTitle = trimPairedOuterQuotes(base) || base;
  const shortTitle = trimPairedOuterQuotes(coreParts[0] || subTitle) || subTitle;

  if (targetNorms.some(t => primarySet.has(t))) {
    return { matched: true, priority: 1, subTitle, shortTitle };
  }
  if (allowParenAlias && targetNorms.some(t => parenSet.has(t))) {
    return { matched: true, priority: 2, subTitle, shortTitle };
  }
  return { matched: false };
}

/**
 * 从多角色/多地点合集条目（如《魔王&七魔将》《魔界地理》）中零 AI 精准切出当前点击角色的专属片段。
 * 若条目是单角色条目、点击的就是合集总标题，或正文是无法安全切分的纯连贯散文，则返回 { matched: false } 交由全篇高亮定位兜底。
 */
export function extractSubEntrySlice(cleanedText, targetAlias, entryTitle = '', options = {}) {
  const noMatch = { matched: false, sliceText: '', subTitle: '', shortTitle: '' };
  const body = String(cleanedText || '').replace(/\r\n?/g, '\n').trim();
  const rawAlias = trimQuotes(String(targetAlias || '').trim());
  if (!body || !rawAlias) return noMatch;

  const targetNorm = normalizeSubjectToken(rawAlias);
  if (!targetNorm) return noMatch;

  const targetNorms = [targetNorm];
  const honorifics = Array.isArray(options.honorificSuffixes) ? options.honorificSuffixes : [];
  for (const sfx of honorifics) {
    const cleanSfx = normalizeSubjectToken(sfx);
    if (cleanSfx && targetNorm.length > cleanSfx.length && targetNorm.endsWith(cleanSfx)) {
      targetNorms.push(targetNorm.slice(0, -cleanSfx.length));
    }
  }

  // 若点击词本身就等于该条目的总标题（如直接点击“魔王&七魔将”或“魔界地理”），展示完整合集
  const wholeTitles = [entryTitle, options.entryDisplay, options.entryFullName]
    .map(t => String(t || '').trim())
    .filter(Boolean);
  const wholeNorms = new Set(wholeTitles.map(normalizeWholeTitleToken).filter(Boolean));
  for (const wt of wholeTitles) {
    const parsed = parseEntryTitle(wt);
    if (parsed.display) wholeNorms.add(normalizeWholeTitleToken(parsed.display));
  }
  if (wholeNorms.has(normalizeWholeTitleToken(rawAlias))) {
    return noMatch;
  }

  const isWholeBanner = candidate => wholeNorms.has(normalizeWholeTitleToken(candidate));

  const lines = body.split('\n');
  const meta = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      meta.push({ raw, trimmed, fenced: true, empty: false });
      continue;
    }
    if (inFence) {
      meta.push({ raw, trimmed, fenced: true, empty: false });
      continue;
    }
    if (!trimmed) {
      meta.push({ raw, trimmed: '', fenced: false, empty: true });
      continue;
    }

    const info = {
      raw,
      trimmed,
      fenced: false,
      empty: false,
      isHr: /^(?:-{3,}|[═=]{3,})$/.test(trimmed),
      mdHeading: null,      // { level, head } (rank = level 1..6)
      bracketHeading: null, // { head }         (rank = 7)
      colonHeading: null,   // { head }         (rank = 8)
      listItem: null,       // { indent, rest, entityHead, isAttrBullet, nameValue }
      nameRecord: null,     // { nameValue }
    };

    if (!info.isHr) {
      const md = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (md) {
        const head = md[2].trim();
        if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
          info.mdHeading = { level: md[1].length, head };
        }
      }

      if (!info.mdHeading) {
        const br = /^(?:【([^】]{1,30})】|〖([^〗]{1,30})〗|\[([^\]\n]{1,28})\])$/.exec(trimmed);
        if (br) {
          const head = (br[1] || br[2] || br[3] || '').trim();
          if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
            info.bracketHeading = { head };
          }
        }
      }

      if (!info.mdHeading && !info.bracketHeading) {
        const li = /^(\s*)(?:[-*•]|\d+[.、)])\s+(.+)$/.exec(raw);
        if (li) {
          const indent = li[1].replace(/\t/g, '  ').length;
          const rest = li[2].trim();
          let entityHead = null;
          let isAttrBullet = false;
          let nameValue = null;

          const nameStarter = /^\*{0,2}(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|name|fullname)\*{0,2}\s*[:：]\s*(.+)$/i.exec(rest);
          if (nameStarter) {
            nameValue = nameStarter[1].split(/[；;，,\n]/)[0].trim();
            isAttrBullet = true;
          } else {
            const attrCheck = /^\*{0,2}([^*:：\n]{1,16})\*{0,2}\s*[:：]/.exec(rest);
            if (attrCheck && isAttributeFieldLabel(attrCheck[1])) {
              isAttrBullet = true;
            }
          }

          if (!isAttrBullet) {
            const kv = /^(\*\*[^*\n]{1,30}\*\*|[^:：。！？\n]{1,30}?)\s*(?:[:：]|\s+[—\-]{1,2}\s+)\s*(.+)$/.exec(rest);
            if (kv) {
              const candidate = kv[1].trim();
              if (!isAttributeFieldLabel(candidate) && !isNameStarterLabel(candidate)) {
                entityHead = candidate;
              }
            } else {
              const boldLead = /^\*\*([^*\n]{1,30})\*\*(?:\s+.+)?$/.exec(rest);
              if (boldLead && !isAttributeFieldLabel(boldLead[1]) && !isNameStarterLabel(boldLead[1])) {
                entityHead = boldLead[1].trim();
              }
            }
          }

          info.listItem = { indent, rest, entityHead, isAttrBullet, nameValue };
          if (nameValue) info.nameRecord = { nameValue };
        } else if (!trimmed.startsWith('>')) {
          const plainName = /^\*{0,2}(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|name|fullname)\*{0,2}\s*[:：]\s*(.+)$/i.exec(trimmed);
          if (plainName) {
            info.nameRecord = { nameValue: plainName[1].split(/[；;，,\n]/)[0].trim() };
          } else {
            const col = /^(\*\*[^*\n]{1,28}\*\*|[^:：。！？，；\n]{1,26})[:：]$/.exec(trimmed) ||
              /^\*\*([^*\n]{1,28})\*\*$/.exec(trimmed);
            if (col) {
              const head = col[1].trim();
              if (!isAttributeFieldLabel(head) && !isNameStarterLabel(head)) {
                info.colonHeading = { head };
              }
            }
          }
        }
      }
    }

    meta.push(info);
  }

  const lineRank = idx => {
    const m = meta[idx];
    if (!m || m.fenced || m.empty) return 99;
    if (m.isHr) return 0;
    if (m.mdHeading) return m.mdHeading.level; // 1..6
    if (m.bracketHeading) return 7;
    if (m.colonHeading) return 8;
    return 99;
  };

  const finalizeSlice = (startIdx, endIdx, matchObj) => {
    let s = startIdx;
    let e = endIdx;
    while (s < e && meta[s].empty) s++;
    while (e > s && meta[e - 1].empty) e--;
    if (e <= s) return null;
    const sliceText = lines.slice(s, e).join('\n').trim();
    if (!sliceText) return null;
    // 必须确实排除了至少 20 个字符的其他兄弟设定内容，防止单角色条目被无意义套上“查看全篇”条
    if (body.length - sliceText.length < 20) return null;
    return {
      matched: true,
      sliceText,
      subTitle: matchObj.subTitle || rawAlias,
      shortTitle: matchObj.shortTitle || matchObj.subTitle || rawAlias,
    };
  };

  const pickBestSection = (candidates, rankFn) => {
    if (!candidates.length) return null;
    let best = null;
    for (const cand of candidates) {
      if (isWholeBanner(cand.head)) continue;
      const m = matchSubjectHeader(cand.head, targetNorms, true);
      if (!m.matched) continue;
      if (!best || m.priority < best.match.priority) {
        best = { cand, match: m };
        if (m.priority === 1) break;
      }
    }
    if (!best) return null;
    const start = best.cand.index;
    const myRank = rankFn(best.cand);
    let end = meta.length;
    for (let k = start + 1; k < meta.length; k++) {
      const r = lineRank(k);
      if (r <= myRank) {
        end = k;
        break;
      }
    }
    return finalizeSlice(start, end, best.match);
  };

  // 策略 A：Markdown 标题分节（# 维德 / ### 茶棘）
  const mdCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].mdHeading) mdCandidates.push({ index: i, ...meta[i].mdHeading });
  }
  const mdHit = pickBestSection(mdCandidates, c => c.level);
  if (mdHit) return mdHit;

  // 策略 B：书名号/方括号分节（【何小满】 / 【周桂芬】）
  const bracketCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].bracketHeading) bracketCandidates.push({ index: i, ...meta[i].bracketHeading });
  }
  const bracketHit = pickBestSection(bracketCandidates, () => 7);
  if (bracketHit) return bracketHit;

  // 策略 C：独立冒号/加粗小节头（如《魔界地理》中的 "迷途林:"、"人魔边境:"）
  const colonCandidates = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].colonHeading) colonCandidates.push({ index: i, ...meta[i].colonHeading });
  }
  const colonHit = pickBestSection(colonCandidates, () => 8);
  if (colonHit) return colonHit;

  // 策略 D：列表角色块与词汇表项（如《魔王&七魔将》中的 "- 维德「嫉妒」：情报统领" + 多段外貌/性格，或 "- 金沙城(玛门): ..."）
  const bulletEntities = [];
  for (let i = 0; i < meta.length; i++) {
    const li = meta[i].listItem;
    if (li && li.entityHead && !isWholeBanner(li.entityHead)) {
      bulletEntities.push({ index: i, indent: li.indent, head: li.entityHead });
    }
  }
  if (bulletEntities.length >= 2) {
    let bestBullet = null;
    for (const b of bulletEntities) {
      let end = meta.length;
      for (let k = b.index + 1; k < meta.length; k++) {
        const mk = meta[k];
        if (mk.fenced || mk.empty) continue;
        if (lineRank(k) <= 8) {
          end = k;
          break;
        }
        if (mk.listItem && mk.listItem.indent <= b.indent && !mk.listItem.isAttrBullet) {
          end = k;
          break;
        }
      }
      let nonEmptyCount = 0;
      for (let k = b.index; k < end; k++) {
        if (!meta[k].empty) nonEmptyCount++;
      }
      // 单行词条（如 "- 金沙城(玛门): ..."）括号内往往是领主/归属注释而非别名，仅多行档案块开启括号别名匹配
      const allowParen = nonEmptyCount >= 2;
      const m = matchSubjectHeader(b.head, targetNorms, allowParen);
      if (!m.matched) continue;
      if (!bestBullet || m.priority < bestBullet.match.priority) {
        bestBullet = { start: b.index, end, match: m };
        if (m.priority === 1) break;
      }
    }
    if (bestBullet) {
      const hit = finalizeSlice(bestBullet.start, bestBullet.end, bestBullet.match);
      if (hit) return hit;
    }
  }

  // 策略 E：多组“姓名：XXX / 名称：XXX”连续档案块（兼容 --- 分隔或空行分隔）
  const nameRecords = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].nameRecord && meta[i].nameRecord.nameValue) {
      nameRecords.push({ index: i, head: meta[i].nameRecord.nameValue });
    }
  }
  if (nameRecords.length >= 2) {
    for (let r = 0; r < nameRecords.length; r++) {
      const rec = nameRecords[r];
      const m = matchSubjectHeader(rec.head, targetNorms, true);
      if (!m.matched) continue;
      const nextRecIndex = r + 1 < nameRecords.length ? nameRecords[r + 1].index : meta.length;
      let end = nextRecIndex;
      for (let k = rec.index + 1; k < nextRecIndex; k++) {
        if (lineRank(k) <= 8) {
          end = k;
          break;
        }
      }
      const hit = finalizeSlice(rec.index, end, m);
      if (hit) return hit;
    }
  }

  return noMatch;
}

/* ==================== 版本号比较与零 AI 世界观总结引擎 ==================== */

export function compareSemver(verA, verB) {
  const parse = v => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const a = parse(verA);
  const b = parse(verB);
  if (!a || !b) return 0;
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

export const WORLDVIEW_CATEGORIES = Object.freeze([
  { key: 'world', label: '世界背景与法则', shortLabel: '世界背景' },
  { key: 'geography', label: '地理与场景', shortLabel: '地理场景' },
  { key: 'faction', label: '势力与组织', shortLabel: '势力组织' },
  { key: 'character', label: '人物与角色', shortLabel: '人物角色' },
  { key: 'species_item', label: '种族与事物', shortLabel: '种族事物' },
  { key: 'other', label: '其他设定', shortLabel: '其他设定' },
]);

const ROLEPLAY_META_LINE_RE = /(?:禁止扮演|禁止代替|不要代写|不要替.+?(?:说话|发言|决定|行动)|每次回复(?:必须|需)|输出格式要求|状态栏渲染|严格遵守以下规则|作为AI|扮演注意事项|OOC[:：]|思维链)/i;
const EXTRA_SYSTEM_TITLE_RE = /(?:文风|写作要求|叙事规范|字数限制|回复格式|视角规范|人称要求|防OOC|指令|提示词|prompt|guideline|instruction)/i;

function stripRoleplayMetaLines(text) {
  const lines = String(text || '').split('\n');
  const kept = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && ROLEPLAY_META_LINE_RE.test(trimmed) && trimmed.length < 160) {
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 纯本地多维特征打分，将单条世界书归入 6 大分类之一
 */
export function classifyLoreEntry(entry, cleanedText = '') {
  const cat = String(entry?.category || '').trim();
  const title = String(entry?.display || entry?.fullName || '').trim();
  const body = String(cleanedText || entry?.content || '').slice(0, 1800);

  const scores = {
    world: 0,
    geography: 0,
    faction: 0,
    character: 0,
    species_item: 0,
  };

  // 1. 标题显式分类前缀（高权重）
  if (cat) {
    if (/^(?:人物|角色|女主|男主|配角|核心人物|主要人物|重要人物|npc)$/i.test(cat)) scores.character += 9;
    else if (/^(?:地点|地区|区域|场景|地图|地名|建筑|据点|地理|region)$/i.test(cat)) scores.geography += 9;
    else if (/^(?:势力|组织|阵营|宗门|家族|门派|国家|城邦|教会|公会|军团)$/i.test(cat)) scores.faction += 9;
    else if (/^(?:世界观|背景|历史|纪元|法则|体系|事件|传闻)$/i.test(cat)) scores.world += 9;
    else if (/^(?:种族|怪物|魔物|生物|龙种|灵兽|物品|道具|武器|装备|法宝|奇物|材料|技能|能力|魔法|功法|招式|神通)$/i.test(cat)) scores.species_item += 9;
  }

  // 2. 条目标题关键词（次高权重）
  if (/(?:NPC|人物|角色|明细|档案|圣女|魔王|魔将|先生|小姐|骑士|长老|队长)/i.test(title)) {
    if (/[&＆、]/.test(title) && /(?:魔将|众|团|会|组|七|十二|四)/.test(title)) scores.faction += 5;
    else scores.character += 5;
  }
  if (/(?:地理|地图|大陆|王国|帝国|城|镇|村|街|港|岛|山脉|森林|峡谷|边境|迷宫|遗迹|学院|圣殿|禁域|林苑|水岸|岩埠|熔炉|夜巷)/.test(title)) {
    scores.geography += 6;
  }
  if (/(?:教会|教廷|公会|协会|军团|骑士团|议会|议事团|家族|宗门|门派|集团|公司|部门|联盟|阵营|组织)/.test(title)) {
    scores.faction += 6;
  }
  if (/(?:世界观|背景|总纲|历史|编年|纪元|创世|法则|体系|规则|凋零|侵蚀|灾厄|天灾|常识|日历|货币)/.test(title)) {
    scores.world += 6;
  }
  if (/(?:种族|魔族|龙族|精灵|兽人|血族|魔物|怪物|生态|武器|圣物|奇物|遗物|药剂|道具|装备|技能|魔法|术式)/.test(title)) {
    scores.species_item += 5;
  }

  // 3. 正文结构字段与高频语义特征（每命中一项 +2，单类封顶 +8）
  const addBodyScore = (key, patterns) => {
    let gained = 0;
    for (const re of patterns) {
      if (re.test(body)) {
        gained += 2;
        if (gained >= 8) break;
      }
    }
    scores[key] += gained;
  };

  addBodyScore('character', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:性别|年龄|身高|生日|外貌|外貌特征|性格|性格特点|衣着|穿搭|喜好|厌恶|口癖|说话方式|人际关系)\*{0,2}\s*[:：】]/m,
    /(?:发色|瞳色|黑发|银发|金发|白发|褐瞳|红瞳|蓝瞳|金瞳|身穿|常穿)/,
    /(?:【外貌特征】|【性格特点】|【人际关系】|【言谈举止】|【代表台词】)/,
    /(?:他对|她对|性格.{1,12}，|出身于)/,
  ]);

  addBodyScore('geography', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:位置|地理位置|地形|气候|地标|代表街区|缓冲区|特产|建筑|区域划分|交通)\*{0,2}\s*[:：】]/m,
    /(?:位于.{1,20}(?:大陆|北部|南部|东部|西部|中部|边境|深处|海岸|山麓))/,
    /(?:毗邻|接壤|坐落于|栖息地|驻军|人口)/,
  ]);

  addBodyScore('faction', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:首领|领袖|最高统帅|教皇|会长|团长|总部|据点|下辖|编制|成员|宗旨|教义|敌对|盟友)\*{0,2}\s*[:：】]/m,
    /(?:由.{1,16}(?:统辖|管辖|建立|率领|组成))/,
    /(?:下设|核心成员|派系|势力范围)/,
  ]);

  addBodyScore('world', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:历史背景|世界背景|时代背景|力量体系|等级划分|运作规则|核心法则|社会结构)\*{0,2}\s*[:：】]/m,
    /(?:千年前|百年前|纪元|神战|工业革命|古老传说|世界法则)/,
    /(?:侵蚀|污染|狂化|净化手段|序列|魔力|灵力|异能)/,
  ]);

  addBodyScore('species_item', [
    /(?:^|\n)\s*[-*•]?\s*\*{0,2}(?:材质|效果|副作用|持有者|产地|危险度|警戒度|习性|吐息|弱点|种族特征|寿命)\*{0,2}\s*[:：】]/m,
    /(?:栖息在|群居|肉食|草食|佩戴后|服用后|施展时)/,
  ]);

  if (entry?.strategyType === 'constant' && scores.world > 0) {
    scores.world += 1;
  }

  let bestKey = 'other';
  let bestScore = 0;
  // 按区分度顺序决胜平局
  for (const key of ['character', 'geography', 'faction', 'species_item', 'world']) {
    if (scores[key] > bestScore) {
      bestScore = scores[key];
      bestKey = key;
    }
  }
  return bestScore >= 2 ? bestKey : 'other';
}

function stripInlineMarkdown(line) {
  return String(line || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*•>]\s+/, '')
    .replace(/^\d+[.、)]\s*/, '')
    .trim();
}

function clipAtPunctuation(text, maxChars = 98) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= maxChars) return s;
  const windowStr = s.slice(0, maxChars);
  const punctIdx = Math.max(
    windowStr.lastIndexOf('。'),
    windowStr.lastIndexOf('；'),
    windowStr.lastIndexOf('！'),
    windowStr.lastIndexOf('？')
  );
  if (punctIdx >= Math.floor(maxChars * 0.48)) {
    return windowStr.slice(0, punctIdx + 1);
  }
  const commaIdx = Math.max(windowStr.lastIndexOf('，'), windowStr.lastIndexOf(','));
  if (commaIdx >= Math.floor(maxChars * 0.62)) {
    return `${windowStr.slice(0, commaIdx)}…`;
  }
  return `${windowStr.slice(0, maxChars - 1)}…`;
}

/**
 * 零 AI 提取单条世界书的 1~2 句简明摘要（兼顾自然段落与纯分点属性列表）
 */
export function extractBriefSummary(cleanedText, entryTitle = '') {
  const withoutFences = String(cleanedText || '').replace(/```[\s\S]*?```/g, '').trim();
  if (!withoutFences) return '暂无可提取的文字描述。';

  const normTitle = String(entryTitle || '').replace(/\s+/g, '').toLowerCase();
  const rawLines = withoutFences.split('\n');
  const points = [];
  let leadSection = '';

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || /^-{3,}$/.test(trimmed)) continue;

    // 检查标题行 `# ...` 或 `【...】` 或末尾带冒号的小节头 `人魔边境:`
    const headingMatch = /^(?:#{1,6}\s+(.+)|【(.+)】|([^:：。！？\n]{2,16})[:：])$/.exec(trimmed);
    if (headingMatch) {
      const hText = stripInlineMarkdown(headingMatch[1] || headingMatch[2] || headingMatch[3] || '');
      const normH = hText.replace(/\s+/g, '').toLowerCase();
      // 若标题带有超出条目名的括号补充（如 "茶棘（棘茶龙娘）"），记录下来
      if (normH && normH !== normTitle && !leadSection && !points.length && hText.length <= 22) {
        leadSection = hText;
      }
      continue;
    }

    const plain = stripInlineMarkdown(trimmed);
    if (!plain) continue;
    if (plain.replace(/\s+/g, '').toLowerCase() === normTitle) continue;

    points.push(plain);
    const joinedLen = points.join('；').length;
    if (points.length >= 3 || joinedLen >= 115) break;
  }

  if (!points.length) {
    return leadSection || '暂无可提取的文字描述。';
  }

  // 若第一条本身就是完整的长描述段（≥ 42 字），直接优雅裁剪第一条；否则将前 2~3 个短要点串联
  let combined = '';
  if (points[0].length >= 42) {
    combined = points[0];
  } else {
    combined = points.slice(0, 3).join('；');
  }

  if (leadSection && !combined.startsWith(leadSection) && !leadSection.includes(entryTitle)) {
    combined = `${leadSection}：${combined}`;
  }

  return clipAtPunctuation(combined, 102);
}

/**
 * 汇总当前数据库中的所有世界观条目，生成分类后的简明版与详细版数据（零 AI、毫秒级）
 */
export function buildWorldviewSummary(entries, options = {}) {
  const userName = options.userName || '你';
  const charName = options.charName || '角色';

  const buckets = new Map();
  for (const c of WORLDVIEW_CATEGORIES) {
    buckets.set(c.key, {
      key: c.key,
      label: c.label,
      shortLabel: c.shortLabel,
      items: [],
    });
  }

  let includedCount = 0;
  let excludedSystemCount = 0;

  for (const entry of entries || []) {
    if (!entry) continue;
    // 自动剔除纯代码/初始化条目与显式提示词控制条目
    if (entry.autoMuted || EXTRA_SYSTEM_TITLE_RE.test(entry.fullName) || EXTRA_SYSTEM_TITLE_RE.test(entry.display)) {
      excludedSystemCount++;
      continue;
    }

    const prepared = prepareEntryContent(entry.content, {
      userName,
      charName,
      cleanPromptNoise: true,
    });
    const cleanBody = stripRoleplayMetaLines(prepared.text);
    if (!cleanBody || cleanBody.length < 3) {
      excludedSystemCount++;
      continue;
    }

    const categoryKey = classifyLoreEntry(entry, cleanBody);
    const brief = extractBriefSummary(cleanBody, entry.title);
    const keywords = [...new Set([...(entry.parts || []).slice(1), ...(entry.aliases || []), ...(entry.derivedAliases || [])])]
      .filter(w => w && w !== entry.title && w !== entry.display)
      .slice(0, 5);

    const item = {
      id: entry.id,
      title: entry.title || entry.display,
      fullName: entry.fullName,
      bookName: entry.bookName,
      originCategory: entry.category || '',
      strategyType: entry.strategyType,
      categoryKey,
      keywords,
      brief,
      detailText: cleanBody,
    };

    (buckets.get(categoryKey) || buckets.get('other')).items.push(item);
    includedCount++;
  }

  const categories = WORLDVIEW_CATEGORIES
    .map(c => buckets.get(c.key))
    .filter(group => group.items.length > 0);

  return {
    cardName: charName,
    totalEntries: (entries || []).length,
    includedCount,
    excludedSystemCount,
    categories,
  };
}

/**
 * 将世界观总结导出为干净的 Markdown 文本（支持简明版 brief 或详细版 detailed）
 */
export function formatWorldviewMarkdown(summary, mode = 'brief') {
  if (!summary || !Array.isArray(summary.categories) || !summary.categories.length) {
    return '# 世界观设定总结\n\n当前暂无可提炼的世界书设定条目。';
  }
  const isDetailed = mode === 'detailed';
  const lines = [
    `# ${summary.cardName || '当前角色卡'} · 世界观设定总结（${isDetailed ? '详细版' : '简明版'}）`,
    '',
    `> 纯本地自动整理：共收录 ${summary.includedCount} 条世界观设定，分 ${summary.categories.length} 类（已自动跳过 ${summary.excludedSystemCount} 条系统/初始化指令）。`,
    '',
  ];

  for (const cat of summary.categories) {
    lines.push(`## ${cat.label}（${cat.items.length}）`, '');
    for (const item of cat.items) {
      const kwSuffix = item.keywords.length ? `（关联词：${item.keywords.slice(0, 4).join(' / ')}）` : '';
      if (!isDetailed) {
        lines.push(`- **${item.title}**${kwSuffix}：${item.brief}`);
      } else {
        lines.push(`### ${item.title}${kwSuffix}`, '', item.detailText, '');
      }
    }
    lines.push('');
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
