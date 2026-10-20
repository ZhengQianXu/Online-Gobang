const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8081;
const ROUND_TIME = 20;   // 默认单回合计时（秒），可被房间 roundTime 覆盖（5-60）
const MAX_UNDO = 3;      // 每方每局悔棋次数上限
const ROOT = __dirname;  // 静态文件根目录：与 server.js 同目录（index.html / game.js / style.css / Resources 等）

// 联机快捷聊天固定短语（服务端校验，只允许转发这些短语，防刷屏/防自定义文本）
// 客户端 game.js 中有一份完全相同的列表，两端必须保持一致
const CHAT_PHRASES = [
    '大家好，很高兴见到各位',
    '快点啊，我等到花儿都谢了',
    '你的棋艺太强了，佩服',
    '这棋下得我绷不住了',
    '哎呀，下错一步',
    '不好意思，我要赢了',
    '承让承让，再来一局',
    '这谁绷得住啊'
];
const CHAT_MIN_INTERVAL = 1500;   // 每人两次发言最小间隔（毫秒），防连续刷屏

/* ---------- 静态文件服务：页面与联机 WS 同端口，http://IP:端口 直接点击即玩 ---------- */
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml'
};

const httpServer = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Allow': 'GET, HEAD' });
        res.end('Method Not Allowed');
        return;
    }
    let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/') urlPath = '/index.html';
    // 防目录穿越：解析后必须仍在站点根目录内
    const filePath = path.normalize(path.join(ROOT, urlPath));
    if (!filePath.startsWith(ROOT + path.sep) && filePath !== ROOT) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404);
            res.end('Not Found');
            return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream' });
        res.end(req.method === 'HEAD' ? undefined : data);
    });
});

// WebSocket 服务器挂到同一个 HTTP 服务上（不再单独占用端口）
const wss = new WebSocket.Server({ server: httpServer });

const rooms = {};
/*
房间结构（对齐原版逻辑）：
{
  host: ws, hostReady: bool,       // 房主（创建者）
  guest: ws|null, guestReady: bool,
  status: 'waiting'|'preparing'|'playing',   // 等待加入 -> 双方在场 -> 对局中
  password: string|null,            // 私密房密码（4位数字）；null = 公开房，加入无需密码
  roleAssigned: bool,              // 是否已分配角色（只分配一次，之后客户端每局自行交换）
  timer: setInterval|null,         // 服务端权威计时
  timeLeft: int,
  roundTime: int,                  // 本房间回合时间（秒），双方同意后修改，5-60
  moves: [],                       // 本局落子记录 [{color,name,row,col}]，供悔棋撤销
  undoCount: {black:int, white:int}, // 每方本局已用悔棋次数
  undoBlock: {black:bool, white:bool} // 悔棋被拒绝后：该方本回合不能再申请（落子后解除）
}
*/

function generateCode() {
    const chars = '0123456789';
    let code;
    do {
        code = '';
        for (let i = 0; i < 6; i++) {
            code += chars[Math.floor(Math.random() * chars.length)];
        }
    } while (rooms[code]);
    return code;
}

function send(ws, data) {
    if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(data));
    }
}

/* ---------- 服务端权威计时：每秒向双方推送 tick ---------- */
function broadcastTick(room) {
    send(room.host, { type: 'tick', time: room.timeLeft });
    send(room.guest, { type: 'tick', time: room.timeLeft });
}

function startTimer(room) {
    stopTimer(room);
    room.timeLeft = room.roundTime || ROUND_TIME;
    broadcastTick(room);                       // 立即推一次，双端显示即时同步
    room.timer = setInterval(() => {
        room.timeLeft--;
        if (room.timeLeft < 0) { stopTimer(room); return; }   // 到 0 为止，等待落子后重置
        broadcastTick(room);
    }, 1000);
}

function resetTimer(room) { startTimer(room); }   // 收到落子即重置本回合计时（对齐原版）

function stopTimer(room) {
    if (room.timer) { clearInterval(room.timer); room.timer = null; }
}

function deleteRoom(code) {
    const room = rooms[code];
    if (!room) return;
    stopTimer(room);
    delete rooms[code];
    console.log(`Room ${code} closed`);
}

/* ---------- 联机随机匹配队列（无需房间号） ----------
 * matchQueue：正在等待匹配的 ws 列表（先到先配对）。
 * 匹配成功即创建房间（host = 先等待者执黑，guest = 后到者执白），
 * 双方收到 matched 后各自点击「开始游戏」进入准备流程（与房间号流程一致）。
 */
const matchQueue = [];

function removeFromQueue(ws) {
    const i = matchQueue.indexOf(ws);
    if (i >= 0) matchQueue.splice(i, 1);
}

/*
房间生命周期（对齐原版 mygame_server.py）：
- 房间归房主所有：房主退出/断开，房间销毁。
- 双方在场（preparing/playing）时，任一方退出，都通知对手 opponentLeft 并销毁房间。
- 对局结束（gameOver 消息）后房间保留（status 回 preparing），可再来一局。
*/
function leaveRoom(ws) {
    if (!ws.roomCode) return;
    const code = ws.roomCode;
    const room = rooms[code];
    if (!room) { ws.roomCode = null; return; }
    const isHost = room.host === ws;
    const isGuest = room.guest === ws;
    if ((room.status === 'preparing' || room.status === 'playing') && (isHost || isGuest)) {
        const other = isHost ? room.guest : room.host;
        send(other, { type: 'opponentLeft' });
    }
    deleteRoom(code);
    ws.roomCode = null;
    ws.color = null;
    ws.ready = false;
}

wss.on('connection', (ws) => {
    ws.roomCode = null;
    ws.color = null;
    ws.ready = false;
    ws.lastChatAt = 0;

    ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data); } catch (e) { return; }

        switch (msg.type) {
            case 'create': {
                // 该客户端若已有房间（如重复点“创建房间”），先销毁旧房间，
                // 防止旧房间残留导致其他玩家仍可通过旧房间号加入；同时退出匹配队列
                removeFromQueue(ws);
                if (ws.roomCode) leaveRoom(ws);
                const code = generateCode();
                // 私密房：生成 4 位数字密码，加入时必须输入正确密码
                const isPrivate = !!msg.private;
                rooms[code] = {
                    host: ws, hostReady: false,
                    guest: null, guestReady: false,
                    status: 'waiting',
                    password: isPrivate ? String(Math.floor(1000 + Math.random() * 9000)) : null,
                    roleAssigned: false,
                    timer: null, timeLeft: ROUND_TIME,
                    roundTime: ROUND_TIME,
                    moves: [],
                    undoCount: { black: 0, white: 0 },
                    undoBlock: { black: false, white: false }
                };
                ws.roomCode = code;
                ws.color = 'black';
                send(ws, { type: 'created', code, password: rooms[code].password });
                console.log(`Room ${code} created by host${isPrivate ? ' (private)' : ''}`);
                break;
            }

            case 'join': {
                // 该客户端若已在别的房间，先离开旧房间，避免同时占据多个房间；同时退出匹配队列
                removeFromQueue(ws);
                if (ws.roomCode) leaveRoom(ws);
                const code = (msg.code || '').toUpperCase();
                const room = rooms[code];
                if (!room) { send(ws, { type: 'error', message: '房间不存在' }); return; }
                if (room.status !== 'waiting' || room.guest) {
                    send(ws, { type: 'error', message: '房间已满' }); return;
                }
                // 私密房校验：未输密码 / 密码错误分别提示（不区分“房间不存在/密码错误”，避免探测）
                if (room.password) {
                    const pass = (msg.password || '').trim();
                    if (!pass) {
                        send(ws, { type: 'error', message: '该房间为私密房，请输入密码' });
                        return;
                    }
                    if (pass !== room.password) {
                        send(ws, { type: 'error', message: '密码错误' });
                        return;
                    }
                }
                room.guest = ws;
                ws.roomCode = code;
                ws.color = 'white';
                room.status = 'preparing';
                send(room.host, { type: 'start', code });
                send(ws, { type: 'joined', code, color: 'white' });
                console.log(`Room ${code}: guest joined, preparing`);
                break;
            }

            case 'ready': {
                const room = rooms[ws.roomCode];
                if (!room || !room.guest) return;
                if (ws === room.host) room.hostReady = true;
                else if (ws === room.guest) room.guestReady = true;
                else return;
                if (room.hostReady && room.guestReady) {
                    room.hostReady = false;
                    room.guestReady = false;
                    room.status = 'playing';
                    room.moves = [];                     // 新一局：清空步史与悔棋次数
                    room.undoCount = { black: 0, white: 0 };
                    room.undoBlock = { black: false, white: false };
                    // 首次开局分配角色；之后由客户端每局结束自行交换（对齐原版 isAssignRole）
                    if (!room.roleAssigned) {
                        room.roleAssigned = true;
                        send(room.host, { type: 'gameStart', role: 'black' });
                        send(room.guest, { type: 'gameStart', role: 'white' });
                    } else {
                        send(room.host, { type: 'gameStart' });
                        send(room.guest, { type: 'gameStart' });
                    }
                    startTimer(room);   // 服务端权威计时开始
                    console.log(`Room ${ws.roomCode}: both ready, playing`);
                }
                break;
            }

            case 'move': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const other = ws === room.host ? room.guest : room.host;
                // 记录本局落子（供悔棋撤销）；每局开始（双 ready）时清空
                room.moves.push({ color: ws.color, name: msg.chessName, row: msg.row, col: msg.col });
                room.undoBlock[ws.color] = false;   // 落子后解除该方“悔棋被拒”的本回合封锁
                send(other, msg);      // 转发落子给对手
                resetTimer(room);      // 收到落子即重置回合计时（对齐原版）
                break;
            }

            // 悔棋：请求方发起，对手同意后服务端撤销并广播
            case 'undoRequest': {
                const room = rooms[ws.roomCode];
                if (!room || room.status !== 'playing') return;
                const color = ws.color;
                const other = ws === room.host ? room.guest : room.host;
                if (!other) return;
                if ((room.undoCount[color] || 0) >= MAX_UNDO) {
                    send(ws, { type: 'error', message: '悔棋次数已用完' });
                    return;
                }
                // 悔棋被对方拒绝后，本次回合不能再申请（防止反复骚扰）
                if (room.undoBlock[color]) {
                    send(ws, { type: 'error', message: '对方已拒绝悔棋，请先落子后再申请' });
                    return;
                }
                // 请求方还没有落过子则无法悔棋
                if (!room.moves.some(m => m.color === color)) {
                    send(ws, { type: 'error', message: '还没有可悔的棋' });
                    return;
                }
                send(other, { type: 'undoRequest', fromColor: color });
                break;
            }

            case 'undoAgree': {
                const room = rooms[ws.roomCode];
                if (!room || room.status !== 'playing') return;
                const requesterColor = msg.color;
                const other = ws === room.host ? room.guest : room.host;
                if (!other) return;
                if (!room.moves.length) {
                    send(other, { type: 'error', message: '对方已无棋可悔' });
                    return;
                }
                // 撤销规则（按用户要求）：
                // - 最后一手是申请方 → 只撤销这一手；
                // - 最后一手是对方 → 双方上一步各撤一手（对方最后一手 + 申请方最后一手）；
                // - 悔棋成功后回合回到申请方。
                const removed = [room.moves[room.moves.length - 1]];
                let spliceIdx = [room.moves.length - 1];
                if (removed[0].color !== requesterColor) {
                    // 往前找申请方的最后一步
                    let found = -1;
                    for (let i = room.moves.length - 2; i >= 0; i--) {
                        if (room.moves[i].color === requesterColor) { found = i; break; }
                    }
                    if (found === -1) {
                        // 理论上前置校验已拦截（申请方必然落过子）；兜底：只撤销最后一手
                        send(other, { type: 'error', message: '对方已无棋可悔' });
                        return;
                    }
                    removed.push(room.moves[found]);
                    spliceIdx.push(found);
                }
                // 从 moves 中移除（索引从大到小）
                spliceIdx.sort((a, b) => b - a);
                spliceIdx.forEach(i => room.moves.splice(i, 1));
                room.undoCount[requesterColor] = (room.undoCount[requesterColor] || 0) + 1;
                // 撤销后回合回到请求方，重置权威计时
                startTimer(room);
                const undoMsg = {
                    type: 'undo',
                    removed: removed.map(m => ({ row: m.row, col: m.col, name: m.name })),
                    color: requesterColor,
                    undoCount: room.undoCount[requesterColor]
                };
                send(room.host, undoMsg);
                send(room.guest, undoMsg);
                console.log(`Room ${ws.roomCode}: undo by ${requesterColor}`);
                break;
            }

            case 'undoReject': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const requesterColor = msg.color;
                const requesterWs = requesterColor === room.host.color ? room.host :
                    (requesterColor === room.guest.color ? room.guest : null);
                if (requesterWs) {
                    // 拒绝后：请求方本次回合不能再申请悔棋（落子后解除）
                    room.undoBlock[requesterColor] = true;
                    send(requesterWs, { type: 'undoReject' });
                }
                break;
            }

            // 计时设置：请求方发起，对方同意后房间 roundTime 生效并广播
            case 'timeRequest': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const t = parseInt(msg.time, 10);
                if (!(t >= 5 && t <= 60)) {
                    send(ws, { type: 'error', message: '回合时间需在 5-60 秒之间' });
                    return;
                }
                if (room.status === 'playing') {
                    send(ws, { type: 'error', message: '对局中无法修改回合时间' });
                    return;
                }
                const other = ws === room.host ? room.guest : room.host;
                if (!other) {
                    // 还没人加入：直接生效
                    room.roundTime = t;
                    send(ws, { type: 'timeSet', time: t });
                    return;
                }
                room.timeRequester = ws.color;   // 记录请求方，供同意/拒绝反馈文案区分角色
                send(other, { type: 'timeRequest', time: t, fromColor: ws.color });
                break;
            }

            case 'timeAgree': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const t = parseInt(msg.time, 10);
                if (!(t >= 5 && t <= 60)) return;
                room.roundTime = t;
                const fromColor = room.timeRequester || '';
                send(room.host, { type: 'timeSet', time: t, fromColor });
                send(room.guest, { type: 'timeSet', time: t, fromColor });
                console.log(`Room ${ws.roomCode}: roundTime = ${t}s`);
                break;
            }

            case 'timeReject': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const requesterColor = msg.color;
                const requesterWs = requesterColor === room.host.color ? room.host :
                    (requesterColor === room.guest.color ? room.guest : null);
                if (requesterWs) send(requesterWs, { type: 'timeReject' });
                break;
            }

            case 'surrender': {
                // 任一方认输：本局判负/判胜，房间保留（可再来一局），双方收到后各自结算
                const room = rooms[ws.roomCode];
                if (!room) return;
                if (room.status !== 'playing') return;
                const winner = ws.color === 'black' ? 'white' : 'black';
                stopTimer(room);
                room.status = 'preparing';   // 认输后房间保留，可再来一局（对齐原版）
                send(room.host, { type: 'surrender', winner });
                send(room.guest, { type: 'surrender', winner });
                console.log(`Room ${ws.roomCode}: ${ws.color} surrendered, room kept for rematch`);
                break;
            }

            case 'gameOver': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                if (room.status === 'playing') {
                    stopTimer(room);
                    room.status = 'preparing';   // 对局结束房间保留，可再来一局（对齐原版）
                    console.log(`Room ${ws.roomCode}: game over, ready for rematch`);
                }
                break;
            }

            /* 联机快捷聊天：只允许固定短语，校验通过后转发给对方（并回执给发送方用于本端显示） */
            case 'chat': {
                const room = rooms[ws.roomCode];
                if (!room) return;
                const other = ws === room.host ? room.guest : room.host;
                if (!other) { send(ws, { type: 'error', message: '对手不在房间，无法聊天' }); return; }
                const text = String(msg.text || '');
                if (CHAT_PHRASES.indexOf(text) === -1) return;   // 非固定短语：直接忽略
                const now = Date.now();
                if (ws.lastChatAt && now - ws.lastChatAt < CHAT_MIN_INTERVAL) {
                    send(ws, { type: 'error', message: '发言太快了，请稍等' });
                    return;
                }
                ws.lastChatAt = now;
                send(ws, { type: 'chat', text, echo: true });
                send(other, { type: 'chat', text });
                break;
            }

            /* 随机匹配：加入匹配队列；队列中已有等待者则配对成功，开始准备流程 */
            case 'match': {
                if (ws.roomCode) {
                    const old = rooms[ws.roomCode];
                    // 已与对手同房（准备中/对局中）时不允许再匹配
                    if (old && old.guest) {
                        send(ws, { type: 'error', message: '当前已在房间中，无法匹配' });
                        return;
                    }
                    leaveRoom(ws);   // 只是自己创建的空房间：销毁后进入匹配
                }
                removeFromQueue(ws);
                // 从队首开始找仍在等待、连接正常且当前不在房间里的对手
                let opponent = null;
                while (matchQueue.length) {
                    const cand = matchQueue.shift();
                    if (cand && cand !== ws && cand.readyState === WebSocket.OPEN && !rooms[cand.roomCode]) {
                        opponent = cand;
                        break;
                    }
                }
                if (!opponent) {
                    matchQueue.push(ws);
                    send(ws, { type: 'matching' });
                    console.log('Match queue: waiting player joined');
                    return;
                }
                // 配对成功：创建房间（roleAssigned=true —— 分数在 matched 消息里直接下发，无需再分配）
                const code = generateCode();
                rooms[code] = {
                    host: opponent, hostReady: false,
                    guest: ws, guestReady: false,
                    status: 'preparing',
                    password: null,
                    roleAssigned: true,
                    timer: null, timeLeft: ROUND_TIME,
                    roundTime: ROUND_TIME,
                    moves: [],
                    undoCount: { black: 0, white: 0 },
                    undoBlock: { black: false, white: false }
                };
                opponent.roomCode = code;
                opponent.color = 'black';
                ws.roomCode = code;
                ws.color = 'white';
                send(opponent, { type: 'matched', code, color: 'black' });
                send(ws, { type: 'matched', code, color: 'white' });
                console.log(`Room ${code} created by matchmaking (no code exchange needed)`);
                break;
            }

            case 'matchCancel': {
                removeFromQueue(ws);
                send(ws, { type: 'matchCancelled' });
                break;
            }

            case 'leave':
                removeFromQueue(ws);
                leaveRoom(ws);
                break;
        }
    });

    ws.on('close', () => {
        removeFromQueue(ws);
        leaveRoom(ws);
    });
});

httpServer.listen(PORT, () => {
    console.log(`五子棋已启动，浏览器打开 http://服务器公网IP:${PORT} 即可游玩`);
    console.log(`（页面 http://...:${PORT} 与联机 ws://...:${PORT} 同端口，页面会自动连接）`);
});
//（注：内容由AI生成）
