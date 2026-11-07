/**
 * 困难 AI 引擎测试（无需浏览器）
 * 用法：node android\test\ai-engine-test.mjs
 *
 * 做法：从网页真源 game.js 里按标记抠出「困难 AI 引擎」代码块，
 * 用 new Function 独立加载，然后跑战术用例 + 与旧困难 AI 对打 + 性能基准。
 * 这样可以保证测的就是 APK 里跑的那份代码，而不是另写一份。
 */
import fs from 'node:fs';
import path from 'node:path';

const GAME_JS = 'F:/Online-Gobang-main/Online-Gobang-main/game.js';
const SRC = fs.readFileSync(GAME_JS, 'utf8');

const BEGIN = '/* ===== 困难 AI 引擎 BEGIN';
const END = '/* ===== 困难 AI 引擎 END';
const bIdx = SRC.indexOf(BEGIN);
const eIdx = SRC.indexOf(END);
if (bIdx < 0 || eIdx < 0) {
  console.error('找不到 AI 引擎标记，game.js 结构变了');
  process.exit(1);
}
const block = SRC.slice(bIdx, SRC.indexOf('*/', eIdx) + 2);
const api = new Function('var BOARD_SIZE = 15;\n' + block +
  '\nreturn { haChooseMove: haChooseMove, haEvalPoint: haEvalPoint, haBestAt: haBestAt, haCandidates: haCandidates };')();

const N = 15;
const CHARS = ['zhe', 'shui', 'beng', 'de', 'zhu'];
const CHAR_CN = { zhe: '这', shui: '谁', beng: '绷', de: '得', zhu: '住' };

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  [PASS] ${name}`); }
  else { fail++; console.log(`  [FAIL] ${name}${detail ? ' -> ' + detail : ''}`); }
}

function emptyBoard() {
  const b = [];
  for (let r = 0; r < N; r++) { const row = []; for (let c = 0; c < N; c++) row.push(null); b.push(row); }
  return b;
}
function put(b, r, c, color, ch) { b[r][c] = color + '_' + ch; }
function chOf(cell) { return cell ? cell.substring(cell.indexOf('_') + 1) : ''; }
function colorOf(cell) { return cell ? cell.substring(0, cell.indexOf('_')) : ''; }

// 判赢：任意方向连续 5 格同色且五个字互不相同
function hasWin(board, color) {
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      for (const [dr, dc] of dirs) {
        const seen = {};
        let ok = true;
        for (let k = 0; k < 5; k++) {
          const rr = r + k * dr, cc = c + k * dc;
          if (rr < 0 || rr >= N || cc < 0 || cc >= N) { ok = false; break; }
          const cell = board[rr][cc];
          if (!cell || colorOf(cell) !== color) { ok = false; break; }
          const ch = chOf(cell);
          if (seen[ch]) { ok = false; break; }
          seen[ch] = 1;
        }
        if (ok) return true;
      }
    }
  }
  return false;
}

function fmt(move) { return move ? `(${move.r},${move.c}) ${CHAR_CN[move.ch] || move.ch}` : 'null'; }

/* ---------------- 旧「困难」算法（= 现在的「中等」） ---------------- */
const LINE_T = [0, 0, 4, 14, 40, 120];
const DEF_T = [0, 0, 2, 16, 60, 200];
const DIRS = [[{ x: 1, y: 0 }, { x: -1, y: 0 }], [{ x: 0, y: 1 }, { x: 0, y: -1 }],
  [{ x: 1, y: 1 }, { x: -1, y: -1 }], [{ x: 1, y: -1 }, { x: -1, y: 1 }]];

function lineLen(board, r, c, name, d1, d2, color) {
  const need = {}; need[name] = 1; let len = 1;
  let rr = r + d1.x, cc = c + d1.y;
  while (rr >= 0 && rr < N && cc >= 0 && cc < N) {
    const cur = board[rr][cc];
    if (!cur || colorOf(cur) !== color || need[cur] !== undefined) break;
    need[cur] = 1; len++; rr += d1.x; cc += d1.y;
  }
  rr = r + d2.x; cc = c + d2.y;
  while (rr >= 0 && rr < N && cc >= 0 && cc < N) {
    const cur = board[rr][cc];
    if (!cur || colorOf(cur) !== color || need[cur] !== undefined) break;
    need[cur] = 1; len++; rr += d2.x; cc += d2.y;
  }
  return len;
}
function oppLineLen(board, r, c, d1, d2, color) {
  const need = {}; let len = 0;
  let rr = r + d1.x, cc = c + d1.y;
  while (rr >= 0 && rr < N && cc >= 0 && cc < N) {
    const cur = board[rr][cc];
    if (!cur || colorOf(cur) !== color || need[cur] !== undefined) break;
    need[cur] = 1; len++; rr += d1.x; cc += d1.y;
  }
  rr = r + d2.x; cc = c + d2.y;
  while (rr >= 0 && rr < N && cc >= 0 && cc < N) {
    const cur = board[rr][cc];
    if (!cur || colorOf(cur) !== color || need[cur] !== undefined) break;
    need[cur] = 1; len++; rr += d2.x; cc += d2.y;
  }
  return len;
}
function oldScore(board, r, c, ch, me, opp) {
  const name = me + '_' + ch;
  let atk = 0, def = 0;
  for (const [d1, d2] of DIRS) {
    atk += LINE_T[lineLen(board, r, c, name, d1, d2, me)];
    def += DEF_T[oppLineLen(board, r, c, d1, d2, opp)];
  }
  const center = 7 - (Math.abs(r - 7) + Math.abs(c - 7)) / 2;
  return atk * 1.0 + def * 1.15 * 1.0 + center * 1.2;
}
function oldChoose(board, me, opp) {
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    if (board[r][c]) continue;
    for (const ch of CHARS) for (const [d1, d2] of DIRS) {
      if (lineLen(board, r, c, me + '_' + ch, d1, d2, me) >= 5) return { r, c, ch };
    }
  }
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    if (board[r][c]) continue;
    for (const ch of CHARS) for (const [d1, d2] of DIRS) {
      if (lineLen(board, r, c, opp + '_' + ch, d1, d2, opp) >= 5) {
        // 旧逻辑：堵点里按自己的评分挑一个字
        let best = -1e9, bestCh = CHARS[0];
        for (const t of CHARS) { const s = oldScore(board, r, c, t, me, opp); if (s > best) { best = s; bestCh = t; } }
        return { r, c, ch: bestCh };
      }
    }
  }
  let best = null, bestS = -1e9;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    if (board[r][c]) continue;
    for (const ch of CHARS) {
      const s = oldScore(board, r, c, ch, me, opp);
      if (s > bestS) { bestS = s; best = { r, c, ch }; }
    }
  }
  return best;
}

/* ---------------- 用例 ---------------- */
console.log('\n=== 1. 战术用例 ===');

// 1.1 自己四连（两端空）→ 必须直接赢
{
  const b = emptyBoard();
  put(b, 7, 3, 'black', 'zhe'); put(b, 7, 4, 'black', 'shui');
  put(b, 7, 5, 'black', 'beng'); put(b, 7, 6, 'black', 'de');
  put(b, 3, 3, 'white', 'zhe');
  const mv = api.haChooseMove(b, 'black', 'white');
  check('自己四连时必须直接成五', mv && mv.r === 7 && (mv.c === 2 || mv.c === 7) && mv.ch === 'zhu', fmt(mv));
}

// 1.2 对方四连 → 必须堵
{
  const b = emptyBoard();
  put(b, 7, 3, 'white', 'zhe'); put(b, 7, 4, 'white', 'shui');
  put(b, 7, 5, 'white', 'beng'); put(b, 7, 6, 'white', 'de');
  put(b, 3, 3, 'black', 'zhe');
  const mv = api.haChooseMove(b, 'black', 'white');
  check('对方四连时必须堵住成五点', mv && mv.r === 7 && (mv.c === 2 || mv.c === 7), fmt(mv));
}

// 1.3 对方活三（两端空）→ 必须当场处理（堵端点 或 自己造冲四反击）
{
  const b = emptyBoard();
  put(b, 7, 5, 'white', 'zhe'); put(b, 7, 6, 'white', 'shui'); put(b, 7, 7, 'white', 'beng');
  put(b, 5, 5, 'black', 'zhe'); put(b, 4, 4, 'black', 'de');
  const mv = api.haChooseMove(b, 'black', 'white');
  const blocked = mv && mv.r === 7 && (mv.c === 4 || mv.c === 8);
  const counter = mv ? api.haEvalPoint(b, mv.r, mv.c, 'black', mv.ch) >= 200000 : false;
  check('对方活三时必须堵端点或造冲四反击', blocked || counter, fmt(mv) + (blocked ? ' [堵]' : counter ? ' [反击]' : ''));
}

// 1.4 空盘第一手 → 天元
{
  const b = emptyBoard();
  const mv = api.haChooseMove(b, 'black', 'white');
  check('空盘第一手落天元', mv && mv.r === 7 && mv.c === 7, fmt(mv));
}

/* ---------------- 提前拦截：对方只有两连时就要压 ---------------- */
console.log('\n=== 2. 提前拦截（对方只有 2 连） ===');
{
  // 白方在 7,6 / 7,7 两连（两端都空），黑方只有两颗远处的子
  const b = emptyBoard();
  put(b, 7, 6, 'white', 'zhe'); put(b, 7, 7, 'white', 'shui');
  put(b, 5, 5, 'black', 'beng'); put(b, 6, 8, 'black', 'de');

  // 落子前后，白方「最强一手」的变化
  const before = bestFor(b, 'white');
  const mv = api.haChooseMove(b, 'black', 'white');
  put(b, mv.r, mv.c, 'black', mv.ch);
  const after = bestFor(b, 'white');
  const dropped = before - after;

  console.log(`    白方最强一手：落子前 ${before.toFixed(0)} → 落子后 ${after.toFixed(0)}（压低 ${dropped.toFixed(0)}）`);
  const dist = Math.max(Math.abs(mv.r - 7), Math.abs(mv.c - 6.5));
  check('对方两连时 AI 动手压制（不是等三连）', dropped > 0, `落点 ${fmt(mv)}，距离 ${dist}`);
  check('压制落点贴着威胁线（2 格内）', dist <= 2, fmt(mv));
}

function bestFor(board, color) {
  const opp = color === 'white' ? 'black' : 'white';
  let best = 0;
  const cands = api.haCandidates(board);
  for (const p of cands) {
    const s = api.haBestAt(board, p.r, p.c, color).score;
    if (s > best) best = s;
  }
  return best;
}

/* ---------------- 性能 ---------------- */
console.log('\n=== 3. 性能基准（棋盘上 40 子） ===');
{
  const b = emptyBoard();
  const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  let placed = 0, r = 7, c = 7;
  // 随机撒 40 子（避开重复点）
  const rnd = mulberry32(20261107);
  while (placed < 40) {
    const rr = 2 + Math.floor(rnd() * 11), cc = 2 + Math.floor(rnd() * 11);
    if (!b[rr][cc]) { put(b, rr, cc, placed % 2 ? 'white' : 'black', CHARS[placed % 5]); placed++; }
  }
  const t0 = performance.now();
  const mv = api.haChooseMove(b, 'black', 'white');
  const t1 = performance.now();
  console.log(`    单步耗时 ${(t1 - t0).toFixed(1)} ms，落点 ${fmt(mv)}`);
  check('单步耗时 < 400ms（手机端留有余量）', (t1 - t0) < 400, `${(t1 - t0).toFixed(1)}ms`);
}

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/* ---------------- 对打：新困难 vs 旧困难 ---------------- */
console.log('\n=== 4. 对打：新「困难」 vs 旧「困难」（现在的「中等」） ===');
{
  const results = [];
  const opens = [[7, 7], [7, 8], [8, 7], [6, 6], [7, 6], [8, 8]];
  for (let g = 0; g < opens.length; g++) {
    const [r0, c0] = opens[g];
    const b = emptyBoard();
    // 黑白交替先手：偶局新引擎执黑
    const newIsBlack = g % 2 === 0;
    put(b, r0, c0, 'black', CHARS[g % 5]);
    let turn = 'white';
    let winner = null, moves = 1;
    const maxMoves = 180;
    while (moves < maxMoves && !winner) {
      const mover = turn;
      const isNew = (mover === 'black') === newIsBlack;
      const mv = isNew ? api.haChooseMove(b, mover, mover === 'black' ? 'white' : 'black')
        : oldChoose(b, mover, mover === 'black' ? 'white' : 'black');
      if (!mv) break;
      b[mv.r][mv.c] = mover + '_' + mv.ch;
      moves++;
      if (hasWin(b, mover)) winner = mover;
      turn = mover === 'black' ? 'white' : 'black';
    }
    const newSide = newIsBlack ? 'black' : 'white';
    results.push({ g, winner, newSide, moves });
    console.log(`    第 ${g + 1} 局：${winner === newSide ? '新引擎胜' : winner ? '旧引擎胜' : '和/超步'}（${moves} 手，新引擎执${newIsBlack ? '黑' : '白'}）`);
  }
  const newWins = results.filter(x => x.winner === x.newSide).length;
  const oldWins = results.filter(x => x.winner && x.winner !== x.newSide).length;
  console.log(`    合计：新 ${newWins} 胜 / 旧 ${oldWins} 胜 / 和 ${results.length - newWins - oldWins}`);
  check('新引擎胜率不低于旧引擎', newWins >= oldWins, `${newWins}:${oldWins}`);
}

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===\n`);
process.exit(fail ? 1 : 0);
