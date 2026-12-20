/**
 * LearnGO - Go Rules Core (rules.js)
 * Complete Go rules: stone placement, liberties, captures, Ko, suicide prevention,
 * coordinate conversion, territory/influence estimation, and state history.
 */

export const EMPTY = 0;
export const BLACK = 1;
export const WHITE = 2;

const COL_LABELS = 'ABCDEFGHJKLMNOPQRST'; // Skips 'I'

export function opponent(color) {
  return color === BLACK ? WHITE : BLACK;
}

export function colorName(color) {
  return color === BLACK ? '黑棋' : '白棋';
}

export function colorCode(color) {
  return color === BLACK ? 'B' : 'W';
}

export function parseColor(code) {
  if (code === BLACK || code === 'B' || code === 'b') return BLACK;
  if (code === WHITE || code === 'W' || code === 'w') return WHITE;
  return EMPTY;
}

/**
 * Convert algebraic coordinate (e.g. "C3", "Q16") to { x, y } where (0,0) is top-left.
 */
export function coordToXY(coord, size) {
  if (!coord || typeof coord !== 'string') return null;
  const trimmed = coord.trim().toUpperCase();
  if (trimmed === 'PASS') return { pass: true };
  const colChar = trimmed[0];
  const rowNum = parseInt(trimmed.slice(1), 10);
  const x = COL_LABELS.indexOf(colChar);
  if (x < 0 || x >= size || isNaN(rowNum) || rowNum < 1 || rowNum > size) {
    return null;
  }
  const y = size - rowNum;
  return { x, y };
}

/**
 * Convert { x, y } (0-indexed from top-left) to algebraic coordinate (e.g. "C3").
 */
export function xyToCoord(x, y, size) {
  if (x < 0 || x >= size || y < 0 || y >= size) return '';
  return `${COL_LABELS[x]}${size - y}`;
}

/**
 * Convert SGF coordinate (e.g. "cc") to { x, y }.
 */
export function sgfToXY(sgfCoord, size) {
  if (!sgfCoord || sgfCoord.length < 2) return { pass: true };
  const x = sgfCoord.charCodeAt(0) - 97;
  const y = sgfCoord.charCodeAt(1) - 97;
  if (x < 0 || x >= size || y < 0 || y >= size) return { pass: true };
  return { x, y };
}

/**
 * Convert { x, y } to SGF coordinate (e.g. "cc").
 */
export function xyToSgf(x, y) {
  return String.fromCharCode(97 + x) + String.fromCharCode(97 + y);
}

/**
 * Get star points (hoshi) for standard board sizes.
 */
export function getStarPoints(size) {
  if (size === 9) {
    return [
      { x: 2, y: 2 }, { x: 6, y: 2 },
      { x: 4, y: 4 },
      { x: 2, y: 6 }, { x: 6, y: 6 }
    ];
  }
  if (size === 13) {
    return [
      { x: 3, y: 3 }, { x: 9, y: 3 },
      { x: 6, y: 6 },
      { x: 3, y: 9 }, { x: 9, y: 9 }
    ];
  }
  if (size === 19) {
    const pts = [];
    for (const y of [3, 9, 15]) {
      for (const x of [3, 9, 15]) {
        pts.push({ x, y });
      }
    }
    return pts;
  }
  return [];
}

export class GoGame {
  constructor(size = 9) {
    this.size = size;
    this.reset(size);
  }

  reset(size = this.size) {
    this.size = size;
    this.board = new Uint8Array(size * size);
    this.turn = BLACK;
    this.koPoint = -1; // Board index forbidden by simple Ko rule
    this.captures = { [BLACK]: 0, [WHITE]: 0 };
    this.moves = []; // { x, y, color, pass, capturedIndices, moveNumber, prevKo }
    this.consecutivePasses = 0;
    this.moveNumberGrid = new Int16Array(size * size); // Stores move number on each intersection
  }

  clone() {
    const copy = new GoGame(this.size);
    copy.board = new Uint8Array(this.board);
    copy.turn = this.turn;
    copy.koPoint = this.koPoint;
    copy.captures = { [BLACK]: this.captures[BLACK], [WHITE]: this.captures[WHITE] };
    copy.moves = this.moves.map(m => ({ ...m, capturedIndices: [...m.capturedIndices] }));
    copy.consecutivePasses = this.consecutivePasses;
    copy.moveNumberGrid = new Int16Array(this.moveNumberGrid);
    return copy;
  }

  idx(x, y) {
    return y * this.size + x;
  }

  xy(index) {
    return { x: index % this.size, y: Math.floor(index / this.size) };
  }

  inBounds(x, y) {
    return x >= 0 && x < this.size && y >= 0 && y < this.size;
  }

  get(x, y) {
    if (!this.inBounds(x, y)) return -1;
    return this.board[this.idx(x, y)];
  }

  neighbors(index) {
    const x = index % this.size;
    const y = Math.floor(index / this.size);
    const res = [];
    if (x > 0) res.push(index - 1);
    if (x < this.size - 1) res.push(index + 1);
    if (y > 0) res.push(index - this.size);
    if (y < this.size - 1) res.push(index + this.size);
    return res;
  }

  /**
   * Find the connected group and its liberties starting at `index`.
   */
  getGroup(index, board = this.board) {
    const color = board[index];
    if (color === EMPTY) return { stones: [], liberties: new Set(), color: EMPTY };

    const visited = new Set([index]);
    const stones = [index];
    const liberties = new Set();
    const stack = [index];

    while (stack.length > 0) {
      const cur = stack.pop();
      for (const nb of this.neighbors(cur)) {
        const nbColor = board[nb];
        if (nbColor === EMPTY) {
          liberties.add(nb);
        } else if (nbColor === color && !visited.has(nb)) {
          visited.add(nb);
          stones.push(nb);
          stack.push(nb);
        }
      }
    }
    return { stones, liberties, color };
  }

  /**
   * Check whether placing `color` at (x, y) is legal.
   * Returns { legal, reason, capturedIndices, nextKo }
   */
  checkMove(x, y, color = this.turn) {
    if (!this.inBounds(x, y)) {
      return { legal: false, reason: '落点超出棋盘范围。' };
    }
    const index = this.idx(x, y);
    if (this.board[index] !== EMPTY) {
      return { legal: false, reason: '此处已有棋子。' };
    }
    if (index === this.koPoint) {
      return { legal: false, reason: '打劫禁着点：需先在别处寻劫，不能立刻提回。' };
    }

    // Simulate on a temporary board
    const testBoard = new Uint8Array(this.board);
    testBoard[index] = color;
    const opp = opponent(color);
    const capturedIndices = [];

    for (const nb of this.neighbors(index)) {
      if (testBoard[nb] === opp) {
        const grp = this.getGroup(nb, testBoard);
        if (grp.liberties.size === 0) {
          for (const s of grp.stones) {
            testBoard[s] = EMPTY;
            capturedIndices.push(s);
          }
        }
      }
    }

    const ownGroup = this.getGroup(index, testBoard);
    if (ownGroup.liberties.size === 0) {
      return { legal: false, reason: '禁着点（自杀手）：落子后自己没有气且无法提吃对方。' };
    }

    // Simple Ko check: captured exactly 1 stone, and own group has 1 stone and 1 liberty
    let nextKo = -1;
    if (capturedIndices.length === 1 && ownGroup.stones.length === 1 && ownGroup.liberties.size === 1) {
      nextKo = capturedIndices[0];
    }

    return { legal: true, capturedIndices, nextKo, libertiesAfter: ownGroup.liberties.size };
  }

  /**
   * Play a stone at (x, y).
   */
  play(x, y, color = this.turn) {
    const check = this.checkMove(x, y, color);
    if (!check.legal) return check;

    const index = this.idx(x, y);
    const prevKo = this.koPoint;

    this.board[index] = color;
    for (const capIdx of check.capturedIndices) {
      this.board[capIdx] = EMPTY;
      this.moveNumberGrid[capIdx] = 0;
    }

    this.captures[color] += check.capturedIndices.length;
    this.koPoint = check.nextKo;
    this.consecutivePasses = 0;

    const moveNumber = this.moves.length + 1;
    this.moveNumberGrid[index] = moveNumber;
    this.moves.push({
      x,
      y,
      index,
      coord: xyToCoord(x, y, this.size),
      color,
      pass: false,
      capturedIndices: check.capturedIndices,
      moveNumber,
      prevKo
    });

    this.turn = opponent(color);
    return { legal: true, move: this.moves[this.moves.length - 1], captured: check.capturedIndices.length };
  }

  /**
   * Play using algebraic coordinate string (e.g. "C3" or "PASS").
   */
  playCoord(coord, color = this.turn) {
    const pt = coordToXY(coord, this.size);
    if (!pt) return { legal: false, reason: `无效坐标：${coord}` };
    if (pt.pass) return this.pass(color);
    return this.play(pt.x, pt.y, color);
  }

  /**
   * Pass the current turn.
   */
  pass(color = this.turn) {
    const prevKo = this.koPoint;
    this.koPoint = -1;
    this.consecutivePasses += 1;
    const moveNumber = this.moves.length + 1;
    const move = {
      x: -1,
      y: -1,
      index: -1,
      coord: 'PASS',
      color,
      pass: true,
      capturedIndices: [],
      moveNumber,
      prevKo
    };
    this.moves.push(move);
    this.turn = opponent(color);
    return { legal: true, move, captured: 0 };
  }

  /**
   * Load a pre-set board position (used by tactical & life-and-death lessons).
   * @param {{ B?: string[], W?: string[] }} setup
   * @param {number} turnColor
   */
  loadPosition(setup, turnColor = BLACK) {
    this.reset(this.size);
    if (setup && Array.isArray(setup.B)) {
      for (const coord of setup.B) {
        const pt = coordToXY(coord, this.size);
        if (pt && !pt.pass) this.board[this.idx(pt.x, pt.y)] = BLACK;
      }
    }
    if (setup && Array.isArray(setup.W)) {
      for (const coord of setup.W) {
        const pt = coordToXY(coord, this.size);
        if (pt && !pt.pass) this.board[this.idx(pt.x, pt.y)] = WHITE;
      }
    }
    this.turn = turnColor;
  }

  /**
   * Undo the last move (replays cleanly to preserve moveNumberGrid).
   */
  undo() {
    if (this.moves.length === 0) return null;
    const removed = this.moves.pop();
    const savedMoves = this.moves.map(m => ({ ...m }));
    this.reset(this.size);
    for (const m of savedMoves) {
      if (m.pass) {
        this.pass(m.color);
      } else {
        this.play(m.x, m.y, m.color);
      }
    }
    return removed;
  }

  getLastMove() {
    if (this.moves.length === 0) return null;
    return this.moves[this.moves.length - 1];
  }

  /**
   * Compute a smooth influence / territory map using iterative radiation.
   * Returns Float32Array of length size*size in [-1, 1] (+ = Black, - = White).
   */
  computeInfluence() {
    const n = this.size * this.size;
    let grid = new Float32Array(n);

    // Seed stones
    for (let i = 0; i < n; i++) {
      if (this.board[i] === BLACK) grid[i] = 1.0;
      else if (this.board[i] === WHITE) grid[i] = -1.0;
    }

    // Diffuse 6 iterations for smooth territory/moyo visualization
    const iterations = this.size === 9 ? 5 : this.size === 13 ? 6 : 7;
    for (let iter = 0; iter < iterations; iter++) {
      const next = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        if (this.board[i] === BLACK) {
          next[i] = 1.0;
          continue;
        }
        if (this.board[i] === WHITE) {
          next[i] = -1.0;
          continue;
        }
        const nbs = this.neighbors(i);
        let sum = grid[i] * 0.35;
        let weight = 0.35;
        for (const nb of nbs) {
          sum += grid[nb] * 0.65 / nbs.length;
          weight += 0.65 / nbs.length;
        }
        // Slight decay so distant open center stays neutral
        next[i] = (sum / weight) * 0.92;
      }
      grid = next;
    }
    return grid;
  }

  /**
   * Find friendly connection pairs (1-space jump, knight's move, 2-space extension)
   * to visualize "how scattered stones connect into a wall/side".
   */
  findConnectionLines() {
    const lines = [];
    const seen = new Set();
    const s = this.size;

    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const c = this.get(x, y);
        if (c === EMPTY) continue;
        // Check nearby friendly stones within Chebyshev distance 3
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (!this.inBounds(nx, ny)) continue;
            if (this.get(nx, ny) !== c) continue;

            const distSq = dx * dx + dy * dy;
            // Solid/diagonal (1..2), 1-space jump (4), knight's move (5), 2-space extension (9), large knight (10)
            if (distSq < 2 || distSq > 10) continue;
            if (distSq === 8) continue; // elephant jump is thin

            const a = this.idx(x, y);
            const b = this.idx(nx, ny);
            const key = a < b ? `${a}-${b}` : `${b}-${a}`;
            if (seen.has(key)) continue;

            // Ensure no enemy stone sits directly on the midpoint
            const mx = Math.round((x + nx) / 2);
            const my = Math.round((y + ny) / 2);
            if (this.get(mx, my) === opponent(c)) continue;

            seen.add(key);
            lines.push({ x1: x, y1: y, x2: nx, y2: ny, color: c, strong: distSq <= 5 });
          }
        }
      }
    }
    return lines;
  }

  /**
   * Estimate Chinese-style area score (stones + influenced empty intersections).
   */
  estimateScore(komi = null) {
    const effectiveKomi = komi !== null ? komi : (this.size === 9 ? 5.5 : 6.5);
    const inf = this.computeInfluence();
    let blackArea = 0;
    let whiteArea = 0;
    let contested = 0;

    for (let i = 0; i < inf.length; i++) {
      if (this.board[i] === BLACK) {
        blackArea += 1;
      } else if (this.board[i] === WHITE) {
        whiteArea += 1;
      } else if (inf[i] > 0.22) {
        blackArea += 1;
      } else if (inf[i] < -0.22) {
        whiteArea += 1;
      } else {
        contested += 1;
      }
    }

    const whiteTotal = whiteArea + effectiveKomi;
    const diff = blackArea - whiteTotal;
    return {
      blackArea,
      whiteArea,
      komi: effectiveKomi,
      whiteTotal,
      contested,
      diff,
      leader: diff >= 0 ? BLACK : WHITE,
      margin: Math.abs(diff)
    };
  }
}
