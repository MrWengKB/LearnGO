/**
 * LearnGO - Main Application Controller (app.js)
 * Wires together GoGame, GoBoardView, HeuristicEngine (EngineAdapter),
 * GuidedCoach, and SGF Sandbox Mode.
 */

import { GoGame, BLACK, WHITE, EMPTY, xyToCoord, coordToXY, colorName } from './rules.js';
import { GoBoardView } from './board.js';
import { HeuristicEngine } from './engine.js';
import { GuidedCoach } from './coach.js';
import { parseSGF, exportSGF, BUILTIN_SGFS } from './sgf.js';

const GUIDED_COURSES = [
  { id: 'opening', short: '第 1 课 · 布局', title: '第 1 课：占角、定式与拆边' },
  { id: 'combat', short: '第 2 课 · 战斗', title: '第 2 课：中盘战斗与吃子手筋', fixedSize: 9 },
  { id: 'life_endgame', short: '第 3 课 · 死活官子', title: '第 3 课：做活破眼与官子收尾', fixedSize: 9 }
];

class SoundFX {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  _ensureCtx() {
    if (!this.ctx && (window.AudioContext || window.webkitAudioContext)) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  play(type = 'stone') {
    if (!this.enabled) return;
    try {
      this._ensureCtx();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;

      // Crisp wooden "clack" for Go stone placement
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type === 'stone' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(type === 'stone' ? 420 : 580, now);
      osc.frequency.exponentialRampToValueAtTime(type === 'stone' ? 115 : 220, now + 0.045);

      gain.gain.setValueAtTime(0.18, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.065);
    } catch (_) {
      // Ignore audio errors when autoplay is restricted
    }
  }
}

class LearnGOApp {
  constructor() {
    this.mode = 'guided'; // 'guided' | 'coach' | 'sandbox'
    this.courseId = 'opening'; // 'opening' | 'combat' | 'life_endgame'
    this.boardSize = 9;
    this.game = new GoGame(9);
    this.engine = new HeuristicEngine();
    this.sound = new SoundFX();

    // Cached lesson JSON data by board size
    this.lessonCache = {};

    // Coach Sparring state
    this.coachState = {
      recommendations: [],
      lastCoachNote: '欢迎来到教练陪练！你执黑先行，绿点是最佳推荐，黄点是次选思路。',
      pendingBlunder: null, // { x, y, diagnosis, bestMove, punishmentSequence }
      aiThinking: false,
      gameOver: null,       // { reason: 'resign'|'pass', winner, summary }
      suggestPass: false,
      demoTimer: null
    };

    // Sandbox SGF state
    this.sandboxState = {
      currentSgfId: BUILTIN_SGFS[0].id,
      parsed: null,
      cursor: 0, // Number of mainline moves applied
      autoTimer: null,
      branchMode: false,
      branchStartCursor: 0,
      branchCoachNote: ''
    };

    this._cacheDom();
    this.boardView = new GoBoardView(this.dom.canvas, {
      onIntersectionClick: (x, y) => this.handleBoardClick(x, y),
      onHoverChange: (pt) => this.handleHoverChange(pt)
    });
    this.boardView.setGame(this.game);

    this.guidedCoach = new GuidedCoach(this.game, this.boardView, {
      onStateChange: (state) => this.renderGuidedPanel(state),
      onPlaySound: (type) => this.sound.play(type)
    });

    this._bindUI();
    this.switchMode('guided');
  }

  _cacheDom() {
    this.dom = {
      canvas: document.getElementById('go-board'),
      modeButtons: document.querySelectorAll('[data-mode]'),
      sizeButtons: document.querySelectorAll('[data-size]'),
      toggleHints: document.getElementById('toggle-hints'),
      toggleNumbers: document.getElementById('toggle-numbers'),
      toggleInfluence: document.getElementById('toggle-influence'),
      toggleTouchConfirm: document.getElementById('toggle-touch-confirm'),
      btnSound: document.getElementById('btn-sound'),
      statusTurn: document.getElementById('status-turn'),
      statusCaptures: document.getElementById('status-captures'),
      statusCoord: document.getElementById('status-coord'),
      panelContainer: document.getElementById('coach-panel-body'),
      btnHint: document.getElementById('btn-hint'),
      btnDemo: document.getElementById('btn-demo'),
      btnUndo: document.getElementById('btn-undo'),
      btnReset: document.getElementById('btn-reset'),
      btnPass: document.getElementById('btn-pass'),
      btnResign: document.getElementById('btn-resign'),
      btnExportSgf: document.getElementById('btn-export-sgf'),
      toast: document.getElementById('toast')
    };
  }

  _bindUI() {
    this.dom.modeButtons.forEach(btn => {
      btn.addEventListener('click', () => this.switchMode(btn.dataset.mode));
    });

    this.dom.sizeButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const size = parseInt(btn.dataset.size, 10);
        this.switchBoardSize(size);
      });
    });

    this.dom.toggleHints.addEventListener('change', (e) => {
      this.boardView.setLayers({ showHints: e.target.checked });
    });
    this.dom.toggleNumbers.addEventListener('change', (e) => {
      this.boardView.setLayers({ showMoveNumbers: e.target.checked });
    });
    this.dom.toggleInfluence.addEventListener('change', (e) => {
      this.boardView.setLayers({ showInfluence: e.target.checked });
    });
    this.dom.toggleTouchConfirm.addEventListener('change', (e) => {
      this.boardView.setLayers({ touchConfirm: e.target.checked });
    });

    this.dom.btnSound.addEventListener('click', () => {
      this.sound.enabled = !this.sound.enabled;
      this.dom.btnSound.textContent = this.sound.enabled ? '🔊 音效' : '🔇 静音';
      this.dom.btnSound.classList.toggle('muted', !this.sound.enabled);
    });

    this.dom.btnHint.addEventListener('click', () => this.handleHintClick());
    this.dom.btnDemo.addEventListener('click', () => this.handleDemoClick());
    this.dom.btnUndo.addEventListener('click', () => this.handleUndoClick());
    this.dom.btnReset.addEventListener('click', () => this.handleResetClick());
    this.dom.btnPass.addEventListener('click', () => this.handlePassClick());
    this.dom.btnResign.addEventListener('click', () => this.handleResignClick());
    this.dom.btnExportSgf.addEventListener('click', () => this.handleExportSgf());
  }

  showToast(msg) {
    const el = this.dom.toast;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  _updateTopBarActive() {
    this.dom.modeButtons.forEach(b => b.classList.toggle('active', b.dataset.mode === this.mode));
    this.dom.sizeButtons.forEach(b => b.classList.toggle('active', parseInt(b.dataset.size, 10) === this.boardSize));
    this.dom.btnPass.style.display = this.mode === 'coach' ? '' : 'none';
    this.dom.btnResign.style.display = this.mode === 'coach' ? '' : 'none';
    this.dom.btnExportSgf.style.display = this.mode === 'guided' ? 'none' : '';
    this.dom.btnDemo.style.display = this.mode === 'sandbox' ? 'none' : '';

    // Keep connection lines in Guided Mode; hide spiderweb lines in Coach/Sandbox
    const showConnections = this.mode === 'guided';
    this.boardView.setLayers({ showConnections });
    const infLabel = this.dom.toggleInfluence.nextElementSibling;
    if (infLabel) {
      infLabel.textContent = showConnections ? '势力与连接线' : '势力阴影';
    }
  }

  _updateStatusBar() {
    const turnDot = this.game.turn === BLACK ? '⚫ 黑棋落子' : '⚪ 白棋落子';
    this.dom.statusTurn.textContent = `${turnDot} · 第 ${this.game.moves.length} 手`;
    this.dom.statusCaptures.textContent = `提子：黑 ${this.game.captures[BLACK]} / 白 ${this.game.captures[WHITE]}`;
  }

  handleHoverChange(pt) {
    if (!pt) {
      this.dom.statusCoord.textContent = '坐标：—';
      return;
    }
    this.dom.statusCoord.textContent = `坐标：${xyToCoord(pt.x, pt.y, this.game.size)}`;
  }

  async switchMode(newMode, preserveBoard = false) {
    this._stopAllTimers();
    this.mode = newMode;
    this._updateTopBarActive();

    if (newMode === 'guided') {
      await this.startGuidedMode(0);
    } else if (newMode === 'coach') {
      await this.startCoachMode(preserveBoard);
    } else if (newMode === 'sandbox') {
      this.startSandboxMode();
    }
  }

  async switchBoardSize(size) {
    if (size === this.boardSize && this.mode !== 'sandbox') return;
    this.boardSize = size;
    if (this.mode === 'guided' && size !== 9 && this.courseId !== 'opening') {
      this.courseId = 'opening';
    }
    this._updateTopBarActive();

    if (this.mode === 'guided') {
      await this.startGuidedMode(0);
    } else if (this.mode === 'coach') {
      await this.startCoachMode(false);
    } else if (this.mode === 'sandbox') {
      const matching = BUILTIN_SGFS.find(s => s.size === size);
      if (matching) {
        this.sandboxState.currentSgfId = matching.id;
      }
      this.startSandboxMode();
    }
  }

  _stopAllTimers() {
    this.guidedCoach.stopDemo();
    if (this.coachState.demoTimer) {
      clearTimeout(this.coachState.demoTimer);
      this.coachState.demoTimer = null;
    }
    if (this.sandboxState.autoTimer) {
      clearInterval(this.sandboxState.autoTimer);
      this.sandboxState.autoTimer = null;
    }
  }

  /* =========================================================================
     MODE 1: 分阶段闯关引导 (Guided Mode)
     ========================================================================= */

  async _loadLessonData(courseId, size) {
    const key = courseId === 'opening' ? `opening_${size}` : courseId;
    if (this.lessonCache[key]) return this.lessonCache[key];

    let url = `data/lessons_${size}x${size}.json`;
    if (courseId === 'combat') url = 'data/lessons_combat_9x9.json';
    else if (courseId === 'life_endgame') url = 'data/lessons_life_endgame_9x9.json';

    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`无法加载课程数据（${key}）`);
    const data = await resp.json();
    this.lessonCache[key] = data;
    return data;
  }

  async switchCourse(courseId) {
    this.courseId = courseId;
    const courseMeta = GUIDED_COURSES.find(c => c.id === courseId);
    if (courseMeta && courseMeta.fixedSize) {
      this.boardSize = courseMeta.fixedSize;
      this._updateTopBarActive();
    }
    await this.startGuidedMode(0);
  }

  async startGuidedMode(startStage = 0) {
    try {
      const courseMeta = GUIDED_COURSES.find(c => c.id === this.courseId);
      if (courseMeta && courseMeta.fixedSize && this.boardSize !== courseMeta.fixedSize) {
        this.boardSize = courseMeta.fixedSize;
        this._updateTopBarActive();
      }
      const lesson = await this._loadLessonData(this.courseId, this.boardSize);
      this.dom.toggleHints.checked = true;
      const enableInf = this.courseId === 'opening' && startStage >= 2;
      this.boardView.setLayers({ showHints: true, showInfluence: enableInf });
      this.dom.toggleInfluence.checked = enableInf;
      this.guidedCoach.loadLesson(lesson, startStage);
      this.boardView.resize();
      this._updateStatusBar();
    } catch (err) {
      this.showToast(err.message);
    }
  }

  renderGuidedPanel(state) {
    this._updateStatusBar();
    // Keep checkbox synced if Stage 3 auto-enabled influence
    this.dom.toggleInfluence.checked = this.boardView.layers.showInfluence;

    const { lesson, step, stepIndex, totalSteps, completed, feedback, demoStatus, demoNote, demoSummary } = state;
    if (!lesson) return;

    const currentStageId = completed ? 4 : (step ? step.stage : 1);
    const currentStageObj = lesson.stages.find(s => s.id === currentStageId) || lesson.stages[0];

    const courseTabsHtml = GUIDED_COURSES.map(c =>
      `<button class="course-pill ${c.id === this.courseId ? 'active' : ''}" data-course-id="${c.id}" title="${c.title}">${c.short}</button>`
    ).join('');

    const stageTabsHtml = lesson.stages.map((st, idx) => {
      const cls = st.id === currentStageId ? 'active' : (st.id < currentStageId ? 'done' : '');
      return `<button class="stage-pill ${cls}" data-jump-stage="${idx}" title="${st.desc}">
        <span class="stage-num">${st.id}</span>
        <span class="stage-name">${st.name}</span>
      </button>`;
    }).join('');

    let html = `
      <div class="course-switcher" aria-label="课程切换">${courseTabsHtml}</div>
      <div class="panel-header-card">
        <div class="stage-meta">
          <span class="badge-stage">阶段 ${currentStageId}/4：${currentStageObj.name}</span>
          <span class="step-counter">${completed ? '全部完成' : `第 ${stepIndex + 1} / ${totalSteps} 步`}</span>
        </div>
        <div class="stage-stepper">${stageTabsHtml}</div>
      </div>
    `;

    if (completed) {
      const curCourseIdx = GUIDED_COURSES.findIndex(c => c.id === this.courseId);
      const nextCourse = curCourseIdx >= 0 && curCourseIdx < GUIDED_COURSES.length - 1
        ? GUIDED_COURSES[curCourseIdx + 1]
        : null;

      html += `
        <div class="coach-card success-card">
          <div class="coach-avatar">🎓</div>
          <div class="coach-text">
            <h4>恭喜通关「${lesson.title}」！</h4>
            <p>${nextCourse
              ? `你已经扎实掌握了本课的核心思路！推荐继续挑战下一课「${nextCourse.title}」，或者直接进入「教练陪练」实战检验。`
              : '太棒了！你已经全部学完布局、中盘战斗手筋与做活破眼收官三门课程，现在可以在「教练陪练」中自由对弈啦！'
            }</p>
          </div>
        </div>
        <div class="inline-actions">
          ${nextCourse ? `<button class="btn-primary full-width" id="btn-next-course">进入${nextCourse.short} →</button>` : ''}
          <button class="${nextCourse ? 'btn-secondary' : 'btn-primary'} full-width" id="btn-continue-sparring">${this.courseId === 'opening' ? '进入「教练陪练」继续本局' : '进入「教练陪练」自由实战'}</button>
          <button class="btn-ghost full-width" id="btn-restart-lesson">重新练习本课程</button>
        </div>
      `;
    } else if (step) {
      html += `
        <div class="coach-card">
          <div class="coach-avatar">🧭</div>
          <div class="coach-text">
            <h4>教练引导</h4>
            <p>${step.prompt}</p>
          </div>
        </div>
      `;

      // Demo playback status bar
      if (demoStatus === 'playing' || demoStatus === 'done') {
        html += `
          <div class="demo-banner">
            <div class="demo-banner-head">
              <span>🎬 后续变化演示${demoStatus === 'playing' ? '中...' : '完毕'}</span>
              <button class="btn-mini" id="btn-close-demo">清除演示</button>
            </div>
            <p>${demoStatus === 'playing' ? demoNote : (demoSummary || '观察蓝色虚线圆环标注的 1、2、3... 顺序。')}</p>
          </div>
        `;
      }

      // Feedback banner (AI reply / Praise / Gentle mistake notice)
      if (feedback) {
        const fbClass = feedback.type === 'mistake' ? 'fb-mistake'
          : feedback.type === 'vulgar' ? 'fb-vulgar'
          : feedback.type === 'success' || feedback.type === 'ai-reply' ? 'fb-good'
          : 'fb-info';

        html += `
          <div class="feedback-card ${fbClass}">
            ${feedback.prevPraise ? `<div class="prev-praise">✓ ${feedback.prevPraise}</div>` : ''}
            <strong>${feedback.title}</strong>
            <p>${feedback.body}</p>
            ${feedback.hasVariation ? `<button class="btn-mini" id="btn-replay-fb-var">再看一遍后续变化</button>` : ''}
          </div>
        `;
      }

      // Candidate cards (interactive in compare3 or recommended list)
      if (step.mode === 'compare3') {
        const allChoices = [
          ...(step.recommended || []).map(r => ({ ...r, isBest: true })),
          ...(step.commonMistakes || []).map(m => ({ ...m, isBest: false }))
        ].sort((a, b) => (a.choiceLetter || 'Z').localeCompare(b.choiceLetter || 'Z'));

        html += `<div class="section-label">点击棋盘或下方候选点，对比三种下法：</div><div class="choice-list">`;
        for (const ch of allChoices) {
          html += `
            <button class="choice-card" data-play-coord="${ch.coord}">
              <span class="choice-badge neutral">${ch.choiceLetter}</span>
              <div class="choice-info">
                <div class="choice-title">坐标 ${ch.coord}</div>
                <div class="choice-sub">点击试走并观察后续 3–4 手变化</div>
              </div>
            </button>
          `;
        }
        html += `</div>`;
      } else if (step.recommended && step.recommended.length > 0) {
        html += `<div class="section-label">推荐落点（可直接点击棋盘绿点）：</div><div class="choice-list">`;
        step.recommended.forEach((rec, idx) => {
          html += `
            <button class="choice-card" data-play-coord="${rec.coord}">
              <span class="choice-badge ${idx === 0 ? 'best' : 'good'}">${idx === 0 ? '优' : '佳'}</span>
              <div class="choice-info">
                <div class="choice-title">${rec.coord} · ${rec.label || '推荐'}</div>
                <div class="choice-sub">${rec.reason}</div>
              </div>
            </button>
          `;
        });
        html += `</div>`;
      }
    }

    this.dom.panelContainer.innerHTML = html;

    // Bind dynamic buttons inside panel
    this.dom.panelContainer.querySelectorAll('[data-course-id]').forEach(btn => {
      btn.addEventListener('click', () => this.switchCourse(btn.dataset.courseId));
    });

    this.dom.panelContainer.querySelectorAll('[data-jump-stage]').forEach(btn => {
      btn.addEventListener('click', () => {
        const stIdx = parseInt(btn.dataset.jumpStage, 10);
        this.startGuidedMode(stIdx);
      });
    });

    this.dom.panelContainer.querySelectorAll('[data-play-coord]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pt = coordToXY(btn.dataset.playCoord, this.game.size);
        if (pt && !pt.pass) this.guidedCoach.handleUserClick(pt.x, pt.y);
      });
    });

    const btnCloseDemo = document.getElementById('btn-close-demo');
    if (btnCloseDemo) {
      btnCloseDemo.addEventListener('click', () => {
        this.guidedCoach.stopDemo();
        this.guidedCoach._emit();
      });
    }

    const btnReplayVar = document.getElementById('btn-replay-fb-var');
    if (btnReplayVar && feedback && feedback.variation) {
      btnReplayVar.addEventListener('click', () => {
        this.guidedCoach.playVariationDemo(feedback.variation, feedback.body);
      });
    }

    const btnNextCourse = document.getElementById('btn-next-course');
    if (btnNextCourse) {
      btnNextCourse.addEventListener('click', () => {
        const idx = GUIDED_COURSES.findIndex(c => c.id === this.courseId);
        if (idx >= 0 && idx + 1 < GUIDED_COURSES.length) {
          this.switchCourse(GUIDED_COURSES[idx + 1].id);
        }
      });
    }

    const btnContinue = document.getElementById('btn-continue-sparring');
    if (btnContinue) {
      btnContinue.addEventListener('click', () => {
        // Preserve board only for continuous opening course; fresh board for tactical courses
        this.switchMode('coach', this.courseId === 'opening');
      });
    }

    const btnRestart = document.getElementById('btn-restart-lesson');
    if (btnRestart) {
      btnRestart.addEventListener('click', () => this.startGuidedMode(0));
    }
  }

  /* =========================================================================
     MODE 2: 教练陪练对弈 (Coach Sparring Mode)
     ========================================================================= */

  async startCoachMode(preserveBoard = false) {
    if (!preserveBoard) {
      this.game.reset(this.boardSize);
    } else {
      this.boardSize = this.game.size;
      this._updateTopBarActive();
    }
    this.coachState.pendingBlunder = null;
    this.coachState.aiThinking = false;
    this.coachState.gameOver = null;
    this.coachState.suggestPass = false;
    this.coachState.lastCoachNote = preserveBoard
      ? '已无缝接管引导对局！现在由你自由发挥，教练会在每一步为你实时提示推荐点。'
      : '你执黑先行！绿点是最佳推荐，黄点是次选。如果下出明显亏损的棋，教练会温柔提醒并演示后果。';

    this.boardView.clearOverlays();
    this.boardView.resize();

    // If transitioning from a guided lesson that ended on Black's move, let White AI reply immediately
    if (this.game.turn === WHITE) {
      this.coachState.lastCoachNote = '已无缝接管引导对局！现在轮到教练白棋应手，马上落子……';
      await this._triggerCoachAiReply();
    } else {
      await this._refreshCoachRecommendations();
      this.renderCoachPanel();
    }
  }

  async _refreshCoachRecommendations() {
    if (this.coachState.gameOver || this.game.turn !== BLACK) {
      this.coachState.recommendations = [];
      this.coachState.suggestPass = false;
      this.boardView.setOverlays({ recommendations: [] });
      return;
    }
    const recs = await this.engine.getRecommendations(this.game, BLACK, 3);
    this.coachState.recommendations = recs;
    this.coachState.suggestPass = recs.length === 0;
    if (recs.length === 0) {
      this.coachState.lastCoachNote = '双方边界已收完，棋盘上没有更有价值的落点了（再往自己地盘里下反而会损目减气）。建议点击「停一手」结束本局并点目结算！';
    }
    this.boardView.setOverlays({ recommendations: recs, demoMoves: [] });
  }

  async _handleCoachBoardClick(x, y) {
    if (this.coachState.gameOver) {
      this.showToast('本局已结束，点击「重置」或「再来一局」重新开始');
      return;
    }
    if (this.coachState.aiThinking || this.game.turn !== BLACK) return;
    if (this.coachState.pendingBlunder) {
      this.showToast('请先选择「退回一步重走」或「坚持这步继续下」');
      return;
    }

    const evalRes = await this.engine.evaluateMove(this.game, x, y, BLACK);
    if (!evalRes.legal) {
      this.showToast(evalRes.reason);
      return;
    }

    // Play the move on the board
    this.game.play(x, y, BLACK);
    this.sound.play('stone');
    this.boardView.setOverlays({ recommendations: [], demoMoves: [] });
    this.boardView.render();
    this._updateStatusBar();

    if (evalRes.isBlunder) {
      // Trigger gentle error correction card!
      this.coachState.pendingBlunder = {
        x,
        y,
        coord: xyToCoord(x, y, this.game.size),
        diagnosis: evalRes.diagnosis,
        bestMove: evalRes.bestMove,
        punishmentSequence: evalRes.punishmentSequence
      };
      this.renderCoachPanel();
      return;
    }

    this.coachState.lastCoachNote = evalRes.praise || `黑棋落于 ${xyToCoord(x, y, this.game.size)}。`;
    await this._triggerCoachAiReply();
  }

  async _triggerCoachAiReply() {
    this.coachState.aiThinking = true;
    this.renderCoachPanel();

    this.coachState.demoTimer = setTimeout(async () => {
      const aiMove = await this.engine.pickMove(this.game, WHITE);
      if (aiMove.pass) {
        this.game.pass(WHITE);
        this.coachState.aiThinking = false;
        if (this.game.consecutivePasses >= 2) {
          const sc = this.game.estimateScore();
          this.coachState.gameOver = {
            reason: 'pass',
            winner: sc.leader,
            summary: `双方连续停一手，终局点目：黑 ${sc.blackArea} 目 vs 白 ${sc.whiteTotal.toFixed(1)} 目（含贴目 ${sc.komi}），${sc.leader === BLACK ? '黑棋' : '白棋'}胜约 ${sc.margin.toFixed(1)} 目！`
          };
          this.boardView.clearOverlays();
          this.boardView.render();
          this._updateStatusBar();
          this.renderCoachPanel();
          return;
        }
        this.coachState.lastCoachNote = `白棋停一手：${aiMove.reason} 如果你也认为边界已收完，可以点击「停一手」直接结算！`;
      } else {
        this.game.play(aiMove.x, aiMove.y, WHITE);
        this.sound.play('stone');
        this.coachState.lastCoachNote = `白棋应于 ${aiMove.coord}（${aiMove.category || '应手'}）：${aiMove.reason}`;
      }
      this.coachState.aiThinking = false;
      this.boardView.render();
      this._updateStatusBar();
      await this._refreshCoachRecommendations();
      this.renderCoachPanel();
    }, 380);
  }

  _playCoachPunishmentDemo() {
    const blunder = this.coachState.pendingBlunder;
    if (!blunder || !blunder.punishmentSequence || blunder.punishmentSequence.length === 0) {
      this.showToast('暂无可演示的后续变化');
      return;
    }
    if (this.coachState.demoTimer) clearTimeout(this.coachState.demoTimer);

    const shown = [];
    let i = 0;
    const seq = blunder.punishmentSequence;

    const tick = () => {
      if (i >= seq.length) {
        this.renderCoachPanel({ demoNote: '演示完毕！看看对手如何利用这步棋展开反击，你可以选择「退回一步重走」。' });
        return;
      }
      const item = seq[i];
      shown.push({ x: item.x, y: item.y, color: item.color, step: item.step });
      this.boardView.setOverlays({ demoMoves: [...shown] });
      this.sound.play('stone');
      this.renderCoachPanel({ demoNote: item.note });
      i++;
      this.coachState.demoTimer = setTimeout(tick, 680);
    };
    tick();
  }

  renderCoachPanel(extra = {}) {
    this._updateStatusBar();
    const score = this.game.estimateScore();
    const blackPct = Math.max(15, Math.min(85, Math.round(50 + score.diff * 1.8)));

    let html = `
      <div class="panel-header-card">
        <div class="stage-meta">
          <span class="badge-stage">教练陪练 · ${this.game.size}×${this.game.size}</span>
          <span class="step-counter">${score.leader === BLACK ? '黑' : '白'}略优约 ${score.margin.toFixed(1)} 目</span>
        </div>
        <div class="score-bar" title="实时形势简析（含贴目 ${score.komi}）">
          <div class="score-bar-black" style="width: ${blackPct}%">黑 ${score.blackArea}</div>
          <div class="score-bar-white" style="width: ${100 - blackPct}%">白 ${score.whiteTotal.toFixed(1)}</div>
        </div>
      </div>
    `;

    // Game Over / Resign Summary Card
    if (this.coachState.gameOver) {
      const go = this.coachState.gameOver;
      html += `
        <div class="coach-card ${go.winner === BLACK ? 'success-card' : ''}">
          <div class="coach-avatar">${go.reason === 'resign' ? '🏳️' : '🏁'}</div>
          <div class="coach-text">
            <h4>${go.reason === 'resign' ? '黑棋中盘认输 · 白胜' : (go.winner === BLACK ? '终局结算 · 黑棋胜！' : '终局结算 · 白棋胜')}</h4>
            <p>${go.summary}</p>
          </div>
        </div>
        <div class="inline-actions">
          <button class="btn-primary full-width" id="btn-coach-rematch">↺ 再来一局</button>
          <button class="btn-secondary full-width" id="btn-coach-export">📋 导出本局 SGF 复盘</button>
        </div>
      `;
    } else if (this.coachState.pendingBlunder) {
      const b = this.coachState.pendingBlunder;
      html += `
        <div class="feedback-card fb-blunder">
          <div class="blunder-title">💡 教练温柔提醒：${b.coord} 可能有更好的选择</div>
          <p>${b.diagnosis}</p>
          ${extra.demoNote ? `<div class="demo-inline-note">🎬 ${extra.demoNote}</div>` : ''}
          <div class="blunder-actions">
            <button class="btn-primary" id="btn-blunder-undo">↩ 退回一步重走</button>
            <button class="btn-secondary" id="btn-blunder-demo">🎬 看看如果下这里会怎样</button>
            <button class="btn-ghost" id="btn-blunder-keep">坚持这步继续下</button>
          </div>
        </div>
      `;
    } else {
      html += `
        <div class="coach-card">
          <div class="coach-avatar">${this.coachState.aiThinking ? '🤔' : '🧑‍🏫'}</div>
          <div class="coach-text">
            <h4>${this.coachState.aiThinking ? '白棋思考中...' : '教练白话解说'}</h4>
            <p>${this.coachState.lastCoachNote}</p>
          </div>
        </div>
      `;

      if (this.coachState.suggestPass) {
        html += `
          <div class="inline-actions">
            <button class="btn-primary full-width" id="btn-suggest-pass">⏭ 停一手并进入结算</button>
          </div>
        `;
      } else if (this.coachState.recommendations.length > 0) {
        html += `<div class="section-label">当前推荐落点（点击卡片可直接落子）：</div><div class="choice-list">`;
        for (const rec of this.coachState.recommendations) {
          html += `
            <button class="choice-card" data-coach-play="${rec.coord}">
              <span class="choice-badge ${rec.type === 'best' ? 'best' : 'good'}">${rec.badge}</span>
              <div class="choice-info">
                <div class="choice-title">${rec.coord} · ${rec.category}</div>
                <div class="choice-sub">${rec.reason}</div>
              </div>
            </button>
          `;
        }
        html += `</div>`;
      }
    }

    this.dom.panelContainer.innerHTML = html;

    // Bind game-over & suggest-pass buttons
    const btnRematch = document.getElementById('btn-coach-rematch');
    if (btnRematch) btnRematch.addEventListener('click', () => this.startCoachMode(false));

    const btnExport = document.getElementById('btn-coach-export');
    if (btnExport) btnExport.addEventListener('click', () => this.handleExportSgf());

    const btnSuggestPass = document.getElementById('btn-suggest-pass');
    if (btnSuggestPass) btnSuggestPass.addEventListener('click', () => this.handlePassClick());

    // Bind blunder buttons
    const btnUndo = document.getElementById('btn-blunder-undo');
    if (btnUndo) {
      btnUndo.addEventListener('click', async () => {
        if (this.coachState.demoTimer) clearTimeout(this.coachState.demoTimer);
        this.game.undo();
        this.coachState.pendingBlunder = null;
        this.boardView.setOverlays({ demoMoves: [] });
        this.boardView.render();
        await this._refreshCoachRecommendations();
        this.renderCoachPanel();
      });
    }

    const btnDemo = document.getElementById('btn-blunder-demo');
    if (btnDemo) {
      btnDemo.addEventListener('click', () => this._playCoachPunishmentDemo());
    }

    const btnKeep = document.getElementById('btn-blunder-keep');
    if (btnKeep) {
      btnKeep.addEventListener('click', async () => {
        if (this.coachState.demoTimer) clearTimeout(this.coachState.demoTimer);
        const coord = this.coachState.pendingBlunder.coord;
        this.coachState.pendingBlunder = null;
        this.boardView.setOverlays({ demoMoves: [] });
        this.coachState.lastCoachNote = `好的，你坚持下在 ${coord}，让我们看看实战怎么发展！`;
        await this._triggerCoachAiReply();
      });
    }

    this.dom.panelContainer.querySelectorAll('[data-coach-play]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pt = coordToXY(btn.dataset.coachPlay, this.game.size);
        if (pt && !pt.pass) this._handleCoachBoardClick(pt.x, pt.y);
      });
    });
  }

  /* =========================================================================
     MODE 3: 经典棋谱单步推演 (Sandbox Mode)
     ========================================================================= */

  startSandboxMode(customSgfText = null) {
    this._stopAllTimers();
    let sgfText = customSgfText;
    if (!sgfText) {
      const entry = BUILTIN_SGFS.find(s => s.id === this.sandboxState.currentSgfId) || BUILTIN_SGFS[0];
      this.sandboxState.currentSgfId = entry.id;
      sgfText = entry.sgf;
    }

    const parsed = parseSGF(sgfText);
    this.sandboxState.parsed = parsed;
    this.sandboxState.cursor = 0;
    this.sandboxState.branchMode = false;
    this.sandboxState.branchCoachNote = '';

    this.boardSize = parsed.meta.size;
    this._updateTopBarActive();

    this.game.reset(parsed.meta.size);
    this.boardView.clearOverlays();
    this.boardView.resize();
    this.renderSandboxPanel();
  }

  _sandboxGoTo(targetCursor) {
    const parsed = this.sandboxState.parsed;
    if (!parsed) return;
    const clamped = Math.max(0, Math.min(parsed.moves.length, targetCursor));
    this.sandboxState.cursor = clamped;
    this.sandboxState.branchMode = false;

    this.game.reset(parsed.meta.size);
    for (let i = 0; i < clamped; i++) {
      const m = parsed.moves[i];
      if (m.pass) this.game.pass(m.color);
      else this.game.play(m.x, m.y, m.color);
    }
    this.boardView.clearOverlays();
    this.boardView.render();
    this.renderSandboxPanel();
  }

  _toggleSandboxAutoPlay() {
    if (this.sandboxState.autoTimer) {
      clearInterval(this.sandboxState.autoTimer);
      this.sandboxState.autoTimer = null;
      this.renderSandboxPanel();
      return;
    }
    this.sandboxState.branchMode = false;
    this.sandboxState.autoTimer = setInterval(() => {
      if (this.sandboxState.cursor >= this.sandboxState.parsed.moves.length) {
        clearInterval(this.sandboxState.autoTimer);
        this.sandboxState.autoTimer = null;
        this.renderSandboxPanel();
        return;
      }
      this._sandboxGoTo(this.sandboxState.cursor + 1);
      this.sound.play('stone');
    }, 1100);
    this.renderSandboxPanel();
  }

  async _enterSandboxBranch() {
    if (this.sandboxState.autoTimer) {
      clearInterval(this.sandboxState.autoTimer);
      this.sandboxState.autoTimer = null;
    }
    this.sandboxState.branchMode = true;
    this.sandboxState.branchStartCursor = this.sandboxState.cursor;
    const nextMain = this.sandboxState.parsed.moves[this.sandboxState.cursor];
    this.sandboxState.branchCoachNote = nextMain
      ? `已切入分支推演！现在由你落子（${colorName(this.game.turn)}），试试你的思路，看看和棋谱原本的 ${nextMain.coord} 有什么不同。`
      : '已切入分支推演！你可以自由在棋盘上继续探索后续变化。';

    const recs = await this.engine.getRecommendations(this.game, this.game.turn, 2);
    this.boardView.setOverlays({ recommendations: recs });
    this.renderSandboxPanel();
  }

  async _handleSandboxBranchClick(x, y) {
    if (!this.sandboxState.branchMode) {
      this.showToast('点击右侧「我来试着走」即可从当前局面切入分支推演！');
      return;
    }
    const turnColor = this.game.turn;
    const res = this.game.play(x, y, turnColor);
    if (!res.legal) {
      this.showToast(res.reason);
      return;
    }
    this.sound.play('stone');
    const playedCoord = xyToCoord(x, y, this.game.size);

    // Compare first branch move with mainline
    const movesSinceBranch = this.game.moves.length - this.sandboxState.branchStartCursor;
    let compareNote = '';
    if (movesSinceBranch === 1) {
      const mainMove = this.sandboxState.parsed.moves[this.sandboxState.branchStartCursor];
      if (mainMove && !mainMove.pass) {
        if (mainMove.coord === playedCoord) {
          compareNote = `太棒了！你的 ${playedCoord} 和原谱完全一致！`;
        } else {
          compareNote = `你选择了 ${playedCoord}（原谱此处走 ${mainMove.coord}）。来看看教练 AI 如何应对你的变化：`;
        }
      }
    }

    // AI responds in sandbox branch
    const aiColor = this.game.turn;
    const aiMove = await this.engine.pickMove(this.game, aiColor);
    if (!aiMove.pass) {
      this.game.play(aiMove.x, aiMove.y, aiColor);
      this.sound.play('stone');
      this.sandboxState.branchCoachNote = `${compareNote ? compareNote + ' ' : ''}${colorName(aiColor)}应于 ${aiMove.coord}：${aiMove.reason}`;
    } else {
      this.sandboxState.branchCoachNote = `${compareNote} 对手停一手。`;
    }

    const recs = await this.engine.getRecommendations(this.game, this.game.turn, 2);
    this.boardView.setOverlays({ recommendations: recs });
    this.boardView.render();
    this.renderSandboxPanel();
  }

  renderSandboxPanel() {
    this._updateStatusBar();
    const { parsed, cursor, autoTimer, branchMode, branchCoachNote, currentSgfId } = this.sandboxState;
    if (!parsed) return;

    const total = parsed.moves.length;
    const currentMove = cursor > 0 ? parsed.moves[cursor - 1] : null;
    const commentText = branchMode
      ? branchCoachNote
      : (currentMove ? (currentMove.comment || `第 ${cursor} 手：${colorName(currentMove.color)}落于 ${currentMove.coord}。`) : (parsed.meta.description || '点击「下一步」开始单步推演经典入门棋谱。'));

    const optionsHtml = BUILTIN_SGFS.map(s =>
      `<option value="${s.id}" ${s.id === currentSgfId ? 'selected' : ''}>${s.title}</option>`
    ).join('');

    const html = `
      <div class="panel-header-card">
        <label class="select-label" for="sgf-select">精选教学棋谱</label>
        <select id="sgf-select" class="sgf-select">${optionsHtml}</select>
        <div class="sgf-controls">
          <button class="btn-icon" id="sgf-first" title="回到开头">⏮</button>
          <button class="btn-icon" id="sgf-prev" title="上一步">◀</button>
          <button class="btn-icon ${autoTimer ? 'active' : ''}" id="sgf-auto" title="自动播放">${autoTimer ? '⏸ 暂停' : '▶ 自动'}</button>
          <button class="btn-icon" id="sgf-next" title="下一步">▶</button>
          <button class="btn-icon" id="sgf-last" title="跳到终局">⏭</button>
        </div>
        <div class="sgf-slider-row">
          <input type="range" id="sgf-slider" min="0" max="${total}" value="${cursor}">
          <span class="step-counter">${cursor} / ${total}</span>
        </div>
      </div>

      <div class="coach-card ${branchMode ? 'branch-card' : ''}">
        <div class="coach-avatar">${branchMode ? '🧪' : '📜'}</div>
        <div class="coach-text">
          <h4>${branchMode ? '分支推演模式（自由试走）' : (cursor === 0 ? parsed.meta.title : `第 ${cursor} 手 · ${colorName(currentMove.color)} ${currentMove.coord}`)}</h4>
          <p>${commentText}</p>
        </div>
      </div>

      <div class="inline-actions">
        ${branchMode
          ? `<button class="btn-primary full-width" id="btn-exit-branch">↩ 返回主线棋谱（第 ${this.sandboxState.branchStartCursor} 手）</button>`
          : `<button class="btn-primary full-width" id="btn-enter-branch">✨ 我来试着走（从此处切入分支）</button>`
        }
        <button class="btn-secondary full-width" id="btn-import-sgf">📥 粘贴导入自定义 SGF</button>
      </div>
    `;

    this.dom.panelContainer.innerHTML = html;

    document.getElementById('sgf-select').addEventListener('change', (e) => {
      this.sandboxState.currentSgfId = e.target.value;
      this.startSandboxMode();
    });
    document.getElementById('sgf-first').addEventListener('click', () => this._sandboxGoTo(0));
    document.getElementById('sgf-prev').addEventListener('click', () => this._sandboxGoTo(cursor - 1));
    document.getElementById('sgf-next').addEventListener('click', () => {
      this._sandboxGoTo(cursor + 1);
      this.sound.play('stone');
    });
    document.getElementById('sgf-last').addEventListener('click', () => this._sandboxGoTo(total));
    document.getElementById('sgf-auto').addEventListener('click', () => this._toggleSandboxAutoPlay());
    document.getElementById('sgf-slider').addEventListener('input', (e) => {
      this._sandboxGoTo(parseInt(e.target.value, 10));
    });

    const btnEnter = document.getElementById('btn-enter-branch');
    if (btnEnter) btnEnter.addEventListener('click', () => this._enterSandboxBranch());

    const btnExit = document.getElementById('btn-exit-branch');
    if (btnExit) btnExit.addEventListener('click', () => this._sandboxGoTo(this.sandboxState.branchStartCursor));

    const btnImport = document.getElementById('btn-import-sgf');
    if (btnImport) {
      btnImport.addEventListener('click', () => {
        const input = window.prompt('请粘贴标准 SGF 棋谱文本（例如 (;GM[1]SZ[9];B[ee];W[cg]...)）：');
        if (input && input.trim()) {
          this.startSandboxMode(input.trim());
          this.showToast('已导入自定义 SGF 棋谱');
        }
      });
    }
  }

  /* =========================================================================
     Shared Board & Action Bar Handlers
     ========================================================================= */

  handleBoardClick(x, y) {
    if (this.mode === 'guided') {
      this.guidedCoach.handleUserClick(x, y);
    } else if (this.mode === 'coach') {
      this._handleCoachBoardClick(x, y);
    } else if (this.mode === 'sandbox') {
      this._handleSandboxBranchClick(x, y);
    }
  }

  async handleHintClick() {
    this.dom.toggleHints.checked = true;
    this.boardView.setLayers({ showHints: true });

    if (this.mode === 'guided') {
      const step = this.guidedCoach.getCurrentStep();
      if (step && step.recommended && step.recommended[0]) {
        const best = step.recommended[0];
        this.showToast(`提示：推荐点击 ${best.coord}（${best.label || '正手'}）`);
      }
    } else if (this.mode === 'coach') {
      await this._refreshCoachRecommendations();
      const top = this.coachState.recommendations[0];
      if (top) this.showToast(`教练提示：优先考虑 ${top.coord}（${top.category}）`);
    } else if (this.mode === 'sandbox') {
      if (this.sandboxState.branchMode) {
        const recs = await this.engine.getRecommendations(this.game, this.game.turn, 2);
        this.boardView.setOverlays({ recommendations: recs });
        if (recs[0]) this.showToast(`提示：推荐 ${recs[0].coord}`);
      } else {
        const nextM = this.sandboxState.parsed.moves[this.sandboxState.cursor];
        if (nextM && !nextM.pass) {
          this.boardView.setOverlays({
            recommendations: [{ x: nextM.x, y: nextM.y, type: 'best', badge: '谱' }]
          });
          this.showToast(`原谱下一手是 ${nextM.coord}`);
        }
      }
    }
  }

  handleDemoClick() {
    if (this.mode === 'guided') {
      this.guidedCoach.demoBestVariation();
    } else if (this.mode === 'coach') {
      if (this.coachState.pendingBlunder) {
        this._playCoachPunishmentDemo();
      } else {
        this._playCoachBestDemo();
      }
    }
  }

  async _playCoachBestDemo() {
    if (this.coachState.demoTimer) clearTimeout(this.coachState.demoTimer);
    const sim = this.game.clone();
    const seq = [];
    for (let step = 1; step <= 4; step++) {
      const m = await this.engine.pickMove(sim, sim.turn);
      if (m.pass) break;
      const color = sim.turn;
      const res = sim.play(m.x, m.y, color);
      if (!res.legal) break;
      seq.push({ x: m.x, y: m.y, color, step });
    }
    if (seq.length === 0) return;

    const shown = [];
    let i = 0;
    const tick = () => {
      if (i >= seq.length) return;
      shown.push(seq[i]);
      this.boardView.setOverlays({ demoMoves: [...shown] });
      this.sound.play('stone');
      i++;
      this.coachState.demoTimer = setTimeout(tick, 620);
    };
    this.showToast('演示推荐路线的后续 4 手变化');
    tick();
  }

  async handleUndoClick() {
    if (this.mode === 'guided') {
      this.guidedCoach.undoStep();
    } else if (this.mode === 'coach') {
      if (this.coachState.aiThinking) return;
      if (this.coachState.pendingBlunder) {
        this.game.undo();
        this.coachState.pendingBlunder = null;
      } else if (this.game.moves.length >= 2) {
        this.game.undo();
        this.game.undo();
      } else if (this.game.moves.length === 1) {
        this.game.undo();
      }
      this.boardView.setOverlays({ demoMoves: [] });
      this.boardView.render();
      await this._refreshCoachRecommendations();
      this.renderCoachPanel();
    } else if (this.mode === 'sandbox') {
      if (this.sandboxState.branchMode) {
        if (this.game.moves.length > this.sandboxState.branchStartCursor) {
          this.game.undo();
          if (this.game.moves.length > this.sandboxState.branchStartCursor) this.game.undo();
          this.boardView.render();
          this.renderSandboxPanel();
        }
      } else {
        this._sandboxGoTo(this.sandboxState.cursor - 1);
      }
    }
  }

  handleResetClick() {
    if (this.mode === 'guided') {
      this.startGuidedMode(0);
    } else if (this.mode === 'coach') {
      this.startCoachMode(false);
    } else if (this.mode === 'sandbox') {
      this._sandboxGoTo(0);
    }
  }

  async handlePassClick() {
    if (this.mode !== 'coach' || this.coachState.gameOver || this.coachState.aiThinking || this.game.turn !== BLACK) return;
    this.game.pass(BLACK);
    this.showToast('黑棋停一手');
    if (this.game.consecutivePasses >= 2) {
      const sc = this.game.estimateScore();
      this.coachState.gameOver = {
        reason: 'pass',
        winner: sc.leader,
        summary: `双方连续停一手，终局点目：黑 ${sc.blackArea} 目 vs 白 ${sc.whiteTotal.toFixed(1)} 目（含贴目 ${sc.komi}），${sc.leader === BLACK ? '黑棋' : '白棋'}胜约 ${sc.margin.toFixed(1)} 目！`
      };
      this.boardView.clearOverlays();
      this.renderCoachPanel();
      return;
    }
    await this._triggerCoachAiReply();
  }

  handleResignClick() {
    if (this.mode !== 'coach' || this.coachState.gameOver) return;
    if (this.coachState.demoTimer) {
      clearTimeout(this.coachState.demoTimer);
      this.coachState.demoTimer = null;
    }
    this.coachState.aiThinking = false;
    this.coachState.pendingBlunder = null;
    const sc = this.game.estimateScore();
    this.coachState.gameOver = {
      reason: 'resign',
      winner: WHITE,
      summary: `已认输（共走 ${this.game.moves.length} 手，终局估算黑 ${sc.blackArea} 目 vs 白 ${sc.whiteTotal.toFixed(1)} 目）。围棋进步最快的方式就是多下多复盘，随时可以再来一局！`
    };
    this.boardView.clearOverlays();
    this.renderCoachPanel();
    this.showToast('黑方已认输');
  }

  handleExportSgf() {
    const sgf = exportSGF(this.game, { title: `LearnGO ${this.game.size}x${this.game.size}` });
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(sgf)
        .then(() => this.showToast('已复制 SGF 棋谱到剪贴板！'))
        .catch(() => window.prompt('复制以下 SGF 棋谱：', sgf));
    } else {
      window.prompt('复制以下 SGF 棋谱：', sgf);
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.learnGO = new LearnGOApp();
});
