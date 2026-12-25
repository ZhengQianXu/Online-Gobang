(function () {
    var BOARD_SIZE = 15;
    var ROUND_TIME = 20;   // 单回合计时秒数，与服务端权威计时一致（对齐原版 mygame_server.py）

    /* 应用版本号（与 android/app/src/main/AndroidManifest.xml 的 versionName 保持一致，
       构建脚本 build.ps1 会校验两者相同，改版本时两处一起改） */
    var APP_VERSION = '1.2.2';
    var APP_AUTHOR = 'ZhengQianXu';
    var APP_EMAIL = '2059984809@qq.com';
    var APP_GITHUB = 'https://github.com/ZhengQianXu';
    var APP_COPYRIGHT = '© 2026 ZhengQianXu 保留所有权利';
    // 新棋盘图片（888x888，15路）实测：网格线区从 30.5px 到 857px，共 14 个间距，
    // 落子点（交叉点）按此精确定位，确保每个放置点都落在棋盘的交叉点上
    var BOARD_MARGIN_PCT = 30.5 / 888 * 100;            // ≈ 3.4347%
    var BOARD_SPACING_PCT = (857 - 30.5) / 888 / 14 * 100;   // ≈ 6.6482%

    var PIECES = ['zhe', 'shui', 'beng', 'de', 'zhu'];
    var PIECE_CHAR = { zhe: '这', shui: '谁', beng: '绷', de: '得', zhu: '住' };

    var DIR = {
        Up: { x: 1, y: 0 }, Down: { x: -1, y: 0 },
        Left: { x: 0, y: -1 }, Right: { x: 0, y: 1 },
        LeftUp: { x: 1, y: -1 }, RightDown: { x: -1, y: 1 },
        LeftDown: { x: -1, y: -1 }, RightUp: { x: 1, y: 1 }
    };
    var DIR_PAIRS = [
        [DIR.Up, DIR.Down], [DIR.LeftUp, DIR.RightDown],
        [DIR.Left, DIR.Right], [DIR.LeftDown, DIR.RightUp]
    ];

    // WebSocket 地址：默认跟随页面所在地址（同主机、同端口），一体式部署下页面与联机同端口；
    // https 页面自动使用 wss。如需连到其它地址，可在页面加载前设置 window.GOBANG_WS_URL 覆盖，例如：
    // <script>window.GOBANG_WS_URL = 'ws://192.168.1.100:8081';</script>
    function defaultWsUrl() {
        var host = location.hostname || 'localhost';
        var port = location.port || (location.protocol === 'https:' ? '443' : '80');
        var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
        return proto + host + ':' + port;
    }
    var WS_URL = (typeof window.GOBANG_WS_URL === 'string' && window.GOBANG_WS_URL)
        ? window.GOBANG_WS_URL
        : defaultWsUrl();

    var state = {
        mode: 'local',
        isGamePlaying: false,
        isBlackRound: true,
        myColor: null,
        selectedChessName: '',
        selectedCell: null,
        boardChesses: [],
        canPlace: [],
        curChessSum: 0,
        lastChessSum: 0,
        roundSurplusTime: ROUND_TIME,
        isBgmOn: true,
        isEffectOn: true,
        timerId: null,
        timeoutTimer: null,      // 本地计时归零后的自动落子定时器（悔棋/落子/结算时取消）
        lastTimestamp: 0,
        timeoutPending: false,   // 本地计时归零后等待自动落子（期间保持显示 0）
        lastServerTick: 0,       // 联机模式最近一次收到的服务端 tick
        isAiThinking: false,     // 人机模式：AI 思考期间忽略玩家点击
        undoLeft: { black: 3, white: 3 },   // 本局剩余悔棋次数：黑/白各自计数（本地双人分开、人机/联机各算各的）
        undoBlocked: false,      // 联机：悔棋被拒/超时后，本回合不能再申请；任意换手即解除
        undoRequestPending: false, // 联机：我发出的悔棋请求正在等待对方处理（期间禁止手动落子，避免与服务端撤销顺序冲突）
        undoPreview: [],         // 联机：当前悔棋请求同意后会被撤掉的棋子坐标 [{row,col}]
        iTimeRequester: false,   // 联机：本次计时修改请求是否由我发起（区分“对方已同意/你已同意”文案）
        onlineMovePending: false, // 联机：已发送落子，等待服务端权威回执；期间禁止再次落子
        aiPlayerColor: 'black',  // 人机模式：玩家执子颜色（每局结束双方交换，默认玩家黑先手）
        aiColorBeforePuzzle: null, // 进入残局前保存的人机执子颜色，返回人机时恢复
        moveHistory: [],         // 本局落子记录 [{row,col,name}]，供悔棋撤销
        roundTime: ROUND_TIME,   // 回合时间（秒），5-60，可自定义；联机双方同意后同步
        aiTimer: null,           // 人机模式 AI 落子的延迟定时器（悔棋时需取消）
        aiFlashTimer: null,      // 残局挑战：AI 落子高亮动画的收起定时器
        ws: null,
        wsQueue: [],             // 连接建立前暂存的待发送消息，避免多个 onopen 互相覆盖
        exitPending: false,      // 已点击退出房间：忽略仍在途的 created/joined/start 响应
        roomCode: '',
        onlineConnected: false,
        roomFull: false,       // 对手是否已加入房间（true 才算进入联机场景，此时禁止切模式/重开弹窗）
        opponentLeft: false,      // 是否因对手退出而离开房间（决定退出提示文案）
        matching: false,          // 联机：是否正在随机匹配对手
        chatLog: [],              // 联机快捷聊天记录 [{who:'me'|'opp', text}]
        puzzleIdx: -1,            // 残局挑战：当前残局索引（-1 = 未选）
        puzzleFailReason: ''      // 残局挑战：失败原因（结算画面展示）
    };

    var boardEl, timerEl, turnRoleEl, blackArrowEl, whiteArrowEl, roundLabelEl;
    var blackPiecesEl, whitePiecesEl;
    var startBtn, ruleBtn, suggestBtn, bgmBtn, effectBtn, exitBtn, surrenderBtn;
    var victoryOverlay, victoryTip, victoryImage, restartBtn, backBtn;
    var confirmOverlay, confirmTitle, confirmContent, confirmCancel, confirmOk;
    var roomOverlay, roomClose;
    var popupOverlay, popupTitle, popupContent, popupClose;
    var bgmAudio;
    var localModeBtn, aiModeBtn, onlineModeBtn;
    var aiLevelBar, aiEasyBtn, aiNormalBtn, aiHardBtn;
    var undoBtn, timeBtn, timeOverlay, timeInput, timeOk, timeCancel;
    var pendingConfirmAction = '';   // 确认框用途：'' | 'exit' | 'undo' | 'time' | 'surrender'
    var pendingUndoColor = '';       // 待同意的悔棋请求方颜色
    var pendingTimeValue = 0;        // 待同意的计时修改值（秒）
    var pendingTimeColor = '';       // 待同意的计时请求方颜色
    var createRoomBtn, joinRoomBtn, roomCodeInput, roomPassInput, privateRoomCb, onlineStatus, onlineStatusBar;
    var recordBtn, recordsOverlay, recordsSummary, recordsModes, recordClearBtn, recordCloseBtn;
    var boardWrapper = null;
    var puzzleModeBtn, puzzleOverlay, puzzleList, puzzleClose;
    var matchBtn;
    var chatBtn, chatOverlay, chatLogEl, chatPhrasesEl, chatClose, chatBubbles;
    var chatVoiceTimer = null;   // 快捷聊天语音的延迟句柄（离开房间/结算时取消）

    var intersectionEls = [];
    var pieceEls = { black: [], white: [] };

    function $(id) { return document.getElementById(id); }

    function chessImage(name) { return 'Resources/chess/' + name + '.png'; }
    function effectSound(name) { return 'Resources/music/' + name + '.mp3'; }

    /* ---------- 棋盘尺寸：保证正方形且适配屏幕 ---------- */
    function resizeBoard() {
        if (!boardWrapper || !boardEl) return;
        var cs = getComputedStyle(boardWrapper);
        var padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
        var padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
        var w = boardWrapper.clientWidth - padX;
        var h = boardWrapper.clientHeight - padY;
        var s = Math.max(1, Math.floor(Math.min(w, h)));
        boardEl.style.width = s + 'px';
        boardEl.style.height = s + 'px';
    }

    function buildBoard() {
        boardEl.innerHTML = '';
        intersectionEls = [];
        for (var r = 0; r < BOARD_SIZE; r++) {
            var row = [];
            for (var c = 0; c < BOARD_SIZE; c++) {
                var el = document.createElement('div');
                el.className = 'intersection';
                el.dataset.row = r;
                el.dataset.col = c;
                var left = BOARD_MARGIN_PCT + c * BOARD_SPACING_PCT;
                var top = BOARD_MARGIN_PCT + r * BOARD_SPACING_PCT;
                el.style.left = left + '%';
                el.style.top = top + '%';
                el.addEventListener('click', onIntersectionClick);
                boardEl.appendChild(el);
                row.push(el);
            }
            intersectionEls.push(row);
        }
        resizeBoard();
    }

    function buildPieceTrays() {
        blackPiecesEl.innerHTML = '';
        whitePiecesEl.innerHTML = '';
        pieceEls = { black: [], white: [] };
        PIECES.forEach(function (p) {
            var bName = 'black_' + p;
            var wName = 'white_' + p;
            var bItem = makePieceItem(bName);
            var wItem = makePieceItem(wName);
            blackPiecesEl.appendChild(bItem);
            whitePiecesEl.appendChild(wItem);
            pieceEls.black.push(bItem);
            pieceEls.white.push(wItem);
        });
    }

    function makePieceItem(name) {
        var item = document.createElement('div');
        item.className = 'piece-item';
        item.dataset.name = name;
        var img = document.createElement('img');
        img.src = chessImage(name);
        img.alt = PIECE_CHAR[name.split('_')[1]];
        item.appendChild(img);
        item.addEventListener('click', function () { onSelectChess(name); });
        return item;
    }

    function onSelectChess(chessName) {
        if (!state.isGamePlaying || typeof chessName !== 'string') return;
        if ((state.mode === 'ai' || state.mode === 'puzzle') && !isPlayerTurn()) return;   // 人机/残局：非玩家回合玩家不能选子
        var color = chessName.substring(0, 5);
        if ((state.isBlackRound && color === 'white') ||
            (!state.isBlackRound && color === 'black')) return;
        if (state.mode === 'online' && state.myColor && color !== state.myColor) return;
        if (state.mode === 'ai' && color !== state.aiPlayerColor) return;   // 人机：玩家只能选自己颜色的棋子
        if (state.mode === 'puzzle' && color !== state.myColor) return;     // 残局：玩家只能选自己颜色（黑）的棋子
        // 5 种字随时都可以选择、重复使用；是否已经用过不影响可选状态。
        state.selectedChessName = chessName;
        pieceEls.black.forEach(function (el) {
            el.classList.toggle('selected', el.dataset.name === chessName);
        });
        pieceEls.white.forEach(function (el) {
            el.classList.toggle('selected', el.dataset.name === chessName);
        });
    }

    // 当前该谁落子
    function currentTurnColor() {
        return state.isBlackRound ? 'black' : 'white';
    }

    // 当前是否由本端玩家操作（本地双人始终可操作）
    function isLocalTurn() {
        var color = currentTurnColor();
        if (state.mode === 'local') return true;
        if (state.mode === 'online') return state.myColor === color;
        if (state.mode === 'ai' || state.mode === 'puzzle') return isPlayerTurn();
        return false;
    }

    // 当前颜色尚未使用过的棋子字（用于默认选子和 AI 偏好，不再限制落子）
    function unusedPieces(color) {
        return PIECES.filter(function (p) { return !hasUsed(color + '_' + p); });
    }

    // 自动选中当前回合的棋子；优先未用过的字，但全部棋子始终都可以手动选择
    function selectDefaultPiece(color) {
        var unused = unusedPieces(color);
        var piece = unused.length ? unused[0] : PIECES[0];
        onSelectChess(color + '_' + piece);
    }

    // 只在轮到本端时自动选子；联机对手回合/人机 AI 回合保持不选中
    function selectTurnDefault() {
        if (isLocalTurn()) selectDefaultPiece(currentTurnColor());
    }

    // 5 种棋子任何时候都可以选择；保留此函数用于清除历史版本可能残留的置灰状态
    function updatePieceAvailability() {
        ['black', 'white'].forEach(function (color) {
            (pieceEls[color] || []).forEach(function (el) {
                el.classList.remove('disabled');
            });
        });
    }

    function onIntersectionClick(e) {
        if (!state.isGamePlaying) return;
        if (state.mode === 'online' && state.onlineMovePending) return;
        if (state.mode === 'online' && state.undoRequestPending) {
            // 请求方等待期间禁止手动落子：否则服务端可能先撤销、再收到这步棋，导致双方棋盘顺序不一致。
            showStatusBar('悔棋请求正在等待对方处理，请稍候…', 'info');
            return;
        }
        if (state.isAiThinking) return;                          // 人机/残局：AI 思考期间忽略点击
        if ((state.mode === 'ai' || state.mode === 'puzzle') && !isPlayerTurn()) return;   // 人机/残局：非玩家回合不能落子
        if (state.mode === 'online' && state.myColor &&
            ((state.isBlackRound && state.myColor !== 'black') ||
             (!state.isBlackRound && state.myColor !== 'white'))) return;
        var cell = e.currentTarget;
        var row = parseInt(cell.dataset.row, 10);
        var col = parseInt(cell.dataset.col, 10);
        if (!state.selectedChessName) return;
        if (!state.canPlace[row][col]) return;

        if (state.selectedCell) {
            if (state.selectedCell.row === row && state.selectedCell.col === col) {
                placeChess(row, col);
                return;
            } else {
                intersectionEls[state.selectedCell.row][state.selectedCell.col]
                    .classList.remove('selected');
            }
        }
        state.selectedCell = { row: row, col: col };
        cell.classList.add('selected');
        // 联机：把当前选中的放置点同步给服务端，供回合超时时优先自动落在这里。
        if (state.mode === 'online') sendNow({ type: 'select', row: row, col: col });
    }

    function placeChess(row, col) {
        if (!state.isGamePlaying) return;
        if (state.mode === 'online' && state.onlineMovePending) return;
        if (state.mode === 'online' && state.undoRequestPending) {
            showStatusBar('悔棋请求正在等待对方处理，请稍候…', 'info');
            return;
        }
        if (!Number.isInteger(row) || !Number.isInteger(col) ||
            row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;
        if (!state.canPlace[row][col]) return;
        var chessName = state.selectedChessName;
        if (typeof chessName !== 'string') return;
        var color = chessName.substring(0, 5);
        if (color !== currentTurnColor()) return;

        // 联机：先发服务端，等服务器权威回执后再落子。
        // 不再“先本地落子、再等服务端拒绝后回滚”：超时自动落子/网络乱序时，
        // 乐观落子会让本地先弹出假胜利，之后 sync 被结算状态挡住，双方棋盘永久分叉。
        if (state.mode === 'online') {
            if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
                showStatusBar('连接已断开，无法落子', 'error');
                return;
            }
            try {
                state.ws.send(JSON.stringify({
                    type: 'move', row: row, col: col, chessName: chessName
                }));
            } catch (e) {
                showStatusBar('落子发送失败，请检查网络', 'error');
                return;
            }
            state.onlineMovePending = true;
            return;
        }

        clearUndoPreview();   // 新落子会作废待处理的悔棋请求，预览高亮立即失效
        var chess = document.createElement('img');
        chess.className = 'chess';
        chess.src = chessImage(chessName);
        chess.alt = PIECE_CHAR[chessName.split('_')[1]];
        chess.style.left = (BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT) + '%';
        chess.style.top = (BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT) + '%';
        boardEl.appendChild(chess);
        // 残局挑战：给 AI 刚落下的这枚棋子加高亮环（残局初始棋子多，不加高亮根本找不到白方下在哪）
        if (state.mode === 'puzzle' && color === aiColor()) markLastAiMove(chess);

        state.boardChesses[row][col] = chessName;
        state.canPlace[row][col] = false;
        intersectionEls[row][col].classList.remove('selected');
        state.selectedCell = null;
        state.curChessSum++;
        state.moveHistory.push({ row: row, col: col, name: chessName });   // 悔棋步史
        state.undoBlocked = false;   // 换手后解除“悔棋被拒”的本回合申请限制
        updatePieceAvailability();

        if (state.isEffectOn) {
            var soundName = chessName.substring(6);
            playEffect(soundName);
        }

        var winInfo = isVictory(row, col, chessName);
        if (winInfo) {
            highlightWinning(winInfo.cells);
            // 彩蛋：获胜 5 子恰好按“这谁绷得住”顺序连成，触发结算画面雨
            gameOver(chessName.substring(0, 5), isEggWin(winInfo.cells));
            return;
        }
        // 棋盘放满仍无胜负才判平局（棋子可以重复使用，但一线仍须由 5 个不同字组成）
        if (state.curChessSum >= BOARD_SIZE * BOARD_SIZE) {
            gameOver('draw');
            return;
        }
        // 残局挑战：不限制步数，只要玩家先连成五子即挑战成功（白方先成五子或棋盘放满则失败）
        if (state.mode === 'puzzle' && chessName.indexOf(state.myColor) === 0) {
            updatePuzzleStatus();
        }
        switchRound();

        // 人机/残局模式：玩家落子后轮到 AI（AI 执玩家反色），延迟模拟思考后自动落子
        if ((state.mode === 'ai' || state.mode === 'puzzle') && !isPlayerTurn() && state.isGamePlaying) {
            scheduleAiMove();
        }
    }

    function applyOpponentMove(row, col, chessName) {
        if (!state.isGamePlaying) return;
        if (!Number.isInteger(row) || !Number.isInteger(col) ||
            row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;
        if (typeof chessName !== 'string' ||
            !/^(black|white)_(zhe|shui|beng|de|zhu)$/.test(chessName)) return;
        // 以客户端当前回合作为最后一道校验，防止乱序/伪造消息把棋盘弄坏
        if (chessName.substring(0, 5) !== currentTurnColor()) return;
        if (state.boardChesses[row][col]) return;

        clearUndoPreview();   // 服务端落子会作废待处理的悔棋请求
        var chess = document.createElement('img');
        chess.className = 'chess';
        chess.src = chessImage(chessName);
        chess.alt = PIECE_CHAR[chessName.split('_')[1]];
        chess.style.left = (BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT) + '%';
        chess.style.top = (BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT) + '%';
        boardEl.appendChild(chess);

        state.boardChesses[row][col] = chessName;
        state.canPlace[row][col] = false;
        state.curChessSum++;
        state.moveHistory.push({ row: row, col: col, name: chessName });   // 悔棋步史
        state.undoRequestPending = false;   // 服务端落子会作废待处理的悔棋请求
        updatePieceAvailability();

        // 悔棋确认框还开着时棋盘已经更新（例如回合计时到 0 触发服务端自动落子）：
        // 旧请求已被服务端作废，收起确认框，避免玩家继续对着失效请求操作。
        if (pendingConfirmAction === 'undo') {
            hideConfirmOverlay();
            pendingConfirmAction = '';
            pendingUndoColor = '';
            clearUndoPreview();
            showStatusBar('棋盘已更新，本次悔棋请求已失效', 'info');
        }

        if (state.isEffectOn) playEffect(chessName.substring(6));

        var winInfo = isVictory(row, col, chessName);
        if (winInfo) {
            highlightWinning(winInfo.cells);
            // 彩蛋：获胜 5 子恰好按“这谁绷得住”顺序连成，触发结算画面雨（输方同样触发）
            gameOver(chessName.substring(0, 5), isEggWin(winInfo.cells));
            return;
        }
        // 棋盘放满仍无胜负才判平局
        if (state.curChessSum >= BOARD_SIZE * BOARD_SIZE) {
            gameOver('draw');
            return;
        }
        switchRound();
    }

    // 服务端拒绝落子时的权威状态同步：整盘重建，修复“本地已乐观落子但服务端未接受”的分叉。
    function applyServerStateSync(msg) {
        if (state.mode !== 'online' || !state.isGamePlaying) return;
        if (!msg || !msg.code || msg.code !== state.roomCode) return;
        state.onlineMovePending = false;   // 服务端已给出本房间权威状态：解除落子锁
        if (!Array.isArray(msg.board) || msg.board.length !== BOARD_SIZE) return;
        var nameRe = /^(black|white)_(zhe|shui|beng|de|zhu)$/;
        var nextBoard = [];
        for (var r = 0; r < BOARD_SIZE; r++) {
            var srcRow = msg.board[r];
            if (!Array.isArray(srcRow) || srcRow.length !== BOARD_SIZE) return;
            var row = [];
            for (var c = 0; c < BOARD_SIZE; c++) {
                var v = srcRow[c];
                if (v !== null && (typeof v !== 'string' || !nameRe.test(v))) return;
                row.push(v);
            }
            nextBoard.push(row);
        }

        // 先完整校验，再清空本地棋盘重建，避免半途失败留下更乱的界面
        boardEl.querySelectorAll('.chess').forEach(function (cs) { cs.remove(); });
        clearWinningHighlight();
        if (state.selectedCell && intersectionEls[state.selectedCell.row] &&
            intersectionEls[state.selectedCell.row][state.selectedCell.col]) {
            intersectionEls[state.selectedCell.row][state.selectedCell.col].classList.remove('selected');
        }
        state.selectedCell = null;
        state.selectedChessName = '';
        // 服务端同步后本地已没有选中点，清掉服务端可能残留的选择点，避免影响之后的超时落子。
        if (state.mode === 'online') sendNow({ type: 'select', clear: true });
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });

        state.boardChesses = nextBoard;
        state.canPlace = [];
        state.curChessSum = 0;
        state.moveHistory = [];
        for (r = 0; r < BOARD_SIZE; r++) {
            var canRow = [];
            for (c = 0; c < BOARD_SIZE; c++) {
                var name = nextBoard[r][c];
                canRow.push(!name);
                if (!name) continue;
                var chess = document.createElement('img');
                chess.className = 'chess';
                chess.src = chessImage(name);
                chess.alt = PIECE_CHAR[name.split('_')[1]];
                chess.style.left = (BOARD_MARGIN_PCT + c * BOARD_SPACING_PCT) + '%';
                chess.style.top = (BOARD_MARGIN_PCT + r * BOARD_SPACING_PCT) + '%';
                boardEl.appendChild(chess);
                state.curChessSum++;
            }
            state.canPlace.push(canRow);
        }
        if (Array.isArray(msg.moves)) {
            msg.moves.forEach(function (m) {
                if (!m || !Number.isInteger(m.row) || !Number.isInteger(m.col) ||
                    m.row < 0 || m.row >= BOARD_SIZE || m.col < 0 || m.col >= BOARD_SIZE) return;
                if (typeof m.name !== 'string' || !nameRe.test(m.name)) return;
                state.moveHistory.push({ row: m.row, col: m.col, name: m.name });
            });
        }
        renderUndoPreview();   // 同步重建后恢复待撤销棋子的高亮

        applyRoundTime(msg.roundTime);
        var left = Number.isInteger(msg.timeLeft) ? msg.timeLeft : state.roundTime;
        left = Math.max(0, Math.min(state.roundTime, left));
        state.roundSurplusTime = left;
        state.lastServerTick = left;
        state.lastChessSum = state.curChessSum;
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        state.timeoutPending = false;
        if (msg.undoCount && typeof msg.undoCount === 'object') {
            ['black', 'white'].forEach(function (color) {
                var used = Number(msg.undoCount[color]);
                if (Number.isInteger(used)) {
                    state.undoLeft[color] = Math.max(0, 3 - Math.max(0, Math.min(3, used)));
                }
            });
        }
        if (typeof msg.undoBlocked === 'boolean') state.undoBlocked = msg.undoBlocked;
        state.isBlackRound = (msg.turn !== 'white');

        // 极端竞态下，同步回来的棋盘可能已经是一方获胜/满盘：本地也必须立即结算，
        // 否则会停留在“棋盘已赢但还能继续点”的状态。
        for (r = 0; r < BOARD_SIZE; r++) {
            for (c = 0; c < BOARD_SIZE; c++) {
                var syncName = state.boardChesses[r][c];
                if (!syncName) continue;
                var syncWin = isVictory(r, c, syncName);
                if (syncWin) {
                    highlightWinning(syncWin.cells);
                    gameOver(syncName.substring(0, 5), isEggWin(syncWin.cells));
                    return;
                }
            }
        }
        if (state.curChessSum >= BOARD_SIZE * BOARD_SIZE) {
            gameOver('draw');
            return;
        }

        updateRoundUI();
        updatePieceAvailability();
        selectTurnDefault();
        updateUndoBtn();
        timerEl.textContent = String(left);
        timerEl.classList.toggle('warn', left <= 5);
        showStatusBar(msg.message || '棋盘已与服务器同步，请重新落子', 'error');
    }

    // 正在播放中的 HTML5 音频（仅 Web Audio 不可用时作为兜底，后台时暂停）
    var effectAudios = [];

    /* ---------- 音效：Web Audio ----------
     * 移动端浏览器不允许在 WebSocket / 定时器回调里临时 new Audio() 播放；
     * 而“预创建一堆 <audio> 再逐个静音播放解锁”的做法，在部分国产浏览器
     * （例如一加 ColorOS 自带浏览器）会把解锁用的声音真的放出来，
     * 表现就是首次点击音乐开关时所有音效同时响。
     *
     * 这里改为 Web Audio：页面启动时预加载并解码全部短音效，
     * 首次用户手势里 resume() 一次 AudioContext 即可。之后不管是点击、
     * 定时器还是 WebSocket 触发，都能低延迟播放，也能自然叠加。
     * BGM 仍然使用 <audio> 流式播放，避免把 4.7MB 的 MP3 解码进内存。
     */
    var audioCtx = null;
    var audioBuffers = {};
    var audioBufferLoading = {};
    var activeAudioSources = [];
    var fallbackAudioPool = {};

    var SOUND_DEFS = {
        zhe: { src: 'Resources/music/zhe.mp3', volume: 0.7 },
        shui: { src: 'Resources/music/shui.mp3', volume: 0.7 },
        beng: { src: 'Resources/music/beng.mp3', volume: 0.7 },
        de: { src: 'Resources/music/de.mp3', volume: 0.7 },
        zhu: { src: 'Resources/music/zhu.mp3', volume: 0.7 },
        victory: { src: 'Resources/music/victory.mp3', volume: 0.7 },
        defeat: { src: 'Resources/music/defeat.mp3', volume: 0.7 },
        chat: { src: 'Resources/music/chat.wav', volume: 0.6 }
    };
    for (var soundIdx = 1; soundIdx <= 8; soundIdx++) {
        SOUND_DEFS['chat' + soundIdx] = {
            src: 'Resources/music/chat' + soundIdx + '.mp3',
            volume: 0.9
        };
    }

    function initWebAudio() {
        if (audioCtx && audioCtx.state !== 'closed') return true;
        audioCtx = null;
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return false;
        try {
            audioCtx = new Ctx();
            // iOS 17+：按媒体通道播放，手机静音拨片打开时也能出声
            if (navigator.audioSession) {
                try { navigator.audioSession.type = 'playback'; } catch (e) {}
            }
            return true;
        } catch (e) {
            audioCtx = null;
            return false;
        }
    }

    function loadSoundBuffer(key) {
        if (!SOUND_DEFS[key] || audioBuffers[key] || audioBufferLoading[key]) return;
        if (!initWebAudio()) return;
        audioBufferLoading[key] = true;
        try {
            fetch(SOUND_DEFS[key].src).then(function (resp) {
                if (!resp.ok) throw new Error('HTTP ' + resp.status);
                return resp.arrayBuffer();
            }).then(function (data) {
                return new Promise(function (resolve, reject) {
                    var p = audioCtx.decodeAudioData(data, resolve, reject);
                    if (p && typeof p.then === 'function') p.then(resolve, reject);
                });
            }).then(function (buffer) {
                audioBuffers[key] = buffer;
                audioBufferLoading[key] = false;
            }).catch(function () {
                // 解码失败时保留 HTML5 Audio 兜底
                audioBufferLoading[key] = false;
            });
        } catch (e) {
            audioBufferLoading[key] = false;
        }
    }

    function preloadSounds() {
        Object.keys(SOUND_DEFS).forEach(loadSoundBuffer);
    }

    function resumeWebAudio() {
        if (!initWebAudio()) return;
        if (audioCtx.state !== 'running') {
            try {
                var p = audioCtx.resume();
                if (p && typeof p.catch === 'function') p.catch(function () {});
            } catch (e) {
                // iOS Safari 在页面被系统中断后可能同步抛错；下次手势会重新尝试。
            }
        }
    }

    // 播放 Web Audio 音效；返回 false 表示当前没有可用的已解码缓冲
    function playBufferSound(key) {
        if (!SOUND_DEFS[key] || !initWebAudio()) return false;
        var buffer = audioBuffers[key];
        if (!buffer) {
            loadSoundBuffer(key);
            return false;
        }
        var startSource = function () {
            try {
                var source = audioCtx.createBufferSource();
                var gain = audioCtx.createGain();
                source.buffer = buffer;
                gain.gain.value = SOUND_DEFS[key].volume;
                source.connect(gain);
                gain.connect(audioCtx.destination);
                source.onended = function () {
                    var i = activeAudioSources.indexOf(source);
                    if (i >= 0) activeAudioSources.splice(i, 1);
                    try {
                        source.disconnect();
                        gain.disconnect();
                    } catch (e) {}
                };
                activeAudioSources.push(source);
                source.start(0);
                return true;
            } catch (e) {
                return false;
            }
        };
        // iOS Safari 从后台/系统中断恢复时，AudioContext 会短暂处于 suspended。
        // 此时先 resume，等它真正恢复后再 start，避免“源已启动但完全没声”。
        if (audioCtx.state !== 'running') {
            try {
                var p = audioCtx.resume();
                if (p && typeof p.then === 'function') {
                    p.then(function () {
                        if (!startSource()) {
                            try { playFallbackSound(key); } catch (e) {}
                        }
                    }, function () {
                        try { playFallbackSound(key); } catch (e) {}
                    });
                    return true;
                }
            } catch (e) {}
        }
        return startSource();
    }

    // 老浏览器不支持 Web Audio 时的兜底：才用 HTML5 Audio
    function playFallbackSound(key) {
        var def = SOUND_DEFS[key];
        if (!def) return;
        try {
            var audio = fallbackAudioPool[key];
            if (!audio) {
                audio = new Audio(def.src);
                audio.preload = 'auto';
                audio.volume = def.volume;
                audio.addEventListener('ended', function () {
                    var i = effectAudios.indexOf(audio);
                    if (i >= 0) effectAudios.splice(i, 1);
                });
                fallbackAudioPool[key] = audio;
            }
            audio.pause();
            audio.currentTime = 0;
            audio.volume = def.volume;
            var p = audio.play();
            if (p && typeof p.catch === 'function') p.catch(function () {});
            if (effectAudios.indexOf(audio) === -1) effectAudios.push(audio);
        } catch (e) {}
    }

    function playSound(key) {
        // 音频只是附加效果：任何浏览器差异都不能向上抛异常，更不能阻断聊天等界面更新。
        var played = false;
        try { played = playBufferSound(key); } catch (e) {}
        if (!played) {
            try { playFallbackSound(key); } catch (e) {}
        }
    }

    // 必须在用户手势（touchend/click/keydown）的同步调用栈里执行；
    // 这里只恢复 AudioContext，不会播放任何声音，避免首点“群响”。
    function unlockAudio(e) {
        initWebAudio();
        preloadSounds();
        resumeWebAudio();
        // 点在“音乐”按钮上时交给它自己的 click 逻辑处理，
        // 否则首次点“关”会先响一下再被暂停。
        var fromBgmBtn = e && e.target && e.target.id === 'bgmBtn';
        if (!fromBgmBtn && state.isBgmOn && bgmAudio && bgmAudio.paused) {
            try {
                var bgmPlay = bgmAudio.play();
                if (bgmPlay && typeof bgmPlay.catch === 'function') bgmPlay.catch(function () {});
            } catch (e2) {}
        }
    }

    function playEffect(name) {
        if (!state.isEffectOn) return;
        playSound(name);
    }

    // 快捷聊天提示音：发送成功（服务端回执）与收到对方消息时播放，统一受“音效”开关控制
    function playChatSound() {
        if (!state.isEffectOn) return;
        playSound('chat');
    }

    // 快捷聊天语音：逐字朗读短语（预生成的中文语音，按短语序号对应 chat1~chat8.mp3）
    // 提示音之后稍作延迟再播放，避免两个声音叠在一起
    function playChatVoice(text) {
        if (!state.isEffectOn) return;
        var idx = CHAT_PHRASES.indexOf(text);
        if (idx === -1) return;   // 非固定短语不发声
        playSound('chat' + (idx + 1));
    }

    // 判赢：以刚落子的棋子颜色为准（联机时双方回合状态可能短暂不同步，不能用 isBlackRound 判断）
    function isVictory(row, col, chessName) {
        var color = chessName.substring(0, 5);
        var needChesses = {};
        PIECES.forEach(function (p) { needChesses[color + '_' + p] = 1; });
        for (var i = 0; i < DIR_PAIRS.length; i++) {
            var result = searchBoardChesses(row, col, DIR_PAIRS[i][0], DIR_PAIRS[i][1], needChesses);
            if (result.win) return { cells: result.cells };
        }
        return null;
    }

    function searchBoardChesses(row, col, dir1, dir2, needChesses) {
        var need = {};
        Object.keys(needChesses).forEach(function (k) { need[k] = needChesses[k]; });
        var cells = [];
        var r = row, c = col;
        while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && state.boardChesses[r][c]) {
            var cur = state.boardChesses[r][c];
            if (need[cur] === undefined || need[cur] === 0) break;
            need[cur]--;
            cells.push({ row: r, col: c });
            r += dir1.x; c += dir1.y;
        }
        r = row + dir2.x; c = col + dir2.y;
        while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE && state.boardChesses[r][c]) {
            cur = state.boardChesses[r][c];
            if (need[cur] === undefined || need[cur] === 0) break;
            need[cur]--;
            cells.push({ row: r, col: c });
            r += dir2.x; c += dir2.y;
        }
        for (var k in need) { if (need[k] === 1) return { win: false, cells: [] }; }
        return { win: true, cells: cells };
    }

    // 彩蛋判定：获胜 5 子是否恰好按“这谁绷得住”顺序连成（正序或反序都算）
    function isEggWin(cells) {
        if (!cells || cells.length !== 5) return false;
        var pts = cells.slice().sort(function (a, b) { return a.row - b.row || a.col - b.col; });
        var dr = pts[1].row - pts[0].row;
        var dc = pts[1].col - pts[0].col;
        var seq = [];
        for (var i = 0; i < 5; i++) {
            var r = pts[0].row + dr * i;
            var c = pts[0].col + dc * i;
            var hit = null;
            for (var j = 0; j < pts.length; j++) {
                if (pts[j].row === r && pts[j].col === c) { hit = pts[j]; break; }
            }
            if (!hit) return false;
            seq.push(state.boardChesses[r][c].substring(6));
        }
        var joined = seq.join(',');
        var expect = PIECES.join(',');
        var expectRev = PIECES.slice().reverse().join(',');
        return joined === expect || joined === expectRev;
    }

    function highlightWinning(cells) {
        cells.forEach(function (pos) {
            var allChess = boardEl.querySelectorAll('.chess');
            allChess.forEach(function (cs) {
                var csLeft = parseFloat(cs.style.left);
                var csTop = parseFloat(cs.style.top);
                var targetLeft = BOARD_MARGIN_PCT + pos.col * BOARD_SPACING_PCT;
                var targetTop = BOARD_MARGIN_PCT + pos.row * BOARD_SPACING_PCT;
                if (Math.abs(csLeft - targetLeft) < 0.1 && Math.abs(csTop - targetTop) < 0.1) {
                    cs.classList.add('winning');
                }
            });
        });
    }

    function clearWinningHighlight() {
        boardEl.querySelectorAll('.chess.winning').forEach(function (cs) {
            cs.classList.remove('winning');
        });
    }

    // 按行列找到棋盘上的棋子元素（棋盘用百分比定位，按位置匹配最稳）
    function findChessElement(row, col) {
        if (!boardEl) return null;
        var wantL = BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT;
        var wantT = BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT;
        var all = boardEl.querySelectorAll('.chess');
        for (var i = 0; i < all.length; i++) {
            if (Math.abs(parseFloat(all[i].style.left) - wantL) < 0.15 &&
                Math.abs(parseFloat(all[i].style.top) - wantT) < 0.15) {
                return all[i];
            }
        }
        return null;
    }

    // 重绘悔棋预览高亮：服务端预览中的棋子加醒目描边/脉冲，棋盘同步重建后也可恢复
    function renderUndoPreview() {
        if (!boardEl) return;
        boardEl.querySelectorAll('.chess.undo-preview').forEach(function (cs) {
            cs.classList.remove('undo-preview');
        });
        (state.undoPreview || []).forEach(function (pos) {
            var cs = findChessElement(pos.row, pos.col);
            if (cs) cs.classList.add('undo-preview');
        });
    }

    function setUndoPreview(removed) {
        state.undoPreview = [];
        var seen = {};
        if (Array.isArray(removed)) {
            removed.forEach(function (s) {
                if (!s || !Number.isInteger(s.row) || !Number.isInteger(s.col) ||
                    s.row < 0 || s.row >= BOARD_SIZE || s.col < 0 || s.col >= BOARD_SIZE) return;
                var key = s.row + ',' + s.col;
                if (seen[key]) return;
                seen[key] = true;
                state.undoPreview.push({ row: s.row, col: s.col });
            });
        }
        renderUndoPreview();
    }

    function clearUndoPreview() {
        state.undoPreview = [];
        if (!boardEl) return;
        boardEl.querySelectorAll('.chess.undo-preview').forEach(function (cs) {
            cs.classList.remove('undo-preview');
        });
    }

    function updateRoundUI() {
        if (state.isBlackRound) {
            blackArrowEl.classList.add('active');
            whiteArrowEl.classList.remove('active');
            timerEl.classList.remove('white-turn');
            roundLabelEl.textContent = '黑方回合';
            roundLabelEl.classList.add('round-black');
            roundLabelEl.classList.remove('round-white');
        } else {
            whiteArrowEl.classList.add('active');
            blackArrowEl.classList.remove('active');
            timerEl.classList.add('white-turn');
            roundLabelEl.textContent = '白方回合';
            roundLabelEl.classList.add('round-white');
            roundLabelEl.classList.remove('round-black');
        }
        updateTurnRole();
    }

    // 人机/联机模式顶部提示：标记本端玩家本局执子颜色（执黑 / 执白）。
    // 整局固定，不随当前回合切换；其他模式或非对局中隐藏。
    function updateTurnRole() {
        if (!turnRoleEl) return;
        if (!state.isGamePlaying || (state.mode !== 'ai' && state.mode !== 'online')) {
            turnRoleEl.classList.add('hidden');
            turnRoleEl.textContent = '';
            return;
        }
        var playerColor = (state.mode === 'ai') ? state.aiPlayerColor : state.myColor;
        if (!playerColor) {
            turnRoleEl.classList.add('hidden');
            turnRoleEl.textContent = '';
            return;
        }
        turnRoleEl.textContent = playerColor === 'black' ? '执黑' : '执白';
        turnRoleEl.classList.remove('hidden');
    }

    function initBoardData() {
        state.boardChesses = [];
        state.canPlace = [];
        for (var r = 0; r < BOARD_SIZE; r++) {
            state.boardChesses.push(new Array(BOARD_SIZE).fill(null));
            state.canPlace.push(new Array(BOARD_SIZE).fill(true));
        }
    }

    // 点击“开始游戏”：联机模式先发送 ready，双方都准备后由服务器广播 gameStart 再真正开局；
    // 本地模式直接开局
    function startGame() {
        // 残局挑战：对局外的「开始游戏」改为弹出残局列表（须先选关）
        if (state.mode === 'puzzle') {
            openPuzzlePicker();
            return;
        }
        if (state.mode === 'online') {
            if (!state.onlineConnected || !state.roomCode) {
                showStatusBar('请先创建或加入房间', 'error');
                roomOverlay.classList.remove('hidden');
                return;
            }
            // 房间还没满时不能准备：否则房主会一直卡在等待状态
            if (!state.roomFull) {
                showStatusBar('等待对手加入房间后再开始游戏', 'info');
                return;
            }
            if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
                showStatusBar('连接未就绪，请稍后重试', 'error');
                return;
            }
            try {
                state.ws.send(JSON.stringify({ type: 'ready' }));
            } catch (e) {
                showStatusBar('准备失败，请检查网络', 'error');
                return;
            }
            startBtn.style.display = 'none';
            timerEl.textContent = '--';
            timerEl.classList.remove('warn', 'white-turn');
            showStatusBar('已准备，等待对方准备…', 'info');
            return;
        }
        beginGame();
    }

    function beginGame() {
        startBtn.style.display = 'none';
        stopEggRain();
        stopConfetti();
        // 开局时收起上一阶段可能残留的浮层/确认框，避免挡住棋盘或按钮。
        // 服务端在 gameStart 时已清空 pending 请求，这里同步清空本地待处理状态即可。
        victoryOverlay.classList.add('hidden');
        hideConfirmOverlay();
        popupOverlay.classList.add('hidden');
        recordsOverlay.classList.add('hidden');
        timeOverlay.classList.add('hidden');
        chatOverlay.classList.add('hidden');
        roomOverlay.classList.add('hidden');
        if (puzzleOverlay) puzzleOverlay.classList.add('hidden');
        clearChatBubbles();
        clearChatVoiceTimer();
        clearUndoPreview();
        pendingConfirmAction = '';
        pendingUndoColor = '';
        pendingTimeValue = 0;
        pendingTimeColor = '';
        hideStatusBar();
        state.isGamePlaying = true;
        state.roundSurplusTime = state.roundTime;
        state.isBlackRound = true;
        state.curChessSum = 0;
        state.lastChessSum = 0;
        state.selectedChessName = '';
        state.selectedCell = null;
        state.undoLeft = { black: 3, white: 3 };   // 每局重置悔棋次数（黑/白各自计数）
        state.undoBlocked = false;    // 每局重置悔棋申请限制
        state.undoRequestPending = false;
        state.onlineMovePending = false;   // 新对局不能残留上一局的落子确认锁
        state.moveHistory = [];       // 每局清空步史
        state.timeoutPending = false;
        state.lastServerTick = 0;
        state.isAiThinking = false;
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        if (state.timerId) { cancelAnimationFrame(state.timerId); state.timerId = null; }
        if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
        updateUndoBtn();

        // 认输按钮：人机/联机/残局对局中显示，本地对局不显示（同一界面两个玩家，没有认输对象）；
        // 残局中按钮改为「放弃」（直接判挑战失败）
        surrenderBtn.style.display = (state.mode === 'ai' || state.mode === 'online' || state.mode === 'puzzle') ? '' : 'none';
        surrenderBtn.textContent = (state.mode === 'puzzle') ? '放弃' : '认输';

        if (state.boardChesses.length === 0) initBoardData();
        updatePieceAvailability();
        updateRoundUI();
        state.lastTimestamp = performance.now();
        selectTurnDefault();
        if (state.mode === 'online') {
            // 联机：计时由服务端 tick 驱动，开局后隐藏准备提示条
            hideStatusBar();
            roomOverlay.classList.add('hidden');
            state.lastServerTick = state.roundTime;   // 首个 tick 到达前先视为满时间
            timerEl.classList.remove('warn', 'white-turn');
            timerEl.textContent = String(state.roundTime);
        } else if (state.mode === 'puzzle') {
            // 残局挑战：不设计时，计时位显示 "--"（状态提示条由 startPuzzle 显示剩余步数）
            timerEl.classList.remove('warn', 'white-turn');
            timerEl.textContent = '--';
        } else {
            // 本地/人机：客户端自计时
            state.timerId = requestAnimationFrame(tick);
        }

        // 人机：如果本局玩家执白（AI 执黑先手），开局直接轮到 AI 先落子
        if (state.mode === 'ai' && !isPlayerTurn() && state.isGamePlaying) {
            scheduleAiMove();
        }

        if (state.isBgmOn) bgmAudio.play().catch(function () {});
    }

    // 落子成功后切换回合（本地与联机统一走这里，不再依赖倒计时触发）
    function switchRound() {
        // 回合已经切换：取消上一回合残留的超时自动落子，避免玩家刚落子又被旧定时器再落一子
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        state.timeoutPending = false;
        state.lastChessSum = state.curChessSum;
        state.isBlackRound = !state.isBlackRound;
        // 换手即结束“被拒绝的那个回合”，双方（包括本端）的悔棋申请封锁都失效。
        state.undoBlocked = false;
        state.roundSurplusTime = state.roundTime;
        state.lastTimestamp = performance.now();
        if (state.mode === 'online') state.lastServerTick = state.roundTime;   // 服务端落子后会重置计时
        if (state.selectedCell) {
            intersectionEls[state.selectedCell.row][state.selectedCell.col].classList.remove('selected');
            state.selectedCell = null;
        }
        updateRoundUI();
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        updatePieceAvailability();
        selectTurnDefault();
    }

    /* ---------- 人机对战 AI ----------
       三档难度（2026-11 调整）：
       - 简单：原启发式，攻防权重低，在候选里随机取点，偶尔失误但不会乱下；
       - 中等：= 原来的「困难」（增强攻防表 + 锁定最优），会主动堵三连、抢四连；
       - 困难：改用下面的独立引擎 haChooseMove —— 形状评估 + 提前阻断 + 两层搜索，
               不再等对方连到 3 子才反应，而是每一步都同时算「我在这里能得到什么形状」
               和「我落完后对方最强的一手有多大」，因此会边拦边给自己做活三/冲四。
       残局挑战固定用「中等」档：关卡是按旧困难 AI 验证过的，换引擎会改变可解性。 */
    var AI_LEVELS = {
        easy:   { atkW: 0.4, defK: 0.9, ctr: 0.4, topN: 4 },
        normal: { atkW: 1.0, defK: 1.0, ctr: 1.2, topN: 1,
                  line: [0, 0, 4, 14, 40, 120], def: [0, 0, 2, 16, 60, 200] },
        hard:   { atkW: 1.0, defK: 1.0, ctr: 1.2, topN: 1,
                  line: [0, 0, 4, 14, 40, 120], def: [0, 0, 2, 16, 60, 200] }
    };
    // 基准攻防得分表（简单/中等难度基准），困难难度使用自己的增强表（见下方 haEvalPoint）
    var AI_BASE_LINE = [0, 0, 2, 6, 18, 60];
    var AI_BASE_DEF = [0, 0, 0, 8, 26, 100];
    var AI_BASE_DEFW = 1.15;
    var aiLevel = 'normal';

    /* ---------- 联机快捷聊天固定短语（与服务端 server.js 的 CHAT_PHRASES 完全一致） ---------- */
    var CHAT_PHRASES = [
        '大家好，很高兴见到各位',
        '快点啊，我等到花儿都谢了',
        '你的棋艺太强了，佩服',
        '这棋下得我绷不住了',
        '哎呀，下错一步',
        '不好意思，我要赢了',
        '承让承让，再来一局',
        '这谁绷得住啊'
    ];

    /* ---------- 残局挑战数据 ----------
     * 每关：玩家执黑先行，白方由“中等”难度 AI 应对（确定性；残局模式 activeAiLevel() 固定返回 normal，
     * 因为所有关卡都是按旧困难 AI 真实对弈生成并验证过的，换新引擎会改变可解性）；不限步数，
     * 玩家连成五子即挑战成功，白方先成五子或棋盘放满则挑战失败。
     * black/white：初始棋子 [行, 列, 棋子字]（0 起算）。
     * 简单：教学小残局。
     * 中等/困难：由“防守优先”的 AI 对 AI 真实对弈生成——双方优先堵截对方，
     *   进攻权重很低；中等截取 40 子（20 对 20）局面，困难截取 100 子（50 对 50）
     *   局面，均为黑方行棋。脚本已按“与游戏完全一致的判赢规则 + 困难 AI 推演”验证：
     *   - 双方都没有活四/一步杀，没有三连两头空，也没有肉眼可见的同色五连；
     *   - 黑方不存在两步杀，且对困难白 AI 存在一条不少于 9 个落子步骤的胜利线。
     * 修改任何一步棋子都必须重新验证。
     */
    var PUZZLES = [
        {
            name: '一锤定音', tier: 'easy',
            desc: '横向四子已连成一线，只差最后一手',
            black: [
                [3, 7, 'shui'], [3, 8, 'beng'], [3, 9, 'de'], [3, 10, 'zhe']
            ],
            white: [
                [12, 2, 'de'], [11, 9, 'beng'], [7, 5, 'zhe'], [3, 3, 'shui']
            ]
        },
        {
            name: '一子双杀', tier: 'normal',
            black: [
                [3, 14, 'beng'], [4, 8, 'beng'], [4, 9, 'zhe'], [5, 7, 'zhe'], [5, 9, 'shui'], [5, 11, 'shui'], [5, 14, 'zhe'], [6, 9, 'de'],
                [6, 12, 'zhe'], [6, 13, 'shui'], [7, 10, 'shui'], [8, 11, 'zhe'], [8, 12, 'shui'], [9, 11, 'de'], [9, 12, 'beng'], [9, 14, 'zhe'],
                [10, 11, 'zhu'], [10, 12, 'zhu'], [11, 13, 'zhe'], [12, 4, 'de']
            ],
            white: [
                [3, 9, 'zhe'], [4, 13, 'beng'], [5, 8, 'zhe'], [5, 10, 'de'], [5, 12, 'shui'], [6, 8, 'shui'], [6, 11, 'zhe'], [6, 14, 'shui'],
                [7, 9, 'zhe'], [7, 11, 'shui'], [7, 12, 'zhu'], [7, 13, 'zhe'], [7, 14, 'beng'], [8, 10, 'beng'], [8, 13, 'shui'], [9, 13, 'beng'],
                [10, 13, 'zhe'], [11, 11, 'zhe'], [11, 12, 'shui'], [12, 14, 'zhe']
            ]
        },
        {
            name: '斜刺暗箭', tier: 'normal',
            black: [
                [3, 7, 'shui'], [4, 7, 'zhe'], [4, 8, 'beng'], [5, 7, 'shui'], [6, 6, 'zhe'], [6, 7, 'beng'], [6, 12, 'beng'], [7, 8, 'zhe'],
                [7, 11, 'shui'], [7, 12, 'zhe'], [8, 6, 'zhe'], [8, 9, 'shui'], [8, 10, 'zhe'], [9, 7, 'de'], [9, 8, 'beng'], [9, 9, 'zhu'],
                [10, 5, 'zhe'], [10, 7, 'zhe'], [10, 9, 'zhe'], [11, 6, 'de']
            ],
            white: [
                [3, 5, 'de'], [3, 9, 'zhe'], [5, 6, 'zhe'], [5, 13, 'zhe'], [6, 5, 'shui'], [6, 8, 'shui'], [7, 5, 'zhe'], [7, 7, 'zhe'],
                [7, 9, 'zhe'], [7, 10, 'shui'], [8, 7, 'shui'], [8, 8, 'beng'], [8, 11, 'zhe'], [8, 12, 'shui'], [9, 6, 'beng'], [9, 10, 'zhu'],
                [10, 8, 'shui'], [11, 7, 'zhe'], [11, 9, 'zhe'], [12, 5, 'zhe']
            ]
        },
        {
            name: '直捣黄龙', tier: 'normal',
            black: [
                [3, 6, 'zhe'], [5, 7, 'zhe'], [6, 8, 'shui'], [6, 10, 'zhe'], [7, 6, 'zhe'], [7, 8, 'zhe'], [7, 12, 'shui'], [8, 7, 'shui'],
                [8, 9, 'shui'], [8, 11, 'zhe'], [9, 7, 'zhe'], [9, 9, 'zhe'], [9, 10, 'beng'], [9, 11, 'shui'], [10, 8, 'zhu'], [10, 10, 'de'],
                [11, 10, 'zhe'], [11, 11, 'shui'], [12, 11, 'beng'], [13, 11, 'zhe']
            ],
            white: [
                [4, 7, 'shui'], [5, 8, 'zhe'], [6, 7, 'beng'], [6, 9, 'beng'], [6, 13, 'zhe'], [7, 7, 'shui'], [7, 9, 'shui'], [7, 10, 'de'],
                [7, 11, 'zhe'], [8, 8, 'zhe'], [8, 10, 'zhu'], [8, 12, 'beng'], [9, 8, 'de'], [9, 12, 'shui'], [10, 9, 'zhe'], [10, 11, 'zhe'],
                [11, 9, 'shui'], [12, 10, 'zhe'], [12, 12, 'shui'], [14, 11, 'zhe']
            ]
        },
        {
            name: '拨云见日', tier: 'hard',
            black: [
                [1, 8, 'zhe'], [2, 6, 'zhe'], [2, 9, 'zhu'], [3, 3, 'zhe'], [3, 7, 'shui'], [3, 8, 'de'], [3, 9, 'beng'], [4, 1, 'zhe'],
                [4, 3, 'beng'], [4, 5, 'beng'], [4, 6, 'zhu'], [4, 7, 'zhe'], [4, 9, 'shui'], [4, 10, 'de'], [5, 3, 'shui'], [5, 4, 'zhe'],
                [5, 6, 'shui'], [5, 7, 'de'], [5, 10, 'zhu'], [5, 14, 'zhe'], [6, 2, 'zhe'], [6, 6, 'zhe'], [6, 8, 'beng'], [6, 11, 'zhe'],
                [6, 12, 'beng'], [7, 0, 'zhe'], [7, 5, 'shui'], [7, 8, 'shui'], [7, 9, 'zhe'], [7, 11, 'shui'], [8, 1, 'beng'], [8, 5, 'zhe'],
                [8, 6, 'de'], [8, 7, 'zhe'], [8, 8, 'de'], [8, 13, 'shui'], [9, 1, 'shui'], [9, 3, 'beng'], [9, 4, 'shui'], [9, 6, 'beng'],
                [9, 10, 'zhe'], [9, 12, 'zhe'], [10, 1, 'zhe'], [10, 2, 'de'], [10, 4, 'zhe'], [10, 8, 'zhe'], [11, 6, 'zhe'], [11, 7, 'shui'],
                [12, 4, 'zhe'], [12, 5, 'shui']
            ],
            white: [
                [1, 9, 'shui'], [1, 10, 'zhe'], [2, 3, 'zhe'], [2, 7, 'zhe'], [2, 8, 'beng'], [3, 4, 'beng'], [3, 5, 'zhe'], [3, 6, 'shui'],
                [3, 10, 'zhe'], [4, 4, 'shui'], [4, 8, 'de'], [5, 2, 'zhe'], [5, 5, 'beng'], [5, 8, 'zhe'], [5, 9, 'beng'], [5, 11, 'zhe'],
                [6, 3, 'zhu'], [6, 4, 'de'], [6, 5, 'zhe'], [6, 7, 'shui'], [6, 9, 'zhu'], [6, 10, 'shui'], [6, 13, 'beng'], [7, 1, 'de'],
                [7, 2, 'zhe'], [7, 3, 'beng'], [7, 4, 'shui'], [7, 6, 'beng'], [7, 7, 'zhe'], [7, 10, 'de'], [7, 12, 'zhe'], [8, 2, 'shui'],
                [8, 3, 'de'], [8, 4, 'zhe'], [8, 9, 'beng'], [8, 10, 'zhe'], [8, 11, 'shui'], [8, 12, 'de'], [9, 2, 'beng'], [9, 5, 'shui'],
                [9, 7, 'beng'], [9, 8, 'zhe'], [9, 9, 'shui'], [10, 5, 'zhe'], [10, 6, 'de'], [10, 7, 'shui'], [11, 1, 'zhe'], [11, 3, 'zhe'],
                [11, 5, 'zhu'], [12, 6, 'zhe']
            ]
        },
        {
            name: '杀出重围', tier: 'hard',
            black: [
                [1, 7, 'de'], [1, 8, 'zhe'], [1, 9, 'shui'], [2, 5, 'zhe'], [2, 6, 'beng'], [2, 10, 'zhe'], [3, 3, 'zhe'], [3, 4, 'shui'],
                [3, 7, 'shui'], [3, 8, 'zhe'], [4, 1, 'zhe'], [4, 3, 'beng'], [4, 6, 'zhe'], [4, 7, 'beng'], [4, 10, 'zhe'], [5, 2, 'de'],
                [5, 3, 'shui'], [5, 4, 'zhe'], [5, 9, 'shui'], [6, 0, 'zhe'], [6, 2, 'zhe'], [6, 3, 'zhu'], [6, 4, 'beng'], [6, 6, 'de'],
                [6, 7, 'zhe'], [6, 9, 'zhe'], [7, 1, 'beng'], [7, 5, 'zhe'], [7, 6, 'shui'], [7, 8, 'beng'], [7, 10, 'shui'], [8, 1, 'zhe'],
                [8, 3, 'zhe'], [8, 4, 'shui'], [8, 8, 'shui'], [8, 10, 'zhe'], [9, 1, 'shui'], [9, 2, 'beng'], [9, 5, 'zhe'], [9, 6, 'shui'],
                [9, 7, 'zhe'], [9, 11, 'shui'], [10, 3, 'de'], [10, 4, 'shui'], [10, 7, 'zhu'], [10, 9, 'zhe'], [11, 6, 'zhe'], [11, 9, 'shui'],
                [12, 8, 'zhe'], [13, 5, 'zhe']
            ],
            white: [
                [0, 8, 'zhe'], [1, 6, 'zhe'], [1, 10, 'zhe'], [2, 3, 'zhe'], [2, 7, 'shui'], [2, 8, 'beng'], [2, 9, 'shui'], [3, 0, 'zhe'],
                [3, 2, 'shui'], [3, 5, 'shui'], [3, 6, 'zhe'], [3, 9, 'zhe'], [3, 11, 'zhe'], [4, 2, 'zhe'], [4, 4, 'zhe'], [4, 5, 'de'],
                [4, 8, 'shui'], [4, 9, 'beng'], [5, 1, 'shui'], [5, 5, 'beng'], [5, 6, 'shui'], [5, 7, 'de'], [5, 8, 'zhe'], [6, 1, 'zhe'],
                [6, 5, 'zhe'], [6, 8, 'beng'], [7, 0, 'shui'], [7, 2, 'shui'], [7, 3, 'zhe'], [7, 4, 'beng'], [7, 7, 'zhe'], [7, 9, 'shui'],
                [8, 0, 'zhe'], [8, 2, 'beng'], [8, 5, 'zhe'], [8, 6, 'shui'], [8, 7, 'zhu'], [8, 9, 'de'], [9, 3, 'zhe'], [9, 4, 'shui'],
                [9, 8, 'shui'], [9, 9, 'zhe'], [9, 10, 'beng'], [10, 1, 'zhe'], [10, 6, 'zhe'], [10, 8, 'beng'], [11, 4, 'zhe'], [11, 7, 'shui'],
                [11, 8, 'zhe'], [12, 6, 'de']
            ]
        },
        {
            name: '绝地反击', tier: 'hard',
            black: [
                [2, 2, 'zhe'], [3, 9, 'zhe'], [3, 11, 'zhe'], [4, 2, 'zhe'], [4, 6, 'zhe'], [4, 7, 'shui'], [4, 10, 'de'], [5, 2, 'de'],
                [5, 3, 'beng'], [5, 4, 'shui'], [5, 8, 'de'], [5, 9, 'beng'], [5, 10, 'shui'], [6, 3, 'zhe'], [6, 5, 'zhe'], [6, 7, 'shui'],
                [6, 9, 'zhe'], [6, 11, 'zhe'], [6, 12, 'shui'], [7, 3, 'shui'], [7, 7, 'zhe'], [7, 8, 'zhu'], [7, 9, 'shui'], [7, 13, 'zhe'],
                [8, 2, 'zhe'], [8, 4, 'zhe'], [8, 6, 'beng'], [8, 8, 'beng'], [8, 10, 'de'], [8, 11, 'shui'], [9, 4, 'beng'], [9, 5, 'de'],
                [9, 6, 'shui'], [9, 11, 'zhe'], [9, 13, 'zhe'], [10, 5, 'zhu'], [10, 7, 'zhe'], [10, 8, 'beng'], [10, 10, 'beng'], [10, 13, 'shui'],
                [11, 5, 'zhe'], [11, 7, 'shui'], [11, 9, 'shui'], [11, 10, 'zhe'], [11, 12, 'zhe'], [12, 5, 'shui'], [12, 7, 'zhe'], [12, 9, 'beng'],
                [13, 6, 'beng'], [13, 8, 'shui']
            ],
            white: [
                [2, 12, 'zhe'], [3, 3, 'zhe'], [3, 6, 'zhe'], [4, 3, 'beng'], [4, 4, 'zhu'], [4, 5, 'shui'], [4, 8, 'de'], [4, 9, 'zhe'],
                [4, 11, 'zhe'], [5, 1, 'shui'], [5, 5, 'de'], [5, 6, 'beng'], [5, 7, 'zhe'], [5, 11, 'shui'], [6, 2, 'zhe'], [6, 4, 'zhe'],
                [6, 6, 'shui'], [6, 8, 'de'], [6, 10, 'beng'], [7, 2, 'shui'], [7, 4, 'de'], [7, 5, 'beng'], [7, 6, 'zhe'], [7, 10, 'shui'],
                [7, 11, 'de'], [7, 12, 'beng'], [8, 3, 'zhe'], [8, 5, 'shui'], [8, 7, 'shui'], [8, 9, 'zhe'], [8, 12, 'zhe'], [9, 3, 'shui'],
                [9, 7, 'zhe'], [9, 8, 'beng'], [9, 9, 'shui'], [9, 10, 'zhu'], [10, 4, 'zhe'], [10, 6, 'shui'], [10, 9, 'de'], [10, 11, 'shui'],
                [10, 12, 'zhe'], [11, 4, 'shui'], [11, 6, 'zhe'], [11, 8, 'zhe'], [12, 6, 'beng'], [12, 8, 'shui'], [12, 10, 'zhe'], [13, 5, 'zhe'],
                [13, 7, 'de'], [14, 7, 'zhe']
            ]
        },
        {
            name: '乱军取胜', tier: 'hard',
            black: [
                [2, 5, 'zhe'], [2, 6, 'shui'], [2, 7, 'zhe'], [3, 3, 'zhe'], [3, 4, 'beng'], [3, 8, 'beng'], [4, 5, 'shui'], [4, 6, 'zhe'],
                [4, 8, 'shui'], [5, 3, 'shui'], [5, 4, 'zhe'], [5, 9, 'zhe'], [5, 10, 'de'], [6, 1, 'beng'], [6, 2, 'zhe'], [6, 5, 'zhu'],
                [6, 7, 'zhe'], [6, 9, 'shui'], [6, 10, 'beng'], [7, 0, 'zhe'], [7, 2, 'shui'], [7, 3, 'de'], [7, 4, 'beng'], [7, 5, 'zhe'],
                [7, 7, 'shui'], [7, 8, 'beng'], [8, 2, 'zhu'], [8, 3, 'zhe'], [8, 4, 'shui'], [8, 6, 'de'], [8, 8, 'zhe'], [8, 10, 'zhe'],
                [9, 3, 'beng'], [9, 7, 'shui'], [9, 8, 'beng'], [9, 9, 'de'], [10, 1, 'shui'], [10, 4, 'shui'], [10, 5, 'beng'], [10, 7, 'zhe'],
                [10, 9, 'zhe'], [11, 2, 'zhe'], [11, 3, 'beng'], [11, 4, 'zhe'], [11, 6, 'shui'], [11, 7, 'beng'], [12, 4, 'de'], [12, 6, 'de'],
                [12, 10, 'zhe'], [13, 5, 'zhe']
            ],
            white: [
                [1, 6, 'zhe'], [2, 8, 'shui'], [3, 5, 'shui'], [3, 6, 'beng'], [3, 7, 'zhe'], [4, 3, 'zhe'], [4, 4, 'beng'], [4, 7, 'shui'],
                [4, 9, 'shui'], [5, 0, 'beng'], [5, 1, 'zhe'], [5, 2, 'shui'], [5, 5, 'shui'], [5, 6, 'zhu'], [5, 7, 'beng'], [5, 8, 'zhe'],
                [6, 3, 'zhe'], [6, 4, 'de'], [6, 6, 'zhe'], [6, 8, 'shui'], [7, 1, 'zhe'], [7, 6, 'beng'], [7, 9, 'zhe'], [7, 10, 'beng'],
                [7, 11, 'zhe'], [8, 1, 'beng'], [8, 5, 'shui'], [8, 7, 'zhe'], [8, 9, 'shui'], [9, 0, 'zhe'], [9, 1, 'de'], [9, 2, 'shui'],
                [9, 4, 'zhe'], [9, 5, 'beng'], [9, 6, 'de'], [9, 10, 'zhe'], [10, 2, 'zhe'], [10, 3, 'de'], [10, 6, 'shui'], [10, 8, 'zhe'],
                [10, 10, 'shui'], [11, 5, 'zhe'], [11, 9, 'de'], [11, 10, 'beng'], [12, 3, 'zhe'], [12, 5, 'beng'], [12, 7, 'zhe'], [13, 4, 'shui'],
                [14, 4, 'zhe'], [14, 6, 'zhe']
            ]
        },
        {
            name: '长夜将尽', tier: 'hard',
            black: [
                [2, 8, 'beng'], [2, 9, 'zhe'], [3, 7, 'zhe'], [3, 8, 'shui'], [3, 11, 'zhe'], [4, 6, 'shui'], [4, 9, 'zhe'], [5, 7, 'zhe'],
                [5, 8, 'shui'], [5, 10, 'beng'], [6, 5, 'zhe'], [6, 6, 'shui'], [6, 9, 'zhe'], [6, 10, 'shui'], [6, 11, 'zhu'], [6, 12, 'de'],
                [7, 3, 'zhe'], [7, 4, 'shui'], [7, 7, 'zhe'], [7, 8, 'shui'], [7, 11, 'beng'], [7, 13, 'zhe'], [8, 5, 'zhe'], [8, 6, 'zhu'],
                [8, 9, 'de'], [8, 10, 'zhe'], [8, 13, 'shui'], [9, 7, 'beng'], [9, 8, 'zhe'], [9, 9, 'shui'], [9, 10, 'zhu'], [9, 12, 'beng'],
                [10, 5, 'zhe'], [10, 9, 'beng'], [10, 10, 'de'], [10, 11, 'zhe'], [10, 12, 'shui'], [11, 8, 'zhe'], [11, 11, 'beng'], [11, 13, 'zhe'],
                [12, 6, 'zhe'], [12, 7, 'shui'], [12, 8, 'beng'], [12, 10, 'zhe'], [12, 11, 'shui'], [13, 4, 'zhe'], [13, 8, 'zhu'], [13, 9, 'de'],
                [13, 12, 'zhe'], [14, 9, 'zhe']
            ],
            white: [
                [1, 9, 'zhe'], [2, 7, 'zhe'], [2, 10, 'de'], [3, 9, 'shui'], [3, 10, 'zhe'], [4, 7, 'shui'], [4, 8, 'zhe'], [4, 10, 'beng'],
                [4, 11, 'shui'], [5, 5, 'shui'], [5, 6, 'zhe'], [5, 9, 'shui'], [5, 11, 'zhe'], [5, 13, 'zhe'], [6, 4, 'beng'], [6, 7, 'shui'],
                [6, 8, 'zhe'], [6, 13, 'shui'], [7, 5, 'zhe'], [7, 6, 'zhu'], [7, 9, 'shui'], [7, 10, 'zhe'], [7, 12, 'zhe'], [7, 14, 'zhe'],
                [8, 4, 'shui'], [8, 7, 'beng'], [8, 8, 'de'], [8, 11, 'shui'], [8, 12, 'beng'], [9, 5, 'beng'], [9, 6, 'zhe'], [9, 11, 'zhe'],
                [9, 13, 'zhe'], [10, 6, 'de'], [10, 7, 'shui'], [10, 8, 'zhe'], [10, 13, 'shui'], [11, 6, 'beng'], [11, 7, 'zhu'], [11, 9, 'shui'],
                [11, 10, 'zhe'], [11, 12, 'zhe'], [12, 5, 'de'], [12, 9, 'beng'], [12, 12, 'shui'], [13, 6, 'zhe'], [13, 10, 'shui'], [13, 11, 'zhe'],
                [14, 8, 'zhe'], [14, 10, 'beng']
            ]
        }
    ];

    // 人机：当前回合是否轮到玩家（残局挑战同样适用：玩家执 myColor）
    function isPlayerTurn() {
        if (state.mode === 'ai') {
            return (state.isBlackRound && state.aiPlayerColor === 'black') ||
                   (!state.isBlackRound && state.aiPlayerColor === 'white');
        }
        if (state.mode === 'puzzle') {
            return (state.isBlackRound && state.myColor === 'black') ||
                   (!state.isBlackRound && state.myColor === 'white');
        }
        return true;
    }

    // 当前生效的 AI 难度：人机模式跟随玩家选择；残局挑战固定「中等」（即旧困难 AI，
    // 关卡残局是按它验证过的，换新引擎会改变可解性，所以这里不能跟着玩家选）
    function activeAiLevel() {
        return state.mode === 'puzzle' ? 'normal' : aiLevel;
    }

    // 人机/残局：AI 执子颜色（玩家反色）
    function aiColor() { return state.aiPlayerColor === 'black' ? 'white' : 'black'; }

    // 找出落子后能立即连成 5 个不同字的点（AI 进攻优先）
    function findImmediateWin(color, pieces) {
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (!state.canPlace[r][c]) continue;
                for (var i = 0; i < pieces.length; i++) {
                    var name = color + '_' + pieces[i];
                    for (var d = 0; d < DIR_PAIRS.length; d++) {
                        if (lineLen(r, c, name, DIR_PAIRS[d][0], DIR_PAIRS[d][1], color) >= 5) {
                            return { r: r, c: c, p: pieces[i] };
                        }
                    }
                }
            }
        }
        return null;
    }

    // 找出对方下一手能立即连成五子的点，必须提前堵住
    function findImmediateBlock(color) {
        var pieces = PIECES.slice();   // 任何字都可以重复落子，堵点也必须按全部 5 种字检查
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (!state.canPlace[r][c]) continue;
                for (var i = 0; i < pieces.length; i++) {
                    var name = color + '_' + pieces[i];
                    for (var d = 0; d < DIR_PAIRS.length; d++) {
                        if (lineLen(r, c, name, DIR_PAIRS[d][0], DIR_PAIRS[d][1], color) >= 5) {
                            return { r: r, c: c };
                        }
                    }
                }
            }
        }
        return null;
    }

    /* ===== 困难 AI 引擎 BEGIN =====
       规则前提：一行五连要求「五个不同的字」，同字在同一行里重复即作废。
       引擎对每个候选点做三件事：
         1) 形状评估：把经过该点的四条线上的所有「五格窗口」逐一检查，
            统计能形成 五连 / 冲四（4 子 1 空）/ 三 / 二 的窗口数量；
         2) 提前阻断：同一点再按对方视角评估一次，对方占了会多强，就多急着先占；
         3) 两层搜索：模拟落子后重算对方最强的一手，用「我的形状 - 对方最强回应」定胜负，
            这样它会一边压制对方成形，一边给自己造活三、冲四（双威胁额外加权）。
       棋盘格式与主程序一致：board[r][c] = 'black_zhe' | null */
    var HA_DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
    var HA_CHARS = ['zhe', 'shui', 'beng', 'de', 'zhu'];

    function haCharOf(cell) {
        return cell ? cell.substring(cell.indexOf('_') + 1) : '';
    }

    function haColorOf(cell) {
        return cell ? cell.substring(0, cell.indexOf('_')) : '';
    }

    // 单点单字的形状分（只看经过该点的四方向五格窗口）
    function haEvalPoint(board, r, c, color, ch) {
        var five = 0, four = 0, three = 0, two = 0;
        for (var d = 0; d < HA_DIRS.length; d++) {
            var dr = HA_DIRS[d][0], dc = HA_DIRS[d][1];
            for (var off = -4; off <= 0; off++) {
                var mine = 1;          // 中心点已落子
                var empty = 0;
                var ok = true;
                var seen = {};
                seen[ch] = 1;          // 同字重复的窗口不成立，天然被排除
                for (var k = 0; k < 5; k++) {
                    if (k === -off) continue;                 // 跳过中心点
                    var rr = r + (off + k) * dr;
                    var cc = c + (off + k) * dc;
                    if (rr < 0 || rr >= BOARD_SIZE || cc < 0 || cc >= BOARD_SIZE) { ok = false; break; }
                    var cell = board[rr][cc];
                    if (!cell) { empty++; continue; }
                    if (haColorOf(cell) !== color) { ok = false; break; }
                    var other = haCharOf(cell);
                    if (seen[other]) { ok = false; break; }
                    seen[other] = 1;
                    mine++;
                }
                if (!ok) continue;
                if (mine === 5) five++;
                else if (mine === 4) four++;      // 还差 1 子成五（5 个字里必有 1 个没用过，必能补）
                else if (mine === 3) three++;
                else if (mine === 2) two++;
            }
        }
        var score = five * 10000000 + four * 200000 + three * 900 + two * 60;
        if (four >= 2) score += 4000000;           // 双冲四，基本无解
        if (three >= 2) score += 2200;             // 双活三
        return score;
    }

    // 该点上颜色 color 的最佳用字与得分
    function haBestAt(board, r, c, color) {
        var best = -1;
        var bestCh = HA_CHARS[0];
        for (var i = 0; i < HA_CHARS.length; i++) {
            var s = haEvalPoint(board, r, c, color, HA_CHARS[i]);
            if (s > best) { best = s; bestCh = HA_CHARS[i]; }
        }
        return { score: best, ch: bestCh };
    }

    // 候选点：已有棋子周围 2 格内的空点；空盘则给天元
    function haCandidates(board) {
        var hasStone = false;
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (board[r][c]) { hasStone = true; break; }
            }
            if (hasStone) break;
        }
        if (!hasStone) return [{ r: 7, c: 7 }];

        var cells = [];
        for (var r2 = 0; r2 < BOARD_SIZE; r2++) {
            for (var c2 = 0; c2 < BOARD_SIZE; c2++) {
                if (board[r2][c2]) continue;
                var near = false;
                for (var dr = -2; dr <= 2 && !near; dr++) {
                    for (var dc = -2; dc <= 2; dc++) {
                        var rr = r2 + dr, cc = c2 + dc;
                        if (rr < 0 || rr >= BOARD_SIZE || cc < 0 || cc >= BOARD_SIZE) continue;
                        if (board[rr][cc]) { near = true; break; }
                    }
                }
                if (near) cells.push({ r: r2, c: c2 });
            }
        }
        return cells;
    }

    function haChooseMove(board, myColor, oppColor) {
        var cands = haCandidates(board);
        if (!cands.length) return null;

        var list = [];
        var opWinPoints = [];
        for (var i = 0; i < cands.length; i++) {
            var p = cands[i];
            var me = haBestAt(board, p.r, p.c, myColor);
            var op = haBestAt(board, p.r, p.c, oppColor);
            if (me.score >= 10000000) {                     // 能直接成五，赢
                return { r: p.r, c: p.c, ch: me.ch };
            }
            var item = { r: p.r, c: p.c, my: me.score, ch: me.ch, opp: op.score };
            list.push(item);
            if (op.score >= 10000000) { opWinPoints.push(item); }   // 对方下一手能成五
        }

        if (opWinPoints.length) {
            // 必须堵：在堵点里挑「自己落这儿收益最大」的，堵的同时顺势成形
            var bestBlock = opWinPoints[0];
            for (var b = 1; b < opWinPoints.length; b++) {
                if (opWinPoints[b].my > bestBlock.my) bestBlock = opWinPoints[b];
            }
            return { r: bestBlock.r, c: bestBlock.c, ch: bestBlock.ch };
        }

        for (var s = 0; s < list.length; s++) {
            list[s].rank = list[s].my + list[s].opp * 0.85;   // 攻 + 提前阻断
        }
        list.sort(function (a, b) { return b.rank - a.rank; });
        var top = list.slice(0, 14);

        var best = null;
        var bestValue = -Infinity;
        for (var t = 0; t < top.length; t++) {
            var cand = top[t];
            var oldCell = board[cand.r][cand.c];
            board[cand.r][cand.c] = myColor + '_' + cand.ch;

            var oppBestAfter = 0;
            for (var q = 0; q < list.length; q++) {
                var c2 = list[q];
                if (c2.r === cand.r && c2.c === cand.c) continue;
                var far = Math.abs(c2.r - cand.r) > 4 || Math.abs(c2.c - cand.c) > 4;
                var sc = far ? c2.opp : haBestAt(board, c2.r, c2.c, oppColor).score;
                if (sc > oppBestAfter) oppBestAfter = sc;
            }
            board[cand.r][cand.c] = oldCell;

            var centerBonus = (7 - (Math.abs(cand.r - 7) + Math.abs(cand.c - 7)) / 2) * 2;
            var value = cand.my - oppBestAfter * 0.92 + centerBonus;
            if (value > bestValue) { bestValue = value; best = cand; }
        }
        if (!best) return null;
        return { r: best.r, c: best.c, ch: best.ch };
    }
    /* ===== 困难 AI 引擎 END ===== */

    function aiMove() {
        var aiName = aiColor() + '_';
        // 所有字都可以重复使用；排序只是让 AI 优先尝试还没用过的字，
        // 并非落子限制，必要时它仍会使用已出现过的字完成进攻或防守。
        var pieceOrder = PIECES.slice().sort(function (a, b) {
            var ua = hasUsed(aiName + a) ? 1 : 0;
            var ub = hasUsed(aiName + b) ? 1 : 0;
            return ua - ub;
        });

        // 1) 自己能一步赢：直接赢，不要因为难度/随机而错过
        var winMove = findImmediateWin(aiColor(), pieceOrder);
        if (winMove) {
            state.selectedChessName = aiName + winMove.p;
            placeChess(winMove.r, winMove.c);
            return;
        }

        // 2) 困难：交给新引擎（它会同时评估进攻形状、提前阻断与对方的最强回应）
        if (activeAiLevel() === 'hard') {
            var hardPick = haChooseMove(state.boardChesses, aiColor(), state.aiPlayerColor);
            if (hardPick) {
                state.selectedChessName = aiName + hardPick.ch;
                placeChess(hardPick.r, hardPick.c);
                return;
            }
        }

        // 3) 对方下一步能赢：优先堵住（块点选一个对 AI 评分最高的落子）
        var blockMove = findImmediateBlock(state.aiPlayerColor);
        if (blockMove) {
            var bestP = pieceOrder[0];
            var bestScore = -Infinity;
            for (var bi = 0; bi < pieceOrder.length; bi++) {
                var s = aiScore(blockMove.r, blockMove.c, pieceOrder[bi]);
                if (s > bestScore) { bestScore = s; bestP = pieceOrder[bi]; }
            }
            state.selectedChessName = aiName + bestP;
            placeChess(blockMove.r, blockMove.c);
            return;
        }

        var cfg = AI_LEVELS[activeAiLevel()];
        var candidates = [];   // {r, c, p, score}
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (!state.canPlace[r][c]) continue;
                for (var i = 0; i < pieceOrder.length; i++) {
                    candidates.push({ r: r, c: c, p: pieceOrder[i], score: aiScore(r, c, pieceOrder[i]) });
                }
            }
        }
        if (!candidates.length) return;
        // 按分数从高到低排序
        candidates.sort(function (a, b) { return b.score - a.score; });
        var pick;
        if (cfg.topN > 1) {
            // 简单难度：在前 topN 个合理候选中随机选一个（不完美但有变化，绝不全盘乱下）
            var n = Math.min(cfg.topN, candidates.length);
            pick = candidates[Math.floor(Math.random() * n)];
        } else {
            pick = candidates[0];
        }
        state.selectedChessName = aiName + pick.p;
        placeChess(pick.r, pick.c);
    }

    // 人机：AI 回合延迟落子（玩家落子后或 AI 先手时触发）
    function scheduleAiMove() {
        state.isAiThinking = true;
        state.aiTimer = setTimeout(function () {
            state.aiTimer = null;
            state.isAiThinking = false;
            if (state.isGamePlaying && !isPlayerTurn()) aiMove();
        }, 480 + Math.random() * 420);
    }

    function hasUsed(name) {
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (state.boardChesses[r][c] === name) return true;
            }
        }
        return false;
    }

    function aiScore(r, c, piece) {
        var cfg = AI_LEVELS[activeAiLevel()];
        var lineTable = cfg.line || AI_BASE_LINE;
        var defTable = cfg.def || AI_BASE_DEF;
        var name = aiColor() + '_' + piece;
        var attack = 0, defend = 0;
        for (var i = 0; i < DIR_PAIRS.length; i++) {
            attack += lineTable[lineLen(r, c, name, DIR_PAIRS[i][0], DIR_PAIRS[i][1], aiColor())];
            defend += defTable[oppLineLen(r, c, DIR_PAIRS[i][0], DIR_PAIRS[i][1], state.aiPlayerColor)];
        }
        var center = 7 - (Math.abs(r - 7) + Math.abs(c - 7)) / 2;
        // 难度权重：进攻按 atkW 缩放（简单 0.4 → 不主动进攻但也不乱下），
        // 防守按 defK 保留（简单也正常防守对方的连子威胁）
        return attack * cfg.atkW + defend * AI_BASE_DEFW * cfg.defK + center * cfg.ctr;
    }

    // 模拟 (r,c) 放 name 后，经过该点的连续“不同棋子”序列长度（四方向累计最长）
    function lineLen(r, c, name, dir1, dir2, color) {
        var need = {}; need[name] = 1;
        var len = 1, rr = r + dir1.x, cc = c + dir1.y;
        while (rr >= 0 && rr < BOARD_SIZE && cc >= 0 && cc < BOARD_SIZE) {
            var cur = state.boardChesses[rr][cc];
            if (!cur || cur.substring(0, 5) !== color || need[cur] !== undefined) break;
            need[cur] = 1; len++; rr += dir1.x; cc += dir1.y;
        }
        rr = r + dir2.x; cc = c + dir2.y;
        while (rr >= 0 && rr < BOARD_SIZE && cc >= 0 && cc < BOARD_SIZE) {
            cur = state.boardChesses[rr][cc];
            if (!cur || cur.substring(0, 5) !== color || need[cur] !== undefined) break;
            need[cur] = 1; len++; rr += dir2.x; cc += dir2.y;
        }
        return len;
    }

    // 从 (r,c) 两翼统计对方已落的不同棋子连续序列长度（该处为潜在堵点）
    function oppLineLen(r, c, dir1, dir2, color) {
        var need = {};
        var len = 0, rr = r + dir1.x, cc = c + dir1.y;
        while (rr >= 0 && rr < BOARD_SIZE && cc >= 0 && cc < BOARD_SIZE) {
            var cur = state.boardChesses[rr][cc];
            if (!cur || cur.substring(0, 5) !== color || need[cur] !== undefined) break;
            need[cur] = 1; len++; rr += dir1.x; cc += dir1.y;
        }
        rr = r + dir2.x; cc = c + dir2.y;
        while (rr >= 0 && rr < BOARD_SIZE && cc >= 0 && cc < BOARD_SIZE) {
            cur = state.boardChesses[rr][cc];
            if (!cur || cur.substring(0, 5) !== color || need[cur] !== undefined) break;
            need[cur] = 1; len++; rr += dir2.x; cc += dir2.y;
        }
        return len;
    }

    // 本地模式：客户端自计时（rAF）。联机模式计时由服务端每秒推送 tick，不启动 rAF。
    function tick(timestamp) {
        if (!state.isGamePlaying) return;
        // 页面在后台时暂停本地计时，回到前台由 visibilitychange 重置基准
        if (document.hidden) {
            state.lastTimestamp = timestamp;
            state.timerId = requestAnimationFrame(tick);
            return;
        }
        // 人机模式 AI 思考期间暂停玩家计时，避免归零后替 AI 落子或误落玩家的子
        if (state.mode === 'ai' && !isPlayerTurn()) {
            state.lastTimestamp = timestamp;
            state.timerId = requestAnimationFrame(tick);
            return;
        }
        var dt = (timestamp - state.lastTimestamp) / 1000;
        state.lastTimestamp = timestamp;
        state.roundSurplusTime -= dt;

        if (state.roundSurplusTime <= 0) {
            // 超时：显示 0 并保持约 1 秒，让玩家看清归零后再自动落子（对齐原版到 0 自动落子）
            timerEl.textContent = '0';
            timerEl.classList.add('warn');
            if (!state.timeoutPending) {
                state.timeoutPending = true;
                if (state.timeoutTimer) clearTimeout(state.timeoutTimer);
                state.timeoutTimer = setTimeout(function () {
                    state.timeoutTimer = null;
                    state.timeoutPending = false;
                    if (!state.isGamePlaying) return;
                    if (state.roundSurplusTime > 0) return;   // 玩家已在归零后落子，回合已重置
                    if (state.mode === 'ai' && !isPlayerTurn()) return;
                    if (state.selectedCell) {
                        placeChess(state.selectedCell.row, state.selectedCell.col);
                    } else {
                        autoPlace();
                    }
                }, 1000);
            }
            state.timerId = requestAnimationFrame(tick);
            return;   // 保持显示 0，不再往下递减显示
        }

        state.timeoutPending = false;
        // 显示 5 及以下（最后 5 到 0 秒）才变红警告
        if (state.roundSurplusTime <= 5) timerEl.classList.add('warn');
        else timerEl.classList.remove('warn');
        // 向上取整显示：20→19→…→1，归零时显示 0
        var seconds = Math.ceil(state.roundSurplusTime);
        timerEl.textContent = String(Math.max(0, seconds));
        state.timerId = requestAnimationFrame(tick);
    }

    // 联机模式：收到服务端权威计时 tick。
    // 归零后的自动落子完全由服务端负责，客户端只负责显示，避免双端同时自动落子造成棋盘分叉。
    function onServerTick(t) {
        if (!state.isGamePlaying) return;
        var value = Number(t);
        if (!Number.isFinite(value)) return;
        state.lastServerTick = value;
        timerEl.textContent = String(Math.max(0, value));
        timerEl.classList.toggle('warn', value <= 5);
    }

    function autoPlace() {
        var color = currentTurnColor();
        // 选中的棋子颜色不对（例如悔棋/残局初始局面）时，先自动换成当前回合的棋子。
        if (!state.selectedChessName || state.selectedChessName.substring(0, 5) !== color) {
            selectDefaultPiece(color);
        }
        if (!state.selectedChessName) return;
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (state.canPlace[r][c]) {
                    var cell = intersectionEls[r][c];
                    state.selectedCell = { row: r, col: c };
                    cell.classList.add('selected');
                    placeChess(r, c);
                    return;
                }
            }
        }
    }

    /* ---------- 战绩统计（仅存本机浏览器 localStorage：不下载文件、不写入服务器） ---------- */
    var RECORDS_KEY = 'gobang_records_v1';

    function defaultRecords() {
        return { modes: { local: { win: 0, lose: 0, draw: 0 }, ai: { win: 0, lose: 0, draw: 0 }, online: { win: 0, lose: 0, draw: 0 } } };
    }

    function loadRecords() {
        try {
            var data = JSON.parse(localStorage.getItem(RECORDS_KEY));
            if (data && data.modes && data.modes.local && data.modes.ai && data.modes.online) return data;
        } catch (e) {}
        return defaultRecords();
    }

    function saveRecords(records) {
        try { localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); } catch (e) {}
    }

    function recordsTotal(records) {
        var t = { win: 0, lose: 0, draw: 0 };
        ['local', 'ai', 'online'].forEach(function (k) {
            var m = records.modes[k];
            t.win += m.win; t.lose += m.lose; t.draw += m.draw;
        });
        return t;
    }

    // 对局正常结束时调用一次（gameOver 每次只触发一次，不会重复计数）
    function recordResult(winner) {
        if (state.mode === 'puzzle') return;   // 残局挑战不计入战绩统计（练习性质）
        var records = loadRecords();
        var mode = state.mode;   // 'local' | 'ai' | 'online'
        var m = records.modes[mode] || records.modes.local;
        if (winner === 'draw') m.draw++;
        else if (winner === 'opponentLeft') m.win++;   // 对手退出，视为我方获胜
        else if (mode === 'online') (state.myColor === winner ? m.win++ : m.lose++);
        else if (mode === 'ai') (winner === state.aiPlayerColor ? m.win++ : m.lose++);   // 人机：玩家胜负数按玩家执子颜色
        else (winner === 'black' ? m.win++ : m.lose++);   // 本地：以黑方胜为“胜”
        saveRecords(records);
    }

    function openRecords() {
        var records = loadRecords();
        var t = recordsTotal(records);
        var played = t.win + t.lose + t.draw;
        var rate = played > 0 ? Math.round(t.win / played * 100) : 0;
        // 分字段展示：每个字段 标签在上、数值在下，避免“总对局/胜/负/平”挤在一起分不清
        recordsSummary.innerHTML =
            '<div class="rec-field"><span class="rec-label">总对局</span><span class="rec-value">' + played + '</span></div>' +
            '<div class="rec-field"><span class="rec-label">胜</span><span class="rec-value win">' + t.win + '</span></div>' +
            '<div class="rec-field"><span class="rec-label">负</span><span class="rec-value lose">' + t.lose + '</span></div>' +
            '<div class="rec-field"><span class="rec-label">平</span><span class="rec-value">' + t.draw + '</span></div>' +
            '<div class="rec-field"><span class="rec-label">胜率</span><span class="rec-value rate">' + rate + '%</span></div>';
        recordsModes.textContent =
            '本地对战：' + fmtMode(records.modes.local) + '\n' +
            '人机对战：' + fmtMode(records.modes.ai) + '\n' +
            '联机对战：' + fmtMode(records.modes.online);
        recordsOverlay.classList.remove('hidden');
    }

    function fmtMode(m) {
        return m.win + '胜 ' + m.lose + '负 ' + m.draw + '平';
    }

    function clearRecords() {
        saveRecords(defaultRecords());
        openRecords();   // 清空后立即刷新显示
    }

    // winner: 'black' | 'white' | 'draw' | 'opponentLeft' | 'disconnect'
    function gameOver(winner, isEgg) {
        // 防止 AI/服务端/超时/认输几乎同时结算导致重复弹窗、重复计分、重复换色
        if (!state.isGamePlaying) return;
        state.isGamePlaying = false;
        state.timeoutPending = false;
        state.undoRequestPending = false;
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        if (winner !== 'disconnect') recordResult(winner);   // 断线不计入胜负战绩
        if (state.timerId) { cancelAnimationFrame(state.timerId); state.timerId = null; }
        if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }   // 取消尚未落子的 AI 思考
        state.isAiThinking = false;
        blackArrowEl.classList.remove('active');
        whiteArrowEl.classList.remove('active');
        // 结算画面不在对局中：回合标签显示 "----"
        roundLabelEl.textContent = '----';
        roundLabelEl.classList.remove('round-black', 'round-white');
        if (turnRoleEl) { turnRoleEl.classList.add('hidden'); turnRoleEl.textContent = ''; }
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        state.selectedChessName = '';
        state.selectedCell = null;
        intersectionEls.forEach(function (row) {
            row.forEach(function (el) { el.classList.remove('selected'); });
        });
        // 结算时关闭可能压在上面的弹窗，避免两个浮层互相遮挡/按钮点不到
        hideConfirmOverlay();
        hideStatusBar();
        popupOverlay.classList.add('hidden');
        recordsOverlay.classList.add('hidden');
        chatOverlay.classList.add('hidden');
        timeOverlay.classList.add('hidden');
        clearChatBubbles();
        clearChatVoiceTimer();
        clearUndoPreview();
        pendingConfirmAction = '';
        pendingUndoColor = '';
        pendingTimeValue = 0;
        pendingTimeColor = '';

        var tip, image, isWin = true;
        if (state.mode === 'puzzle') {
            // 残局挑战：按“玩家是否取胜”结算——胜则挑战成功，否则挑战失败
            isWin = (winner === state.myColor);
            if (isWin) {
                tip = '挑战成功!';
                image = 'Resources/victory.jpg';
                markPuzzleCleared(state.puzzleIdx);   // 记下通过，下次打开残局列表右侧显示「已通过」
            } else {
                state.puzzleFailReason = state.puzzleFailReason ||
                    (winner === 'draw' ? '棋盘已满，双方平局' : '白方抢先连成五子');
                tip = '挑战失败：' + state.puzzleFailReason;
                image = 'Resources/defeat.jpg';
            }
        } else if (winner === 'draw') {
            tip = '双方打平!';
            image = 'Resources/defeat.jpg';
            isWin = false;
        } else if (winner === 'opponentLeft') {
            tip = '对手已退出，你赢了!';
            image = 'Resources/victory.jpg';
        } else if (winner === 'disconnect') {
            tip = '连接已断开，对局结束';
            image = 'Resources/defeat.jpg';
            isWin = false;
        } else if (state.mode === 'online') {
            isWin = state.myColor === winner;
            tip = isWin ? '你赢了!' : '你输了!';
            image = isWin ? 'Resources/victory.jpg' : 'Resources/defeat.jpg';
        } else if (state.mode === 'ai') {
            // 人机：按玩家执子颜色判断胜负——玩家输了显示失败结算画面（不再显示“白方获胜+获胜动画”）
            isWin = (winner === state.aiPlayerColor);
            tip = isWin ? '你赢了!' : '你输了!';
            image = isWin ? 'Resources/victory.jpg' : 'Resources/defeat.jpg';
        } else {
            tip = (winner === 'black' ? '黑方' : '白方') + '获胜!';
            image = 'Resources/victory.jpg';
        }

        victoryTip.textContent = tip;
        victoryImage.src = image;
        restartBtn.style.display = (winner === 'opponentLeft' || winner === 'disconnect') ? 'none' : '';
        restartBtn.textContent = (state.mode === 'puzzle') ? '重试' : '再来一局';
        if (state.isEffectOn) playEffect(isWin ? 'victory' : 'defeat');
        // 获胜动画（彩带）：只有本端玩家获胜才播放；输棋/平局/挑战失败不播放
        if (isWin) spawnConfetti();
        // 彩蛋：触发全屏结算画面雨（图片已设置为当前结算图），输方也会触发
        if (isEgg) startEggRain();
        victoryOverlay.classList.remove('hidden');

        // 本地结算下方按钮为“返回”，联机为“退出房间”，残局为“选择残局”（对局结束后不在游戏中）
        backBtn.textContent = (state.mode === 'online') ? '退出房间' : (state.mode === 'puzzle' ? '选择残局' : '返回');

        // 联机结算：服务端在落子后已经统一判定并广播 gameEnd，
        // 客户端不再发送 gameOver，避免客户端单方面宣布结束/误判。
        // 颜色交换由服务端在下一局 ready 时统一完成。
        if (state.mode === 'online') {
            state.onlineMovePending = false;
        }
        // 人机结算：每局结束玩家与 AI 交换执子颜色（再来一局即换角色）；认输/胜负/平局都交换
        if (state.mode === 'ai') {
            state.aiPlayerColor = (state.aiPlayerColor === 'black') ? 'white' : 'black';
            state.myColor = state.aiPlayerColor;
        }
        // 认输按钮只在人机/联机对局中显示，结算后隐藏
        surrenderBtn.style.display = 'none';
    }

    function spawnConfetti() {
        stopConfetti();
        var token = confettiToken;
        var colors = ['#ffd54f', '#ff7043', '#66bb6a', '#42a5f5', '#ec407a', '#ab47bc'];
        for (var i = 0; i < 60; i++) {
            (function (i) {
                setTimeout(function () {
                    if (token !== confettiToken) return;   // 已离开结算画面：不再生成残留彩带
                    var c = document.createElement('div');
                    c.className = 'confetti';
                    c.style.left = Math.random() * 100 + 'vw';
                    c.style.background = colors[Math.floor(Math.random() * colors.length)];
                    c.style.animationDelay = Math.random() * 0.5 + 's';
                    c.style.width = (6 + Math.random() * 8) + 'px';
                    c.style.height = c.style.width;
                    document.body.appendChild(c);
                    setTimeout(function () { c.remove(); }, 3000);
                }, i * 30);
            })(i);
        }
    }

    var confettiToken = 0;

    function stopConfetti() {
        confettiToken++;
        document.querySelectorAll('.confetti').forEach(function (el) { el.remove(); });
    }

    var eggTimer = null;

    // 彩蛋结算画面雨：整屏下结算图片，落到底部停留 1-2 秒再缓缓消失；
    // 生成约 4 秒（覆盖结算音效时长），玩家点击按钮时由 cleanBoard 统一清除
    function startEggRain() {
        stopEggRain();
        var img = victoryImage.src || 'Resources/victory.jpg';
        var count = 0;
        eggTimer = setInterval(function () {
            if (count++ > 22) { clearInterval(eggTimer); eggTimer = null; return; }
            var d = document.createElement('img');
            d.className = 'egg-drop';
            d.src = img;
            d.style.left = (2 + Math.random() * 96) + 'vw';
            d.style.width = (48 + Math.random() * 44) + 'px';
            d.style.animationDelay = (Math.random() * 1.2) + 's';
            d.style.animationDuration = (3.6 + Math.random() * 1.6) + 's';
            document.body.appendChild(d);
            setTimeout(function () { d.remove(); }, 8000);
        }, 160);
    }

    function stopEggRain() {
        if (eggTimer) { clearInterval(eggTimer); eggTimer = null; }
        document.querySelectorAll('.egg-drop').forEach(function (el) { el.remove(); });
    }

    function cleanBoard() {
        stopEggRain();   // 玩家点击按钮离开结算画面时立即停掉彩蛋雨
        stopConfetti();
        clearChatBubbles();
        clearChatVoiceTimer();
        // 防御：从未开局时棋盘数据数组为空，先初始化成 15x15，否则下方循环会抛错，
        // 导致“开始游戏”按钮等状态无法恢复（曾导致准备/结算后按钮消失、卡在准备状态）
        if (!state.boardChesses || state.boardChesses.length !== BOARD_SIZE) initBoardData();
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (state.boardChesses[r][c]) {
                    state.boardChesses[r][c] = null;
                    state.canPlace[r][c] = true;
                }
            }
        }
        boardEl.querySelectorAll('.chess').forEach(function (cs) { cs.remove(); });
        clearWinningHighlight();
        clearUndoPreview();
        victoryOverlay.classList.add('hidden');
        hideConfirmOverlay();
        popupOverlay.classList.add('hidden');
        recordsOverlay.classList.add('hidden');
        chatOverlay.classList.add('hidden');
        timeOverlay.classList.add('hidden');
        hideStatusBar();
        startBtn.style.display = '';
        restartBtn.style.display = '';
        surrenderBtn.style.display = 'none';
        state.isGamePlaying = false;
        state.undoLeft = { black: 3, white: 3 };   // 回到主界面时恢复悔棋次数（黑/白各自）
        state.undoBlocked = false;    // 同时解除悔棋申请限制
        state.undoRequestPending = false;
        state.onlineMovePending = false;
        state.moveHistory = [];
        state.curChessSum = 0;
        state.lastChessSum = 0;
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        if (state.timerId) { cancelAnimationFrame(state.timerId); state.timerId = null; }
        if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
        state.isAiThinking = false;
        state.puzzleFailReason = '';  // 残局失败原因清零
        state.timeoutPending = false;
        state.lastTimestamp = 0;
        state.lastServerTick = 0;
        pendingConfirmAction = '';
        pendingUndoColor = '';
        pendingTimeValue = 0;
        pendingTimeColor = '';
        updateUndoBtn();
        state.selectedChessName = '';
        state.selectedCell = null;
        state.roundSurplusTime = state.roundTime;
        blackArrowEl.classList.remove('active');
        whiteArrowEl.classList.remove('active');
        roundLabelEl.textContent = '----';   // 不在对局中：回合标签显示 "----"
        roundLabelEl.classList.remove('round-black', 'round-white');
        if (turnRoleEl) { turnRoleEl.classList.add('hidden'); turnRoleEl.textContent = ''; }
        timerEl.classList.remove('white-turn', 'warn');
        timerEl.textContent = '--';   // 不在对局中：计时显示 "--"，表示未计时
        intersectionEls.forEach(function (row) {
            row.forEach(function (el) { el.classList.remove('selected'); });
        });
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        updatePieceAvailability();
    }

    /* ---------- 悔棋（黑/白各自 3 次）与回合时间设置 ---------- */
    function updateUndoBtn() {
        if (state.mode === 'puzzle') {
            // 残局挑战同样给 3 次悔棋（棋子多、AI 一步就能翻盘，不给悔棋太劝退）
            var pn = Math.max(0, state.undoLeft[state.myColor] || 0);
            undoBtn.style.display = '';
            undoBtn.textContent = '悔棋(' + pn + ')';
            undoBtn.disabled = !state.isGamePlaying || pn <= 0;
            return;
        }
        undoBtn.style.display = '';
        if (state.mode === 'local') {
            var u = state.undoLeft;
            undoBtn.textContent = '悔棋(黑' + u.black + '/白' + u.white + ')';
            undoBtn.disabled = !state.isGamePlaying || (u.black <= 0 && u.white <= 0);
            return;
        }
        var c = (state.mode === 'ai') ? state.aiPlayerColor : (state.myColor || 'black');
        var n = Math.max(0, state.undoLeft[c] || 0);
        undoBtn.textContent = '悔棋(' + n + ')';
        undoBtn.disabled = !state.isGamePlaying || n <= 0;
    }

    // 残局挑战：标记 AI 刚落下的那枚棋子。棋盘上同时只保留一个高亮标记，
    // 每次落子重播一次脉冲动画（残局的初始棋子很多，低对比度的高亮根本看不见）。
    function markLastAiMove(el) {
        var olds = boardEl.querySelectorAll('.chess.last-ai');
        for (var i = 0; i < olds.length; i++) {
            olds[i].classList.remove('last-ai');
            olds[i].classList.remove('last-ai-flash');
        }
        if (!el) return;
        el.classList.add('last-ai');
        el.classList.remove('last-ai-flash');
        void el.offsetWidth;   // 强制重排，保证动画每次都从头播
        el.classList.add('last-ai-flash');
        if (state.aiFlashTimer) { clearTimeout(state.aiFlashTimer); state.aiFlashTimer = null; }
        state.aiFlashTimer = setTimeout(function () {
            state.aiFlashTimer = null;
            el.classList.remove('last-ai-flash');
        }, 1300);
    }

    // 从棋盘移除一枚棋子并回退棋盘状态（悔棋撤销用）
    function removeChess(row, col, name) {
        if (state.boardChesses[row][col]) {
            state.boardChesses[row][col] = null;
            state.canPlace[row][col] = true;
            state.curChessSum--;
        }
        var wantL = BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT;
        var wantT = BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT;
        var all = boardEl.querySelectorAll('.chess');
        for (var i = 0; i < all.length; i++) {
            var cs = all[i];
            if (Math.abs(parseFloat(cs.style.left) - wantL) < 0.15 &&
                Math.abs(parseFloat(cs.style.top) - wantT) < 0.15) {
                cs.remove();
                break;
            }
        }
    }

    // 撤销后把回合交给 color（'black'/'white'）重新落子
    function setTurnAfterUndo(color) {
        if (state.timeoutTimer) { clearTimeout(state.timeoutTimer); state.timeoutTimer = null; }
        state.timeoutPending = false;
        state.isBlackRound = (color === 'black');
        // 悔棋成功会切换回合，上一回合的悔棋申请封锁立即失效。
        state.undoBlocked = false;
        state.roundSurplusTime = state.roundTime;
        state.lastChessSum = state.curChessSum;   // 撤销后超时判断基准同步
        state.lastTimestamp = performance.now();
        if (state.mode === 'online') state.lastServerTick = state.roundTime;   // 服务端撤销后会重置计时
        updateRoundUI();
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        if (state.selectedCell) {
            intersectionEls[state.selectedCell.row][state.selectedCell.col].classList.remove('selected');
            state.selectedCell = null;
        }
        updatePieceAvailability();
        selectTurnDefault();
    }

    // 本地/人机/残局：直接悔棋
    // 本地 = 两个玩家共用界面，悔棋撤最后一步，消耗“被撤步一方”自己的次数；
    // 人机 = 撤回玩家最后一步及其后的 AI 应对步，消耗玩家颜色的次数，回合交还玩家。
    // 残局 = 与人机同一条路径（玩家执黑，撤回自己那步 + 白方应对步，次数按玩家颜色算）。
    function undoLocal() {
        var last = state.moveHistory.length ? state.moveHistory[state.moveHistory.length - 1] : null;
        if (!last) { showPopup('提示', '还没有可悔的棋'); return; }
        // 人机：玩家执白时 AI 会先手落第一子。此时若悔棋，没有玩家落子可回退，
        // 回合会被错误地交给 AI；直接提示玩家先落子，避免白白消耗悔棋次数。
        if (state.mode === 'ai' && last.name.indexOf(aiColor()) === 0 && state.moveHistory.length === 1) {
            showPopup('提示', 'AI 先手，请先落子后再悔棋');
            return;
        }
        var vsAi = (state.mode === 'ai' || state.mode === 'puzzle');
        var undoColor = vsAi ? state.aiPlayerColor : last.name.substring(0, 5);
        var undoName = (state.mode === 'local' && undoColor === 'black') ? '黑方' : (state.mode === 'local' ? '白方' : '你');
        if ((state.undoLeft[undoColor] || 0) <= 0) { showPopup('提示', undoName + '悔棋次数已用完'); return; }
        var removed = [];
        last = state.moveHistory.pop();
        removed.push(last);
        if (vsAi) {
            // 取消尚未落子的 AI 思考
            if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
            state.isAiThinking = false;
            // 若末步是 AI 的（玩家下完 AI 已应对），一并撤回玩家的那步
            if (last.name.indexOf(aiColor()) === 0 && state.moveHistory.length) {
                removed.push(state.moveHistory.pop());
            }
        }
        removed.forEach(function (s) { removeChess(s.row, s.col, s.name); });
        // 悔棋后棋盘上的「AI 最后一步」标记已失效，先清掉，等白方再落子时重新标
        markLastAiMove(null);
        // 回合交还：本地 = 被撤步的落子方；人机/残局 = 始终交还给玩家
        setTurnAfterUndo(vsAi ? state.aiPlayerColor : last.name.substring(0, 5));
        state.undoLeft[undoColor] = Math.max(0, (state.undoLeft[undoColor] || 0) - 1);
        updateUndoBtn();
        showPopup('提示', '已悔棋，' + (state.mode === 'local' ? (undoColor === 'black' ? '黑方' : '白方') : '你') +
                  '剩余 ' + state.undoLeft[undoColor] + ' 次');
    }

    function onUndoClick() {
        if (!state.isGamePlaying) { showPopup('提示', '对局中才能悔棋'); return; }
        if (!confirmOverlay.classList.contains('hidden')) return;   // 先处理已有确认框，避免叠加
        if (state.mode === 'online') {
            if (!state.onlineConnected) return;
            if (state.onlineMovePending) return;
            if (state.undoRequestPending) {
                showStatusBar('悔棋请求正在等待对方处理，请稍候…', 'info');
                return;
            }
            if ((state.undoLeft[state.myColor] || 0) <= 0) { showPopup('提示', '悔棋次数已用完'); return; }
            if (state.undoBlocked) { showPopup('提示', '本回合的悔棋请求已被拒绝或超时，换手后才能再次申请'); return; }
            if (!sendNow({ type: 'undoRequest' })) {
                showStatusBar('连接已断开，无法发送悔棋请求', 'error');
                return;
            }
            // 服务端会在接受/拒绝后回执；先本地锁住落子，避免“悔棋请求还在路上，自己又落了一子”
            state.undoRequestPending = true;
            showStatusBar('等待对方同意悔棋（10秒未响应视为拒绝，换手前无法再次申请）', 'info');
            return;
        }
        undoLocal();
    }

    function onTimeClick() {
        if (state.isGamePlaying) { showPopup('提示', '对局中无法修改回合时间'); return; }
        if (!confirmOverlay.classList.contains('hidden')) return;   // 先处理已有确认框
        timeInput.value = state.roundTime;
        timeOverlay.classList.remove('hidden');
    }

    // 服务端下发的房间计时统一走这里，保证按钮文案与 state 同步
    function applyRoundTime(t) {
        var v = Number(t);
        if (!Number.isInteger(v) || v < 5 || v > 60) return;
        state.roundTime = v;
        timeBtn.textContent = '计时：' + v + '秒';
    }

    function confirmTimeOk() {
        var v = parseInt(timeInput.value, 10);
        if (!(v >= 5 && v <= 60)) {
            showPopup('提示', '回合时间需在 5-60 秒之间');
            timeOverlay.classList.add('hidden');
            return;
        }
        timeOverlay.classList.add('hidden');
        if (state.mode === 'online' && state.onlineConnected) {
            pendingTimeValue = v;
            pendingTimeColor = state.myColor || '';
            state.iTimeRequester = true;   // 本次计时修改由我发起
            if (!sendNow({ type: 'timeRequest', time: v })) {
                showStatusBar('连接已断开，无法发送计时修改请求', 'error');
                return;
            }
            showStatusBar('已发送计时修改请求，等待对方同意…', 'info');
        } else {
            state.roundTime = v;
            timeBtn.textContent = '计时：' + v + '秒';
            showPopup('提示', '回合时间已设为 ' + v + ' 秒（下一局生效）');
        }
    }

    /* ---------- 残局挑战模式 ---------- */
    // 残局通过记录：存本地 localStorage（按关卡下标），残局列表据此显示「已通过」
    var PUZZLE_CLEARED_KEY = 'gobang_puzzle_cleared';
    function loadPuzzleCleared() {
        try {
            var raw = localStorage.getItem(PUZZLE_CLEARED_KEY);
            var arr = raw ? JSON.parse(raw) : [];
            return Array.isArray(arr) ? arr : [];
        } catch (e) { return []; }
    }
    function isPuzzleCleared(idx) {
        return loadPuzzleCleared().indexOf(idx) >= 0;
    }
    function markPuzzleCleared(idx) {
        if (typeof idx !== 'number' || idx < 0 || !PUZZLES[idx]) return;
        var list = loadPuzzleCleared();
        if (list.indexOf(idx) < 0) {
            list.push(idx);
            try { localStorage.setItem(PUZZLE_CLEARED_KEY, JSON.stringify(list)); } catch (e) {}
        }
    }

    function openPuzzlePicker() {
        renderPuzzleList();
        puzzleOverlay.classList.remove('hidden');
    }

    function renderPuzzleList() {
        var tiers = [
            { key: 'easy', label: '简单' },
            { key: 'normal', label: '中等' },
            { key: 'hard', label: '困难' }
        ];
        puzzleList.innerHTML = '';
        tiers.forEach(function (t) {
            var head = document.createElement('div');
            head.className = 'puzzle-tier ' + t.key;
            head.textContent = '— ' + t.label + ' —';
            puzzleList.appendChild(head);
            PUZZLES.forEach(function (p, idx) {
                if (p.tier !== t.key) return;
                var item = document.createElement('button');
                item.className = 'puzzle-item';
                var main = document.createElement('span');
                main.className = 'puzzle-item-main';
                var nameEl = document.createElement('span');
                nameEl.textContent = p.name;
                var descEl = document.createElement('span');
                descEl.className = 'puzzle-desc';
                descEl.textContent = p.desc || '';
                main.appendChild(nameEl);
                main.appendChild(descEl);
                item.appendChild(main);
                if (isPuzzleCleared(idx)) {
                    item.classList.add('cleared');
                    var badge = document.createElement('span');
                    badge.className = 'puzzle-badge';
                    badge.textContent = '已通过';
                    item.appendChild(badge);
                }
                item.addEventListener('click', function () { startPuzzle(idx); });
                puzzleList.appendChild(item);
            });
        });
    }

    // 摆放残局初始棋子（不触发音效/步史，残局中不提供悔棋）
    function placeSetupStone(list, color) {
        (list || []).forEach(function (s) {
            var row = s[0], col = s[1], piece = s[2];
            state.boardChesses[row][col] = color + '_' + piece;
            state.canPlace[row][col] = false;
            var chess = document.createElement('img');
            chess.className = 'chess';
            chess.src = chessImage(color + '_' + piece);
            chess.alt = PIECE_CHAR[piece];
            chess.style.left = (BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT) + '%';
            chess.style.top = (BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT) + '%';
            boardEl.appendChild(chess);
        });
    }

    // 残局状态提示条：不限制步数，只要玩家获胜即可
    function updatePuzzleStatus() {
        if (state.mode !== 'puzzle' || !state.isGamePlaying) return;
        var p = PUZZLES[state.puzzleIdx];
        showStatusBar('残局「' + (p ? p.name : '') + '」：你执黑先行，连成五子即挑战成功', 'info');
    }

    // 开始指定残局：布置初始局面并直接开局（玩家执黑先行，白方为困难难度 AI）
    function startPuzzle(idx) {
        var p = PUZZLES[idx];
        if (!p) return;
        // 从任意入口进入残局时先把模式切为“残局挑战”（按钮高亮、AI 难度条隐藏）
        if (state.mode !== 'puzzle') state.aiColorBeforePuzzle = state.aiPlayerColor;
        state.mode = 'puzzle';
        localModeBtn.classList.remove('active');
        aiModeBtn.classList.remove('active');
        onlineModeBtn.classList.remove('active');
        if (puzzleModeBtn) puzzleModeBtn.classList.add('active');
        aiLevelBar.style.display = 'none';

        if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
        state.isAiThinking = false;
        cleanBoard();
        puzzleOverlay.classList.add('hidden');
        roomOverlay.classList.add('hidden');

        state.puzzleIdx = idx;
        state.puzzleFailReason = '';
        state.myColor = 'black';
        state.aiPlayerColor = 'black';   // 玩家执黑，AI 反色执白（复用 aiPlayerColor 判断逻辑）
        initBoardData();
        placeSetupStone(p.black, 'black');
        placeSetupStone(p.white, 'white');
        beginGame();
        // 初始残局棋子也要计入总子数，否则棋盘真正放满时无法判定平局
        state.curChessSum = p.black.length + p.white.length;
        state.lastChessSum = state.curChessSum;
        updatePuzzleStatus();
    }

    /* ---------- 认输（人机/联机/残局对局中，对局结束后隐藏） ---------- */
    function onSurrenderClick() {
        if (!state.isGamePlaying) return;
        if (state.mode === 'local') return;
        if (!confirmOverlay.classList.contains('hidden')) return;   // 已有确认框时不覆盖
        pendingConfirmAction = 'surrender';
        if (state.mode === 'ai') {
            confirmTitle.textContent = '确认认输吗?';
            confirmContent.textContent = '认输后本局判负，AI 获胜。';
        } else if (state.mode === 'puzzle') {
            confirmTitle.textContent = '确认放弃本残局吗?';
            confirmContent.textContent = '放弃后直接判定挑战失败，可在结算画面重试或另选残局。';
        } else {
            confirmTitle.textContent = '确认认输吗?';
            confirmContent.textContent = '认输后本局判负，房间保留，可以再来一局。';
        }
        confirmOk.textContent = (state.mode === 'puzzle') ? '确认放弃' : '确认认输';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('undo-confirm');
        confirmOverlay.classList.remove('hidden');
    }

    /* ---------- 中途退出/结束游戏 ---------- */
    // 本地/联机对局中都先弹确认框，防止误触结束正在进行的对局
    function onExitClick() {
        // 随机匹配中：此时还没进房，onlineConnected/roomCode 都为空；
        // 必须先取消匹配，否则下面会误判为“不在房间”直接 return，匹配仍在继续。
        if (state.mode === 'online' && state.matching) {
            cancelMatch(false);
            return;
        }
        if (state.isGamePlaying) {
            if (state.mode === 'online' && state.onlineConnected) showExitConfirm();
            else if (state.mode === 'puzzle') showPuzzleExitConfirm();
            else showLocalExitConfirm();
            return;
        }
        // 联机模式下还没进入任何房间：点击“结束游戏”不予响应（避免出现“已退出房间”）
        if (state.mode === 'online' && (!state.onlineConnected || !state.roomCode)) return;
        exitGame();
    }

    // 联机对局中退出：视为认输
    function showExitConfirm() {
        pendingConfirmAction = 'exit';
        confirmTitle.textContent = '确认退出房间吗?';
        confirmContent.textContent = '如果你现在退出房间，视为认输，对手将直接获胜。';
        confirmOk.textContent = '确认退出';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('undo-confirm');
        confirmOverlay.classList.remove('hidden');
    }

    // 本地对局中结束：确认后再清空进度
    function showLocalExitConfirm() {
        pendingConfirmAction = 'exit';
        confirmTitle.textContent = '确认结束本局吗?';
        confirmContent.textContent = '结束本局后，当前对局进度将被清空。';
        confirmOk.textContent = '确认结束';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('undo-confirm');
        confirmOverlay.classList.remove('hidden');
    }

    // 残局挑战中退出：回残局列表（进度不保留）
    function showPuzzleExitConfirm() {
        pendingConfirmAction = 'exit';
        confirmTitle.textContent = '确认退出残局吗?';
        confirmContent.textContent = '退出后将返回残局列表，当前进度不保留。';
        confirmOk.textContent = '确认退出';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('undo-confirm');
        confirmOverlay.classList.remove('hidden');
    }

    function exitGame() {
        // 正在匹配对手时退出：先取消匹配，避免服务器匹配到“已离开”的玩家
        if (state.matching) cancelMatch(true);
        // 联机对局中主动退出视为认输：对手会收到 opponentLeft 并记胜，
        // 本端也必须记一场负，否则两边战绩不一致。
        if (state.isGamePlaying && state.mode === 'online' && state.myColor) {
            recordResult(state.myColor === 'black' ? 'white' : 'black');
        }
        if (state.isGamePlaying) {
            state.isGamePlaying = false;
            state.onlineMovePending = false;
            if (state.timerId) { cancelAnimationFrame(state.timerId); state.timerId = null; }
            if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
            state.isAiThinking = false;
        }
        // 只要还在房间里就通知服务器离开（无论是否在对局中），避免房间残留占位
        if (state.mode === 'online') {
            // 标记退出：忽略仍在途的 created/joined/start 响应，避免退出后又被拉回房间
            state.exitPending = true;
            clearPendingRoomRequests();
            setRoomButtonsBusy(false);
        }
        if (state.mode === 'online' && state.ws &&
            state.ws.readyState === WebSocket.OPEN && state.roomCode) {
            try { state.ws.send(JSON.stringify({ type: 'leave' })); } catch (e) {}
        }
        if (state.mode === 'online') {
            state.myColor = null;
            state.roomCode = '';
            state.onlineConnected = false;
            state.roomFull = false;
            hideStatusBar();
            // 因对手退出导致离开房间时，提示明确原因；自己主动退出则提示“已退出房间”
            setOnlineStatus(state.opponentLeft ? '对手已退出房间' : '已退出房间',
                state.opponentLeft ? 'error' : '');
            state.opponentLeft = false;
            roomOverlay.classList.remove('hidden');   // 退出后重新打开联机弹窗
            updateChatBtn();                          // 离开房间后隐藏“快捷聊天”按钮
        }
        cleanBoard();
        // 残局挑战：退出对局后回到残局列表，方便直接重试/换关
        if (state.mode === 'puzzle') openPuzzlePicker();
    }

    function showPopup(title, content) {
        popupTitle.textContent = title;
        popupContent.textContent = content;
        popupOverlay.classList.remove('hidden');
    }

    function closePopup() { popupOverlay.classList.add('hidden'); }

    function toggleBGM() {
        state.isBgmOn = !state.isBgmOn;
        bgmBtn.textContent = '音乐：' + (state.isBgmOn ? '开' : '关');
        // 播放状态只由这个按钮控制：点开即播、点关即停，不受是否在对局影响
        if (state.isBgmOn) bgmAudio.play().catch(function () {});
        else bgmAudio.pause();
    }

    function toggleEffect() {
        state.isEffectOn = !state.isEffectOn;
        effectBtn.textContent = '音效：' + (state.isEffectOn ? '开' : '关');
    }

    function switchMode(mode) {
        var prevMode = state.mode;
        // 对局中禁止切换模式：防止误触联机/本地按钮导致正在进行的对局进度被清空
        if (state.isGamePlaying) {
            showPopup('提示', mode === 'online'
                ? '当前已在房间中，请先点击结束游戏按钮退出房间'
                : '请先点击结束游戏按钮结束本局，再切换其他模式');
            return;
        }
        // 已进入联机场景（对手已加入房间）时禁止切回本地/人机/残局或重复打开联机弹窗
        if ((mode === 'local' || mode === 'ai' || mode === 'puzzle') && state.onlineConnected && state.roomCode && state.roomFull) {
            showPopup('提示', '请先点击结束游戏按钮结束联机对局');
            return;
        }
        if (mode === 'online' && state.onlineConnected && state.roomCode && state.roomFull) {
            showPopup('提示', '当前已在房间中，请先点击结束游戏按钮退出房间');
            return;
        }
        // 切换模式离开联机时，若正在匹配对手则先取消匹配（静默，不打断）
        if (state.matching && mode !== 'online') cancelMatch(true);
        if (mode !== 'online') {
            clearPendingRoomRequests();
            setRoomButtonsBusy(false);
        } else {
            state.exitPending = false;   // 重新进入联机：允许接收新的房间响应
        }
        // 残局固定让玩家执黑，会临时改写 aiPlayerColor；进入残局前保存人机颜色，
        // 离开残局（无论去人机/本地/联机）时恢复，避免颜色被残局污染。
        if (prevMode === 'puzzle' && mode !== 'puzzle' &&
            (state.aiColorBeforePuzzle === 'black' || state.aiColorBeforePuzzle === 'white')) {
            state.aiPlayerColor = state.aiColorBeforePuzzle;
            state.aiColorBeforePuzzle = null;
        } else if (mode === 'puzzle' && prevMode !== 'puzzle') {
            state.aiColorBeforePuzzle = state.aiPlayerColor;
        }
        state.mode = mode;
        localModeBtn.classList.toggle('active', mode === 'local');
        aiModeBtn.classList.toggle('active', mode === 'ai');
        onlineModeBtn.classList.toggle('active', mode === 'online');
        if (puzzleModeBtn) puzzleModeBtn.classList.toggle('active', mode === 'puzzle');
        // AI 难度选择条：只有人机模式下显示
        aiLevelBar.style.display = (mode === 'ai') ? 'flex' : 'none';
        if (mode === 'local' || mode === 'ai' || mode === 'puzzle') {
            // 若还在房间里（如仅创建了房间、还没人加入），通知服务端销毁，避免房间残留
            if (state.onlineConnected && state.roomCode && state.ws &&
                state.ws.readyState === WebSocket.OPEN) {
                try { state.ws.send(JSON.stringify({ type: 'leave' })); } catch (e) {}
            }
            // 人机：玩家执 aiPlayerColor（每局交换）；残局：颜色在 startPuzzle 中设置
            state.myColor = (mode === 'ai') ? state.aiPlayerColor : null;
            state.onlineConnected = false;
            state.roomCode = '';
            state.roomFull = false;
            state.opponentLeft = false;
            setOnlineStatus('', '');
            hideStatusBar();
            roomOverlay.classList.add('hidden');
            chatOverlay.classList.add('hidden');   // 离开联机场景时收起聊天面板
            updateChatBtn();
        } else {
            // 进入联机模式：弹出创建/加入房间窗口（创建了房间但没人加入时可反复打开）
            hideStatusBar();
            roomOverlay.classList.remove('hidden');
        }
        cleanBoard();
        // 残局挑战：进入模式即弹出残局列表供选择
        if (mode === 'puzzle') openPuzzlePicker();
        else puzzleOverlay.classList.add('hidden');
    }

    function setOnlineStatus(text, cls) {
        onlineStatus.textContent = text;
        onlineStatus.className = 'online-status' + (cls ? ' ' + cls : '');
    }

    // 游戏界面联机状态提示条（进入房间/准备/对手离开等）
    function showStatusBar(text, cls) {
        onlineStatusBar.textContent = text;
        onlineStatusBar.className = 'online-status-bar ' + (cls || 'info');
    }

    function hideStatusBar() {
        onlineStatusBar.className = 'online-status-bar hidden';
    }

    /* ---------- 联机快捷聊天（固定短语，服务端校验后转发） ---------- */
    function updateChatBtn() {
        var show = (state.mode === 'online' && state.onlineConnected && state.roomFull);
        chatBtn.style.display = show ? '' : 'none';
        if (!show) {
            chatOverlay.classList.add('hidden');   // 不在联机场景时收起聊天面板
            clearChatBubbles();                    // 同时清掉残留的浮动聊天消息
            clearChatVoiceTimer();                 // 离开房间后不再补播未开始的聊天语音
        }
    }

    function openChatPanel() {
        renderChatLog();
        chatOverlay.classList.remove('hidden');
    }

    function renderChatLog() {
        chatLogEl.innerHTML = '';
        state.chatLog.forEach(function (m) {
            var d = document.createElement('div');
            var isMe = m.who === 'me';
            d.className = 'chat-msg ' + (isMe ? 'me' : 'opp');
            // 明确标出发言方：己方绿底“我”，对方棕底“对方”，避免双方消息混淆
            var author = document.createElement('span');
            author.className = 'chat-author ' + (isMe ? 'me' : 'opp');
            author.textContent = isMe ? '我' : '对方';
            var content = document.createElement('span');
            content.className = 'chat-text';
            content.textContent = m.text;
            d.appendChild(author);
            d.appendChild(content);
            chatLogEl.appendChild(d);
        });
        chatLogEl.scrollTop = chatLogEl.scrollHeight;
    }

    function sendChat(text) {
        if (!state.onlineConnected || !state.ws || state.ws.readyState !== WebSocket.OPEN) {
            showStatusBar('连接已断开，无法发送聊天', 'error');
            return false;
        }
        // iOS Safari：在发送按钮的同步点击栈里解锁/恢复音频，
        // 否则随后由 WebSocket 回执触发的提示音和语音可能被系统拦截。
        unlockAudio();
        try {
            state.ws.send(JSON.stringify({ type: 'chat', text: text }));
        } catch (e) {
            showStatusBar('聊天发送失败，请检查网络', 'error');
            return false;
        }
        // 点击快捷短语并成功发送后立即关闭面板；服务端回执仍会进入聊天记录。
        chatOverlay.classList.add('hidden');
        return true;
    }

    // 收到聊天消息：echo=我自己刚发出的（服务端回执），否则为对方发言
    function onChatMessage(msg) {
        if (!msg || typeof msg.text !== 'string') return;
        var who = msg.echo ? 'me' : 'opp';
        state.chatLog.push({ who: who, text: msg.text });
        if (state.chatLog.length > 50) state.chatLog.shift();   // 只保留最近 50 条

        // 先更新界面，再播放声音。不同浏览器对 Web Audio 的限制不同，
        // 即使音频初始化/播放失败，也绝不能连累聊天消息的显示。
        try {
            if (!chatOverlay.classList.contains('hidden')) {
                renderChatLog();               // 面板开着：直接刷新列表
            } else {
                // 面板关着：无论己方还是对方都显示浮动气泡，明确标出发言方
                showChatBubble((who === 'me' ? '我：' : '对方：') + msg.text, who);
            }
        } catch (e) {
            // 极少数浏览器/DOM 异常时的兜底，保证消息至少能在状态条里看到。
            try { showStatusBar((who === 'me' ? '我：' : '对方：') + msg.text, 'info'); } catch (e2) {}
        }

        try { playChatSound(); } catch (e) {}   // 发送与接收都播放提示音（受音效开关控制）
        clearChatVoiceTimer();                  // 连续消息只朗读最后一条，避免语音叠在一起
        chatVoiceTimer = setTimeout(function () {
            chatVoiceTimer = null;
            try { playChatVoice(msg.text); } catch (e) {}   // 随后朗读短语语音（同样受音效开关控制）
        }, 200);
    }

    function clearChatVoiceTimer() {
        if (chatVoiceTimer) {
            clearTimeout(chatVoiceTimer);
            chatVoiceTimer = null;
        }
    }

    // 清空所有浮动聊天消息；切换房间/开局/结算时调用，避免旧消息残留
    function clearChatBubbles() {
        if (!chatBubbles) return;
        Array.prototype.slice.call(chatBubbles.children).forEach(function (el) {
            if (el._bubbleTimer) { clearTimeout(el._bubbleTimer); el._bubbleTimer = null; }
            if (el._removeTimer) { clearTimeout(el._removeTimer); el._removeTimer = null; }
            el.remove();
        });
        chatBubbles.innerHTML = '';
    }

    // 每条聊天独立显示：对方在左、己方在右，逐条向下排列，不会互相覆盖；
    // 单条自动淡出，不因为新消息到来而覆盖或重置其他消息。
    function showChatBubble(text, who) {
        if (!chatBubbles) return;
        var bubble = document.createElement('div');
        bubble.className = 'chat-bubble ' + (who === 'me' ? 'me' : 'opp');
        bubble.textContent = text;
        chatBubbles.appendChild(bubble);
        bubble._bubbleTimer = setTimeout(function () {
            bubble._bubbleTimer = null;
            bubble.classList.add('leaving');
            bubble._removeTimer = setTimeout(function () {
                bubble._removeTimer = null;
                bubble.remove();
            }, 260);
        }, 3800);
    }

    /* ---------- 联机随机匹配（无需房间号，由服务器配对） ---------- */
    function setMatchBtnState(matching) {
        state.matching = matching;
        matchBtn.textContent = matching ? '取消匹配' : '随机匹配';
        matchBtn.classList.toggle('matching', matching);
    }

    function onMatchClick() {
        if (state.matching) { cancelMatch(false); return; }
        state.exitPending = false;
        if (!sendWs({ type: 'match' })) {
            setMatchBtnState(false);
            setOnlineStatus('无法连接服务器', 'error');
            showStatusBar('无法连接服务器', 'error');
            return;
        }
        setMatchBtnState(true);
        setOnlineStatus('正在寻找对手，请稍候…', 'success');
    }

    // silent=true 时不更新弹窗提示文字（用于切模式/退出时的静默取消）
    function cancelMatch(silent) {
        // 连接尚未建立时，把队列里的 match 请求取掉，避免取消后仍然匹配成功
        state.wsQueue = state.wsQueue.filter(function (p) { return p.type !== 'match'; });
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            try { state.ws.send(JSON.stringify({ type: 'matchCancel' })); } catch (e) {}
        }
        setMatchBtnState(false);
        if (!silent) setOnlineStatus('已取消匹配', '');
    }

    // 房间按钮防连点：等待服务端响应期间禁用，避免重复 create/join
    function setRoomButtonsBusy(busy) {
        if (createRoomBtn) createRoomBtn.disabled = !!busy;
        if (joinRoomBtn) joinRoomBtn.disabled = !!busy;
    }

    // 离开联机界面时清掉尚未发出的建/加房和匹配请求，避免连接建立后“幽灵建角”
    function clearPendingRoomRequests() {
        state.wsQueue = state.wsQueue.filter(function (p) {
            return p.type !== 'create' && p.type !== 'join' && p.type !== 'match';
        });
    }

    // 仅在当前连接已打开时发送；不会触发重连，用于取消/拒绝等即时反馈
    function sendNow(payload) {
        if (!state.ws || state.ws.readyState !== WebSocket.OPEN) return false;
        try {
            state.ws.send(JSON.stringify(payload));
            return true;
        } catch (e) {
            return false;
        }
    }

    // 连接建立前把消息排队，统一在 onopen 中按顺序发送，
    // 避免 create/join/match 各自覆盖 onopen 导致请求丢失。
    function sendWs(payload) {
        var ws = wsConnect();
        if (!ws) return false;
        if (ws.readyState === WebSocket.OPEN) {
            try {
                ws.send(JSON.stringify(payload));
                return true;
            } catch (e) {
                return false;
            }
        }
        if (ws.readyState === WebSocket.CONNECTING) {
            state.wsQueue.push(payload);
            return true;
        }
        return false;
    }

    function wsConnect() {
        if (state.ws && (state.ws.readyState === WebSocket.OPEN ||
            state.ws.readyState === WebSocket.CONNECTING)) {
            return state.ws;
        }
        if (state.ws) {
            try { state.ws.close(); } catch (e) {}
            state.ws = null;
            // 旧连接已经不可用，之前排队的请求不能再发到新连接上（否则可能幽灵建房/加入）
            state.wsQueue = [];
        }
        var ws;
        try {
            ws = new WebSocket(WS_URL);
        } catch (e) {
            state.ws = null;
            state.wsQueue = [];
            setOnlineStatus('无法连接服务器', 'error');
            showStatusBar('无法连接服务器', 'error');
            return null;
        }
        state.ws = ws;
        ws.onopen = function () {
            if (state.ws !== ws) return;
            setOnlineStatus('已连接服务器', 'success');
            var queued = state.wsQueue;
            state.wsQueue = [];
            queued.forEach(function (payload) {
                try { ws.send(JSON.stringify(payload)); } catch (e) {}
            });
        };
        ws.onmessage = function (e) {
            if (state.ws !== ws) return;
            var msg;
            try { msg = JSON.parse(e.data); } catch (err) { return; }
            try { handleWsMessage(msg); } catch (err) { console.error('WebSocket message error:', err); }
        };
        ws.onclose = function () {
            if (state.ws !== ws) return;   // 旧连接的 close 不要影响新连接
            var wasPlaying = state.isGamePlaying;
            var wasOnline = state.mode === 'online';
            var wasRoom = !!(state.onlineConnected || state.roomCode);
            var victoryOpen = !victoryOverlay.classList.contains('hidden');
            state.ws = null;
            state.wsQueue = [];
            state.exitPending = false;
            state.onlineMovePending = false;
            state.onlineConnected = false;
            state.roomCode = '';
            state.roomFull = false;
            if (wasOnline) state.myColor = null;
            state.opponentLeft = false;
            setMatchBtnState(false);   // 连接断开：清除匹配中状态
            setRoomButtonsBusy(false);
            updateChatBtn();
            if (!wasOnline) return;   // 已切到本地/人机/残局：旧联机连接的关闭不影响当前对局
            setOnlineStatus('连接已断开', 'error');
            if (wasOnline && wasPlaying) {
                showStatusBar('连接已断开，对局结束', 'error');
                gameOver('disconnect');
            } else if (wasOnline && victoryOpen) {
                // 结算画面中掉线：保留结算画面，但关闭“再来一局”入口
                state.opponentLeft = true;
                restartBtn.style.display = 'none';
                backBtn.textContent = '返回';
                showStatusBar('连接已断开', 'error');
            } else if (wasOnline && wasRoom) {
                // 等待/准备阶段掉线：恢复主界面并重新打开联机弹窗
                cleanBoard();
                setOnlineStatus('连接已断开', 'error');
                showStatusBar('连接已断开，请重新创建或加入房间', 'error');
                roomOverlay.classList.remove('hidden');
            } else {
                showStatusBar('连接已断开', 'error');
            }
        };
        ws.onerror = function () {
            if (state.ws !== ws) return;
            if (state.mode !== 'online') return;
            setOnlineStatus('服务器连接失败', 'error');
            showStatusBar('服务器连接失败', 'error');
        };
        return ws;
    }

    function handleWsMessage(msg) {
        // 已切到本地/人机/残局后，旧联机连接上残留的对局消息不能影响当前棋盘。
        // 建房/加入/开始等消息由各自分支负责回 leave，这里只拦游戏过程消息。
        if (state.mode !== 'online' && [
            'move', 'sync', 'tick', 'undoRequest', 'undoRequested', 'undoRequestRejected', 'undoExpired', 'undoTimeout', 'undo', 'undoReject',
            'timeRequest', 'timeSet', 'timeReject', 'timeRequestTimeout', 'surrender', 'moveRejected', 'gameEnd', 'chatRejected',
            'opponentLeft', 'chat', 'matching', 'matchCancelled', 'error'
        ].indexOf(msg.type) !== -1) {
            return;
        }
        switch (msg.type) {
            case 'created':
                if (state.mode !== 'online' || state.exitPending) {
                    setRoomButtonsBusy(false);
                    sendNow({ type: 'leave' });
                    break;
                }
                state.roomCode = msg.code;
                state.onlineConnected = true;
                state.roomFull = false;   // 房间还没人加入：可重开弹窗、可切回本地
                state.opponentLeft = false;
                state.myColor = msg.color || state.myColor;
                state.chatLog = [];
                applyRoundTime(msg.roundTime);
                setRoomButtonsBusy(false);
                setMatchBtnState(false);   // 创建房间的同时退出匹配（服务端也会移除队列）
                startBtn.style.display = '';
                updateChatBtn();
                // 私密房：房间号与密码一起展示（状态文本可选中复制，方便发给朋友）
                setOnlineStatus('房间号：' + msg.code +
                    (msg.password ? '　密码：' + msg.password : '') +
                    '（等待对手加入）', 'success');
                if (privateRoomCb) privateRoomCb.checked = false;   // 创建成功后重置私密房勾选
                roomPassInput.value = '';
                break;
            case 'joined':
                if (state.mode !== 'online' || state.exitPending) {
                    setRoomButtonsBusy(false);
                    sendNow({ type: 'leave' });
                    break;
                }
                state.myColor = msg.color;
                state.roomCode = msg.code || state.roomCode;
                state.onlineConnected = true;
                state.roomFull = true;   // 加入即与房主同房：进入联机场景
                state.opponentLeft = false;
                state.chatLog = [];
                applyRoundTime(msg.roundTime);
                setRoomButtonsBusy(false);
                setMatchBtnState(false);
                startBtn.style.display = '';
                updateChatBtn();
                // 加入成功即收起弹窗，提示移到游戏界面
                roomOverlay.classList.add('hidden');
                showStatusBar('已进入房间 ' + state.roomCode + '，请点击「开始游戏」进行准备', 'info');
                break;
            case 'start':
                if (state.mode !== 'online' || state.exitPending) {
                    sendNow({ type: 'leave' });
                    break;
                }
                // 房主收到：对手已加入，收起弹窗并提示准备。
                // 校验房间号，忽略旧房间迟到的 start，避免把刚创建的新房间误标成“人已满”。
                if (!state.roomCode || (msg.code && msg.code !== state.roomCode)) break;
                state.onlineConnected = true;
                state.roomFull = true;   // 对手已加入：进入联机场景
                state.opponentLeft = false;
                state.chatLog = [];
                applyRoundTime(msg.roundTime);
                startBtn.style.display = '';
                updateChatBtn();
                roomOverlay.classList.add('hidden');
                showStatusBar('对手已加入，请点击「开始游戏」进行准备', 'info');
                break;
            case 'matched':
                // 极端竞态：匹配成功消息到达时用户已取消匹配/不在联机模式 → 立即退房，避免白占一个房间
                if (state.mode !== 'online' || !state.matching || state.exitPending) {
                    setMatchBtnState(false);
                    sendNow({ type: 'leave' });
                    break;
                }
                // 随机匹配成功：服务器已建好房间并分配颜色（先等待者执黑，后到者执白）
                setMatchBtnState(false);
                state.myColor = msg.color;
                state.roomCode = msg.code;
                state.onlineConnected = true;
                state.roomFull = true;
                state.opponentLeft = false;
                state.chatLog = [];
                applyRoundTime(msg.roundTime);
                setRoomButtonsBusy(false);
                startBtn.style.display = '';
                updateChatBtn();
                roomOverlay.classList.add('hidden');
                showStatusBar('匹配成功！请点击「开始游戏」进行准备', 'success');
                break;
            case 'matching':
                // 服务端在进入匹配队列前会销毁自己创建的空房间；客户端同步清掉旧房间信息，
                // 否则取消匹配后会留下一个实际已不存在的房号。
                if (state.roomCode) {
                    state.roomCode = '';
                    state.onlineConnected = false;
                    state.roomFull = false;
                    startBtn.style.display = '';
                    updateChatBtn();
                }
                setMatchBtnState(true);
                setOnlineStatus('正在寻找对手，请稍候…（再次点击“取消匹配”可退出）', 'success');
                break;
            case 'matchCancelled':
                setMatchBtnState(false);
                setOnlineStatus('已取消匹配', '');
                break;
            case 'chat':
                onChatMessage(msg);
                break;
            case 'chatRejected':
                showStatusBar(msg.message || '发言太快，请稍后再试', 'error');
                break;
            case 'gameStart':
                if (state.mode !== 'online' || state.exitPending) {
                    sendNow({ type: 'leave' });
                    break;
                }
                // 只接受当前房间的开局消息；旧房间迟到的 gameStart 不能在新房间里开出一盘“幽灵对局”。
                if (!state.roomCode || (msg.code && msg.code !== state.roomCode)) break;
                // 服务端每局都会下发当前执子颜色（下一局会交换），客户端不得再自行换色
                if (msg.role === 'black' || msg.role === 'white') state.myColor = msg.role;
                applyRoundTime(msg.roundTime);
                setRoomButtonsBusy(false);
                startBtn.style.display = 'none';
                beginGame();
                break;
            case 'tick':
                // 服务端权威计时（每秒推送）
                onServerTick(msg.time);
                break;
            case 'move': {
                // 服务端权威回执：双方都只通过这条消息落子，发送方不再本地抢先落子。
                // 正常落子不再显示任何“等待确认”提示，避免状态条时隐时现导致布局抖动。
                state.onlineMovePending = false;
                if (!state.isGamePlaying) break;
                applyOpponentMove(msg.row, msg.col, msg.chessName);
                break;
            }
            case 'moveRejected':
                var wasMoveRejected = state.onlineMovePending;
                state.onlineMovePending = false;
                if (!state.isGamePlaying || !wasMoveRejected) break;
                showStatusBar(msg.message || '落子失败，请重试', 'error');
                break;
            case 'gameEnd':
                // 服务端判胜/判平后广播；客户端据此统一结算，不再由客户端发送 gameOver。
                if (state.mode !== 'online' || !state.isGamePlaying) break;
                if (msg.code && state.roomCode && msg.code !== state.roomCode) break;
                if (msg.winner !== 'black' && msg.winner !== 'white' && msg.winner !== 'draw') break;
                state.onlineMovePending = false;
                gameOver(msg.winner);
                break;
            case 'sync':
                applyServerStateSync(msg);
                break;
            case 'undoRequest':
                // 对手请求悔棋：弹确认框，同意则由服务端撤销请求方最近一手（必要时连带对方一手）
                if (!state.isGamePlaying) break;
                if (!confirmOverlay.classList.contains('hidden')) {
                    // 已经有确认框（认输/计时等）时不能覆盖，否则按钮会产生歧义；直接拒绝本次请求
                    sendNow({ type: 'undoReject' });
                    showStatusBar('当前有确认框待处理，已拒绝悔棋请求', 'error');
                    break;
                }
                pendingConfirmAction = 'undo';
                pendingUndoColor = msg.fromColor || '';
                confirmTitle.textContent = '对方请求悔棋';
                confirmContent.textContent = '同意后撤掉高亮棋子。\n10秒未响应视为拒绝，拒绝后请求方换手前不能再次申请。';
                confirmOk.textContent = '同意';
                confirmCancel.textContent = '拒绝';
                setUndoPreview(msg.removed || []);
                confirmOverlay.classList.add('undo-confirm');
                confirmOverlay.classList.remove('hidden');
                break;
            case 'undoRequested':
                // 服务端确认已收到我的悔棋请求：从此刻起等待对方处理，期间不允许手动落子
                if (!state.isGamePlaying) break;
                state.undoRequestPending = true;
                setUndoPreview(msg.removed || []);
                showStatusBar('等待对方同意悔棋（10秒未响应视为拒绝，换手前无法再次申请）', 'info');
                break;
            case 'undoRequestRejected':
                state.undoRequestPending = false;
                clearUndoPreview();
                showStatusBar(msg.message || '悔棋请求未能发出', 'error');
                break;
            case 'undoExpired': {
                // 悔棋请求已被新落子作废：请求方解除等待，应答方关闭残留确认框
                var hadUndoPending = state.undoRequestPending || pendingConfirmAction === 'undo';
                state.undoRequestPending = false;
                clearUndoPreview();
                if (pendingConfirmAction === 'undo') {
                    hideConfirmOverlay();
                    pendingConfirmAction = '';
                    pendingUndoColor = '';
                }
                if (hadUndoPending) showStatusBar('悔棋请求已失效：棋盘已更新', 'info');
                break;
            }
            case 'undoTimeout': {
                // 10 秒未响应：服务端按“拒绝”处理，请求方本回合不能再申请。
                // 用 fromColor 区分请求方/应答方，避免应答方也被本地锁住。
                var wasUndoRequester = msg.fromColor ?
                    (msg.fromColor === state.myColor) : state.undoRequestPending;
                state.undoRequestPending = false;
                clearUndoPreview();
                if (pendingConfirmAction === 'undo') {
                    hideConfirmOverlay();
                    pendingConfirmAction = '';
                    pendingUndoColor = '';
                }
                if (wasUndoRequester) {
                    state.undoBlocked = true;
                    showStatusBar('悔棋请求超时，已按拒绝处理；换手前无法再次申请', 'error');
                } else {
                    showStatusBar('未在10秒内响应，悔棋请求已按拒绝处理', 'info');
                }
                break;
            }
            case 'undo':
                // 服务端已执行撤销：移除 msg.removed 中列出的棋子（可能一步或两步），
                // 并把回合交还给请求方
                if (!state.isGamePlaying) break;
                state.undoRequestPending = false;
                clearUndoPreview();
                var removedList = Array.isArray(msg.removed) ? msg.removed : [];
                removedList.forEach(function (s) {
                    if (!s || !Number.isInteger(s.row) || !Number.isInteger(s.col) ||
                        s.row < 0 || s.row >= BOARD_SIZE || s.col < 0 || s.col >= BOARD_SIZE) return;
                    removeChess(s.row, s.col, s.name);
                    // 同步清理本地步史，避免之后切模式/重开时残留旧棋
                    for (var mi = state.moveHistory.length - 1; mi >= 0; mi--) {
                        if (state.moveHistory[mi].row === s.row && state.moveHistory[mi].col === s.col) {
                            state.moveHistory.splice(mi, 1);
                            break;
                        }
                    }
                });
                setTurnAfterUndo(msg.color || (removedList.length ?
                    (removedList[removedList.length - 1].name.indexOf('black') === 0 ? 'black' : 'white') : 'black'));
                if (msg.color) {
                    state.undoLeft[msg.color] = Math.max(0, 3 - (msg.undoCount || 0));
                    updateUndoBtn();
                }
                // setTurnAfterUndo 已切换回合并清空封锁；这里不再只解除请求方。
                showStatusBar('对方同意悔棋，已撤销' + (removedList.length > 1 ? '双方各一步' : '一步'), 'info');
                break;
            case 'undoReject':
                // 对方拒绝悔棋：本回合不能再申请，换手后自动解除，防止反复骚扰
                state.undoRequestPending = false;
                clearUndoPreview();
                state.undoBlocked = true;
                showStatusBar('对方拒绝了悔棋请求，换手前无法再次申请', 'error');
                break;
            case 'timeRequest':
                // 对手请求修改回合时间：弹确认框
                if (!confirmOverlay.classList.contains('hidden')) {
                    // 与悔棋请求同理：不覆盖已有确认框，直接拒绝
                    sendNow({ type: 'timeReject' });
                    showStatusBar('当前有确认框待处理，已拒绝计时修改请求', 'error');
                    break;
                }
                pendingConfirmAction = 'time';
                pendingTimeValue = msg.time;
                pendingTimeColor = msg.fromColor || '';
                state.iTimeRequester = false;   // 本次计时修改由对方发起
                confirmTitle.textContent = '对方请求修改回合时间';
                confirmContent.textContent = '是否同意将回合时间设为 ' + msg.time + ' 秒？';
                confirmOk.textContent = '同意';
                confirmCancel.textContent = '拒绝';
                confirmOverlay.classList.remove('undo-confirm');
                confirmOverlay.classList.remove('hidden');
                break;
            case 'timeSet':
                applyRoundTime(msg.time);
                // 反馈按请求方/对方区分：请求方看到“对方已同意”，对方看到“你已同意”
                if (msg.solo) {
                    showStatusBar('回合时间已设为 ' + state.roundTime + ' 秒（下一局生效）', 'info');
                } else if (state.iTimeRequester) {
                    showStatusBar('对方已同意修改，回合时间设为 ' + state.roundTime + ' 秒', 'info');
                } else if (msg.fromColor) {
                    showStatusBar('你已同意修改，回合时间设为 ' + state.roundTime + ' 秒', 'info');
                } else {
                    showStatusBar('回合时间已设为 ' + state.roundTime + ' 秒', 'info');
                }
                break;
            case 'timeReject':
                showStatusBar('对方拒绝修改，回合时间仍为 ' + state.roundTime + ' 秒', 'error');
                break;
            case 'timeRequestTimeout':
                // 对方长时间不处理：服务端自动取消。请求方解除等待，应答方收起确认框。
                if (pendingConfirmAction === 'time') {
                    hideConfirmOverlay();
                    pendingConfirmAction = '';
                    pendingTimeValue = 0;
                    pendingTimeColor = '';
                }
                state.iTimeRequester = false;
                showStatusBar('计时修改请求超时，已自动取消', 'info');
                break;
            case 'surrender':
                // 任一方认输：本局判负/判胜，房间保留（可再来一局），回合角色不交换
                if (state.isGamePlaying) gameOver(msg.winner);
                break;
            case 'opponentLeft':
                setMatchBtnState(false);
                setRoomButtonsBusy(false);
                state.onlineConnected = false;
                state.roomCode = '';
                state.roomFull = false;
                state.opponentLeft = true;
                state.myColor = null;
                updateChatBtn();   // 对手退出：隐藏聊天按钮并收起聊天面板
                if (state.isGamePlaying) {
                    // 对局中对手退出：直接判胜（对齐原版 opponentQuitRoom）
                    gameOver('opponentLeft');
                    hideStatusBar();
                } else if (!victoryOverlay.classList.contains('hidden')) {
                    // 游戏结算画面中对手退出：保留结算画面，但关闭已无法使用的“再来一局”
                    restartBtn.style.display = 'none';
                    backBtn.textContent = '返回';
                    showStatusBar('对手已退出房间', 'error');
                } else {
                    // 准备中/等待开始时对手退出（对齐原版：直接返回主界面）：
                    // 先完整恢复主界面状态（含“开始游戏”按钮），再提示并回到创建/加入弹窗
                    cleanBoard();
                    setOnlineStatus('对手已退出房间', 'error');
                    showStatusBar('对手已退出房间，房间已解散', 'error');
                    roomOverlay.classList.remove('hidden');
                }
                break;
            case 'error':
                setMatchBtnState(false);   // 匹配相关错误时恢复按钮状态（普通错误时该调用无副作用）
                setRoomButtonsBusy(false);
                setOnlineStatus(msg.message || '操作失败', 'error');
                showStatusBar(msg.message || '操作失败', 'error');
                break;
        }
    }

    function createRoom() {
        state.exitPending = false;
        var isPrivate = privateRoomCb && privateRoomCb.checked;
        var payload = { type: 'create', private: isPrivate };
        setRoomButtonsBusy(true);
        if (!sendWs(payload)) {
            setRoomButtonsBusy(false);
            setOnlineStatus('无法连接服务器', 'error');
        }
    }

    function joinRoom() {
        state.exitPending = false;
        var code = roomCodeInput.value.trim().toUpperCase();
        if (!code) { setOnlineStatus('请输入房间号', 'error'); return; }
        var pass = roomPassInput.value.trim();
        setRoomButtonsBusy(true);
        if (!sendWs({ type: 'join', code: code, password: pass })) {
            setRoomButtonsBusy(false);
            setOnlineStatus('无法连接服务器', 'error');
        }
    }

    // 关闭确认框并清理待处理状态；取消悔棋/计时请求时同时通知服务端拒绝
    function hideConfirmOverlay() {
        confirmOverlay.classList.add('hidden');
        confirmOverlay.classList.remove('undo-confirm');
    }

    function cancelConfirm() {
        var action = pendingConfirmAction;
        hideConfirmOverlay();
        if (action === 'undo') {
            clearUndoPreview();
            sendNow({ type: 'undoReject' });
        } else if (action === 'time') {
            showStatusBar('你已拒绝修改，回合时间仍为 ' + state.roundTime + ' 秒', 'error');
            sendNow({ type: 'timeReject' });
        }
        pendingConfirmAction = '';
        pendingUndoColor = '';
        pendingTimeValue = 0;
        pendingTimeColor = '';
    }

    function bindEvents() {
        startBtn.addEventListener('click', startGame);
        restartBtn.addEventListener('click', function () {
            // 结算后对手已退出房间：不再开局，直接退出房间并提示
            if (state.opponentLeft) {
                exitGame();
                return;
            }
            cleanBoard();
            // 残局挑战：结算后“重试”直接重开同一残局
            if (state.mode === 'puzzle') {
                startPuzzle(state.puzzleIdx);
                return;
            }
            // 联机再来一局：不自动进入准备状态，先显示「开始游戏」按钮，
            // 让玩家可以修改回合时间/聊天等，准备好后再手动开始
            if (state.mode === 'online') {
                showStatusBar('请点击「开始游戏」进行准备', 'info');
                return;
            }
            startGame();
        });
        backBtn.addEventListener('click', function () {
            // 联机结算框的“返回”= 离开房间回主菜单（对齐原版：断开网络返回主菜单）
            if (state.mode === 'online') exitGame();
            else if (state.mode === 'puzzle') { cleanBoard(); openPuzzlePicker(); }
            else cleanBoard();
        });
        exitBtn.addEventListener('click', onExitClick);
        confirmCancel.addEventListener('click', cancelConfirm);
        confirmOk.addEventListener('click', function () {
            var action = pendingConfirmAction;
            hideConfirmOverlay();
            if (action === 'undo') clearUndoPreview();
            pendingConfirmAction = '';
            pendingUndoColor = '';
            pendingTimeValue = 0;
            pendingTimeColor = '';
            if (action === 'exit') {
                exitGame();
            } else if (action === 'undo') {
                // 同意悔棋：服务端根据自己记录的待处理请求撤销并广播
                sendNow({ type: 'undoAgree' });
            } else if (action === 'time') {
                sendNow({ type: 'timeAgree' });
            } else if (action === 'surrender') {
                // 认输：人机直接判负；残局直接判挑战失败；联机通知服务端（广播后双方结算，房间保留）
                if (state.mode === 'ai') {
                    gameOver(aiColor());
                } else if (state.mode === 'puzzle') {
                    state.puzzleFailReason = '你已放弃本残局';
                    gameOver(aiColor());
                } else if (state.mode === 'online') {
                    sendNow({ type: 'surrender' });
                }
            }
        });
        confirmOverlay.addEventListener('click', function (e) {
            // 悔棋确认放在棋盘上方且背景透明，点击棋盘只是继续查看局面，不应视为拒绝；
            // 必须点击明确的「同意/拒绝」按钮，避免误操作。
            if (e.target === confirmOverlay && pendingConfirmAction !== 'undo') cancelConfirm();
        });
        ruleBtn.addEventListener('click', function () {
            showPopup('游戏规则',
                '黑方和白方各有5个棋子，分别印有：这、谁、绷、得、住\n' +
                '双方轮流落子，每次只能落一个棋子。\n' +
                '5 种棋子任何时候都可以自由选择，也可以重复落子。\n' +
                '在横、竖、斜任意方向上，集齐己方5个不同字的棋子连成一线即获胜！\n' +
                '不要求按顺序连成，只要5个字各一个即可。\n' +
                '每回合默认限时20秒，可在联机房间内设置为5-60秒；超时系统自动帮你落子。\n' +
                '棋盘下满仍无胜负则判平局。');
        });
        suggestBtn.addEventListener('click', function () {
            showPopup('关于',
                '这谁绷得住 · 五子棋\n' +
                '版本 ' + APP_VERSION + '\n\n' +
                '作者：' + APP_AUTHOR + '\n' +
                '邮箱：' + APP_EMAIL + '\n' +
                'GitHub：' + APP_GITHUB + '\n\n' +
                APP_COPYRIGHT + '\n' +
                '未经作者许可，不得转载、二次分发或用于商业用途。\n\n' +
                '如有任何建议或问题，欢迎联系作者！');
        });
        bgmBtn.addEventListener('click', toggleBGM);
        effectBtn.addEventListener('click', toggleEffect);
        undoBtn.addEventListener('click', onUndoClick);
        timeBtn.addEventListener('click', onTimeClick);
        timeOk.addEventListener('click', confirmTimeOk);
        timeCancel.addEventListener('click', function () { timeOverlay.classList.add('hidden'); });
        timeOverlay.addEventListener('click', function (e) { if (e.target === timeOverlay) timeOverlay.classList.add('hidden'); });
        popupClose.addEventListener('click', closePopup);
        popupOverlay.addEventListener('click', function (e) { if (e.target === popupOverlay) closePopup(); });
        localModeBtn.addEventListener('click', function () { switchMode('local'); });
        aiModeBtn.addEventListener('click', function () { switchMode('ai'); });
        onlineModeBtn.addEventListener('click', function () { switchMode('online'); });
        if (puzzleModeBtn) puzzleModeBtn.addEventListener('click', function () { switchMode('puzzle'); });
        // 残局挑战弹窗
        if (puzzleClose) puzzleClose.addEventListener('click', function () { puzzleOverlay.classList.add('hidden'); });
        if (puzzleOverlay) puzzleOverlay.addEventListener('click', function (e) { if (e.target === puzzleOverlay) puzzleOverlay.classList.add('hidden'); });
        // 随机匹配
        if (matchBtn) matchBtn.addEventListener('click', onMatchClick);
        // 快捷聊天：按钮显隐 + 面板 + 固定短语按钮
        if (chatBtn) chatBtn.addEventListener('click', openChatPanel);
        if (chatClose) chatClose.addEventListener('click', function () { chatOverlay.classList.add('hidden'); });
        if (chatOverlay) chatOverlay.addEventListener('click', function (e) { if (e.target === chatOverlay) chatOverlay.classList.add('hidden'); });
        CHAT_PHRASES.forEach(function (text) {
            var b = document.createElement('button');
            b.className = 'ctrl-btn';
            b.textContent = text;
            b.addEventListener('click', function () { sendChat(text); });
            chatPhrasesEl.appendChild(b);
        });
        // AI 难度切换：仅人机模式下可点击；对局中禁止修改（提示明确原因）
        [['easy', aiEasyBtn], ['normal', aiNormalBtn], ['hard', aiHardBtn]].forEach(function (pair) {
            pair[1].addEventListener('click', function () {
                if (state.isGamePlaying) {
                    showPopup('提示', '只可在开始游戏前选择人机难度');
                    return;
                }
                aiLevel = pair[0];
                aiEasyBtn.classList.toggle('active', aiLevel === 'easy');
                aiNormalBtn.classList.toggle('active', aiLevel === 'normal');
                aiHardBtn.classList.toggle('active', aiLevel === 'hard');
            });
        });
        surrenderBtn.addEventListener('click', onSurrenderClick);
        createRoomBtn.addEventListener('click', createRoom);
        joinRoomBtn.addEventListener('click', joinRoom);
        // 战绩统计弹窗
        recordBtn.addEventListener('click', openRecords);
        recordClearBtn.addEventListener('click', clearRecords);
        recordCloseBtn.addEventListener('click', function () { recordsOverlay.classList.add('hidden'); });
        recordsOverlay.addEventListener('click', function (e) { if (e.target === recordsOverlay) recordsOverlay.classList.add('hidden'); });
        roomClose.addEventListener('click', function () { roomOverlay.classList.add('hidden'); });
        roomOverlay.addEventListener('click', function (e) { if (e.target === roomOverlay) roomOverlay.classList.add('hidden'); });
    }

    function init() {
        boardEl = $('board'); timerEl = $('timer'); turnRoleEl = $('turnRole');
        blackArrowEl = $('blackArrow'); whiteArrowEl = $('whiteArrow');
        roundLabelEl = $('roundLabel');
        blackPiecesEl = $('blackPieces'); whitePiecesEl = $('whitePieces');
        startBtn = $('startBtn'); ruleBtn = $('ruleBtn'); suggestBtn = $('suggestBtn');
        bgmBtn = $('bgmBtn'); effectBtn = $('effectBtn'); exitBtn = $('exitBtn');
        surrenderBtn = $('surrenderBtn');
        victoryOverlay = $('victoryOverlay'); victoryTip = $('victoryTip');
        victoryImage = $('victoryImage'); restartBtn = $('restartBtn'); backBtn = $('backBtn');
        confirmOverlay = $('confirmOverlay'); confirmTitle = $('confirmTitle');
        confirmContent = $('confirmContent'); confirmCancel = $('confirmCancel');
        confirmOk = $('confirmOk');
        roomOverlay = $('roomOverlay'); roomClose = $('roomClose');
        popupOverlay = $('popupOverlay'); popupTitle = $('popupTitle');
        popupContent = $('popupContent'); popupClose = $('popupClose');
        bgmAudio = $('bgmAudio');
        // 提前加载 BGM（不播放），点“音乐”开关时不再等 4.7MB 下载
        if (bgmAudio) bgmAudio.load();
        localModeBtn = $('localModeBtn'); aiModeBtn = $('aiModeBtn');
        onlineModeBtn = $('onlineModeBtn');
        aiLevelBar = $('aiLevelBar');
        aiEasyBtn = $('aiEasy'); aiNormalBtn = $('aiNormal'); aiHardBtn = $('aiHard');
        undoBtn = $('undoBtn');
        timeBtn = $('timeBtn'); timeOverlay = $('timeOverlay');
        timeInput = $('timeInput'); timeOk = $('timeOk'); timeCancel = $('timeCancel');
        createRoomBtn = $('createRoomBtn');
        joinRoomBtn = $('joinRoomBtn'); roomCodeInput = $('roomCodeInput');
        roomPassInput = $('roomPassInput'); privateRoomCb = $('privateRoomCb');
        onlineStatus = $('onlineStatus'); onlineStatusBar = $('onlineStatusBar');
        recordBtn = $('recordBtn'); recordsOverlay = $('recordsOverlay');
        recordsSummary = $('recordsSummary'); recordsModes = $('recordsModes');
        recordClearBtn = $('recordClearBtn'); recordCloseBtn = $('recordCloseBtn');
        puzzleModeBtn = $('puzzleModeBtn');
        puzzleOverlay = $('puzzleOverlay'); puzzleList = $('puzzleList'); puzzleClose = $('puzzleClose');
        matchBtn = $('matchBtn');
        chatBtn = $('chatBtn'); chatOverlay = $('chatOverlay');
        chatLogEl = $('chatLog'); chatPhrasesEl = $('chatPhrases'); chatClose = $('chatClose');
        chatBubbles = $('chatBubbles');

        buildBoard();
        buildPieceTrays();
        bindEvents();
        updateUndoBtn();   // 初始悔棋按钮状态
        // 不在对局中：回合标签显示 "----"，不显示某方回合
        blackArrowEl.classList.remove('active');
        whiteArrowEl.classList.remove('active');
        roundLabelEl.textContent = '----';
        roundLabelEl.classList.remove('round-black', 'round-white');
        if (turnRoleEl) { turnRoleEl.classList.add('hidden'); turnRoleEl.textContent = ''; }

        // 棋盘正方形自适应：监听容器尺寸变化（窗口缩放、旋转、面板显隐等）
        boardWrapper = boardEl.parentElement;
        resizeBoard();
        window.addEventListener('resize', resizeBoard);
        window.addEventListener('orientationchange', function () { setTimeout(resizeBoard, 250); });
        if (window.ResizeObserver) {
            new ResizeObserver(resizeBoard).observe(boardWrapper);
        }

        // 音效：页面加载时就开始下载并解码（只解码，不播放），
        // 首次点击/触摸时只恢复 AudioContext 和启动 BGM，不会触发任何音效。
        preloadSounds();
        // 不用 touchstart：部分 Android 浏览器不把 touchstart 视为可播放手势。
        document.addEventListener('touchend', unlockAudio);
        document.addEventListener('click', unlockAudio);
        document.addEventListener('keydown', unlockAudio);

        // 页面切到后台：暂停背景音乐和正在播放的音效；回到前台：
        // 仅当音乐开关仍为“开”（且进后台前正在播放）才恢复，绝不擅自改变开关状态；
        // 音效同理按音效开关恢复。
        var bgmResumeAfterHidden = false;
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                bgmResumeAfterHidden = state.isBgmOn && !bgmAudio.paused;
                if (bgmResumeAfterHidden) bgmAudio.pause();
                // 停掉正在播放的 Web Audio 音效，避免回到前台后把旧声音续播出来
                activeAudioSources.slice().forEach(function (source) {
                    try { source.stop(); } catch (e) {}
                });
                activeAudioSources = [];
                if (audioCtx && audioCtx.state === 'running') {
                    var suspendPromise = audioCtx.suspend();
                    if (suspendPromise && suspendPromise.catch) suspendPromise.catch(function () {});
                }
                effectAudios.forEach(function (s) { if (!s.paused) s.pause(); });
            } else {
                // 回到前台：重置本地计时基准，避免把后台停留的几秒/几分钟一次性扣掉
                if (state.isGamePlaying && (state.mode === 'local' || state.mode === 'ai')) {
                    state.lastTimestamp = performance.now();
                }
                if (audioCtx && audioCtx.state !== 'running') {
                    var resumePromise = audioCtx.resume();
                    if (resumePromise && resumePromise.catch) resumePromise.catch(function () {});
                }
                if (state.isBgmOn && bgmResumeAfterHidden && bgmAudio.paused) {
                    bgmAudio.play().catch(function () {});
                }
                bgmResumeAfterHidden = false;
                effectAudios.forEach(function (s) { if (s.paused && state.isEffectOn) s.play().catch(function () {}); });
            }
        });
    }

    init();
})();
//（注：内容由AI生成）
