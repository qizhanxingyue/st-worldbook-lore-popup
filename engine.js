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
export const EXTENSION_VERSION = '1.3.0';

export const MASCOT_NAMES = Object.freeze([
  '暗夜龙姬', '霜晶龙姬', '绯冕龙姬', '暖杏猫娘', '圣辉龙姬', '黑角龙娘',
  '叶瞬光', '星见雅', '仪玄',
]);
export const MASCOT_COUNT = MASCOT_NAMES.length;

export const DEFAULT_SETTINGS = Object.freeze({
  pluginEnabled: true,
  enabled: true,
  includeConstant: true,
  includeSelective: true,
  includeDisabled: false,
  useEntryTitle: true,
  useEntryKeys: true,
  extractSubEntriesFromBody: true,
  includeCharDescription: true,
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
  lockAffectionSpoilers: true,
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
  /^[\[【][^\]】]*(?:mvu|muv|cot|initvar)[^\]】]*[\]】]/i,
  /(?:变量初始化|初始变量|变量结构|变量列表|变量表|当前变量|状态变量|变量更新|变量规则|变量说明|状态初始化|检索控制器|分层检索|路由控制器|正则说明|代码块格式)/i,
  // 2. 支持带任意角色名前缀/序号后缀的状态栏、叙事权限、文风与扮演限制协议标题
  /(?:状态栏|控制栏|悬浮窗|顶部栏|底部栏|叙事权限|叙事规范|叙事规则|叙事要求|叙事视角|叙事风格|叙事节奏|行文规范|文风规范|文风要求|群像文风|需自缝|写作规范|写作要求|写作指导|扮演规则|扮演规范|扮演要求|扮演须知|人机限制|基础限制|自定义限制|防代写|防跑偏|防神转折|防OOC|防占有|防洗白|防白给|端水大师|共存规范|好感度规范|好感规范|思考过程|正文开始前自检|禁止代写|禁止扮演玩家|输出格式|输出规范|输出要求|回复格式|回复要求|字数要求|字数限制|系统规则|系统提示|系统指令|全局指令|全局规则|核心指令|控制指令|思维链|破限|越狱|作者的话|更新日志|食用指南|使用说明)/i,
  /\b(?:cot|ooc|jailbreak|system\s*prompt|output\s*format|format\s*rules?|writing\s*style|status\s*bar)\b/i,
  /^(?:top|bottom\d*|改\s*[·.\-_]\s*bottom\d*)(?:$|\s*[（(])/i,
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
    pluginEnabled: flag('pluginEnabled'),
    enabled: flag('enabled'),
    extractSubEntriesFromBody: flag('extractSubEntriesFromBody'),
    includeCharDescription: flag('includeCharDescription'),
    cleanPromptNoise: flag('cleanPromptNoise'),
    enableInnerLinks: flag('enableInnerLinks'),
    focusSubEntries: flag('focusSubEntries'),
    lockAffectionSpoilers: flag('lockAffectionSpoilers'),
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

export function trimQuotes(str) {
  return trimPairedOuterQuotes(str);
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

const CN_STAGE_DIGITS = Object.freeze({
  '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9,
});

/**
 * 识别条目分阶段/好感度层级标签（如 `01表层`、`02中层`、`03底层`、`第二阶段`、`好感>=60`、`里设定`）
 */
export function parseStageToken(raw) {
  const s = trimQuotes(String(raw || '').trim());
  if (!s || s.length > 18) return null;

  const leadNum = /^0?([1-9])\s*[-_·.]?\s*(表层|浅层|外层|表设定|公开(?:层|设定)?|初识|初期|中层|进阶|熟识|中期|过渡层?|底层|深层|核心(?:层)?|里层|终层|里设定|隐藏(?:层|设定)?|后期|阶段|层|幕|篇|档)$/.exec(s);
  if (leadNum) {
    return { stageLabel: s, stageOrder: Number(leadNum[1]), explicitGate: null };
  }

  const cnPhase = /^第?([一二三四五六七八九1-9])(?:阶段|层|期|幕)$/.exec(s) ||
    /^(?:阶段|层级?|tier|stage|phase|lv\.?)\s*0?([一二三四五六七八九1-9])$/i.exec(s);
  if (cnPhase) {
    const tok = cnPhase[1];
    const num = CN_STAGE_DIGITS[tok] || Number(tok);
    if (num >= 1) return { stageLabel: s, stageOrder: num, explicitGate: null };
  }

  if (/^(?:表层|浅层|外层|表设定|公开层|公开设定|初识)$/.test(s)) {
    return { stageLabel: s, stageOrder: 1, explicitGate: null };
  }
  if (/^(?:中层|进阶|熟识|过渡层)$/.test(s)) {
    return { stageLabel: s, stageOrder: 2, explicitGate: null };
  }
  if (/^(?:底层|深层|核心层|里层|终层|里设定|隐藏层|隐藏设定)$/.test(s)) {
    return { stageLabel: s, stageOrder: 3, explicitGate: null };
  }

  const favGate = /^好感(?:度)?\s*(?:>=|>|≥|=)?\s*(\d+)\+?$/.exec(s);
  if (favGate) {
    const gate = Number(favGate[1]);
    return { stageLabel: s, stageOrder: 100 + gate, explicitGate: gate };
  }

  return null;
}

function splitTrailingStageFromDisplay(displayStr) {
  const s = String(displayStr || '').trim();
  if (!s) return { cleanDisplay: '', stage: null };
  // 括号后缀：`沈知夏（01表层）`
  const paren = /^(.+?)\s*[（(]([^）)\n]{2,16})[）)]$/.exec(s);
  if (paren) {
    const st = parseStageToken(paren[2]);
    if (st && paren[1].trim()) return { cleanDisplay: paren[1].trim(), stage: st };
  }
  // 连字符/中点后缀：`沈知夏 - 01表层` / `沈知夏·02中层`
  const dash = /^(.+?)\s*(?:-\s+|—\s*|·)\s*([^\s｜|:：]{2,16})$/.exec(s);
  if (dash) {
    const st = parseStageToken(dash[2]);
    if (st && dash[1].trim()) return { cleanDisplay: dash[1].trim(), stage: st };
  }
  return { cleanDisplay: s, stage: null };
}

function normalizeSingleLineTitle(rawTitle) {
  return String(rawTitle || '')
    .replace(/([A-Za-z0-9])\s*[\r\n]+\s*([A-Za-z0-9])/g, '$1 $2')
    .replace(/\s*[\r\n\t]+\s*/g, '')
    .trim();
}

function parseEntryTitleInternal(rawTitle) {
  const fullName = normalizeSingleLineTitle(rawTitle);
  if (!fullName) return { fullName: '', category: '', display: '', stage: null };

  // 1. 竖线分隔：兼容两段式 `CL-01｜茶棘` 与三段式分层标题 `角色档｜沈知夏｜01表层`
  if (/[｜|]/.test(fullName)) {
    const parts = fullName.split(/\s*[｜|]\s*/).map(s => s.trim()).filter(Boolean);
    if (parts.length >= 3) {
      const tailStage = parseStageToken(parts[parts.length - 1]);
      if (tailStage) {
        return {
          fullName,
          category: parts[0],
          display: parts.slice(1, -1).join('｜'),
          stage: tailStage,
        };
      }
      return {
        fullName,
        category: parts[0],
        display: parts.slice(1).join('｜'),
        stage: null,
      };
    }
    if (parts.length === 2) {
      const [p0, p1] = parts;
      const tailStage = parseStageToken(p1);
      const p0IsCat = CATEGORY_WORDS.has(p0) || /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(p0) || /(?:档|档案|设定|词条)$/.test(p0);
      if (tailStage && !p0IsCat) {
        return { fullName, category: '', display: p0, stage: tailStage };
      }
      const sub = splitTrailingStageFromDisplay(p1);
      return { fullName, category: p0, display: sub.cleanDisplay, stage: sub.stage };
    }
  }

  // 2. 方括号/书名号前缀：`[人物] 爱丽丝`、`【势力】拂晓`
  const bracketMatch = /^(?:\[([^\]]{1,16})\]|【([^】]{1,16})】)\s*(.+)$/.exec(fullName);
  if (bracketMatch) {
    const cat = (bracketMatch[1] || bracketMatch[2] || '').trim();
    const rest = bracketMatch[3].trim();
    if (rest) {
      const sub = splitTrailingStageFromDisplay(rest);
      return { fullName, category: cat, display: sub.cleanDisplay, stage: sub.stage };
    }
  }

  // 3. 分类词 + 冒号/短横线：`人物：爱丽丝`、`CHR-02: 薇尔莉特`
  const colonMatch = /^([^\s:：\-—]{1,14})\s*(?:[:：]|-\s+|—\s*)\s*(.+)$/.exec(fullName);
  if (colonMatch) {
    const prefix = colonMatch[1].trim();
    const rest = colonMatch[2].trim();
    const isCodePrefix = /^[A-Za-z]{1,6}[-_]?\d{1,4}$/.test(prefix);
    if (rest && (CATEGORY_WORDS.has(prefix) || isCodePrefix || /(?:角色档|人物档)$/.test(prefix))) {
      const sub = splitTrailingStageFromDisplay(rest);
      return { fullName, category: prefix, display: sub.cleanDisplay, stage: sub.stage };
    }
  }

  const sub = splitTrailingStageFromDisplay(fullName);
  return { fullName, category: '', display: sub.cleanDisplay, stage: sub.stage };
}

/**
 * 智能拆解世界书条目标题中的分类/编号前缀（保持既有三字段返回结构兼容）
 */
export function parseEntryTitle(rawTitle) {
  const { fullName, category, display } = parseEntryTitleInternal(rawTitle);
  return { fullName, category, display };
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

  const head260 = rawBody.slice(0, 260);
  if (/<(?:AI输出核心规范|顶部状态栏输出规范|[^>\n]{0,24}状态栏输出规范|正文开始前自检)/i.test(head260) ||
      /【MVU更新规则】/i.test(head260) ||
      (/<UpdateVariable>/i.test(rawBody) && /<JSONPatch>/i.test(rawBody))) {
    return { autoMuted: true, reason: '状态栏或系统规则条目' };
  }

  // 若正文是 JSON，区分“纯状态数值初始化表”与“JSON 格式人物/世界观设定”
  const parsedJson = tryParseWholeJson(rawBody);
  if (parsedJson) {
    if (!hasDescriptiveProseInJson(parsedJson)) {
      return { autoMuted: true, reason: '状态变量初始化数据' };
    }
    return { autoMuted: false, reason: '' };
  }

  // 剥离 ST-Prompt-Template 头部指令（如 @@preprocessing）、EJS 脚本、HTML 注释和围栏代码块后，看是否还有自然语言正文
  const stripped = rawBody
    .replace(/^\s*@@[a-z_][^\n]*$/gim, '')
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

  const { fullName, category, display, stage } = parseEntryTitleInternal(rawTitle);
  const id = `${bookName}::${uid}`;

  return {
    id,
    uid,
    bookName: String(bookName || '当前世界书'),
    fullName: fullName || rawTitle,
    category,
    display: display || rawTitle,
    stageLabel: stage ? stage.stageLabel : '',
    stageOrder: stage ? stage.stageOrder : 0,
    explicitGate: stage ? stage.explicitGate : null,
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
 * 安全扫描世界书中的 `[InitVar]` 初始变量与 EJS `getwi(...)` 按需检索控制器（零 eval）：
 * - 自动识别被启用控制器引用的休眠分层角色档（免去手动开启“收录停用条目”）；
 * - 自动提取控制器扫描表中的角色专属别名、默认好感度与分层解锁阈值。
 */
export function inspectWorldbookRouting(normalizedEntries) {
  const routing = {
    hasGetwiController: false,
    initStatData: null,
    routedExactTitles: new Set(),
    routedPrefixes: new Set(),
    rosterNames: new Set(),
    controllerAliases: new Map(), // charName -> string[]
    defaultAffectionMap: new Map(), // charName -> number
    affectionGatesMap: new Map(), // charName -> number[]
  };

  for (const item of normalizedEntries || []) {
    if (!item) continue;
    if (!routing.initStatData && /(?:initvar|initialvariables|初始变量|变量初始化)/i.test(item.fullName)) {
      const parsed = tryParseWholeJson(item.content);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        routing.initStatData = parsed;
      }
    }

    if (!item.enabled || !/\bgetwi\s*\(/.test(item.content)) continue;
    routing.hasGetwiController = true;
    const script = String(item.content || '');

    // 1) 字面量 getwi('条目标题')
    for (const m of script.matchAll(/\bgetwi\s*\(\s*(['"`])([^'"`\n]{1,80})\1\s*\)/g)) {
      const t = m[2].trim();
      if (t) routing.routedExactTitles.add(t);
    }

    // 2) 动态拼接前缀，如 `'角色档｜' + _who + '｜' + _层后缀[_li]`
    for (const m of script.matchAll(/(['"])([^'"\n]{1,20}?[｜|:：\-])\1\s*\+/g)) {
      const pfx = m[2].trim();
      if (pfx) routing.routedPrefixes.add(pfx);
    }

    // 3) 角色扫描别名表：`['沈知夏', ['知夏', '养姐', ...]]`
    for (const m of script.matchAll(/\[\s*(['"])([^'"\n]{1,40})\1\s*,\s*\[([\s\S]*?)\]\s*\]/g)) {
      const owner = m[2].trim();
      if (!owner) continue;
      routing.rosterNames.add(owner);
      const list = routing.controllerAliases.get(owner) || [];
      for (const am of m[3].matchAll(/(['"])([^'"\n]{1,36})\1/g)) {
        const al = am[2].trim();
        if (al && al !== owner && !list.includes(al)) list.push(al);
      }
      routing.controllerAliases.set(owner, list);
    }

    // 4) 标准名录字符串数组：`var _标准名录 = ['沈知夏', '谢知微', ...]`
    for (const m of script.matchAll(/(?:名录|角色表|人物表|roster|characters)\w*\s*=\s*\[([^\]]+)\]/gi)) {
      for (const nm of m[1].matchAll(/(['"])([^'"\n]{1,40})\1/g)) {
        const name = nm[2].trim();
        if (name && !parseStageToken(name)) routing.rosterNames.add(name);
      }
    }

    // 5) 默认好感映射：`var _默认好感 = { '沈知夏': 78, 'Alice Margatroid': 65, ... }`
    for (const m of script.matchAll(/(?:默认好感|初始好感|defaultFav|initialFav|initFav)\w*\s*=\s*\{([\s\S]*?)\}/gi)) {
      for (const kv of m[1].matchAll(/(?:(['"])([^'"\n]{1,40})\1|([^\s'":,{}]+))\s*:\s*(-?\d+(?:\.\d+)?)/g)) {
        const name = (kv[2] ?? kv[3] ?? '').trim();
        const num = Number(kv[4]);
        if (name && Number.isFinite(num)) routing.defaultAffectionMap.set(name, num);
      }
    }

    // 6) 好感分层阈值映射：`var _好感阈值 = { '沈知夏': [70, 88], 'Alice Margatroid': [60, 85], ... }`
    for (const m of script.matchAll(/(?:好感阈值|解锁阈值|好感门槛|阈值|thresholds?|gates?)\w*\s*=\s*\{([\s\S]*?)\}/gi)) {
      for (const kv of m[1].matchAll(/(?:(['"])([^'"\n]{1,40})\1|([^\s'":,{}]+))\s*:\s*\[([^\]]+)\]/g)) {
        const name = (kv[2] ?? kv[3] ?? '').trim();
        const nums = [...kv[4].matchAll(/-?\d+(?:\.\d+)?/g)].map(x => Number(x[0])).filter(Number.isFinite);
        if (name && nums.length) routing.affectionGatesMap.set(name, nums);
      }
    }
  }

  return routing;
}

function isRoutedDormantEntry(item, routing) {
  if (!item || item.enabled || !routing || !routing.hasGetwiController) return false;
  if (routing.routedExactTitles.has(item.fullName) || routing.routedExactTitles.has(item.display)) {
    return true;
  }
  if (item.stageOrder > 0) {
    if (routing.rosterNames.has(item.display)) return true;
    for (const pfx of routing.routedPrefixes) {
      if (item.fullName.startsWith(pfx)) return true;
    }
  }
  return false;
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 从单个变量盒（MVU 返回对象、TavernHelper 变量盒或楼层 variables 项）提取非空 `stat_data` / `statData`
 * 过滤 `{}` 空占位壳，防止新发送楼层上的空变量壳遮蔽上一层真实好感度与状态数据
 */
export function extractNonEmptyStatData(box) {
  if (!box || typeof box !== 'object' || Array.isArray(box)) return null;
  const cand = (box.stat_data && typeof box.stat_data === 'object' && !Array.isArray(box.stat_data))
    ? box.stat_data
    : ((box.statData && typeof box.statData === 'object' && !Array.isArray(box.statData)) ? box.statData : null);
  if (!cand || Object.keys(cand).length === 0) return null;
  return cand;
}

/**
 * 从 SillyTavern 原生 `chat` 楼层数组（倒序优先）与 `chatMetadata` 中只读提取最新非空 `stat_data`
 */
export function extractLiveStatDataFromChat(chat, chatMetadata = null) {
  if (Array.isArray(chat)) {
    for (let i = chat.length - 1; i >= 0; i--) {
      const mes = chat[i];
      if (!mes || typeof mes !== 'object') continue;
      const swipeId = Number.isInteger(mes.swipe_id) && mes.swipe_id >= 0 ? mes.swipe_id : 0;
      const vars = mes.variables;
      let hit = null;
      if (Array.isArray(vars)) {
        hit = extractNonEmptyStatData(vars[swipeId]) || extractNonEmptyStatData(vars[0]);
      } else if (vars && typeof vars === 'object') {
        hit = extractNonEmptyStatData(vars[swipeId]) || extractNonEmptyStatData(vars);
      }
      if (!hit && mes.extra) hit = extractNonEmptyStatData(mes.extra.variables);
      if (hit) return hit;
    }
  }
  if (chatMetadata && typeof chatMetadata === 'object') {
    return extractNonEmptyStatData(chatMetadata.variables);
  }
  return null;
}

export function deepMergeStatData(baseObj, liveObj) {
  const isPlain = v => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  if (!isPlain(baseObj) && !isPlain(liveObj)) return {};
  if (!isPlain(baseObj)) return deepMergeStatData({}, liveObj);
  if (!isPlain(liveObj)) return deepMergeStatData({}, baseObj);

  const out = {};
  for (const [k, v] of Object.entries(baseObj)) {
    if (UNSAFE_OBJECT_KEYS.has(k)) continue;
    out[k] = isPlain(v) ? deepMergeStatData({}, v) : (Array.isArray(v) ? v.slice() : v);
  }
  for (const [k, v] of Object.entries(liveObj)) {
    if (UNSAFE_OBJECT_KEYS.has(k) || v === undefined) continue;
    if (isPlain(v) && isPlain(out[k])) {
      out[k] = deepMergeStatData(out[k], v);
    } else if (isPlain(v)) {
      out[k] = deepMergeStatData({}, v);
    } else {
      out[k] = Array.isArray(v) ? v.slice() : v;
    }
  }
  return out;
}

/**
 * 根据当前 MVU `stat_data` 与检索控制器阈值，计算某个分层角色档案组当前解锁的层数
 */
export function resolveStagedGroupState(group, statData = null, routing = null, lockSpoilers = true) {
  const entries = (group && Array.isArray(group.entries)) ? group.entries : [];
  const totalCount = entries.length;
  if (!totalCount) {
    return { affection: null, mindStage: '', gates: [], totalCount: 0, unlockedCount: 0, nextGate: null, unlockedEntries: [], lockedEntries: [] };
  }

  const name = group.title || entries[0].title;
  const sd = (statData && typeof statData === 'object') ? statData : {};
  const charPool = sd.角色 || sd.人物 || sd.NPC || sd.characters || null;
  const charObj = (charPool && typeof charPool === 'object' && Object.prototype.hasOwnProperty.call(charPool, name))
    ? charPool[name]
    : (Object.prototype.hasOwnProperty.call(sd, name) && typeof sd[name] === 'object' ? sd[name] : null);

  const rel = (charObj && typeof charObj === 'object')
    ? (charObj.对玩家关系 || charObj.关系 || charObj.relationship || null)
    : null;

  const rawFavCandidates = [
    rel && rel.好感度,
    rel && rel.好感,
    rel && rel.affection,
    charObj && charObj.好感度,
    charObj && charObj.好感,
    sd.好感度 && typeof sd.好感度 === 'object' ? sd.好感度[name] : undefined,
  ];
  let affection = NaN;
  for (const c of rawFavCandidates) {
    if (c !== undefined && c !== null && c !== '' && Number.isFinite(Number(c))) {
      affection = Number(c);
      break;
    }
  }
  if (!Number.isFinite(affection) && routing && routing.defaultAffectionMap && routing.defaultAffectionMap.has(name)) {
    affection = routing.defaultAffectionMap.get(name);
  }

  const mindStage = String(
    (rel && (rel.心防阶段 ?? rel.关系阶段 ?? rel.阶段)) ??
    (charObj && (charObj.心防阶段 ?? charObj.关系阶段 ?? charObj.阶段)) ??
    ''
  ).trim();

  let gates = (routing && routing.affectionGatesMap && routing.affectionGatesMap.get(name)) || null;
  if (!gates || !gates.length) {
    const explicit = entries.slice(1).map(e => e.explicitGate).filter(Number.isFinite);
    if (explicit.length === totalCount - 1) {
      gates = explicit;
    } else {
      gates = totalCount >= 3 ? [60, 80] : [60];
    }
  }

  if (!lockSpoilers) {
    return {
      affection: Number.isFinite(affection) ? affection : null,
      mindStage,
      gates,
      totalCount,
      unlockedCount: totalCount,
      nextGate: null,
      unlockedEntries: entries.slice(),
      lockedEntries: [],
    };
  }

  let tier = 1;
  if (Number.isFinite(affection)) {
    for (let i = 0; i < gates.length && i < totalCount - 1; i++) {
      if (affection >= gates[i]) tier = i + 2;
    }
  }

  // 兼容特殊剧情态解锁（如重度背叛信念崩毁、坦承并肩、跨界隐藏暗线觉醒）
  if (mindStage === '信念崩毁' || mindStage === '坦承并肩') {
    tier = Math.max(tier, totalCount);
  } else if (mindStage === '暗流松动' && totalCount >= 2) {
    tier = Math.max(tier, 2);
  }
  const hiddenArc = sd.剧情 && typeof sd.剧情 === 'object' ? sd.剧情.隐藏暗线 : null;
  if (hiddenArc && typeof hiddenArc === 'object') {
    const deepContent = String(entries[totalCount - 1]?.content || '');
    if (deepContent.includes('隐藏暗线')) {
      const awaken = String(hiddenArc.觉醒阶段 || '未觉醒');
      if (hiddenArc.必死兜底已触发 === true || (awaken && awaken !== '未觉醒')) {
        tier = Math.max(tier, totalCount);
      }
    }
  }

  const unlockedCount = Math.max(1, Math.min(totalCount, tier));
  const nextGate = unlockedCount < totalCount ? (gates[unlockedCount - 1] ?? null) : null;

  return {
    affection: Number.isFinite(affection) ? affection : null,
    mindStage,
    gates,
    totalCount,
    unlockedCount,
    nextGate,
    unlockedEntries: entries.slice(0, unlockedCount),
    lockedEntries: entries.slice(unlockedCount),
  };
}

/**
 * 根据归一化条目与当前设置构建完整档案库（Roster）和字典树（Trie）
 */
export function buildLoreDatabase(normalizedEntries, settingsInput, cardKey = 'default') {
  const settings = mergeSettings(settingsInput);
  const profile = getCardProfile(settings, cardKey);
  const minLen = settings.minAliasLength;
  const routing = inspectWorldbookRouting(normalizedEntries);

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

    // 1. 按启用状态与蓝绿灯类型筛选是否进入当前列表（被启用 EJS getwi 控制器引用的休眠分层条目自动唤醒）
    const routedDormant = isRoutedDormantEntry(item, routing);
    if (!item.enabled && !settings.includeDisabled && !routedDormant) continue;
    if (item.strategyType === 'constant' && !settings.includeConstant) continue;
    if (item.strategyType !== 'constant' && !settings.includeSelective) continue;

    // 2. 判断智能防呆状态与用户手动覆盖开关（支持按分层角色组统一开关）
    const codeCheck = detectCodeOrSystemEntry(item.fullName, item.display, item.content);
    const titleParts = (settings.splitSlashAliases ? item.display.split(/\s*\/\s*/) : [item.display])
      .map(s => s.trim())
      .filter(Boolean);
    const primaryTitle = titleParts[0] || item.display;
    const tentativeGroupKey = item.stageOrder > 0 ? `stage::${normalizeSubjectToken(primaryTitle)}` : '';
    const override = profile.entryOverrides[item.id] ||
      (tentativeGroupKey ? profile.entryOverrides[tentativeGroupKey] : null) ||
      null; // 'on' | 'off' | null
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

    // 3. 收集候选关键词（标题、/ 拆分、世界书触发词、EJS 控制器扫描表别名、单卡自定义额外别名）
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

    if (settings.useEntryKeys || settings.useEntryTitle) {
      const ctrlAliases = routing.controllerAliases.get(primaryTitle) || routing.controllerAliases.get(item.display) || [];
      for (const ca of ctrlAliases) {
        if (isValidKeyword(ca, minLen, excludedWords)) candidateAliases.add(ca);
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

    // 日语/译名汉字间带空格的标题或触发词自动衍生无空格写法（如 "桐生 泽" -> "桐生泽"）
    for (const existing of [...candidateAliases]) {
      if (/^[\u4e00-\u9fff]{1,5}(?:\s+[\u4e00-\u9fff]{1,5})+$/.test(existing)) {
        const compact = existing.replace(/\s+/g, '');
        if (isValidKeyword(compact, minLen, excludedWords)) candidateAliases.add(compact);
      }
    }

    const record = {
      ...item,
      routedDormant,
      stageGroupKey: '',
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

  // 3b. 归并同名多层级/多好感阶段条目（如 `角色档｜沈知夏｜01表层/02中层/03底层`）
  const rawBuckets = new Map();
  for (const record of entries) {
    if (record.stageOrder > 0 && !record.autoMuted) {
      const gKey = `stage::${normalizeSubjectToken(record.title)}`;
      if (!rawBuckets.has(gKey)) rawBuckets.set(gKey, []);
      rawBuckets.get(gKey).push(record);
    }
  }
  const stageGroups = new Map();
  for (const [gKey, list] of rawBuckets) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.stageOrder - b.stageOrder) || (a.order - b.order));
    for (const rec of list) rec.stageGroupKey = gKey;
    stageGroups.set(gKey, {
      key: gKey,
      title: list[0].title,
      category: list[0].category || '',
      bookName: list[0].bookName,
      entryIds: list.map(r => r.id),
      entries: list,
    });
  }

  // 4. 西幻/译名中间点首段简称（如“克莱恩·莫雷蒂” -> “克莱恩”）与空触发词冒号主词（如“法奥斯学院：世界总纲” -> “法奥斯学院”）
  if (settings.useEntryTitle) {
    for (const record of entries) {
      if (!record.linkActive) continue;
      if (settings.deriveDotPrefixAlias) {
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
      if ((!record.keys || !record.keys.length) && !record.stageOrder) {
        const colonIdx = record.title.search(/[:：]/);
        if (colonIdx >= 2 && colonIdx <= 12) {
          const head = trimQuotes(record.title.slice(0, colonIdx).trim());
          if (head && !CATEGORY_WORDS.has(head) && isValidKeyword(head, minLen, excludedWords) &&
              !record.aliases.includes(head) && !record.derivedAliases.includes(head)) {
            record.derivedAliases.push(head);
          }
        }
      }
    }
  }

  // 4b. 合集条目正文内嵌子角色 / 子战队 / 子地点自动提词（一级小标题/name 字段优先于二级列表项，避免跨条目重复撞名）
  if (settings.extractSubEntriesFromBody !== false) {
    const primarySubClaimed = new Set();
    const extractedPerEntry = [];
    for (const record of entries) {
      if (!record.linkActive || record.autoMuted || record.stageOrder > 0 || record.uid === '__char_desc__') continue;
      if (/^(?:user|玩家|\{\{user\}\})/i.test(record.fullName) || /^<\s*\{\{user\}\}身份认知\s*>/i.test(record.content.trim())) {
        continue;
      }
      const { primary, secondary } = extractCompositeSubAliases(record, minLen, excludedWords);
      for (const sw of primary) {
        if (!directAliases.has(sw)) primarySubClaimed.add(sw);
      }
      extractedPerEntry.push({ record, primary, secondary });
    }
    for (const { record, primary, secondary } of extractedPerEntry) {
      for (const sw of primary) {
        if (record.aliases.includes(sw) || record.derivedAliases.includes(sw) || directAliases.has(sw)) continue;
        record.derivedAliases.push(sw);
      }
      for (const sw of secondary) {
        if (record.aliases.includes(sw) || record.derivedAliases.includes(sw) || directAliases.has(sw) || primarySubClaimed.has(sw)) continue;
        record.derivedAliases.push(sw);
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
    stageGroups,
    routing,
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
  return parts
    .map((p, idx, arr) => (idx < arr.length - 1 ? p.replace(/[。；;]+$/u, '') : p))
    .join('；');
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

function readStatPath(statData, rawPath, fallbackVal = undefined) {
  if (!statData || typeof statData !== 'object') return fallbackVal;
  let cleanPath = String(rawPath || '').trim();
  if (cleanPath.startsWith('stat_data.')) cleanPath = cleanPath.slice('stat_data.'.length);
  if (!cleanPath) return fallbackVal;

  let cur = statData;
  for (const seg of cleanPath.split('.')) {
    if (!seg || UNSAFE_OBJECT_KEYS.has(seg)) return fallbackVal;
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, seg)) {
      return fallbackVal;
    }
    cur = cur[seg];
  }
  return (cur === undefined || cur === null || cur === '') ? fallbackVal : cur;
}

function stripOuterParens(expr) {
  let s = String(expr || '').trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let inQuote = '';
    let wrapsAll = true;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inQuote) {
        if (ch === '\\') { i++; continue; }
        if (ch === inQuote) inQuote = '';
        continue;
      }
      if (ch === '"' || ch === "'") { inQuote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          wrapsAll = false;
          break;
        }
      }
    }
    if (!wrapsAll || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevelByToken(expr, token) {
  const s = String(expr || '');
  const out = [];
  let depth = 0;
  let inQuote = '';
  let last = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === '(' || ch === '[') { depth++; continue; }
    if (ch === ')' || ch === ']') { if (depth > 0) depth--; continue; }
    if (depth === 0 && s.startsWith(token, i)) {
      out.push(s.slice(last, i));
      i += token.length - 1;
      last = i + 1;
    }
  }
  out.push(s.slice(last));
  return out;
}

function findTopLevelComparison(expr) {
  const s = String(expr || '');
  const ops = ['===', '!==', '>=', '<=', '==', '!=', '>', '<'];
  let depth = 0;
  let inQuote = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === '(' || ch === '[') { depth++; continue; }
    if (ch === ')' || ch === ']') { if (depth > 0) depth--; continue; }
    if (depth === 0) {
      for (const op of ops) {
        if (s.startsWith(op, i)) {
          // 避免把 => 误判成 >= 或 >
          if (op === '>' && i > 0 && s[i - 1] === '=') continue;
          return { op, lhs: s.slice(0, i).trim(), rhs: s.slice(i + op.length).trim() };
        }
      }
    }
  }
  return null;
}

function splitTopLevelTernary(expr) {
  const s = String(expr || '');
  let depth = 0;
  let inQuote = '';
  let qIdx = -1;
  let ternaryNest = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { inQuote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue; }
    if (ch === ')' || ch === ']' || ch === '}') { if (depth > 0) depth--; continue; }
    if (depth !== 0) continue;
    if (ch === '?') {
      if (s[i + 1] === '.' || s[i + 1] === '?' || s[i - 1] === '?') continue;
      if (qIdx === -1) qIdx = i;
      else ternaryNest++;
    } else if (ch === ':' && qIdx !== -1) {
      if (ternaryNest > 0) {
        ternaryNest--;
      } else {
        return {
          cond: s.slice(0, qIdx).trim(),
          whenTrue: s.slice(qIdx + 1, i).trim(),
          whenFalse: s.slice(i + 1).trim(),
        };
      }
    }
  }
  return null;
}

function evalSafeValueExpr(rawExpr, env, statData) {
  const s = stripOuterParens(rawExpr);
  if (!s) return undefined;

  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    let closedEarly = false;
    const q = s[0];
    for (let i = 1; i < s.length - 1; i++) {
      if (s[i] === '\\') { i++; continue; }
      if (s[i] === q) { closedEarly = true; break; }
    }
    if (!closedEarly) {
      return s.slice(1, -1).replace(/\\(['"\\])/g, '$1');
    }
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  if (s === 'undefined') return undefined;
  if (s === 'NaN') return NaN;
  if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);

  const tern = splitTopLevelTernary(s);
  if (tern) {
    return evalSafeBoolExpr(tern.cond, env, statData)
      ? evalSafeValueExpr(tern.whenTrue, env, statData)
      : evalSafeValueExpr(tern.whenFalse, env, statData);
  }

  const orParts = splitTopLevelByToken(s, '||');
  if (orParts.length > 1) {
    let val = undefined;
    for (let i = 0; i < orParts.length; i++) {
      val = evalSafeValueExpr(orParts[i], env, statData);
      if (val) return val;
    }
    return val;
  }

  const nullishParts = splitTopLevelByToken(s, '??');
  if (nullishParts.length > 1) {
    let val = undefined;
    for (let i = 0; i < nullishParts.length; i++) {
      val = evalSafeValueExpr(nullishParts[i], env, statData);
      if (val !== undefined && val !== null) return val;
    }
    return val;
  }

  const andParts = splitTopLevelByToken(s, '&&');
  if (andParts.length > 1) {
    let val = undefined;
    for (let i = 0; i < andParts.length; i++) {
      val = evalSafeValueExpr(andParts[i], env, statData);
      if (!val) return val;
    }
    return val;
  }

  const cmp = findTopLevelComparison(s);
  if (cmp) {
    const l = evalSafeValueExpr(cmp.lhs, env, statData);
    const r = evalSafeValueExpr(cmp.rhs, env, statData);
    switch (cmp.op) {
      case '===': return l === r;
      case '!==': return l !== r;
      case '==': return l == r; // eslint-disable-line eqeqeq
      case '!=': return l != r; // eslint-disable-line eqeqeq
      case '>=': return Number(l) >= Number(r);
      case '<=': return Number(l) <= Number(r);
      case '>': return Number(l) > Number(r);
      case '<': return Number(l) < Number(r);
      default: return false;
    }
  }

  if (s.startsWith('!')) {
    return !Boolean(evalSafeValueExpr(s.slice(1), env, statData));
  }

  const numPredMatch = /^(Number\.isFinite|isFinite|Number\.isNaN|isNaN)\(([\s\S]+)\)$/.exec(s);
  if (numPredMatch && stripOuterParens(s.slice(numPredMatch[1].length)) !== s.slice(numPredMatch[1].length)) {
    const inner = evalSafeValueExpr(numPredMatch[2], env, statData);
    return numPredMatch[1].endsWith('isNaN')
      ? (numPredMatch[1].startsWith('Number.') ? Number.isNaN(inner) : isNaN(inner))
      : (numPredMatch[1].startsWith('Number.') ? Number.isFinite(inner) : isFinite(inner));
  }

  const castMatch = /^(String|Number|Boolean)\(([\s\S]+)\)$/.exec(s);
  if (castMatch && stripOuterParens(s.slice(castMatch[1].length)) !== s.slice(castMatch[1].length)) {
    const inner = evalSafeValueExpr(castMatch[2], env, statData);
    if (castMatch[1] === 'String') return String(inner ?? '');
    if (castMatch[1] === 'Number') return Number(inner);
    return Boolean(inner);
  }

  const gvMatch = /^([A-Za-z_$][\w$]*)\(\s*(['"])([^'"\n]+)\2\s*(?:,\s*([\s\S]+))?\)$/.exec(s);
  if (gvMatch && (gvMatch[1] === 'getvar' || /gv$/i.test(gvMatch[1]))) {
    const fallback = gvMatch[4] !== undefined ? evalSafeValueExpr(gvMatch[4], env, statData) : undefined;
    return readStatPath(statData, gvMatch[3], fallback);
  }

  if (/^[A-Za-z_$\u4e00-\u9fff][\w$\u4e00-\u9fff]*$/.test(s)) {
    return env.has(s) ? env.get(s) : undefined;
  }

  return undefined;
}

function evalSafeBoolExpr(rawExpr, env, statData) {
  return Boolean(evalSafeValueExpr(rawExpr, env, statData));
}

function stripJsFunctionBlocks(code) {
  let src = String(code || '');
  const re = /\bfunction\s*[A-Za-z_$0-9]*\s*\([^)]*\)\s*\{/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const braceStart = m.index + m[0].length - 1;
    let depth = 0;
    let inQuote = '';
    let endIdx = -1;
    for (let i = braceStart; i < src.length; i++) {
      const ch = src[i];
      if (inQuote) {
        if (ch === '\\') { i++; continue; }
        if (ch === inQuote) inQuote = '';
        continue;
      }
      if (ch === '"' || ch === "'") { inQuote = ch; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { endIdx = i; break; }
      }
    }
    if (endIdx === -1) break;
    src = src.slice(0, m.index) + '0' + src.slice(endIdx + 1);
    re.lastIndex = m.index + 1;
  }
  return src;
}

function readBalancedGroup(src, openIdx, openCh = '(', closeCh = ')') {
  if (src[openIdx] !== openCh) return null;
  let depth = 0;
  let inQuote = '';
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inQuote = ch; continue; }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return { content: src.slice(openIdx + 1, i), nextIdx: i + 1 };
      }
    }
  }
  return null;
}

function readNextSafeStmt(src, startIdx) {
  let depth = 0;
  let inQuote = '';
  for (let i = startIdx; i < src.length; i++) {
    const ch = src[i];
    if (inQuote) {
      if (ch === '\\') { i++; continue; }
      if (ch === inQuote) inQuote = '';
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inQuote = ch; continue; }
    if (ch === '(' || ch === '[') { depth++; continue; }
    if (ch === ')' || ch === ']') { if (depth > 0) depth--; continue; }
    if (depth !== 0) continue;
    if (ch === ';') {
      return { stmt: src.slice(startIdx, i).trim(), nextIdx: i + 1 };
    }
    if (ch === '}' || ch === '{') {
      return { stmt: src.slice(startIdx, i).trim(), nextIdx: i };
    }
    if (ch === '\n') {
      const rest = src.slice(i + 1).trimStart();
      if (rest && !/^(?:\|\||&&|\?\?|[?:.+\-*/%=<>!])/.test(rest)) {
        const prev = src.slice(startIdx, i).trimEnd();
        if (prev && !/(?:\|\||&&|\?\?|[?:=,+])$/.test(prev)) {
          return { stmt: prev.trim(), nextIdx: i + 1 };
        }
      }
    }
  }
  return { stmt: src.slice(startIdx).trim(), nextIdx: src.length };
}

function execSafeAssignStmt(rawStmt, env, statData) {
  const stmt = String(rawStmt || '').trim();
  if (!stmt || stmt.includes('typeof getvar')) return;
  const declMatch = /^(?:(var|let|const)\s+)?([\s\S]+)$/.exec(stmt);
  if (!declMatch) return;
  const parts = declMatch[1] ? splitTopLevelByToken(declMatch[2], ',') : [declMatch[2]];
  for (const part of parts) {
    const assign = /^([A-Za-z_$\u4e00-\u9fff][\w$\u4e00-\u9fff]*)\s*=\s*([\s\S]+)$/.exec(part.trim());
    if (assign) {
      env.set(assign[1], evalSafeValueExpr(assign[2], env, statData));
    }
  }
}

function runSafeEjsScriptlet(rawCode, stack, env, statData) {
  const withoutComments = String(rawCode || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  const code = stripJsFunctionBlocks(withoutComments);
  const isActive = () => (stack.length === 0 ? true : stack[stack.length - 1].active);
  let sawSpanningControl = false;

  let pos = 0;
  const skipWs = () => {
    while (pos < code.length && /[\s;]/.test(code[pos])) pos++;
  };

  while (pos < code.length) {
    skipWs();
    if (pos >= code.length) break;

    if (code[pos] === '}') {
      pos++;
      while (pos < code.length && /\s/.test(code[pos])) pos++;
      const elseMatch = /^else\b/.exec(code.slice(pos));
      if (elseMatch) {
        pos += elseMatch[0].length;
        while (pos < code.length && /\s/.test(code[pos])) pos++;
        const elseIfMatch = /^if\b/.exec(code.slice(pos));
        if (elseIfMatch) {
          pos += elseIfMatch[0].length;
          while (pos < code.length && /\s/.test(code[pos])) pos++;
          const grp = readBalancedGroup(code, pos, '(', ')');
          if (!grp) break;
          pos = grp.nextIdx;
          while (pos < code.length && /\s/.test(code[pos])) pos++;
          if (code[pos] === '{') pos++;
          if (stack.length) {
            const top = stack[stack.length - 1];
            if (top.spanned) sawSpanningControl = true;
            if (!top.parentActive || top.branchTaken) {
              top.active = false;
            } else {
              const ok = evalSafeBoolExpr(grp.content, env, statData);
              top.active = ok;
              if (ok) top.branchTaken = true;
            }
          }
        } else {
          if (code[pos] === '{') pos++;
          if (stack.length) {
            const top = stack[stack.length - 1];
            if (top.spanned) sawSpanningControl = true;
            top.active = top.parentActive && !top.branchTaken;
            top.branchTaken = true;
          }
        }
      } else if (stack.length) {
        const popped = stack.pop();
        if (popped.spanned) sawSpanningControl = true;
      }
      continue;
    }

    const ifHead = /^if\b/.exec(code.slice(pos));
    if (ifHead) {
      let nextPos = pos + ifHead[0].length;
      while (nextPos < code.length && /\s/.test(code[nextPos])) nextPos++;
      if (code[nextPos] === '(') {
        const grp = readBalancedGroup(code, nextPos, '(', ')');
        if (grp) {
          pos = grp.nextIdx;
          while (pos < code.length && /\s/.test(code[pos])) pos++;
          if (code[pos] === '{') {
            pos++;
            const pActive = isActive();
            const ok = pActive ? evalSafeBoolExpr(grp.content, env, statData) : false;
            stack.push({ parentActive: pActive, branchTaken: ok, active: pActive && ok, spanned: false });
            continue;
          }
          const single = readNextSafeStmt(code, pos);
          pos = single.nextIdx;
          if (isActive() && evalSafeBoolExpr(grp.content, env, statData)) {
            execSafeAssignStmt(single.stmt, env, statData);
          }
          continue;
        }
      }
    }

    if (code[pos] === '{') {
      pos++;
      const pActive = isActive();
      stack.push({ parentActive: pActive, branchTaken: pActive, active: pActive, spanned: false });
      continue;
    }

    const step = readNextSafeStmt(code, pos);
    if (step.nextIdx <= pos) {
      pos++;
      continue;
    }
    pos = step.nextIdx;
    if (isActive() && step.stmt) {
      execSafeAssignStmt(step.stmt, env, statData);
    }
  }

  for (const frame of stack) {
    frame.spanned = true;
    sawSpanningControl = true;
  }
  return sawSpanningControl;
}

/**
 * 零 eval 安全裁剪 EJS `<% if (...) { %> ... <% } else { %> ... <% } %>` 剧情分支（支持同标签赋值+if、|| 默认值与 <%= 变量输出 %>），防止同时倾倒互斥结局与隐藏底牌
 */
export function resolveEjsTemplate(rawText, statData = null, lockSpoilers = true) {
  const src = String(rawText || '');
  if (!src.includes('<%')) {
    return { text: src, hasEjsConditional: false };
  }

  const env = new Map();
  const stack = [];
  const isActive = () => (stack.length === 0 ? true : stack[stack.length - 1].active);
  const out = [];
  let hasEjsConditional = false;

  const tagRe = /<%([-_=])?([\s\S]*?)%>/g;
  let last = 0;
  let m;
  while ((m = tagRe.exec(src)) !== null) {
    if (m.index > last && (!lockSpoilers || isActive())) {
      out.push(src.slice(last, m.index));
    }
    const prefix = m[1] || '';
    const code = m[2].replace(/(?:^|[\s{};])[-_]$/, s0 => s0.slice(0, -1)).trim();
    const isOutputTag = prefix === '=' || (prefix === '-' && !/^(?:if\b|\}|(?:var|let|const)\b)/.test(code));

    if (isOutputTag) {
      if (lockSpoilers && isActive() && code) {
        const val = evalSafeValueExpr(code, env, statData);
        if (typeof val === 'string' || typeof val === 'number') {
          out.push(String(val));
        }
      }
    } else if (code) {
      const spanned = runSafeEjsScriptlet(code, stack, env, statData);
      if (spanned) hasEjsConditional = true;
    }

    last = m.index + m[0].length;
  }

  if (last < src.length && (!lockSpoilers || isActive())) {
    out.push(src.slice(last));
  }

  return {
    text: out.join(''),
    hasEjsConditional,
  };
}

const YAML_SECTION_LABELS = Object.freeze({
  basic_info: '基本档案',
  family_background: '家庭背景',
  family_assets_and_status: '家族资产与地位',
  real_estate_and_residences: '私宅与产业',
  industry_influence: '行业影响力',
  family_atmosphere: '家庭氛围',
  upbringing_logic: '成长环境',
  family_members: '家族成员',
  family_story_hooks: '家族剧情线索',
  active_girlfriends: '往来女友档案',
  work_npcs: '职场与业内人物',
  city_districts: '城市与街区分布',
  shops_and_landmarks: '地标与店铺',
  sawa_hangouts_and_activities: '日常动线与活动',
  location_story_rules: '区域叙事规则',
  dynamic_staff_protocol: '动态人员规则',
  career_overview: '事业概况',
  modeling_and_fashion_work: '时尚与模特工作',
  main_battleground: '核心阵地',
  professional_ability: '专业能力',
  studio_behavior_details: '片场作风',
  acting_and_film_set: '影视与剧组表现',
  repertoire_and_style: '戏路与风格',
  the_acting_paradox: '演技反差',
  on_set_tyranny: '片场做派',
  entourage_and_staff: '随行团队',
  personal_assistants: '贴身助理日常',
  fandom_and_public_relations: '粉丝与舆论生态',
  public_persona: '公众营业形象',
  black_material_immunity: '黑料免疫机制',
  work_and_girlfriends_overlap: '工作与私生活交集',
  backstage_habits: '后台习惯',
  hidden_inner_traits: '深层隐秘特质',
  death_illiteracy: '生死认知',
  trigger_conditions: '触发条件',
});

const YAML_FIELD_LABELS = Object.freeze({
  name: '姓名',
  fullname: '全名',
  id: '身份定位',
  age: '年龄',
  gender: '性别',
  sex: '性别',
  nationality: '国籍',
  birthplace: '出生地',
  occupation: '职业',
  role: '职务与定位',
  social_status: '社会地位',
  overview: '概述',
  upbringing_impact: '成长影响',
  origin: '渊源',
  core_vibe: '核心氛围',
  core_rule: '核心准则',
  no_physical_intimacy_rule: '亲密边界',
  positioning: '行业定位',
  agency_status: '事务所地位',
  industry_paradox: '业内反差',
  appearance: '外貌特征',
  personality: '性格特点',
  char_attitude_to_her: '角色对其态度',
  char_attitude_to_him: '角色对其态度',
  her_attitude_to_char: '对方态度',
  his_attitude_to_char: '对方态度',
  story_hooks: '剧情线索',
  brief_intro: '区域简介',
  hard_requirement: '前置条件',
  forbidden_shortcuts: '禁忌捷径',
});

function formatYamlStyleLoreLine(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return rawLine;

  // 街区标题：`· district_title: 1. 港区·南青山与表参道` -> `### 1. 港区·南青山与表参道`
  const dist = /^(?:[-*•·]\s*)?(?:district_title|area_title)\s*:\s*(.+)$/i.exec(trimmed);
  if (dist) {
    return `### ${dist[1].trim()}`;
  }

  // 单独占一行的 YAML 分节键：`active_girlfriends:` / `story_hooks:`
  const secOnly = /^(?:[-*•·]\s*)?([a-z][a-z0-9_]{1,38})\s*:$/.exec(trimmed);
  if (secOnly) {
    const key = secOnly[1].toLowerCase();
    const label = YAML_SECTION_LABELS[key] || YAML_FIELD_LABELS[key] || XML_SECTION_LABELS[key] || JSON_KEY_LABELS[key];
    if (label) {
      const indentLen = rawLine.match(/^\s*/)[0].length;
      return indentLen >= 4 ? `**${label}**：` : `【${label}】`;
    }
  }

  // 键值行：`- name: 白石凛` / `appearance: 酒红短发...`
  const kv = /^(?:[-*•·]\s*)?([a-z][a-z0-9_]{1,38})\s*:\s+(.+)$/.exec(trimmed);
  if (kv) {
    const key = kv[1].toLowerCase();
    const label = YAML_FIELD_LABELS[key] || XML_SECTION_LABELS[key] || JSON_KEY_LABELS[key];
    if (label) {
      return `- **${label}**：${kv[2].trim()}`;
    }
  }

  // 中点列表项：`· 【栖息地】南青山顶层复式公寓` -> `- 【栖息地】南青山顶层复式公寓`
  const midDotBullet = /^·\s+(.+)$/.exec(trimmed);
  if (midDotBullet) {
    return `- ${midDotBullet[1]}`;
  }

  return rawLine;
}

/**
 * 替换基础酒馆宏并按设置清洗世界书正文中的模板/XML标签噪声（支持 JSON/YAML 设定可读化排版与 EJS 条件分支防剧透裁剪）
 */
export function prepareEntryContent(rawContent, options = {}) {
  const user = options.userName || '你';
  const charName = options.charName || '角色';
  const cleanNoise = options.cleanPromptNoise !== false;
  const lockSpoilers = options.lockAffectionSpoilers !== false;

  const macroReplaced = String(rawContent || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\{\{\s*user\s*\}\}/gi, user)
    .replace(/\{\{\s*char\s*\}\}/gi, charName);

  const rawTrimmed = macroReplaced.trim();
  if (!cleanNoise) {
    return { text: rawTrimmed, hasCleanedDiff: false, hasEjsConditional: false, rawText: rawTrimmed };
  }

  const ejsResolved = resolveEjsTemplate(macroReplaced, options.statData || null, lockSpoilers);
  let cleaned = ejsResolved.text
    // 移除 ST-Prompt-Template 顶部预处理指令行（如 @@preprocessing）
    .replace(/^\s*@@[a-z_][^\n]*$/gim, '')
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
        hasEjsConditional: ejsResolved.hasEjsConditional,
      };
    }
  }

  // 处理单独占一行的 XML/伪标签与已知 YAML 英文结构键，将外层空壳剥离、字段标签转为可读中文标题
  let inCodeFence = false;
  const lines = cleaned.split('\n').map(line => {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      return line;
    }
    if (inCodeFence) return line;
    const openOnly = /^<([A-Za-z\u4e00-\u9fff][\w\u4e00-\u9fff.-]{0,30})>$/.exec(trimmed);
    if (openOnly) {
      const tag = openOnly[1];
      const lower = tag.toLowerCase();
      if (XML_WRAPPER_TAGS.has(lower) || lower === 'character_card') return '';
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
    return formatYamlStyleLoreLine(line);
  });

  cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();

  return {
    // 纯脚本/注释清洗为空时，只能由“查看原文”主动恢复。
    text: cleaned,
    rawText: rawTrimmed,
    hasCleanedDiff: cleaned !== rawTrimmed,
    hasEjsConditional: ejsResolved.hasEjsConditional,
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
  '信息', '基本信息', '扮演重点', '扮演要点', '习惯爱好', '称呼习惯', '家庭状况', '其他补充',
  'NSFW补充', 'NSWF补充', 'NSFW设定', '总部位置', '实力排名', '成员简介',
  '国籍', '出生地', '身份定位', '职务与定位', '社会地位', '成长影响', '渊源', '核心氛围',
  '核心准则', '亲密边界', '角色对其态度', '对方态度', '剧情线索', '区域简介', '地标与店铺', '日常动线与活动',
]);

const ATTRIBUTE_FIELD_EN_RE = /^(?:id|age|gender|sex|height|weight|race|nationality|birthplace|occupation|social_status|role|class|title|aliases?|affiliation|appearance|outfit|clothing|personality|weapons?|equipment|abilities|skills|background|history|relationships?|likes|dislikes|weakness|secrets?|quotes?|speech|tone|location|terrain|climate|notes?|trivia|overview|description|profile|story_hooks|brief_intro|shops_and_landmarks|sawa_hangouts_and_activities|char_attitude_to_her|char_attitude_to_him|her_attitude_to_char|his_attitude_to_char|upbringing_impact|core_rule|no_physical_intimacy_rule)$/i;
const NAME_STARTER_LABEL_RE = /^(?:姓名|全名|本名|真名|名字|名称|角色名?|人物名?|代号|称呼|name|fullname)$/i;

const GENERIC_HEADING_NOISE_RE = /(?:总览|概览|简介|速览|背景|设定|规则|规范|协议|协定|安排|流程|说明|须知|注意|事项|补充|总结|目录|列表|清单|关系|构造|布局|体系|格局|秩序|基调|生态|阶段|层级|条件|要求|限制|格式|示例|日常|训练|赛事|全球|区域|由来|融合|时代|现实|边界|结算|风貌|学区|评级|问题|准则|原则|习惯|重点|特点|特征|外貌|性格|经历|能力|装备|台词|人际|认知|自检|思考|权限|视角|文风|状态栏|^第[一二三四五六七八九十百0-9]+[章节部分层楼条项阶段幕篇]|^(?:first|second|third|fourth|fifth|sixth|\d+(?:st|nd|rd|th))\s+floor$)/i;
const ENTITY_LIST_SECTION_RE = /(?:城市|城邦|地点|地区|地标|街区|地图|建筑|景点|店铺|集团|公司|企业|财阀|势力|组织|宗门|门派|家族|战队|公会|成员|人物|角色|人员|选手|名单|名录)/i;
const COMPOSITE_CATALOG_TITLE_RE = /(?:地图|地理|地点|地区|街区|角色|人物|npc|成员|战队|势力|组织|名录|图鉴|合集|女友|家人|工作人员)/i;

function extractEntityNameFromHeading(rawHead) {
  const h = String(rawHead || '').replace(/\*\*|`/g, '').trim();
  if (!h || /[:：。！？!?]$/.test(h) || /\{\{|[<>]/.test(h)) return null;
  const noNum = h.replace(/^\s*\(?[0-9一二三四五六七八九十]+\)?[.、)）]\s*/, '').trim();
  const core = trimQuotes(noNum.replace(/\s*[（(][^）)\n]{1,28}[）)]\s*$/, '').trim());
  if (!core || core.length < 2) return null;
  if (/[\u4e00-\u9fff]/.test(core)) {
    if (core.length > 10) return null;
  } else if (core.length > 18 || /\s/.test(core)) {
    return null;
  }
  if (isAttributeFieldLabel(core) || isNameStarterLabel(core) || GENERIC_HEADING_NOISE_RE.test(core)) {
    return null;
  }
  return core;
}

function extractGlossaryEntityKey(rawKey) {
  const k = String(rawKey || '').replace(/^\*\*|\*\*$/g, '').trim();
  if (!k || k.length < 2 || k.length > 10) return null;
  if (/[“”"'「」『』【】《》（）()×、，,。！？!?\{\}<>]/.test(k)) return null;
  if (/(?:与|及|或|的)/.test(k)) return null;
  if (!/[\u4e00-\u9fff]/.test(k)) return null;
  if (isAttributeFieldLabel(k) || isNameStarterLabel(k) || GENERIC_HEADING_NOISE_RE.test(k)) return null;
  if (/(?:公开|绑定|共建|工程|适配装|装备|缓冲|兜底|位置|排名|补丁|描述|信息素|名称|成员|作用|时间|地点|安排|模式|状态|效果|加成|惩罚|阶段|分支|结局|选项|好感|补充|设定|重点|爱好|状况|能力|技巧)$/.test(k)) {
    return null;
  }
  return k;
}

function extractCompositeSubAliases(item, minLen, excludedWords) {
  const primaryOut = new Set();
  const secondaryOut = new Set();
  if (!item || !item.content || item.stageOrder > 0) return { primary: [], secondary: [] };
  if (/^(?:nsfw|瑟瑟|床戏|肉戏|h设定|r18)$/i.test(item.category || '') || /\bnsfw\b/i.test(item.fullName || '')) {
    return { primary: [], secondary: [] };
  }

  const cleaned = String(item.content)
    .replace(/\r\n?/g, '\n')
    .replace(/<%[\s\S]*?%>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/```[\s\S]*?```/g, '');

  const addCandidateTo = (targetSet, raw) => {
    const base = trimQuotes(String(raw || '').replace(/\*\*|`/g, '').trim());
    if (!base) return;
    if (isValidKeyword(base, minLen, excludedWords)) targetSet.add(base);
    if (/^[\u4e00-\u9fff]{1,5}(?:\s+[\u4e00-\u9fff]{1,5})+$/.test(base)) {
      const compact = base.replace(/\s+/g, '');
      if (isValidKeyword(compact, minLen, excludedWords)) targetSet.add(compact);
    }
  };
  const addPrimary = raw => addCandidateTo(primaryOut, raw);
  const addSecondary = raw => addCandidateTo(secondaryOut, raw);

  const lines = cleaned.split('\n');
  const mdByLevel = new Map();
  const catalogGlossaryHits = [];
  const sectionGlossaryHits = [];
  let currentSectionIsEntityList = false;
  const entryIsCatalog = COMPOSITE_CATALOG_TITLE_RE.test(item.fullName || '') ||
    COMPOSITE_CATALOG_TITLE_RE.test(item.category || '');

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // 1) 显式 name / 姓名 字段（如 YAML `- name: 白石凛`、`name: 高桥 理惠`）
    const nameMatch = /^\s*(?:[-*•·]\s*)?\*{0,2}(?:name|fullname|姓名|全名|本名|角色名|人物名)\*{0,2}\s*[:：]\s*(.+)$/i.exec(rawLine);
    if (nameMatch) {
      let val = nameMatch[1].split(/[；;，,\n]/)[0].trim();
      val = val.replace(/\s*[（(][^）)\n]{1,36}[）)]\s*$/, '').trim();
      if (val && !val.includes('{{') && val.length <= 24 && !GENERIC_HEADING_NOISE_RE.test(val)) {
        addPrimary(val);
      }
      continue;
    }

    // 2) 显式街区/区域标题字段（如 `· district_title: 1. 港区·南青山与表参道`）
    const distMatch = /^\s*(?:[-*•·]\s*)?\*{0,2}(?:district_title|area_title|location_name|place_name|街区名|区域名|地区名)\*{0,2}\s*[:：]\s*(.+)$/i.exec(rawLine);
    if (distMatch) {
      let val = distMatch[1].replace(/^\s*\(?[0-9一二三四五六七八九十]+\)?[.、)）]\s*/, '').trim();
      val = val.replace(/\s*[（(][^）)\n]{1,30}[）)]\s*$/, '').trim();
      if (!val) continue;
      const dotSegs = val.split('·').map(s => s.trim()).filter(Boolean);
      const targetChunk = (dotSegs.length >= 2 && /[区市省县郡州]$/.test(dotSegs[0]))
        ? dotSegs.slice(1).join('·')
        : val;
      for (const sub of targetChunk.split(/\s*[与和\/、&＆]\s*/)) {
        const cleanSub = sub.trim();
        if (!cleanSub || cleanSub.length < 2 || cleanSub.length > 16) continue;
        if (/^(?:大学街区|商业街区|工业区|住宅区|市中心|郊区)$/.test(cleanSub)) continue;
        if (!GENERIC_HEADING_NOISE_RE.test(cleanSub)) {
          addPrimary(cleanSub);
          const corePlace = /^([\u4e00-\u9fff]{2,6})(?:湾岸|海岸|沿岸|周边|一带)$/.exec(cleanSub);
          if (corePlace) addPrimary(corePlace[1]);
        }
      }
      continue;
    }

    // 3) Markdown 分节标题（如 `### 魏月华`、`### FOG战队`、`## 重要城市：`）
    const md = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (md) {
      const lv = md[1].length;
      const headText = md[2].trim();
      currentSectionIsEntityList = ENTITY_LIST_SECTION_RE.test(headText);
      const ent = extractEntityNameFromHeading(headText);
      if (ent) {
        if (!mdByLevel.has(lv)) mdByLevel.set(lv, []);
        mdByLevel.get(lv).push(ent);
      }
      continue;
    }

    // 独立冒号小节头（如 `成员简介：`、`重要地点：`）
    const colHead = /^([^:：。！？\n]{2,20})[:：]$/.exec(trimmed);
    if (colHead) {
      if (ENTITY_LIST_SECTION_RE.test(colHead[1])) {
        currentSectionIsEntityList = true;
      } else if (!isAttributeFieldLabel(colHead[1])) {
        currentSectionIsEntityList = false;
      }
      continue;
    }

    // 4) 词条定义项（如 `- 京港：首都...`、`- 百步街: Opposite...`、`林曜：总教练...`）
    const bulletKv = /^(?:[-*•·]\s+|\d+[.、)]\s+)?(\*\*[^*\n]{2,14}\*\*|[^:：。！？，,\n]{2,12})\s*[:：]\s*(.+)$/.exec(trimmed);
    if (bulletKv) {
      const hasBullet = /^(?:[-*•·]\s+|\d+[.、)]\s+)/.test(trimmed);
      if (!hasBullet && !currentSectionIsEntityList) continue;
      const key = extractGlossaryEntityKey(bulletKv[1]);
      if (key) {
        if (currentSectionIsEntityList) sectionGlossaryHits.push(key);
        else if (entryIsCatalog && hasBullet) catalogGlossaryHits.push(key);
      }
    }
  }

  for (const [, list] of mdByLevel) {
    if (list.length >= 2) {
      list.forEach(addPrimary);
    }
  }
  if (sectionGlossaryHits.length >= 2) {
    sectionGlossaryHits.forEach(addSecondary);
  }
  if (catalogGlossaryHits.length >= 3) {
    catalogGlossaryHits.forEach(addSecondary);
  }

  return {
    primary: [...primaryOut],
    secondary: [...secondaryOut].filter(w => !primaryOut.has(w)),
  };
}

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

  const addCompoundPlaceTokens = seg => {
    for (const piece of String(seg || '').split(/\s*[与和&＆、]\s*/)) {
      const tok = normalizeSubjectToken(piece);
      if (tok && tok.length >= 2) primarySet.add(tok);
      const corePlace = /^([\u4e00-\u9fff]{2,6})(?:湾岸|海岸|沿岸|周边|一带)$/.exec(piece.trim());
      if (corePlace) {
        const cTok = normalizeSubjectToken(corePlace[1]);
        if (cTok) primarySet.add(cTok);
      }
    }
  };

  const coreParts = (core || base).split(/\s*[\/｜|]\s*/).map(s => s.trim()).filter(Boolean);
  for (const part of coreParts) {
    const tok = normalizeSubjectToken(part);
    if (tok) primarySet.add(tok);
    addCompoundPlaceTokens(part);
    if (part.includes('·')) {
      const segs = part.split('·').map(s => s.trim()).filter(Boolean);
      if (segs.length >= 2) {
        if (/^(?:npc|人物|角色|配角|女主|男主|明细|档案)$/i.test(segs[0])) {
          const tail = normalizeSubjectToken(segs[segs.length - 1]);
          if (tail) primarySet.add(tail);
        } else if (/[区市省县郡州]$/.test(segs[0])) {
          addCompoundPlaceTokens(segs.slice(1).join('·'));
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
        const li = /^(\s*)(?:[-*•·]|\d+[.、)])\s+(.+)$/.exec(raw);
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
            const attrCheck = /^\*{0,2}([^*:：\n]{1,22})\*{0,2}\s*[:：]/.exec(rest);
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
            } else {
              // 兼容无前导项目符号的单行角色/词条定义（如 "林曜：总教练，理性冷静..."）
              const plainKv = /^(\*\*[^*\n]{2,14}\*\*|[\u4e00-\u9fffA-Za-z0-9·]{2,12})\s*[:：]\s*(.+)$/.exec(trimmed);
              if (plainKv) {
                const candidate = plainKv[1].trim();
                if (!isAttributeFieldLabel(candidate) && !isNameStarterLabel(candidate) && extractGlossaryEntityKey(candidate)) {
                  const indent = raw.match(/^\s*/)[0].replace(/\t/g, '  ').length;
                  info.listItem = { indent, rest: trimmed, entityHead: candidate, isAttrBullet: false, nameValue: null };
                }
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

  // 策略 E：多组“姓名：XXX / 名称：XXX”连续档案块（兼容 YAML 前置 `- id:` / `- **身份定位**：` 行与 --- 分隔）
  const isPreNameIdLine = idx => {
    if (idx < 0 || idx >= lines.length) return false;
    return /^\s*(?:[-*•·]\s*)?\*{0,2}(?:id|身份定位|编号|头衔|职位)\*{0,2}\s*[:：]/i.test(lines[idx].trim());
  };
  const nameRecords = [];
  for (let i = 0; i < meta.length; i++) {
    if (meta[i].nameRecord && meta[i].nameRecord.nameValue) {
      const startIndex = isPreNameIdLine(i - 1) ? i - 1 : i;
      nameRecords.push({ index: i, startIndex, head: meta[i].nameRecord.nameValue });
    }
  }
  if (nameRecords.length >= 2) {
    for (let r = 0; r < nameRecords.length; r++) {
      const rec = nameRecords[r];
      const m = matchSubjectHeader(rec.head, targetNorms, true);
      if (!m.matched) continue;
      const nextRecStart = r + 1 < nameRecords.length ? nameRecords[r + 1].startIndex : meta.length;
      let end = nextRecStart;
      for (let k = rec.index + 1; k < nextRecStart; k++) {
        if (lineRank(k) <= 8) {
          end = k;
          break;
        }
      }
      const hit = finalizeSlice(rec.startIndex, end, m);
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

  // 1. 标题显式分类前缀（高权重，兼容“角色档”“地点档案”等后缀）
  if (cat) {
    if (/^(?:人物|角色|女主|男主|配角|核心人物|主要人物|重要人物|npc)(?:档|档案|设定|卡|志|录)?$/i.test(cat)) scores.character += 9;
    else if (/^(?:地点|地区|区域|场景|地图|地名|建筑|据点|地理|region)(?:档|档案|设定|志|录)?$/i.test(cat)) scores.geography += 9;
    else if (/^(?:势力|组织|阵营|宗门|家族|门派|国家|城邦|教会|公会|军团)(?:档|档案|设定|志|录)?$/i.test(cat)) scores.faction += 9;
    else if (/^(?:世界观|背景|历史|纪元|法则|体系|事件|传闻)(?:档|档案|设定|志|录)?$/i.test(cat)) scores.world += 9;
    else if (/^(?:种族|怪物|魔物|生物|龙种|灵兽|物品|道具|武器|装备|法宝|奇物|材料|技能|能力|魔法|功法|招式|神通)(?:档|档案|设定|志|录)?$/i.test(cat)) scores.species_item += 9;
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
    combined = points
      .slice(0, 3)
      .map((p, idx, arr) => (idx < arr.length - 1 ? p.replace(/[。；;，,、！？!?]+$/u, '') : p))
      .join('；');
  }

  if (leadSection && !combined.startsWith(leadSection) && !leadSection.includes(entryTitle)) {
    combined = `${leadSection}：${combined}`;
  }

  return clipAtPunctuation(combined, 102);
}

/**
 * 汇总当前数据库中的所有世界观条目，生成分类后的简明版与详细版数据（零 AI、毫秒级，支持按当前好感度合并分层角色防剧透）
 */
export function buildWorldviewSummary(entries, options = {}) {
  const userName = options.userName || '你';
  const charName = options.charName || '角色';
  const statData = options.statData || null;
  const routing = options.routing || null;
  const lockSpoilers = options.lockAffectionSpoilers !== false;
  const stageGroups = options.stageGroups instanceof Map ? options.stageGroups : null;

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
  const seenStageGroups = new Set();

  for (const entry of entries || []) {
    if (!entry) continue;
    // 自动剔除纯代码/初始化条目与显式提示词控制条目
    if (entry.autoMuted || EXTRA_SYSTEM_TITLE_RE.test(entry.fullName) || EXTRA_SYSTEM_TITLE_RE.test(entry.display)) {
      excludedSystemCount++;
      continue;
    }

    // 若属于多层级好感度角色组，合并当前已解锁层级为单张人物卡，避免重复 3 次或剧透未解锁深层设定
    if (entry.stageGroupKey && stageGroups && stageGroups.has(entry.stageGroupKey)) {
      if (seenStageGroups.has(entry.stageGroupKey)) continue;
      seenStageGroups.add(entry.stageGroupKey);

      const group = stageGroups.get(entry.stageGroupKey);
      const tierState = resolveStagedGroupState(group, statData, routing, lockSpoilers);
      const layerBodies = [];
      for (const layerEntry of tierState.unlockedEntries) {
        const prep = prepareEntryContent(layerEntry.content, {
          userName,
          charName,
          cleanPromptNoise: true,
          statData,
          lockAffectionSpoilers: lockSpoilers,
        });
        const cleanedLayer = stripRoleplayMetaLines(prep.text);
        if (cleanedLayer && cleanedLayer.length >= 3) layerBodies.push(cleanedLayer);
      }
      const combinedBody = layerBodies.join('\n\n---\n\n').trim();
      if (!combinedBody) {
        excludedSystemCount++;
        continue;
      }

      const lead = tierState.unlockedEntries[0] || entry;
      const categoryKey = classifyLoreEntry(lead, combinedBody);
      const brief = extractBriefSummary(layerBodies[0] || combinedBody, group.title);
      const keywords = [...new Set([...(lead.parts || []).slice(1), ...(lead.aliases || []), ...(lead.derivedAliases || [])])]
        .filter(w => w && w !== group.title && w !== lead.display)
        .slice(0, 5);

      (buckets.get(categoryKey) || buckets.get('other')).items.push({
        id: lead.id,
        stageGroupKey: group.key,
        title: group.title,
        fullName: group.title,
        bookName: group.bookName,
        originCategory: group.category || '',
        strategyType: lead.strategyType,
        categoryKey,
        keywords,
        brief,
        detailText: combinedBody,
      });
      includedCount++;
      continue;
    }

    const prepared = prepareEntryContent(entry.content, {
      userName,
      charName,
      cleanPromptNoise: true,
      statData,
      lockAffectionSpoilers: lockSpoilers,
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

/* ==================== 零 AI 设定关系图谱与世界书体检引擎 ==================== */

const GRAPH_CATEGORY_ORDER = Object.freeze({
  character: 0,
  faction: 1,
  geography: 2,
  world: 3,
  species_item: 4,
  other: 5,
});

/**
 * 零依赖快速中英混排 Token 估算器（结果标明为经验估算，同时配套展示精确字符数）
 */
export function estimateTokenCount(text) {
  const src = String(text || '').trim();
  if (!src) return 0;
  let score = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src.charCodeAt(i);
    if (
      (c >= 0x4e00 && c <= 0x9fff) ||
      (c >= 0x3400 && c <= 0x4dbf) ||
      (c >= 0x3040 && c <= 0x30ff) ||
      (c >= 0xac00 && c <= 0xd7af)
    ) {
      score += 0.72;
    } else if ((c >= 0x3000 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef)) {
      score += 0.6;
    } else if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
      score += 0.26;
    } else if (c === 0x20 || c === 0x09) {
      score += 0.12;
    } else {
      score += 0.45;
    }
  }
  return Math.max(1, Math.ceil(score));
}

/**
 * 零 AI 构建世界书设定关联关系图谱（基于已有 AliasTrie 扫描正文互提，自动跳过系统规则并遵守好感度防剧透）
 */
export function buildLoreRelationGraph(db, options = {}) {
  const entries = Array.isArray(db?.entries) ? db.entries : [];
  const trie = db?.trie || null;
  const aliasIndex = db?.aliasIndex instanceof Map ? db.aliasIndex : new Map();
  const stageGroups = db?.stageGroups instanceof Map ? db.stageGroups : null;
  const routing = options.routing || db?.routing || null;
  const statData = options.statData || null;
  const lockSpoilers = options.lockAffectionSpoilers !== false;
  const userName = options.userName || '你';
  const charName = options.charName || '角色';
  const categoryFilter = options.categoryFilter || 'all';
  const onlyConnected = Boolean(options.onlyConnected);
  const query = String(options.query || '').trim().toLowerCase();
  const maxNodes = Math.max(6, Math.min(80, Number(options.maxNodes) || 42));

  const allNodes = [];
  const nodeMap = new Map();
  const entryIdToNodeId = new Map();
  const seenStageGroups = new Set();
  const categoryCounts = {
    world: 0,
    geography: 0,
    faction: 0,
    character: 0,
    species_item: 0,
    other: 0,
  };

  for (const entry of entries) {
    if (!entry) continue;
    if (entry.autoMuted || EXTRA_SYSTEM_TITLE_RE.test(entry.fullName) || EXTRA_SYSTEM_TITLE_RE.test(entry.display)) {
      continue;
    }

    if (entry.stageGroupKey && stageGroups && stageGroups.has(entry.stageGroupKey)) {
      if (seenStageGroups.has(entry.stageGroupKey)) continue;
      seenStageGroups.add(entry.stageGroupKey);

      const group = stageGroups.get(entry.stageGroupKey);
      const tierState = resolveStagedGroupState(group, statData, routing, lockSpoilers);
      const bodies = [];
      for (const layer of tierState.unlockedEntries) {
        const prep = prepareEntryContent(layer.content, {
          userName,
          charName,
          cleanPromptNoise: true,
          statData,
          lockAffectionSpoilers: lockSpoilers,
        });
        const cleaned = stripRoleplayMetaLines(prep.text);
        if (cleaned && cleaned.length >= 3) bodies.push(cleaned);
      }
      const searchText = bodies.join('\n\n').trim();
      if (!searchText) continue;

      const lead = tierState.unlockedEntries[0] || entry;
      const categoryKey = classifyLoreEntry(lead, searchText);
      const memberIds = new Set(group.entryIds || tierState.unlockedEntries.map(e => e.id));
      const keywords = [...new Set([...(lead.parts || []).slice(1), ...(lead.aliases || []), ...(lead.derivedAliases || [])])]
        .filter(w => w && w !== group.title)
        .slice(0, 6);

      const node = {
        id: lead.id,
        stageGroupKey: group.key,
        title: group.title,
        fullName: group.title,
        bookName: group.bookName,
        strategyType: lead.strategyType,
        categoryKey,
        brief: extractBriefSummary(bodies[0] || searchText, group.title),
        keywords,
        memberIds,
        searchText,
        degree: 0,
        outDegree: 0,
        inDegree: 0,
        mutualCount: 0,
        neighbors: [],
      };
      allNodes.push(node);
      nodeMap.set(node.id, node);
      for (const mid of memberIds) entryIdToNodeId.set(mid, node.id);
      categoryCounts[categoryKey] = (categoryCounts[categoryKey] || 0) + 1;
      continue;
    }

    const prep = prepareEntryContent(entry.content, {
      userName,
      charName,
      cleanPromptNoise: true,
      statData,
      lockAffectionSpoilers: lockSpoilers,
    });
    const searchText = stripRoleplayMetaLines(prep.text);
    if (!searchText || searchText.length < 3) continue;

    const categoryKey = classifyLoreEntry(entry, searchText);
    const memberIds = new Set([entry.id]);
    const keywords = [...new Set([...(entry.parts || []).slice(1), ...(entry.aliases || []), ...(entry.derivedAliases || [])])]
      .filter(w => w && w !== entry.title && w !== entry.display)
      .slice(0, 6);

    const node = {
      id: entry.id,
      stageGroupKey: '',
      title: entry.title || entry.display,
      fullName: entry.fullName,
      bookName: entry.bookName,
      strategyType: entry.strategyType,
      categoryKey,
      brief: extractBriefSummary(searchText, entry.title || entry.display),
      keywords,
      memberIds,
      searchText,
      degree: 0,
      outDegree: 0,
      inDegree: 0,
      mutualCount: 0,
      neighbors: [],
    };
    allNodes.push(node);
    nodeMap.set(node.id, node);
    entryIdToNodeId.set(entry.id, node.id);
    categoryCounts[categoryKey] = (categoryCounts[categoryKey] || 0) + 1;
  }

  // 扫描节点正文中的词库互提，构建有向引用表
  const directedMap = new Map(); // "srcId->dstId" => { source, target, count, words: Set }
  if (trie && trie.size && allNodes.length >= 2) {
    for (const node of allNodes) {
      const hits = trie.scan(node.searchText, node.memberIds);
      if (!hits.length) continue;
      for (const h of hits) {
        const targetEntryIds = aliasIndex.get(h.alias) || [];
        if (!targetEntryIds.length) continue;
        const targetNodeIds = new Set();
        for (const tid of targetEntryIds) {
          const nid = entryIdToNodeId.get(tid);
          if (nid && nid !== node.id) targetNodeIds.add(nid);
        }
        if (!targetNodeIds.size) continue;
        // 若同名歧义词同时指向多个节点，仅当目标完整标题或唯一归属明确时才连边，防止伪关联
        if (targetNodeIds.size > 1) {
          const confirmed = [...targetNodeIds].filter(nid => {
            const targetNode = nodeMap.get(nid);
            return targetNode && targetNode.title.length >= 2 && node.searchText.includes(targetNode.title);
          });
          if (confirmed.length !== 1) continue;
          targetNodeIds.clear();
          targetNodeIds.add(confirmed[0]);
        }
        for (const dstId of targetNodeIds) {
          const key = `${node.id}-->${dstId}`;
          let rec = directedMap.get(key);
          if (!rec) {
            rec = { source: node.id, target: dstId, count: 0, words: new Set() };
            directedMap.set(key, rec);
          }
          rec.count++;
          if (rec.words.size < 4) rec.words.add(h.alias);
        }
      }
    }
  }

  // 合并双向边并统计每个节点的度数与邻接详情
  const pairMap = new Map();
  for (const rec of directedMap.values()) {
    const [a, b] = rec.source < rec.target ? [rec.source, rec.target] : [rec.target, rec.source];
    const pairKey = `${a}--${b}`;
    let edge = pairMap.get(pairKey);
    if (!edge) {
      edge = {
        id: pairKey,
        source: a,
        target: b,
        aToB: 0,
        bToA: 0,
        wordsAtoB: new Set(),
        wordsBtoA: new Set(),
      };
      pairMap.set(pairKey, edge);
    }
    if (rec.source === a) {
      edge.aToB += rec.count;
      for (const w of rec.words) edge.wordsAtoB.add(w);
    } else {
      edge.bToA += rec.count;
      for (const w of rec.words) edge.wordsBtoA.add(w);
    }
  }

  const allEdges = [];
  for (const rawEdge of pairMap.values()) {
    const mutual = rawEdge.aToB > 0 && rawEdge.bToA > 0;
    const source = rawEdge.aToB >= rawEdge.bToA ? rawEdge.source : rawEdge.target;
    const target = source === rawEdge.source ? rawEdge.target : rawEdge.source;
    const outCount = source === rawEdge.source ? rawEdge.aToB : rawEdge.bToA;
    const inCount = source === rawEdge.source ? rawEdge.bToA : rawEdge.aToB;
    const keywords = [...new Set([...rawEdge.wordsAtoB, ...rawEdge.wordsBtoA])].slice(0, 4);
    const edge = {
      id: rawEdge.id,
      source,
      target,
      weight: outCount + inCount,
      mutual,
      direction: mutual ? 'both' : 'forward',
      outCount,
      inCount,
      keywords,
    };
    allEdges.push(edge);

    const srcNode = nodeMap.get(source);
    const dstNode = nodeMap.get(target);
    if (srcNode && dstNode) {
      srcNode.degree++;
      dstNode.degree++;
      if (outCount > 0) {
        srcNode.outDegree++;
        dstNode.inDegree++;
      }
      if (inCount > 0) {
        dstNode.outDegree++;
        srcNode.inDegree++;
      }
      if (mutual) {
        srcNode.mutualCount++;
        dstNode.mutualCount++;
      }
      srcNode.neighbors.push({
        id: dstNode.id,
        title: dstNode.title,
        categoryKey: dstNode.categoryKey,
        relation: mutual ? 'mutual' : 'mentions',
        weight: edge.weight,
        keywords,
      });
      dstNode.neighbors.push({
        id: srcNode.id,
        title: srcNode.title,
        categoryKey: srcNode.categoryKey,
        relation: mutual ? 'mutual' : 'mentionedBy',
        weight: edge.weight,
        keywords,
      });
    }
  }

  for (const node of allNodes) {
    node.neighbors.sort((x, y) =>
      Number(y.relation === 'mutual') - Number(x.relation === 'mutual') ||
      y.weight - x.weight ||
      x.title.localeCompare(y.title, 'zh-CN'),
    );
  }

  const rankNode = (a, b) =>
    b.degree - a.degree ||
    b.mutualCount - a.mutualCount ||
    Number(b.strategyType === 'constant') - Number(a.strategyType === 'constant') ||
    a.title.localeCompare(b.title, 'zh-CN');

  const connectedCount = allNodes.filter(n => n.degree > 0).length;
  const isolatedCount = allNodes.length - connectedCount;
  const mutualEdgeCount = allEdges.filter(e => e.mutual).length;

  // 过滤当前画布节点（搜索命中时自动带上 1 跳直连邻居，形成局部关系子图）
  let matched = allNodes.slice();
  if (categoryFilter !== 'all') {
    matched = matched.filter(n => n.categoryKey === categoryFilter);
  }
  if (query) {
    const directHits = new Set();
    for (const n of matched) {
      const hay = [n.title, n.fullName, n.bookName, n.brief, ...n.keywords].join(' ').toLowerCase();
      if (hay.includes(query)) directHits.add(n.id);
    }
    const expanded = new Set(directHits);
    for (const id of directHits) {
      const hitNode = nodeMap.get(id);
      if (!hitNode) continue;
      for (const nb of hitNode.neighbors) {
        if (categoryFilter === 'all' || nodeMap.get(nb.id)?.categoryKey === categoryFilter) {
          expanded.add(nb.id);
        }
      }
    }
    matched = matched.filter(n => expanded.has(n.id));
  }
  if (onlyConnected) {
    matched = matched.filter(n => n.degree > 0);
  }

  matched.sort(rankNode);
  const truncatedCount = Math.max(0, matched.length - maxNodes);
  const visibleNodes = matched.slice(0, maxNodes).map(({ memberIds: _m, searchText: _s, ...pub }) => pub);
  const visibleIdSet = new Set(visibleNodes.map(n => n.id));
  const visibleEdges = allEdges
    .filter(e => visibleIdSet.has(e.source) && visibleIdSet.has(e.target))
    .sort((a, b) => Number(b.mutual) - Number(a.mutual) || b.weight - a.weight);

  const topHubs = allNodes
    .filter(n => n.degree > 0)
    .sort(rankNode)
    .slice(0, 6)
    .map(n => ({ id: n.id, title: n.title, categoryKey: n.categoryKey, degree: n.degree, mutualCount: n.mutualCount }));

  const strongPairs = allEdges
    .slice()
    .sort((a, b) => Number(b.mutual) - Number(a.mutual) || b.weight - a.weight)
    .slice(0, 8)
    .map(e => ({
      ...e,
      sourceTitle: nodeMap.get(e.source)?.title || e.source,
      targetTitle: nodeMap.get(e.target)?.title || e.target,
    }));

  return {
    nodes: visibleNodes,
    edges: visibleEdges,
    allNodeCount: allNodes.length,
    connectedCount,
    isolatedCount,
    totalEdgeCount: allEdges.length,
    mutualEdgeCount,
    truncatedCount,
    categoryCounts,
    topHubs,
    strongPairs,
  };
}

/**
 * 确定性星图力导向排布（无随机抖动，自动按分类扇区起势并用椭圆标签防重叠推开文字）
 */
export function computeGraphLayout(nodes, edges, width = 680, height = 410) {
  const safeW = Math.max(320, Number(width) || 680);
  const safeH = Math.max(260, Number(height) || 410);
  const list = Array.isArray(nodes) ? nodes : [];
  const edgeList = Array.isArray(edges) ? edges : [];
  if (!list.length) return { width: safeW, height: safeH, nodes: [], edges: [] };

  const cx = safeW / 2;
  const cy = safeH / 2;
  const padX = Math.min(72, Math.max(48, safeW * 0.1));
  const padY = Math.min(50, Math.max(38, safeH * 0.11));
  const rxMax = Math.max(80, safeW / 2 - padX);
  const ryMax = Math.max(60, safeH / 2 - padY);

  const clampPos = p => {
    p.x = Math.max(padX, Math.min(safeW - padX, p.x));
    p.y = Math.max(padY, Math.min(safeH - padY - 12, p.y));
  };

  if (list.length === 1) {
    const only = { ...list[0], x: cx, y: cy, r: 16 };
    return { width: safeW, height: safeH, nodes: [only], edges: [] };
  }

  const hasEdges = edgeList.length > 0;
  const placed = list.map(n => ({
    ...n,
    x: cx,
    y: cy,
    vx: 0,
    vy: 0,
    r: Math.round(9 + Math.min(8, Math.sqrt(Math.max(0, n.degree || 0)) * 3.1)),
  }));
  const posById = new Map(placed.map(p => [p.id, p]));

  const core = hasEdges ? placed.filter(p => p.degree > 0) : placed.slice();
  const isolated = hasEdges ? placed.filter(p => p.degree === 0) : [];

  // 1) 按分类扇区 + 中心度确定性初始化位置
  core.sort((a, b) =>
    (GRAPH_CATEGORY_ORDER[a.categoryKey] ?? 9) - (GRAPH_CATEGORY_ORDER[b.categoryKey] ?? 9) ||
    b.degree - a.degree ||
    a.id.localeCompare(b.id),
  );
  const maxDeg = Math.max(1, ...core.map(p => p.degree || 0));
  core.forEach((p, idx) => {
    const angle = (idx / Math.max(1, core.length)) * Math.PI * 2 - Math.PI / 2;
    const centrality = hasEdges ? (p.degree / maxDeg) : 0;
    const ringFactor = hasEdges
      ? (isolated.length > 0 ? (0.28 + (1 - centrality) * 0.44) : (0.24 + (1 - centrality) * 0.6))
      : (core.length <= 8 ? 0.68 : (idx % 2 === 0 ? 0.44 : 0.82));
    p.x = cx + Math.cos(angle) * rxMax * ringFactor;
    p.y = cy + Math.sin(angle) * ryMax * ringFactor;
    clampPos(p);
  });

  // 2) 对连通核心节点执行轻量确定性力导向松弛
  if (hasEdges && core.length >= 2) {
    const activeEdges = edgeList
      .map(e => ({ edge: e, a: posById.get(e.source), b: posById.get(e.target) }))
      .filter(item => item.a && item.b);

    const kArea = Math.sqrt((safeW * safeH) / Math.max(4, core.length));
    const repulseK = kArea * kArea * 0.36;
    const iterations = 80;

    for (let iter = 0; iter < iterations; iter++) {
      const temp = Math.max(2.5, (1 - iter / iterations) * 26);
      for (const p of core) { p.vx = 0; p.vy = 0; }

      // 节点斥力 + 椭圆标签防碰撞推力
      for (let i = 0; i < core.length; i++) {
        const a = core[i];
        for (let j = i + 1; j < core.length; j++) {
          const b = core[j];
          let dx = a.x - b.x;
          let dy = a.y - b.y;
          if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
            dx = (i % 2 === 0 ? 1 : -1) * 0.8;
            dy = (j % 2 === 0 ? 1 : -1) * 0.8;
          }
          const distSq = dx * dx + dy * dy + 16;
          const dist = Math.sqrt(distSq);
          let force = repulseK / distSq;
          // 标签防撞区（中文名宽约 88px、高约 46px）
          const normEllip = (dx * dx) / (94 * 94) + (dy * dy) / (48 * 48);
          if (normEllip < 1) {
            force += (1 - normEllip) * 22;
          }
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
      }

      // 关联边弹簧引力（双向互提拉得更紧凑）
      for (const { edge, a, b } of activeEdges) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const ideal = edge.mutual ? Math.min(118, kArea * 0.82) : Math.min(152, kArea * 1.02);
        const pull = (dist - ideal) * (edge.mutual ? 0.095 : 0.06);
        const fx = (dx / dist) * pull;
        const fy = (dy / dist) * pull;
        a.vx += fx; a.vy += fy;
        b.vx -= fx; b.vy -= fy;
      }

      // 柔和中心引力（枢纽节点略偏中央）
      for (const p of core) {
        const pullCenter = 0.025 + (p.degree / maxDeg) * 0.032;
        p.vx += (cx - p.x) * pullCenter;
        p.vy += (cy - p.y) * pullCenter;

        const stepLen = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
        if (stepLen > 0) {
          const capped = Math.min(temp, stepLen);
          p.x += (p.vx / stepLen) * capped;
          p.y += (p.vy / stepLen) * capped;
        }
        clampPos(p);
      }
    }
  }

  // 3) 孤立节点整齐排布在外圈星轨，不挤占核心关系网
  if (isolated.length) {
    isolated.sort((a, b) =>
      (GRAPH_CATEGORY_ORDER[a.categoryKey] ?? 9) - (GRAPH_CATEGORY_ORDER[b.categoryKey] ?? 9) ||
      a.title.localeCompare(b.title, 'zh-CN'),
    );
    isolated.forEach((p, idx) => {
      const angle = (idx / Math.max(1, isolated.length)) * Math.PI * 2 + Math.PI / 6;
      p.x = cx + Math.cos(angle) * rxMax * 0.94;
      p.y = cy + Math.sin(angle) * ryMax * 0.94;
      clampPos(p);
    });
  }

  // 4) 终局椭圆微调去重叠（保证中文标题清晰可读）
  for (let pass = 0; pass < 14; pass++) {
    let moved = false;
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        const a = placed[i];
        const b = placed[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const minX = 84;
        const minY = 44;
        if (Math.abs(dx) < minX && Math.abs(dy) < minY) {
          const pushX = ((dx >= 0 ? 1 : -1) * (minX - Math.abs(dx))) * 0.24;
          const pushY = ((dy >= 0 ? 1 : -1) * (minY - Math.abs(dy))) * 0.28;
          a.x += pushX; a.y += pushY;
          b.x -= pushX; b.y -= pushY;
          clampPos(a);
          clampPos(b);
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  const outNodes = placed.map(({ vx: _vx, vy: _vy, ...n }) => ({
    ...n,
    x: Math.round(n.x * 10) / 10,
    y: Math.round(n.y * 10) / 10,
  }));
  const finalById = new Map(outNodes.map(n => [n.id, n]));

  const outEdges = edgeList
    .map((e, idx) => {
      const a = finalById.get(e.source);
      const b = finalById.get(e.target);
      if (!a || !b) return null;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const bend = (idx % 2 === 0 ? 1 : -1) * Math.min(24, Math.max(8, dist * (e.mutual ? 0.08 : 0.12)));
      const qx = mx - (dy / dist) * bend;
      const qy = my + (dx / dist) * bend;
      return {
        ...e,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        cx: Math.round(qx * 10) / 10,
        cy: Math.round(qy * 10) / 10,
      };
    })
    .filter(Boolean);

  return { width: safeW, height: safeH, nodes: outNodes, edges: outEdges };
}

/**
 * 只读世界书健康体检与估算 Token 占用排行（零修改、零 AI）
 */
export function auditWorldbookHealth(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const cardName = String(options.cardName || '当前角色卡').trim();
  const heavyThreshold = Math.max(200, Number(options.heavyConstantTokenThreshold) || 800);

  let enabledCount = 0;
  let constantCount = 0;
  let selectiveCount = 0;
  let disabledCount = 0;
  let systemCount = 0;
  let ejsRoutedCount = 0;

  let constantChars = 0;
  let constantTokens = 0;
  let selectiveChars = 0;
  let selectiveTokens = 0;
  let disabledChars = 0;
  let disabledTokens = 0;

  const bookMap = new Map();
  const rankedRaw = [];
  const emptySelectiveKeys = [];
  const heavyConstants = [];
  const emptyContents = [];
  const keyBuckets = new Map(); // normKey => { displayKey, entries: [] }

  for (const entry of list) {
    if (!entry) continue;
    const rawContent = String(entry.content || '').trim();
    const charCount = rawContent.length;
    const estTokens = estimateTokenCount(rawContent);
    const isEnabled = Boolean(entry.enabled);
    const isConstant = entry.strategyType === 'constant';
    const isSystem = Boolean(entry.autoMuted);
    const isEjsRouted = Boolean(entry.routedDormant || entry.ejsRouted);
    const categoryKey = isSystem ? 'system' : classifyLoreEntry(entry, rawContent);

    if (isSystem) systemCount++;
    if (isEjsRouted) ejsRoutedCount++;

    if (!isEnabled) {
      disabledCount++;
      disabledChars += charCount;
      disabledTokens += estTokens;
    } else {
      enabledCount++;
      if (isConstant) {
        constantCount++;
        constantChars += charCount;
        constantTokens += estTokens;
      } else {
        selectiveCount++;
        selectiveChars += charCount;
        selectiveTokens += estTokens;
      }
    }

    const bName = entry.bookName || '未命名世界书';
    let bRec = bookMap.get(bName);
    if (!bRec) {
      bRec = { bookName: bName, entryCount: 0, constantCount: 0, selectiveCount: 0, disabledCount: 0, constantTokens: 0, activeTokens: 0 };
      bookMap.set(bName, bRec);
    }
    bRec.entryCount++;
    if (!isEnabled) bRec.disabledCount++;
    else if (isConstant) {
      bRec.constantCount++;
      bRec.constantTokens += estTokens;
      bRec.activeTokens += estTokens;
    } else {
      bRec.selectiveCount++;
      bRec.activeTokens += estTokens;
    }

    const row = {
      id: entry.id,
      title: entry.title || entry.display || entry.fullName || '未命名条目',
      fullName: entry.fullName || entry.display || '',
      bookName: bName,
      enabled: isEnabled,
      strategyType: entry.strategyType,
      isConstant,
      isSystem,
      isEjsRouted,
      categoryKey,
      stageGroupKey: entry.stageGroupKey || '',
      keys: Array.isArray(entry.keys) ? entry.keys.slice() : [],
      charCount,
      estTokens,
      shareOfActive: 0,
      shareOfConstant: 0,
    };
    rankedRaw.push(row);

    // 体检项 1：绿灯空触发词（启用、绿灯、非 EJS 路由、非系统条、无关键词）
    if (isEnabled && !isConstant && !isEjsRouted && !isSystem && row.keys.length === 0) {
      emptySelectiveKeys.push(row);
    }

    // 体检项 2：高占用常驻蓝灯（每轮必发上下文大户）
    if (isEnabled && isConstant && estTokens >= heavyThreshold) {
      heavyConstants.push(row);
    }

    // 体检项 3：空正文或极短占位条目
    if (isEnabled && charCount < 10) {
      emptyContents.push(row);
    }

    // 收集启用条目的触发词用于检测撞车
    if (isEnabled && row.keys.length) {
      const seenInEntry = new Set();
      for (const rawKey of row.keys) {
        const cleanK = trimQuotes(String(rawKey || '').trim());
        if (!cleanK || /^\/.+\/[a-z]*$/i.test(cleanK)) continue;
        const normK = cleanK.toLowerCase();
        if (seenInEntry.has(normK)) continue;
        seenInEntry.add(normK);
        let bucket = keyBuckets.get(normK);
        if (!bucket) {
          bucket = { keyword: cleanK, entries: [] };
          keyBuckets.set(normK, bucket);
        }
        bucket.entries.push(row);
      }
    }
  }

  const activeChars = constantChars + selectiveChars;
  const activeTokens = constantTokens + selectiveTokens;

  for (const row of rankedRaw) {
    if (row.enabled && activeTokens > 0) {
      row.shareOfActive = Math.round((row.estTokens / activeTokens) * 1000) / 10;
    }
    if (row.enabled && row.isConstant && constantTokens > 0) {
      row.shareOfConstant = Math.round((row.estTokens / constantTokens) * 1000) / 10;
    }
  }
  rankedRaw.sort((a, b) => b.estTokens - a.estTokens || b.charCount - a.charCount || a.title.localeCompare(b.title, 'zh-CN'));
  heavyConstants.sort((a, b) => b.estTokens - a.estTokens);

  // 体检项 4：触发词撞车（自动排除同一好感度分层角色组内部共用的触发词）
  const keyCollisions = [];
  for (const bucket of keyBuckets.values()) {
    if (bucket.entries.length < 2) continue;
    const distinctEntities = new Set(bucket.entries.map(e => e.stageGroupKey ? `sg::${e.stageGroupKey}` : e.id));
    if (distinctEntities.size < 2) continue;
    const combinedTokens = bucket.entries.reduce((acc, e) => acc + e.estTokens, 0);
    const greenCount = bucket.entries.filter(e => !e.isConstant).length;
    keyCollisions.push({
      keyword: bucket.keyword,
      count: bucket.entries.length,
      greenCount,
      combinedTokens,
      entries: bucket.entries.slice().sort((a, b) => b.estTokens - a.estTokens),
    });
  }
  keyCollisions.sort((a, b) => b.count - a.count || b.combinedTokens - a.combinedTokens || a.keyword.localeCompare(b.keyword, 'zh-CN'));

  const bookBreakdown = [...bookMap.values()].sort((a, b) => b.activeTokens - a.activeTokens || b.entryCount - a.entryCount);
  const issueCount = emptySelectiveKeys.length + keyCollisions.length + heavyConstants.length + emptyContents.length;
  const level = issueCount === 0
    ? 'good'
    : (emptySelectiveKeys.length > 0 || constantTokens >= 6000 || issueCount >= 5 ? 'attention' : 'notice');
  const headline = issueCount === 0
    ? `体检良好：未发现绿灯空词或触发词撞车，常驻蓝灯每轮约 ${constantTokens.toLocaleString('en-US')} Token。`
    : `发现 ${issueCount} 项可优化提醒，常驻蓝灯每轮必发约 ${constantTokens.toLocaleString('en-US')} Token。`;

  return {
    cardName,
    level,
    headline,
    issueCount,
    heavyThreshold,
    totals: {
      totalEntries: list.length,
      enabledCount,
      constantCount,
      selectiveCount,
      disabledCount,
      systemCount,
      ejsRoutedCount,
      constantChars,
      constantTokens,
      selectiveChars,
      selectiveTokens,
      disabledChars,
      disabledTokens,
      activeChars,
      activeTokens,
    },
    bookBreakdown,
    tokenRanking: rankedRaw,
    issues: {
      emptySelectiveKeys,
      keyCollisions,
      heavyConstants,
      emptyContents,
    },
  };
}

/**
 * 将世界书体检与 Token 排行导出为 Markdown 报告
 */
export function formatAuditMarkdown(audit) {
  if (!audit || !audit.totals) {
    return '# 世界书体检报告\n\n当前暂无可供体检的世界书条目。';
  }
  const t = audit.totals;
  const lines = [
    `# ${audit.cardName || '当前角色卡'} · 世界书体检与 Token 占用报告`,
    '',
    `> ${audit.headline}（Token 为本地中英混排经验估算，不同模型分词略有差异）`,
    '',
    '## 一、上下文开销总览',
    `- 总收录条目：**${t.totalEntries} 条**（启用 ${t.enabledCount} 条：常驻蓝灯 ${t.constantCount} / 绿灯触发 ${t.selectiveCount}；停用 ${t.disabledCount} 条）`,
    `- **常驻蓝灯底噪（每轮必发）**：约 **${t.constantTokens} Token**（${t.constantChars} 字）`,
    `- **绿灯触发总池（按需触发）**：约 **${t.selectiveTokens} Token**（${t.selectiveChars} 字）`,
    `- **全部启用条目合计**：约 **${t.activeTokens} Token**（${t.activeChars} 字）`,
    '',
    '## 二、Token 占用排行（前 10）',
  ];

  const top10 = (audit.tokenRanking || []).filter(r => r.enabled).slice(0, 10);
  if (!top10.length) {
    lines.push('- 暂无已启用的世界书条目。');
  } else {
    top10.forEach((r, idx) => {
      const lamp = r.isConstant ? '蓝灯常驻' : '绿灯触发';
      lines.push(`${idx + 1}. **${r.title}**（${lamp} · ${r.bookName}）— 约 ${r.estTokens} Token / ${r.charCount} 字（占活跃 ${r.shareOfActive}%）`);
    });
  }

  lines.push('', '## 三、异常与优化提醒');
  const { emptySelectiveKeys, keyCollisions, heavyConstants, emptyContents } = audit.issues;
  if (!audit.issueCount) {
    lines.push('- 未发现绿灯空触发词、触发词撞车、超重常驻条目或空正文占位。');
  } else {
    if (emptySelectiveKeys.length) {
      lines.push(`### 1. 绿灯空触发词（${emptySelectiveKeys.length} 条，原生态几乎不会触发）`);
      for (const r of emptySelectiveKeys) lines.push(`- ${r.title}（${r.bookName}）`);
    }
    if (keyCollisions.length) {
      lines.push(`### 2. 触发词撞车（${keyCollisions.length} 组）`);
      for (const c of keyCollisions.slice(0, 15)) {
        const names = c.entries.map(e => `${e.title}[${e.isConstant ? '蓝灯' : '绿灯'}]`).join('、');
        lines.push(`- 关键词「**${c.keyword}**」同时命中 ${c.count} 条（合并约 ${c.combinedTokens} Token）：${names}`);
      }
    }
    if (heavyConstants.length) {
      lines.push(`### 3. 高占用常驻蓝灯（≥ ${audit.heavyThreshold} Token，共 ${heavyConstants.length} 条）`);
      for (const r of heavyConstants) {
        lines.push(`- **${r.title}**（${r.bookName}）— 约 ${r.estTokens} Token（${r.charCount} 字）`);
      }
    }
    if (emptyContents.length) {
      lines.push(`### 4. 空正文或极短占位（${emptyContents.length} 条）`);
      for (const r of emptyContents) lines.push(`- ${r.title}（${r.bookName}，${r.charCount} 字）`);
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
