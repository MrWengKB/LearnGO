/**
 * LearnGO - EngineAdapter & Built-in Heuristic Go Engine (engine.js)
 * Architecture follows GDD Section 4:
 * - EngineAdapter: clean interface for plugging in KataGo WASM / WebGL or remote API later.
 * - HeuristicEngine: zero-latency JS engine that evaluates corners, enclosures, approaches,
 *   extensions, cuts/connections, atari/captures, and generates plain-Chinese coaching reasons.
 */

import { EMPTY, BLACK, WHITE, opponent, xyToCoord, getStarPoints } from './rules.js';

/**
 * Abstract adapter interface for pluggable Go engines (e.g., KataGo WASM / Remote API).
 */
export class EngineAdapter {
  constructor(name = 'BaseEngine') {
    this.name = name;
  }

  /**
   * Analyze board and return top recommended moves for `color`.
   * @returns {Promise<Array<{x, y, coord, score, type, label, reason}>>}
   */
  async getRecommendations(game, color = game.turn, limit = 3) {
    throw new Error('getRecommendations() must be implemented by subclass');
  }

  /**
   * Pick the AI opponent's next move.
   * @returns {Promise<{x, y, coord, pass, reason}>}
   */
  async pickMove(game, color = game.turn) {
    throw new Error('pickMove() must be implemented by subclass');
  }

  /**
   * Evaluate a user's candidate move before committing (for gentle blunder correction).
   */
  async evaluateMove(gameBefore, x, y, color) {
    throw new Error('evaluateMove() must be implemented by subclass');
  }
}

/**
 * Default zero-latency Heuristic Go Engine with beginner-friendly Chinese explanations.
 */
export class HeuristicEngine extends EngineAdapter {
  constructor() {
    super('LearnGO 启发式教学引擎');
  }

  async getRecommendations(game, color = game.turn, limit = 3) {
    const scored = this._scoreAllMoves(game, color);
    if (scored.length === 0) return [];

    // Filter out self-atari, own-territory-filling, and negative-value moves
    const useful = scored.filter(m => !m.flags.selfAtari && !m.flags.fillsOwnTerritory && m.score >= 0);
    if (useful.length === 0) {
      // No useful moves remain — signal end-of-game PASS!
      return [];
    }

    // Pick diverse top moves that are genuinely close in quality to the best move
    const picked = [];
    const best = useful[0];
    for (const cand of useful) {
      if (picked.length === 0) {
        picked.push(cand);
      } else {
        // Never recommend a secondary move that would trigger a blunder warning
        const gap = best.score - cand.score;
        if (gap > 16) break;
        if (best.flags.urgentTactical && !cand.flags.urgentTactical) continue;
        if (cand.flags.earlyFirstLine) continue;

        const tooClose = picked.some(p => Math.abs(p.x - cand.x) + Math.abs(p.y - cand.y) <= 1 && gap > 6);
        if (!tooClose) picked.push(cand);
      }
      if (picked.length >= limit) break;
    }

    return picked.map((c, idx) => ({
      x: c.x,
      y: c.y,
      coord: xyToCoord(c.x, c.y, game.size),
      score: Math.round(c.score),
      type: idx === 0 ? 'best' : 'good',
      badge: idx === 0 ? '优' : '佳',
      label: idx === 0 ? '最佳推荐' : '次选思路',
      category: c.category,
      reason: c.reason
    }));
  }

  async pickMove(game, color = game.turn) {
    const scored = this._scoreAllMoves(game, color);
    const useful = scored.filter(m => !m.flags.selfAtari && !m.flags.fillsOwnTerritory && m.score >= 0);
    if (useful.length === 0) {
      return { pass: true, coord: 'PASS', reason: '双方边界已收完，盘面没有更有价值的落点，白棋选择停一手。' };
    }

    // Slight variety among very close top moves so sparring feels natural
    const topScore = useful[0].score;
    const pool = useful.filter(m => m.score >= topScore - 4).slice(0, 3);
    const chosen = pool[Math.floor(Math.random() * pool.length)];

    return {
      x: chosen.x,
      y: chosen.y,
      coord: xyToCoord(chosen.x, chosen.y, game.size),
      pass: false,
      category: chosen.category,
      reason: chosen.reason
    };
  }

  async evaluateMove(gameBefore, x, y, color) {
    const check = gameBefore.checkMove(x, y, color);
    if (!check.legal) {
      return { legal: false, reason: check.reason };
    }

    const allScored = this._scoreAllMoves(gameBefore, color);
    const useful = allScored.filter(m => !m.flags.selfAtari && !m.flags.fillsOwnTerritory && m.score >= 0);
    const best = useful.length > 0 ? useful[0] : allScored[0];
    const userCand = allScored.find(m => m.x === x && m.y === y);

    if (!best || !userCand) {
      return { legal: true, isBlunder: false };
    }

    // Never contradict the top recommended move
    const gap = best.score - userCand.score;
    const isTopRec = useful.length > 0 && userCand.x === best.x && userCand.y === best.y;
    if (isTopRec) {
      return {
        legal: true,
        isBlunder: false,
        praise: `好棋！${xyToCoord(x, y, gameBefore.size)} ${userCand.reason}`
      };
    }

    const isSelfAtari = userCand.flags.selfAtari;
    const fillsOwn = userCand.flags.fillsOwnTerritory;
    const missedUrgent = best.flags.urgentTactical && !userCand.flags.urgentTactical && gap >= 22;
    const earlyFirstLine = userCand.flags.earlyFirstLine && gap >= 18;
    const bigDrop = useful.length > 0 && gap >= 28;

    const isBlunder = isSelfAtari || fillsOwn || missedUrgent || earlyFirstLine || bigDrop;

    if (!isBlunder) {
      return {
        legal: true,
        isBlunder: false,
        praise: gap <= 6
          ? `好棋！${xyToCoord(x, y, gameBefore.size)} ${userCand.reason}`
          : `不错的选择，${xyToCoord(x, y, gameBefore.size)} ${userCand.reason}`
      };
    }

    // Build friendly Chinese diagnosis
    let diagnosis = '';
    if (isSelfAtari) {
      diagnosis = `落子在 ${xyToCoord(x, y, gameBefore.size)} 后，自己的棋只剩 1 口气（自送打吃），对方马上就能提掉！`;
    } else if (fillsOwn) {
      diagnosis = `${xyToCoord(x, y, gameBefore.size)} 已经完全在自己的地盘内部，下在这里等于“自填己空”还会减少自己的气！如果外面已无大场，建议点击「停一手」结束对局。`;
    } else if (missedUrgent) {
      diagnosis = `当前局面有更紧急的战斗要点（例如 ${xyToCoord(best.x, best.y, gameBefore.size)}），如果脱先不管，局部可能会吃大亏。`;
    } else if (earlyFirstLine) {
      diagnosis = `开局阶段下在最边缘的“一路线”效率太低（俗称“死亡线”），通常先抢占角和边上的三、四路线更有价值。`;
    } else {
      diagnosis = `这步棋相比推荐点 ${xyToCoord(best.x, best.y, gameBefore.size)} 效率偏低，容易被对手抢先占领关键位置。`;
    }

    // Simulate a 3-4 move punishment/continuation sequence
    const sim = gameBefore.clone();
    sim.play(x, y, color);
    const punishmentSequence = [];
    for (let step = 1; step <= 4; step++) {
      const nextColor = sim.turn;
      const nextScored = this._scoreAllMoves(sim, nextColor);
      if (!nextScored.length || nextScored[0].score < -10) break;
      const m = nextScored[0];
      const res = sim.play(m.x, m.y, nextColor);
      if (!res.legal) break;
      punishmentSequence.push({
        x: m.x,
        y: m.y,
        coord: xyToCoord(m.x, m.y, sim.size),
        color: nextColor,
        step,
        note: step === 1
          ? `对手立刻抓住机会下在 ${xyToCoord(m.x, m.y, sim.size)}：${m.reason}`
          : `${nextColor === BLACK ? '黑' : '白'}应于 ${xyToCoord(m.x, m.y, sim.size)}`
      });
    }

    return {
      legal: true,
      isBlunder: true,
      diagnosis,
      bestMove: {
        x: best.x,
        y: best.y,
        coord: xyToCoord(best.x, best.y, gameBefore.size),
        reason: best.reason
      },
      punishmentSequence
    };
  }

  /**
   * Core heuristic move scorer.
   */
  _scoreAllMoves(game, color) {
    const size = game.size;
    const opp = opponent(color);
    const moveCount = game.moves.length;
    const isOpening = moveCount < (size === 9 ? 10 : size === 13 ? 18 : 26);
    const stars = getStarPoints(size);

    // Pre-scan all groups on the board for liberties & pure enclosed territories
    const groupCache = this._scanGroups(game);
    const ownTerritorySet = this._findPureOwnTerritory(game, color);
    const results = [];

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = game.idx(x, y);
        if (game.board[idx] !== EMPTY) continue;

        const check = game.checkMove(x, y, color);
        if (!check.legal) continue;

        let score = 0;
        let category = '大场';
        let reason = '向空旷区域发展，平衡全局势力。';
        let bestFeatureScore = -999;
        const flags = {
          selfAtari: false,
          fillsOwnTerritory: false,
          urgentTactical: false,
          earlyFirstLine: false
        };

        const setReason = (featScore, cat, text) => {
          if (featScore > bestFeatureScore) {
            bestFeatureScore = featScore;
            category = cat;
            reason = text;
          }
        };

        const edgeDist = Math.min(x, y, size - 1 - x, size - 1 - y);
        const cornerDist = Math.min(
          Math.hypot(x, y),
          Math.hypot(size - 1 - x, y),
          Math.hypot(x, size - 1 - y),
          Math.hypot(size - 1 - x, size - 1 - y)
        );

        // 1. Capturing enemy stones
        if (check.capturedIndices.length > 0) {
          const capBonus = 58 + check.capturedIndices.length * 18;
          score += capBonus;
          flags.urgentTactical = true;
          setReason(capBonus, '提子', `果断提吃对方 ${check.capturedIndices.length} 颗棋子，既稳固自身又收获实地！`);
        }

        // 2. Saving own group in Atari (1 liberty) or reinforcing threatened 2-liberty group
        const nbs = game.neighbors(idx);
        let savedStones = 0;
        let reinforcedStones = 0;
        let putEnemyInAtari = 0;
        let friendlyNeighbors = 0;
        let enemyNeighbors = 0;
        const seenFriendlyGroups = new Set();

        for (const nb of nbs) {
          const nbColor = game.board[nb];
          if (nbColor === color) {
            friendlyNeighbors++;
            const g = groupCache.get(nb);
            if (g && !seenFriendlyGroups.has(g)) {
              seenFriendlyGroups.add(g);
              if (g.liberties.size === 1 && check.libertiesAfter >= 2) {
                savedStones += g.stones.length;
              } else if (g.liberties.size === 2 && check.libertiesAfter >= 3) {
                reinforcedStones += g.stones.length;
              }
            }
          } else if (nbColor === opp) {
            enemyNeighbors++;
            const g = groupCache.get(nb);
            if (g && g.liberties.size === 2) {
              putEnemyInAtari += g.stones.length;
            }
          }
        }

        if (savedStones > 0) {
          const saveBonus = 54 + savedStones * 14;
          score += saveBonus;
          flags.urgentTactical = true;
          setReason(saveBonus, '救子', `及时长气救出处于打吃状态的 ${savedStones} 颗己方棋子，避免被提吃。`);
        } else if (reinforcedStones >= 2) {
          const reinforceBonus = 28 + Math.min(20, reinforcedStones * 4);
          score += reinforceBonus;
          flags.urgentTactical = true;
          setReason(reinforceBonus, '长气护形', `己方 ${reinforcedStones} 颗棋子只剩两口气，先长气加固，防止被对手叫吃包围！`);
        }

        if (putEnemyInAtari > 0 && check.libertiesAfter >= 2) {
          const atariBonus = 26 + putEnemyInAtari * 8;
          score += atariBonus;
          if (putEnemyInAtari >= 2) flags.urgentTactical = true;
          setReason(atariBonus, '打吃', '叫吃对方棋子，迫使对手被动应手，主动权握在自己手里。');
        }

        // 3. Self-atari penalty (unless capturing)
        if (check.capturedIndices.length === 0 && check.libertiesAfter === 1) {
          score -= 68;
          flags.selfAtari = true;
        }

        // 4. Do not fill own true eye OR pure enclosed own territory!
        if (this._isOwnEye(game, x, y, color)) {
          score -= 80;
          flags.fillsOwnTerritory = true;
        } else if (ownTerritorySet.has(idx) && check.capturedIndices.length === 0 && savedStones === 0) {
          score -= 65;
          flags.fillsOwnTerritory = true;
        }

        // 5. Opening: Golden Corners (占角 / 守角 / 挂角)
        const isStar = stars.some(s => s.x === x && s.y === y);
        const cornerRadius = size === 9 ? 2 : 3;
        const nearbyCounts = this._countNearbyStones(game, x, y, cornerRadius, color);

        if (isOpening) {
          // Empty corner occupation
          const isCornerLine = (x === 2 || x === 3 || x === size - 3 || x === size - 4) &&
                               (y === 2 || y === 3 || y === size - 3 || y === size - 4);
          if (isCornerLine && nearbyCounts.total === 0) {
            const cornerBonus = isStar ? 38 : 34;
            score += cornerBonus;
            setReason(cornerBonus, '占角', '“金角银边草肚皮”：先占领空角，用最少的子围出最稳固的角地。');
          } else if (size === 9 && x === 4 && y === 4 && nearbyCounts.total === 0) {
            score += 34;
            setReason(34, '占天元', '9×9 棋盘空间紧凑，占领天元可以同时辐射四个角和四条边。');
          }

          // Corner enclosure (守角) or Approach (挂角)
          if (edgeDist >= 1 && edgeDist <= 3 && cornerDist <= (size === 9 ? 4.5 : 6.5)) {
            if (nearbyCounts.own === 1 && nearbyCounts.opp === 0 && this._isKnightOrJumpFrom(game, x, y, color)) {
              score += 29;
              setReason(29, '守角', '小飞/跳守角，把角落实地稳稳圈住，同时向边路伸展。');
            } else if (nearbyCounts.opp === 1 && nearbyCounts.own === 0 && this._isKnightOrJumpFrom(game, x, y, opp)) {
              score += 27;
              setReason(27, '挂角', '主动挂角限制对手角部发展，同时借机在边路展开阵形。');
            }
          }
        }

        // 6. Side extension & connecting scattered stones (拆边与大场连接)
        const goodLine = size === 9 ? (edgeDist === 2 || edgeDist === 3) : (edgeDist === 2 || edgeDist === 3);
        if (goodLine && nearbyCounts.own >= 1 && nearbyCounts.own <= 3) {
          const connectsTwo = this._bridgesFriendlyStones(game, x, y, color);
          if (connectsTwo) {
            score += 26;
            setReason(26, '拆边联络', '把两处孤立的棋子连成一整片边路阵地，让零散的棋子产生合力！');
          } else if (nearbyCounts.opp === 0 && this._isExtensionFrom(game, x, y, color)) {
            score += 20;
            setReason(20, '拆边扩张', '沿三、四路线拆边，兼顾边路实地与向中腹发展的潜力。');
          }
        }

        // 7. Protecting cut / cutting opponent (补断与分断)
        const cutInfo = this._checkCutPattern(game, x, y, color);
        if (cutInfo.protectsOwnCut) {
          score += 25;
          setReason(25, '补断', '及时补住己方断点，防止被对手切断后两块棋陷入被动。');
        }
        if (cutInfo.cutsEnemy) {
          score += 22;
          setReason(22, '分断', '切断对方联络，把对手分成两块孤棋分别进攻。');
        }

        // 8. Contact fighting & shape bonus (avoid empty triangles, reward tiger's mouth / hane)
        if (enemyNeighbors > 0 && friendlyNeighbors > 0 && check.libertiesAfter >= 2) {
          score += 14;
          setReason(14, '急所攻防', '在双方接触点抢占先机，既加固己方棋形又压迫对手。');
        } else if (enemyNeighbors === 1 && friendlyNeighbors === 0 && check.libertiesAfter >= 3 && !isOpening) {
          score += 11;
          setReason(11, '压迫对手', '贴近对手薄弱处施压，限制对方扩张空间。');
        }

        // 9. Line-height preference (3rd/4th line good, 1st line bad early)
        if (edgeDist === 0) {
          if (check.capturedIndices.length === 0 && savedStones === 0 && enemyNeighbors === 0) {
            score -= isOpening ? 28 : 16;
            if (isOpening) flags.earlyFirstLine = true;
          }
        } else if (edgeDist === 1 && isOpening && enemyNeighbors === 0) {
          score -= 10;
        } else if (edgeDist === 2 || edgeDist === 3) {
          score += 6;
        }

        // 10. Open space bonus (reward claiming empty territory rather than clumping)
        const localEmpty = this._countLocalEmpty(game, x, y, 2);
        if (nearbyCounts.total === 0) {
          score += localEmpty * 0.7;
        } else if (friendlyNeighbors >= 3 && enemyNeighbors === 0) {
          score -= 12; // Overconcentrated (凝形)
        }

        results.push({ x, y, score, category, reason, flags });
      }
    }

    results.sort((a, b) => b.score - a.score);
    return results;
  }

  _scanGroups(game) {
    const map = new Map();
    const n = game.size * game.size;
    for (let i = 0; i < n; i++) {
      if (game.board[i] === EMPTY || map.has(i)) continue;
      const g = game.getGroup(i);
      for (const s of g.stones) {
        map.set(s, g);
      }
    }
    return map;
  }

  _isOwnEye(game, x, y, color) {
    const idx = game.idx(x, y);
    const nbs = game.neighbors(idx);
    if (!nbs.every(nb => game.board[nb] === color)) return false;

    // Check diagonals
    let friendlyDiag = 0;
    let totalDiag = 0;
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (game.inBounds(nx, ny)) {
        totalDiag++;
        if (game.get(nx, ny) === color) friendlyDiag++;
      }
    }
    return totalDiag === 4 ? friendlyDiag >= 3 : friendlyDiag === totalDiag;
  }

  /**
   * Flood-fill empty regions: any small/medium empty region whose border touches
   * ONLY `color` stones (zero opponent stones) is pure enclosed territory —
   * filling inside it reduces our own score and liberties!
   */
  _findPureOwnTerritory(game, color) {
    const opp = opponent(color);
    const n = game.size * game.size;
    const visited = new Uint8Array(n);
    const pureOwn = new Set();
    const maxRegionSize = Math.floor(n * 0.45); // Don't treat an almost-empty opening board as enclosed

    for (let i = 0; i < n; i++) {
      if (game.board[i] !== EMPTY || visited[i]) continue;
      const region = [];
      const stack = [i];
      visited[i] = 1;
      let touchesOwn = false;
      let touchesOpp = false;

      while (stack.length > 0) {
        const cur = stack.pop();
        region.push(cur);
        for (const nb of game.neighbors(cur)) {
          const c = game.board[nb];
          if (c === EMPTY && !visited[nb]) {
            visited[nb] = 1;
            stack.push(nb);
          } else if (c === color) {
            touchesOwn = true;
          } else if (c === opp) {
            touchesOpp = true;
          }
        }
      }

      if (touchesOwn && !touchesOpp && region.length <= maxRegionSize) {
        for (const pt of region) pureOwn.add(pt);
      }
    }
    return pureOwn;
  }

  _countNearbyStones(game, x, y, radius, color = game.turn) {
    let own = 0;
    let opp = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (!game.inBounds(nx, ny)) continue;
        const c = game.get(nx, ny);
        if (c === color) own++;
        else if (c !== EMPTY) opp++;
      }
    }
    return { own, opp, total: own + opp };
  }

  _countLocalEmpty(game, x, y, radius) {
    let count = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (game.inBounds(nx, ny) && game.get(nx, ny) === EMPTY) count++;
      }
    }
    return count;
  }

  _isKnightOrJumpFrom(game, x, y, targetColor) {
    const offsets = [
      [1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1],
      [0, 2], [2, 0], [0, -2], [-2, 0]
    ];
    return offsets.some(([dx, dy]) => game.inBounds(x + dx, y + dy) && game.get(x + dx, y + dy) === targetColor);
  }

  _isExtensionFrom(game, x, y, targetColor) {
    const offsets = [
      [0, 2], [2, 0], [0, -2], [-2, 0],
      [0, 3], [3, 0], [0, -3], [-3, 0]
    ];
    return offsets.some(([dx, dy]) => game.inBounds(x + dx, y + dy) && game.get(x + dx, y + dy) === targetColor);
  }

  _bridgesFriendlyStones(game, x, y, color) {
    // Check if there are friendly stones on opposite sides along row or column within 2-4 spaces
    let left = false, right = false, up = false, down = false;
    for (let d = 2; d <= 4; d++) {
      if (game.inBounds(x - d, y) && game.get(x - d, y) === color) left = true;
      if (game.inBounds(x + d, y) && game.get(x + d, y) === color) right = true;
      if (game.inBounds(x, y - d) && game.get(x, y - d) === color) up = true;
      if (game.inBounds(x, y + d) && game.get(x, y + d) === color) down = true;
    }
    return (left && right) || (up && down);
  }

  _checkCutPattern(game, x, y, color) {
    const opp = opponent(color);
    let protectsOwnCut = false;
    let cutsEnemy = false;

    // Cross-cut / bamboo-joint / diagonal cut detection
    const pairs = [
      [[0, -1], [0, 1], [-1, 0], [1, 0]],
      [[-1, 0], [1, 0], [0, -1], [0, 1]]
    ];
    for (const [a, b, c, d] of pairs) {
      const ca = game.get(x + a[0], y + a[1]);
      const cb = game.get(x + b[0], y + b[1]);
      const cc = game.get(x + c[0], y + c[1]);
      const cd = game.get(x + d[0], y + d[1]);
      if (ca === color && cb === color && (cc === opp || cd === opp)) {
        protectsOwnCut = true;
      }
      if (ca === opp && cb === opp && (cc === color || cd === color)) {
        cutsEnemy = true;
      }
    }
    return { protectsOwnCut, cutsEnemy };
  }
}
