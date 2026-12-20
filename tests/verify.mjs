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
  prepareEntryContent,
  parseEntryTitle,
  compareSemver,
  buildWorldviewSummary,
  formatWorldviewMarkdown,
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
  assert.equal(MASCOT_COUNT, 12);
  assert.equal(MASCOT_NAMES.length, 12);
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
  assert.equal(files.size, MASCOT_COUNT, '应提供十二张不同形象');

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
  const orbDefaults = { mascotId: 1, mascotRandom: false, orbEnabled: true, orbSize: 'medium', orbX: 1, orbY: 0.7, orbTucked: false };
  for (const [key, value] of Object.entries(orbDefaults)) {
    assert.equal(migrated[key], value);
    assert.equal(mergeSettings({ [key]: null })[key], value);
  }
  const saved = { mascotId: 12, mascotRandom: true, orbEnabled: false, orbSize: 'small', orbX: 0, orbY: 0, orbTucked: true };
  for (const [key, value] of Object.entries(saved)) assert.equal(mergeSettings(saved)[key], value);
  for (const mascotId of [0, 13, 1.5, '12', NaN]) assert.equal(mergeSettings({ mascotId }).mascotId, 1);
  const clamped = mergeSettings({ orbSize: 'invalid', orbX: -8, orbY: 2, orbTucked: 'false' });
  assert.equal(clamped.orbSize, 'medium');
  assert.equal(clamped.orbX, 0);
  assert.equal(clamped.orbY, 1);
  assert.equal(clamped.orbTucked, false);
  assert.equal(mergeSettings({ orbY: Infinity }).orbY, 0.7);
  assert.notEqual(mergeSettings(DEFAULT_SETTINGS).cardProfiles, DEFAULT_SETTINGS.cardProfiles);
  console.log('PASS: 清单、离线脚本语法、十二款 WebP、配置兼容与边界校验通过。');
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
