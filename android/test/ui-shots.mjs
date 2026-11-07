/**
 * 新版界面截图 + 布局自检（Chrome CDP，393×852 @3x 手机视口）
 * 用法：node android\test\ui-shots.mjs <端口> <输出目录>
 * 依赖：项目自带 node_modules/ws
 */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const WebSocket = require('F:\\Online-Gobang-main\\Online-Gobang-main\\node_modules\\ws');

const port = Number(process.argv[2] || 8123);
const outDir = process.argv[3] || 'build/ui';
const pageUrl = `http://127.0.0.1:${port}/www/index.html`;
fs.mkdirSync(outDir, { recursive: true });

const DEVICE = { width: 393, height: 852, deviceScaleFactor: 3, mobile: true };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const problems = [];
const errors = [];

async function main() {
    const res = await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' });
    const target = await res.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });

    let id = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const msgId = ++id;
        pending.set(msgId, { resolve, reject });
        ws.send(JSON.stringify({ id: msgId, method, params }));
    });

    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id && pending.has(msg.id)) {
            const { resolve, reject } = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
            return;
        }
        if (msg.method === 'Runtime.exceptionThrown') {
            const d = msg.params.exceptionDetails;
            errors.push(`exception: ${d.text} ${d.exception && d.exception.description ? d.exception.description : ''}`.trim());
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
            errors.push('console: ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
        }
    });

    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    await send('Runtime.enable');
    await send('Page.enable');
    // 关掉缓存，避免测到上一版 index.html / app.css
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    // 显式导航（headless 的 /json/new 有时只开着 about:blank）
    await send('Page.navigate', { url: pageUrl });
    for (let i = 0; i < 40; i++) {
        const ready = await send('Runtime.evaluate', { expression: `document.readyState === 'complete' && !!document.querySelector('.game-header')`, returnByValue: true });
        if (ready.result && ready.result.value) break;
        await sleep(200);
    }
    await send('Emulation.setDeviceMetricsOverride', { ...DEVICE, screenWidth: DEVICE.width, screenHeight: DEVICE.height });
    await sleep(1200);

    const evalJs = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        return r.result ? r.result.value : undefined;
    };

    const shot = async (name) => {
        const r = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.data, 'base64'));
    };

    const layout = async (label) => {
        const info = await evalJs(`(() => {
            const de = document.documentElement;
            const q = (s) => { const el = document.querySelector(s); if (!el) return null;
                const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), t: Math.round(r.top), b: Math.round(r.bottom) }; };
            const board = document.getElementById('board');
            return {
                innerW: innerWidth, scrollW: document.documentElement.scrollWidth,
                scrollH: document.documentElement.scrollHeight, innerH: innerHeight,
                board: board ? { w: Math.round(board.getBoundingClientRect().width), h: Math.round(board.getBoundingClientRect().height) } : null,
                header: q('.game-header'), mode: q('.mode-bar'), tray: q('.pieces-tray'),
                controls: q('.controls'), ctrlBottom: q('.sub-row'),
                fontLoaded: getComputedStyle(document.body).fontFamily,
                bg: getComputedStyle(document.body).backgroundColor
            };
        })()`);
        if (info.scrollW > info.innerW) problems.push(`${label}: 横向溢出 scrollW=${info.scrollW} > innerW=${info.innerW}`);
        if (info.ctrlBottom && info.ctrlBottom.b > info.innerH) problems.push(`${label}: 底部按钮超出视口 b=${info.ctrlBottom.b} > ${info.innerH}`);
        console.log(`  ${label}: ${JSON.stringify(info)}`);
        return info;
    };

    console.log('\n=== 首屏（本地对战） ===');
    await layout('home');
    await shot('01-home');

    console.log('\n=== 人机对战（含难度条） ===');
    await evalJs(`document.getElementById('aiModeBtn').click()`);
    await sleep(500);
    const ai = await layout('ai');
    await shot('02-ai-mode');

    // 难度按钮的标签与当前选中态
    const levels = await evalJs(`['aiEasy','aiNormal','aiHard'].map(id => document.getElementById(id).textContent + (document.getElementById(id).classList.contains('active') ? '*' : '')).join(' / ')`);
    console.log(`  难度标签：${levels}`);
    if (!levels.includes('中等')) problems.push('难度文案里没有「中等」');

    // 点「困难」再开始，验证 AI 会落子
    await evalJs(`document.getElementById('aiHard').click()`);
    await evalJs(`document.getElementById('startBtn').click()`);
    await sleep(900);
    const beforeStones = await evalJs(`document.querySelectorAll('.board .chess').length`);
    // 这个游戏的落子交互是「点一次选中该交叉点，再点同一点才落子」
    await evalJs(`(() => { const c = document.querySelector('.intersection[data-row="7"][data-col="7"]'); c.click(); })()`);
    await sleep(300);
    await evalJs(`(() => { const c = document.querySelector('.intersection[data-row="7"][data-col="7"]'); c.click(); })()`);
    await sleep(2200);
    const afterStones = await evalJs(`document.querySelectorAll('.board .chess').length`);
    console.log(`  棋子数：玩家落子前 ${beforeStones} → 玩家+AI 后 ${afterStones}`);
    if (!(afterStones >= 2)) problems.push(`人机对局没有正常落子（${beforeStones}→${afterStones}）`);
    await shot('03-ai-playing');

    // 结束本局，后面的弹窗才不会被「正在对局中」的守卫拦掉
    await evalJs(`document.getElementById('exitBtn').click()`);
    await sleep(600);
    await evalJs(`document.getElementById('confirmOk').click()`);
    await sleep(700);

    console.log('\n=== 关于 / 规则 ===');
    await evalJs(`document.getElementById('suggestBtn').click()`);
    await sleep(500);
    const about = await evalJs(`document.getElementById('popupContent').textContent`);
    console.log('  关于正文：\n' + about.split('\n').map((l) => '    ' + l).join('\n'));
    if (!about.includes('ZhengQianXu')) problems.push('关于里缺作者名');
    if (!about.includes('2059984809@qq.com')) problems.push('关于里缺邮箱');
    if (!about.includes('https://github.com/ZhengQianXu')) problems.push('关于里缺 GitHub');
    await shot('04-about');
    await evalJs(`document.getElementById('popupClose').click()`);
    await sleep(300);

    await evalJs(`document.getElementById('ruleBtn').click()`);
    await sleep(500);
    await shot('05-rules');
    await evalJs(`document.getElementById('popupClose').click()`);
    await sleep(300);

    console.log('\n=== 战绩 / 残局 / 联机 ===');
    await evalJs(`document.getElementById('recordBtn').click()`);
    await sleep(500);
    await shot('06-records');
    await evalJs(`document.getElementById('recordCloseBtn').click()`);
    await sleep(300);

    await evalJs(`document.getElementById('puzzleModeBtn').click()`);
    await sleep(600);
    await shot('07-puzzles');
    await evalJs(`document.getElementById('puzzleClose').click()`);
    await sleep(300);

    await evalJs(`document.getElementById('onlineModeBtn').click()`);
    await sleep(400);
    await shot('08-online-room');
    await evalJs(`document.getElementById('roomClose').click()`);
    await sleep(300);

    console.log('\n=== 结算画面（是否居中） ===');
    // 直接把结算层翻出来，塞一张占位图，只量几何位置
    await evalJs(`(function () {
        var o = document.getElementById('victoryOverlay');
        o.classList.remove('hidden');
        document.getElementById('victoryImage').src = '../Resources/victory.jpg';
    })()`);
    await sleep(900);
    const vic = await evalJs(`(function () {
        var box = document.querySelector('#victoryOverlay .victory-box').getBoundingClientRect();
        return {
            boxTop: Math.round(box.top), boxBottom: Math.round(box.bottom),
            boxH: Math.round(box.height), innerH: innerHeight,
            gapTop: Math.round(box.top), gapBottom: Math.round(innerHeight - box.bottom)
        };
    })()`);
    console.log('  ' + JSON.stringify(vic));
    if (vic.boxBottom > vic.innerH) problems.push(`结算画面超出视口 b=${vic.boxBottom} > ${vic.innerH}`);
    if (Math.abs(vic.gapTop - vic.gapBottom) > 40) problems.push(`结算画面不居中：上 ${vic.gapTop} / 下 ${vic.gapBottom}`);
    await shot('09-victory');
    await evalJs(`document.getElementById('victoryOverlay').classList.add('hidden')`);
    await sleep(300);

    console.log('\n=== 结束时的问题清单 ===');
    if (errors.length) { errors.forEach((e) => console.log('  [JS 报错] ' + e)); }
    else console.log('  JS 报错：0 条');
    if (problems.length) { problems.forEach((p) => console.log('  [布局/内容] ' + p)); }
    else console.log('  布局/内容：无异常');

    ws.close();
    await fetch(`http://127.0.0.1:9222/json/close/${target.id}`);
    process.exit(errors.length || problems.length ? 1 : 0);
}

main().catch((e) => { console.error('脚本异常：', e); process.exit(2); });
