export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const OBLIQUITY_DEG = 23.4392911;
export const OBLIQUITY = OBLIQUITY_DEG * D2R;
export const EARTH_RADIUS_M = 6378137;
export const AU_KM = 149597870.7;

export function norm360(value) {
  return ((value % 360) + 360) % 360;
}

export function norm180(value) {
  const v = norm360(value);
  return v > 180 ? v - 360 : v;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function julianDateFromDate(date) {
  return date.getTime() / 86400000 + 2440587.5;
}

export function dateFromJulianDate(jd) {
  return new Date((jd - 2440587.5) * 86400000);
}

export function meanObliquityRad(t) {
  // Meeus, mean obliquity of the ecliptic, degrees.
  return (23.4392911 - 0.0130042 * t - 1.64e-7 * t * t + 5.04e-7 * t * t * t) * D2R;
}

export function sunPosition(jd) {
  const t = (jd - 2451545.0) / 36525;
  const meanLongitude = norm360(280.46646 + 36000.76983 * t + 0.0003032 * t * t);
  const meanAnomaly = norm360(357.52911 + 35999.05029 * t - 0.0001537 * t * t) * D2R;
  const equationOfCenter =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(meanAnomaly) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * meanAnomaly) +
    0.000289 * Math.sin(3 * meanAnomaly);
  const trueLongitude = meanLongitude + equationOfCenter;
  const omega = (125.04 - 1934.136 * t) * D2R;
  const apparentLongitude = trueLongitude - 0.00569 - 0.00478 * Math.sin(omega);
  const lambda = norm360(apparentLongitude) * D2R;
  const epsilon = meanObliquityRad(t);

  const alpha = Math.atan2(Math.cos(epsilon) * Math.sin(lambda), Math.cos(lambda));
  const delta = Math.asin(clamp(Math.sin(epsilon) * Math.sin(lambda), -1, 1));
  const gmst = norm360(
    280.46061837 +
      360.98564736629 * (jd - 2451545.0) +
      0.000387933 * t * t -
      (t * t * t) / 38710000
  );
  const subsolarLon = norm180(alpha * R2D - gmst);

  return {
    jd,
    t,
    lambda,
    lambdaDeg: lambda * R2D,
    epsilon,
    epsilonDeg: epsilon * R2D,
    alpha,
    alphaDeg: alpha * R2D,
    delta,
    deltaDeg: delta * R2D,
    gmst,
    subsolarLon,
    sunDirectionEquatorial: sunDirectionEquatorial(lambda, epsilon),
  };
}

export function sunDirectionEquatorial(lambdaRad, epsilonRad = OBLIQUITY) {
  return [
    Math.cos(lambdaRad),
    Math.sin(lambdaRad) * Math.cos(epsilonRad),
    Math.sin(lambdaRad) * Math.sin(epsilonRad),
  ];
}

export function earthPositionEquatorial(lambdaRad, radius = 10, epsilonRad = OBLIQUITY) {
  const s = sunDirectionEquatorial(lambdaRad, epsilonRad);
  return [-s[0] * radius, -s[1] * radius, -s[2] * radius];
}

export function eclipticBasis(epsilonRad = OBLIQUITY) {
  return {
    x: [1, 0, 0],
    y: [0, Math.cos(epsilonRad), Math.sin(epsilonRad)],
    normal: [0, -Math.sin(epsilonRad), Math.cos(epsilonRad)],
  };
}

export function eclipticPoint(angleRad, radius = 1, epsilonRad = OBLIQUITY) {
  const x = Math.cos(angleRad) * radius;
  const y = Math.sin(angleRad) * radius;
  return [x, y * Math.cos(epsilonRad), y * Math.sin(epsilonRad)];
}

export function earthFixedBasis(gmstDeg) {
  const g = gmstDeg * D2R;
  return {
    p: [Math.cos(g), Math.sin(g), 0],
    q: [-Math.sin(g), Math.cos(g), 0],
    z: [0, 0, 1],
  };
}

export function unitFromLatLon(latDeg, lonDeg) {
  const lat = latDeg * D2R;
  const lon = lonDeg * D2R;
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
}

export function latLonFromUnit(unit) {
  return {
    lat: Math.asin(clamp(unit[2], -1, 1)) * R2D,
    lon: Math.atan2(unit[1], unit[0]) * R2D,
  };
}

export function sunVectorEarthFixed(sunEquatorial, basis) {
  const { p, q, z } = basis;
  return [dot(sunEquatorial, p), dot(sunEquatorial, q), dot(sunEquatorial, z)];
}

export function terminatorBasis(sunUnit) {
  const reference = Math.abs(sunUnit[2]) > 0.92 ? [0, 1, 0] : [0, 0, 1];
  const u = normalize(cross(sunUnit, reference));
  const v = normalize(cross(sunUnit, u));
  return { u, v };
}

export function terminatorUnitPoints(sunUnit, count = 180) {
  const { u, v } = terminatorBasis(sunUnit);
  const points = [];
  for (let i = 0; i <= count; i += 1) {
    const angle = (i / count) * Math.PI * 2;
    points.push(add(scale(u, Math.cos(angle)), scale(v, Math.sin(angle))));
  }
  return points;
}

export function seasonEvents(year) {
  const events = [
    { key: 'spring', name: '春分', target: 0, guess: Date.UTC(year, 2, 20, 12), directText: '直射赤道' },
    { key: 'summer', name: '夏至', target: 90, guess: Date.UTC(year, 5, 21, 12), directText: '直射北回归线' },
    { key: 'autumn', name: '秋分', target: 180, guess: Date.UTC(year, 8, 22, 12), directText: '直射赤道' },
    { key: 'winter', name: '冬至', target: 270, guess: Date.UTC(year, 11, 21, 12), directText: '直射南回归线' },
  ];
  return events.map((event) => {
    const date = findSeasonEvent(event.target, event.guess);
    const jd = julianDateFromDate(date);
    const sun = sunPosition(jd);
    return {
      ...event,
      date,
      jd,
      lambda: event.target * D2R,
      lambdaDeg: event.target,
    };
  });
}

function findSeasonEvent(targetLongitude, guessUtcMs) {
  const guessJd = guessUtcMs / 86400000 + 2440587.5;
  let low = guessJd - 6;
  let high = guessJd + 6;
  for (let i = 0; i < 64; i += 1) {
    const mid = (low + high) / 2;
    const diff = norm180(sunPosition(mid).lambdaDeg - targetLongitude);
    if (diff < 0) low = mid;
    else high = mid;
  }
  return dateFromJulianDate((low + high) / 2);
}

export function seasonPhase(lambdaDeg) {
  const l = norm360(lambdaDeg);
  const eps = 1e-4;
  if (l < 90 - eps) return { key: 'spring', text: '春分 → 夏至', hemisphere: '北半球春季' };
  if (l < 180 - eps) return { key: 'summer', text: '夏至 → 秋分', hemisphere: '北半球夏季' };
  if (l < 270 - eps) return { key: 'autumn', text: '秋分 → 冬至', hemisphere: '北半球秋季' };
  if (l < 360 - eps) return { key: 'winter', text: '冬至 → 春分', hemisphere: '北半球冬季' };
  return { key: 'spring', text: '春分 → 夏至', hemisphere: '北半球春季' };
}

export function formatBeijing(date) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function formatUTC(date) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'UTC',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function formatBeijingDate(date, includeWeekday = false) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    ...(includeWeekday ? { weekday: 'short' } : {}),
  }).format(date);
}

export function formatBeijingInput(date) {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
}

export function parseBeijingInput(value) {
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0'] = match;
  return new Date(
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second)
    ) - 8 * 3600 * 1000
  );
}

export function dayOfYear(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const current = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return Math.floor((current - start) / 86400000) + 1;
}

export function angleBetweenDeg(a, b) {
  return Math.acos(clamp(dot(normalize(a), normalize(b)), -1, 1)) * R2D;
}

export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

export function scale(v, factor) {
  return [v[0] * factor, v[1] * factor, v[2] * factor];
}

export function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
