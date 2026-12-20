/**
 * LearnGO - Coach Controller (coach.js)
 * Manages:
 * 1. Mode 1 (分阶段闯关引导): 4-stage curriculum playback, Stage 1 focus-zone masking,
 *    Stage 2 3-candidate comparison (正手 / 俗手 / 恶手) + auto 3-5 move demo,
 *    Stage 3 influence & connection visualization, Stage 4 urgent vs big transition.
 * 2. Variation animation playback (on-board numbered preview stones with narration).
 */

import { BLACK, WHITE, coordToXY, parseColor, xyToCoord } from './rules.js';

export class GuidedCoach {
  constructor(game, boardView, callbacks = {}) {
    this.game = game;
    this.boardView = boardView;
    this.onStateChange = callbacks.onStateChange || (() => {});
    this.onPlaySound = callbacks.onPlaySound || (() => {});

    this.lesson = null;
    this.stepIndex = 0;
    this.stageIndex = 0;
    this.demoTimer = null;
    this.isAnimatingDemo = false;
    this.pendingFeedback = null; // { type: 'mistake'|'vulgar'|'success', title, body, canUndo, variation }
  }

  loadLesson(lessonData, startStage = 0) {
    this.stopDemo();
    this.lesson = lessonData;
    this.pendingFeedback = null;
    this.stepIndex = 0;

    let targetIdx = 0;
    if (startStage > 0) {
      const found = this.lesson.steps.findIndex(s => s.stage === startStage + 1);
      if (found >= 0) targetIdx = found;
    }

    this._syncBoardToStep(targetIdx);
    this._applyCurrentStepVisuals();
    this._emit();
  }

  /**
   * Reconstruct the exact board state for `targetIdx`, respecting any per-step `setup`.
   */
  _syncBoardToStep(targetIdx) {
    this.stepIndex = targetIdx;
    const steps = this.lesson.steps;
    if (targetIdx >= steps.length) {
      // Completed state: replay from last setup (or start) through all steps
      let startIdx = 0;
      for (let i = steps.length - 1; i >= 0; i--) {
        if (steps[i].setup) { startIdx = i; break; }
      }
      this.game.reset(this.lesson.boardSize);
      for (let i = startIdx; i < steps.length; i++) {
        const st = steps[i];
        if (st.setup) this.game.loadPosition(st.setup, parseColor(st.player));
        this.game.playCoord(st.recommended[0].coord, parseColor(st.player));
        if (st.aiReply) {
          this.game.playCoord(st.aiReply.coord, parseColor(st.aiReply.player || 'W'));
        }
      }
      return;
    }

    // Find the nearest step <= targetIdx that defines a fresh `setup`
    let startIdx = 0;
    for (let i = targetIdx; i >= 0; i--) {
      if (steps[i].setup) { startIdx = i; break; }
    }

    this.game.reset(this.lesson.boardSize);
    for (let i = startIdx; i < targetIdx; i++) {
      const st = steps[i];
      if (st.setup) this.game.loadPosition(st.setup, parseColor(st.player));
      this.game.playCoord(st.recommended[0].coord, parseColor(st.player));
      if (st.aiReply) {
        this.game.playCoord(st.aiReply.coord, parseColor(st.aiReply.player || 'W'));
      }
    }

    const cur = steps[targetIdx];
    if (cur.setup) {
      this.game.loadPosition(cur.setup, parseColor(cur.player));
    }
  }

  getCurrentStep() {
    if (!this.lesson || this.stepIndex >= this.lesson.steps.length) return null;
    return this.lesson.steps[this.stepIndex];
  }

  isCompleted() {
    return this.lesson && this.stepIndex >= this.lesson.steps.length;
  }

  /**
   * Handle user clicking an intersection on the board in Guided Mode.
   */
  handleUserClick(x, y) {
    if (!this.lesson || this.isCompleted() || this.isAnimatingDemo) return;
    const step = this.getCurrentStep();
    if (!step) return;

    // Enforce Stage 1 focus zone mask if active
    const maskFn = this._buildFocusMask(step);
    if (maskFn && !maskFn(x, y)) {
      this.pendingFeedback = {
        type: 'info',
        title: '先专注看高亮的角部区域',
        body: '阶段 1 我们先练习“金角”，灰暗区域暂时屏蔽。请点击高亮区域内的推荐点！',
        canUndo: false
      };
      this._emit();
      return;
    }

    const coord = xyToCoord(x, y, this.game.size);
    const check = this.game.checkMove(x, y, parseColor(step.player));
    if (!check.legal) {
      this.pendingFeedback = {
        type: 'info',
        title: '无法落子',
        body: check.reason,
        canUndo: false
      };
      this._emit();
      return;
    }

    // Check if user clicked a recommended move
    const recMatch = (step.recommended || []).find(r => r.coord.toUpperCase() === coord);
    // Check if user clicked a curated mistake / vulgar move
    const mistakeMatch = (step.commonMistakes || []).find(m => m.coord.toUpperCase() === coord);

    // Stage 2 comparison mode or mistake with variation
    if (mistakeMatch) {
      this.pendingFeedback = {
        type: mistakeMatch.quality === 'vulgar' ? 'vulgar' : 'mistake',
        title: mistakeMatch.quality === 'vulgar' ? `常见俗手（${coord}）` : `明显恶手（${coord}）`,
        body: mistakeMatch.reason,
        coord,
        canUndo: false,
        hasVariation: !!(mistakeMatch.variation && mistakeMatch.variation.length > 0),
        variation: mistakeMatch.variation || []
      };
      if (mistakeMatch.variation && mistakeMatch.variation.length > 0) {
        this.playVariationDemo(mistakeMatch.variation, mistakeMatch.variationSummary || mistakeMatch.reason);
      }
      this._emit();
      return;
    }

    if (recMatch) {
      // Good move! Play it on the real board
      this.stopDemo();
      this.game.play(x, y, parseColor(step.player));
      this.onPlaySound('stone');

      const praise = {
        type: 'success',
        title: `${recMatch.label || '好棋'}（${coord}）`,
        body: recMatch.reason,
        canUndo: false,
        hasVariation: !!(recMatch.variation && recMatch.variation.length > 0),
        variation: recMatch.variation || []
      };

      // If AI has a scripted reply, play it after a brief beat
      if (step.aiReply) {
        this.pendingFeedback = {
          ...praise,
          aiReplyPending: true
        };
        this._emit();

        this.isAnimatingDemo = true;
        this.demoTimer = setTimeout(() => {
          this.isAnimatingDemo = false;
          const replyColor = parseColor(step.aiReply.player || 'W');
          this.game.playCoord(step.aiReply.coord, replyColor);
          this.onPlaySound('stone');
          this.stepIndex++;
          const nextStep = this.getCurrentStep();
          if (nextStep && nextStep.setup) {
            // Brief pause so learner sees the move/capture before loading next puzzle
            this.boardView.render();
            this.pendingFeedback = {
              type: 'ai-reply',
              title: `教练白棋应于 ${step.aiReply.coord}`,
              body: step.aiReply.reason,
              prevPraise: `${coord}：${recMatch.reason}`
            };
            this._emit();
            this.isAnimatingDemo = true;
            this.demoTimer = setTimeout(() => {
              this.isAnimatingDemo = false;
              this.game.loadPosition(nextStep.setup, parseColor(nextStep.player));
              this._applyCurrentStepVisuals();
              this._emit();
            }, 950);
          } else {
            this.pendingFeedback = {
              type: 'ai-reply',
              title: `教练白棋应于 ${step.aiReply.coord}`,
              body: step.aiReply.reason,
              prevPraise: `${coord}：${recMatch.reason}`
            };
            this._applyCurrentStepVisuals();
            this._emit();
          }
        }, 480);
      } else {
        const nextIdx = this.stepIndex + 1;
        const nextStep = this.lesson.steps[nextIdx];
        if (nextStep && nextStep.setup) {
          // Pause briefly so learner enjoys seeing the capture/tactical result before switching to next puzzle!
          this.boardView.setOverlays({ recommendations: [], demoMoves: [], weakPoints: [] });
          this.boardView.render();
          this.pendingFeedback = praise;
          this._emit();
          this.isAnimatingDemo = true;
          this.demoTimer = setTimeout(() => {
            this.isAnimatingDemo = false;
            this.stepIndex = nextIdx;
            this.game.loadPosition(nextStep.setup, parseColor(nextStep.player));
            this._applyCurrentStepVisuals();
            this._emit();
          }, 1100);
        } else {
          this.stepIndex = nextIdx;
          this.pendingFeedback = praise;
          this._applyCurrentStepVisuals();
          this._emit();
        }
      }
      return;
    }

    // User clicked an unscripted legal point outside recommendations
    this.pendingFeedback = {
      type: 'mistake',
      title: `这一手（${coord}）偏离了本步重点`,
      body: `当前建议优先考虑绿色标注的 ${step.recommended[0].coord}：${step.recommended[0].reason}`,
      canUndo: false,
      hasVariation: !!(step.recommended[0].variation && step.recommended[0].variation.length > 0),
      variation: step.recommended[0].variation || []
    };
    this._emit();
  }

  /**
   * Play a 3-5 move visual variation demo on top of the current board without mutating game state.
   */
  playVariationDemo(variationSeq, summaryText = '') {
    this.stopDemo();
    if (!variationSeq || variationSeq.length === 0) return;

    this.isAnimatingDemo = true;
    const shown = [];
    let i = 0;

    const tick = () => {
      if (i >= variationSeq.length) {
        this.isAnimatingDemo = false;
        this._emit({ demoStatus: 'done', demoSummary: summaryText });
        return;
      }
      const item = variationSeq[i];
      const pt = coordToXY(item.coord, this.game.size);
      if (pt && !pt.pass) {
        shown.push({
          x: pt.x,
          y: pt.y,
          color: parseColor(item.player),
          step: i + 1
        });
        this.boardView.setOverlays({ demoMoves: [...shown] });
        this.onPlaySound('stone');
        this._emit({
          demoStatus: 'playing',
          demoStep: i + 1,
          demoTotal: variationSeq.length,
          demoNote: item.note || `${item.player === 'B' ? '黑' : '白'} ${item.coord}`
        });
      }
      i++;
      this.demoTimer = setTimeout(tick, 680);
    };

    tick();
  }

  /**
   * Demonstrate the best move's follow-up variation for the current step.
   */
  demoBestVariation() {
    const step = this.getCurrentStep();
    if (!step) return;
    const best = step.recommended && step.recommended[0];
    if (best && best.variation && best.variation.length > 0) {
      this.playVariationDemo(best.variation, best.reason);
      return;
    }
    // Fallback: show current step + next step preview
    const seq = [];
    if (best) seq.push({ coord: best.coord, player: step.player, note: `正手 ${best.coord}：${best.reason}` });
    if (step.aiReply) seq.push({ coord: step.aiReply.coord, player: step.aiReply.player || 'W', note: `白棋应对 ${step.aiReply.coord}：${step.aiReply.reason}` });
    const next = this.lesson.steps[this.stepIndex + 1];
    if (next && next.recommended && next.recommended[0]) {
      seq.push({ coord: next.recommended[0].coord, player: next.player, note: `黑棋顺势 ${next.recommended[0].coord}：${next.recommended[0].reason}` });
    }
    this.playVariationDemo(seq, '演示推荐走法的后续配合。');
  }

  stopDemo() {
    if (this.demoTimer) {
      clearTimeout(this.demoTimer);
      this.demoTimer = null;
    }
    this.isAnimatingDemo = false;
    this.boardView.setOverlays({ demoMoves: [] });
  }

  undoStep() {
    this.stopDemo();
    this.pendingFeedback = null;
    if (this.stepIndex <= 0) return;
    this._syncBoardToStep(this.stepIndex - 1);
    this._applyCurrentStepVisuals();
    this._emit();
  }

  _buildFocusMask(step) {
    if (!step || !step.focusZone) return null;
    const size = this.game.size;
    if (step.focusZone === 'corners') {
      const limit = size === 9 ? 3 : size === 13 ? 4 : 5;
      return (x, y) => {
        const nearLeft = x <= limit;
        const nearRight = x >= size - 1 - limit;
        const nearTop = y <= limit;
        const nearBottom = y >= size - 1 - limit;
        return (nearLeft || nearRight) && (nearTop || nearBottom);
      };
    }
    if (Array.isArray(step.focusZone)) {
      const allowed = new Set(step.focusZone.map(c => c.toUpperCase()));
      return (x, y) => allowed.has(xyToCoord(x, y, size));
    }
    return null;
  }

  _applyCurrentStepVisuals() {
    const step = this.getCurrentStep();
    if (!step) {
      this.boardView.setOverlays({
        recommendations: [],
        focusMask: null,
        demoMoves: [],
        weakPoints: []
      });
      return;
    }

    const recs = [];
    const isCompare = step.mode === 'compare3';

    if (isCompare) {
      // Show 3 neutral/labeled candidates (A / B / C) so user chooses & sees difference
      const allChoices = [
        ...(step.recommended || []).map(r => ({ ...r, _isBest: true })),
        ...(step.commonMistakes || []).map(m => ({ ...m, _isBest: false }))
      ];
      // Deterministic display order if choiceLetter provided
      allChoices.sort((a, b) => (a.choiceLetter || 'Z').localeCompare(b.choiceLetter || 'Z'));
      allChoices.forEach((c, idx) => {
        const pt = coordToXY(c.coord, this.game.size);
        if (!pt || pt.pass) return;
        recs.push({
          x: pt.x,
          y: pt.y,
          type: 'neutral',
          badge: c.choiceLetter || String.fromCharCode(65 + idx),
          label: c.label || c.choiceLetter,
          reason: c.reason
        });
      });
    } else {
      (step.recommended || []).forEach((r, idx) => {
        const pt = coordToXY(r.coord, this.game.size);
        if (!pt || pt.pass) return;
        recs.push({
          x: pt.x,
          y: pt.y,
          type: idx === 0 ? 'best' : 'good',
          badge: idx === 0 ? '优' : '佳',
          label: r.label,
          reason: r.reason
        });
      });
    }

    const weakPoints = (step.weakPoints || [])
      .map(c => coordToXY(c, this.game.size))
      .filter(pt => pt && !pt.pass);

    // Stage 3 automatically activates influence & connection lines
    if (step.autoInfluence) {
      this.boardView.setLayers({ showInfluence: true });
    }

    this.boardView.setOverlays({
      recommendations: recs,
      focusMask: this._buildFocusMask(step),
      demoMoves: [],
      weakPoints
    });
  }

  _emit(extra = {}) {
    const step = this.getCurrentStep();
    this.onStateChange({
      lesson: this.lesson,
      step,
      stepIndex: this.stepIndex,
      totalSteps: this.lesson ? this.lesson.steps.length : 0,
      completed: this.isCompleted(),
      feedback: this.pendingFeedback,
      isAnimatingDemo: this.isAnimatingDemo,
      ...extra
    });
  }
}
