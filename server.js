const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8081;
const ROUND_TIME = 20;   // 默认单回合计时（秒），可被房间 roundTime 覆盖（5-60）
const MAX_UNDO = 3;      // 每方每局悔棋次数上限
// 悔棋等待超时：等待期间计时会暂停，必须由服务端兜底结束请求，避免应答方挂机导致整局永久卡住。
// 10 秒未响应视为拒绝，与手动拒绝完全一致：请求方本回合内不能再发起悔棋。
const UNDO_REQUEST_TIMEOUT = Math.max(3000, parseInt(process.env.UNDO_REQUEST_TIMEOUT, 10) || 10000);
// 计时修改等待超时：对方不处理时自动取消，避免房主/加入者一直卡在确认状态。
const TIME_REQUEST_TIMEOUT = Math.max(3000, parseInt(process.env.TIME_REQUEST_TIMEOUT, 10) || 20000);
const BOARD_SIZE = 15;   // 棋盘 15x15
const PIECES = ['zhe', 'shui', 'beng', 'de', 'zhu'];   // 每方 5 种字
const ROOT = __dirname;  // 静态文件根目录：与 server.js 同目录（index.html / game.js / style.css / Resources 等）
const REAL_ROOT = fs.realpathSync(ROOT);
const REAL_RESOURCES = fs.realpathSync(path.join(ROOT, 'Resources'));

// 联机快捷聊天固定短语（服务端校验，只允许转发这些短语，防止自定义文本）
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

// 只公开游戏运行所必需的文件，绝不把 server.js、package.json、.git、node_modules 等暴露出去
const PUBLIC_FILES = new Set(['/index.html', '/style.css', '/game.js', '/favicon.ico']);
const PUBLIC_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.mp3', '.wav', '.ico', '.svg']);

function isPublicPath(urlPath) {
    if (PUBLIC_FILES.has(urlPath)) return true;
    if (!urlPath.startsWith('/Resources/')) return false;
    const segments = urlPath.slice(1).split('/');
    if (segments.some(segment => !segment || segment.startsWith('.'))) return false;
    return PUBLIC_EXTENSIONS.has(path.extname(urlPath).toLowerCase());
}

// 即使符号链接的名字是 .png，也不能让它指向资源目录之外的文件（例如 server.js）
function isRealPathAllowed(urlPath, realPath) {
    if (urlPath.startsWith('/Resources/')) {
        return realPath === REAL_RESOURCES || realPath.startsWith(REAL_RESOURCES + path.sep);
    }
    return realPath === path.join(REAL_ROOT, urlPath.slice(1));
}

function sendText(res, statusCode, text, extraHeaders) {
    const body = Buffer.from(text);
    const headers = Object.assign({
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': body.length,
        'X-Content-Type-Options': 'nosniff'
    }, extraHeaders || {});
    res.writeHead(statusCode, headers);
    res.end(body);
}

function parseRange(rangeHeader, size) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!match) return null;
    let start;
    let end;
    if (match[1] === '') {
        // bytes=-500：取最后 500 字节
        const suffix = Number(match[2]);
        if (!Number.isInteger(suffix) || suffix <= 0) return null;
        start = Math.max(0, size - suffix);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] === '' ? size - 1 : Number(match[2]);
        if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
        if (start >= size) return null;
        if (end < start) return null;
        if (end >= size) end = size - 1;
    }
    if (start < 0 || end < 0 || end < start) return null;
    return { start, end };
}

function sendFile(req, res, filePath, urlPath, stat) {
    const ext = path.extname(filePath).toLowerCase();
    const isResource = urlPath.startsWith('/Resources/');
    const etag = '"' + stat.size.toString(16) + '-' + Math.floor(stat.mtimeMs).toString(16) + '"';
    const headers = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        'Cache-Control': isResource ? 'public, max-age=3600' : 'no-cache',
        'Last-Modified': stat.mtime.toUTCString(),
        'ETag': etag,
        'X-Content-Type-Options': 'nosniff'
    };

    if (req.headers['if-none-match'] === etag) {
        delete headers['Content-Type'];
        res.writeHead(304, headers);
        res.end();
        return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
        const range = parseRange(rangeHeader, stat.size);
        if (!range) {
            sendText(res, 416, 'Range Not Satisfiable', {
                'Content-Range': 'bytes */' + stat.size
            });
            return;
        }
        headers['Content-Length'] = range.end - range.start + 1;
        headers['Content-Range'] = 'bytes ' + range.start + '-' + range.end + '/' + stat.size;
        res.writeHead(206, headers);
        if (req.method === 'HEAD') {
            res.end();
            return;
        }
        const stream = fs.createReadStream(filePath, { start: range.start, end: range.end });
        stream.on('error', () => res.destroy());
        res.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD' || stat.size === 0) {
        res.end();
        return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
}

function serveStatic(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendText(res, 405, 'Method Not Allowed', { 'Allow': 'GET, HEAD' });
        return;
    }

    const rawPath = (req.url || '/').split('?')[0];
    let urlPath;
    try {
        urlPath = decodeURIComponent(rawPath);
    } catch (e) {
        sendText(res, 400, 'Bad Request');
        return;
    }
    if (!urlPath || urlPath.indexOf('\0') !== -1 || urlPath.indexOf('\\') !== -1) {
        sendText(res, 400, 'Bad Request');
        return;
    }
    if (urlPath === '/') urlPath = '/index.html';
    if (!isPublicPath(urlPath)) {
        sendText(res, 404, 'Not Found');
        return;
    }

    // 防目录穿越：解析后必须仍在站点根目录内
    const filePath = path.resolve(ROOT, '.' + urlPath);
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
        sendText(res, 403, 'Forbidden');
        return;
    }

    // 跟随符号链接后再检查一次，防止 Resources 内的链接指向站点外
    fs.realpath(filePath, (realErr, realPath) => {
        if (realErr) {
            sendText(res, 404, 'Not Found');
            return;
        }
        if (!isRealPathAllowed(urlPath, realPath)) {
            sendText(res, 403, 'Forbidden');
            return;
        }
        fs.stat(realPath, (statErr, stat) => {
            if (statErr || !stat.isFile()) {
                sendText(res, 404, 'Not Found');
                return;
            }
            sendFile(req, res, realPath, urlPath, stat);
        });
    });
}

const httpServer = http.createServer(serveStatic);
httpServer.on('clientError', (err, socket) => {
    if (socket.writable) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
        socket.destroy();
    }
});
httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
    // 端口被占用/无权监听等启动失败必须退出：否则心跳定时器会让进程一直挂着，
    // 看起来像“已启动”，实际页面完全打不开。
    if (!httpServer.listening) {
        process.exit(1);
    }
});

// WebSocket 服务器挂到同一个 HTTP 服务上（不再单独占用端口）
const wss = new WebSocket.Server({ server: httpServer, maxPayload: 64 * 1024 });

const rooms = Object.create(null);
/*
房间结构：
{
  host: ws, hostReady: bool,       // 房主（创建者）
  guest: ws|null, guestReady: bool,
  status: 'waiting'|'preparing'|'playing',   // 等待加入 -> 双方在场 -> 对局中
  password: string|null,            // 私密房密码（4位数字）；null = 公开房
  hostColor: 'black'|'white',       // 当前这一局房主执子颜色（每局开始前交换）
  guestColor: 'black'|'white',      // 当前这一局客人执子颜色
  gameNo: int,                      // 已开始的对局数，用于决定下一局是否交换颜色
  timer: setInterval|null,          // 服务端权威计时
  autoMoveTimer: setTimeout|null,   // 计时归零后的服务端兜底自动落子
  timeLeft: int,
  roundTime: int,                   // 本房间回合时间（秒），双方同意后修改，5-60
  board: 15x15,                     // 服务端棋盘真相，用于落子/悔棋校验
  turn: 'black'|'white',            // 当前该谁落子
  selection: null|{color,row,col},   // 当前玩家已选中的落子点，供超时自动落子优先使用
  moves: [],                        // 本局落子记录 [{color,name,row,col}]
  undoCount: {black:int, white:int}, // 每方本局已用悔棋次数
  undoBlock: {black:bool, white:bool}, // 悔棋被拒/超时后：该方本回合不能再申请；任意换手即清空
  pendingUndo: null|{fromColor,requester,responder},
  pendingTime: null|{fromColor,time,requester,responder}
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
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    // 慢客户端保护：积压过多就直接断开，避免拖垮服务器
    if (ws.bufferedAmount > 1024 * 1024) {
        try { ws.terminate(); } catch (e) { /* ignore */ }
        return false;
    }
    try {
        ws.send(JSON.stringify(data));
        return true;
    } catch (e) {
        try { ws.terminate(); } catch (err) { /* ignore */ }
        return false;
    }
}

function emptyBoard() {
    return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
}

function otherColor(color) {
    return color === 'black' ? 'white' : 'black';
}

function colorOf(room, ws) {
    if (!room) return null;
    if (room.host === ws) return room.hostColor;
    if (room.guest === ws) return room.guestColor;
    return null;
}

function opponentOf(room, ws) {
    if (!room) return null;
    return room.host === ws ? room.guest : (room.guest === ws ? room.host : null);
}

const CHESS_NAME_RE = /^(black|white)_(zhe|shui|beng|de|zhu)$/;
function isValidChessName(name) {
    return typeof name === 'string' && CHESS_NAME_RE.test(name);
}

// 悔棋预览：返回同意后会被撤掉的棋子（最后一手；若最后一手是对方，则再加上请求方上一手）
function undoRemovalPreview(room, requesterColor) {
    if (!room || !room.moves.length) return [];
    const last = room.moves[room.moves.length - 1];
    const removed = [last];
    if (last.color !== requesterColor) {
        for (let i = room.moves.length - 2; i >= 0; i--) {
            if (room.moves[i].color === requesterColor) {
                removed.push(room.moves[i]);
                return removed;
            }
        }
        return [];
    }
    return removed;
}

function undoRemovalData(moves) {
    return moves.map(m => ({ row: m.row, col: m.col, name: m.name }));
}

// 落子被服务端拒绝时，把权威棋盘/回合/计时同步给该客户端，
// 用来修复极少数“客户端先本地落子、服务端恰好已自动落子或已换手”的竞态。
function sendStateSync(ws, room, message) {
    if (!ws || !room) return;
    const color = colorOf(room, ws);
    send(ws, {
        type: 'sync',
        code: ws.roomCode,
        board: room.board.map(row => row.slice()),
        turn: room.turn,
        moves: room.moves.map(m => ({ row: m.row, col: m.col, name: m.name })),
        undoCount: { black: room.undoCount.black || 0, white: room.undoCount.white || 0 },
        undoBlocked: color ? !!room.undoBlock[color] : false,
        roundTime: room.roundTime,
        timeLeft: room.timeLeft,
        message: message || '棋盘已与服务器同步，请重新落子'
    });
}

// 服务端权威判胜：任意方向连续 5 枚同色且字不重复。
// 与客户端 isVictory 的规则保持一致；返回 { winner, cells } 或 null。
function checkBoardResult(board) {
    const dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
    for (let r = 0; r < BOARD_SIZE; r++) {
        for (let c = 0; c < BOARD_SIZE; c++) {
            if (!board[r][c]) continue;
            for (const [dr, dc] of dirs) {
                const cells = [];
                const seen = new Set();
                let color = null;
                for (let i = 0; i < 5; i++) {
                    const rr = r + dr * i;
                    const cc = c + dc * i;
                    if (rr < 0 || rr >= BOARD_SIZE || cc < 0 || cc >= BOARD_SIZE) break;
                    const name = board[rr][cc];
                    if (!name) break;
                    const col = name.slice(0, 5);
                    const piece = name.slice(6);
                    if (!color) color = col;
                    if (col !== color || PIECES.indexOf(piece) === -1 || seen.has(piece)) break;
                    seen.add(piece);
                    cells.push({ row: rr, col: cc });
                }
                if (cells.length === 5) return { winner: color, cells };
            }
        }
    }
    if (board.every(row => row.every(Boolean))) return { winner: 'draw', cells: [] };
    return null;
}

// 服务端统一结束对局：停表、保留房间等待再来一局，并广播权威结果。
function finishGame(room, winner, reason) {
    if (!room || room.status !== 'playing') return;
    stopTimer(room);
    clearUndoRequestTimer(room);
    clearPendingTimeTimer(room);
    room.status = 'preparing';
    room.pendingUndo = null;
    room.pendingTime = null;
    room.hostReady = false;
    room.guestReady = false;
    room.selection = null;
    const code = room.host ? room.host.roomCode : null;
    const payload = { type: 'gameEnd', code, winner, reason: reason || '' };
    send(room.host, payload);
    send(room.guest, payload);
    console.log(`Room ${code || '?'}: game over, winner=${winner}`);
}

/* ---------- 服务端权威计时：每秒向双方推送 tick ---------- */
function broadcastTick(room) {
    send(room.host, { type: 'tick', time: room.timeLeft });
    send(room.guest, { type: 'tick', time: room.timeLeft });
}

function stopTimer(room) {
    if (room.timer) { clearInterval(room.timer); room.timer = null; }
    if (room.autoMoveTimer) { clearTimeout(room.autoMoveTimer); room.autoMoveTimer = null; }
}

function clearUndoRequestTimer(room) {
    if (room && room.undoRequestTimer) {
        clearTimeout(room.undoRequestTimer);
        room.undoRequestTimer = null;
    }
}

function clearPendingTimeTimer(room) {
    if (room && room.pendingTimeTimer) {
        clearTimeout(room.pendingTimeTimer);
        room.pendingTimeTimer = null;
    }
}

// keepTime=true：从当前 timeLeft 继续计时（悔棋被拒绝后恢复回合），
// 否则按 roundTime 重置（正常换手/开局）。
function startTimer(room, keepTime) {
    stopTimer(room);
    if (!keepTime) {
        room.selection = null;                 // 新回合/重开计时时清掉上一回合的选择点
        room.timeLeft = room.roundTime || ROUND_TIME;
    }
    broadcastTick(room);                       // 立即推一次，双端显示即时同步
    if (room.timeLeft <= 0) {
        // 暂停时刚好停在 0：恢复后仍留 1 秒手动落子窗口
        room.autoMoveTimer = setTimeout(() => {
            room.autoMoveTimer = null;
            if (room.status === 'playing' && room.timeLeft === 0) autoMove(room);
        }, 1000);
        return;
    }
    room.timer = setInterval(() => {
        if (room.status !== 'playing') {
            stopTimer(room);
            return;
        }
        room.timeLeft--;
        if (room.timeLeft <= 0) {
            room.timeLeft = 0;
            broadcastTick(room);
            // 到 0 后停止倒计时，并留 1 秒给仍在线的玩家手动落子；
            // 若无人落子，由服务端兜底自动落子，避免双方都挂起导致对局永久卡死。
            if (room.timer) { clearInterval(room.timer); room.timer = null; }
            if (room.autoMoveTimer) { clearTimeout(room.autoMoveTimer); room.autoMoveTimer = null; }
            room.autoMoveTimer = setTimeout(() => {
                room.autoMoveTimer = null;
                if (room.status === 'playing' && room.timeLeft === 0) autoMove(room);
            }, 1000);
            return;
        }
        broadcastTick(room);
    }, 1000);
}

function resetTimer(room) {
    startTimer(room);
}

function autoMove(room) {
    if (!room || room.status !== 'playing') return;
    if (room.pendingUndo) return;   // 悔棋等待期间计时已暂停，绝不能被超时落子抢先
    const color = room.turn;
    if (color !== 'black' && color !== 'white') return;
    // 5 种字都可以使用；自动落子优先选择本局还没用过的字，让棋形更有变化。
    let pieceName = color + '_' + PIECES[0];
    for (const p of PIECES) {
        const candidate = color + '_' + p;
        if (!room.board.some(row => row.includes(candidate))) { pieceName = candidate; break; }
    }
    // 如果当前玩家已经在客户端选中了落子点，超时自动落子优先落在该点。
    // 选择点由 select 消息同步到服务端，并在换手/落子/重开计时后立即清除。
    let target = null;
    if (room.selection && room.selection.color === color &&
        Number.isInteger(room.selection.row) && Number.isInteger(room.selection.col) &&
        room.selection.row >= 0 && room.selection.row < BOARD_SIZE &&
        room.selection.col >= 0 && room.selection.col < BOARD_SIZE &&
        !room.board[room.selection.row][room.selection.col]) {
        target = room.selection;
    }
    if (target) {
        applyMove(room, color, target.row, target.col, pieceName, null);
        return;
    }
    for (let row = 0; row < BOARD_SIZE; row++) {
        for (let col = 0; col < BOARD_SIZE; col++) {
            if (!room.board[row][col]) {
                applyMove(room, color, row, col, pieceName, null);
                return;
            }
        }
    }
}

function deleteRoom(code) {
    const room = rooms[code];
    if (!room) return;
    stopTimer(room);
    clearUndoRequestTimer(room);
    clearPendingTimeTimer(room);
    if (room.host) room.host.roomCode = null;
    if (room.guest) room.guest.roomCode = null;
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

function newRoom(host, guest, password, status) {
    return {
        host,
        hostReady: false,
        guest,
        guestReady: false,
        status,
        password,
        hostColor: 'black',
        guestColor: 'white',
        gameNo: 0,
        timer: null,
        autoMoveTimer: null,
        timeLeft: ROUND_TIME,
        roundTime: ROUND_TIME,
        board: emptyBoard(),
        turn: 'black',
        selection: null,
        moves: [],
        undoCount: { black: 0, white: 0 },
        undoBlock: { black: false, white: false },
        pendingUndo: null,
        undoRequestTimer: null,
        pendingTime: null,
        pendingTimeTimer: null
    };
}

/*
房间生命周期：
- 房间归房主所有：房主退出/断开，房间销毁。
- 双方在场（preparing/playing）时，任一方退出，都通知对手 opponentLeft 并销毁房间。
- 对局结束（gameOver 消息）后房间保留（status 回 preparing），可再来一局。
*/
function leaveRoom(ws) {
    if (!ws.roomCode) return;
    const code = ws.roomCode;
    const room = rooms[code];
    if (!room) {
        ws.roomCode = null;
        return;
    }
    const other = opponentOf(room, ws);
    if (other && (room.status === 'preparing' || room.status === 'playing')) {
        send(other, { type: 'opponentLeft' });
    }
    deleteRoom(code);
}

// 落子统一入口：更新服务端棋盘、步史、回合并同步双方（senderWs=null 表示服务端自动落子）
function applyMove(room, color, row, col, name, senderWs) {
    if (!room || room.status !== 'playing') return false;
    if (room.board[row][col]) return false;
    room.board[row][col] = name;
    room.moves.push({ color, name, row, col });
    room.selection = null;           // 落子后旧选择点立即失效
    room.turn = otherColor(color);
    // 悔棋封锁只在“被拒绝的那个回合”有效；换手后双方都解除。
    // 不能只解除落子方：被拒绝的一方可能在对方悔棋成功、回合切走后又恢复申请资格。
    room.undoBlock = { black: false, white: false };
    if (room.pendingUndo) {
        // 新落子后旧的悔棋请求自动作废；明确通知双方，特别是发起方（它收不到自己的落子回显）
        const pending = room.pendingUndo;
        room.pendingUndo = null;
        clearUndoRequestTimer(room);
        send(pending.requester, { type: 'undoExpired' });
        send(pending.responder, { type: 'undoExpired' });
    }

    const moveMsg = { type: 'move', row, col, chessName: name };
    // 双方都下发：客户端联机落子以服务端回执为准，发送方也不再本地抢先落子。
    // 这样超时自动落子/网络乱序时，双方棋盘始终来自同一条服务端消息。
    send(room.host, moveMsg);
    send(room.guest, moveMsg);
    const result = checkBoardResult(room.board);
    if (result) {
        finishGame(room, result.winner, 'board');
        return true;
    }
    resetTimer(room);
    return true;
}

function handleMessage(ws, msg) {
    switch (msg.type) {
        case 'create': {
            removeFromQueue(ws);
            if (ws.roomCode) {
                const current = rooms[ws.roomCode];
                if (current && current.guest) {
                    send(ws, { type: 'error', message: '请先退出当前房间' });
                    return;
                }
                if (current && current.host !== ws) {
                    send(ws, { type: 'error', message: '请先退出当前房间' });
                    return;
                }
                if (current) leaveRoom(ws);
                else ws.roomCode = null;
            }
            const code = generateCode();
            // 私密房：生成 4 位数字密码，加入时必须输入正确密码
            const isPrivate = msg.private === true;
            rooms[code] = newRoom(ws, null, isPrivate ? String(Math.floor(1000 + Math.random() * 9000)) : null, 'waiting');
            ws.roomCode = code;
            send(ws, {
                type: 'created',
                code,
                password: rooms[code].password,
                color: rooms[code].hostColor,
                roundTime: rooms[code].roundTime
            });
            console.log(`Room ${code} created by host${isPrivate ? ' (private)' : ''}`);
            break;
        }

        case 'join': {
            removeFromQueue(ws);
            const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
            if (!/^\d{6}$/.test(code)) {
                send(ws, { type: 'error', message: '房间号格式不正确' });
                return;
            }
            // 同一连接每分钟最多尝试 20 次，降低暴力猜房号/猜密码的可能
            const now = Date.now();
            if (!Array.isArray(ws.joinAttempts)) ws.joinAttempts = [];
            ws.joinAttempts = ws.joinAttempts.filter(t => now - t < 60000);
            if (ws.joinAttempts.length >= 20) {
                send(ws, { type: 'error', message: '尝试过于频繁，请稍后再试' });
                return;
            }
            ws.joinAttempts.push(now);

            // 先校验目标房间，确认可以加入后再离开当前房间，避免一次失败的加入把原房间拆掉
            const room = rooms[code];
            if (!room) {
                send(ws, { type: 'error', message: '房间不存在或密码错误' });
                return;
            }
            if (room.host === ws) {
                send(ws, { type: 'error', message: '不能加入自己的房间' });
                return;
            }
            if (room.status !== 'waiting' || room.guest) {
                send(ws, { type: 'error', message: '房间已满' });
                return;
            }
            if (room.password) {
                const pass = typeof msg.password === 'string' ? msg.password.trim() : '';
                if (!pass) {
                    send(ws, { type: 'error', message: '该房间需要密码' });
                    return;
                }
                if (pass !== room.password) {
                    send(ws, { type: 'error', message: '房间不存在或密码错误' });
                    return;
                }
            }
            if (ws.roomCode) {
                const current = rooms[ws.roomCode];
                if (current && current.guest) {
                    send(ws, { type: 'error', message: '请先退出当前房间' });
                    return;
                }
                if (current && current.host !== ws) {
                    send(ws, { type: 'error', message: '请先退出当前房间' });
                    return;
                }
                if (current) leaveRoom(ws);
                else ws.roomCode = null;
            }
            room.guest = ws;
            ws.roomCode = code;
            room.status = 'preparing';
            room.guestReady = false;
            send(room.host, { type: 'start', code, roundTime: room.roundTime });
            send(ws, {
                type: 'joined',
                code,
                color: room.guestColor,
                roundTime: room.roundTime
            });
            console.log(`Room ${code}: guest joined, preparing`);
            break;
        }

        case 'ready': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            if (room.status === 'playing') return;
            if (ws === room.host) room.hostReady = true;
            else if (ws === room.guest) room.guestReady = true;
            else return;
            if (!room.guest || !room.hostReady || !room.guestReady) return;

            // 每局开始前交换颜色；服务端是唯一真相，客户端只使用 gameStart.role
            if (room.gameNo > 0) {
                const oldHostColor = room.hostColor;
                room.hostColor = room.guestColor;
                room.guestColor = oldHostColor;
            }
            room.gameNo++;
            room.hostReady = false;
            room.guestReady = false;
            room.status = 'playing';
            room.board = emptyBoard();
            room.turn = 'black';
            room.selection = null;
            room.moves = [];
            room.undoCount = { black: 0, white: 0 };
            room.undoBlock = { black: false, white: false };
            room.pendingUndo = null;
            room.pendingTime = null;
            clearUndoRequestTimer(room);
            clearPendingTimeTimer(room);

            send(room.host, { type: 'gameStart', code: ws.roomCode, role: room.hostColor, roundTime: room.roundTime });
            send(room.guest, { type: 'gameStart', code: ws.roomCode, role: room.guestColor, roundTime: room.roundTime });
            startTimer(room);   // 服务端权威计时开始
            console.log(`Room ${ws.roomCode}: both ready, game ${room.gameNo}, playing`);
            break;
        }

        // 玩家在客户端选中的放置点：只作为超时自动落子的目标，不直接改变棋盘。
        case 'select': {
            const room = rooms[ws.roomCode];
            if (!room || room.status !== 'playing') return;
            const color = colorOf(room, ws);
            if (!color || color !== room.turn) return;
            if (msg.clear === true) {
                if (room.selection && room.selection.color === color) room.selection = null;
                return;
            }
            const row = msg.row;
            const col = msg.col;
            if (!Number.isInteger(row) || !Number.isInteger(col) ||
                row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE ||
                room.board[row][col]) {
                return;
            }
            room.selection = { color, row, col };
            break;
        }

        case 'move': {
            const room = rooms[ws.roomCode];
            if (!room || room.status !== 'playing') {
                send(ws, { type: 'moveRejected', message: '当前不在对局中' });
                return;
            }
            const color = colorOf(room, ws);
            if (!color) {
                send(ws, { type: 'moveRejected', message: '当前无法落子' });
                return;
            }
            if (color !== room.turn) {
                sendStateSync(ws, room, '当前不是你的回合，棋盘已同步');
                return;
            }
            const row = msg.row;
            const col = msg.col;
            if (!Number.isInteger(row) || !Number.isInteger(col) ||
                row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) {
                send(ws, { type: 'moveRejected', message: '落子位置无效' });
                return;
            }
            const name = msg.chessName;
            if (!isValidChessName(name) || name.slice(0, 5) !== color) {
                send(ws, { type: 'moveRejected', message: '落子无效' });
                return;
            }
            if (room.board[row][col]) {
                sendStateSync(ws, room, '该位置已有棋子，棋盘已同步');
                return;
            }
            // 规则允许任意时候重复选择每一种棋子，服务端不再限制棋子是否已经用过。
            applyMove(room, color, row, col, name, ws);
            break;
        }

        // 悔棋：请求方发起，对手同意后服务端撤销并广播
        case 'undoRequest': {
            const room = rooms[ws.roomCode];
            const rejectUndo = (message) => send(ws, { type: 'undoRequestRejected', message });
            if (!room || room.status !== 'playing') {
                rejectUndo('当前不在对局中，无法悔棋');
                return;
            }
            const color = colorOf(room, ws);
            const other = opponentOf(room, ws);
            if (!color || !other) {
                rejectUndo('当前无法发起悔棋');
                return;
            }
            if (room.pendingUndo) {
                rejectUndo('已有悔棋请求待处理');
                return;
            }
            if ((room.undoCount[color] || 0) >= MAX_UNDO) {
                rejectUndo('悔棋次数已用完');
                return;
            }
            // 悔棋被拒绝或超时后，本回合不能再申请（防止反复骚扰）
            if (room.undoBlock[color]) {
                rejectUndo('本回合悔棋请求已被拒绝，换手后才能再次申请');
                return;
            }
            // 请求方还没有落过子则无法悔棋
            if (!room.moves.some(m => m.color === color)) {
                rejectUndo('还没有可悔的棋');
                return;
            }
            room.pendingUndo = { fromColor: color, requester: ws, responder: other };
            // 悔棋等待期间暂停服务端计时：否则确认框还开着就被超时自动落子作废，
            // 对应答方不公平。
            stopTimer(room);
            // 但暂停不能无限期：应答方不操作时必须自动结束请求并恢复计时。
            clearUndoRequestTimer(room);
            room.undoRequestTimer = setTimeout(() => {
                room.undoRequestTimer = null;
                if (!room.pendingUndo) return;
                const pending = room.pendingUndo;
                room.pendingUndo = null;
                // 超时与手动拒绝完全一致：请求方本回合内不能再申请悔棋。
                room.undoBlock[pending.fromColor] = true;
                const timeoutMsg = { type: 'undoTimeout', fromColor: pending.fromColor };
                send(pending.requester, timeoutMsg);
                send(pending.responder, timeoutMsg);
                if (room.status === 'playing') startTimer(room, true);
            }, UNDO_REQUEST_TIMEOUT);
            // 预览同意后会被撤掉的棋子，双方棋盘同步高亮，确认时能直观看清影响范围。
            const preview = undoRemovalData(undoRemovalPreview(room, color));
            // 给请求方一个明确回执，客户端据此进入“等待对方处理”状态
            send(ws, { type: 'undoRequested', removed: preview });
            send(other, { type: 'undoRequest', fromColor: color, removed: preview });
            break;
        }

        case 'undoAgree': {
            const room = rooms[ws.roomCode];
            if (!room || room.status !== 'playing') return;
            const pending = room.pendingUndo;
            if (!pending || pending.responder !== ws) return;
            clearUndoRequestTimer(room);
            const requesterColor = pending.fromColor;
            if ((room.undoCount[requesterColor] || 0) >= MAX_UNDO) {
                send(pending.requester, { type: 'undoRequestRejected', message: '悔棋次数已用完' });
                room.pendingUndo = null;
                startTimer(room, true);
                return;
            }
            if (!room.moves.length) {
                send(pending.requester, { type: 'undoRequestRejected', message: '对方已无棋可悔' });
                room.pendingUndo = null;
                startTimer(room, true);
                return;
            }
            // 撤销规则：
            // - 最后一手是申请方 → 只撤销这一手；
            // - 最后一手是对方 → 双方上一步各撤一手（对方最后一手 + 申请方最后一手）；
            // - 悔棋成功后回合回到申请方。
            const removed = [room.moves[room.moves.length - 1]];
            const spliceIdx = [room.moves.length - 1];
            if (removed[0].color !== requesterColor) {
                let found = -1;
                for (let i = room.moves.length - 2; i >= 0; i--) {
                    if (room.moves[i].color === requesterColor) { found = i; break; }
                }
                if (found === -1) {
                    send(pending.requester, { type: 'undoRequestRejected', message: '对方已无棋可悔' });
                    room.pendingUndo = null;
                    startTimer(room, true);
                    return;
                }
                removed.push(room.moves[found]);
                spliceIdx.push(found);
            }
            // 从 moves 中移除（索引从大到小），同时把棋盘上的对应位置清空
            spliceIdx.sort((a, b) => b - a);
            spliceIdx.forEach(i => {
                const move = room.moves.splice(i, 1)[0];
                if (move) room.board[move.row][move.col] = null;
            });
            room.undoCount[requesterColor] = (room.undoCount[requesterColor] || 0) + 1;
            // 悔棋成功会切换回合，上一回合的悔棋封锁全部失效。
            room.undoBlock = { black: false, white: false };
            room.turn = requesterColor;
            room.pendingUndo = null;

            const undoMsg = {
                type: 'undo',
                removed: removed.map(m => ({ row: m.row, col: m.col, name: m.name })),
                color: requesterColor,
                undoCount: room.undoCount[requesterColor]
            };
            send(room.host, undoMsg);
            send(room.guest, undoMsg);
            startTimer(room);
            console.log(`Room ${ws.roomCode}: undo by ${requesterColor}`);
            break;
        }

        case 'undoReject': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            const pending = room.pendingUndo;
            if (!pending || pending.responder !== ws) return;
            clearUndoRequestTimer(room);
            // 拒绝后：请求方本回合不能再申请悔棋；任意换手后自动解除。
            room.undoBlock[pending.fromColor] = true;
            send(pending.requester, { type: 'undoReject' });
            room.pendingUndo = null;
            // 恢复暂停的回合计时，从请求时的剩余秒数继续
            startTimer(room, true);
            break;
        }

        // 计时设置：请求方发起，对方同意后房间 roundTime 生效并广播
        case 'timeRequest': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            const color = colorOf(room, ws);
            if (!color) return;
            const t = Number(msg.time);
            if (!Number.isInteger(t) || t < 5 || t > 60) {
                send(ws, { type: 'error', message: '回合时间需在 5-60 秒之间' });
                return;
            }
            if (room.status === 'playing') {
                send(ws, { type: 'error', message: '对局中无法修改回合时间' });
                return;
            }
            if (room.pendingTime) {
                send(ws, { type: 'error', message: '已有计时修改请求待处理' });
                return;
            }
            const other = opponentOf(room, ws);
            if (!other) {
                // 还没人加入：直接生效
                room.roundTime = t;
                send(ws, { type: 'timeSet', time: t, solo: true });
                return;
            }
            room.pendingTime = { fromColor: color, time: t, requester: ws, responder: other };
            clearPendingTimeTimer(room);
            room.pendingTimeTimer = setTimeout(() => {
                room.pendingTimeTimer = null;
                if (!room.pendingTime) return;
                const pending = room.pendingTime;
                room.pendingTime = null;
                send(pending.requester, { type: 'timeRequestTimeout' });
                send(pending.responder, { type: 'timeRequestTimeout' });
            }, TIME_REQUEST_TIMEOUT);
            send(other, { type: 'timeRequest', time: t, fromColor: color });
            break;
        }

        case 'timeAgree': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            const pending = room.pendingTime;
            if (!pending || pending.responder !== ws) return;
            clearPendingTimeTimer(room);
            if (room.status === 'playing') {
                room.pendingTime = null;
                return;
            }
            room.roundTime = pending.time;
            room.pendingTime = null;
            send(room.host, { type: 'timeSet', time: room.roundTime, fromColor: pending.fromColor });
            send(room.guest, { type: 'timeSet', time: room.roundTime, fromColor: pending.fromColor });
            console.log(`Room ${ws.roomCode}: roundTime = ${room.roundTime}s`);
            break;
        }

        case 'timeReject': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            const pending = room.pendingTime;
            if (!pending || pending.responder !== ws) return;
            clearPendingTimeTimer(room);
            send(pending.requester, { type: 'timeReject' });
            room.pendingTime = null;
            break;
        }

        case 'surrender': {
            // 任一方认输：本局判负/判胜，房间保留（可再来一局），双方收到后各自结算
            const room = rooms[ws.roomCode];
            if (!room || room.status !== 'playing') return;
            const color = colorOf(room, ws);
            if (!color) return;
            const winner = otherColor(color);
            stopTimer(room);
            clearUndoRequestTimer(room);
            clearPendingTimeTimer(room);
            room.status = 'preparing';
            room.pendingUndo = null;
            room.pendingTime = null;
            room.hostReady = false;
            room.guestReady = false;
            send(room.host, { type: 'surrender', winner });
            send(room.guest, { type: 'surrender', winner });
            console.log(`Room ${ws.roomCode}: ${color} surrendered, room kept for rematch`);
            break;
        }

        case 'gameOver': {
            const room = rooms[ws.roomCode];
            if (!room || room.status !== 'playing') return;
            const color = colorOf(room, ws);
            if (!color) return;
            // 兼容旧客户端：不再信任客户端口头宣布结束，而是按服务端棋盘重新判定。
            const result = checkBoardResult(room.board);
            if (!result) {
                send(ws, { type: 'error', message: '对局尚未结束' });
                return;
            }
            finishGame(room, result.winner, 'client');
            break;
        }

        /* 联机快捷聊天：只允许固定短语，校验通过后转发给对方（并回执给发送方用于本端显示） */
        case 'chat': {
            const room = rooms[ws.roomCode];
            if (!room) return;
            if (!colorOf(room, ws)) return;
            const other = opponentOf(room, ws);
            if (!other) {
                send(ws, { type: 'error', message: '对手不在房间，无法聊天' });
                return;
            }
            const text = typeof msg.text === 'string' ? msg.text : '';
            if (CHAT_PHRASES.indexOf(text) === -1) return;   // 非固定短语：直接忽略
            // 服务端限频：与 README 的 1.5 秒/条一致，防止自定义客户端刷屏和连续语音骚扰。
            const now = Date.now();
            if (now - (ws.lastChatAt || 0) < 1500) {
                send(ws, { type: 'chatRejected', message: '发言太快，请稍后再试' });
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
                if (old && old.guest) {
                    send(ws, { type: 'error', message: '当前已在房间中，无法匹配' });
                    return;
                }
                if (old) leaveRoom(ws);   // 只是自己创建的空房间：销毁后进入匹配
                else ws.roomCode = null;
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
            // 配对成功：创建房间，双方收到颜色后各自点击开始
            const code = generateCode();
            rooms[code] = newRoom(opponent, ws, null, 'preparing');
            opponent.roomCode = code;
            ws.roomCode = code;
            send(opponent, {
                type: 'matched',
                code,
                color: rooms[code].hostColor,
                roundTime: rooms[code].roundTime
            });
            send(ws, {
                type: 'matched',
                code,
                color: rooms[code].guestColor,
                roundTime: rooms[code].roundTime
            });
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

        default:
            break;
    }
}

wss.on('connection', (ws) => {
    ws.roomCode = null;
    ws.joinAttempts = [];
    ws.lastChatAt = 0;
    ws.isAlive = true;

    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', (err) => {
        console.warn('WebSocket error:', err.message);
    });

    ws.on('message', (data) => {
        try {
            let msg;
            try { msg = JSON.parse(data); } catch (e) { return; }
            if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
            if (typeof msg.type !== 'string') return;
            handleMessage(ws, msg);
        } catch (err) {
            // 单条消息处理异常不能拖垮整个进程
            console.error('WebSocket message error:', err);
        }
    });

    ws.on('close', () => {
        removeFromQueue(ws);
        leaveRoom(ws);
    });
});

wss.on('error', (err) => {
    console.error('WebSocket server error:', err);
});

// 心跳：清理掉线但未正常关闭的连接，避免房间永久占位
const heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
            try { ws.terminate(); } catch (e) { /* ignore */ }
            return;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch (e) {
            try { ws.terminate(); } catch (err) { /* ignore */ }
        }
    });
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

httpServer.listen(PORT, () => {
    console.log(`五子棋已启动，浏览器打开 http://服务器公网IP:${PORT} 即可游玩`);
    console.log(`（页面 http://...:${PORT} 与联机 ws://...:${PORT} 同端口，页面会自动连接）`);
});
//（注：内容由AI生成）
