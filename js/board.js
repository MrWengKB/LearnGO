/**
 * LearnGO - High-DPI Wood-Grain Go Board Renderer & Interaction (board.js)
 * Renders kaya wood grain, grid lines, star points, coordinates, 3D stones,
 * move numbers, influence/territory overlay, connection lines, phase focus mask,
 * recommendation markers, and touch-friendly placement confirmation.
 */

import { BLACK, WHITE, EMPTY, getStarPoints } from './rules.js';

const COL_LABELS = 'ABCDEFGHJKLMNOPQRST';

export class GoBoardView {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onIntersectionClick = options.onIntersectionClick || (() => {});
    this.onHoverChange = options.onHoverChange || (() => {});

    this.game = null;
    this.hoverPt = null; // { x, y }
    this.pendingTouchPt = null; // Mobile tap-to-confirm point

    // Visual layers
    this.layers = {
      showHints: true,
      showMoveNumbers: false,
      showInfluence: false,
      showConnections: true,
      showCoords: true,
      touchConfirm: false
    };

    // Overlay data set by Coach / App
    this.overlays = {
      recommendations: [], // { x, y, type: 'best'|'good'|'vulgar'|'mistake', label, reason }
      focusMask: null,     // Function (x, y) => boolean (true = highlighted active zone)
      demoMoves: [],       // Ghost/preview sequence: { x, y, color, step }
      highlightPoints: [], // { x, y, color, pulse }
      weakPoints: []       // { x, y, label }
    };

    // Cached layout metrics & offscreen static board cache (prevents flicker)
    this.metrics = { width: 500, height: 500, padding: 36, cellSize: 50, dpr: 1 };
    this.woodPatternCanvas = null;
    this.staticBoardCanvas = null;
    this.staticCacheKey = '';

    this._bindEvents();
    this._setupResizeObserver();
  }

  setGame(game) {
    this.game = game;
    this.pendingTouchPt = null;
    this.render();
  }

  setLayers(partial) {
    Object.assign(this.layers, partial);
    this.render();
  }

  setOverlays(partial) {
    Object.assign(this.overlays, partial);
    this.render();
  }

  clearOverlays() {
    this.overlays = {
      recommendations: [],
      focusMask: null,
      demoMoves: [],
      highlightPoints: [],
      weakPoints: []
    };
    this.pendingTouchPt = null;
    this.render();
  }

  _setupResizeObserver() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(() => {
      this.resize();
    });
    ro.observe(parent);
    this.resize();
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const cssSize = Math.max(260, Math.floor(Math.min(rect.width, rect.height || rect.width)));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(cssSize * dpr);
    const targetH = Math.floor(cssSize * dpr);

    const size = this.game ? this.game.size : 9;
    const padding = Math.round(cssSize * (size === 19 ? 0.068 : 0.088));
    const gridSpan = cssSize - padding * 2;
    const cellSize = gridSpan / (size - 1);

    const dimensionsChanged = this.canvas.width !== targetW || this.canvas.height !== targetH;

    this.metrics = { width: cssSize, height: cssSize, padding, cellSize, dpr };

    if (dimensionsChanged) {
      this.canvas.style.width = `${cssSize}px`;
      this.canvas.style.height = `${cssSize}px`;
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      this._generateWoodTexture(cssSize);
      this.staticCacheKey = '';
    }
    this.render();
  }

  /**
   * Generate a warm kaya-wood texture offscreen once per resize.
   */
  _generateWoodTexture(size) {
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const c = off.getContext('2d');

    // Warm golden-amber base gradient
    const grad = c.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#e3be84');
    grad.addColorStop(0.45, '#d9ae6f');
    grad.addColorStop(1, '#cba05e');
    c.fillStyle = grad;
    c.fillRect(0, 0, size, size);

    // Subtle organic wood grain streaks
    c.save();
    for (let i = 0; i < size; i += 2) {
      const wave = Math.sin(i * 0.045) * 6 + Math.cos(i * 0.013) * 10;
      const alpha = 0.025 + ((Math.sin(i * 0.19) + 1) * 0.015);
      c.strokeStyle = i % 4 === 0 ? `rgba(128, 78, 28, ${alpha})` : `rgba(255, 236, 198, ${alpha * 0.8})`;
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(0, i);
      c.bezierCurveTo(size * 0.33, i + wave, size * 0.66, i - wave * 0.7, size, i + wave * 0.3);
      c.stroke();
    }
    c.restore();

    // Soft inner bevel vignette
    const bevel = c.createRadialGradient(size / 2, size / 2, size * 0.35, size / 2, size / 2, size * 0.72);
    bevel.addColorStop(0, 'rgba(255,255,255,0)');
    bevel.addColorStop(1, 'rgba(92, 54, 18, 0.14)');
    c.fillStyle = bevel;
    c.fillRect(0, 0, size, size);

    this.woodPatternCanvas = off;
  }

  _bindEvents() {
    const getGridPoint = (clientX, clientY) => {
      if (!this.game) return null;
      const rect = this.canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const { padding, cellSize } = this.metrics;
      const gx = Math.round((px - padding) / cellSize);
      const gy = Math.round((py - padding) / cellSize);
      if (gx < 0 || gx >= this.game.size || gy < 0 || gy >= this.game.size) return null;
      const cx = padding + gx * cellSize;
      const cy = padding + gy * cellSize;
      if (Math.hypot(px - cx, py - cy) > cellSize * 0.48) return null;
      return { x: gx, y: gy };
    };

    this.canvas.addEventListener('mousemove', (e) => {
      const pt = getGridPoint(e.clientX, e.clientY);
      const changed =
        (pt === null && this.hoverPt !== null) ||
        (pt !== null && (this.hoverPt === null || pt.x !== this.hoverPt.x || pt.y !== this.hoverPt.y));
      if (changed) {
        this.hoverPt = pt;
        this.onHoverChange(pt);
        this.render();
      }
    });

    this.canvas.addEventListener('mouseleave', () => {
      if (this.hoverPt) {
        this.hoverPt = null;
        this.onHoverChange(null);
        this.render();
      }
    });

    this.canvas.addEventListener('click', (e) => {
      const pt = getGridPoint(e.clientX, e.clientY);
      if (!pt) return;

      // Only require two taps when user explicitly turns on "二次点击确认"
      if (this.layers.touchConfirm) {
        if (this.pendingTouchPt && this.pendingTouchPt.x === pt.x && this.pendingTouchPt.y === pt.y) {
          this.pendingTouchPt = null;
          this.onIntersectionClick(pt.x, pt.y);
        } else {
          this.pendingTouchPt = pt;
          this.render();
        }
      } else {
        this.pendingTouchPt = null;
        this.onIntersectionClick(pt.x, pt.y);
      }
    });
  }

  xyToPixel(x, y) {
    const { padding, cellSize } = this.metrics;
    return {
      px: padding + x * cellSize,
      py: padding + y * cellSize
    };
  }

  _ensureStaticBoardCache() {
    const { width, height, dpr } = this.metrics;
    const size = this.game.size;
    const key = `${width}x${height}_${dpr}_${size}_${this.layers.showCoords}`;
    if (this.staticBoardCanvas && this.staticCacheKey === key) return;

    const off = document.createElement('canvas');
    off.width = Math.floor(width * dpr);
    off.height = Math.floor(height * dpr);
    const octx = off.getContext('2d');
    octx.save();
    octx.scale(dpr, dpr);

    if (this.woodPatternCanvas) {
      octx.drawImage(this.woodPatternCanvas, 0, 0, width, height);
    } else {
      octx.fillStyle = '#dcb578';
      octx.fillRect(0, 0, width, height);
    }
    this._drawGrid(octx);
    if (this.layers.showCoords) {
      this._drawCoordinates(octx);
    }
    octx.restore();

    this.staticBoardCanvas = off;
    this.staticCacheKey = key;
  }

  render() {
    if (!this.game) return;
    const { width, height, dpr } = this.metrics;
    const size = this.game.size;
    const targetPadding = Math.round(width * (size === 19 ? 0.068 : 0.088));
    const targetCell = (width - targetPadding * 2) / (size - 1);
    this.metrics.padding = targetPadding;
    this.metrics.cellSize = targetCell;

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);

    const hasUnderGridLayers = this.layers.showInfluence || !!this.overlays.focusMask;

    if (!hasUnderGridLayers) {
      // Fast zero-flicker blit of cached wood + grid + coords
      this._ensureStaticBoardCache();
      ctx.drawImage(this.staticBoardCanvas, 0, 0, width, height);
    } else {
      // 1. Wood background
      if (this.woodPatternCanvas) {
        ctx.drawImage(this.woodPatternCanvas, 0, 0, width, height);
      } else {
        ctx.fillStyle = '#dcb578';
        ctx.fillRect(0, 0, width, height);
      }

      // 2. Influence / territory overlay (under grid lines for cleanliness)
      if (this.layers.showInfluence) {
        this._drawInfluenceLayer(ctx);
      }

      // 3. Phase 1 Focus Mask (softly dims non-focus intersections)
      if (this.overlays.focusMask) {
        this._drawFocusMask(ctx);
      }

      // 4. Grid lines & Star points
      this._drawGrid(ctx);

      // 5. Connection lines (only when enabled, e.g. Guided Mode)
      if (this.layers.showInfluence && this.layers.showConnections) {
        this._drawConnectionLines(ctx);
      }

      // 6. Coordinates
      if (this.layers.showCoords) {
        this._drawCoordinates(ctx);
      }
    }

    // 7. Stones
    this._drawStones(ctx);

    // 8. Demo variation overlay stones (if playing a follow-up demo)
    if (this.overlays.demoMoves && this.overlays.demoMoves.length > 0) {
      this._drawDemoMoves(ctx);
    }

    // 9. Recommendation dots
    if (this.layers.showHints && this.overlays.recommendations.length > 0) {
      this._drawRecommendations(ctx);
    }

    // 10. Weak point callouts
    if (this.overlays.weakPoints && this.overlays.weakPoints.length > 0) {
      this._drawWeakPoints(ctx);
    }

    // 11. Hover preview / Touch confirm stone
    const previewPt = this.pendingTouchPt || this.hoverPt;
    if (previewPt && this.game.get(previewPt.x, previewPt.y) === EMPTY) {
      const allowedByMask = !this.overlays.focusMask || this.overlays.focusMask(previewPt.x, previewPt.y);
      if (allowedByMask) {
        this._drawHoverGhost(ctx, previewPt.x, previewPt.y, !!this.pendingTouchPt);
      }
    }

    ctx.restore();
  }

  _drawInfluenceLayer(ctx) {
    const inf = this.game.computeInfluence();
    const { cellSize } = this.metrics;
    const size = this.game.size;
    const half = cellSize * 0.52;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const val = inf[this.game.idx(x, y)];
        if (Math.abs(val) < 0.16) continue;
        const { px, py } = this.xyToPixel(x, y);
        const alpha = Math.min(0.36, (Math.abs(val) - 0.14) * 0.45);
        ctx.fillStyle = val > 0
          ? `rgba(28, 37, 48, ${alpha})`
          : `rgba(255, 253, 246, ${alpha * 1.25})`;
        ctx.beginPath();
        ctx.roundRect(px - half, py - half, half * 2, half * 2, cellSize * 0.22);
        ctx.fill();
      }
    }
  }

  _drawConnectionLines(ctx) {
    const lines = this.game.findConnectionLines();
    ctx.save();
    for (const ln of lines) {
      const p1 = this.xyToPixel(ln.x1, ln.y1);
      const p2 = this.xyToPixel(ln.x2, ln.y2);
      ctx.beginPath();
      ctx.moveTo(p1.px, p1.py);
      ctx.lineTo(p2.px, p2.py);
      ctx.setLineDash(ln.strong ? [] : [5, 5]);
      ctx.lineWidth = ln.strong ? 2.6 : 2.0;
      ctx.strokeStyle = ln.color === BLACK
        ? 'rgba(30, 41, 59, 0.45)'
        : 'rgba(255, 255, 255, 0.72)';
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawFocusMask(ctx) {
    const size = this.game.size;
    const { cellSize } = this.metrics;
    const half = cellSize * 0.51;
    ctx.save();
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!this.overlays.focusMask(x, y)) {
          const { px, py } = this.xyToPixel(x, y);
          ctx.fillStyle = 'rgba(78, 52, 24, 0.26)';
          ctx.fillRect(px - half, py - half, half * 2, half * 2);
        }
      }
    }
    ctx.restore();
  }

  _drawGrid(ctx) {
    const size = this.game.size;
    const { padding, cellSize } = this.metrics;
    const end = padding + (size - 1) * cellSize;

    ctx.save();
    ctx.strokeStyle = 'rgba(46, 31, 14, 0.78)';

    for (let i = 0; i < size; i++) {
      const pos = padding + i * cellSize;
      const isEdge = i === 0 || i === size - 1;
      ctx.lineWidth = isEdge ? 1.5 : 1.0;

      // Vertical
      ctx.beginPath();
      ctx.moveTo(pos, padding);
      ctx.lineTo(pos, end);
      ctx.stroke();

      // Horizontal
      ctx.beginPath();
      ctx.moveTo(padding, pos);
      ctx.lineTo(end, pos);
      ctx.stroke();
    }

    // Star points (hoshi)
    const stars = getStarPoints(size);
    const starRadius = Math.max(2.6, Math.min(4.4, cellSize * 0.11));
    ctx.fillStyle = '#2a1c0d';
    for (const sp of stars) {
      const { px, py } = this.xyToPixel(sp.x, sp.y);
      ctx.beginPath();
      ctx.arc(px, py, starRadius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawCoordinates(ctx) {
    const size = this.game.size;
    const { padding, cellSize } = this.metrics;
    const fontSize = Math.max(9, Math.min(12, Math.round(cellSize * 0.34)));

    ctx.save();
    ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(72, 46, 20, 0.75)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const offset = Math.max(12, padding * 0.46);
    const end = padding + (size - 1) * cellSize;

    for (let i = 0; i < size; i++) {
      const pos = padding + i * cellSize;
      const colLabel = COL_LABELS[i];
      const rowLabel = String(size - i);

      // Top & Bottom letters
      ctx.fillText(colLabel, pos, padding - offset);
      ctx.fillText(colLabel, pos, end + offset);

      // Left & Right numbers
      ctx.fillText(rowLabel, padding - offset, pos);
      ctx.fillText(rowLabel, end + offset, pos);
    }
    ctx.restore();
  }

  _drawStone(ctx, px, py, color, radius, alpha = 1.0) {
    ctx.save();
    ctx.globalAlpha = alpha;

    // Soft drop shadow
    ctx.beginPath();
    ctx.arc(px + radius * 0.09, py + radius * 0.12, radius * 0.99, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(28, 18, 8, 0.32)';
    ctx.fill();

    // Stone body with realistic radial lighting
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    const grad = ctx.createRadialGradient(
      px - radius * 0.32,
      py - radius * 0.34,
      radius * 0.08,
      px,
      py,
      radius
    );

    if (color === BLACK) {
      grad.addColorStop(0, '#555b66');
      grad.addColorStop(0.32, '#24272d');
      grad.addColorStop(1, '#0d0f12');
    } else {
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.55, '#f4f1ea');
      grad.addColorStop(1, '#d2cdc1');
    }
    ctx.fillStyle = grad;
    ctx.fill();

    if (color === WHITE) {
      ctx.lineWidth = 0.7;
      ctx.strokeStyle = 'rgba(120, 110, 96, 0.45)';
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawStones(ctx) {
    const size = this.game.size;
    const { cellSize } = this.metrics;
    const radius = cellSize * 0.465;
    const lastMove = this.game.getLastMove();

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const c = this.game.get(x, y);
        if (c === EMPTY) continue;
        const { px, py } = this.xyToPixel(x, y);
        this._drawStone(ctx, px, py, c, radius, 1.0);

        const moveNum = this.game.moveNumberGrid[this.game.idx(x, y)];
        const isLast = lastMove && !lastMove.pass && lastMove.x === x && lastMove.y === y;

        if (this.layers.showMoveNumbers && moveNum > 0) {
          ctx.save();
          const fSize = Math.max(9, Math.round(radius * (moveNum >= 100 ? 0.72 : 0.88)));
          ctx.font = `700 ${fSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isLast
            ? '#ef4444'
            : (c === BLACK ? '#f8fafc' : '#1e293b');
          ctx.fillText(String(moveNum), px, py + 0.5);
          ctx.restore();
        } else if (isLast) {
          // Classic subtle ring on the latest move
          ctx.save();
          ctx.beginPath();
          ctx.arc(px, py, radius * 0.36, 0, Math.PI * 2);
          ctx.lineWidth = Math.max(1.8, radius * 0.13);
          ctx.strokeStyle = c === BLACK ? '#fbbf24' : '#dc2626';
          ctx.stroke();
          ctx.restore();
        }
      }
    }
  }

  _drawDemoMoves(ctx) {
    const { cellSize } = this.metrics;
    const radius = cellSize * 0.465;

    for (const dm of this.overlays.demoMoves) {
      const { px, py } = this.xyToPixel(dm.x, dm.y);
      this._drawStone(ctx, px, py, dm.color, radius, 0.92);

      // Draw step badge (1, 2, 3...)
      ctx.save();
      const fSize = Math.max(10, Math.round(radius * 0.92));
      ctx.font = `700 ${fSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = dm.color === BLACK ? '#fde047' : '#b91c1c';
      ctx.fillText(String(dm.step), px, py + 0.5);

      // Dashed ring indicating demo preview
      ctx.beginPath();
      ctx.arc(px, py, radius * 0.96, 0, Math.PI * 2);
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#0ea5e9';
      ctx.stroke();
      ctx.restore();
    }
  }

  _drawRecommendations(ctx) {
    const { cellSize } = this.metrics;
    const r = Math.max(7, cellSize * 0.3);

    for (const rec of this.overlays.recommendations) {
      if (this.game.get(rec.x, rec.y) !== EMPTY) continue;
      const { px, py } = this.xyToPixel(rec.x, rec.y);

      let fill = 'rgba(22, 163, 74, 0.88)';   // best (green)
      let ring = 'rgba(22, 163, 74, 0.32)';
      if (rec.type === 'good') {
        fill = 'rgba(217, 119, 6, 0.86)';     // second choice (amber)
        ring = 'rgba(217, 119, 6, 0.28)';
      } else if (rec.type === 'vulgar') {
        fill = 'rgba(234, 88, 12, 0.86)';     // vulgar (orange)
        ring = 'rgba(234, 88, 12, 0.28)';
      } else if (rec.type === 'mistake') {
        fill = 'rgba(220, 38, 38, 0.86)';     // mistake (red)
        ring = 'rgba(220, 38, 38, 0.28)';
      } else if (rec.type === 'neutral') {
        fill = 'rgba(37, 99, 235, 0.86)';     // blind choice A/B/C (indigo-blue)
        ring = 'rgba(37, 99, 235, 0.26)';
      }

      ctx.save();
      // Outer halo
      ctx.beginPath();
      ctx.arc(px, py, r * 1.38, 0, Math.PI * 2);
      ctx.fillStyle = ring;
      ctx.fill();

      // Core dot
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Short tag inside dot
      const tag = rec.badge || (rec.type === 'best' ? '优' : rec.type === 'good' ? '佳' : '');
      if (tag) {
        ctx.font = `700 ${Math.max(9, Math.round(r * 1.05))}px -apple-system, BlinkMacSystemFont, sans-serif`;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(tag, px, py + 0.5);
      }
      ctx.restore();
    }
  }

  _drawWeakPoints(ctx) {
    const { cellSize } = this.metrics;
    const r = Math.max(6, cellSize * 0.25);
    ctx.save();
    for (const wp of this.overlays.weakPoints) {
      const { px, py } = this.xyToPixel(wp.x, wp.y);
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawHoverGhost(ctx, x, y, isPendingTouch) {
    const { px, py } = this.xyToPixel(x, y);
    const radius = this.metrics.cellSize * 0.45;
    this._drawStone(ctx, px, py, this.game.turn, radius, isPendingTouch ? 0.65 : 0.42);

    if (isPendingTouch) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, radius * 1.15, 0, Math.PI * 2);
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#16a34a';
      ctx.stroke();
      ctx.restore();
    }
  }
}
