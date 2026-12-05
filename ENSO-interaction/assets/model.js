/**
 * ENSO 教学模型 —— 纯函数，零依赖（不引用 Cesium，也不碰 DOM）。
 *
 * 设计要点：
 *   整个页面只有一个主控参数 ΔT ——「赤道太平洋东西温差」，
 *   三态（常年 / 厄尔尼诺 / 拉尼娜）只是 ΔT 的三个预设值。
 *   所有视觉量（海温、色斑、环流强度、上升支位置、温跃层深度……）
 *   都是 ΔT 的连续函数，所以拖动滑块时页面不会跳变。
 *
 * 物理取向：
 *   沃克环流由东西温差驱动，所以「滑温差」才是因 → 果。
 *   x = -1 强厄尔尼诺（温差小）…… x = +1 强拉尼娜（温差大）
 */

export const DT_MIN = 1.5;      // ℃  强厄尔尼诺
export const DT_MAX = 7.5;      // ℃  强拉尼娜
export const DT_NORMAL = 4.5;   // ℃  常年
export const DT_SPAN = 3.0;     // ℃  从常年到极端

/** 剖面经度范围（展开经度，100°E → 285°E ≡ 75°W）
 *  西端取 100°E 是为了让强拉尼娜时西退到印尼的上升支仍落在图内。 */
export const LON_WEST = 100;
export const LON_EAST = 285;

/** 常年海温基准 */
export const EAST_BASE_T = 24.75;
export const WEST_BASE_T = 29.25;

/** 三个预设档位（UI 按钮顺序） */
export const PRESETS = [
  { id: 'normal', dt: DT_NORMAL, label: '常年态', sub: '东西温差 4.5℃' },
  { id: 'elnino', dt: DT_MIN,    label: '厄尔尼诺', sub: '温差变小' },
  { id: 'lanina', dt: DT_MAX,    label: '拉尼娜',   sub: '温差变大' },
];

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/**
 * 由 ΔT 导出全部状态量。
 * @param {number} dtInput 赤道太平洋东西温差（℃）
 */
export function derive(dtInput) {
  const dt = clamp(Number(dtInput) || DT_NORMAL, DT_MIN, DT_MAX);
  const x = (dt - DT_NORMAL) / DT_SPAN;          // -1 强厄尔尼诺 … +1 强拉尼娜

  // —— 海温 ——
  const eastAnom = -1.5 * x;
  const westAnom = 1.5 * x;
  const eastT = EAST_BASE_T + eastAnom;
  const westT = WEST_BASE_T + westAnom;

  // —— 大气 ——
  const walker   = clamp(1 + 0.62 * x, 0.30, 1.70);   // 沃克环流强度（常年 = 1）
  const trade    = clamp(1 + 0.70 * x, 0.25, 1.75);   // 信风强度
  const upwell   = clamp(1 + 0.80 * x, 0.15, 1.85);   // 秘鲁沿岸上升流
  const rain     = clamp(1 + 0.55 * x, 0.35, 1.60);   // 西太平洋对流强度

  // 上升支位置：厄尔尼诺时东移到日界线附近，拉尼娜时西退到印尼
  const upLon   = clamp(x <= 0 ? 130 + (-x) * 66 : 130 - x * 20, 110, 198);
  const downLon = 276;

  // —— 海洋内部 ——
  const eastThermo = 50 - 40 * x;    // m，厄尔尼诺时东太平洋温跃层加深
  const westThermo = 180 + 15 * x;   // m

  const phase = x < -0.34 ? 'elnino' : x > 0.34 ? 'lanina' : 'normal';
  const phaseLabel = phase === 'elnino' ? '厄尔尼诺' : phase === 'lanina' ? '拉尼娜' : '常年状态';

  return {
    dt, x, phase, phaseLabel,
    eastT, westT, eastAnom, westAnom,
    walker, trade, upwell, rain,
    upLon, downLon,
    eastThermo, westThermo,
    atm: { walker, trade, upLon, downLon, rain },   // 可被「锁定大气」单独冻结的一层
  };
}

/** 给定经度处的海温（℃），西暖东冷，两端平滑过渡 */
export function seaTemp(lon, s) {
  const k = smoothstep(140, 276, lon);
  return s.westT + (s.eastT - s.westT) * k;
}

/* ------------------------------------------------------------------ *
 * 色标：绝对海温 22℃（深蓝）→ 31.5℃（深红）
 * 用绝对温度而不是距平，学生一眼就能看到「西暖东冷」以及它的翻转。
 * ------------------------------------------------------------------ */
const RAMP = [
  [22.0, [ 24,  62, 132]],
  [23.5, [ 34, 104, 178]],
  [25.0, [ 92, 168, 220]],
  [26.2, [178, 214, 236]],
  [27.0, [242, 240, 226]],
  [27.8, [250, 214, 150]],
  [28.8, [246, 158,  78]],
  [29.8, [226,  92,  52]],
  [31.5, [158,  26,  42]],
];

/** 海温 → [r,g,b] */
export function seaColor(t) {
  const v = clamp(t, RAMP[0][0], RAMP[RAMP.length - 1][0]);
  for (let i = 0; i < RAMP.length - 1; i++) {
    const [t0, c0] = RAMP[i];
    const [t1, c1] = RAMP[i + 1];
    if (v <= t1) {
      const k = (v - t0) / (t1 - t0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * k),
        Math.round(c0[1] + (c1[1] - c0[1]) * k),
        Math.round(c0[2] + (c1[2] - c0[2]) * k),
      ];
    }
  }
  return RAMP[RAMP.length - 1][1].slice();
}

export const seaColorCss = (t, a = 1) => {
  const [r, g, b] = seaColor(t);
  return a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a})`;
};

/** 展开经度 → 人读写法 */
export function formatLon(lon) {
  let v = ((lon % 360) + 360) % 360;
  if (v > 180) v -= 360;
  const a = Math.abs(v);
  const d = Number.isInteger(a) ? a : a.toFixed(1);
  if (Math.abs(v) < 0.01) return '0°';
  return v > 0 ? `${d}°E` : `${d}°W`;
}

export function formatSigned(v, digits = 1) {
  const s = v.toFixed(digits);
  return v > 0.05 ? `+${s}` : v < -0.05 ? s : '±0.0';
}

/** 随状态变化的课堂解说 */
export function narrative(s) {
  if (s.phase === 'elnino') {
    return [
      '东太平洋异常增暖、西太平洋相对偏冷 —— 关键是「温差变小」，不是「整个太平洋变暖」。',
      '赤道信风减弱，暖水向东堆积，西太平洋暖池东伸。',
      '沃克环流减弱并东移：上升支来到日界线附近，下沉支被削弱。',
      '秘鲁沿岸上升流被压制，深层冷水上不来，渔业受损；东太平洋降水增多。',
      '澳洲北部、印尼一带转为下沉气流，出现干旱。',
    ];
  }
  if (s.phase === 'lanina') {
    return [
      '东太平洋更冷、西太平洋更暖 —— 东西温差被拉大。',
      '赤道信风增强，暖水进一步西堆，东太平洋冷舌更明显。',
      '沃克环流增强：上升支西退到印尼，下沉支更干更稳。',
      '秘鲁沿岸上升流增强，渔获丰富；东太平洋维持干燥。',
      '印尼、澳洲东部对流旺盛，降水偏多，我国夏季风往往偏强。',
    ];
  }
  return [
    '常年态：西太平洋暖池约 29℃，东太平洋冷舌约 25℃，东西温差约 4.5℃。',
    '正是这个温差驱动了赤道信风与沃克环流。',
    '暖池上空空气受热上升，冷舌上空下沉，高空再自西向东回流，闭合为一圈。',
    '海温差异 → 气压差异 → 风向 → 又反过来搬运热量，海与气互为因果。',
  ];
}
