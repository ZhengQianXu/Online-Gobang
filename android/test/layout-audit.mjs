/**
 * 布局体检：横屏 / 平板 / 超小屏 / 深色模式，一次性把可疑场景都跑一遍
 * 用法：node android\test\layout-audit.mjs <端口> <输出目录>
 */
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';

const require = createRequire(import.meta.url);
const WebSocket = require('F:\\Online-Gobang-main\\Online-Gobang-main\\node_modules\\ws');

const port = Number(process.argv[2] || 8123);
const outDir = process.argv[3] || 'build/audit';
const pageUrl = `http://127.0.0.1:${port}/www/index.html`;
fs.mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const problems = [];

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
            msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        }
    });
    await new Promise((r) => ws.once('open', r));
    await send('Runtime.enable');
    await send('Page.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });

    const evalJs = async (expr) => {
        const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
        return r.result ? r.result.value : undefined;
    };
    const shot = async (name) => {
        const r = await send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(outDir, name + '.png'), Buffer.from(r.data, 'base64'));
    };

    const info = () => evalJs(`(() => {
        const q = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect();
            return { w: Math.round(r.width), h: Math.round(r.height), l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) }; };
        const board = document.getElementById('board');
        const wrap = board.parentElement;
        // 托盘是否溢出卡片
        let trayOverflow = 0;
        document.querySelectorAll('.tray-group').forEach(g => {
            const gr = g.getBoundingClientRect();
            g.querySelectorAll('.piece-item').forEach(p => {
                const pr = p.getBoundingClientRect();
                trayOverflow = Math.max(trayOverflow, Math.round(Math.max(gr.left - pr.left, pr.right - gr.right)));
            });
        });
        return {
            vw: window.innerWidth, vh: window.innerHeight,
            scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
            board: board ? { w: Math.round(board.getBoundingClientRect().width), h: Math.round(board.getBoundingClientRect().height) } : null,
            wrapH: Math.round(wrap.getBoundingClientRect().height),
            header: q('.game-header'), tray: q('.pieces-tray'), controls: q('.controls'), bottom: q('.sub-row'),
            boardRect: q('#board'),
            trayOverflow,
            dark: matchMedia('(prefers-color-scheme: dark)').matches,
            bg: getComputedStyle(document.body).backgroundColor,
            ink: getComputedStyle(document.body).color,
            hasHorizontalScroll: document.documentElement.scrollWidth > window.innerWidth + 1
        };
    })()`);

    const state = async (label, vp, opts = {}) => {
        if (vp) {
            await send('Emulation.setDeviceMetricsOverride', { ...vp, deviceScaleFactor: opts.dpr || 3, mobile: vp.width < 760, screenWidth: vp.width, screenHeight: vp.height });
        }
        if (opts.dark !== undefined) {
            await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: opts.dark ? 'dark' : 'light' }] });
        }
        await send('Page.navigate', { url: pageUrl });
        for (let i = 0; i < 30; i++) {
            const ok = await evalJs(`document.readyState === 'complete' && !!document.getElementById('board')`);
            if (ok) break;
            await sleep(200);
        }
        await sleep(900);
        if (opts.before) await opts.before();
        await sleep(300);
        const m = await info();
        const tag = label;
        console.log(`  ${tag.padEnd(24)} ${m.vw}x${m.vh} 棋盘 ${m.board.w}px 容器高 ${m.wrapH}px 控件底 ${m.bottom && m.bottom.b}` +
            ` | 方块溢 ${m.trayOverflow}px | 横向滚动 ${m.hasHorizontalScroll ? '有' : '无'} | 深色 ${m.dark ? '是' : '否'} bg=${m.bg}`);
        if (m.hasHorizontalScroll) problems.push(`${tag}: 出现横向滚动 scrollW=${m.scrollW} > ${m.vw}`);
        if (m.bottom && m.bottom.b > m.vh) problems.push(`${tag}: 底部控件超出视口 ${m.bottom.b} > ${m.vh}`);
        if (m.trayOverflow > 6) problems.push(`${tag}: 棋子溢出托盘卡片 ${m.trayOverflow}px`);
        if (m.board && m.board.w !== m.board.h) problems.push(`${tag}: 棋盘不是正方形 ${m.board.w}x${m.board.h}`);
        if (opts.shot) await shot(opts.shot);
        return m;
    };

    console.log('\n=== 竖屏主流 ===');
    await state('393x852 深色', { width: 393, height: 852 }, { dark: true, shot: 'dark-home' });
    await state('393x852 深色·对局', { width: 393, height: 852 }, {
        dark: true, shot: 'dark-playing',
        before: async () => {
            await evalJs(`document.getElementById('aiModeBtn').click()`);
            await sleep(250);
            await evalJs(`document.getElementById('startBtn').click()`);
            await sleep(700);
        },
    });

    console.log('\n=== 超小屏 ===');
    await state('320x568', { width: 320, height: 568 }, { dpr: 2, shot: 'small-320' });
    await state('360x640', { width: 360, height: 640 }, { dpr: 2, shot: 'small-360' });

    console.log('\n=== 横屏（Manifest 已锁 portrait，仅作浏览器侧回归参考）===');
    await state('852x393 横屏', { width: 852, height: 393 }, { dpr: 2, shot: 'landscape' });

    console.log('\n=== 平板 ===');
    await state('768x1024', { width: 768, height: 1024 }, { dpr: 2, shot: 'tablet' });

    console.log('\n=== 关于弹窗版本号 ===');
    const expectedVersion = (fs.readFileSync(path.resolve(process.cwd(), '..', 'game.js'), 'utf8').match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
    await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true, screenWidth: 393, screenHeight: 852 });
    await send('Page.navigate', { url: pageUrl });
    await sleep(1500);
    await evalJs(`document.getElementById('suggestBtn').click()`);
    await sleep(400);
    const about = await evalJs(`document.querySelector('#popupOverlay .popup-body, #popupOverlay .popup').innerText`);
    console.log(String(about).split('\n').filter((l) => l.trim()).slice(0, 4).map((l) => '    ' + l.trim()).join('\n'));
    if (expectedVersion && !String(about).includes(expectedVersion)) problems.push(`关于弹窗里的版本号和 game.js 的 APP_VERSION(${expectedVersion}) 不一致`);

    console.log('\n=== 结算弹层（矮屏）===');
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true, screenWidth: 360, screenHeight: 640 });
    await send('Page.navigate', { url: pageUrl });
    await sleep(1500);
    // 结算图是 gameOver 时才挂 src 的，这里手动挂上再量，才能反映真实高度
    await evalJs(`(() => { const img = document.getElementById('victoryImage'); img.src = '../Resources/victory.jpg'; document.getElementById('victoryOverlay').classList.remove('hidden'); })()`);
    await evalJs(`new Promise((r) => { const i = document.getElementById('victoryImage'); if (i.complete) r(); else i.onload = r; })`);
    await sleep(300);
    const vic = await evalJs(`(() => {
        const ov = document.getElementById('victoryOverlay');
        const box = ov.querySelector('.victory-box');
        const r = box.getBoundingClientRect();
        return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height), vh: innerHeight };
    })()`);
    console.log(`  结算框 top=${vic.top} bottom=${vic.bottom} h=${vic.h} 视口=${vic.vh}（上下留白 ${vic.top}/${vic.vh - vic.bottom}）`);
    if (vic.top < 6 || vic.bottom > vic.vh - 6) problems.push(`矮屏结算框贴边或超出视口 top=${vic.top} bottom=${vic.bottom}/${vic.vh}`);
    await shot('victory-360x640');

    console.log('\n=== 结论 ===');
    if (problems.length) {
        for (const p of problems) console.log('  ✗ ' + p);
        ws.close();
        process.exit(1);
    }
    console.log('  ✓ 无异常');
    ws.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
