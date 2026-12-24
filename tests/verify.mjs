import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';

import {
  EXTENSION_ID,
  EXTENSION_VERSION,
  MASCOT_COUNT,
  MASCOT_NAMES,
  DEFAULT_SETTINGS,
  mergeSettings,
  normalizeRawEntry,
  buildLoreDatabase,
  trimQuotes,
  extractNonEmptyStatData,
  extractLiveStatDataFromChat,
  deepMergeStatData,
  resolveStagedGroupState,
  resolveEjsTemplate,
  prepareEntryContent,
  extractSubEntrySlice,
  parseEntryTitle,
  parseStageToken,
  compareSemver,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
  estimateTokenCount,
  buildLoreRelationGraph,
  computeGraphLayout,
  auditWorldbookHealth,
  formatAuditMarkdown,
} from '../engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const source = relative => fs.readFileSync(path.join(rootDir, relative), 'utf8');

console.log('=== 1. 扩展清单、挂件素材、离线预览与旧设置迁移 ===');
{
  const manifest = JSON.parse(source('manifest.json'));
  assert.equal(manifest.version, EXTENSION_VERSION);
  assert.equal(EXTENSION_ID, 'st-worldbook-lore-popup');
  assert.deepEqual(manifest.hooks, {
    install: 'onInstall', activate: 'onActivate', enable: 'onEnable', disable: 'onDisable', clean: 'onClean',
  });
  const script = source(manifest.js);
  for (const name of Object.values(manifest.hooks)) {
    assert.match(script, new RegExp('export\\s+(?:async\\s+)?function\\s+' + name + '\\s*\\('));
  }
  const css = source(manifest.css);
  assert.match(css, /#wblp-overlay/);
  assert.match(css, /#wblp-orb-root/);

  const preview = source('preview.html');
  const scripts = [...preview.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const [, code] of scripts) new Script(code, { filename: 'preview.html' });
  assert.equal(MASCOT_COUNT, 9);
  assert.equal(MASCOT_NAMES.length, 9);
  assert.ok(MASCOT_NAMES.includes('叶瞬光') && MASCOT_NAMES.includes('星见雅') && MASCOT_NAMES.includes('仪玄'));
  const files = new Set();
  for (let n = 1; n <= MASCOT_COUNT; n++) {
    const asset = fs.readFileSync(path.join(rootDir, 'assets', 'mascots', 'mascot-' + n + '.webp'));
    assert.equal(asset.toString('ascii', 0, 4), 'RIFF');
    assert.equal(asset.toString('ascii', 8, 12), 'WEBP');
    assert.equal(asset.readUInt32LE(4) + 8, asset.length);
    const encoded = asset.toString('base64');
    assert.ok(preview.includes('data:image/webp;base64,' + encoded), '预览页缺少形象 ' + n + '，请先运行 node tests/build-preview.mjs');
    files.add(encoded);
  }
  assert.equal(files.size, MASCOT_COUNT, '应提供九张不同形象');

  const oldProfile = {
    entryOverrides: { '主书::4': 'off', '聊天书::0': 'on' },
    extraAliasesText: '茶棘 = 棘茶龙',
    excludedWordsText: '时间,状态',
  };
  const legacy = { sources: { charPrimary: false }, cardProfiles: { hero: oldProfile }, custom: 42 };
  const migrated = mergeSettings(legacy);
  assert.deepEqual(migrated.cardProfiles, legacy.cardProfiles);
  assert.equal(migrated.sources.charPrimary, false);
  assert.equal(migrated.sources.chatBook, true);
  assert.equal(migrated.custom, 42);
  const orbDefaults = { pluginEnabled: true, mascotId: 1, mascotRandom: false, orbEnabled: true, orbSize: 'medium', orbX: 1, orbY: 0.7, orbTucked: false };
  for (const [key, value] of Object.entries(orbDefaults)) {
    assert.equal(migrated[key], value);
    assert.equal(mergeSettings({ [key]: null })[key], value);
  }
  const saved = { pluginEnabled: false, mascotId: 9, mascotRandom: true, orbEnabled: false, orbSize: 'small', orbX: 0, orbY: 0, orbTucked: true };
  for (const [key, value] of Object.entries(saved)) assert.equal(mergeSettings(saved)[key], value);
  for (const mascotId of [0, 10, 1.5, '9', NaN]) assert.equal(mergeSettings({ mascotId }).mascotId, 1);
  const clamped = mergeSettings({ orbSize: 'invalid', orbX: -8, orbY: 2, orbTucked: 'false' });
  assert.equal(clamped.orbSize, 'medium');
  assert.equal(clamped.orbX, 0);
  assert.equal(clamped.orbY, 1);
  assert.equal(clamped.orbTucked, false);
  assert.equal(mergeSettings({ orbY: Infinity }).orbY, 0.7);
  assert.notEqual(mergeSettings(DEFAULT_SETTINGS).cardProfiles, DEFAULT_SETTINGS.cardProfiles);
  console.log('PASS: 清单、离线脚本语法、九款 WebP、配置兼容与边界校验通过。');
}

// 原版单卡脚本未随仓库分发。持有原件时可通过环境变量另外核对两个文件。
if (process.env.WBLP_ORIGINAL_DIR) {
  const origDir = process.env.WBLP_ORIGINAL_DIR;
  const origJs = path.join(origDir, 'lore-popup.js');
  const origJson = path.join(origDir, 'lore-popup.json');
  assert.ok(fs.existsSync(origJs), '原版 lore-popup.js 应保持存在');
  assert.ok(fs.existsSync(origJson), '原版 lore-popup.json 应保持存在');
  assert.equal(fs.statSync(origJs).size, 70203, '原版 lore-popup.js 字节数未发生任何改动');
  assert.equal(fs.statSync(origJson).size, 538, '原版 lore-popup.json 字节数未发生任何改动');
  console.log('PASS: 原版单卡脚本文件大小核验通过。');
}

console.log('\n=== 2. 条目标题解析、三种世界书结构兼容与智能防呆测试 ===');
{
  assert.deepEqual(parseEntryTitle('CL-01｜茶棘'), {
    fullName: 'CL-01｜茶棘',
    category: 'CL-01',
    display: '茶棘',
  });
  assert.deepEqual(parseEntryTitle('[核心人物] 克莱恩·莫雷蒂 / 愚者'), {
    fullName: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
    category: '核心人物',
    display: '克莱恩·莫雷蒂 / 愚者',
  });

  // 1) 原生 ST /api/worldinfo/get 结构（含蓝灯常驻）
  const stNative = normalizeRawEntry({
    uid: 1,
    comment: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
    key: ['世界先生', '/^klein$/i', '你'],
    constant: true,
    disable: false,
    content: '<% const a = 1; %>\n<appearance>黑发褐瞳</appearance>\n你好，{{user}}。',
  }, '主世界书', 0);

  // 2) Tavern Helper WorldbookEntry 结构（绿灯触发）
  const thEntry = normalizeRawEntry({
    uid: 2,
    name: 'CL-01｜茶棘',
    enabled: true,
    strategy: { type: 'selective', keys: ['棘茶龙'] },
    content: '苍翠林苑的龙娘。',
  }, '主世界书', 1);

  // 3) V2 character_book 结构（长词重叠测试）
  const cbEntry = normalizeRawEntry({
    id: 3,
    comment: '禁忌黑龙',
    keys: ['黑龙'],
    enabled: true,
    constant: false,
    content: '港外黑曜禁域的古龙。',
  }, '内置书', 2);

  // 4) 纯 JSON 变量初始化条目（应被收录进列表，但默认自动静默不画线）
  const initVarEntry = normalizeRawEntry({
    uid: 99,
    comment: '[InitVar] 初始化变量',
    key: ['时间', '状态'],
    constant: true,
    disable: false,
    content: '{"时间":"清晨","状态":"正常"}',
  }, '主世界书', 3);

  // 5) 英文边界测试条目
  const enEntry = normalizeRawEntry({
    uid: 100,
    comment: 'AI',
    key: ['AI'],
    constant: false,
    disable: false,
    content: '人工智能系统。',
  }, '主世界书', 4);

  const db = buildLoreDatabase([stNative, thEntry, cbEntry, initVarEntry, enEntry], {
    minAliasLength: 2,
  }, 'char::test');

  assert.equal(db.stats.totalEntries, 5, '所有启用条目（含蓝灯、绿灯与 InitVar）均应完整收录进档案库');
  assert.equal(db.stats.activeEntries, 4, '4 条可读设定应默认开启画线');
  assert.equal(db.stats.mutedEntries, 1, '[InitVar] 纯代码条目应自动防呆静默');

  assert.ok(db.aliasIndex.has('克莱恩'), '应自动衍生译名“·”首段简称“克莱恩”');
  assert.ok(db.aliasIndex.has('愚者'), '应自动拆分“/”别名“愚者”');
  assert.ok(db.aliasIndex.has('世界先生'), '应自动提取世界书触发词 Keys');
  assert.ok(!db.aliasIndex.has('/^klein$/i'), '正则表达式触发词不应误作正文关键词');
  assert.ok(!db.aliasIndex.has('你'), '低于最小长度的单字词应自动过滤');
  assert.ok(!db.aliasIndex.has('时间'), '已自动静默的 InitVar 条目触发词不应污染正文画线');

  // 测试手动强制开启被静默的条目
  const dbForced = buildLoreDatabase([initVarEntry], {
    cardProfiles: {
      'char::test': {
        entryOverrides: { [initVarEntry.id]: 'on' },
      },
    },
  }, 'char::test');
  assert.equal(dbForced.stats.activeEntries, 1, '用户在档案目录手动开启后应立即恢复画线');

  // 测试字典树最长词优先与英文单词边界
  const sample = '禁忌黑龙与黑龙掠过天际，MAIN系统里的AI正在回应克莱恩与棘茶龙，时间悄然流逝。';
  const hits = db.trie.scan(sample).map(h => h.alias);
  assert.deepEqual(hits, ['禁忌黑龙', '黑龙', 'AI', '克莱恩', '棘茶龙'], '应满足最长词优先、MAIN 内不误切 AI、静默词不误画线');

  // 测试 EJS/XML 噪声清洗与宏替换
  const cleaned = prepareEntryContent(stNative.content, {
    userName: '旅行者',
    charName: '愚者',
    cleanPromptNoise: true,
  });
  assert.ok(!cleaned.text.includes('<%'), '净读模式应剥离 EJS 脚本块');
  assert.ok(cleaned.text.includes('【外貌特征】') || cleaned.text.includes('**外貌特征**：黑发褐瞳'), 'XML 标签应转为易读中文小节/字段');
  assert.ok(cleaned.text.includes('你好，旅行者。'), '{{user}} 宏应正确替换');
  assert.equal(cleaned.hasCleanedDiff, true, '当存在被清洗的脚本/标签时应标记存在原文差异');
  const rawOnly = '<% const marker = 1; %><!-- 只含脚本和注释 -->';
  const hidden = prepareEntryContent(rawOnly);
  assert.equal(hidden.text, '', '净读模式不应在清洗后自动回显原始脚本');
  assert.equal(hidden.hasCleanedDiff, true, '纯脚本条目应保留手动查看原文入口');
  assert.equal(hidden.rawText, rawOnly);
  assert.equal(prepareEntryContent(rawOnly, { cleanPromptNoise: false }).text, rawOnly);

  console.log('PASS: 条目归一化、智能防呆、字典树匹配、边界判定与正文清洗全部通过。');
}

console.log('\n=== 3. 千条世界书（含 50 字超长标题）+ 百层 5 万字聊天记录性能压测 ===');
{
  const rawList = [];
  for (let i = 1; i <= 1000; i++) {
    rawList.push(normalizeRawEntry({
      uid: i,
      comment: `【第${i}卷·超长世界书条目标题压力测试用于检验当存在五十个字以上的标题时匹配算法是否退化】星港档案角色${i}号`,
      key: [`角色别名${i}号`, `专属据点${i}区`],
      constant: i % 2 === 0,
      disable: false,
      content: `这是第 ${i} 号角色的详细世界书档案设定内容。`,
    }, '千条压测世界书', i));
  }

  const tBuild0 = performance.now();
  const db = buildLoreDatabase(rawList, {}, 'char::bench');
  const buildMs = performance.now() - tBuild0;

  // 构造 100 层消息，约 50,000 字，穿插命中关键词
  const floors = [];
  for (let f = 0; f < 100; f++) {
    floors.push(
      `第${f + 1}层叙事：夜色渐深，远处传来了汽笛与海浪拍击石岸的回响。` +
      `星港档案角色${(f * 7) % 1000 + 1}号穿过了长长的走廊，在专属据点${(f * 13) % 1000 + 1}区门口停下脚步，` +
      `与早已等候在此的角色别名${(f * 19) % 1000 + 1}号交换了刚刚截获的密信。` +
      '周围的灯火在夜风中微微摇曳，石板路上映出修长的影子，一切都显得平静而暗流涌动。'.repeat(11)
    );
  }
  const totalChars = floors.reduce((sum, s) => sum + s.length, 0);

  // 新版 AliasTrie 扫描耗时
  const tTrie0 = performance.now();
  let trieHitCount = 0;
  for (const text of floors) {
    trieHitCount += db.trie.scan(text).length;
  }
  const trieScanMs = performance.now() - tTrie0;

  // 对比：原版 O(N * maxAliasLen) 字符串 slice 查找算法在同样词库（含 50 字长标题）下的耗时
  const legacyMap = db.aliasIndex;
  let maxLen = 0;
  for (const k of legacyMap.keys()) {
    if (k.length > maxLen) maxLen = k.length;
  }
  const tLegacy0 = performance.now();
  let legacyHitCount = 0;
  for (const text of floors) {
    let i = 0;
    while (i < text.length) {
      const max = Math.min(maxLen, text.length - i);
      let hitEnd = -1;
      for (let len = max; len >= 2; len--) {
        if (legacyMap.has(text.slice(i, i + len))) {
          hitEnd = i + len;
          break;
        }
      }
      if (hitEnd !== -1) {
        legacyHitCount++;
        i = hitEnd;
      } else {
        i++;
      }
    }
  }
  const legacyScanMs = performance.now() - tLegacy0;

  assert.equal(db.stats.totalEntries, 1000);
  assert.ok(totalChars >= 50_000);
  assert.ok(trieHitCount >= 200);
  assert.equal(trieHitCount, legacyHitCount, '新版字典树与原版逐长度切片扫描的命中结果数量应完全一致');
  console.log(`词库规模: ${db.stats.totalEntries} 条世界书 / ${db.stats.keywordCount} 个关键词（最长词 ${maxLen} 字）`);
  console.log(`测试正文: 100 层聊天记录，共 ${totalChars} 字，命中 ${trieHitCount} 处关键词`);
  console.log(`字典树构建耗时: ${buildMs.toFixed(2)} ms`);
  console.log(`新版 AliasTrie 全量扫描耗时: ${trieScanMs.toFixed(2)} ms`);
  console.log(`原版 slice 循环全量扫描耗时: ${legacyScanMs.toFixed(2)} ms（提速约 ${(legacyScanMs / Math.max(0.1, trieScanMs)).toFixed(1)} 倍）`);
  assert.ok(trieScanMs < 80, '5 万字 + 3000 词扫描应在几十毫秒内完成');
}

console.log('\n=== 4. 零 AI 世界观自动分类、简详双版提炼与版本号比较测试 ===');
{
  assert.equal(compareSemver('1.1.0', '1.0.1'), 1);
  assert.equal(compareSemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareSemver('1.0.9', '1.1.0'), -1);

  const sampleRaw = [
    normalizeRawEntry({
      uid: 1,
      comment: '低语凋零与世界法则',
      key: ['低语凋零'],
      constant: true,
      content: '千年前神战遗留的异常侵蚀力量体系，魔族无净化手段，一旦狂化破坏力极强。',
    }, '主书', 0),
    normalizeRawEntry({
      uid: 2,
      comment: '魔界地理',
      key: ['人魔边境', '极夜城'],
      constant: false,
      content: '人魔边境:\n- 位置: 大陆中南部，人类疆域与魔界之间\n- 地形: 荒原/枯林/旧战场废墟\n- 缓冲区: 近年因低语凋零威胁设立',
    }, '主书', 1),
    normalizeRawEntry({
      uid: 3,
      comment: '圣火教会',
      key: ['教会外务部'],
      constant: false,
      content: '- 首领：当代教皇\n- 总部：圣光大圣堂\n- 下辖：裁判所与教会外务部，统辖北方诸国教区。',
    }, '主书', 2),
    normalizeRawEntry({
      uid: 4,
      comment: '【彼方】NPC明细·洛迦',
      key: ['洛迦'],
      constant: false,
      content: '- 身份：魔界边防将军\n- 外貌：银发金瞳，常穿深黑军礼服\n- 性格：冷峻果决，行事干脆利落。\n禁止代替{{user}}说话或替玩家做决定。',
    }, '聊天书', 3),
    normalizeRawEntry({
      uid: 5,
      comment: '[InitVar] 变量初始化',
      key: ['时间'],
      constant: true,
      content: '{"时间":"黄昏"}',
    }, '主书', 4),
    normalizeRawEntry({
      uid: 6,
      comment: '系统规则',
      key: ['规则'],
      constant: true,
      content: '每次回复必须保持第三人称叙事，禁止扮演玩家。',
    }, '主书', 5),
  ];

  const db = buildLoreDatabase(sampleRaw, {}, 'char::wv');
  const summary = buildWorldviewSummary(db.entries, { userName: '旅人', charName: '圣者卡' });

  assert.equal(summary.includedCount, 4, '应保留 4 条真实世界观设定');
  assert.equal(summary.excludedSystemCount, 2, '应自动剔除 [InitVar] 与 系统规则 2 条非世界观指令');

  const byCat = Object.fromEntries(summary.categories.map(c => [c.key, c.items]));
  assert.ok(byCat.world?.some(i => i.title.includes('低语凋零')), '力量体系/世界设定应归入 world');
  assert.ok(byCat.geography?.some(i => i.title === '魔界地理'), '纯分点列表的魔界地理应归入 geography');
  assert.ok(byCat.faction?.some(i => i.title === '圣火教会'), '圣火教会应归入 faction');
  assert.ok(byCat.character?.some(i => i.title.includes('洛迦')), 'NPC 明细应归入 character');

  const geoItem = byCat.geography.find(i => i.title === '魔界地理');
  assert.ok(geoItem.brief.includes('位置') && geoItem.brief.includes('地形'), '纯分点列表应自动串联核心要点生成简明摘要');

  const charItem = byCat.character.find(i => i.title.includes('洛迦'));
  assert.ok(!charItem.detailText.includes('禁止代替'), '世界观详细版应自动剔除末尾混入的扮演控制指令行');

  const mdBrief = formatWorldviewMarkdown(summary, 'brief');
  const mdDetail = formatWorldviewMarkdown(summary, 'detailed');
  assert.ok(mdBrief.includes('简明版') && mdBrief.includes('## 地理与场景'), '简明版 Markdown 导出结构应完整');
  assert.ok(mdDetail.includes('详细版') && mdDetail.includes('### 魔界地理'), '详细版 Markdown 导出结构应完整');

  console.log('PASS: 零 AI 世界观自动分类、简明摘要抽取、提示词剔除与 Markdown 导出全部通过。');
}

console.log('\n=== 5. JSON 格式角色设定卡 vs 带角色名前缀状态栏/叙事权限规则真机回归测试 ===');
{
  const gravityCardEntries = [
    normalizeRawEntry({
      uid: 10,
      comment: '沈知夏',
      key: ['沈知夏'],
      constant: true,
      content: JSON.stringify({
        姓名: '沈知夏',
        年龄: 26,
        身份: '室内建筑设计师',
        性格: ['温柔细腻', '占有欲强'],
        外貌: { 发型: '微卷黑长发', 穿搭: '米色针织开衫' },
        背景: '从小在邻院长大，一直把照顾陆予安当作生活重心。',
      }),
    }, '重力系姐姐', 0),
    normalizeRawEntry({
      uid: 11,
      comment: '何小满',
      key: ['何小满', '小满'],
      constant: false,
      content: JSON.stringify({
        姓名: '何小满',
        性格: '活泼直率的工作室实习生，说话快言快语。',
      }),
    }, '重力系姐姐', 1),
    normalizeRawEntry({
      uid: 12,
      comment: '世界观',
      key: ['世界观'],
      constant: true,
      content: JSON.stringify({
        时代背景: '现代南方滨海都市日常，围绕老城区街巷与设计工作室展开的人际故事。',
        主要舞台: ['老城梧桐巷', '知夏建筑事务所'],
      }),
    }, '重力系姐姐', 2),
    normalizeRawEntry({
      uid: 13,
      comment: '玩家设定与叙事权限',
      key: [],
      constant: true,
      content: '陆予安的言行与心理活动属于玩家叙事权限，AI严禁代写玩家的台词与决定。',
    }, '重力系姐姐', 3),
    normalizeRawEntry({
      uid: 14,
      comment: '沈知夏状态栏',
      key: [],
      constant: true,
      content: '每次回复末尾按指定格式输出当前时间、地点与沈知夏情绪值状态栏。',
    }, '重力系姐姐', 4),
    normalizeRawEntry({
      uid: 15,
      comment: '初始状态数据',
      key: [],
      constant: true,
      content: '{"好感度": 50, "心情": "平静", "回合": 1}',
    }, '重力系姐姐', 5),
  ];

  const db = buildLoreDatabase(gravityCardEntries, {}, 'char::gravity');
  const mapByTitle = Object.fromEntries(db.entries.map(e => [e.display, e]));

  assert.equal(mapByTitle['沈知夏'].linkActive, true, 'JSON 编写的女主设定应默认开启画线');
  assert.equal(mapByTitle['何小满'].linkActive, true, 'JSON 编写的配角设定应默认开启画线');
  assert.equal(mapByTitle['世界观'].linkActive, true, 'JSON 编写的世界观设定应默认开启画线');

  assert.equal(mapByTitle['玩家设定与叙事权限'].linkActive, false, '叙事权限规则条目应自动静默');
  assert.equal(mapByTitle['沈知夏状态栏'].linkActive, false, '带角色名前缀的状态栏条目应自动静默');
  assert.equal(mapByTitle['初始状态数据'].linkActive, false, '纯短数值状态 JSON 表应自动静默');

  // 检查 JSON 设定净读格式化效果
  const readable = prepareEntryContent(mapByTitle['沈知夏'].content, { cleanPromptNoise: true });
  assert.ok(!readable.text.startsWith('{'), '净读模式应将 JSON 设定转换为中文排版而非裸大括号');
  assert.ok(readable.text.includes('**姓名**：沈知夏') && readable.text.includes('【外貌】'), '应包含格式化字段与子小节');
  assert.equal(readable.hasCleanedDiff, true, '应保留查看原始 JSON 的切换能力');

  // 检查《世界观总结》对 JSON 角色卡的收录与分类
  const wv = buildWorldviewSummary(db.entries, { charName: '重力系姐姐' });
  assert.equal(wv.includedCount, 3, '3 条 JSON 设定均应被纳入世界观总结');
  assert.equal(wv.excludedSystemCount, 3, '3 条规则/状态栏/数值表均应被自动剔除');
  const byCat = Object.fromEntries(wv.categories.map(c => [c.key, c.items]));
  assert.ok(byCat.character?.some(i => i.title === '沈知夏'), 'JSON 人物应准确归入人物与角色');
  assert.ok(byCat.world?.some(i => i.title === '世界观'), 'JSON 世界观应准确归入世界背景与法则');

  console.log('PASS: JSON 角色设定卡开启画线、可读化转换及带前缀状态栏/叙事权限静默全部通过。');
}

console.log('\n=== 6. 多角色/多地点合集条目零 AI 单角色精准切片与安全兜底测试 ===');
{
  // 1) 《魔王&七魔将》真机列表角色块 + 多段外貌/性格格式
  const demonLordsText = [
    '【魔王与七魔将】',
    '',
    '性别: 魔王与七魔将中,除贝尔为女性外,其余均为男性.',
    '',
    '- 凯洛斯: 魔族之王,统治魔王城与魔王军',
    '',
    '「宁在地狱为王,不在天堂为奴.」',
    '',
    '外貌: 黑色及腰长发,血红瞳,苍白皮肤;身材高大精悍',
    '',
    '武器: 失乐园.六枚悬浮于身后的菱形黑晶,可随意志分解重组为任何形态',
    '',
    '七魔将:',
    '',
    '- 维德「嫉妒」：情报统领',
    '',
    '「以黑暗而隐秘的爱,毁了你的生命.」',
    '',
    '外貌: 银紫渐变短发,深紫色眼睛.右臂缠绕符文绷带,肩上常栖一只诅咒乌鸦',
    '',
    '装束: 深灰色无袖高领劲装,灰黑渐变披风下摆呈撕裂状;无声长靴',
    '',
    '性格: 阴鸷寡言,知道的永远比说出来的多,开口时往往有目的',
    '',
    '武器: 剜心双匕.一对扭曲的暗紫色骨刃,取自魔龙椎骨',
    '',
    '- 玛门「贪婪」：外交总管兼财务总管',
    '',
    '「我什么都抵挡得住,除了诱惑.」',
    '',
    '外貌: 如熔金落日般的耀眼柔顺短发,笑面迎人',
  ].join('\n');

  const wadeSlice = extractSubEntrySlice(demonLordsText, '维德', '魔王&七魔将');
  assert.equal(wadeSlice.matched, true, '点击合集中的单角色“维德”应成功切出独立片段');
  assert.equal(wadeSlice.subTitle, '维德「嫉妒」');
  assert.equal(wadeSlice.shortTitle, '维德');
  assert.ok(wadeSlice.sliceText.includes('情报统领') && wadeSlice.sliceText.includes('剜心双匕'), '切片应完整保留维德的全部段落');
  assert.ok(!wadeSlice.sliceText.includes('凯洛斯') && !wadeSlice.sliceText.includes('玛门'), '切片不应混入凯洛斯或玛门的内容');

  const epithetSlice = extractSubEntrySlice(demonLordsText, '嫉妒', '魔王&七魔将');
  assert.equal(epithetSlice.matched, true, '点击角色代号“嫉妒”也应定位到维德片段');
  assert.equal(epithetSlice.sliceText, wadeSlice.sliceText);

  const honorificSlice = extractSubEntrySlice(demonLordsText, '维德大人', '魔王&七魔将', {
    honorificSuffixes: ['大人', '先生'],
  });
  assert.equal(honorificSlice.matched, true, '带称谓后缀的点击词应能剥离后缀并命中维德片段');
  assert.equal(honorificSlice.shortTitle, '维德');

  const kairosSlice = extractSubEntrySlice(demonLordsText, '凯洛斯', '魔王&七魔将');
  assert.equal(kairosSlice.matched, true, '点击“凯洛斯”应切出魔王段落');
  assert.ok(kairosSlice.sliceText.includes('失乐园') && !kairosSlice.sliceText.includes('七魔将:'), '凯洛斯切片应在“七魔将:”分组标题前干净截断');

  assert.equal(extractSubEntrySlice(demonLordsText, '魔王&七魔将', '魔王&七魔将').matched, false, '点击合集总标题本身应展示完整合集');
  assert.equal(extractSubEntrySlice(demonLordsText, '魔王与七魔将', '魔王&七魔将').matched, false, '点击同义总标题应展示完整合集');
  assert.equal(extractSubEntrySlice(demonLordsText, '失乐园', '魔王&七魔将').matched, false, '点击武器等非子标题触发词不应误伪装成角色切片，应交由全篇高亮滚屏兜底');

  // 2) 《魔界地理》真机冒号小节 + 顶部单行领地词汇表混合格式
  const demonGeoText = [
    '- 渡鸦谷(维德): 多雾峡谷,情报网络中枢',
    '- 金沙城(玛门): 商路交汇,魔界最大的贸易枢纽',
    '- 烬原(洛迦): 靠近人魔边境的平原,军事前线',
    '- 领地之间有商路连通,偶有摩擦与争端',
    '',
    '迷途林:',
    '- 环绕极夜城外围的大片密林,树冠高大遮天',
    '- 栖息各类野兽;低语凋零侵蚀时,野兽可能异变为魔物',
    '',
    '人魔边境:',
    '- 位置: 大陆中南部,人类疆域与魔界之间',
    '- 地形: 荒原/枯林/旧战场废墟',
    '- 无人区: 缓冲区外围,低语凋零频繁爆发,驻军损耗极大',
    '',
    '与低语凋零:',
    '- 魔族无净化手段,且狂化后破坏力远超人类',
  ].join('\n');

  const borderSlice = extractSubEntrySlice(demonGeoText, '人魔边境', '魔界地理');
  assert.equal(borderSlice.matched, true, '点击“人魔边境”应精准提取冒号小节及全部下辖分点');
  assert.ok(borderSlice.sliceText.includes('大陆中南部') && borderSlice.sliceText.includes('无人区:'), '小节内的带冒号子分点“无人区:”不应误截断当前小节');
  assert.ok(!borderSlice.sliceText.includes('迷途林') && !borderSlice.sliceText.includes('与低语凋零:'), '不应混入前后相邻小节');

  const citySlice = extractSubEntrySlice(demonGeoText, '金沙城', '魔界地理');
  assert.equal(citySlice.matched, true, '点击词汇表地名“金沙城”应单独切出该行');
  assert.equal(citySlice.sliceText, '- 金沙城(玛门): 商路交汇,魔界最大的贸易枢纽');
  assert.equal(extractSubEntrySlice(demonGeoText, '玛门', '魔界地理').matched, false, '单行地点词条括号内的领主名“(玛门)”不应被误当成玛门的人物主词条');

  // 3) JSON 多角色合集对象转换后切片 + 连续“姓名：XXX”档案块切片
  const multiNpcJson = prepareEntryContent(JSON.stringify({
    何小满: { 身份: '工作室实习生', 性格: '活泼直率，说话快言快语' },
    周桂芬: { 身份: '老城区社区阿姨', 性格: '热心肠，熟悉街坊邻里' },
  }), { cleanPromptNoise: true });
  const jsonSlice = extractSubEntrySlice(multiNpcJson.text, '周桂芬', '街坊配角合集');
  assert.equal(jsonSlice.matched, true, 'JSON 多角色对象格式化后应能精准切出单个角色');
  assert.ok(jsonSlice.sliceText.includes('老城区社区阿姨') && !jsonSlice.sliceText.includes('何小满'));

  const nameBlocks = '姓名：老杰克\n身份：东门铁匠\n性格：沉默寡言\n\n姓名：小汤姆\n身份：钟楼学徒\n性格：机灵胆小';
  const tomSlice = extractSubEntrySlice(nameBlocks, '小汤姆', '东门NPC');
  assert.equal(tomSlice.matched, true, '连续“姓名：XXX”多角色档案应能精准切出目标角色');
  assert.ok(tomSlice.sliceText.includes('钟楼学徒') && !tomSlice.sliceText.includes('老杰克'));

  // 4) 单角色条目与未分段连贯散文安全兜底（绝不强行残缺截断）
  const singleChar = '### 茶棘（棘茶龙娘）\n栖息在苍翠林苑深处的龙娘，喜欢午后晒太阳与甜茶点心。';
  assert.equal(extractSubEntrySlice(singleChar, '茶棘', '茶棘').matched, false);
  assert.equal(extractSubEntrySlice(singleChar, '棘茶龙娘', '茶棘').matched, false, '单角色条目通过别名触发时不应多此一举套上切片栏');

  const unsegmentedProse = '老杰克与小汤姆常年一起守在雾港东门岗亭，老杰克嗜酒却眼力极准，小汤姆则负责在雾潮升起时敲响铜钟示警。';
  assert.equal(extractSubEntrySlice(unsegmentedProse, '小汤姆', '东门岗亭守卫').matched, false, '无分节标志的连贯散文应安全回退至全篇高亮定位');

  console.log('PASS: 多角色/多地点合集切片、代号与称谓识别、领主括号防误判及散文兜底全部通过。');
}

console.log('\n=== 7. 新消息流式锁防卡死（dryRun 空跑 / #mes_stop 未收起）回归校验 ===');
{
  const indexSrc = source('index.js');
  assert.ok(!/state\.streaming\s*=\s*true/.test(indexSrc), '严禁使用可能被 dryRun 永久卡死的无超时布尔流式锁');
  assert.ok(!/getElementById\(['"]mes_stop['"]\)/.test(indexSrc), 'isHostStreaming 不应依赖在 generation_ended 时仍未隐藏的 #mes_stop 按钮');
  assert.match(indexSrc, /dryRun\s*===\s*true\s*\|\|\s*type\s*===\s*['"]quiet['"]/, 'generation_started 必须忽略算字数 dryRun 与后台 quiet 生成');
  assert.match(indexSrc, /STREAM_TOKEN_RECEIVED\s*\|\|\s*['"]stream_token_received['"]/, '应监听真实流式吐字事件维护短时租约');
  assert.match(indexSrc, /MESSAGE_RECEIVED\s*\|\|\s*['"]message_received['"]/, '应监听新消息接收事件触发强制画线与延迟补扫');
  assert.match(indexSrc, /schedulePostRenderScan\(/, '生成结束与楼层渲染事件应统一走强制直扫 + 延迟补扫管线');
  console.log('PASS: 新消息流式短租约解锁、dryRun/quiet 过滤与多阶段补扫守护校验通过。');
}

console.log('\n=== 8. 多段式分层标题、EJS getwi 受控休眠唤醒与 MVU 好感度防剧透测试 ===');
{
  assert.deepEqual(parseEntryTitle('角色档｜沈知夏｜01表层'), {
    fullName: '角色档｜沈知夏｜01表层',
    category: '角色档',
    display: '沈知夏',
  });
  assert.equal(parseStageToken('01表层')?.stageOrder, 1);
  assert.equal(parseStageToken('02中层')?.stageOrder, 2);
  assert.equal(parseStageToken('03底层')?.stageOrder, 3);

  const stagedSample = [
    normalizeRawEntry({
      uid: 0,
      comment: '[InitVar]',
      keys: [],
      enabled: false,
      constant: true,
      content: JSON.stringify({
        角色: {
          沈知夏: { 对玩家关系: { 心防阶段: '死守分寸', 好感度: 78 } },
        },
        剧情: { 隐藏暗线: { 觉醒阶段: '未觉醒', 必死兜底已触发: false, 零号悬案解锁: false } },
      }),
    }, '法奥斯测试书', 0),
    normalizeRawEntry({
      uid: 20,
      comment: '角色与好感度分层检索控制器',
      keys: [],
      enabled: true,
      constant: true,
      content: [
        '@@preprocessing',
        '<%',
        "var _标准名录 = ['沈知夏', '丽芙'];",
        "var _默认好感 = { '沈知夏': 78, '丽芙': 35 };",
        "var _好感阈值 = { '沈知夏': [70, 88], '丽芙': [60, 80] };",
        "var _扫描表 = [['沈知夏', ['知夏', '养姐', '归页铺']], ['丽芙', ['极昼·白鸽', '首席医官']]];",
        "var _层后缀 = ['01表层', '02中层', '03底层'];",
        "var text = await getwi('角色档｜' + _who + '｜' + _层后缀[0]);",
        '%>',
      ].join('\n'),
    }, '法奥斯测试书', 1),
    normalizeRawEntry({
      uid: 301, comment: '角色档｜沈知夏｜01表层', keys: [], enabled: false, constant: false,
      content: '# 沈知夏（表层）\n- 公开身份：归页修复铺店主。',
    }, '法奥斯测试书', 2),
    normalizeRawEntry({
      uid: 302, comment: '角色档｜沈知夏｜02中层', keys: [], enabled: false, constant: false,
      content: "<% var _gv = function(p,d){return d;}; var _st = String(_gv('角色.沈知夏.对玩家关系.心防阶段', '死守分寸')); %>\n<% if (_st === '暗流松动') { %>- 防线松动内容<% } else { %>- 死守分寸内容<% } %>",
    }, '法奥斯测试书', 3),
    normalizeRawEntry({
      uid: 303, comment: '角色档｜沈知夏｜03底层', keys: [], enabled: false, constant: false,
      content: "<% var _gv = function(p,d){return d;}; var _aw = String(_gv('剧情.隐藏暗线.觉醒阶段', '未觉醒')); %>\n<% if (_aw === '真身觉醒') { %>- 跨界真身终极剧透<% } else { %>- 未觉醒严锁内容<% } %>",
    }, '法奥斯测试书', 4),
    normalizeRawEntry({
      uid: 307, comment: '角色档｜丽芙｜01表层', keys: [], enabled: false, constant: false,
      content: '# 丽芙（表层）\n- 温和心软的首席医官。',
    }, '法奥斯测试书', 5),
    normalizeRawEntry({
      uid: 308, comment: '角色档｜丽芙｜02中层', keys: [], enabled: false, constant: false,
      content: '## 丽芙（中层）\n- 十年特勤死契机密。',
    }, '法奥斯测试书', 6),
    normalizeRawEntry({
      uid: 309, comment: '角色档｜丽芙｜03底层', keys: [], enabled: false, constant: false,
      content: '## 丽芙（底层）\n- 潜意识庇护渴望。',
    }, '法奥斯测试书', 7),
  ];

  // 注意：默认 includeDisabled = false 下，应自动唤醒受控休眠角色档，同时不误唤醒 [InitVar]！
  const db = buildLoreDatabase(stagedSample, { includeDisabled: false }, 'char::faos');
  assert.equal(db.entries.some(e => e.fullName === '[InitVar]'), false, '默认不应收录停用的 [InitVar]');
  assert.equal(db.stageGroups.size, 2, '应自动归并沈知夏与丽芙 2 组分层角色档案');
  assert.ok(db.aliasIndex.has('沈知夏') && db.aliasIndex.has('丽芙'), '即使原生 keys 为空且条目停用，也应自动提取角色主名画线');
  assert.ok(db.aliasIndex.has('知夏') && db.aliasIndex.has('养姐') && db.aliasIndex.has('极昼·白鸽'), '应从 EJS 控制器 _扫描表自动提取角色专属别名');

  const hits = db.trie.scan('沈知夏在归页铺包扎完伤口，远处传来了极昼·白鸽的微光，丽芙走了过来。').map(h => h.alias);
  assert.deepEqual(hits, ['沈知夏', '归页铺', '极昼·白鸽', '丽芙']);

  // 验证开局好感度解锁层数（沈知夏 78 -> 2/3 层；丽芙 35 -> 1/3 层）
  const initStat = db.routing.initStatData;
  const szxGroup = db.stageGroups.get('stage::沈知夏');
  const livGroup = db.stageGroups.get('stage::丽芙');

  const szxInit = resolveStagedGroupState(szxGroup, initStat, db.routing, true);
  assert.equal(szxInit.affection, 78);
  assert.equal(szxInit.unlockedCount, 2, '沈知夏开局好感 78（阈值 70/88）应解锁 01表层 + 02中层，锁定 03底层');
  assert.equal(szxInit.nextGate, 88);

  const livInit = resolveStagedGroupState(livGroup, initStat, db.routing, true);
  assert.equal(livInit.affection, 35);
  assert.equal(livInit.unlockedCount, 1, '丽芙开局默认好感 35（阈值 60/80）应仅解锁 01表层');
  assert.equal(livInit.nextGate, 60);

  // 验证 MVU 好感度提升至 65 后动态解锁第 2 层，以及关闭防剧透开关时直接展示全 3 层
  const midStat = deepMergeStatData(initStat, { 角色: { 丽芙: { 对玩家关系: { 好感度: 65 } } } });
  assert.equal(resolveStagedGroupState(livGroup, midStat, db.routing, true).unlockedCount, 2);
  assert.equal(resolveStagedGroupState(livGroup, initStat, db.routing, false).unlockedCount, 3, '关闭防剧透开关时应解锁全部 3 层');

  // 验证零 eval 安全 EJS if/else 分支防剧透裁剪
  const szxLayer2Clean = prepareEntryContent(szxGroup.entries[1].content, { statData: initStat, lockAffectionSpoilers: true });
  assert.ok(szxLayer2Clean.text.includes('死守分寸内容') && !szxLayer2Clean.text.includes('防线松动内容'), '应仅展示当前命中的 EJS 分支');

  const szxLayer3LockedAwaken = prepareEntryContent(szxGroup.entries[2].content, { statData: initStat, lockAffectionSpoilers: true });
  assert.ok(szxLayer3LockedAwaken.text.includes('未觉醒严锁内容') && !szxLayer3LockedAwaken.text.includes('跨界真身终极剧透'), '未觉醒时绝不泄露真身底牌分支');

  const wv = buildWorldviewSummary(db.entries, {
    charName: '法奥斯测试',
    statData: initStat,
    routing: db.routing,
    stageGroups: db.stageGroups,
    lockAffectionSpoilers: true,
  });
  const charSummaryItems = wv.categories.find(c => c.key === 'character')?.items || [];
  assert.equal(charSummaryItems.length, 2, '世界观总结应将 6 条分层条目合并为 2 位独立角色，不重复刷屏');
  const livWv = charSummaryItems.find(i => i.title === '丽芙');
  assert.ok(!livWv.detailText.includes('十年特勤死契机密'), '世界观总结在防剧透开启时也不应泄露未达好感的中底层机密');

  // 可选：通过环境变量传入本地真实分层好感角色卡 JSON 做额外端到端核验（仓库内不硬编码本地路径）
  if (process.env.WBLP_FAOS_CARD && fs.existsSync(process.env.WBLP_FAOS_CARD)) {
    const card = JSON.parse(fs.readFileSync(process.env.WBLP_FAOS_CARD, 'utf8'));
    const rawEntries = card.data.character_book.entries.map((e, i) => normalizeRawEntry(e, card.data.character_book.name, i));
    const realDb = buildLoreDatabase(rawEntries, { includeDisabled: false }, 'char::faos_real');
    assert.equal(realDb.stageGroups.size, 6, '《法奥斯学院》真卡应自动唤醒并归并全部 6 位分层角色');
    for (const name of ['沈知夏', '谢知微', '丽芙', '虞晚棠', '周烬', '顾青河', '知夏', '天阙', '极昼·白鸽', '晚棠', '超维演算', '突击鹰', '法奥斯学院']) {
      assert.ok(realDb.aliasIndex.has(name), `《法奥斯学院》真卡应自动激活关键词：${name}`);
    }
    const orderEntry = realDb.entries.find(e => e.fullName.includes('学区格局与明暗秩序'));
    const orderClean = prepareEntryContent(orderEntry.content, {
      statData: realDb.routing.initStatData,
      lockAffectionSpoilers: true,
    });
    assert.ok(!orderClean.text.includes('零号未解悬案'), '《法奥斯学院》真卡开局未解锁零号悬案时不应泄露高层绝密分支');
    console.log('PASS: 《法奥斯学院.json》真卡 26 条世界书端到端唤醒、别名提取与防剧透校验通过。');
  }

  console.log('PASS: 多段式分层标题、EJS 受控休眠自动唤醒、MVU 好感度合并与 EJS 分支防剧透全部通过。');
}

console.log('\n=== 9. v1.2.4 边界缺陷回归校验（MVU 空变量壳跳过 / EJS 短路值与同标签分支 / SVG 隔离 / 摘要标点） ===');
{
  // 1) MVU 新楼层空变量壳跳过 + swipe_id + chatMetadata 兜底
  assert.equal(extractNonEmptyStatData(null), null);
  assert.equal(extractNonEmptyStatData({ stat_data: {} }), null, '空 stat_data: {} 占位壳不应被误判为有效状态');
  assert.equal(extractNonEmptyStatData({ statData: {} }), null, '空驼峰 statData: {} 也不应被误判为有效状态');
  assert.deepEqual(extractNonEmptyStatData({ statData: { 好感: 80 } }), { 好感: 80 });

  const mockChat = [
    { is_user: false, swipe_id: 0, variables: [{ stat_data: { 角色: { 丽芙: { 对玩家关系: { 好感度: 50 } } } } }] },
    {
      is_user: false,
      swipe_id: 1,
      variables: [
        { stat_data: { 角色: { 丽芙: { 对玩家关系: { 好感度: 55 } } } } },
        { stat_data: { 角色: { 丽芙: { 对玩家关系: { 好感度: 86 } } } } },
      ],
    },
    // 刚发送的最新用户消息或流式占位层带有空 stat_data: {}
    { is_user: true, swipe_id: 0, variables: [{ stat_data: {} }] },
  ];
  const liveFromFloors = extractLiveStatDataFromChat(mockChat, { variables: { stat_data: { 角色: { 丽芙: { 对玩家关系: { 好感度: 10 } } } } } });
  assert.equal(liveFromFloors.角色.丽芙.对玩家关系.好感度, 86, '最新楼层为空变量壳时应自动上溯读取上一层当前 swipe 的真实好感度');

  const liveFromChatMeta = extractLiveStatDataFromChat(
    [{ is_user: true, variables: [{ stat_data: {} }] }],
    { variables: { stat_data: { 全局阶段: '第二幕' } } },
  );
  assert.equal(liveFromChatMeta.全局阶段, '第二幕', '所有楼层均无非空 stat_data 时应回退读取 chatMetadata.variables');

  // 2) EJS 短路求值（|| / ?? / && / 三元）与同标签“赋值 + if”分支防剧透
  const sameTagDefault = resolveEjsTemplate(
    "<% var s = _gv('a.b') || '默认阶段'; if (s === '默认阶段') { %>命中<% } else { %>漏掉<% } %>",
    {},
    true,
  );
  assert.equal(sameTagDefault.text, '命中', '同标签内 var + || 默认值 + if 应精准只输出命中分支，绝不同时倾倒两分支');
  assert.equal(sameTagDefault.hasEjsConditional, true);

  const sameTagOverride = resolveEjsTemplate(
    "<% var s = _gv('a.b') || '默认阶段'; if (s === '默认阶段') { %>命中<% } else { %>进阶:<%= s %><% } %>",
    { a: { b: '破冰' } },
    true,
  );
  assert.equal(sameTagOverride.text, '进阶:破冰', 'statData 命中时 || 应返回实际左操作数并支持 <%= 变量 %> 输出');

  const sepTagDefault = resolveEjsTemplate(
    "<% var s = _gv('a.b') || '默认阶段'; %><% if (s === '默认阶段') { %>命中<% } else { %>漏掉<% } %>",
    {},
    true,
  );
  assert.equal(sepTagDefault.text, '命中', '跨标签 var s = _gv(...) || 默认值 不应被误转为布尔 true');

  const asiAndNullish = resolveEjsTemplate(
    "<%\nvar lv = _gv('num') ?? 0\nvar tag = (lv >= 60) ? '高好感' : ('初识' || '兜底')\nif (tag === '高好感') {\n-%>解锁<% } else { %>锁定:<%= tag %><% } %>",
    {},
    true,
  );
  assert.equal(asiAndNullish.text, '锁定:初识', '无分号换行 ASI、?? 空值合并、三元表达式与引号字面量短路应全部正确求值');

  const unlockedView = resolveEjsTemplate(
    "<% var s = _gv('a.b') || '默认'; if (s === '进阶') { %>隐藏底牌<% } else { %>表层<% } %>",
    {},
    false,
  );
  assert.ok(unlockedView.text.includes('隐藏底牌') && unlockedView.text.includes('表层'), '关闭防剧透锁时应完整保留所有分支文本');
  assert.equal(unlockedView.hasEjsConditional, true);

  // 3) 带空格英文角色名在检索控制器 _默认好感 / _好感阈值 中的识别
  const enEntries = [
    normalizeRawEntry({
      uid: 1,
      comment: '[mvu_plot]控制器',
      enabled: true,
      constant: true,
      content: `<%
        var _扫描表 = [['Alice Margatroid', ['七色人偶师']]];
        var _默认好感 = { 'Alice Margatroid': 65 };
        var _好感阈值 = { 'Alice Margatroid': [60, 85] };
        for (var i = 0; i < 3; i++) getwi('角色档｜' + _who + '｜' + i);
      %>`,
    }, '英文名测试书', 0),
    normalizeRawEntry({ uid: 2, comment: '角色档｜Alice Margatroid｜01表层', enabled: false, constant: false, content: '定位：魔法森林的人偶师。\n评级：S级。' }, '英文名测试书', 1),
    normalizeRawEntry({ uid: 3, comment: '角色档｜Alice Margatroid｜02中层', enabled: false, constant: false, content: '中层设定：人偶工坊日常。' }, '英文名测试书', 2),
    normalizeRawEntry({ uid: 4, comment: '角色档｜Alice Margatroid｜03底层', enabled: false, constant: false, content: '底层机密：魔界往事。' }, '英文名测试书', 3),
  ];
  const enDb = buildLoreDatabase(enEntries, { includeDisabled: false }, 'char::en_space');
  assert.ok(enDb.aliasIndex.has('Alice Margatroid') && enDb.aliasIndex.has('七色人偶师'));
  const aliceGroup = [...enDb.stageGroups.values()][0];
  const aliceState = resolveStagedGroupState(aliceGroup, {}, enDb.routing, true);
  assert.equal(aliceState.affection, 65, '带空格引号角色名应正确解析默认好感 65');
  assert.equal(aliceState.unlockedCount, 2, '带空格引号角色名好感 65（阈值 60/85）应解锁前 2 层');
  assert.equal(aliceState.nextGate, 85);

  // 4) 世界观简明版多要点串联不出现 "。；" 重叠标点
  const enWv = buildWorldviewSummary(enDb.entries, {
    statData: {},
    routing: enDb.routing,
    stageGroups: enDb.stageGroups,
    lockAffectionSpoilers: true,
  });
  const aliceItem = enWv.categories.flatMap(c => c.items).find(it => it.title === 'Alice Margatroid');
  assert.ok(aliceItem && !aliceItem.brief.includes('。；'), `简明版摘要不应出现 "。；" 叠字标点（实际：${aliceItem?.brief}）`);
  assert.ok(aliceItem.brief.includes('人偶师；评级：S级'), '短句串联应自动去重句号后以分号衔接');

  // 5) index.js / orb.js / capability-contract.json 静态契约回归核验
  const indexSrc = source('index.js');
  assert.match(indexSrc, /'svg',\s*'math'/, 'SKIP_SELECTOR 应排除内联 svg 与 math 节点');
  assert.match(indexSrc, /getVariables\(\{\s*type:\s*'message',\s*message_id:/, '酒馆助手楼层变量读取应显式传入 message_id');
  assert.match(indexSrc, /getVariables\(\{\s*type:\s*'chat'\s*\}\)/, '应支持 chat 级变量读取兜底');
  assert.match(indexSrc, /m\.viewMode\s*===\s*'entry'/, '世界书更新重绘应覆盖已打开的 entry 详情视图');

  const orbSrc = source('orb.js');
  assert.equal((orbSrc.match(/parseFloat\(style\.padding(?:Left|Right|Top|Bottom)\)\s*\|\|\s*0/g) || []).length, 4, 'orb.js 四向安全区内边距应全部具备 || 0 防 NaN 保护');

  const capContract = JSON.parse(source('capability-contract.json'));
  const capSymbols = new Set((capContract.requirements || []).map(r => r.symbol));
  assert.ok(capSymbols.has('Mvu.getMvuData') && capSymbols.has('TavernHelper.getVariables'), 'capability-contract.json 应完整登记可选变量读取能力与降级说明');

  console.log('PASS: v1.2.4 全部边界缺陷与契约加固回归校验通过。');
}

console.log('\n=== 10. v1.2.5 插件总开关（双入口同步 / 后台休眠零扫描 / 悬浮小人半透明休眠态）校验 ===');
{
  assert.equal(DEFAULT_SETTINGS.pluginEnabled, true, '插件总开关默认应开启');
  assert.equal(mergeSettings({}).pluginEnabled, true, '旧版配置升级时插件总开关应无缝继承开启');
  assert.equal(mergeSettings({ pluginEnabled: false }).pluginEnabled, false, '应支持持久化保存关闭休眠态');
  assert.equal(mergeSettings({ pluginEnabled: 'off' }).pluginEnabled, true, '非法布尔输入应安全回退为开启');

  const indexSrc = source('index.js');
  assert.match(indexSrc, /async function setPluginEnabled\(/, '应提供统一的插件总开关状态切换函数');
  assert.match(indexSrc, /wblp-btn-toggle-plugin/, '酒馆原生扩展折叠面板应挂载插件总开关按钮');
  assert.match(indexSrc, /powerCard\(false\)/, '插件弹窗「设置与形象」页顶部应挂载同步总开关卡片');
  assert.match(indexSrc, /wblp-drawer-power-badge/, '酒馆扩展抽屉标题栏应支持显示已休眠徽章');
  assert.match(indexSrc, /setPluginEnabled:\s*enabled\s*=>\s*setPluginEnabled\(enabled\)/, '全局 API 应暴露 setPluginEnabled');

  const orbSrc = source('orb.js');
  assert.match(orbSrc, /root\.dataset\.dormant\s*=\s*String\(dormant\)/, 'orb.js 应同步写入 data-dormant 休眠属性');

  const cssSrc = source('style.css');
  assert.match(cssSrc, /#wblp-orb-root\[data-dormant="true"\]\s*#wblp-orb\s*img/, 'style.css 应提供悬浮小人半透明休眠样式与动画暂停');
  assert.match(cssSrc, /\.wblp-power-bar/, 'style.css 应提供双端总开关状态卡片样式');

  console.log('PASS: v1.2.5 插件总开关与悬浮小人休眠态契约校验通过。');
}

console.log('\n=== 11. v1.2.6 蓝灯空触发词大合集、YAML 多角色/街区档案、日语译名空格衍生与主描述兜底校验 ===');
{
  // 1) 成对括号修剪与含换行标题清洗
  assert.equal(trimQuotes('周边地图（选开）'), '周边地图（选开）', '半边括号后缀不应被削去右括号');
  assert.equal(trimQuotes('（选开）'), '选开');
  assert.deepEqual(parseEntryTitle('【工作人员】恶劣\n的性格和你'), {
    fullName: '【工作人员】恶劣的性格和你',
    category: '工作人员',
    display: '恶劣的性格和你',
  });

  // 2) 蓝灯空 keys 合集（模拟《CTE战队》主要角色 / 对手战队 / 世界观城市 / 周边地图 / 协议静默）
  const compositeEntries = [
    normalizeRawEntry({
      uid: 1,
      comment: '主要角色1',
      keys: [],
      constant: true,
      enabled: true,
      content: `<AI所扮演的主要角色1>\n### 魏月华\n- 信息：总教练\n- 性格：成熟稳重\n- 扮演重点：严禁无故发火\n### 魏星泽\n- 信息：辅助选手\n- 性格：阳光开朗`,
    }, '战队设定集', 0),
    normalizeRawEntry({
      uid: 2,
      comment: 'NPC角色（选开）',
      keys: [],
      constant: true,
      enabled: true,
      content: `### FOG战队\n总部位置：琅京\n成员简介：\n- 裴止：总教练，完美主义\n### LYNX战队\n总部位置：深州\n成员简介：\n林曜：总教练，理性冷静\n许嘉然：队长，ADC`,
    }, '战队设定集', 1),
    normalizeRawEntry({
      uid: 3,
      comment: '世界观背景',
      keys: [],
      constant: true,
      enabled: true,
      content: `## 重要城市：\n- 京港：国际化大都市。\n- 琅京：金融与地产重镇。\n## 重要集团：\n- 万城娱乐：国内头部娱乐电竞集团。\n- 盛世天瑞：头部金融集团。`,
    }, '战队设定集', 2),
    normalizeRawEntry({
      uid: 4,
      comment: '⚠️特殊助理《情感边界与职业尊重》协议（by小辞）',
      keys: [],
      constant: true,
      enabled: true,
      content: `<AI输出核心规范之《情感边界与职业尊重》协议>\n- AI必须严格遵守以下准则`,
    }, '战队设定集', 3),
  ];

  const cteDb = buildLoreDatabase(compositeEntries, {}, 'char::cte_mock');
  assert.equal(cteDb.entryMap.get('战队设定集::4').linkActive, false, '带 <AI输出核心规范之...> 头部的协议条目应自动静默');
  for (const kw of ['魏月华', '魏星泽', 'FOG战队', 'LYNX战队', '裴止', '林曜', '许嘉然', '京港', '琅京', '万城娱乐', '盛世天瑞']) {
    assert.ok(cteDb.aliasIndex.has(kw), `合集正文应自动提取子角色/子战队/子地点关键词：${kw}`);
  }
  assert.ok(!cteDb.aliasIndex.has('扮演重点') && !cteDb.aliasIndex.has('总部位置'), '属性字段名绝不应误提取为正文关键词');

  // 验证无项目符号的 "林曜：总教练..." 单人切片
  const npcPrep = prepareEntryContent(compositeEntries[1].content, { cleanPromptNoise: true });
  const linSlice = extractSubEntrySlice(npcPrep.text, '林曜', 'NPC角色（选开）');
  assert.equal(linSlice.matched, true);
  assert.ok(linSlice.sliceText.includes('林曜：总教练') && !linSlice.sliceText.includes('裴止'), '无前导符号角色词条应能精准单人切片');

  // 3) YAML 多角色与街区档案（模拟《桐生 泽》日语空格姓名衍生、中文排版与前置 - id: 切片）
  const yamlEntries = [
    normalizeRawEntry({
      uid: '__char_desc__',
      comment: '[角色档案] 桐生 泽',
      keys: ['桐生泽'],
      constant: true,
      enabled: true,
      content: `<character_card>\nbasic_info:\nname: 桐生 泽\nage: 24岁\noccupation:\n- 时尚男模与演员\n</character_card>`,
    }, '角色主描述', 0),
    normalizeRawEntry({
      uid: 10,
      comment: '【工作人员】恶劣\n的性格和你',
      keys: ['工作人员', '助理'],
      constant: false,
      enabled: true,
      content: `<恶劣的性格和你>\nwork_npcs:\n- id: 专属经纪人\nname: 佐藤 健一\nage: 38岁\nrole: 首席经纪人\nstory_hooks:\n- 掌握备用门禁\n- id: 御用造型总监\n  name: 高桥 理惠\n  age: 34岁\n  role: 特邀视觉总监\n  appearance: 酒红短发\n  story_hooks:\n    - 经手私服采购\ndynamic_staff_protocol:\nrule: 可按通告自然生成新人员\n</恶劣的性格和你>`,
    }, '日语都市书', 1),
    normalizeRawEntry({
      uid: 11,
      comment: '【地区】世界的哪个角落有你',
      keys: ['城市'],
      constant: false,
      enabled: true,
      content: `city_districts:\n· district_title: 1. 港区·南青山与表参道\n  brief_intro: 东京时尚心脏。\n  shops_and_landmarks:\n  · 【栖息地】南青山顶层复式公寓。\n· district_title: 4. 中目黑与天王洲湾岸\n  brief_intro: 摄影棚与录制基地集中。\n  shops_and_landmarks:\n  · 【工作】天王洲第一摄影棚。`,
    }, '日语都市书', 2),
  ];

  const ksDb = buildLoreDatabase(yamlEntries, {}, 'char::ks_mock');
  for (const kw of ['桐生 泽', '桐生泽', '佐藤 健一', '佐藤健一', '高桥 理惠', '高桥理惠', '南青山', '表参道', '中目黑', '天王洲湾岸', '天王洲']) {
    assert.ok(ksDb.aliasIndex.has(kw), `YAML 档案应自动提取并衍生紧凑关键词：${kw}`);
  }

  const staffPrep = prepareEntryContent(yamlEntries[1].content, { cleanPromptNoise: true });
  assert.ok(staffPrep.text.includes('**外貌特征**：酒红短发'), 'YAML 英文属性键应自动转换为可读中文字段');
  const takahashiSlice = extractSubEntrySlice(staffPrep.text, '高桥理惠', '恶劣的性格和你');
  assert.equal(takahashiSlice.matched, true);
  assert.ok(
    takahashiSlice.sliceText.includes('御用造型总监') &&
    takahashiSlice.sliceText.includes('经手私服采购') &&
    !takahashiSlice.sliceText.includes('佐藤') &&
    !takahashiSlice.sliceText.includes('可按通告自然生成'),
    '点击紧凑译名“高桥理惠”应包含前置身份定位与剧情线索，且不含相邻角色或尾部规则',
  );

  const distPrep = prepareEntryContent(yamlEntries[2].content, { cleanPromptNoise: true });
  const distSlice = extractSubEntrySlice(distPrep.text, '天王洲', '世界的哪个角落有你');
  assert.equal(distSlice.matched, true);
  assert.ok(distSlice.sliceText.includes('天王洲第一摄影棚') && !distSlice.sliceText.includes('南青山顶层复式公寓'), '点击派生核心地名“天王洲”应精准切出对应街区');

  console.log('PASS: v1.2.6 蓝灯合集提词、YAML 排版切片、日语译名空格衍生与主描述兜底全部通过。');
}

console.log('\n=== 12. v1.3.0 零 AI 设定关系图谱（星图排布 / 防剧透）与只读世界书体检 / Token 排行校验 ===');
{
  // 1) Token 估算边界校验
  assert.equal(estimateTokenCount(''), 0);
  assert.equal(estimateTokenCount('   \n\t  '), 0);
  const zhTok = estimateTokenCount('黑发褐瞳，常穿黑色正装与半高丝绸礼帽，气质温和而克制。');
  assert.ok(zhTok >= 15 && zhTok <= 30, `中文短句估算 Token 应在合理区间，实得 ${zhTok}`);
  const enTok = estimateTokenCount('The quick brown fox jumps over the lazy dog near the lighthouse.');
  assert.ok(enTok >= 12 && enTok <= 25, `英文句估算 Token 应在合理区间，实得 ${enTok}`);

  // 2) 关系图谱与防剧透校验
  const mockGraphEntries = [
    normalizeRawEntry({
      uid: 1, comment: '[人物] 克莱恩', keys: ['愚者'], constant: true, enabled: true,
      content: '来自廷根市的非凡者，与白银城长期保持隐秘联系。',
    }, '主书', 0),
    normalizeRawEntry({
      uid: 2, comment: '[地点] 廷根市', keys: ['廷根'], constant: false, enabled: true,
      content: '鲁恩王国城市，克莱恩曾在此度过一段平静时光。',
    }, '主书', 1),
    normalizeRawEntry({
      uid: 3, comment: '[地点] 白银城', keys: ['神弃之地'], constant: false, enabled: true,
      content: '永夜中的孤城，灯塔公会曾记录过关于此地的传闻。',
    }, '主书', 2),
    normalizeRawEntry({
      uid: 4, comment: '[势力] 灯塔公会', keys: ['守灯人'], constant: true, enabled: true,
      content: '由十二座岛屿守灯人组成的航路组织，暗中援助白银城。',
    }, '附加书', 3),
    normalizeRawEntry({
      uid: 5, comment: '[物品] 折角便笺', keys: ['便笺'], constant: false, enabled: true,
      content: '纸页背面只有两行提醒。',
    }, '附加书', 4),
    normalizeRawEntry({
      uid: 6, comment: '[InitVar] 变量初始化', keys: ['状态'], constant: true, enabled: true,
      content: '{"状态":"正常","克莱恩好感":10}',
    }, '主书', 5),
    normalizeRawEntry({
      uid: 7, comment: '角色档｜伊芙｜01表层', keys: ['伊芙'], constant: false, enabled: true,
      content: '廷根市来的安静学者。',
    }, '主书', 6),
    normalizeRawEntry({
      uid: 8, comment: '角色档｜伊芙｜02深层', keys: ['伊芙'], constant: false, enabled: true,
      content: '其实暗中隶属于灯塔公会核心议事团。',
    }, '主书', 7),
    // 用于体检撞车、空触发词、超重蓝灯、空正文校验
    normalizeRawEntry({
      uid: 9, comment: '[人物] 罗兰（王子）', keys: ['罗兰'], constant: false, enabled: true,
      content: '边陲小镇的蒸汽工业领主，与廷根市通商。',
    }, '主书', 8),
    normalizeRawEntry({
      uid: 10, comment: '[人物] 罗兰（收尾人）', keys: ['罗兰'], constant: false, enabled: true,
      content: '穿黑西装的收尾人。',
    }, '聊天书', 9),
    normalizeRawEntry({
      uid: 11, comment: '[地点] 沉钟灯塔', keys: [], constant: false, enabled: true,
      content: '外海废弃灯塔，只在退潮时现身。',
    }, '附加书', 10),
    normalizeRawEntry({
      uid: 12, comment: '[世界观] 漫长编年史', keys: ['编年史'], constant: true, enabled: true,
      content: '这是一段非常详尽的古老历史与世界法则记录。'.repeat(70),
    }, '主书', 11),
    normalizeRawEntry({
      uid: 13, comment: '[备注] 待补完占位', keys: ['占位'], constant: false, enabled: true,
      content: 'TODO',
    }, '主书', 12),
  ];

  const gDb = buildLoreDatabase(mockGraphEntries, {}, 'char::insight_mock');
  // 模拟好感度未达 2 阶门槛（防剧透开启）：伊芙只解锁 01表层，不应泄露出与灯塔公会的 02深层连边
  const lockedGraph = buildLoreRelationGraph(gDb, {
    charName: '星港测试',
    statData: { 伊芙: { 好感度: 10 } },
    lockAffectionSpoilers: true,
  });
  assert.ok(!lockedGraph.nodes.some(n => n.title.includes('InitVar')), '关系图谱应自动排除系统初始化条目');
  const kleinTingenEdge = lockedGraph.edges.find(e =>
    (e.source === '主书::1' && e.target === '主书::2') || (e.source === '主书::2' && e.target === '主书::1'),
  );
  assert.ok(kleinTingenEdge && kleinTingenEdge.mutual === true, '克莱恩与廷根市互相提及应识别为双向互提边');
  const eveNodeLocked = lockedGraph.nodes.find(n => n.title === '伊芙');
  assert.ok(eveNodeLocked, '多层级角色应合并为单个图谱节点');
  const eveLighthouseLocked = lockedGraph.edges.find(e =>
    (e.source === eveNodeLocked.id && e.target === '附加书::4') || (e.target === eveNodeLocked.id && e.source === '附加书::4'),
  );
  assert.equal(eveLighthouseLocked, undefined, '开启防剧透时未解锁深层里的关联绝不应泄露成图谱边');

  // 关闭防剧透后，伊芙深层里提及的灯塔公会连边应正确浮现
  const unlockedGraph = buildLoreRelationGraph(gDb, {
    charName: '星港测试',
    lockAffectionSpoilers: false,
  });
  const eveNodeUnlocked = unlockedGraph.nodes.find(n => n.title === '伊芙');
  const eveLighthouseUnlocked = unlockedGraph.edges.find(e =>
    (e.source === eveNodeUnlocked.id && e.target === '附加书::4') || (e.target === eveNodeUnlocked.id && e.source === '附加书::4'),
  );
  assert.ok(eveLighthouseUnlocked, '关闭防剧透或解锁深层后应出现伊芙与灯塔公会的关联边');

  // 搜索 1 跳星群扩展 + 仅看有关联筛选
  const searchGraph = buildLoreRelationGraph(gDb, { query: '灯塔公会' });
  assert.ok(searchGraph.nodes.some(n => n.title === '白银城'), '搜索节点应自动带上直连 1 跳邻居形成局部星群');
  const connOnly = buildLoreRelationGraph(gDb, { onlyConnected: true });
  assert.ok(connOnly.nodes.every(n => n.degree > 0), '开启仅看有关联后不应保留孤立节点');

  // 3) 确定性星图排布校验
  const layoutA = computeGraphLayout(lockedGraph.nodes, lockedGraph.edges, 680, 410);
  const layoutB = computeGraphLayout(lockedGraph.nodes, lockedGraph.edges, 680, 410);
  assert.deepEqual(
    layoutA.nodes.map(n => [n.id, n.x, n.y]),
    layoutB.nodes.map(n => [n.id, n.x, n.y]),
    '星图排布必须完全确定，多次计算坐标一致',
  );
  for (const n of layoutA.nodes) {
    assert.ok(Number.isFinite(n.x) && n.x >= 0 && n.x <= 680, `节点 X 坐标越界: ${n.x}`);
    assert.ok(Number.isFinite(n.y) && n.y >= 0 && n.y <= 410, `节点 Y 坐标越界: ${n.y}`);
  }
  assert.equal(computeGraphLayout([], []).nodes.length, 0);
  assert.equal(computeGraphLayout([lockedGraph.nodes[0]], []).nodes[0].x, 340);

  // 4) 只读世界书体检与 Token 排行校验
  const audit = auditWorldbookHealth(gDb.entries, { cardName: '星港测试', heavyConstantTokenThreshold: 800 });
  assert.equal(audit.totals.totalEntries, gDb.entries.length);
  assert.ok(audit.totals.constantTokens > 800, '超重常驻编年史应计入常驻蓝灯 Token 开销');
  assert.equal(audit.tokenRanking[0].title, '漫长编年史', 'Token 排行第一位应是最重的漫长编年史');
  assert.ok(audit.issues.emptySelectiveKeys.some(r => r.title === '沉钟灯塔'), '绿灯空触发词应检出《沉钟灯塔》');
  assert.ok(audit.issues.keyCollisions.some(c => c.keyword === '罗兰' && c.count === 2), '触发词撞车应检出两位罗兰');
  assert.ok(!audit.issues.keyCollisions.some(c => c.keyword === '伊芙'), '同一好感度分层角色组共用关键词不应误报为撞车');
  assert.ok(audit.issues.heavyConstants.some(r => r.title === '漫长编年史'), '超重常驻蓝灯应检出《漫长编年史》');
  assert.ok(audit.issues.emptyContents.some(r => r.title === '待补完占位'), '极短占位内容应被检出');
  const auditMd = formatAuditMarkdown(audit);
  assert.match(auditMd, /世界书体检与 Token 占用报告/);
  assert.match(auditMd, /漫长编年史/);
  assert.match(auditMd, /沉钟灯塔/);

  // 5) 真实《法奥斯学院》卡端到端关系图谱与体检烟测（确保 EJS 路由休眠角色不被误报为绿灯空触发词）
  if (process.env.WBLP_FAOS_CARD && fs.existsSync(process.env.WBLP_FAOS_CARD)) {
    const faosCard = JSON.parse(fs.readFileSync(process.env.WBLP_FAOS_CARD, 'utf8'));
    const rawCb = faosCard?.data?.character_book?.entries || [];
    const faosNorm = rawCb.map((r, i) => normalizeRawEntry(r, faosCard?.data?.character_book?.name || '法奥斯学院', i)).filter(Boolean);
    const faosDb = buildLoreDatabase(faosNorm, {}, 'char::faos_insight');
    const faosGraph = buildLoreRelationGraph(faosDb, { charName: '法奥斯学院' });
    const faosAudit = auditWorldbookHealth(faosDb.entries, { cardName: '法奥斯学院' });
    assert.ok(faosGraph.allNodeCount >= 5, '《法奥斯学院》关系图谱应包含主要设定节点');
    assert.ok(faosAudit.totals.activeTokens > 0, '《法奥斯学院》体检应正常计算 Token');
    assert.ok(faosAudit.totals.ejsRoutedCount >= 10, '《法奥斯学院》体检应正确识别 EJS 路由休眠角色条目');
    assert.ok(!faosAudit.issues.emptySelectiveKeys.some(r => r.isEjsRouted), 'EJS 路由条目绝不应误报为绿灯空触发词');
  }

  // 6) 界面静态契约校验
  const indexSrc = source('index.js');
  assert.match(indexSrc, /\['insight',\s*'图谱与体检',\s*'network'\]/, '顶栏应挂载第 4 个「图谱与体检」标签');
  assert.match(indexSrc, /function renderInsightView\(/, '应提供图谱与体检主渲染函数');
  assert.match(indexSrc, /openGraph:\s*\(\)\s*=>/, '公开 API 应提供 openGraph()');
  assert.match(indexSrc, /openAudit:\s*\(\)\s*=>/, '公开 API 应提供 openAudit()');
  const cssSrc = source('style.css');
  assert.match(cssSrc, /\.wblp-tabs\s*\{[^}]*repeat\(4,/, 'style.css 顶栏标签网格应适配 4 栏');
  assert.match(cssSrc, /\.wblp-graph-svg/, 'style.css 应包含星图画布样式');
  assert.match(cssSrc, /\.wblp-audit-kpis/, 'style.css 应包含体检指标卡样式');

  console.log('PASS: v1.3.0 零 AI 设定关系图谱与世界书体检 / Token 排行全部校验通过。');
}
