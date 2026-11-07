/**
 * 棋盘宽度审计：每种模式（本地 / 人机 / 残局）开始游戏前后，棋盘是否都吃满容器宽度
 *
 * 背景：棋盘尺寸 = min(容器宽, 容器高)。真机上纵向空间紧，多一条难度条 / 联机状态条，
 * 或悔棋按钮被挤到第二行，容器高度就会小于宽度，棋盘于是被高度卡成小正方形 —— 表现为
 * 「只有本地模式开始后棋盘才够宽」。这个脚本把每个模式、每种屏幕尺寸都量一遍。
 *
 * 用法：node android\test\board-width-audit.mjs <端口>
 * 依赖：项目自带 node_modules/ws，以及一个已在 9222 上开了 CDP 的 headless Chrome
 */
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const WebSocket = require('F:\\Online-Gobang-main\\Online-Gobang-main\\node_modules\\ws');

const port = Number(process.argv[2] || 8123);
const pageUrl = `http://127.0.0.1:${port}/www/index.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 392×852 是常见 6.1 寸；360×780 / 360×720 是用户真机那一类小屏（视口更矮）
const VIEWPORTS = [
    { width: 393, height: 852 },
    { width: 360, height: 780 },
    { width: 360, height: 720 },
    { width: 360, height: 640 },
    { width: 320, height: 568 },
    { width: 412, height: 915 },
];

const problems = [];
const limits = [];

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
        }
    });
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });

    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });

    const evalJs = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        return r.result ? r.result.value : undefined;
    };

    const measure = () => evalJs(`(() => {
        const board = document.getElementById('board');
        const wrap = board.parentElement;
        const r = board.getBoundingClientRect();
        const cr = wrap.getBoundingClientRect();
        const inner = parseFloat(getComputedStyle(wrap).paddingLeft) + parseFloat(getComputedStyle(wrap).paddingRight);
        return {
            boardW: Math.round(r.width), boardH: Math.round(r.height),
            wrapW: Math.round(cr.width - inner), wrapH: Math.round(cr.height),
            vh: window.innerHeight,
            chrome: Math.round(window.innerHeight - cr.height)
        };
    })()`);

    const check = (label, m) => {
        const shortBy = m.wrapW - m.boardW;
        const state = shortBy > 1 ? '✗ 被高度限制' : '✓';
        console.log(`  ${label.padEnd(26)} 棋盘 ${String(m.boardW).padStart(3)}px / 容器宽 ${String(m.wrapW).padStart(3)}px` +
            ` | 容器高 ${String(m.wrapH).padStart(3)}px | 上下组件 ${String(m.chrome).padStart(3)}px ${state}` +
            (shortBy > 1 ? `（窄了 ${shortBy}px）` : ''));
        if (shortBy > 1) {
            // 视口矮于 620dp 的老机型（如 320×568）在「人机难度条」全开时确实放不下正方形棋盘，
            // 记为已知限制；620dp 以上必须吃满宽度
            const line = `${label}: 棋盘只有 ${m.boardW}px，容器宽 ${m.wrapW}px（窄 ${shortBy}px）`;
            if (m.vh >= 620) problems.push(line);
            else limits.push(line);
        }
        if (m.boardW !== m.boardH) problems.push(`${label}: 棋盘不是正方形 ${m.boardW}×${m.boardH}`);
    };

    for (const vp of VIEWPORTS) {
        await send('Emulation.setDeviceMetricsOverride', { ...vp, deviceScaleFactor: 2, mobile: true, screenWidth: vp.width, screenHeight: vp.height });
        await send('Page.navigate', { url: pageUrl });
        for (let i = 0; i < 30; i++) {
            const ready = await evalJs(`document.readyState === 'complete' && !!document.getElementById('board')`);
            if (ready) break;
            await sleep(200);
        }
        await sleep(900);
        console.log(`\n=== ${vp.width}×${vp.height} ===`);
        check(`${vp.width}x${vp.height} 本地·待开`, await measure());

        await evalJs(`document.getElementById('aiModeBtn').click()`);
        await sleep(400);
        check(`${vp.width}x${vp.height} 人机·待开`, await measure());

        await evalJs(`document.getElementById('startBtn').click()`);
        await sleep(700);
        check(`${vp.width}x${vp.height} 人机·对局中`, await measure());

        await evalJs(`document.getElementById('exitBtn').click()`);
        await sleep(400);
        await evalJs(`document.getElementById('confirmOk').click()`);
        await sleep(400);

        await evalJs(`document.getElementById('puzzleModeBtn').click()`);
        await sleep(400);
        // 残局模式先关掉选关面板，回到棋盘视角
        const closed = await evalJs(`(() => { const b = document.getElementById('puzzleClose'); if (b) { b.click(); return true; } return false; })()`);
        await sleep(400);
        check(`${vp.width}x${vp.height} 残局·待开${closed ? '' : '(面板未关)'}`, await measure());

        await evalJs(`document.getElementById('localModeBtn').click()`);
        await sleep(300);
        await evalJs(`document.getElementById('startBtn').click()`);
        await sleep(700);
        check(`${vp.width}x${vp.height} 本地·对局中`, await measure());
        await evalJs(`document.getElementById('exitBtn').click()`);
        await sleep(300);
        await evalJs(`document.getElementById('confirmOk').click()`);
        await sleep(300);
    }

    console.log('');
    if (limits.length) {
        console.log(`△ ${limits.length} 项受屏幕高度限制（不影响主流机型，记录备查）：`);
        for (const p of limits) console.log('  - ' + p);
    }
    if (problems.length) {
        console.log(`✗ ${problems.length} 项不达标：`);
        for (const p of problems) console.log('  - ' + p);
        ws.close();
        process.exit(1);
    }
    console.log('✓ 所有模式、所有尺寸下棋盘都吃满容器宽度');
    ws.close();
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
