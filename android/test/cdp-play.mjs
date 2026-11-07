/**
 * 端到端玩法检查：在手机视口下真的「开始游戏 → 落一子」，并打开「联机对战」确认
 * 原生壳注入的服务器地址入口可见。
 *
 * 用法： node test/cdp-play.mjs <端口> <截图输出路径>
 */
import { createRequire } from 'module';
import fs from 'fs';

const require = createRequire(import.meta.url);
const WebSocket = require('F:\\Online-Gobang-main\\Online-Gobang-main\\node_modules\\ws');

const port = Number(process.argv[2] || 8765);
const shotPath = process.argv[3] || 'build\\phone-play.png';
const pageUrl = `http://127.0.0.1:${port}/www/index.html`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const res = await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' });
    const target = await res.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });

    let id = 0;
    const pending = new Map();
    const errors = [];

    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const msgId = ++id;
        pending.set(msgId, { resolve, reject });
        ws.send(JSON.stringify({ id: msgId, method, params }));
    });

    ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
            return;
        }
        if (msg.method === 'Runtime.exceptionThrown') {
            errors.push(msg.params.exceptionDetails.text);
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
            errors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
        }
    });

    await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 3, mobile: true });
    await sleep(200);
    await send('Page.navigate', { url: pageUrl });
    await sleep(3000);

    const evalJs = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
        return r.result ? r.result.value : undefined;
    };

    // 1) 开始游戏
    await evalJs(`document.getElementById('startBtn').click()`);
    await sleep(1200);
    const afterStart = await evalJs(`(function(){
        const s = document.getElementById('startBtn');
        return { startLabel: s.textContent.trim(), disabled: s.disabled, timer: document.getElementById('timer').textContent.trim() };
    })()`);

    // 2) 点棋盘正中落子（第 7 行第 7 列）
    await evalJs(`(function(){
        const el = document.querySelector('.intersection[data-row="7"][data-col="7"]');
        if (el) el.click();
    })()`);
    await sleep(900);

    const afterMove = await evalJs(`(function(){
        const board = document.getElementById('board');
        const imgs = board.querySelectorAll('img').length;
        const pieces = board.querySelectorAll('.chess, .piece, .intersection img').length;
        return { boardImgs: imgs, pieceLike: pieces, intersections: board.querySelectorAll('.intersection').length,
                 timer: document.getElementById('timer').textContent.trim() };
    })()`);

    // 3) 打开联机对战弹窗，确认服务器地址入口
    await evalJs(`document.getElementById('onlineModeBtn').click()`);
    await sleep(600);
    const online = await evalJs(`(function(){
        const ov = document.getElementById('roomOverlay');
        const row = document.getElementById('androidServerRow');
        return { overlayOpen: ov && !ov.classList.contains('hidden'),
                 serverRowText: row ? row.textContent.trim() : null,
                 hasMatchBtn: !!document.getElementById('matchBtn') };
    })()`);

    // 4) 返回键钩子：应能关闭该弹窗
    const backResult = await evalJs(`window.AndroidBackPressed()`);
    await sleep(500);
    const closedAfterBack = await evalJs(`document.getElementById('roomOverlay').classList.contains('hidden')`);

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

    console.log(JSON.stringify({ afterStart, afterMove, online, backResult, closedAfterBack, errors }, null, 2));
    ws.close();
}

main().catch((e) => { console.error('play check failed:', e.message); process.exit(1); });
