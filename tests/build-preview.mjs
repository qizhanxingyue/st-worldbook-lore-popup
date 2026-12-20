import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const css = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8');
const engineSrc = fs.readFileSync(path.join(rootDir, 'engine.js'), 'utf8')
  .replace(/^export\s+(const|function|class)\s+/gm, '$1 ');

const indexSrc = fs.readFileSync(path.join(rootDir, 'index.js'), 'utf8')
  .replace(/import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/engine\.js['"];?\s*/, '')
  .replace(/^export\s+(async\s+function|function)\s+/gm, '$1 ');

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>世界书档案弹层 · 本地离线交互沙盒</title>
  <style>
    :root {
      color-scheme: dark;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      background: #101218;
      color: #e4e7ef;
      font-family: "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
      display: flex;
      flex-direction: column;
    }
    .sandbox-banner {
      padding: 10px 18px;
      background: #181c26;
      border-bottom: 1px solid rgba(255, 255, 255, 0.1);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
    }
    .sandbox-banner strong { color: #e8c17a; }
    .sandbox-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .sb-btn {
      height: 32px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.18);
      background: #232938;
      color: #eef1f8;
      font-size: 12.5px;
      cursor: pointer;
    }
    .sb-btn:hover { background: #2e364a; }
    .sandbox-layout {
      flex: 1 1 auto;
      display: grid;
      grid-template-columns: minmax(0, 1fr) 360px;
      gap: 16px;
      max-width: 1260px;
      width: 100%;
      margin: 0 auto;
      padding: 16px;
    }
    @media (max-width: 900px) {
      .sandbox-layout { grid-template-columns: 1fr; }
    }
    .chat-panel, .side-panel {
      background: #161922;
      border: 1px solid rgba(255, 255, 255, 0.09);
      border-radius: 10px;
      padding: 16px;
    }
    .panel-heading {
      margin: 0 0 12px;
      font-size: 14px;
      font-weight: 700;
      color: #aeb7ca;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    #chat {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .mes {
      padding: 13px 15px;
      border-radius: 8px;
      background: #1d2230;
      border: 1px solid rgba(255, 255, 255, 0.06);
    }
    .mes.user-mes {
      background: #18232e;
      border-color: rgba(114, 166, 224, 0.18);
    }
    .mes-author {
      font-size: 12px;
      font-weight: 700;
      color: #96a2ba;
      margin-bottom: 6px;
    }
    .mes_text {
      font-size: 14.5px;
      line-height: 1.78;
      color: #e6e9f0;
    }
    .mes_text p { margin: 0 0 0.6em; }
    .mes_text p:last-child { margin-bottom: 0; }
    .inline-drawer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 8px 10px;
      background: #222838;
      border-radius: 6px;
      margin-bottom: 10px;
    }
    .menu_button {
      padding: 7px 10px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #262d3f;
      color: #eef1f7;
      font-size: 12.5px;
      cursor: pointer;
    }
    .menu_button:hover { background: #313a52; }
    .text_pole {
      padding: 5px 8px;
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.16);
      background: #10131b;
      color: #e8ecf5;
      font-family: inherit;
    }
    #bench-output {
      font-size: 12px;
      color: #9fd3a8;
    }
  </style>
  <style id="wblp-ext-css">
${css}
  </style>
</head>
<body>
  <div class="sandbox-banner">
    <div>
      <strong>本地离线预览沙盒</strong>（用于免开酒馆快速体验扩展界面与压测，在酒馆内可通过 GitHub 仓库链接一键安装）
      <span id="bench-output"></span>
    </div>
    <div class="sandbox-actions">
      <button type="button" class="sb-btn" id="btn-sim-wv">打开零 AI 世界观总结</button>
      <button type="button" class="sb-btn" id="btn-sim-upd">模拟检测到 GitHub 新版本</button>
      <button type="button" class="sb-btn" id="btn-sim-stream">模拟 AI 流式打字</button>
      <button type="button" class="sb-btn" id="btn-sim-1000">一键压测：1000 条世界书</button>
    </div>
  </div>

  <div class="sandbox-layout">
    <main class="chat-panel">
      <div class="panel-heading">
        <span>模拟酒馆聊天区（点击带下划线的词即可弹出设定）</span>
        <span id="mes_stop" hidden style="color:#f59e0b;font-size:12px;">● AI 正在流式生成中（画线已暂缓）…</span>
      </div>
      <div id="chat">
        <div class="mes user-mes" mesid="0" is_user="true">
          <div class="mes-author">玩家（用户楼层默认不画线）</div>
          <div class="mes_text"><p>我想打听一下克莱恩、白银城和茶棘的情报，另外现在的时间和状态怎么样？</p></div>
        </div>
        <div class="mes" mesid="1" is_user="false">
          <div class="mes-author">叙事者 · 第 1 层</div>
          <div class="mes_text">
            <p>薄雾笼罩着廷根市的街道。桌上的羊皮卷记录着<strong>克莱恩</strong>留下的笔记，旁边还夹着一页关于神弃之地深处“白银城”的残缺拓片。</p>
            <p>而在另一册跨界航海日志中，来自苍翠林苑的棘茶龙娘——茶棘正趴在吧台边打盹；哪怕只提到她的龙种名“棘茶龙”，也能直接唤出同一份角色档案。</p>
          </div>
        </div>
        <div class="mes" mesid="2" is_user="false">
          <div class="mes-author">叙事者 · 第 2 层（测试同名消歧与系统词防呆）</div>
          <div class="mes_text">
            <p>侍者低声提醒道：“店里有两位名叫罗兰的客人，点击‘罗兰’可以体验同名档案选择列表。至于你刚才随口问起的日常词‘时间’和系统初始化条目‘[InitVar]’，已被自动防呆静默，不会把普通句子画满虚线。”</p>
          </div>
        </div>
      </div>
    </main>

    <aside class="side-panel">
      <div class="panel-heading"><span>酒馆扩展设置面板预览</span></div>
      <div id="extensions_settings2"></div>
    </aside>
  </div>

  <script>
    (() => {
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
        }
      };

      const mockBooks = {
        '诡秘与星港联合设定集': {
          entries: {
            '101': {
              uid: 101,
              comment: '[核心人物] 克莱恩·莫雷蒂 / 愚者',
              key: ['塔罗会先生', '/^klein$/i'],
              constant: true,
              disable: false,
              content: '<% /* 这是一段给模板引擎看的 EJS 脚本，净读视图会自动隐藏 */ const seq = 9; %>\\n<!-- 内部防跑偏注释：不要剧透结局 -->\\n<character_profile>\\n<appearance>黑发褐瞳，常穿黑色正装与半高丝绸礼帽，气质温和而克制。</appearance>\\n<background>最初来自廷根市的值夜者小队，在灰雾之上召集塔罗会，亦与远在神弃之地的白银城保持着跨越迷雾的联系（点击本句中的“廷根市”或“白银城”可体验弹窗内直接互跳与返回）。</background>\\n</character_profile>\\n\\n【习惯细节】\\n- 重视家人与同伴，习惯在行动前做占卜确认风险\\n- 面对美食与经费账单时总有格外真实的生活气息'
            },
            '102': {
              uid: 102,
              comment: '【地点】廷根市',
              key: ['廷根', '水仙花街'],
              constant: false,
              disable: false,
              content: '鲁恩王国阿霍瓦郡的重要城市，拥有两所大学与繁忙的内河码头。\\n\\n- **代表街区**：水仙花街、铁十字街、佐特兰街\\n- **关联人物**：克莱恩曾在此开启非凡者生涯。'
            },
            '103': {
              uid: 103,
              comment: 'REGION｜白银城',
              key: ['六人议事团'],
              constant: false,
              disable: false,
              content: '位于神弃之地的孤立城邦，居民在永夜与闪电的夹缝中坚守了数千年。\\n\\n> “在黑暗里举起火把的人，终会看见灰雾之上的回应。”'
            },
            '104': {
              uid: 104,
              comment: 'CL-01｜茶棘',
              key: ['棘茶龙', '南侧·苍翠林苑'],
              constant: true,
              disable: false,
              content: '### 茶棘（棘茶龙娘）\\n栖息在苍翠林苑深处的慵懒龙娘，平时总是一副没睡醒的模样，一旦被打扰午睡就会同时释放麻痹、剧毒与烈焰三色吐息。\\n\\n1. 喜好：午后晒太阳、甜茶点心\\n2. 警戒度：起床气极重，请勿贸然戳她的龙角'
            },
            '105': {
              uid: 105,
              comment: '[人物] 罗兰（灰堡王子）',
              key: ['罗兰'],
              constant: false,
              disable: false,
              content: '边陲小镇的领主，热衷于用蒸汽机与化学知识改造领地工业。'
            },
            '106': {
              uid: 106,
              comment: '[人物] 罗兰（图书馆收尾人）',
              key: ['罗兰', '黑色噤默'],
              constant: false,
              disable: false,
              content: '自称平平无奇的九阶收尾人，总是穿着一身整洁的黑色西装与{{user}}闲聊都市奇谈。'
            },
            '901': {
              uid: 901,
              comment: '[InitVar] 变量初始化',
              key: ['时间', '状态'],
              constant: true,
              disable: false,
              content: '{"世界":{"时间":"黄昏","状态":"平静"}}'
            },
            '902': {
              uid: 902,
              comment: '系统规则',
              key: ['规则'],
              constant: true,
              disable: false,
              content: '禁止代替{{user}}说话或替玩家做决定。'
            }
          }
        }
      };

      const mockContext = {
        name1: '旅行者',
        name2: '沙盒测试卡',
        characterId: 0,
        characters: [
          {
            name: '沙盒测试卡',
            avatar: 'sandbox_card.png',
            data: {
              extensions: { world: '诡秘与星港联合设定集' }
            }
          }
        ],
        chat: [
          { is_user: true, mes: '我想打听一下克莱恩…' },
          { is_user: false, mes: '薄雾笼罩着廷根市的街道…' },
          { is_user: false, mes: '侍者低声提醒道…' }
        ],
        chatMetadata: {},
        extensionSettings: {},
        eventSource,
        event_types: {
          APP_READY: 'app_ready',
          CHAT_CHANGED: 'chat_id_changed',
          GENERATION_STARTED: 'generation_started',
          GENERATION_ENDED: 'generation_ended',
          GENERATION_STOPPED: 'generation_stopped',
          CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
          WORLDINFO_UPDATED: 'worldinfo_updated'
        },
        saveSettingsDebounced() {},
        getRequestHeaders() { return {}; }
      };

      window.SillyTavern = {
        getContext: () => mockContext
      };
      window.__SANDBOX_BOOKS__ = mockBooks;
      window.__SANDBOX_HAS_UPDATE__ = false;

      const realFetch = window.fetch ? window.fetch.bind(window) : null;
      window.fetch = async (url, opts) => {
        const u = String(url);
        if (u.includes('/api/worldinfo/get')) {
          const body = JSON.parse(opts.body || '{}');
          const book = mockBooks[body.name] || { entries: {} };
          return {
            ok: true,
            async json() { return book; }
          };
        }
        if (u.includes('/api/extensions/discover')) {
          return {
            ok: true,
            async json() {
              return [{ type: 'local', name: 'third-party/st-worldbook-lore-popup' }];
            }
          };
        }
        if (u.includes('/api/extensions/version')) {
          return {
            ok: true,
            async json() {
              return {
                currentBranchName: 'main',
                currentCommitHash: '0366f852788d950c5fa97284a42de5e1bce40d74',
                isUpToDate: !window.__SANDBOX_HAS_UPDATE__,
                remoteUrl: 'https://github.com/qizhanxingyue/st-worldbook-lore-popup.git'
              };
            }
          };
        }
        if (u.includes('raw.githubusercontent.com') && u.includes('manifest.json')) {
          return {
            ok: true,
            async json() {
              return { version: window.__SANDBOX_HAS_UPDATE__ ? '1.2.0' : '1.1.0' };
            }
          };
        }
        if (u.includes('/api/extensions/update')) {
          window.__SANDBOX_HAS_UPDATE__ = false;
          return {
            ok: true,
            async json() {
              return { shortCommitHash: '9a8b7c6', isUpToDate: true };
            }
          };
        }
        return realFetch ? realFetch(url, opts) : { ok: false };
      };
    })();
  </script>

  <script>
    (() => {
${engineSrc}

${indexSrc}

      onActivate();
    })();
  </script>

  <script>
    document.getElementById('btn-sim-wv')?.addEventListener('click', () => {
      window.WorldbookLorePopup.openWorldview('brief');
    });

    document.getElementById('btn-sim-upd')?.addEventListener('click', () => {
      window.__SANDBOX_HAS_UPDATE__ = true;
      void window.WorldbookLorePopup.checkUpdate();
    });

    document.getElementById('btn-sim-stream')?.addEventListener('click', () => {
      const ctx = window.SillyTavern.getContext();
      const chat = document.getElementById('chat');
      const stopIndicator = document.getElementById('mes_stop');
      const newId = ctx.chat.length;
      ctx.chat.push({ is_user: false, mes: '' });

      const mes = document.createElement('div');
      mes.className = 'mes streaming';
      mes.setAttribute('mesid', String(newId));
      mes.setAttribute('is_user', 'false');
      mes.innerHTML = '<div class="mes-author">叙事者 · 流式新楼层</div><div class="mes_text"><p></p></div>';
      chat.appendChild(mes);
      const p = mes.querySelector('p');

      stopIndicator.hidden = false;
      ctx.eventSource.emit('generation_started');

      const chunks = [
        '灰雾缓缓散开，',
        '愚者先生望向廷根市的方向，',
        '又翻开了记录着白银城与茶棘的档案册。',
        '（流式打字期间不插手 DOM，生成结束瞬间统一补齐可点击下划线！）'
      ];
      let idx = 0;
      const timer = setInterval(() => {
        if (idx < chunks.length) {
          p.textContent += chunks[idx++];
        } else {
          clearInterval(timer);
          mes.classList.remove('streaming');
          stopIndicator.hidden = true;
          ctx.eventSource.emit('generation_ended');
        }
      }, 360);
    });

    document.getElementById('btn-sim-1000')?.addEventListener('click', async () => {
      const entries = { ...window.__SANDBOX_BOOKS__['诡秘与星港联合设定集'].entries };
      for (let i = 1; i <= 1000; i++) {
        entries['bench_' + i] = {
          uid: 10000 + i,
          comment: '【压测分卷·第' + i + '号超长设定标题用于测试前缀字典树零切片开销表现】星港特遣档案员' + i + '号',
          key: ['特遣员' + i + '号', '第' + i + '观测站'],
          constant: i % 3 === 0,
          disable: false,
          content: '这是第 ' + i + ' 条压测世界书设定。关联地点：廷根市、白银城。'
        };
      }
      window.__SANDBOX_BOOKS__['诡秘与星港联合设定集'].entries = entries;

      const t0 = performance.now();
      await window.WorldbookLorePopup.reload();
      const elapsed = (performance.now() - t0).toFixed(2);
      const stats = window.WorldbookLorePopup.getStats();
      document.getElementById('bench-output').textContent =
        '｜实测完成：已载入 ' + stats.totalEntries + ' 条世界书（' + stats.keywordCount + ' 个触发词），建树+全页扫描总耗时 ' + elapsed + ' ms';
    });
  </script>
</body>
</html>
`;

const outPath = path.join(rootDir, 'preview.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`Built offline preview sandbox: ${outPath}`);
