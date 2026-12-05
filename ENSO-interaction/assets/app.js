import {
  DT_MIN, DT_MAX, DT_NORMAL, PRESETS,
  LON_WEST, LON_EAST,
  derive, seaTemp, seaColor, formatLon, formatSigned, narrative,
} from './model.js';

const C = window.Cesium;
const $ = (s) => document.querySelector(s);
const clock = () => performance.now() / 1000;

const H_BLOB = 3000;         // 海温色斑底面高度（米）
const RING_STEP = 250;       // 每层色斑抬升，避免共面
const H_UPWELL = 8000;       // 沿岸上升流光斑
const H_COAST = 12000;       // 海岸线（抬高以避开与球面的深度抖动）
const H_CURRENT = 20000;     // 洋流线
const H_ARROW = 45000;       // 流动箭头：必须明显高于色斑与洋流线
const H_LABEL = 60000;       // 文字标注
const RINGS = 9;             // 色斑同心环层数
let animToken = 0;

const state = {
  dt: DT_NORMAL,
  lockAtm: false,
  S: derive(DT_NORMAL),
  A: derive(DT_NORMAL).atm,
};

/* ==================================================================
   1. Cesium 场景
   ================================================================== */
function makeBaseLayer() {
  // 内置的 Natural Earth II（离线，3 级瓦片）。
  // 优先用新版 fromUrl；老版本回退到构造函数；再失败就退回纯色球体，
  // 海岸线是矢量画的，即使底图挂了页面依然可用。
  const assetUrl = C.buildModuleUrl('Assets/Textures/NaturalEarthII');
  try {
    if (typeof C.TileMapServiceImageryProvider.fromUrl === 'function') {
      return C.ImageryLayer.fromProviderAsync(C.TileMapServiceImageryProvider.fromUrl(assetUrl));
    }
    return new C.ImageryLayer({
      imageryProvider: new C.TileMapServiceImageryProvider({ url: assetUrl }),
    });
  } catch (err) {
    console.warn('[ENSO] 底图不可用，改用纯色球体：', err);
    return false;
  }
}

function createViewer() {
  const viewer = new C.Viewer('cesiumContainer', {
    baseLayer: makeBaseLayer(),
    baseLayerPicker: false,
    geocoder: false,
    homeButton: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    animation: false,
    timeline: false,
    fullscreenButton: false,
    infoBox: false,
    selectionIndicator: false,
    vrButton: false,
    shouldAnimate: true,
    terrainProvider: new C.EllipsoidTerrainProvider(),
  });

  const scene = viewer.scene;
  scene.backgroundColor = C.Color.fromCssColorString('#050d18');
  scene.highDynamicRange = false;

  // 这份 Cesium 是裁剪过的构建，个别场景对象（sun / moon / skyAtmosphere…）
  // 不一定存在。装饰性开关一律判空 + try 兜底，绝不能因为一个开关把整页拖垮。
  const tweak = function (fn) {
    try { fn(); } catch (e) { console.warn('[ENSO] 跳过场景设置：', e.message); }
  };

  if (scene.globe) {
    scene.globe.baseColor = C.Color.fromCssColorString('#0a1d33');
    tweak(function () { scene.globe.showGroundAtmosphere = false; });
    tweak(function () { scene.globe.enableLighting = false; });
    tweak(function () { scene.globe.depthTestAgainstTerrain = true; });
  }
  tweak(function () { if (scene.fog) scene.fog.enabled = false; });
  tweak(function () { if (scene.sun) scene.sun.show = false; });
  tweak(function () { if (scene.moon) scene.moon.show = false; });
  tweak(function () { if (scene.skyAtmosphere) scene.skyAtmosphere.show = false; });
  tweak(function () { if (scene.skyBox) scene.skyBox.show = false; });

  const ctrl = scene.screenSpaceCameraController;
  if (ctrl) {
    tweak(function () { ctrl.enableTilt = false; });
    tweak(function () { ctrl.enableLook = false; });
    tweak(function () { ctrl.minimumZoomDistance = 3.0e6; });
    tweak(function () { ctrl.maximumZoomDistance = 3.4e7; });
  }

  viewer.camera.setView({
    destination: C.Cartesian3.fromDegrees(-168, 0, 1.35e7),
    orientation: { heading: 0, pitch: -C.Math.PI_OVER_TWO, roll: 0 },
  });

  return viewer;
}

function resetView(viewer) {
  viewer.camera.flyTo({
    destination: C.Cartesian3.fromDegrees(-168, 0, 1.35e7),
    orientation: { heading: 0, pitch: -C.Math.PI_OVER_TWO, roll: 0 },
    duration: 1.1,
  });
}

/* ==================================================================
   2. 海岸线（矢量，弥补内置底图分辨率不足）
   ================================================================== */
async function addCoastlines(viewer) {
  const res = await fetch('data/coastline-110m.json');
  const data = await res.json();
  const color = C.Color.fromCssColorString('#9fd8ff').withAlpha(0.6);
  for (const seg of data.segments) {
    const pos = [];
    for (let i = 0; i < seg.length; i++) {
      pos.push(C.Cartesian3.fromDegrees(seg[i][0], seg[i][1], H_COAST));
    }
    viewer.entities.add({
      polyline: { positions: pos, width: 1.5, material: color, arcType: C.ArcType.GEODESIC },
    });
  }
  return data.segments.length;
}

/* ==================================================================
   3. 海温色斑：同心椭圆叠出柔和边界（不依赖贴图，参数一变立即刷新）
   ================================================================== */
function makeLobe(viewer) {
  const rings = [];
  for (let i = 0; i < RINGS; i++) {
    const e = viewer.entities.add({
      position: C.Cartesian3.fromDegrees(0, 0),
      ellipse: {
        semiMajorAxis: 100000,
        semiMinorAxis: 80000,
        height: H_BLOB + i * RING_STEP,
        material: C.Color.TRANSPARENT,
      },
    });
    rings.push({ e: e, f: 1 - i / (RINGS + 0.6) });
  }
  return rings;
}

function updateLobe(rings, lon, lat, rLonDeg, rLatDeg, temp) {
  const rgb = seaColor(temp);
  const col = C.Color.fromBytes(rgb[0], rgb[1], rgb[2], 255).withAlpha(0.085);
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i];
    r.e.position = C.Cartesian3.fromDegrees(lon, lat);
    r.e.ellipse.semiMajorAxis = Math.max(60000, rLonDeg * 111320 * r.f);
    r.e.ellipse.semiMinorAxis = Math.max(45000, rLatDeg * 110540 * r.f);
    r.e.ellipse.material = col;
  }
}

/* ==================================================================
   4. 洋流：路径 + 沿路径流动的箭头
   ================================================================== */
const CURRENTS = [
  {
    name: '南赤道暖流', color: '#ff9a4d', arrows: 6, speed: 0.028, width: 7, arrowLen: 0.045,
    pts: [[276, -2.5], [252, -4.0], [224, -4.5], [196, -3.5], [170, -2.5], [148, -1.5]],
    labelAt: 0.42,
  },
  {
    name: '赤道逆流', color: '#ffd166', arrows: 5, speed: 0.024, width: 5, arrowLen: 0.05,
    pts: [[152, 4.5], [180, 5.5], [212, 5.5], [242, 4.5], [268, 2.5]],
    labelAt: 0.55,
  },
  {
    name: '北赤道暖流', color: '#ffb877', arrows: 5, speed: 0.022, width: 5, arrowLen: 0.05,
    pts: [[268, 11], [240, 12], [212, 12], [184, 11], [158, 10]],
    labelAt: 0.5,
  },
  {
    name: '秘鲁寒流', color: '#57b6ff', arrows: 5, speed: 0.026, width: 6, arrowLen: 0.05,
    pts: [[283, -40], [281.5, -30], [280, -20], [278, -11], [274, -4], [260, -2.5]],
    labelAt:1,
  },
];

function buildPath(pts) {
  const seg = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const midLat = ((a[1] + b[1]) / 2) * Math.PI / 180;
    const dx = (b[0] - a[0]) * Math.cos(midLat);
    const d = Math.hypot(dx, b[1] - a[1]);
    seg.push({ d: d, a: a, b: b });
    total += d;
  }
  return { seg: seg, total: total || 1 };
}

function pointAt(path, t) {
  let d = ((t % 1) + 1) % 1 * path.total;
  for (let i = 0; i < path.seg.length; i++) {
    const s = path.seg[i];
    if (d <= s.d || i === path.seg.length - 1) {
      const k = s.d === 0 ? 0 : Math.min(1, d / s.d);
      return [s.a[0] + (s.b[0] - s.a[0]) * k, s.a[1] + (s.b[1] - s.a[1]) * k];
    }
    d -= s.d;
  }
  return path.seg[0].a;
}

/** 路径在 t 处的单位方向。两端夹紧在 [0,1] 内 —— 
 *  否则 t 接近 1 时 t+eps 会回绕到 0，方向变成"从终点直连起点"，
 *  屏幕上就会闪出一条横跨太平洋的杂线。 */
function dirAt(path, t) {
  const a = pointAt(path, Math.max(0, t - 0.005));
  const b = pointAt(path, Math.min(1, t + 0.005));
  const c = Math.cos((a[1] * Math.PI) / 180) || 1e-6;
  const ux = (b[0] - a[0]) * c;
  const uy = b[1] - a[1];
  const m = Math.hypot(ux, uy);
  return m < 1e-9 ? [0, 0] : [ux / m, uy / m];
}

/** 由中心点与单位方向算出一个小三角箭头（赤道带经纬度平面近似足够准） */
function arrowTriangle(p, d, lenDeg, halfWidthDeg) {
  const c = Math.cos((p[1] * Math.PI) / 180) || 1e-6;
  const dx = d[0];
  const dy = d[1];
  const px = -dy;
  const py = dx;
  const tip = [p[0] + (dx * lenDeg) / c, p[1] + dy * lenDeg];
  const bx = p[0] - (dx * lenDeg * 0.22) / c;
  const by = p[1] - dy * lenDeg * 0.22;
  const a1 = [bx + (px * halfWidthDeg) / c, by + py * halfWidthDeg];
  const a2 = [bx - (px * halfWidthDeg) / c, by - py * halfWidthDeg];
  return [tip, a1, a2];
}

function addCurrent(viewer, def) {
  const positions = def.pts.map(function (p) { return C.Cartesian3.fromDegrees(p[0], p[1], H_CURRENT); });
  const tint = C.Color.fromCssColorString(def.color);

  // 柔光用「粗而淡的实线 + 细而亮的实线」叠出来。
  // 刻意不用 PolylineGlowMaterial：它的着色器会在边缘留下发亮的细边。
  viewer.entities.add({
    polyline: {
      positions: positions,
      width: def.width * 2.4,
      material: tint.withAlpha(0.20),
      arcType: C.ArcType.GEODESIC,
    },
  });
  viewer.entities.add({
    polyline: {
      positions: positions,
      width: def.width,
      material: tint.withAlpha(0.95),
      arcType: C.ArcType.GEODESIC,
    },
  });

  const path = buildPath(def.pts);
  for (let i = 0; i < def.arrows; i++) {
    const phase0 = i / def.arrows;
    viewer.entities.add({
      polygon: {
        hierarchy: new C.CallbackProperty(function () {
          const t = (phase0 + clock() * def.speed) % 1;
          const p = pointAt(path, t);
          const tri = arrowTriangle(p, dirAt(path, t), 1.75, 0.62);
          return new C.PolygonHierarchy([
            C.Cartesian3.fromDegrees(tri[0][0], tri[0][1], H_ARROW),
            C.Cartesian3.fromDegrees(tri[1][0], tri[1][1], H_ARROW),
            C.Cartesian3.fromDegrees(tri[2][0], tri[2][1], H_ARROW),
          ]);
        }, false),
        material: tint.withAlpha(0.95),
        height: H_ARROW,
      },
    });
  }

  const lp = pointAt(path, def.labelAt);
  viewer.entities.add({
    position: C.Cartesian3.fromDegrees(lp[0], lp[1], H_LABEL),
    label: {
      text: def.name,
      font: '600 15px "Microsoft YaHei", "PingFang SC", sans-serif',
      fillColor: tint,
      outlineColor: C.Color.fromCssColorString('#04101f'),
      outlineWidth: 4,
      style: C.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: C.VerticalOrigin.BOTTOM,
      pixelOffset: new C.Cartesian2(0, -14),
      scaleByDistance: new C.NearFarScalar(2.5e6, 1.15, 2.4e7, 0.82),
    },
  });
}

/* ==================================================================
   5. 主控：一个 ΔT 驱动全部
   ================================================================== */
function apply(dt, animate) {
  const S = derive(dt);
  state.dt = S.dt;
  state.S = S;
  state.A = state.lockAtm ? derive(DT_NORMAL).atm : S.atm;

  // —— 3D 色斑 ——
  const eastLon = 266 + 6 * S.x;               // 东侧冷舌中心
  const westLon = 142 - 6 * S.x;               // 西侧暖池中心
  const eastRLon = 24 - 5 * S.x;
  const eastRLat = 6.5 - 1.5 * S.x;
  const westRLon = 21 + 5 * S.x;
  const westRLat = 7.5 + 1.2 * S.x;

  updateLobe(lobes.east, eastLon, -4, eastRLon, eastRLat, S.eastT);
  updateLobe(lobes.west, westLon, 2.5, westRLon, westRLat, S.westT);

  // —— 说明文字 ——
  for (const key of ['eastLabel', 'westLabel']) {
    markers[key].position = C.Cartesian3.fromDegrees(
      key === 'eastLabel' ? eastLon : westLon,
      key === 'eastLabel' ? -4 : 2.5,
      H_LABEL
    );
  }

  // —— 上升流强度已由 CallbackProperty 读取 state.S.upwell ——
  if (upwellLabel) upwellLabel.show = true;

  // —— 面板读数 ——
  $('#badge').textContent = S.phaseLabel;
  $('#badge').dataset.phase = S.phase;
  $('#dtValue').textContent = S.dt.toFixed(1) + ' ℃';
  $('#eastAnom').textContent = formatSigned(S.eastAnom) + ' ℃';
  $('#westAnom').textContent = formatSigned(S.westAnom) + ' ℃';
  $('#walkerPct').textContent = Math.round(S.walker * 100) + '%';
  $('#upwellPct').textContent = Math.round(S.upwell * 100) + '%';
  $('#riseLon').textContent = formatLon(S.upLon);
  $('#thermoEast').textContent = Math.round(S.eastThermo) + ' m';

  $('#eastAnom').className = S.eastAnom > 0.05 ? 'warm' : S.eastAnom < -0.05 ? 'cold' : '';
  $('#westAnom').className = S.westAnom > 0.05 ? 'warm' : S.westAnom < -0.05 ? 'cold' : '';

  const list = $('#narrative');
  list.innerHTML = '';
  for (const line of narrative(S)) {
    const li = document.createElement('li');
    li.textContent = line;
    list.appendChild(li);
  }

  // —— 按钮 / 滑块同步 ——
  const slider = $('#dtSlider');
  if (!slider.dataset.dragging) slider.value = String(S.dt);
  for (const btn of document.querySelectorAll('.preset')) {
    const pd = Number(btn.dataset.dt);
    const on = Math.abs(pd - S.dt) < 0.06;
    btn.classList.toggle('active', on);
  }

  $('#lockHint').hidden = !state.lockAtm;
  stripDirty = true;
}

let lobes = null;
let markers = null;
let upwellMark = null;
let upwellLabel = null;

/* ==================================================================
   6. 沃克环流剖面
   ================================================================== */
const walkerCanvas = $('#walker');
const wctx = walkerCanvas.getContext('2d');
let W = 800, H = 260, DPR = 1;
let stripDirty = true;
const stripCanvas = document.createElement('canvas');
const stripCtx = stripCanvas.getContext('2d');

const PAD_L = 54, PAD_R = 16, PAD_T = 24, OCEAN_H = 46, PAD_B = 34;
let xL = 0, xR = 0, ySurf = 0, yTop = 0;

const xOf = (lon) => xL + (lon - LON_WEST) / (LON_EAST - LON_WEST) * (xR - xL);
const yOf = (alt) => ySurf - (alt / 16) * (ySurf - yTop);

function resizeWalker() {
  const r = walkerCanvas.getBoundingClientRect();
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = Math.max(360, Math.round(r.width));
  H = Math.max(190, Math.round(r.height));
  walkerCanvas.width = Math.round(W * DPR);
  walkerCanvas.height = Math.round(H * DPR);
  wctx.setTransform(DPR, 0, 0, DPR, 0, 0);

  xL = PAD_L; xR = W - PAD_R;
  ySurf = H - PAD_B - OCEAN_H;
  yTop = PAD_T + 4;

  stripCanvas.width = Math.max(8, Math.round(xR - xL));
  stripCanvas.height = OCEAN_H;
  stripDirty = true;
}

function renderStrip(S) {
  const w = stripCanvas.width, h = stripCanvas.height;
  const img = stripCtx.createImageData(w, h);
  const d = img.data;
  for (let x = 0; x < w; x++) {
    const lon = LON_WEST + (x / Math.max(1, w - 1)) * (LON_EAST - LON_WEST);
    const rgb = seaColor(seaTemp(lon, S));
    for (let y = 0; y < h; y++) {
      const shade = 0.72 + 0.28 * (1 - y / h);
      const i = (y * w + x) * 4;
      d[i] = rgb[0] * shade;
      d[i + 1] = rgb[1] * shade;
      d[i + 2] = rgb[2] * shade;
      d[i + 3] = 255;
    }
  }
  stripCtx.putImageData(img, 0, 0);
  stripDirty = false;
}

function buildLoop(A) {
  const up = A.upLon, dn = A.downLon;
  const low = 1.0, high = 13.6;
  const pts = [];
  let i, k;
  for (i = 0; i <= 46; i++) {
    k = i / 46;
    pts.push([dn + (up - dn) * k, low + 0.5 * Math.sin(Math.PI * k)]);
  }
  for (i = 1; i <= 26; i++) {
    k = i / 26;
    pts.push([up - 2.4 * Math.sin(Math.PI * k), low + (high - low) * k]);
  }
  for (i = 1; i <= 46; i++) {
    k = i / 46;
    pts.push([up + (dn - up) * k, high - 0.9 * Math.sin(Math.PI * k)]);
  }
  for (i = 1; i <= 26; i++) {
    k = i / 26;
    pts.push([dn + 2.4 * Math.sin(Math.PI * k), high + (low - high) * k]);
  }
  return pts;
}

function toPixels(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i++) out.push([xOf(pts[i][0]), yOf(pts[i][1])]);
  return out;
}

function cumulative(px) {
  const acc = [0];
  for (let i = 1; i < px.length; i++) {
    acc.push(acc[i - 1] + Math.hypot(px[i][0] - px[i - 1][0], px[i][1] - px[i - 1][1]));
  }
  return { acc: acc, total: acc[acc.length - 1] || 1 };
}

function sampleAt(px, c, u) {
  const target = u * c.total;
  let i = 1;
  while (i < c.acc.length && c.acc[i] < target) i++;
  const i0 = Math.max(0, i - 1);
  const i1 = Math.min(px.length - 1, i);
  const span = c.acc[i1] - c.acc[i0] || 1;
  const k = (target - c.acc[i0]) / span;
  const x = px[i0][0] + (px[i1][0] - px[i0][0]) * k;
  const y = px[i0][1] + (px[i1][1] - px[i0][1]) * k;
  let dx = px[i1][0] - px[i0][0], dy = px[i1][1] - px[i0][1];
  const len = Math.hypot(dx, dy) || 1;
  return { x: x, y: y, dx: dx / len, dy: dy / len };
}

function drawWalker() {
  const S = state.S, A = state.A;
  if (stripDirty) renderStrip(S);

  wctx.clearRect(0, 0, W, H);

  // 背景
  const bg = wctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0b1b2e');
  bg.addColorStop(1, '#071120');
  wctx.fillStyle = bg;
  wctx.fillRect(0, 0, W, H);

  // 高度网格
  wctx.strokeStyle = 'rgba(120,170,220,0.16)';
  wctx.lineWidth = 1;
  wctx.fillStyle = 'rgba(150,190,225,0.62)';
  wctx.font = '11px "Microsoft YaHei", sans-serif';
  wctx.textAlign = 'right';
  wctx.textBaseline = 'middle';
  for (let a = 0; a <= 15; a += 5) {
    const y = yOf(a);
    wctx.beginPath();
    wctx.moveTo(xL, y);
    wctx.lineTo(xR, y);
    wctx.stroke();
    wctx.fillText(a + ' km', xL - 8, y);
  }

  // 海洋温度带
  wctx.drawImage(stripCanvas, xL, ySurf, xR - xL, OCEAN_H);

  // 温跃层
  wctx.beginPath();
  const N = 64;
  for (let i = 0; i <= N; i++) {
    const lon = 120 + (i / N) * 165;
    const s = Math.max(0, Math.min(1, (lon - 140) / (276 - 140)));
    const k = s * s * (3 - 2 * s);
    const depth = S.westThermo + (S.eastThermo - S.westThermo) * k;
    const y = ySurf + Math.min(1, depth / 220) * (OCEAN_H - 6);
    if (i === 0) wctx.moveTo(xOf(lon), y);
    else wctx.lineTo(xOf(lon), y);
  }
  wctx.strokeStyle = 'rgba(140,235,255,0.85)';
  wctx.lineWidth = 1.6;
  wctx.setLineDash([5, 4]);
  wctx.stroke();
  wctx.setLineDash([]);

  // 海面线
  wctx.beginPath();
  wctx.moveTo(xL, ySurf);
  wctx.lineTo(xR, ySurf);
  wctx.strokeStyle = 'rgba(190,230,255,0.75)';
  wctx.lineWidth = 1.4;
  wctx.stroke();

  // 环流路径
  const px = toPixels(buildLoop(A));
  const cum = cumulative(px);

  wctx.beginPath();
  wctx.moveTo(px[0][0], px[0][1]);
  for (let i = 1; i < px.length; i++) wctx.lineTo(px[i][0], px[i][1]);
  wctx.strokeStyle = 'rgba(110,215,255,0.20)';
  wctx.lineWidth = 14;
  wctx.lineJoin = 'round';
  wctx.stroke();
  wctx.strokeStyle = 'rgba(130,225,255,0.45)';
  wctx.lineWidth = 2;
  wctx.stroke();

  // 流动箭头
  const K = 22;
  const phase = (clock() * 0.085 * A.walker) % 1;
  for (let i = 0; i < K; i++) {
    const u = (i / K + phase) % 1;
    const p = sampleAt(px, cum, u);
    const alpha = 0.55 + 0.45 * A.walker;
    wctx.save();
    wctx.translate(p.x, p.y);
    wctx.rotate(Math.atan2(p.dy, p.dx));
    wctx.beginPath();
    wctx.moveTo(8, 0);
    wctx.lineTo(-5, 5.2);
    wctx.lineTo(-2, 0);
    wctx.lineTo(-5, -5.2);
    wctx.closePath();
    wctx.fillStyle = 'rgba(150,235,255,' + Math.min(1, alpha).toFixed(2) + ')';
    wctx.fill();
    wctx.restore();
  }

  // 上升支：对流云
  const upX = xOf(A.upLon);
  const cloudN = Math.round(2 + 4 * A.rain);
  wctx.fillStyle = 'rgba(235,245,255,0.85)';
  for (let i = 0; i < cloudN; i++) {
    const cx = upX + (i - cloudN / 2) * 13 + 4;
    const cy = yOf(8.6) + (i % 2) * 6 - 3;
    const r = 9 + (i % 3) * 2;
    wctx.beginPath();
    wctx.arc(cx, cy, r, 0, Math.PI * 2);
    wctx.fill();
  }
  wctx.fillStyle = 'rgba(120,200,255,0.9)';
  for (let i = 0; i < cloudN; i++) {
    const cx = upX + (i - cloudN / 2) * 13 + 4;
    wctx.fillRect(cx - 1, yOf(8.6) + 14 + (i % 2) * 5, 2, 7);
  }

  // 下沉支：干燥符号
  const dnX = xOf(A.downLon);
  wctx.strokeStyle = 'rgba(255,225,150,0.85)';
  wctx.lineWidth = 1.6;
  wctx.beginPath();
  wctx.arc(dnX, yOf(9.4), 7, 0, Math.PI * 2);
  wctx.stroke();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    wctx.beginPath();
    wctx.moveTo(dnX + Math.cos(a) * 9, yOf(9.4) + Math.sin(a) * 9);
    wctx.lineTo(dnX + Math.cos(a) * 12.5, yOf(9.4) + Math.sin(a) * 12.5);
    wctx.stroke();
  }

  // 上升流（东端，海洋带内向上箭头）
  const upA = Math.min(1.6, S.upwell);
  wctx.strokeStyle = 'rgba(150,235,255,0.95)';
  wctx.lineWidth = 2;
  for (let i = 0; i < 3; i++) {
    const bx = dnX - 26 + i * 11;
    const len = 8 + 14 * Math.min(1, upA / 1.6);
    wctx.beginPath();
    wctx.moveTo(bx, ySurf + OCEAN_H - 5);
    wctx.lineTo(bx, ySurf + OCEAN_H - 5 - len);
    wctx.stroke();
    wctx.beginPath();
    wctx.moveTo(bx, ySurf + OCEAN_H - 5 - len);
    wctx.lineTo(bx - 3.5, ySurf + OCEAN_H - 5 - len + 5);
    wctx.lineTo(bx + 3.5, ySurf + OCEAN_H - 5 - len + 5);
    wctx.closePath();
    wctx.fillStyle = 'rgba(150,235,255,0.95)';
    wctx.fill();
  }

  // 文字
  wctx.textAlign = 'center';
  wctx.textBaseline = 'middle';
  wctx.font = '12px "Microsoft YaHei", sans-serif';

  wctx.fillStyle = 'rgba(255,190,120,0.95)';
  wctx.fillText('信风 ←', (xOf(A.downLon) + upX) / 2, yOf(3.4));
  wctx.fillStyle = 'rgba(150,235,255,0.9)';
  wctx.fillText('高空西风 →', (xOf(A.downLon) + upX) / 2, yOf(13.6) - 12);

  wctx.fillStyle = 'rgba(200,240,255,0.95)';
  wctx.fillText('上升支', upX + 30, yOf(6.2));
  wctx.fillText('下沉支', dnX - 34, yOf(6.2));

  wctx.font = '600 12px "Microsoft YaHei", sans-serif';
  wctx.fillStyle = 'rgba(255,215,160,0.95)';
  wctx.fillText('西太平洋暖池', xOf(146), ySurf + OCEAN_H + 12);
  wctx.fillStyle = 'rgba(150,210,255,0.95)';
  wctx.fillText('东太平洋冷舌', xOf(262), ySurf + OCEAN_H + 12);

  // 经度刻度：底部对齐，否则会被画布下沿裁掉
  wctx.font = '11px "Microsoft YaHei", sans-serif';
  wctx.fillStyle = 'rgba(140,180,220,0.55)';
  wctx.textBaseline = 'bottom';
  wctx.textAlign = 'left';
  wctx.fillText(formatLon(LON_WEST), xL, H - 4);
  wctx.textAlign = 'right';
  wctx.fillText(formatLon(LON_EAST), xR, H - 4);

  // 强度角标：放右上角，避开左上角的 HTML 面板标题
  wctx.textBaseline = 'middle';
  wctx.fillStyle = 'rgba(150,235,255,0.8)';
  wctx.fillText('环流强度 ' + Math.round(A.walker * 100) + '%', xR - 2, PAD_T + 2);
}

function loopWalker() {
  drawWalker();
  requestAnimationFrame(loopWalker);
}

/* ==================================================================
   7. 交互
   ================================================================== */
function animateTo(viewer, target) {
  const token = ++animToken;
  const from = state.dt;
  const t0 = performance.now();
  const dur = 380;
  function step() {
    if (token !== animToken) return;
    const k = Math.min(1, (performance.now() - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    apply(from + (target - from) * e, true);
    if (k < 1) requestAnimationFrame(step);
  }
  requestAnimationFrame(step);
}

function wireUI(viewer) {
  const slider = $('#dtSlider');
  slider.min = String(DT_MIN);
  slider.max = String(DT_MAX);
  slider.step = '0.05';
  slider.value = String(state.dt);

  slider.addEventListener('pointerdown', function () { slider.dataset.dragging = '1'; });
  const endDrag = function () { delete slider.dataset.dragging; };
  slider.addEventListener('pointerup', endDrag);
  slider.addEventListener('pointercancel', endDrag);
  slider.addEventListener('blur', endDrag);

  slider.addEventListener('input', function () {
    apply(Number(slider.value), false);
  });

  for (const btn of document.querySelectorAll('.preset')) {
    btn.addEventListener('click', function () {
      animateTo(viewer, Number(btn.dataset.dt));
    });
  }

  $('#lockAtm').addEventListener('change', function (e) {
    state.lockAtm = e.target.checked;
    apply(state.dt, false);
  });

  $('#btnHome').addEventListener('click', function () { resetView(viewer); });

  window.addEventListener('resize', function () {
    resizeWalker();
  });
}

/* ==================================================================
   8. 启动
   ================================================================== */
async function main() {
  if (!C) throw new Error('CesiumJS 没有加载成功，请用 server.mjs 启动本地服务后访问。');

  const viewer = createViewer();
  window.__viewer = viewer;

  try {
    await addCoastlines(viewer);
  } catch (e) {
    // 海岸线只是增强，读不到也不该拖垮整页
    console.warn('[ENSO] 海岸线加载失败：', e && e.message);
  }

  lobes = { east: makeLobe(viewer), west: makeLobe(viewer) };

  for (const def of CURRENTS) addCurrent(viewer, def);

  upwellMark = viewer.entities.add({
    position: C.Cartesian3.fromDegrees(281, -12, H_UPWELL),
    ellipse: {
      semiMajorAxis: 620000,
      semiMinorAxis: 420000,
      material: new C.ColorMaterialProperty(new C.CallbackProperty(function () {
        const k = 0.10 + 0.12 * (0.5 + 0.5 * Math.sin(clock() * 1.8));
        return C.Color.fromCssColorString('#7fe3ff').withAlpha(k * Math.min(1.9, state.S.upwell));
      }, false)),
    },
  });

  upwellLabel = viewer.entities.add({
    position: C.Cartesian3.fromDegrees(279, -13, H_LABEL),
    label: {
      text: '秘鲁沿岸上升流',
      font: '600 13px "Microsoft YaHei", sans-serif',
      fillColor: C.Color.fromCssColorString('#9fe8ff'),
      outlineColor: C.Color.fromCssColorString('#04101f'),
      outlineWidth: 4,
      style: C.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: C.VerticalOrigin.TOP,
      pixelOffset: new C.Cartesian2(0, 14),
      scaleByDistance: new C.NearFarScalar(2.5e6, 1.1, 2.4e7, 0.8),
    },
  });

  markers = {
    westLabel: viewer.entities.add({
      position: C.Cartesian3.fromDegrees(142, 2.5, H_LABEL),
      label: {
        text: '暖池',
        font: '600 13px "Microsoft YaHei", sans-serif',
        fillColor: C.Color.fromCssColorString('#ffd9a8'),
        outlineColor: C.Color.fromCssColorString('#04101f'),
        outlineWidth: 4,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        scaleByDistance: new C.NearFarScalar(2.5e6, 1.1, 2.4e7, 0.8),
      },
    }),
    eastLabel: viewer.entities.add({
      position: C.Cartesian3.fromDegrees(266, -4, H_LABEL),
      label: {
        text: '冷舌',
        font: '600 13px "Microsoft YaHei", sans-serif',
        fillColor: C.Color.fromCssColorString('#bcd8f5'),
        outlineColor: C.Color.fromCssColorString('#04101f'),
        outlineWidth: 4,
        style: C.LabelStyle.FILL_AND_OUTLINE,
        scaleByDistance: new C.NearFarScalar(2.5e6, 1.1, 2.4e7, 0.8),
      },
    }),
  };

  resizeWalker();
  apply(DT_NORMAL, false);
  wireUI(viewer);
  loopWalker();

  document.body.classList.add('ready');
}

main().catch(function (err) {
  console.error(err);
  const box = document.getElementById('bootError');
  if (!box) return;
  box.hidden = false;
  box.textContent = '页面初始化失败：' + (err && err.message ? err.message : String(err));
  const stack = err && err.stack ? String(err.stack).split('\n').slice(1, 4).join('\n') : '';
  if (stack) {
    const pre = document.createElement('pre');
    pre.className = 'stack';
    pre.textContent = stack;
    box.appendChild(pre);
  }
});
