/**
 * ENSO-interaction 本地静态服务
 *   用途：浏览器在 file:// 下会拦截模块与 Cesium 资源，必须通过 http:// 打开。
 *   用法：node server.mjs            自动打开浏览器
 *         node server.mjs --no-open  只启动服务
 */
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const NO_OPEN = process.argv.includes('--no-open');
const START_PORT = Number(process.env.PORT) || 8124;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

function resolveInside(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch (e) {
    return null;
  }
  const rel = path.normalize(decoded).replace(/^[\\/]+/, '');
  const full = path.join(ROOT, rel);
  const rootWithSep = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  return full === ROOT || full.startsWith(rootWithSep) ? full : null;
}

async function serveFile(res, filePath, method) {
  let info;
  try {
    info = await stat(filePath);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }

  if (info.isDirectory()) {
    // 优先 index.html；如果被改名成中文文件名，就回退到目录里第一个 .html
    const indexFile = path.join(filePath, 'index.html');
    try {
      await stat(indexFile);
      return serveFile(res, indexFile, method);
    } catch (e) {
      const entries = await readdir(filePath);
      const html = entries.filter((n) => n.toLowerCase().endsWith('.html')).sort()[0];
      if (html) return serveFile(res, path.join(filePath, html), method);
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': info.size,
    'Cache-Control': 'no-cache',
  });

  if (method === 'HEAD') {
    res.end();
    return;
  }

  const stream = createReadStream(filePath);
  stream.on('error', function () { res.destroy(); });
  stream.pipe(res);
}

const server = http.createServer(function (req, res) {
  const target = resolveInside(req.url || '/');
  if (!target) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }
  serveFile(res, target, req.method || 'GET').catch(function () { res.destroy(); });
});

function openBrowser(url) {
  if (NO_OPEN) return;
  const cmd = process.platform === 'win32'
    ? 'start "" "' + url + '"'
    : process.platform === 'darwin'
      ? 'open "' + url + '"'
      : 'xdg-open "' + url + '"';
  exec(cmd, function () {});
}

let port = START_PORT;
let attempts = 0;

server.on('error', function (err) {
  if (err.code === 'EADDRINUSE' && attempts < 12) {
    attempts += 1;
    port += 1;
    server.listen(port, '127.0.0.1');
  } else {
    console.error('[ENSO] 启动失败：' + err.message);
    process.exit(1);
  }
});

server.on('listening', function () {
  console.log('');
  console.log('  ENSO-interaction 已启动');
  console.log('  http://127.0.0.1:' + port + '/');
  console.log('  关闭这个窗口即停止服务。');
  console.log('');
  openBrowser('http://127.0.0.1:' + port + '/');
});

server.listen(port, '127.0.0.1');
