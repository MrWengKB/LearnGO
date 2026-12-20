/**
 * LearnGO - SGF Parser, Exporter & Built-in Beginner Library (sgf.js)
 */

import { BLACK, WHITE, sgfToXY, xyToSgf, xyToCoord } from './rules.js';

/**
 * Parse a standard SGF string into { meta, moves }.
 * Supports main-line moves with comments (C[...]) and basic properties.
 */
export function parseSGF(sgfText) {
  const meta = {
    size: 9,
    title: '导入棋谱',
    black: '黑方',
    white: '白方',
    komi: 5.5,
    result: '',
    description: ''
  };
  const moves = [];

  if (!sgfText || typeof sgfText !== 'string') {
    return { meta, moves };
  }

  // Extract main branch (ignore nested sub-variations in parentheses after root)
  let depth = 0;
  let inBracket = false;
  let escaped = false;
  let mainLine = '';
  let rootEnded = false;

  for (let i = 0; i < sgfText.length; i++) {
    const ch = sgfText[i];
    if (inBracket) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === ']') {
        inBracket = false;
      }
      if (depth === 1) mainLine += ch;
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      if (depth === 1) mainLine += ch;
    } else if (ch === '(') {
      depth++;
      if (depth === 1 && !rootEnded) mainLine += ch;
    } else if (ch === ')') {
      if (depth === 1) rootEnded = true;
      depth--;
    } else if (depth === 1) {
      mainLine += ch;
    }
  }

  // Split nodes by ';' outside brackets
  const nodes = [];
  let cur = '';
  inBracket = false;
  escaped = false;
  for (let i = 0; i < mainLine.length; i++) {
    const ch = mainLine[i];
    if (inBracket) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === ']') {
        inBracket = false;
      }
      cur += ch;
    } else {
      if (ch === '[') {
        inBracket = true;
        cur += ch;
      } else if (ch === ';') {
        if (cur.trim()) nodes.push(cur.trim());
        cur = '';
      } else if (ch !== '(' && ch !== ')') {
        cur += ch;
      }
    }
  }
  if (cur.trim()) nodes.push(cur.trim());

  // Parse properties per node
  const propRegex = /([A-Z]+)((?:\[(?:\\.|[^\]])*\])+)/g;
  const valRegex = /\[((?:\\.|[^\]])*)\]/g;

  nodes.forEach((nodeStr, idx) => {
    const props = {};
    let m;
    while ((m = propRegex.exec(nodeStr)) !== null) {
      const key = m[1];
      const vals = [];
      let vm;
      while ((vm = valRegex.exec(m[2])) !== null) {
        vals.push(vm[1].replace(/\\(.)/g, '$1'));
      }
      props[key] = vals.length === 1 ? vals[0] : vals;
    }

    if (idx === 0) {
      if (props.SZ) meta.size = parseInt(props.SZ, 10) || 9;
      if (props.GN) meta.title = props.GN;
      if (props.PB) meta.black = props.PB;
      if (props.PW) meta.white = props.PW;
      if (props.KM) meta.komi = parseFloat(props.KM) || 5.5;
      if (props.RE) meta.result = props.RE;
      if (props.C) meta.description = Array.isArray(props.C) ? props.C.join('\n') : props.C;
    }

    const comment = props.C ? (Array.isArray(props.C) ? props.C.join('\n') : props.C) : '';

    if (props.B !== undefined) {
      const raw = Array.isArray(props.B) ? props.B[0] : props.B;
      const pt = sgfToXY(raw, meta.size);
      moves.push({
        color: BLACK,
        x: pt.pass ? -1 : pt.x,
        y: pt.pass ? -1 : pt.y,
        pass: !!pt.pass,
        coord: pt.pass ? 'PASS' : xyToCoord(pt.x, pt.y, meta.size),
        comment
      });
    } else if (props.W !== undefined) {
      const raw = Array.isArray(props.W) ? props.W[0] : props.W;
      const pt = sgfToXY(raw, meta.size);
      moves.push({
        color: WHITE,
        x: pt.pass ? -1 : pt.x,
        y: pt.pass ? -1 : pt.y,
        pass: !!pt.pass,
        coord: pt.pass ? 'PASS' : xyToCoord(pt.x, pt.y, meta.size),
        comment
      });
    }
  });

  return { meta, moves };
}

/**
 * Export a GoGame instance to SGF string.
 */
export function exportSGF(game, meta = {}) {
  const title = meta.title || 'LearnGO 对局记录';
  const komi = game.size === 9 ? 5.5 : 6.5;
  let sgf = `(;GM[1]FF[4]CA[UTF-8]AP[LearnGO]SZ[${game.size}]KM[${komi}]GN[${title}]PB[黑方]PW[白方]`;
  for (const m of game.moves) {
    const tag = m.color === BLACK ? 'B' : 'W';
    const val = m.pass ? '' : xyToSgf(m.x, m.y);
    sgf += `;${tag}[${val}]`;
  }
  sgf += ')';
  return sgf;
}

/**
 * Built-in curated beginner SGF library for Sandbox Mode (模式三).
 */
export const BUILTIN_SGFS = [
  {
    id: 'sgf-9x9-golden-corner',
    size: 9,
    title: '9×9 经典入门：从占角到中盘定型',
    subtitle: '手把手看懂 9 路小棋盘如何从开局走到收官',
    sgf: `(;GM[1]FF[4]SZ[9]KM[5.5]GN[9×9 经典入门：从占角到中盘定型]PB[新手黑棋]PW[教练白棋]C[这是一盘标准的 9×9 入门教学示范局，展示如何从占角开始，逐步联络成片并平稳过渡到中盘。]
;B[ee]C[第 1 手：9×9 棋盘空间紧凑，黑棋先占天元（E5），辐射四面八方，是最常见的 9 路开局之一。]
;W[cg]C[第 2 手：白棋占据左下角星位（C3），先捞角地——“金角”原则！]
;B[gc]C[第 3 手：黑棋马上占据右上角星位（G7），与天元形成斜向呼应。]
;W[gg]C[第 4 手：白棋占右下角星位（G3），准备和左下角遥相呼应围住下边。]
;B[cc]C[第 5 手：黑棋占左上角星位（C7），这样黑棋占领了上方两个角和中腹，格局非常舒展。]
;W[eg]C[第 6 手：白棋在 E3 拆边，把左下角和右下角连成一整片“下边阵地”！这就是从“几个子变成一大片”的关键一手。]
;B[ce]C[第 7 手：黑棋在 C5 跳出，一边连结左上角，一边限制白棋向左边发展。]
;W[df]C[第 8 手：白棋在 D4 小尖，既补强左下角，又顺势威胁黑棋中腹和左边的联络。]
;B[de]C[第 9 手：黑棋在 D5 贴住，把左上角、左边和中腹的天元牢牢连成一个整体！]
;W[fg]C[第 10 手：白棋在 F3 补强下边阵地，巩固实地，防止黑棋打入。]
;B[ge]C[第 11 手：黑棋在 G5 拆边，把右上角和中腹连起来，同时压缩白棋右边空间。]
;W[gf]C[第 12 手：白棋在 G4 顶住，守住右下角和右边的边界。]
;B[fe]C[第 13 手：黑棋在 F5 连回，厚实无比，中腹和上方已经形成一大片稳定的黑棋领地。]
;W[cf]C[第 14 手：白棋在 C4 扳，争夺左边边界，同时试探黑棋的应对。]
;B[bf]C[第 15 手：黑棋在 B4 挡住，不让白棋轻松渗透进左边。]
;W[bg]C[第 16 手：白棋在 B3 退回，守住左下角实地，双方在左边和平定型。]
;B[be]C[第 17 手：黑棋在 B5 补好断点，棋形非常扎实。]
;W[hf]C[第 18 手：白棋在 H4 扳，抢占右边的大官子。]
;B[he]C[第 19 手：黑棋在 H5 挡住，牢牢守住右上角地盘。]
;W[ef]C[第 20 手：白棋在 E4 补住中央的薄味，双方边界基本划分清楚，顺利进入官子阶段！])`
  },
  {
    id: 'sgf-13x13-side-connect',
    size: 13,
    title: '13×13 进阶谱：挂角、拆边与大场连接',
    subtitle: '体会从“占角”过渡到“连成边路阵列”的节奏',
    sgf: `(;GM[1]FF[4]SZ[13]KM[6.5]GN[13×13 进阶谱：挂角、拆边与大场连接]PB[进阶黑棋]PW[教练白棋]C[13×13 棋盘既有清晰的角和边，又不会像 19 路那么庞大，最适合练习“占角→挂角→拆边连片”。]
;B[jj]C[第 1 手：黑棋占右下角星位（K4），金角第一步。]
;W[dd]C[第 2 手：白棋占左上角星位（D10），双方各自先占一个大角。]
;B[dj]C[第 3 手：黑棋占左下角星位（D4），与右下角遥相呼应，准备经营下边。]
;W[jd]C[第 4 手：白棋占右上角星位（K10），形成对称的“二连星”布局。]
;B[gj]C[第 5 手：黑棋在 G4 拆边！这一手把左下角和右下角连成一片，下边立刻变成黑棋的大模样。]
;W[gd]C[第 6 手：白棋有样学样，在 G10 拆边，把上方两个角连起来，双方形成上下对峙。]
;B[cf]C[第 7 手：黑棋在 C8 挂角兼扩张左边，主动打破平衡，同时为左下角提供外援。]
;W[fc]C[第 8 手：白棋在 F11 小飞守角，巩固上方实地，避免被黑棋打入。]
;B[cg]C[第 9 手：黑棋在 C7 顺势向左边伸展，和左下角 D4 形成“二间拆”级别的呼应。]
;W[kf]C[第 10 手：白棋在 L8 挂角/扩张右边，阻止黑棋把右边也围起来。]
;B[jg]C[第 11 手：黑棋在 K7 跳起，既守住了右下角外围，又把阵地向中腹推进。]
;W[jf]C[第 12 手：白棋在 K8 贴住，准备在右边站稳脚跟。]
;B[ig]C[第 13 手：黑棋在 J7 长出，棋形舒展，把中腹和下边连成厚壁。]
;W[df]C[第 14 手：白棋在 D8 飞出，照顾左上角并限制黑棋左边发展。]
;B[dg]C[第 15 手：黑棋在 D7 靠住反击，保证左边黑棋联络通畅。]
;W[ef]C[第 16 手：白棋在 E8 长出，加强自身棋形并指向中腹。]
;B[eg]C[第 17 手：黑棋在 E7 跟着长，双方各自形成完整阵营，平稳过渡到中盘！])`
  },
  {
    id: 'sgf-19x19-sanrensei',
    size: 19,
    title: '19×19 经典布局：星小目与三连星',
    subtitle: '最适合新手的 19 路大盘布局思路：金角银边草肚皮',
    sgf: `(;GM[1]FF[4]SZ[19]KM[6.5]GN[19×19 经典布局：星小目与三连星]PB[黑棋]PW[白棋]C[这是一盘经典的 19×19 教学布局谱，清晰演示占角、小飞守角、挂角定式与拆边连片的标准流程。]
;B[pd]C[第 1 手：黑棋占据右上角星位（Q16），视野开阔，兼顾角地与外势。]
;W[dd]C[第 2 手：白棋占据左上角星位（D16），各自先占金角。]
;B[pq]C[第 3 手：黑棋占据右下角星位（Q4），准备在右边形成呼应。]
;W[dp]C[第 4 手：白棋占据左下角星位（D4），四角全部归属完毕。]
;B[pj]C[第 5 手：黑棋在 Q10 占领右边星位！与 Q16、Q4 组成著名的“三连星”，把整条右边连成壮观的大模样。]
;W[fq]C[第 6 手：白棋在 F3 小飞守角，先稳稳把左下角的实地收入囊中。]
;B[cf]C[第 7 手：黑棋在 C14 挂左上白角！既压缩白棋，又试探白棋的应手。]
;W[fc]C[第 8 手：白棋在 F17 小飞应，守住角部实地，是星位挂角最经典、最稳健的定式应手。]
;B[bd]C[第 9 手：黑棋在 B16 拆边安定（或选择 C10 拆边），先在左边稳住阵脚。]
;W[dj]C[第 10 手：白棋在 D10 拆边！把左上角和左下角连成一整条左边阵地，这就是“银边”的价值。]
;B[nq]C[第 11 手：黑棋在 O3 小飞守住右下角，既护角又向下边伸展。]
;W[qf]C[第 12 手：白棋在 R14 挂右上黑角，试图限制黑棋三连星的宏大阵势。]
;B[nc]C[第 13 手：黑棋在 O17 小飞应，牢牢守住右上角并向上边扩张。]
;W[rd]C[第 14 手：白棋在 S16 托/试应手或拆边，这里白棋选择先在角边试探。]
;B[qc]C[第 15 手：黑棋在 R17 稳健挡住，角地稳如泰山。]
;W[qi]C[第 16 手：白棋在 R11 拆边，在右边黑棋阵势中成功安家，双方布局完美收官，即将进入中盘较量！])`
  }
];
