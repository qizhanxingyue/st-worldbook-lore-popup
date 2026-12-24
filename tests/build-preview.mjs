import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MASCOT_COUNT } from '../engine.js';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(path.join(rootDir, file), 'utf8');
const { version } = JSON.parse(read('manifest.json'));
const mascots = Array.from({ length: MASCOT_COUNT }, (_, index) => {
  const file = path.join(rootDir, 'assets', 'mascots', 'mascot-' + (index + 1) + '.webp');
  return 'data:image/webp;base64,' + fs.readFileSync(file).toString('base64');
});

// 只为离线单页展开项目自身的具名导入和导出。酒馆仍直接加载原始 ES 模块。
function inlineModule(file) {
  return read(file)
    .replace(/^import\s*\{[^}]*\}\s*from\s*['"]\.\/(?:engine|orb)\.js['"];?[ \t]*$/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/gm, '')
    .replace(/\bimport\.meta\.url\b/g, 'document.baseURI')
    .replace(/<\/script/gi, '<\\/script');
}

function installMockHost(localVersion) {
  const listeners = new Map();
  const eventSource = {
    on(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
    },
    once(evt, fn) {
      const wrap = (...args) => { eventSource.removeListener(evt, wrap); fn(...args); };
      eventSource.on(evt, wrap);
    },
    removeListener(evt, fn) {
      listeners.get(evt)?.delete(fn);
    },
    emit(evt, ...args) {
      for (const fn of [...(listeners.get(evt) || [])]) fn(...args);
    },
  };

  const primary = '诡秘与星港联合设定集';
  const secondary = '航海见闻录';
  const chatBook = '雾港来信与北方群岛联合考察团的第七次远洋档案 - 2026-12-20@10h17m35s601ms';
  const globalBook = '星港图书馆';
  const mockBooks = {
    [primary]: {
      entries: {
        '101': {
          uid: 101, comment: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
          key: ['塔罗会先生', '/^klein$/i'], constant: true,
          content: '<% const seq = 9; %>\n<!-- 注释仅在原文展示 -->\n<character_profile>\n<appearance>黑发褐瞳，常穿黑色正装与半高丝绸礼帽，气质温和而克制。</appearance>\n<background>最初来自廷根市的值夜者小队，在灰雾之上召集塔罗会，与远在神弃之地的白银城保持着联系。</background>\n</character_profile>\n\n【习惯细节】\n- 重视家人与同伴，习惯在行动前占卜确认风险。\n- 喜欢美食，对每一笔开支都记得很清楚。',
        },
        '102': {
          uid: 102, comment: '【地点】廷根市', key: ['廷根', '水仙花街'], constant: false,
          content: '鲁恩王国阿霍瓦郡的重要城市，拥有两所大学与繁忙的内河码头。\n\n- **代表街区**：水仙花街、铁十字街、佐特兰街\n- **关联人物**：克莱恩曾在此开启非凡者生涯。',
        },
        '103': {
          uid: 103, comment: 'REGION｜白银城', key: ['六人议事团'], constant: false,
          content: '位于神弃之地的孤立城邦，居民在永夜与闪电的夹缝中坚守了数千年。\n\n> 在黑暗里举起火把的人，终会看见灰雾之上的回应。',
        },
        '104': {
          uid: 104, comment: 'CL-01｜茶棘', key: ['棘茶龙', '南侧·苍翠林苑'], constant: true,
          content: '### 茶棘（棘茶龙娘）\n栖息在苍翠林苑深处的龙娘。平时总是一副没睡醒的模样，午睡被打断时偶尔会从鼻尖喷出火星。\n\n1. 喜好：午后晒太阳、甜茶点心\n2. 警戒度：不要在她睡着时碰龙角。',
        },
        '105': {
          uid: 105, comment: '[人物] 罗兰（灰堡王子）', key: ['罗兰'], constant: false,
          content: '边陲小镇的领主，热衷于用蒸汽机与化学知识改造领地工业。',
        },
        '901': {
          uid: 901, comment: '[InitVar] 变量初始化', key: ['时间', '状态'], constant: true,
          content: '{"世界":{"时间":"黄昏","状态":"平静"}}',
        },
        '902': {
          uid: 902, comment: '系统规则', key: ['规则'], constant: true,
          content: '禁止代替{{user}}说话或替玩家做决定。',
        },
        '903': {
          uid: 903, comment: '[地点] 旧渡口', key: ['渡口'], disable: true,
          content: '白银城外的一处旧渡口，早已不再通航。',
        },
      },
    },
    [secondary]: {
      entries: {
        '201': {
          uid: 201, comment: '[世界观] 雾潮纪元', key: ['雾潮'], constant: true,
          content: '百年前，海面升起的雾潮切断了北方航线。如今只有在月缺之夜，灯塔之间的航道才会短暂重现。',
        },
        '202': {
          uid: 202, comment: '[势力] 灯塔公会', key: ['守灯人'], constant: true,
          content: '灯塔公会由十二座岛屿的守灯人组成，负责在夜航时点亮航路。\n- 总部：星港东岸\n- 盟友：白银城',
        },
        '203': {
          uid: 203, comment: '[物品] 月相罗盘', key: ['银罗盘'], constant: false,
          content: JSON.stringify({ name: '月相罗盘', description: '只在月光下指出安全航路的银制罗盘。', equipment: { 材质: '陨银与青铜', 持有者: '灯塔公会' } }, null, 2),
        },
        '204': {
          uid: 204, comment: '折角的便笺', key: ['便笺'], constant: false,
          content: '纸页背面只有两行字。\n\n> 天亮前，别忘了桌上的那壶茶。',
        },
        '205': {
          uid: 205, comment: '[人物] 夜航执事合集', key: ['维德', '玛门'], constant: false,
          content: '- 维德「夜枭」：情报执事\n\n外貌: 银灰短发，肩头总停着一只报信渡鸦。\n\n性格: 沉稳寡言，掌管灯塔公会暗线密信，常与廷根市情报网往来。\n\n- 玛门「金秤」：账房总管\n\n外貌: 金色短发，随身携带一枚旧算盘与怀表。\n\n性格: 笑面迎人，精通雾潮航路贸易。',
        },
        '206': {
          uid: 206, comment: '[地点] 沉钟灯塔', key: [], constant: false,
          content: '位于星港外海的废弃古灯塔，只在雾潮退去时短暂露出塔尖，相传灯塔公会最早便建于此处。',
        },
      },
    },
    [chatBook]: {
      entries: {
        '106': {
          uid: 106, comment: '[人物] 罗兰（图书馆收尾人）', key: ['罗兰', '黑色噤默'], constant: false,
          content: '自称平平无奇的九阶收尾人，总是穿着一身整洁的黑色西装与{{user}}闲聊都市奇谈。',
        },
      },
    },
    [globalBook]: {
      entries: {
        '301': {
          uid: 301, comment: '[地点] 星港图书馆', key: ['图书馆'], constant: true,
          content: '一座依海而建的旧图书馆，最顶层存放着远洋船队带回的航海日志。',
        },
      },
    },
  };
  const storageKey = 'wblp.preview.settings.v1';
  let settings = {};
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) settings = saved;
  } catch { /* 部分浏览器禁止 file: 页面读取本地存储，仍可体验当前会话。 */ }

  const mockContext = {
    name1: '旅行者',
    name2: '雾港来信',
    characterId: 0,
    characters: [{
      name: '雾港来信', avatar: 'sandbox_card.png',
      data: { extensions: { world: primary } },
    }],
    chat: [...document.querySelectorAll('#chat .mes')].map(floor => ({
      is_user: floor.getAttribute('is_user') === 'true',
      mes: floor.querySelector('.mes_text').textContent,
    })),
    chatMetadata: { world_info: chatBook },
    worldInfo: { charLore: [{ name: 'sandbox_card.png', extraBooks: [secondary] }], globalSelect: [globalBook] },
    extensionSettings: settings,
    eventSource,
    event_types: {
      APP_READY: 'app_ready', CHAT_CHANGED: 'chat_id_changed',
      GENERATION_STARTED: 'generation_started', GENERATION_ENDED: 'generation_ended',
      GENERATION_STOPPED: 'generation_stopped', STREAM_TOKEN_RECEIVED: 'stream_token_received',
      CHARACTER_MESSAGE_RENDERED: 'character_message_rendered', MESSAGE_RECEIVED: 'message_received',
      WORLDINFO_UPDATED: 'worldinfo_updated',
    },
    saveSettingsDebounced() {
      try { localStorage.setItem(storageKey, JSON.stringify(mockContext.extensionSettings)); } catch {}
    },
    getRequestHeaders() { return {}; },
  };

  window.SillyTavern = { getContext: () => mockContext };
  window.__SANDBOX_BOOKS__ = mockBooks;
  window.__SANDBOX_HAS_UPDATE__ = false;

  // 仅在预览中模拟宿主响应。所有请求均留在本页，包括更新检查。
  const pendingVersion = localVersion.replace(/\d+$/, part => String(Number(part) + 1));
  let hash = '225f359a8010e1881db4d4024ae521f0c6282a0a';
  window.fetch = async (url, opts = {}) => {
    const u = String(url);
    const json = (value, status = 200) => ({ ok: status === 200, status, async json() { return value; } });
    if (u.includes('/api/worldinfo/get')) {
      const body = JSON.parse(opts.body || '{}');
      return json(mockBooks[body.name] || { entries: {} });
    }
    if (u.includes('/api/extensions/discover')) {
      return json([{ type: 'local', name: 'third-party/st-worldbook-lore-popup' }]);
    }
    if (u.includes('/api/extensions/version')) {
      return json({
        currentBranchName: 'main', currentCommitHash: hash,
        isUpToDate: !window.__SANDBOX_HAS_UPDATE__,
        remoteUrl: 'https://github.com/qizhanxingyue/st-worldbook-lore-popup.git',
      });
    }
    if (u.includes('manifest.json')) {
      return json({ version: window.__SANDBOX_HAS_UPDATE__ ? pendingVersion : localVersion });
    }
    if (u.includes('/api/extensions/update')) {
      window.__SANDBOX_HAS_UPDATE__ = false;
      hash = '9a8b7c6';
      return json({ shortCommitHash: hash, isUpToDate: true });
    }
    return json({}, 404);
  };
}

function bindPreview() {
  const byId = id => document.getElementById(id);
  const ctx = window.SillyTavern.getContext();
  const api = window.WorldbookLorePopup;
  const status = byId('bench-output');
  byId('btn-sim-dir').addEventListener('click', () => api.openDirectory());
  byId('btn-sim-wv').addEventListener('click', () => api.openWorldview('brief'));
  byId('btn-sim-graph').addEventListener('click', () => api.openGraph());
  byId('btn-sim-audit').addEventListener('click', () => api.openAudit());
  byId('btn-sim-upd').addEventListener('click', async () => {
    window.__SANDBOX_HAS_UPDATE__ = true;
    await api.checkUpdate();
    status.textContent = '模拟更新已就绪，可在设置中体验更新流程。';
  });
  const stream = byId('btn-sim-stream');
  stream.addEventListener('click', () => {
    if (stream.disabled) return;
    stream.disabled = true;
    const id = ctx.chat.length;
    const floor = { is_user: false, mes: '' };
    ctx.chat.push(floor);
    const message = document.createElement('div');
    message.className = 'mes streaming';
    message.setAttribute('mesid', String(id));
    message.setAttribute('is_user', 'false');
    const author = document.createElement('div');
    author.className = 'mes-author';
    author.textContent = '叙事者';
    const content = document.createElement('div');
    content.className = 'mes_text';
    const p = document.createElement('p');
    content.appendChild(p);
    message.append(author, content);
    byId('mes_stop').hidden = false;
    ctx.eventSource.emit('generation_started');
    byId('chat').appendChild(message);
    const chunks = ['灰雾缓缓散开。', '愚者先生望向廷根市，', '又翻开了记录着白银城与茶棘的档案册。', '纸页深处，夹着一封灯塔公会的来信。'];
    const timer = setInterval(() => {
      if (chunks.length) {
        floor.mes += chunks.shift();
        p.textContent = floor.mes;
        return;
      }
      clearInterval(timer);
      message.classList.remove('streaming');
      byId('mes_stop').hidden = true;
      stream.disabled = false;
      ctx.eventSource.emit('generation_ended');
    }, 380);
  });
  const bench = byId('btn-sim-1000');
  bench.addEventListener('click', async () => {
    bench.disabled = true;
    try {
      const book = window.__SANDBOX_BOOKS__[ctx.characters[0].data.extensions.world];
      for (let i = 1; i <= 1000; i++) {
        book.entries['bench_' + i] = {
          uid: 10000 + i,
          comment: '【压测分卷·第' + i + '号超长设定标题用于测试前缀字典树零切片开销表现】星港特遣档案员' + i + '号',
          key: ['特遣员' + i + '号', '第' + i + '观测站'],
          constant: i % 3 === 0, disable: false,
          content: '这是第 ' + i + ' 条压测世界书设定。关联地点为廷根市、白银城。',
        };
      }
      const start = performance.now();
      await api.reload();
      const elapsed = (performance.now() - start).toFixed(1);
      const stats = api.getStats();
      status.textContent = '实收 ' + stats.totalEntries + ' 条档案，' + stats.keywordCount + ' 个关键词，重载耗时 ' + elapsed + ' 毫秒。';
    } finally {
      bench.disabled = false;
    }
  });

  // 模拟酒馆原生折叠抽屉，包含键盘操作。
  const drawer = byId('extensions_settings2');
  const header = drawer.querySelector('.inline-drawer-toggle');
  if (header) {
    header.tabIndex = 0;
    header.setAttribute('role', 'button');
    header.setAttribute('aria-expanded', 'true');
    header.addEventListener('click', () => {
      const panel = drawer.querySelector('.inline-drawer-content');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      header.setAttribute('aria-expanded', String(!panel.hidden));
    });
    header.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      header.click();
    });
  }
}

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>世界书档案弹层 · 离线预览</title>
<style>
:root {color-scheme:dark}
body {
  margin:0; color:#dce2ee; background-color:#101322;
  background-image:radial-gradient(ellipse at 75% 3%,#3538676b,transparent 56%),radial-gradient(ellipse at 10% 88%,#25364559,transparent 62%);
  background-attachment:fixed;
  font:15px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  --sb-ink:#e6c891; --sb-muted:#abb6cd; --sb-stroke:#8d9cc734;
  --sb-serif:"Songti SC","Noto Serif SC","STSong","SimSun",serif;
}
.sb-page,.sb-page *,.sb-page *::before,.sb-page *::after {box-sizing:border-box;min-width:0}
.sb-page [hidden]{display:none!important}
.sb-page {margin:auto;width:min(100%,1110px);padding:20px clamp(15px,4vw,48px) 50px;overflow-wrap:anywhere}
.sb-page button,.sb-page .menu_button {
  color:inherit;font:inherit;min-height:40px;background:#282f49;border:1px solid #8499c644;
  border-radius:6px;cursor:pointer;padding:6px 14px;font-size:14px;
  transition:background .15s,border-color .15s;
}
.sb-page button:not(:disabled):hover,.sb-page .menu_button:hover {border-color:#e8c59199;background:#393f56}
.sb-page button:focus-visible,.sb-page .inline-drawer-toggle:focus-visible {outline:2px solid #edc489;outline-offset:3px}
.sb-page button:disabled {opacity:.55;cursor:wait}
.sb-banner {display:flex;justify-content:space-between;align-items:center;gap:10px;min-height:44px;color:var(--sb-muted);font-size:13px;border-bottom:1px solid var(--sb-stroke);padding-bottom:15px}
.sb-banner>div {display:flex;align-items:center;gap:10px}
.sb-banner svg {width:31px;height:31px;flex:none;color:var(--sb-ink)}
.sb-banner strong {letter-spacing:.08em;color:#eee7d8;font-size:16px}
.sb-intro {position:relative;isolation:isolate;padding:36px 0}
.sb-intro h1 {margin:0;font-family:var(--sb-serif);line-height:1.3;font-size:clamp(28px,4vw,42px);letter-spacing:.1em;color:#f2dfb8}
.sb-intro p {margin:11px 0 20px;color:#b9c1d8;font-size:14px}
.sb-actions {display:flex;flex-wrap:wrap;gap:10px}
.sb-actions button {min-height:43px;padding-inline:22px}
.sb-actions #btn-sim-dir {background:linear-gradient(130deg,#ecd2a5,#dfb771);border-color:#e7c58a;color:#241e20;font-weight:650}
.sb-actions #btn-sim-dir:hover {background:#efd6a8}
.sb-orbits {position:absolute;right:0;top:8px;width:45%;max-height:100%;color:#e2c086;z-index:-1;pointer-events:none}
.sb-layout {display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,33%);align-items:start;gap:18px}
.sb-panel {background:linear-gradient(132deg,#212841,#181d31);border:1px solid var(--sb-stroke);border-radius:12px;padding:18px 22px;box-shadow:inset 0 1px 0 #e5cd9a0c}
.sb-panel h2 {display:flex;align-items:center;gap:10px;font-size:17px;letter-spacing:.08em;color:#efe0c4;margin:0 0 10px;font-family:var(--sb-serif)}
.sb-panel h2:before {content:"";height:8px;width:8px;transform:rotate(45deg);border:1px solid #e1c281;box-shadow:inset 0 0 0 2px #22293e;background:#e1c281}
.sb-chat h2 {border-bottom:1px solid var(--sb-stroke);padding-bottom:14px;margin-bottom:0}
.sb-chat .mes {padding:16px 0}
.sb-chat .mes:last-child {padding-bottom:5px}
.sb-chat .mes+.mes {border-top:1px dashed var(--sb-stroke)}
.sb-chat .mes-author {margin:0 0 6px;color:var(--sb-ink);font-weight:600;font-size:13px;letter-spacing:.12em}
.sb-chat .user-mes .mes-author {color:#95bded}
.sb-chat .user-mes .mes_text {color:#c2cde4}
.sb-chat .mes_text {line-height:1.95}
.sb-chat .mes_text p {margin:0}
.sb-chat .mes_text p+p {margin-top:.55em}
.sb-page #mes_stop {color:var(--sb-muted);font:12px/1.35 system-ui,sans-serif;margin-left:auto;letter-spacing:0}
.sb-page aside {display:grid;gap:16px}
.sb-tools {display:flex;flex-wrap:wrap;gap:8px}
.sb-tools button {font-size:13px;padding:7px 9px;flex:1 1 auto;white-space:nowrap}
.sb-notes {font-size:13px;line-height:1.8;color:var(--sb-muted);margin:8px 0 14px}
.sb-page #bench-output:not(:empty) {display:block;margin-top:12px;color:#b9ddcb;font-size:13px}
.sb-page .inline-drawer-header {display:flex;align-items:center;gap:7px;justify-content:space-between;cursor:pointer;font-size:14px;min-height:40px}
.sb-page .inline-drawer-header:after {content:"";width:7px;height:7px;flex:none;border:solid #ccae77;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.sb-page .inline-drawer-header[aria-expanded="false"]:after {transform:rotate(-45deg)}
.sb-page .inline-drawer-content {padding-block:6px}
@media(max-width:860px){
  .sb-layout {grid-template-columns:1fr}
  .sb-intro {padding:28px 0}
  .sb-orbits {opacity:.46}
}
@media(max-width:600px){
  .sb-page {padding-top:max(10px,env(safe-area-inset-top));padding-bottom:max(56px,env(safe-area-inset-bottom))}
  .sb-banner {padding-bottom:10px}
  .sb-banner strong {font-size:14px}
  .sb-banner>div {gap:7px}
  .sb-banner svg {width:25px}
  .sb-intro {padding:23px 0}
  .sb-intro p {margin:10px 0 15px}
  .sb-orbits {width:40%;top:0;opacity:.22}
  .sb-actions {gap:8px}
  .sb-actions button {flex:1;padding:7px 5px}
  .sb-panel {padding:14px 16px}
  .sb-chat .mes {padding:13px 0}
  .sb-chat .mes_text {font-size:14px}
}
</style>
<style id="wblp-ext-css">
${read('style.css')}
</style>
</head>
<body>
<div class="sb-page">
  <div class="sb-banner" id="top-bar">
    <div>
      <svg viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true">
        <path d="M2 9q9 0 16 6 7-6 16-6v17q-9 0-16 6-7-6-16-6zM18 15v17M6 6q6 0 9 3M30 6q-6 0-9 3"/>
        <path fill="currentColor" d="M18 1l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" stroke="none"/>
      </svg>
      <strong>世界书档案弹层</strong>
    </div>
    <span>离线预览 · v${version}</span>
  </div>
  <div class="sb-intro">
    <svg class="sb-orbits" viewBox="0 0 470 216" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id="sb-halo"><stop stop-color="#ebbc6e" stop-opacity=".26"/><stop offset="1" stop-color="#ebbc6e" stop-opacity="0"/></radialGradient>
        <path id="sb-star" d="M0-9L1.7-1.7 8 0 1.7 1.7 0 9 -1.7 1.7 -8 0 -1.7-1.7Z" fill="currentColor"/>
        <pattern id="sb-ticks" width="95" height="54" patternUnits="userSpaceOnUse"><circle cx="4" cy="21" r="1" fill="#f6e8c8"/><circle cx="44" cy="9" r=".8" fill="#b3cdea"/><circle cx="77" cy="43" r="1.2" fill="#b3cdea"/></pattern>
      </defs>
      <rect width="470" height="216" fill="url(#sb-ticks)" opacity=".55"/>
      <circle cx="274" cy="105" r="107" fill="url(#sb-halo)"/>
      <g stroke="currentColor" stroke-width=".9">
        <circle cx="274" cy="105" r="89" opacity=".45"/>
        <circle cx="274" cy="105" r="83" stroke-dasharray="1 6" stroke-width="4" opacity=".54"/>
        <circle cx="274" cy="105" r="63" opacity=".6"/>
        <path d="M274 5V205M175 105H373M211 42L337 168M211 168L337 42" opacity=".48"/>
        <ellipse cx="245" cy="107" rx="219" ry="43" transform="rotate(-17 245 107)" opacity=".55"/>
        <path d="M42 138L101 65 158 92 205 48M337 168L408 126 450 168" opacity=".44"/>
      </g>
      <g fill="currentColor">
        <path d="M295 67a43 43 0 1 0 21 50 35 35 0 1 1-21-50z" opacity=".92"/>
        <use href="#sb-star" x="101" y="65"/><use href="#sb-star" x="158" y="92"/><use href="#sb-star" x="408" y="126"/>
        <use href="#sb-star" x="274" y="16"/><use href="#sb-star" x="274" y="194"/>
        <use href="#sb-star" x="299" y="93"/><use href="#sb-star" x="359" y="105"/>
        <circle cx="43" cy="138" r="2.5"/><circle cx="205" cy="48" r="2"/><circle cx="450" cy="168" r="2.5"/>
      </g>
    </svg>
    <h1>雾港来信</h1>
    <p>点选正文中的画线词查阅设定，或点悬浮小人打开档案目录。</p>
    <div class="sb-actions">
      <button type="button" id="btn-sim-dir">打开档案目录</button>
      <button type="button" id="btn-sim-wv">世界观总结</button>
      <button type="button" id="btn-sim-graph">设定关系网</button>
      <button type="button" id="btn-sim-audit">体检与 Token</button>
    </div>
  </div>
  <div class="sb-layout">
    <main class="sb-panel sb-chat">
      <h2>酒馆对话 <span id="mes_stop" hidden>生成中，暂缓画线</span></h2>
      <div id="chat">
        <div class="mes user-mes" mesid="0" is_user="true">
          <div class="mes-author">旅行者</div>
          <div class="mes_text"><p>我循着信上的地址来到港口。克莱恩说，去白银城的船今晚启航？</p></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes-author">叙事者</div>
          <div class="mes_text">
            <p>廷根市的钟声刚落，薄雾里亮起十二盏引航灯。柜台上压着<strong>克莱恩</strong>的笔记，书页间夹着一张白银城的拓片。</p>
            <p>守灯人把月相罗盘轻轻推到你面前。“等雾潮退了再走。今晚这条船，连灯塔公会都不敢担保。”</p>
          </div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="mes-author">叙事者</div>
          <div class="mes_text"><p>茶棘从吧台上抬起头。她翻开那张折角的便笺，指着落款笑了。“罗兰？这里有两位罗兰，你找的是哪一位？若是问航路账目，倒是可以顺便去见见维德或玛门。”</p></div>
        </div>
      </div>
    </main>
    <aside>
      <div class="sb-panel">
        <h2>悬浮窗操作</h2>
        <p class="sb-notes">拖动后自动贴边。贴边时长按半秒即可收起或展开。隐藏后可从下方的扩展菜单找回。</p>
        <div id="extensions_settings2"></div>
      </div>
      <div class="sb-panel">
        <h2>模拟操作</h2>
        <p class="sb-notes">只使用本页示例数据，模拟更新不会下载文件。</p>
        <div class="sb-tools">
          <button type="button" id="btn-sim-upd">模拟新版</button>
          <button type="button" id="btn-sim-stream">流式回复</button>
          <button type="button" id="btn-sim-1000">千条压测</button>
        </div>
        <span id="bench-output" role="status"></span>
      </div>
    </aside>
  </div>
</div>
<script>
window.__WBLP_PREVIEW_MASCOTS__ = ${JSON.stringify(mascots)};
(${installMockHost})(${JSON.stringify(version)});
</script>
<script>
(() => {
  'use strict';
${inlineModule('engine.js')}

${inlineModule('orb.js')}

${inlineModule('index.js')}

  onActivate();
})();
</script>
<script>
(${bindPreview})();
</script>
</body>
</html>
`;

const outPath = path.join(rootDir, 'preview.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log('已生成离线预览 ' + outPath);
