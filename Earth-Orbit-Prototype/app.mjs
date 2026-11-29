import {
  D2R,
  OBLIQUITY,
  EARTH_RADIUS_M,
  norm180,
  clamp,
  julianDateFromDate,
  sunPosition,
  earthPositionEquatorial,
  eclipticBasis,
  eclipticPoint,
  earthFixedBasis,
  latLonFromUnit,
  sunVectorEarthFixed,
  terminatorUnitPoints,
  seasonEvents,
  seasonPhase,
  formatBeijing,
  formatUTC,
  formatBeijingInput,
  parseBeijingInput,
  normalize,
  scale,
  add,
} from './astro.mjs';

if (!window.Cesium) {
  showFatal('CesiumJS 未加载', '请确认 vendor/cesium 路径正确，并通过本地 HTTP 服务器打开本页。');
  throw new Error('CesiumJS is not available');
}

const Cesium = window.Cesium;

const ORBIT_R = 10.4;
const EARTH_R = 1.3;
const SUN_R = 1.8;
const ECLIPTIC_RADIUS = 12.5;
const Z_AXIS = [0, 0, 1];
const INITIAL_CAMERA = { theta: -0.92, phi: 0.56, distance: 58 };
const CAMERA_LIMITS = { min: 18, max: 95, phi: 1.15 };
const DEFAULT_YEAR = 2026;
const DEFAULT_EVENTS = seasonEvents(DEFAULT_YEAR);
const DEFAULT_DATE = DEFAULT_EVENTS.find((event) => event.key === 'summer')?.date ?? new Date(Date.UTC(2026, 5, 21, 8, 20));
const SEASON_COLORS = {
  spring: '#8ff0c8',
  summer: '#ffd166',
  autumn: '#ffad7a',
  winter: '#9fc6ff',
};
const SEASON_LABELS = {
  spring: '春分',
  summer: '夏至',
  autumn: '秋分',
  winter: '冬至',
};

const state = {
  currentDate: new Date(DEFAULT_DATE.getTime()),
  eventsYear: DEFAULT_YEAR,
  events: DEFAULT_EVENTS,
  playing: false,
  speedDaysPerSec: 1,
  lastFrame: 0,
  lastSceneUpdate: 0,
  lastInputUpdate: 0,
  toastTimer: 0,
  main: null,
  close: null,
  mainEntities: {},
  seasonEntities: {},
  closeEntities: {},
  camera: { ...INITIAL_CAMERA },
  textureUrl: '',
  textureLoaded: 0,
  textureTotal: 32,
  lastSun: null,
  activeSeasonKey: null,
  ready: false,
};

const el = {};
const monthDayFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: 'numeric',
  day: 'numeric',
});
const shortTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const beijingYearFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
});

function cacheElements() {
  [
    'dateTime',
    'playBtn',
    'speedSelect',
    'nowBtn',
    'beijingReadout',
    'utcReadout',
    'subsolarValue',
    'subsolarLon',
    'gaugeMarker',
    'phaseText',
    'hemisphereText',
    'seasonBadge',
    'toast',
    'loading',
    'loadingTitle',
    'loadingCopy',
    'loadingDetail',
    'earthView',
    'mainScene',
    'resetView',
    'springDate',
    'summerDate',
    'autumnDate',
    'winterDate',
  ].forEach((id) => {
    el[id] = document.getElementById(id);
  });
}

function cssColor(hex, alpha = 1) {
  return Cesium.Color.fromCssColorString(hex).withAlpha(alpha);
}

function toCartesian(p) {
  return new Cesium.Cartesian3(p[0], p[1], p[2]);
}

function toCartesians(points) {
  return points.map((point) => toCartesian(point));
}

function setPosition(entity, point) {
  entity.position = new Cesium.ConstantPositionProperty(toCartesian(point));
}

function setCartesianPosition(entity, cartesian) {
  entity.position = new Cesium.ConstantPositionProperty(cartesian);
}

function setLine(entity, points) {
  entity.polyline.positions = new Cesium.ConstantProperty(toCartesians(points));
}

function setCartesianLine(entity, cartesians) {
  entity.polyline.positions = new Cesium.ConstantProperty(cartesians);
}

function labelGraphics(text, options = {}) {
  const font = options.font ?? '600 12px "Microsoft YaHei", "PingFang SC", sans-serif';
  const color = options.color ?? '#e9f5ff';
  return {
    text,
    font,
    fillColor: cssColor(color),
    outlineColor: cssColor('#020812', 0.95),
    outlineWidth: 3,
    style: Cesium.LabelStyle.FILL_AND_OUTLINE,
    horizontalOrigin: options.horizontalOrigin ?? Cesium.HorizontalOrigin.CENTER,
    verticalOrigin: options.verticalOrigin ?? Cesium.VerticalOrigin.BOTTOM,
    pixelOffset: new Cesium.Cartesian2(options.offsetX ?? 0, options.offsetY ?? -12),
    showBackground: true,
    backgroundColor: cssColor(options.background ?? '#04101e', options.backgroundAlpha ?? 0.72),
    backgroundPadding: new Cesium.Cartesian2(6, 4),
    disableDepthTestDistance: Number.POSITIVE_INFINITY,
    scale: options.scale ?? 1,
  };
}

function lineEntity(points, options = {}) {
  const color = cssColor(options.color ?? '#7dd3fc', options.alpha ?? 1);
  let material;
  if (options.dashed && Cesium.PolylineDashMaterialProperty) {
    material = new Cesium.PolylineDashMaterialProperty({
      color,
      dashLength: options.dashLength ?? 12,
    });
  } else {
    material = new Cesium.ColorMaterialProperty(color);
  }
  const entity = state.main.entities.add({
    polyline: {
      positions: toCartesians(points.length ? points : [[0, 0, 0], [0, 0, 0.001]]),
      width: options.width ?? 1,
      material,
      arcType: Cesium.ArcType.NONE,
    },
  });
  return entity;
}

function labelEntity(text, position, options = {}) {
  const entity = state.main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian(position)),
    label: labelGraphics(text, options),
  });
  return entity;
}

function pointEntity(position, options = {}) {
  return state.main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian(position)),
    point: {
      pixelSize: options.pixelSize ?? 7,
      color: cssColor(options.color ?? '#ff9f43'),
      outlineColor: cssColor(options.outlineColor ?? '#fff5db', options.outlineAlpha ?? 0.95),
      outlineWidth: options.outlineWidth ?? 2,
      disableDepthTestDistance: options.disableDepthTestDistance ?? 0,
    },
  });
}

function billboardEntity(position, image, options = {}) {
  return state.main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian(position)),
    billboard: {
      image,
      scale: options.scale ?? 0.3,
      horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
      disableDepthTestDistance: options.disableDepthTestDistance ?? 0,
      color: options.color ?? Cesium.Color.WHITE,
    },
  });
}

function earthSurfacePoint(earthPos, basis, latDeg, lonDeg, radiusMultiplier = 1.006) {
  const lat = latDeg * D2R;
  const lon = lonDeg * D2R;
  const x = Math.cos(lat) * Math.cos(lon);
  const y = Math.cos(lat) * Math.sin(lon);
  const z = Math.sin(lat);
  const unit = add(add(scale(basis.p, x), scale(basis.q, y)), scale(basis.z, z));
  return add(earthPos, scale(unit, EARTH_R * radiusMultiplier));
}

function tiltArcPoints(center, a, b, radius, count = 28) {
  const points = [];
  for (let i = 0; i <= count; i += 1) {
    const t = i / count;
    const v = normalize(add(scale(a, 1 - t), scale(b, t)));
    points.push(add(center, scale(v, radius)));
  }
  return points;
}

function makeGlowDataUrl(kind) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  if (kind === 'sun') {
    gradient.addColorStop(0, 'rgba(255, 247, 205, 0.92)');
    gradient.addColorStop(0.18, 'rgba(255, 221, 117, 0.66)');
    gradient.addColorStop(0.42, 'rgba(255, 168, 52, 0.25)');
    gradient.addColorStop(0.7, 'rgba(255, 133, 20, 0.06)');
    gradient.addColorStop(1, 'rgba(255, 133, 20, 0)');
  } else {
    gradient.addColorStop(0, 'rgba(75, 174, 255, 0)');
    gradient.addColorStop(0.42, 'rgba(75, 174, 255, 0)');
    gradient.addColorStop(0.54, 'rgba(107, 210, 255, 0.30)');
    gradient.addColorStop(0.68, 'rgba(52, 134, 220, 0.08)');
    gradient.addColorStop(1, 'rgba(52, 134, 220, 0)');
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 256, 256);
  return canvas.toDataURL('image/png');
}

function buildStarfield() {
  const canvas = document.createElement('canvas');
  canvas.width = 1600;
  canvas.height = 1000;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#02060d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const nebula = ctx.createRadialGradient(1040, 300, 40, 1040, 300, 610);
  nebula.addColorStop(0, 'rgba(22, 88, 128, 0.16)');
  nebula.addColorStop(0.48, 'rgba(12, 44, 76, 0.07)');
  nebula.addColorStop(1, 'rgba(2, 6, 13, 0)');
  ctx.fillStyle = nebula;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const nebula2 = ctx.createRadialGradient(390, 720, 20, 390, 720, 480);
  nebula2.addColorStop(0, 'rgba(62, 42, 108, 0.12)');
  nebula2.addColorStop(1, 'rgba(2, 6, 13, 0)');
  ctx.fillStyle = nebula2;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  let seed = 17491;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < 620; i += 1) {
    const x = random() * canvas.width;
    const y = random() * canvas.height;
    const radius = random() < 0.92 ? 0.35 + random() * 0.9 : 1.1 + random() * 1.1;
    const alpha = 0.18 + random() * 0.72;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(222, 240, 255, ${alpha})`;
    ctx.fill();
    if (radius > 1.45) {
      ctx.beginPath();
      ctx.arc(x, y, radius * 4.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(155, 208, 255, ${alpha * 0.055})`;
      ctx.fill();
    }
  }

  const starfield = document.getElementById('starfield');
  starfield.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;
}

function setLoadingDetail(text) {
  if (el.loadingDetail) el.loadingDetail.textContent = text;
}

function showFatal(title, detail) {
  const loading = document.getElementById('loading');
  if (!loading) return;
  const titleNode = document.getElementById('loadingTitle');
  const copyNode = document.getElementById('loadingCopy');
  const detailNode = document.getElementById('loadingDetail');
  if (titleNode) titleNode.textContent = title;
  if (copyNode) copyNode.textContent = '本演示需要支持 WebGL 的现代浏览器，并通过本地 HTTP 服务器打开。';
  if (detailNode) detailNode.textContent = detail;
  loading.classList.remove('is-hidden');
  loading.style.pointerEvents = 'auto';
}

function loadImage(url, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const image = new Image();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    image.onload = () => finish(image);
    image.onerror = () => finish(null);
    image.src = url;
  });
}

async function buildEarthTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#061a2e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tileSize = 256;
  const columns = 8;
  const rows = 4;
  const base = new URL(
    '../China-physical-atlas/vendor/cesium/Assets/Textures/NaturalEarthII/2/',
    window.location.href
  ).href;

  const jobs = [];
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      jobs.push({
        x,
        y,
        promise: loadImage(`${base}${x}/${y}.jpg`, 9000),
      });
    }
  }

  setLoadingDetail('正在拼接 Natural Earth II 地球纹理…');
  const images = await Promise.all(jobs.map((job) => job.promise));
  let loaded = 0;
  jobs.forEach((job, index) => {
    const image = images[index];
    if (!image) return;
    loaded += 1;
    // Cesium / TMS tiles store y=0 at the south; flip into an equirectangular map.
    ctx.drawImage(image, job.x * tileSize, (rows - 1 - job.y) * tileSize, tileSize, tileSize);
  });

  if (loaded < 8) {
    setLoadingDetail('地球底图未完全加载，使用示意纹理。');
    ctx.fillStyle = 'rgba(8, 36, 60, 0.82)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.20)';
    ctx.lineWidth = 2;
    for (let i = 0; i <= 24; i += 1) {
      const x = (i / 24) * canvas.width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let j = 0; j <= 12; j += 1) {
      const y = (j / 12) * canvas.height;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }
  }

  state.textureLoaded = loaded;
  state.textureTotal = jobs.length;
  setLoadingDetail(`地球纹理：${loaded}/${jobs.length} 个切片`);

  let url;
  try {
    url = canvas.toDataURL('image/jpeg', 0.88);
  } catch (error) {
    console.warn('Earth texture encoding failed, using a plain fallback.', error);
    const fallback = document.createElement('canvas');
    fallback.width = 1024;
    fallback.height = 512;
    const fctx = fallback.getContext('2d');
    fctx.fillStyle = '#082238';
    fctx.fillRect(0, 0, fallback.width, fallback.height);
    url = fallback.toDataURL('image/jpeg', 0.75);
  }

  return { url, loaded, total: jobs.length };
}

function initMain() {
  setLoadingDetail('正在初始化太阳为中心的 Cesium 场景…');
  const widget = new Cesium.CesiumWidget('mainScene', {
    globe: false,
    skyBox: false,
    skyAtmosphere: false,
    scene3DOnly: true,
    useDefaultRenderLoop: true,
    requestRenderMode: false,
    contextOptions: {
      webgl: {
        alpha: true,
        antialias: true,
      },
    },
    creditContainer: document.getElementById('mainCredits'),
  });

  const scene = widget.scene;
  scene.backgroundColor = Cesium.Color.TRANSPARENT;
  scene.screenSpaceCameraController.enableInputs = false;
  scene.camera.frustum.fov = Cesium.Math.toRadians(42);
  scene.camera.frustum.near = 0.05;
  scene.camera.frustum.far = 500;
  scene.requestRender();

  widget.scene.renderError.addEventListener((_scene, error) => {
    console.error('Main Cesium render error:', error);
    showToast('主视图渲染出现异常，请尝试刷新页面。');
  });

  state.main = widget;
  buildMainEntities();
  state.camera.distance = computeInitialCameraDistance();
  setMainCamera();
  bindMainPointerControls();
  scene.requestRender();
}

function computeInitialCameraDistance() {
  const left = document.querySelector('.time-panel')?.getBoundingClientRect();
  const right = document.querySelector('.right-column')?.getBoundingClientRect();
  const centralWidth = left && right ? right.left - left.right : window.innerWidth * 0.55;
  const centralHeight = window.innerHeight - 160;
  const widthDistance = (58 * 530) / Math.max(340, centralWidth * 0.82);
  const heightDistance = (58 * 482) / Math.max(300, centralHeight * 0.88);
  return clamp(Math.max(widthDistance, heightDistance), 34, 68);
}

function buildMainEntities() {
  const main = state.main;
  const E = state.mainEntities;
  const ecliptic = eclipticBasis(OBLIQUITY);
  state.ecliptic = ecliptic;
  const normal = ecliptic.normal;

  const sunGlow = makeGlowDataUrl('sun');
  const earthGlow = makeGlowDataUrl('earth');

  E.sun = main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian([0, 0, 0])),
    ellipsoid: {
      radii: new Cesium.Cartesian3(SUN_R, SUN_R, SUN_R),
      material: new Cesium.ColorMaterialProperty(cssColor('#ffd166', 0.98)),
    },
  });
  E.sunGlow = billboardEntity([0, 0, 0], sunGlow, { scale: 0.40 });
  E.sunLabel = labelEntity('太阳', [0, 0, 0], {
    color: '#ffe7a1',
    font: '600 12px "Microsoft YaHei", sans-serif',
    offsetY: -34,
  });

  // Ecliptic disk: a translucent plane whose normal differs from the polar axis.
  const diskPositions = [];
  for (let i = 0; i <= 180; i += 1) {
    const angle = (i / 180) * Math.PI * 2;
    diskPositions.push(add(eclipticPoint(angle, ECLIPTIC_RADIUS, OBLIQUITY), scale(normal, -0.06)));
  }
  try {
    E.eclipticDisk = main.entities.add({
      polygon: {
        hierarchy: new Cesium.PolygonHierarchy(toCartesians(diskPositions)),
        material: new Cesium.ColorMaterialProperty(cssColor('#4aa8ff', 0.14)),
        perPositionHeight: true,
      },
    });
  } catch (error) {
    console.warn('Ecliptic polygon could not be created; the ring will still be shown.', error);
  }

  E.eclipticRing = lineEntity(
    Array.from({ length: 181 }, (_, i) => {
      const angle = (i / 180) * Math.PI * 2;
      return add(eclipticPoint(angle, ECLIPTIC_RADIUS, OBLIQUITY), scale(normal, 0.01));
    }),
    { color: '#5db7ff', alpha: 0.32, width: 1.5 }
  );

  for (let i = 0; i < 8; i += 1) {
    const angle = (i / 8) * Math.PI * 2;
    lineEntity(
      [
        [0, 0, 0],
        add(eclipticPoint(angle, ECLIPTIC_RADIUS * 0.99, OBLIQUITY), scale(normal, 0.005)),
      ],
      { color: '#69bfff', alpha: 0.13, width: 1 }
    );
  }

  E.eclipticLabel = main.entities.add({
    position: new Cesium.ConstantPositionProperty(
      toCartesian(add(eclipticPoint(Math.PI * 1.27, ECLIPTIC_RADIUS * 1.04, OBLIQUITY), scale(normal, 0.02)))
    ),
    label: labelGraphics('黄道面\n公转轨道面', {
      color: '#88c9ff',
      font: '600 11px "Microsoft YaHei", sans-serif',
      offsetY: -6,
      verticalOrigin: Cesium.VerticalOrigin.TOP,
      backgroundAlpha: 0.62,
    }),
  });

  E.orbit = lineEntity(
    Array.from({ length: 257 }, (_, i) => {
      const angle = (i / 256) * Math.PI * 2;
      return add(eclipticPoint(angle, ORBIT_R, OBLIQUITY), scale(normal, 0.025));
    }),
    { color: '#7dd3fc', alpha: 0.88, width: 2.2 }
  );

  // Earth and its grid are schematic; the close-up carries the real map.
  E.earth = main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian([ORBIT_R, 0, 0])),
    ellipsoid: {
      radii: new Cesium.Cartesian3(EARTH_R, EARTH_R, EARTH_R),
      material: new Cesium.ColorMaterialProperty(cssColor('#1d5b82', 0.98)),
      outline: true,
      outlineColor: cssColor('#7dd3fc', 0.38),
      outlineWidth: 1,
    },
  });
  E.earthGlow = billboardEntity([ORBIT_R, 0, 0], earthGlow, { scale: 0.24 });

  E.earthLabel = main.entities.add({
    position: new Cesium.ConstantPositionProperty(toCartesian([ORBIT_R, 0, 0])),
    label: labelGraphics('地球（示意）', {
      color: '#dff5ff',
      font: '600 11px "Microsoft YaHei", sans-serif',
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
      offsetX: 18,
      offsetY: 0,
    }),
  });

  E.meridians = [0, 90, 180, 270].map((lon) => ({
    lon,
    entity: lineEntity([[0, 0, 0], [0, 0, 0.001]], {
      color: lon === 0 ? '#8ff0c8' : '#7dd3fc',
      alpha: lon === 0 ? 0.62 : 0.24,
      width: lon === 0 ? 1.2 : 1,
    }),
  }));

  E.latitudes = [
    { lat: 0, color: '#e9f5ff', alpha: 0.48, width: 1.1 },
    { lat: 23.44, color: '#ffd166', alpha: 0.38, width: 1 },
    { lat: -23.44, color: '#ffd166', alpha: 0.38, width: 1 },
    { lat: 66.56, color: '#7dd3fc', alpha: 0.19, width: 1 },
    { lat: -66.56, color: '#7dd3fc', alpha: 0.19, width: 1 },
  ].map((item) => ({
    ...item,
    entity: lineEntity([[0, 0, 0], [0, 0, 0.001]], {
      color: item.color,
      alpha: item.alpha,
      width: item.width,
    }),
  }));

  E.terminator = lineEntity([[0, 0, 0], [0, 0, 0.001]], {
    color: '#ffd166',
    alpha: 0.94,
    width: 2.1,
  });
  E.subsolar = pointEntity([ORBIT_R, 0, 0], {
    color: '#ff9f43',
    pixelSize: 6,
    outlineColor: '#fff5db',
    outlineWidth: 2,
  });

  E.axis = lineEntity([[0, 0, 0], [0, 0, 0.001]], {
    color: '#7cf5d4',
    alpha: 0.88,
    width: 2.2,
  });
  E.normal = lineEntity([[0, 0, 0], [0, 0, 0.001]], {
    color: '#e4f1ff',
    alpha: 0.48,
    width: 1.1,
    dashed: true,
    dashLength: 10,
  });
  E.tiltArc = lineEntity([[0, 0, 0], [0, 0, 0.001]], {
    color: '#ffd166',
    alpha: 0.80,
    width: 2,
  });
  E.sunEarthLine = lineEntity([[0, 0, 0], [0, 0, 0.001]], {
    color: '#ffd166',
    alpha: 0.16,
    width: 1,
    dashed: true,
    dashLength: 16,
  });

  E.axisLabel = labelEntity('地轴', [0, 0, 0], {
    color: '#a8ffe8',
    font: '600 10px "Microsoft YaHei", sans-serif',
    offsetY: -6,
  });
  E.season = {};
  for (const event of state.events) {
    const position = add(earthPositionEquatorial(event.lambda, ORBIT_R), scale(normal, 0.035));
    const labelOffsetX = event.key === 'autumn' ? -34 : event.key === 'spring' ? 10 : 0;
    const entity = main.entities.add({
      position: new Cesium.ConstantPositionProperty(toCartesian(position)),
      point: {
        pixelSize: 9,
        color: cssColor(SEASON_COLORS[event.key]),
        outlineColor: cssColor('#f4fbff', 0.88),
        outlineWidth: 2,
        disableDepthTestDistance: 0,
      },
      label: labelGraphics(formatSeasonLabel(event), {
        color: SEASON_COLORS[event.key],
        font: '600 11px "Microsoft YaHei", sans-serif',
        offsetX: labelOffsetX,
        offsetY: -16,
      }),
    });
    entity.seasonKey = event.key;
    E.season[event.key] = entity;
  }

  updateSeasonEntities();
}

function formatSeasonLabel(event) {
  return `${event.name} · ${monthDay(event.date)}\n${event.directText}`;
}

function monthDay(date) {
  return monthDayFormatter.format(date);
}

function updateSeasonEntities() {
  if (!state.main || !state.mainEntities.season) return;
  const normal = state.ecliptic?.normal ?? eclipticBasis(OBLIQUITY).normal;
  for (const event of state.events) {
    const entity = state.mainEntities.season[event.key];
    if (!entity) continue;
    const position = add(earthPositionEquatorial(event.lambda, ORBIT_R), scale(normal, 0.035));
    setPosition(entity, position);
    entity.label.text = formatSeasonLabel(event);
  }
  fillSeasonDates();
}

function fillSeasonDates() {
  for (const event of state.events) {
    const node = document.getElementById(`${event.key}Date`);
    if (node) node.textContent = monthDay(event.date);
  }
}

function setMainCamera() {
  if (!state.main) return;
  const { theta, phi, distance } = state.camera;
  const cp = Math.cos(phi);
  const sp = Math.sin(phi);
  const position = new Cesium.Cartesian3(
    distance * cp * Math.cos(theta),
    distance * cp * Math.sin(theta),
    distance * sp
  );
  const direction = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.negate(position, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  const right = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(direction, Cesium.Cartesian3.UNIT_Z, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  const up = Cesium.Cartesian3.normalize(
    Cesium.Cartesian3.cross(right, direction, new Cesium.Cartesian3()),
    new Cesium.Cartesian3()
  );
  state.main.camera.setView({
    destination: position,
    orientation: { direction, up },
  });
  state.main.scene.requestRender();
}

function bindMainPointerControls() {
  const canvas = state.main.scene.canvas;
  canvas.style.touchAction = 'none';
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
    lastX = event.clientX;
    lastY = event.clientY;
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch (_error) {
      // Ignore browsers that do not support pointer capture here.
    }
    canvas.style.cursor = 'grabbing';
  });

  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    if (Math.abs(event.clientX - startX) + Math.abs(event.clientY - startY) > 4) {
      moved = true;
    }
    state.camera.theta -= dx * 0.005;
    state.camera.phi = clamp(state.camera.phi + dy * 0.005, -CAMERA_LIMITS.phi, CAMERA_LIMITS.phi);
    setMainCamera();
    event.preventDefault();
  });

  const finishDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    canvas.style.cursor = 'grab';
    try {
      canvas.releasePointerCapture(event.pointerId);
    } catch (_error) {
      // Ignore.
    }
    if (!moved) {
      pickMainScene(event);
    }
  };

  canvas.addEventListener('pointerup', finishDrag);
  canvas.addEventListener('pointercancel', () => {
    dragging = false;
    canvas.style.cursor = 'grab';
  });

  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const delta = clamp(event.deltaY, -240, 240);
      state.camera.distance = clamp(
        state.camera.distance * Math.exp(delta * 0.0015),
        CAMERA_LIMITS.min,
        CAMERA_LIMITS.max
      );
      setMainCamera();
    },
    { passive: false }
  );

  canvas.addEventListener('dblclick', () => {
    state.camera = { ...INITIAL_CAMERA };
    setMainCamera();
  });
}

function pickMainScene(event) {
  if (!state.main) return;
  const rect = state.main.scene.canvas.getBoundingClientRect();
  const position = new Cesium.Cartesian2(event.clientX - rect.left, event.clientY - rect.top);
  const picked = state.main.scene.pick(position);
  if (picked?.id?.seasonKey) {
    jumpToSeason(picked.id.seasonKey);
  }
}

function initCloseup(textureUrl) {
  setLoadingDetail('正在建立地球特写与晨昏线…');
  const viewer = new Cesium.Viewer('earthView', {
    baseLayer: false,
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
    scene3DOnly: true,
    shouldAnimate: false,
    requestRenderMode: false,
    creditContainer: document.getElementById('earthCredits'),
    contextOptions: {
      webgl: {
        alpha: true,
        antialias: true,
      },
    },
  });

  const scene = viewer.scene;
  scene.backgroundColor = Cesium.Color.TRANSPARENT;
  scene.globe.enableLighting = true;
  scene.globe.baseColor = cssColor('#0b2238');
  scene.globe.showGroundAtmosphere = false;
  scene.globe.depthTestAgainstTerrain = false;
  scene.globe.maximumScreenSpaceError = 2;
  scene.skyAtmosphere.show = false;
  scene.skyBox.show = false;
  scene.moon.show = false;
  scene.fog.enabled = false;
  scene.screenSpaceCameraController.enableInputs = false;

  try {
    const provider = new Cesium.SingleTileImageryProvider({
      url: textureUrl,
      rectangle: Cesium.Rectangle.MAX_VALUE,
      credit: 'Natural Earth II',
    });
    viewer.imageryLayers.addImageryProvider(provider);
  } catch (error) {
    console.warn('Could not add the single-tile Earth imagery.', error);
    showToast('地球底图加载失败，特写将显示基础球体。');
  }

  viewer.scene.renderError.addEventListener((_scene, error) => {
    console.error('Close-up Cesium render error:', error);
    showToast('地球特写渲染出现异常。');
  });

  state.close = viewer;
  buildCloseupEntities();
  updateCloseup(state.lastSun);
  viewer.scene.requestRender();
}

function buildCloseupEntities() {
  const close = state.close;
  const E = state.closeEntities;
  const R = EARTH_RADIUS_M;

  E.latitudeLines = [
    { lat: 0, color: '#e9f5ff', alpha: 0.20 },
    { lat: 23.44, color: '#ffd166', alpha: 0.25 },
    { lat: -23.44, color: '#ffd166', alpha: 0.25 },
  ].map((item) => {
    const positions = [];
    for (let lon = -180; lon <= 180; lon += 2) {
      positions.push(Cesium.Cartesian3.fromDegrees(lon, item.lat, 11000));
    }
    return close.entities.add({
      polyline: {
        positions,
        width: 1.2,
        material: new Cesium.ColorMaterialProperty(cssColor(item.color, item.alpha)),
        arcType: Cesium.ArcType.NONE,
      },
    });
  });

  E.terminator = close.entities.add({
    polyline: {
      positions: [
        Cesium.Cartesian3.fromDegrees(0, 0, 12000),
        Cesium.Cartesian3.fromDegrees(1, 0, 12000),
      ],
      width: 2.4,
      material: new Cesium.ColorMaterialProperty(cssColor('#ffd166', 0.96)),
      arcType: Cesium.ArcType.NONE,
    },
  });

  E.axis = close.entities.add({
    polyline: {
      positions: [new Cesium.Cartesian3(0, 0, -R * 1.28), new Cesium.Cartesian3(0, 0, R * 1.28)],
      width: 2,
      material: new Cesium.ColorMaterialProperty(cssColor('#7cf5d4', 0.88)),
      arcType: Cesium.ArcType.NONE,
    },
  });

  E.axisLabel = close.entities.add({
    position: new Cesium.ConstantPositionProperty(new Cesium.Cartesian3(0, 0, R * 1.33)),
    label: {
      text: '地轴',
      font: '600 11px "Microsoft YaHei", sans-serif',
      fillColor: cssColor('#a8ffe8'),
      outlineColor: cssColor('#020812', 0.9),
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true,
      backgroundColor: cssColor('#04101e', 0.7),
      backgroundPadding: new Cesium.Cartesian2(6, 4),
      pixelOffset: new Cesium.Cartesian2(0, -10),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  E.subsolar = close.entities.add({
    position: new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(0, 0, 12000)),
    point: {
      pixelSize: 9,
      color: cssColor('#ff9f43'),
      outlineColor: cssColor('#fff5db'),
      outlineWidth: 2,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    label: {
      text: '太阳直射点',
      font: '600 11px "Microsoft YaHei", sans-serif',
      fillColor: cssColor('#ffd7a1'),
      outlineColor: cssColor('#020812', 0.95),
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true,
      backgroundColor: cssColor('#04101e', 0.75),
      backgroundPadding: new Cesium.Cartesian2(6, 4),
      pixelOffset: new Cesium.Cartesian2(0, -20),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
  });

  E.sunRay = close.entities.add({
    polyline: {
      positions: [Cesium.Cartesian3.fromDegrees(0, 0, 12000), Cesium.Cartesian3.fromDegrees(0, 0, 12000)],
      width: 1.2,
      material: new Cesium.ColorMaterialProperty(cssColor('#ffd166', 0.42)),
      arcType: Cesium.ArcType.NONE,
    },
  });
}

function updateCloseup(sunState) {
  if (!state.close) return;
  const sun = sunState ?? state.lastSun;
  if (!sun) return;
  const close = state.close;
  const basis = earthFixedBasis(sun.gmst);
  const sunEF = sunVectorEarthFixed(sun.sunDirectionEquatorial, basis);
  const sub = latLonFromUnit(sunEF);

  setCartesianPosition(state.closeEntities.subsolar, Cesium.Cartesian3.fromDegrees(sub.lon, sub.lat, 12000));
  state.closeEntities.subsolar.label.text = '太阳直射点';

  const terminator = terminatorUnitPoints(sunEF, 180).map((unit) => {
    const ll = latLonFromUnit(unit);
    return Cesium.Cartesian3.fromDegrees(ll.lon, ll.lat, 12000);
  });
  setCartesianLine(state.closeEntities.terminator, terminator);

  const surface = Cesium.Cartesian3.fromDegrees(sub.lon, sub.lat, 12000);
  const rayEnd = new Cesium.Cartesian3(
    sunEF[0] * EARTH_RADIUS_M * 1.62,
    sunEF[1] * EARTH_RADIUS_M * 1.62,
    sunEF[2] * EARTH_RADIUS_M * 1.62
  );
  setCartesianLine(state.closeEntities.sunRay, [surface, rayEnd]);

  const cameraLon = norm180(sub.lon - 45);
  const cameraLat = clamp(sub.lat + 18, -55, 55);
  close.camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(cameraLon, cameraLat, EARTH_RADIUS_M * 2.35),
    orientation: {
      heading: 0,
      pitch: -Cesium.Math.PI_OVER_TWO,
      roll: 0,
    },
  });

  close.clock.currentTime = Cesium.JulianDate.fromDate(state.currentDate);
  close.clock.shouldAnimate = false;
  close.scene.requestRender();
}

function ensureEventsForDate() {
  const year = beijingYear(state.currentDate);
  if (year === state.eventsYear) return;
  state.eventsYear = year;
  state.events = seasonEvents(year);
  updateSeasonEntities();
}

function beijingYear(date) {
  return Number(beijingYearFormatter.format(date));
}

function updateAll() {
  if (!state.main) return;
  ensureEventsForDate();

  const jd = julianDateFromDate(state.currentDate);
  const sun = sunPosition(jd);
  const S = sun.sunDirectionEquatorial;
  const earthPos = scale(S, -ORBIT_R);
  const basis = earthFixedBasis(sun.gmst);
  const sunEF = sunVectorEarthFixed(S, basis);
  state.lastSun = { ...sun, sunDirectionEquatorial: S, earthPos, basis, sunEF };

  updateMainScene(sun, S, earthPos, basis);
  updateCloseup(state.lastSun);
  updateReadouts(state.lastSun);
  state.main.scene.requestRender();
}

function updateMainScene(sun, sunDirection, earthPos, basis) {
  const E = state.mainEntities;
  const eclipticNormal = state.ecliptic.normal;

  setPosition(E.earth, earthPos);
  setPosition(E.earthGlow, earthPos);
  setPosition(E.earthLabel, earthPos);

  for (const meridian of E.meridians) {
    const points = [];
    for (let lat = -90; lat <= 90; lat += 5) {
      points.push(earthSurfacePoint(earthPos, basis, lat, meridian.lon, 1.012));
    }
    setLine(meridian.entity, points);
  }

  for (const latitude of E.latitudes) {
    const points = [];
    for (let lon = 0; lon <= 360; lon += 3) {
      points.push(earthSurfacePoint(earthPos, basis, latitude.lat, lon, 1.012));
    }
    setLine(latitude.entity, points);
  }

  const terminator = terminatorUnitPoints(sunDirection, 180).map((unit) =>
    add(earthPos, scale(unit, EARTH_R * 1.020))
  );
  setLine(E.terminator, terminator);
  setPosition(E.subsolar, add(earthPos, scale(sunDirection, EARTH_R * 1.030)));

  setLine(E.sunEarthLine, [[0, 0, 0], earthPos]);

  const axisTop = add(earthPos, scale(Z_AXIS, EARTH_R * 2.28));
  const axisBottom = add(earthPos, scale(Z_AXIS, -EARTH_R * 2.28));
  setLine(E.axis, [axisBottom, axisTop]);
  setPosition(E.axisLabel, add(earthPos, scale(Z_AXIS, EARTH_R * 2.52)));

  const normalTop = add(earthPos, scale(eclipticNormal, EARTH_R * 2.28));
  const normalBottom = add(earthPos, scale(eclipticNormal, -EARTH_R * 2.28));
  setLine(E.normal, [normalBottom, normalTop]);

  setLine(E.tiltArc, tiltArcPoints(earthPos, Z_AXIS, eclipticNormal, EARTH_R * 1.53, 28));
}

function updateReadouts(sunState) {
  const sun = sunState;
  const sub = latLonFromUnit(sun.sunEF);
  const lambdaDeg = sun.lambdaDeg > 359.5 ? 0 : sun.lambdaDeg;
  const phase = seasonPhase(lambdaDeg);
  const active = state.events.find(
    (event) => Math.abs(norm180(lambdaDeg - event.target)) < 2.2
  );
  state.activeSeasonKey = active?.key ?? null;

  const latText = formatLatitude(sub.lat);
  const lonText = formatLongitude(sub.lon);
  if (el.subsolarValue) el.subsolarValue.textContent = latText;
  if (el.subsolarLon) {
    el.subsolarLon.textContent = `${lonText} · 北京时间 ${shortTimeFormatter.format(state.currentDate)}`;
  }

  if (el.gaugeMarker) {
    const percent = ((clamp(sub.lat, -23.44, 23.44) + 23.44) / 46.88) * 100;
    el.gaugeMarker.style.left = `${percent.toFixed(2)}%`;
  }

  if (el.phaseText) el.phaseText.textContent = phase.text;
  if (el.hemisphereText) el.hemisphereText.textContent = phase.hemisphere.replace('北半球', '');
  if (el.seasonBadge) {
    el.seasonBadge.textContent = active ? `${active.name}附近` : '公转中';
  }

  if (el.beijingReadout) {
    el.beijingReadout.textContent = `北京时间 ${formatBeijing(state.currentDate)}`;
  }
  if (el.utcReadout) {
    el.utcReadout.textContent = `UTC ${formatUTC(state.currentDate)}`;
  }

  document.querySelectorAll('[data-season]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.season === state.activeSeasonKey);
  });

  if (state.eventsYear !== beijingYear(state.currentDate)) {
    fillSeasonDates();
  }
}

function formatLatitude(lat) {
  const abs = Math.abs(lat);
  if (abs < 0.05) return '赤道 0.0°';
  return `${lat > 0 ? '北纬' : '南纬'} ${abs.toFixed(1)}°`;
}

function formatLongitude(lon) {
  const normalized = norm180(lon);
  const abs = Math.abs(normalized);
  if (abs < 0.05) return '本初子午线 0.0°';
  return `${normalized > 0 ? '东经' : '西经'} ${abs.toFixed(1)}°`;
}

function setDate(date, options = {}) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return;
  state.currentDate = new Date(date.getTime());
  if (options.pause) setPlaying(false);
  ensureEventsForDate();
  updateAll();
  updateDateInput();
  if (options.toast) showToast(options.toast);
}

function updateDateInput() {
  if (!el.dateTime) return;
  if (document.activeElement === el.dateTime) return;
  el.dateTime.value = formatBeijingInput(state.currentDate);
}

function jumpToSeason(key) {
  const event = state.events.find((item) => item.key === key);
  if (!event) return;
  setDate(event.date, {
    pause: true,
    toast: `已跳到 ${state.eventsYear} 年${event.name} · 北京时间 ${monthDay(event.date)} ${shortTimeFormatter.format(event.date)}`,
  });
}

function setPlaying(playing) {
  state.playing = playing;
  if (el.playBtn) {
    el.playBtn.classList.toggle('is-playing', playing);
    el.playBtn.textContent = playing ? '❚❚ 暂停' : '▶ 播放';
  }
  if (playing) {
    state.lastFrame = performance.now();
    state.lastSceneUpdate = 0;
  }
}

function stepMinutes(minutes) {
  if (!Number.isFinite(minutes)) return;
  setPlaying(false);
  setDate(new Date(state.currentDate.getTime() + minutes * 60000), { pause: false });
}

function showToast(message) {
  if (!el.toast) return;
  el.toast.textContent = message;
  el.toast.classList.add('is-visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    el.toast.classList.remove('is-visible');
  }, 3200);
}

function initUI() {
  el.dateTime.value = formatBeijingInput(state.currentDate);
  el.speedSelect.value = String(state.speedDaysPerSec);

  el.dateTime.addEventListener('change', () => {
    const parsed = parseBeijingInput(el.dateTime.value);
    if (!parsed) {
      showToast('时间格式无效，请输入有效的日期时间。');
      el.dateTime.value = formatBeijingInput(state.currentDate);
      return;
    }
    setDate(parsed, { pause: true });
  });

  el.playBtn.addEventListener('click', () => {
    setPlaying(!state.playing);
  });

  el.speedSelect.addEventListener('change', () => {
    const value = Number(el.speedSelect.value);
    if (Number.isFinite(value) && value > 0) {
      state.speedDaysPerSec = value;
      state.lastFrame = performance.now();
      if (state.playing) state.lastSceneUpdate = 0;
    }
  });

  el.nowBtn.addEventListener('click', () => {
    setDate(new Date(), { pause: true, toast: '已回到当前时刻。' });
  });

  document.querySelectorAll('[data-step]').forEach((button) => {
    button.addEventListener('click', () => {
      stepMinutes(Number(button.dataset.step));
    });
  });

  document.querySelectorAll('[data-season]').forEach((button) => {
    button.addEventListener('click', () => {
      jumpToSeason(button.dataset.season);
    });
  });

  el.resetView.addEventListener('click', () => {
    state.camera = { ...INITIAL_CAMERA };
    setMainCamera();
    showToast('视角已重置。');
  });

  window.addEventListener('resize', () => {
    if (state.main) {
      state.main.resize();
      state.main.scene.requestRender();
    }
    if (state.close) {
      state.close.resize();
      state.close.scene.requestRender();
    }
  });

  window.addEventListener('keydown', (event) => {
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (event.code === 'Space') {
      event.preventDefault();
      setPlaying(!state.playing);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepMinutes(-1440);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepMinutes(1440);
    }
  });
}

function animationLoop() {
  const now = performance.now();
  if (state.playing) {
    if (!state.lastFrame) state.lastFrame = now;
    const dt = Math.min(0.14, (now - state.lastFrame) / 1000);
    state.currentDate = new Date(
      state.currentDate.getTime() + dt * state.speedDaysPerSec * 86400000
    );
    if (now - state.lastSceneUpdate > 45) {
      updateAll();
      state.lastSceneUpdate = now;
    }
    if (now - state.lastInputUpdate > 520) {
      updateDateInput();
      state.lastInputUpdate = now;
    }
  }
  state.lastFrame = now;
}

async function boot() {
  cacheElements();
  buildStarfield();
  setLoadingDetail('正在初始化 Cesium 场景…');

  if (!window.Cesium) {
    showFatal('CesiumJS 未加载', '请确认 vendor/cesium 路径正确。');
    return;
  }

  try {
    initMain();
    setLoadingDetail('正在载入地球底图…');
    const texture = await buildEarthTexture();
    state.textureUrl = texture.url;

    try {
      initCloseup(texture.url);
    } catch (error) {
      console.error('Close-up viewer failed:', error);
      state.close = null;
      state.closeEntities = {};
      if (el.earthView) {
        el.earthView.innerHTML = '<div style="padding:18px;color:#91a9c2;font-size:12px;line-height:1.7">地球特写暂不可用。<br>请确认浏览器支持 WebGL，并刷新页面。</div>';
      }
    }

    initUI();
    ensureEventsForDate();
    updateAll();
    updateDateInput();
    state.ready = true;
    window.setInterval(animationLoop, 50);

    window.setTimeout(() => el.loading.classList.add('is-hidden'), 220);

    if (texture.loaded < texture.total) {
      showToast(`地球底图已加载 ${texture.loaded}/${texture.total} 个切片，缺失部分使用示意纹理。`);
    }
  } catch (error) {
    console.error('Orbit prototype boot failed:', error);
    showFatal('三维场景未能启动', error?.message ?? String(error));
  }
}

window.addEventListener('error', (event) => {
  console.error('Window error:', event.error ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled rejection:', event.reason);
});
window.addEventListener('pagehide', () => {
  try { state.close?.destroy(); } catch (error) { console.warn('Close-up cleanup:', error); }
  try { state.main?.destroy(); } catch (error) { console.warn('Main scene cleanup:', error); }
});

boot();
