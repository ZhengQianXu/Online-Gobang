(function () {
    var BOARD_SIZE = 15;
    var ROUND_TIME = 20;   // 单回合计时秒数，与服务端权威计时一致（对齐原版 mygame_server.py）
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
        lastTimestamp: 0,
        timeoutPending: false,   // 本地计时归零后等待自动落子（期间保持显示 0）
        lastServerTick: 0,       // 联机模式最近一次收到的服务端 tick（归零期间用于判断是否已落子）
        isAiThinking: false,     // 人机模式：AI 思考期间忽略玩家点击
        undoLeft: { black: 3, white: 3 },   // 本局剩余悔棋次数：黑/白各自计数（本地双人分开、人机/联机各算各的）
        undoBlocked: false,      // 联机：对方拒绝悔棋后，本次回合不能再申请（落子后解除）
        iTimeRequester: false,   // 联机：本次计时修改请求是否由我发起（区分“对方已同意/你已同意”文案）
        aiPlayerColor: 'black',  // 人机模式：玩家执子颜色（每局结束双方交换，默认玩家黑先手）
        moveHistory: [],         // 本局落子记录 [{row,col,name}]，供悔棋撤销
        roundTime: ROUND_TIME,   // 回合时间（秒），5-60，可自定义；联机双方同意后同步
        aiTimer: null,           // 人机模式 AI 落子的延迟定时器（悔棋时需取消）
        ws: null,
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
    var chatBtn, chatOverlay, chatLogEl, chatPhrasesEl, chatClose, chatBubble;
    var chatBubbleTimer = null;

    var intersectionEls = [];
    var pieceEls = { black: [], white: [] };

    function $(id) { return document.getElementById(id); }

    function chessImage(name) { return '../Resources/chess/' + name + '.png'; }
    function effectSound(name) { return '../Resources/music/' + name + '.mp3'; }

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
        if (!state.isGamePlaying) return;
        if ((state.mode === 'ai' || state.mode === 'puzzle') && !isPlayerTurn()) return;   // 人机/残局：非玩家回合玩家不能选子
        var color = chessName.substring(0, 5);
        if ((state.isBlackRound && color === 'white') ||
            (!state.isBlackRound && color === 'black')) return;
        if (state.mode === 'online' && state.myColor && color !== state.myColor) return;
        if (state.mode === 'ai' && color !== state.aiPlayerColor) return;   // 人机：玩家只能选自己颜色的棋子
        if (state.mode === 'puzzle' && color !== state.myColor) return;     // 残局：玩家只能选自己颜色（黑）的棋子
        state.selectedChessName = chessName;
        pieceEls.black.forEach(function (el) {
            el.classList.toggle('selected', el.dataset.name === chessName);
        });
        pieceEls.white.forEach(function (el) {
            el.classList.toggle('selected', el.dataset.name === chessName);
        });
    }

    function onIntersectionClick(e) {
        if (!state.isGamePlaying) return;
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
    }

    function placeChess(row, col) {
        var chess = document.createElement('img');
        chess.className = 'chess';
        chess.src = chessImage(state.selectedChessName);
        chess.alt = PIECE_CHAR[state.selectedChessName.split('_')[1]];
        chess.style.left = (BOARD_MARGIN_PCT + col * BOARD_SPACING_PCT) + '%';
        chess.style.top = (BOARD_MARGIN_PCT + row * BOARD_SPACING_PCT) + '%';
        boardEl.appendChild(chess);

        state.boardChesses[row][col] = state.selectedChessName;
        state.canPlace[row][col] = false;
        intersectionEls[row][col].classList.remove('selected');
        state.selectedCell = null;
        state.curChessSum++;
        state.moveHistory.push({ row: row, col: col, name: state.selectedChessName });   // 悔棋步史
        state.undoBlocked = false;   // 落子后解除“对方拒绝悔棋”的本回合申请限制

        if (state.isEffectOn) {
            var soundName = state.selectedChessName.substring(6);
            playEffect(soundName);
        }

        if (state.mode === 'online' && state.ws) {
            state.ws.send(JSON.stringify({
                type: 'move', row: row, col: col, chessName: state.selectedChessName
            }));
        }

        var winInfo = isVictory(row, col, state.selectedChessName);
        if (winInfo) {
            highlightWinning(winInfo.cells);
            // 彩蛋：获胜 5 子恰好按“这谁绷得住”顺序连成，触发结算画面雨
            gameOver(state.selectedChessName.substring(0, 5), isEggWin(winInfo.cells));
            return;
        }
        // 棋盘放满仍无胜负才判平局（双方棋子用完仍可继续落子，只是重复棋子无法再满足“5个不同字”）
        if (state.curChessSum >= BOARD_SIZE * BOARD_SIZE) {
            gameOver('draw');
            return;
        }
        // 残局挑战：不限制步数，只要玩家先连成五子即挑战成功（白方先成五子或棋盘放满则失败）
        if (state.mode === 'puzzle' && state.selectedChessName.indexOf(state.myColor) === 0) {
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
        if (row < 0 || row >= BOARD_SIZE || col < 0 || col >= BOARD_SIZE) return;
        if (state.boardChesses[row][col]) return;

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

    // 播放中的音效列表（后台时暂停、前台恢复用）
    var effectAudios = [];

    function playEffect(name) {
        try {
            var audio = new Audio(effectSound(name));
            audio.volume = 0.7;
            audio.play().catch(function () {});
            effectAudios.push(audio);
            audio.addEventListener('ended', function () {
                var i = effectAudios.indexOf(audio);
                if (i >= 0) effectAudios.splice(i, 1);
            });
        } catch (e) {}
    }

    // 快捷聊天提示音：发送成功（服务端回执）与收到对方消息时播放，统一受“音效”开关控制
    function playChatSound() {
        if (!state.isEffectOn) return;
        try {
            var audio = new Audio('../Resources/music/chat.wav');
            audio.volume = 0.6;
            audio.play().catch(function () {});
            effectAudios.push(audio);
            audio.addEventListener('ended', function () {
                var i = effectAudios.indexOf(audio);
                if (i >= 0) effectAudios.splice(i, 1);
            });
        } catch (e) {}
    }

    // 快捷聊天语音：逐字朗读短语（预生成的中文语音，按短语序号对应 chat1~chat8.mp3）
    // 提示音之后稍作延迟再播放，避免两个声音叠在一起
    function playChatVoice(text) {
        if (!state.isEffectOn) return;
        var idx = CHAT_PHRASES.indexOf(text);
        if (idx === -1) return;   // 非固定短语不发声
        try {
            var audio = new Audio('../Resources/music/chat' + (idx + 1) + '.mp3');
            audio.volume = 0.9;
            audio.play().catch(function () {});
            effectAudios.push(audio);
            audio.addEventListener('ended', function () {
                var i = effectAudios.indexOf(audio);
                if (i >= 0) effectAudios.splice(i, 1);
            });
        } catch (e) {}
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
            startBtn.style.display = 'none';
            timerEl.textContent = '--';
            timerEl.classList.remove('warn', 'white-turn');
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
                state.ws.send(JSON.stringify({ type: 'ready' }));
            }
            showStatusBar('已准备，等待对方准备…', 'info');
            return;
        }
        beginGame();
    }

    function beginGame() {
        startBtn.style.display = 'none';
        state.isGamePlaying = true;
        state.roundSurplusTime = state.roundTime;
        state.isBlackRound = true;
        state.curChessSum = 0;
        state.lastChessSum = 0;
        state.selectedChessName = '';
        state.selectedCell = null;
        state.undoLeft = { black: 3, white: 3 };   // 每局重置悔棋次数（黑/白各自计数）
        state.undoBlocked = false;    // 每局重置悔棋申请限制
        state.moveHistory = [];       // 每局清空步史
        state.aiTimer = null;
        state.isAiThinking = false;
        updateUndoBtn();

        // 认输按钮：人机/联机/残局对局中显示，本地对局不显示（同一界面两个玩家，没有认输对象）；
        // 残局中按钮改为「放弃」（直接判挑战失败）
        surrenderBtn.style.display = (state.mode === 'ai' || state.mode === 'online' || state.mode === 'puzzle') ? '' : 'none';
        surrenderBtn.textContent = (state.mode === 'puzzle') ? '放弃' : '认输';

        if (state.boardChesses.length === 0) initBoardData();
        updateRoundUI();
        if (state.mode === 'local' || state.myColor === 'black') {
            onSelectChess('black_zhe');
        }
        if (state.mode === 'online') {
            // 联机：计时由服务端 tick 驱动，开局后隐藏准备提示条
            hideStatusBar();
            roomOverlay.classList.add('hidden');
            timerEl.classList.remove('warn', 'white-turn');
            timerEl.textContent = String(state.roundTime);
        } else if (state.mode === 'puzzle') {
            // 残局挑战：不设计时，计时位显示 "--"（状态提示条由 startPuzzle 显示剩余步数）
            timerEl.classList.remove('warn', 'white-turn');
            timerEl.textContent = '--';
        } else {
            // 本地：客户端自计时
            state.lastTimestamp = performance.now();
            if (state.timerId) cancelAnimationFrame(state.timerId);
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
        state.lastChessSum = state.curChessSum;
        state.isBlackRound = !state.isBlackRound;
        state.roundSurplusTime = state.roundTime;
        updateRoundUI();
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        if (state.isBlackRound) {
            if (state.mode === 'local' || state.myColor === 'black') onSelectChess('black_zhe');
        } else {
            if (state.mode === 'local' || state.myColor === 'white') onSelectChess('white_zhe');
        }
    }

    /* ---------- 人机对战 AI（全新模式）：AI 执玩家反色，启发式评分选点 ----------
       评分思路：对每个空交叉点 × 每颗未用的 AI 棋子打分，取最高分落子。
       分数 = 进攻分（把该子放此处后能连成的“不同棋子”最长序列越长分越高，连成5个即胜）
             + 防守分（对方在附近连成的潜在序列越长越要堵）× 防守权重
             + 中心分（越靠近棋盘中心越容易往多方向发展）
       难度按权重区分（用户指定：简单 0.4 / 普通 0.7 / 困难 1.0）：
       - 进攻权重 atkW：难度越高越积极进攻；简单难度进攻意愿低，但防守基本保留，不会乱下；
       - 简单难度从分数前 topN 个合理候选中随机选一个（有变化但不全盘乱下），普通/困难取最优；
       - 困难难度使用增强攻防表（对四连/三连的攻防都更敏感），并锁定全盘最优。 */
    var AI_LEVELS = {
        easy:   { atkW: 0.4, defK: 0.9, ctr: 0.4, topN: 4 },
        normal: { atkW: 0.7, defK: 1.0, ctr: 0.8, topN: 1 },
        hard:   { atkW: 1.0, defK: 1.0, ctr: 1.2, topN: 1,
                  line: [0, 0, 4, 14, 40, 120], def: [0, 0, 2, 16, 60, 200] }
    };
    // 基准攻防得分表（简单/普通难度基准），困难难度使用自己的增强表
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
     * 每关：玩家执黑先行，白方由困难难度 AI 应对（确定性）；不限步数，
     * 玩家连成五子即挑战成功，白方先成五子或棋盘放满则挑战失败。
     * black/white：初始棋子 [行, 列, 棋子字]（0 起算）。
     * 简单：教学小残局。
     * 普通/困难：由“防守优先”的 AI 对 AI 真实对弈生成——双方优先堵截对方，
     *   进攻权重很低；普通截取 40 子（20 对 20）局面，困难截取 100 子（50 对 50）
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

    // 当前生效的 AI 难度：人机模式跟随玩家选择；残局挑战固定困难（与残局验证脚本一致，保证可解）
    function activeAiLevel() {
        return state.mode === 'puzzle' ? 'hard' : aiLevel;
    }

    // 人机/残局：AI 执子颜色（玩家反色）
    function aiColor() { return state.aiPlayerColor === 'black' ? 'white' : 'black'; }

    function aiMove() {
        var aiName = aiColor() + '_';
        var unused = PIECES.filter(function (p) { return !hasUsed(aiName + p); });
        if (!unused.length) {
            // AI 的 5 个棋子都已用过：仍必须落子（可重复使用棋子），
            // 评分函数会自然避免把重复子放进会破坏成型的连线里
            unused = PIECES.slice();
        }
        var cfg = AI_LEVELS[activeAiLevel()];
        var candidates = [];   // {r, c, p, score}
        for (var r = 0; r < BOARD_SIZE; r++) {
            for (var c = 0; c < BOARD_SIZE; c++) {
                if (!state.canPlace[r][c]) continue;
                for (var i = 0; i < unused.length; i++) {
                    candidates.push({ r: r, c: c, p: unused[i], score: aiScore(r, c, unused[i]) });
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
        var dt = (timestamp - state.lastTimestamp) / 1000;
        state.lastTimestamp = timestamp;
        state.roundSurplusTime -= dt;

        if (state.roundSurplusTime <= 0) {
            // 超时：显示 0 并保持约 1 秒，让玩家看清归零后再自动落子（对齐原版到 0 自动落子）
            timerEl.textContent = '0';
            timerEl.classList.add('warn');
            if (!state.timeoutPending) {
                state.timeoutPending = true;
                setTimeout(function () {
                    state.timeoutPending = false;
                    if (!state.isGamePlaying) return;
                    if (state.roundSurplusTime > 0) return;   // 玩家已在归零后落子，回合已重置
                    if (state.lastChessSum === state.curChessSum) {
                        if (state.selectedCell) {
                            placeChess(state.selectedCell.row, state.selectedCell.col);
                        } else {
                            autoPlace();
                        }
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

    // 联机模式：收到服务端权威计时 tick
    function onServerTick(t) {
        if (!state.isGamePlaying) return;
        state.lastServerTick = t;
        timerEl.textContent = String(Math.max(0, t));
        timerEl.classList.toggle('warn', t <= 5);
        if (t <= 0) {
            // 服务端时钟到 0：先保持显示 0 约 1 秒，当前回合方若未落子再系统自动落子
            // （否则立即自动落子会让“0”刚显示就被新回合 20 覆盖，用户看不到归零）
            if (!state.timeoutPending) {
                state.timeoutPending = true;
                setTimeout(function () {
                    state.timeoutPending = false;
                    if (!state.isGamePlaying) return;
                    if (state.lastServerTick > 0) return;   // 归零期间已有落子，新回合已开始
                    if (state.lastChessSum === state.curChessSum) {
                        var isMyTurn = state.myColor && ((state.isBlackRound && state.myColor === 'black') ||
                            (!state.isBlackRound && state.myColor === 'white'));
                        if (isMyTurn) {
                            if (state.selectedCell) {
                                placeChess(state.selectedCell.row, state.selectedCell.col);
                            } else {
                                autoPlace();
                            }
                        }
                    }
                }, 1000);
            }
        }
    }

    function autoPlace() {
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

    // winner: 'black' | 'white' | 'draw' | 'opponentLeft'
    function gameOver(winner, isEgg) {
        state.isGamePlaying = false;
        state.timeoutPending = false;
        recordResult(winner);   // 战绩统计：每局正常结束时记录一次（残局不计入战绩）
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

        var tip, image, isWin = true;
        if (state.mode === 'puzzle') {
            // 残局挑战：按“玩家是否取胜”结算——胜则挑战成功，否则挑战失败
            isWin = (winner === state.myColor);
            if (isWin) {
                tip = '挑战成功!';
                image = '../Resources/victory.jpg';
            } else {
                state.puzzleFailReason = state.puzzleFailReason ||
                    (winner === 'draw' ? '棋盘已满，双方平局' : '白方抢先连成五子');
                tip = '挑战失败：' + state.puzzleFailReason;
                image = '../Resources/defeat.jpg';
            }
        } else if (winner === 'draw') {
            tip = '双方打平!';
            image = '../Resources/defeat.jpg';
            isWin = false;
        } else if (winner === 'opponentLeft') {
            tip = '对手已退出，你赢了!';
            image = '../Resources/victory.jpg';
        } else if (state.mode === 'online') {
            isWin = state.myColor === winner;
            tip = isWin ? '你赢了!' : '你输了!';
            image = isWin ? '../Resources/victory.jpg' : '../Resources/defeat.jpg';
        } else if (state.mode === 'ai') {
            // 人机：按玩家执子颜色判断胜负——玩家输了显示失败结算画面（不再显示“白方获胜+获胜动画”）
            isWin = (winner === state.aiPlayerColor);
            tip = isWin ? '你赢了!' : '你输了!';
            image = isWin ? '../Resources/victory.jpg' : '../Resources/defeat.jpg';
        } else {
            tip = (winner === 'black' ? '黑方' : '白方') + '获胜!';
            image = '../Resources/victory.jpg';
        }

        victoryTip.textContent = tip;
        victoryImage.src = image;
        restartBtn.style.display = (winner === 'opponentLeft') ? 'none' : '';
        restartBtn.textContent = (state.mode === 'puzzle') ? '重试' : '再来一局';
        if (state.isEffectOn) playEffect(isWin ? 'victory' : 'defeat');
        // 获胜动画（彩带）：只有本端玩家获胜才播放；输棋/平局/挑战失败不播放
        if (isWin) spawnConfetti();
        // 彩蛋：触发全屏结算画面雨（图片已设置为当前结算图），输方也会触发
        if (isEgg) startEggRain();
        victoryOverlay.classList.remove('hidden');

        // 本地结算下方按钮为“返回”，联机为“退出房间”，残局为“选择残局”（对局结束后不在游戏中）
        backBtn.textContent = (state.mode === 'online') ? '退出房间' : (state.mode === 'puzzle' ? '选择残局' : '返回');

        // 联机结算：通知服务端停止计时（房间保留，可再来一局）；
        // 正常分出胜负/平局后双方交换角色（对齐原版 isBlackRole = !isBlackRole），服务端只分配一次角色
        if (state.mode === 'online') {
            if (state.ws && state.ws.readyState === WebSocket.OPEN) {
                try { state.ws.send(JSON.stringify({ type: 'gameOver' })); } catch (e) {}
            }
            if (winner !== 'opponentLeft') {
                state.myColor = (state.myColor === 'black') ? 'white' : 'black';
            }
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
        var colors = ['#ffd54f', '#ff7043', '#66bb6a', '#42a5f5', '#ec407a', '#ab47bc'];
        for (var i = 0; i < 60; i++) {
            (function (i) {
                setTimeout(function () {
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

    var eggTimer = null;

    // 彩蛋结算画面雨：整屏下结算图片，落到底部停留 1-2 秒再缓缓消失；
    // 生成约 4 秒（覆盖结算音效时长），玩家点击按钮时由 cleanBoard 统一清除
    function startEggRain() {
        stopEggRain();
        var img = victoryImage.src || '../Resources/victory.jpg';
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
        victoryOverlay.classList.add('hidden');
        confirmOverlay.classList.add('hidden');
        hideStatusBar();
        startBtn.style.display = '';
        restartBtn.style.display = '';
        surrenderBtn.style.display = 'none';
        state.undoLeft = { black: 3, white: 3 };   // 回到主界面时恢复悔棋次数（黑/白各自）
        state.undoBlocked = false;    // 同时解除悔棋申请限制
        state.moveHistory = [];
        state.aiTimer = null;
        state.isAiThinking = false;
        state.puzzleFailReason = '';  // 残局失败原因清零
        updateUndoBtn();
        state.selectedChessName = '';
        state.selectedCell = null;
        state.roundSurplusTime = state.roundTime;
        state.timeoutPending = false;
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
    }

    /* ---------- 悔棋（黑/白各自 3 次）与回合时间设置 ---------- */
    function updateUndoBtn() {
        if (state.mode === 'puzzle') {
            undoBtn.style.display = 'none';   // 残局挑战不允许悔棋（否则可无限尝试）
            return;
        }
        undoBtn.style.display = '';
        if (state.mode === 'local') {
            var u = state.undoLeft;
            undoBtn.textContent = '悔棋(黑' + u.black + '/白' + u.white + ')';
            undoBtn.disabled = (u.black <= 0 && u.white <= 0);
            return;
        }
        var c = (state.mode === 'ai') ? state.aiPlayerColor : (state.myColor || 'black');
        var n = Math.max(0, state.undoLeft[c] || 0);
        undoBtn.textContent = '悔棋(' + n + ')';
        undoBtn.disabled = n <= 0;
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
        state.isBlackRound = (color === 'black');
        state.roundSurplusTime = state.roundTime;
        state.lastChessSum = state.curChessSum;   // 撤销后超时判断基准同步
        updateRoundUI();
        pieceEls.black.forEach(function (el) { el.classList.remove('selected'); });
        pieceEls.white.forEach(function (el) { el.classList.remove('selected'); });
        if (state.isBlackRound) {
            if (state.mode === 'local' || state.myColor === 'black') onSelectChess('black_zhe');
        } else {
            if (state.mode === 'local' || state.myColor === 'white') onSelectChess('white_zhe');
        }
    }

    // 本地/人机：直接悔棋
    // 本地 = 两个玩家共用界面，悔棋撤最后一步，消耗“被撤步一方”自己的次数；
    // 人机 = 撤回玩家最后一步及其后的 AI 应对步，消耗玩家颜色的次数，回合交还玩家。
    function undoLocal() {
        var last = state.moveHistory.length ? state.moveHistory[state.moveHistory.length - 1] : null;
        var undoColor = (state.mode === 'ai') ? state.aiPlayerColor : (last ? last.name.substring(0, 5) : '');
        var undoName = (state.mode === 'local' && undoColor === 'black') ? '黑方' : (state.mode === 'local' ? '白方' : '你');
        if (last && (state.undoLeft[undoColor] || 0) <= 0) { showPopup('提示', undoName + '悔棋次数已用完'); return; }
        if (!last) { showPopup('提示', '还没有可悔的棋'); return; }
        var removed = [];
        last = state.moveHistory.pop();
        removed.push(last);
        if (state.mode === 'ai') {
            // 取消尚未落子的 AI 思考
            if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
            state.isAiThinking = false;
            // 若末步是 AI 的（玩家下完 AI 已应对），一并撤回玩家的那步
            if (last.name.indexOf(aiColor()) === 0 && state.moveHistory.length) {
                removed.push(state.moveHistory.pop());
            }
        }
        removed.forEach(function (s) { removeChess(s.row, s.col, s.name); });
        // 回合交还：本地 = 被撤步的落子方；人机 = 始终交还给玩家
        setTurnAfterUndo((state.mode === 'ai') ? state.aiPlayerColor : last.name.substring(0, 5));
        state.undoLeft[undoColor] = Math.max(0, (state.undoLeft[undoColor] || 0) - 1);
        updateUndoBtn();
        showPopup('提示', '已悔棋，' + (state.mode === 'local' ? (undoColor === 'black' ? '黑方' : '白方') : '你') +
                  '剩余 ' + state.undoLeft[undoColor] + ' 次');
    }

    function onUndoClick() {
        if (!state.isGamePlaying) { showPopup('提示', '对局中才能悔棋'); return; }
        if (state.mode === 'online') {
            if (!state.onlineConnected) return;
            if ((state.undoLeft[state.myColor] || 0) <= 0) { showPopup('提示', '悔棋次数已用完'); return; }
            if (state.undoBlocked) { showPopup('提示', '对方已拒绝本次悔棋，请先落子后再申请'); return; }
            showStatusBar('已发送悔棋请求，等待对方同意…', 'info');
            try { state.ws.send(JSON.stringify({ type: 'undoRequest' })); } catch (e) {}
            return;
        }
        undoLocal();
    }

    function onTimeClick() {
        if (state.isGamePlaying) { showPopup('提示', '对局中无法修改回合时间'); return; }
        timeInput.value = state.roundTime;
        timeOverlay.classList.remove('hidden');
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
            showStatusBar('已发送计时修改请求，等待对方同意…', 'info');
            try { state.ws.send(JSON.stringify({ type: 'timeRequest', time: v })); } catch (e) {}
        } else {
            state.roundTime = v;
            timeBtn.textContent = '计时：' + v + '秒';
            showPopup('提示', '回合时间已设为 ' + v + ' 秒（下一局生效）');
        }
    }

    /* ---------- 残局挑战模式 ---------- */
    function openPuzzlePicker() {
        renderPuzzleList();
        puzzleOverlay.classList.remove('hidden');
    }

    function renderPuzzleList() {
        var tiers = [
            { key: 'easy', label: '简单' },
            { key: 'normal', label: '普通' },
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
        confirmOverlay.classList.remove('hidden');
    }

    /* ---------- 中途退出/结束游戏 ---------- */
    // 本地/联机对局中都先弹确认框，防止误触结束正在进行的对局
    function onExitClick() {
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
        confirmOverlay.classList.remove('hidden');
    }

    // 本地对局中结束：确认后再清空进度
    function showLocalExitConfirm() {
        pendingConfirmAction = 'exit';
        confirmTitle.textContent = '确认结束本局吗?';
        confirmContent.textContent = '结束本局后，当前对局进度将被清空。';
        confirmOk.textContent = '确认结束';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('hidden');
    }

    // 残局挑战中退出：回残局列表（进度不保留）
    function showPuzzleExitConfirm() {
        pendingConfirmAction = 'exit';
        confirmTitle.textContent = '确认退出残局吗?';
        confirmContent.textContent = '退出后将返回残局列表，当前进度不保留。';
        confirmOk.textContent = '确认退出';
        confirmCancel.textContent = '取消';
        confirmOverlay.classList.remove('hidden');
    }

    function exitGame() {
        // 正在匹配对手时退出：先取消匹配，避免服务器匹配到“已离开”的玩家
        if (state.matching) cancelMatch(true);
        if (state.isGamePlaying) {
            state.isGamePlaying = false;
            if (state.timerId) { cancelAnimationFrame(state.timerId); state.timerId = null; }
            if (state.aiTimer) { clearTimeout(state.aiTimer); state.aiTimer = null; }
            state.isAiThinking = false;
        }
        // 只要还在房间里就通知服务器离开（无论是否在对局中），避免房间残留占位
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
        if (!show) chatOverlay.classList.add('hidden');   // 不在联机场景时收起聊天面板
    }

    function openChatPanel() {
        renderChatLog();
        chatOverlay.classList.remove('hidden');
    }

    function renderChatLog() {
        chatLogEl.innerHTML = '';
        state.chatLog.forEach(function (m) {
            var d = document.createElement('div');
            d.className = 'chat-msg ' + (m.who === 'me' ? 'me' : 'opp');
            d.textContent = (m.who === 'me' ? '我：' : '对方：') + m.text;
            chatLogEl.appendChild(d);
        });
        chatLogEl.scrollTop = chatLogEl.scrollHeight;
    }

    function sendChat(text) {
        if (!state.onlineConnected || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
        try { state.ws.send(JSON.stringify({ type: 'chat', text: text })); } catch (e) {}
    }

    // 收到聊天消息：echo=我自己刚发出的（服务端回执），否则为对方发言
    function onChatMessage(msg) {
        var who = msg.echo ? 'me' : 'opp';
        state.chatLog.push({ who: who, text: msg.text });
        if (state.chatLog.length > 50) state.chatLog.shift();   // 只保留最近 50 条
        playChatSound();               // 发送与接收都播放提示音（受音效开关控制）
        setTimeout(function () { playChatVoice(msg.text); }, 200);   // 随后朗读短语语音（同样受音效开关控制）
        if (!chatOverlay.classList.contains('hidden')) {
            renderChatLog();               // 面板开着：直接刷新列表
        } else if (who === 'opp') {
            showChatBubble('对方：' + msg.text);   // 面板关着：用浮动气泡提示
        }
    }

    function showChatBubble(text) {
        chatBubble.textContent = text;
        chatBubble.classList.remove('hidden');
        if (chatBubbleTimer) clearTimeout(chatBubbleTimer);
        chatBubbleTimer = setTimeout(function () { chatBubble.classList.add('hidden'); }, 3200);
    }

    /* ---------- 联机随机匹配（无需房间号，由服务器配对） ---------- */
    function setMatchBtnState(matching) {
        state.matching = matching;
        matchBtn.textContent = matching ? '取消匹配' : '随机匹配';
        matchBtn.classList.toggle('matching', matching);
    }

    function onMatchClick() {
        if (state.matching) { cancelMatch(false); return; }
        wsConnect();
        setMatchBtnState(true);
        setOnlineStatus('正在寻找对手，请稍候…', 'success');
        var payload = { type: 'match' };
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            try { state.ws.send(JSON.stringify(payload)); } catch (e) {}
        } else if (state.ws) {
            state.ws.onopen = function () {
                setOnlineStatus('已连接服务器', 'success');
                // 连接建立时若已取消匹配（state.matching 被重置）则不再发送，避免“幽灵匹配”
                if (state.matching) {
                    try { state.ws.send(JSON.stringify(payload)); } catch (e) {}
                }
            };
        }
    }

    // silent=true 时不更新弹窗提示文字（用于切模式/退出时的静默取消）
    function cancelMatch(silent) {
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            try { state.ws.send(JSON.stringify({ type: 'matchCancel' })); } catch (e) {}
        }
        setMatchBtnState(false);
        if (!silent) setOnlineStatus('已取消匹配', '');
    }

    function wsConnect() {
        if (state.ws) return;
        try {
            state.ws = new WebSocket(WS_URL);
        } catch (e) {
            setOnlineStatus('无法连接服务器', 'error');
            return;
        }
        state.ws.onopen = function () { setOnlineStatus('已连接服务器', 'success'); };
        state.ws.onmessage = function (e) {
            var msg;
            try { msg = JSON.parse(e.data); } catch (err) { return; }
            handleWsMessage(msg);
        };
        state.ws.onclose = function () {
            state.ws = null;
            state.onlineConnected = false;
            state.roomCode = '';
            state.roomFull = false;
            state.opponentLeft = false;
            setMatchBtnState(false);   // 连接断开：清除匹配中状态
            updateChatBtn();
            setOnlineStatus('连接已断开', 'error');
            showStatusBar('连接已断开', 'error');
        };
        state.ws.onerror = function () {
            setOnlineStatus('服务器连接失败', 'error');
            showStatusBar('服务器连接失败', 'error');
        };
    }

    function handleWsMessage(msg) {
        switch (msg.type) {
            case 'created':
                state.roomCode = msg.code;
                state.onlineConnected = true;
                state.roomFull = false;   // 房间还没人加入：可重开弹窗、可切回本地
                state.opponentLeft = false;
                state.chatLog = [];
                setMatchBtnState(false);   // 创建房间的同时退出匹配（服务端也会移除队列）
                updateChatBtn();
                // 私密房：房间号与密码一起展示（状态文本可选中复制，方便发给朋友）
                setOnlineStatus('房间号：' + msg.code +
                    (msg.password ? '　密码：' + msg.password : '') +
                    '（等待对手加入）', 'success');
                if (privateRoomCb) privateRoomCb.checked = false;   // 创建成功后重置私密房勾选
                roomPassInput.value = '';
                break;
            case 'joined':
                state.myColor = msg.color;
                state.roomCode = msg.code || state.roomCode;
                state.onlineConnected = true;
                state.roomFull = true;   // 加入即与房主同房：进入联机场景
                state.opponentLeft = false;
                state.chatLog = [];
                updateChatBtn();
                // 加入成功即收起弹窗，提示移到游戏界面
                roomOverlay.classList.add('hidden');
                showStatusBar('已进入房间 ' + state.roomCode + '，请点击「开始游戏」进行准备', 'info');
                break;
            case 'start':
                // 房主收到：对手已加入，收起弹窗并提示准备
                state.onlineConnected = true;
                state.roomFull = true;   // 对手已加入：进入联机场景
                state.opponentLeft = false;
                state.chatLog = [];
                updateChatBtn();
                roomOverlay.classList.add('hidden');
                showStatusBar('对手已加入，请点击「开始游戏」进行准备', 'info');
                break;
            case 'matched':
                // 极端竞态：匹配成功消息到达时用户已不在联机模式 → 立即退房，避免白占一个房间
                if (state.mode !== 'online') {
                    try { state.ws.send(JSON.stringify({ type: 'leave' })); } catch (e) {}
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
                updateChatBtn();
                roomOverlay.classList.add('hidden');
                showStatusBar('匹配成功！请点击「开始游戏」进行准备', 'success');
                break;
            case 'matching':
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
            case 'gameStart':
                // 首次开局服务端分配角色；之后客户端每局结束自行交换，服务端不再下发
                if (msg.role) state.myColor = msg.role;
                beginGame();
                break;
            case 'tick':
                // 服务端权威计时（每秒推送）
                onServerTick(msg.time);
                break;
            case 'move':
                if (!state.isGamePlaying) break;
                applyOpponentMove(msg.row, msg.col, msg.chessName);
                break;
            case 'undoRequest':
                // 对手请求悔棋：弹确认框，同意则由服务端撤销请求方最近一手（必要时连带对方一手）
                if (!state.isGamePlaying) break;
                pendingConfirmAction = 'undo';
                pendingUndoColor = msg.fromColor || '';
                confirmTitle.textContent = '对方请求悔棋';
                confirmContent.textContent = '是否同意撤销对方的上一步？（若上一手是你落的，会一起撤回）';
                confirmOk.textContent = '同意';
                confirmCancel.textContent = '拒绝';
                confirmOverlay.classList.remove('hidden');
                break;
            case 'undo':
                // 服务端已执行撤销：移除 msg.removed 中列出的棋子（可能一步或两步），
                // 并把回合交还给请求方
                if (!state.isGamePlaying) break;
                (msg.removed || [{ row: msg.row, col: msg.col, name: msg.name }]).forEach(function (s) {
                    removeChess(s.row, s.col, s.name);
                });
                setTurnAfterUndo(msg.color || (msg.removed && msg.removed.length ?
                    (msg.removed[msg.removed.length - 1].name.indexOf('black') === 0 ? 'black' : 'white') : 'black'));
                if (msg.color) {
                    state.undoLeft[msg.color] = Math.max(0, 3 - (msg.undoCount || 0));
                    updateUndoBtn();
                }
                state.undoBlocked = false;   // 悔棋成功：解除本回合申请限制
                showStatusBar('对方同意悔棋，已撤销' + ((msg.removed || []).length > 1 ? '双方各一步' : '一步'), 'info');
                break;
            case 'undoReject':
                // 对方拒绝悔棋：本次回合不能再申请（落子后解除），防止反复骚扰
                state.undoBlocked = true;
                showStatusBar('对方拒绝了悔棋请求，本回合无法再次申请', 'error');
                break;
            case 'timeRequest':
                // 对手请求修改回合时间：弹确认框
                pendingConfirmAction = 'time';
                pendingTimeValue = msg.time;
                pendingTimeColor = msg.fromColor || '';
                state.iTimeRequester = false;   // 本次计时修改由对方发起
                confirmTitle.textContent = '对方请求修改回合时间';
                confirmContent.textContent = '是否同意将回合时间设为 ' + msg.time + ' 秒？';
                confirmOk.textContent = '同意';
                confirmCancel.textContent = '拒绝';
                confirmOverlay.classList.remove('hidden');
                break;
            case 'timeSet':
                state.roundTime = msg.time;
                timeBtn.textContent = '计时：' + msg.time + '秒';
                // 反馈按请求方/对方区分：请求方看到“对方已同意”，对方看到“你已同意”
                if (state.iTimeRequester) {
                    showStatusBar('对方已同意修改，回合时间设为 ' + msg.time + ' 秒', 'info');
                } else if (msg.fromColor) {
                    showStatusBar('你已同意修改，回合时间设为 ' + msg.time + ' 秒', 'info');
                } else {
                    showStatusBar('回合时间已设为 ' + msg.time + ' 秒', 'info');
                }
                break;
            case 'timeReject':
                showStatusBar('对方拒绝修改，回合时间仍为 ' + state.roundTime + ' 秒', 'error');
                break;
            case 'surrender':
                // 任一方认输：本局判负/判胜，房间保留（可再来一局），回合角色不交换
                if (state.isGamePlaying) gameOver(msg.winner);
                break;
            case 'opponentLeft':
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
                    // 游戏结算画面中对手退出：不立即踢出，保持结算画面，
                    // 等玩家点击“再来一局/退出房间”后再退出并提示（对齐原版 isOpponentQuit 标记）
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
                setOnlineStatus(msg.message || '操作失败', 'error');
                showStatusBar(msg.message || '操作失败', 'error');
                break;
        }
    }

    function createRoom() {
        wsConnect();
        var isPrivate = privateRoomCb && privateRoomCb.checked;
        var payload = { type: 'create', private: isPrivate };
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify(payload));
        } else if (state.ws) {
            state.ws.onopen = function () {
                state.ws.send(JSON.stringify(payload));
                setOnlineStatus('已连接服务器', 'success');
            };
        }
    }

    function joinRoom() {
        var code = roomCodeInput.value.trim().toUpperCase();
        if (!code) { setOnlineStatus('请输入房间号', 'error'); return; }
        var pass = roomPassInput.value.trim();
        wsConnect();
        var payload = { type: 'join', code: code, password: pass };
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify(payload));
        } else if (state.ws) {
            state.ws.onopen = function () {
                state.ws.send(JSON.stringify(payload));
                setOnlineStatus('已连接服务器', 'success');
            };
        }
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
        confirmCancel.addEventListener('click', function () {
            confirmOverlay.classList.add('hidden');
            if (pendingConfirmAction === 'undo') {
                // 拒绝悔棋：告知服务端，转告请求方
                try { state.ws.send(JSON.stringify({ type: 'undoReject', color: pendingUndoColor })); } catch (e) {}
            } else if (pendingConfirmAction === 'time') {
                // 拒绝修改计时：本方提示 + 告知请求方
                showStatusBar('你已拒绝修改，回合时间仍为 ' + state.roundTime + ' 秒', 'error');
                try { state.ws.send(JSON.stringify({ type: 'timeReject', color: pendingTimeColor })); } catch (e) {}
            }
            pendingConfirmAction = '';
        });
        confirmOk.addEventListener('click', function () {
            confirmOverlay.classList.add('hidden');
            if (pendingConfirmAction === 'exit') {
                exitGame();
            } else if (pendingConfirmAction === 'undo') {
                // 同意悔棋：服务端撤销请求方上一步并广播
                try { state.ws.send(JSON.stringify({ type: 'undoAgree', color: pendingUndoColor })); } catch (e) {}
            } else if (pendingConfirmAction === 'time') {
                try { state.ws.send(JSON.stringify({ type: 'timeAgree', time: pendingTimeValue })); } catch (e) {}
            } else if (pendingConfirmAction === 'surrender') {
                // 认输：人机直接判负；残局直接判挑战失败；联机通知服务端（广播后双方结算，房间保留）
                if (state.mode === 'ai') {
                    gameOver(aiColor());
                } else if (state.mode === 'puzzle') {
                    state.puzzleFailReason = '你已放弃本残局';
                    gameOver(aiColor());
                } else if (state.mode === 'online') {
                    try { state.ws.send(JSON.stringify({ type: 'surrender' })); } catch (e) {}
                }
            }
            pendingConfirmAction = '';
        });
        confirmOverlay.addEventListener('click', function (e) { if (e.target === confirmOverlay) confirmOverlay.classList.add('hidden'); });
        ruleBtn.addEventListener('click', function () {
            showPopup('游戏规则',
                '黑方和白方各有5个棋子，分别印有：这、谁、绷、得、住\n' +
                '双方轮流落子，每次只能落一个棋子。\n' +
                '在横、竖、斜任意方向上，集齐己方5个不同字的棋子连成一线即获胜！\n' +
                '不要求按顺序连成，只要5个字各一个即可。\n' +
                '每回合限时20秒，超时系统自动帮你落子。\n' +
                '棋盘下满仍无胜负则判平局。');
        });
        suggestBtn.addEventListener('click', function () {
            showPopup('关于',
                '作者：ZhengQianXu\n' +
                '邮箱：2059984809@qq.com\n' +
                'Github：https://github.com/ZhengQianXu\n' +
                '如有任何建议或问题，欢迎联系作者！\n' +
                '感谢您的支持！');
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
        chatBubble = $('chatBubble');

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

        // 背景音乐：一进入游戏就开始播放；之后播放/暂停只由底部“音乐”按钮控制，
        // 切换模式、结束对局等操作都不影响音乐状态。浏览器自动播放策略下，
        // 首次点击/触摸页面即开始播放（若被拦截则开局时 beginGame 会再尝试）
        if (state.isBgmOn) bgmAudio.play().catch(function () {});
        var firstGesture = function () {
            document.removeEventListener('pointerdown', firstGesture);
            document.removeEventListener('touchstart', firstGesture);
            if (state.isBgmOn && bgmAudio.paused) bgmAudio.play().catch(function () {});
        };
        document.addEventListener('pointerdown', firstGesture);
        document.addEventListener('touchstart', firstGesture);

        // 页面切到后台：暂停背景音乐和正在播放的音效；回到前台：
        // 仅当音乐开关仍为“开”（且进后台前正在播放）才恢复，绝不擅自改变开关状态；
        // 音效同理按音效开关恢复。
        var bgmResumeAfterHidden = false;
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) {
                bgmResumeAfterHidden = state.isBgmOn && !bgmAudio.paused;
                if (bgmResumeAfterHidden) bgmAudio.pause();
                effectAudios.forEach(function (s) { if (!s.paused) s.pause(); });
            } else {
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
