/**
 * 用 Chrome CDP 在真实手机视口下检查页面：
 *  - 页面是否正常加载、有无 JS 报错
 *  - 布局是否溢出（scrollWidth vs innerWidth）
 *  - 棋盘尺寸、图片资源是否真的渲染出来
 *  - 保存一张手机尺寸截图
 *
 * 用法： node test/cdp-check.mjs <端口> <输出截图路径>
 * 依赖： 项目自带的 node_modules/ws
 */
import { createRequire } from 'module';
import fs from 'fs';

const require = createRequire(import.meta.url);
const WebSocket = require('F:\\Online-Gobang-main\\Online-Gobang-main\\node_modules\\ws');

const port = Number(process.argv[2] || 8765);
const shotPath = process.argv[3] || 'build\\phone-393.png';
const pageUrl = `http://127.0.0.1:${port}/www/index.html`;

const DEVICE = { width: 393, height: 852, deviceScaleFactor: 3, mobile: true };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const res = await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' });
    const target = await res.json();
    const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });

    let id = 0;
    const pending = new Map();
    const consoleErrors = [];
    const pageErrors = [];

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
            pageErrors.push(`${d.text} ${d.exception && d.exception.description ? d.exception.description : ''}`.trim());
        }
        if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
            consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
        }
    });

    await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', DEVICE);
    await sleep(300);
    await send('Page.navigate', { url: pageUrl });
    await sleep(3500);

    const evalJs = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        return r.result ? r.result.value : undefined;
    };

    const metrics = await evalJs(`(function(){
        const board = document.getElementById('board');
        const rect = board ? board.getBoundingClientRect() : null;
        const bw = document.getElementById('bgmAudio');
        return {
            innerWidth: innerWidth,
            innerHeight: innerHeight,
            dpr: devicePixelRatio,
            scrollWidth: document.documentElement.scrollWidth,
            scrollHeight: document.documentElement.scrollHeight,
            boardSize: rect ? Math.round(rect.width) : null,
            boardImage: board ? getComputedStyle(board).backgroundImage.slice(0, 90) : null,
            pieceImageCount: document.querySelectorAll('.pieces img, .piece-item img').length,
            modeButtons: document.querySelectorAll('.mode-bar .mode-btn').length,
            injectedFlag: !!window.GOBANG_APP,
            wsUrl: window.GOBANG_WS_URL,
            hasServerRow: !!document.getElementById('androidServerRow'),
            backHook: typeof window.AndroidBackPressed === 'function',
            audioSrc: bw ? bw.currentSrc : null
        };
    })()`);

    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));

    // 再检查一次资源加载失败情况
    const failed = await evalJs(`performance.getEntriesByType('resource')
        .filter(e => e.transferSize === 0 && e.decodedBodySize === 0 && !e.name.startsWith('data:'))
        .map(e => e.name).slice(0, 10)`);

    console.log(JSON.stringify({ metrics, pageErrors, consoleErrors, possiblyFailedResources: failed }, null, 2));
    ws.close();
}

main().catch((e) => {
    console.error('CDP check failed:', e.message);
    process.exit(1);
});
