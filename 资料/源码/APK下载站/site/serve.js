const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PAGE = path.join(__dirname, 'index.html');
const UPLOAD_DIR = path.join(__dirname, 'files');
const UPLOAD_KEY = '[已隐去]';
let port = parseInt(process.env.PORT, 10) || 8080;

function lanIPs() {
  const out = [];
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach(function (k) {
    (nets[k] || []).forEach(function (n) {
      if (n.family === 'IPv4' && !n.internal && n.address.indexOf('169.254') !== 0) out.push(n.address);
    });
  });
  return out;
}

function sendFile(req, res, file, mode) {
  fs.stat(file, function (err, st) {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('文件不存在');
      return;
    }
    const total = st.size;
    // mode: 'html'=网页直接显示 | 'apk'=APK附件 | 'bin'=其他文件下载
    const types = { html: 'text/html; charset=utf-8', apk: 'application/vnd.android.package-archive', bin: 'application/octet-stream' };
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Type': types[mode] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    };
    // 下载类带附件名；网页不带，靠页面 download 属性保留原文件名
    if (mode === 'apk') {
      headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(file));
    }
    let start = 0, end = total - 1, code = 200;
    const m = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim());
    if (m) {
      if (m[1]) start = parseInt(m[1], 10);
      if (m[2]) end = parseInt(m[2], 10);
      if (isNaN(start) || start >= total) {
        res.writeHead(416, { 'Content-Range': 'bytes */' + total });
        res.end();
        return;
      }
      if (isNaN(end) || end >= total) end = total - 1;
      if (end < start) end = start;
      code = 206;
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + total;
    }
    headers['Content-Length'] = end - start + 1;
    res.writeHead(code, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(file, { start: start, end: end });
    stream.on('error', function () { res.destroy(); });
    stream.pipe(res);
  });
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function safeName(raw) {
  let name;
  try { name = decodeURIComponent(String(raw || '')); } catch (e) { return null; }
  if (!name || name.length > 200) return null;
  if (name.indexOf('/') !== -1 || name.indexOf('\\') !== -1 || name.indexOf('..') !== -1) return null;
  if (/^\./.test(name)) return null;
  return name;
}

function authed(req) { return req.headers['x-upload-key'] === UPLOAD_KEY; }

function fileFor(name) {
  const f = path.resolve(UPLOAD_DIR, name);
  return path.dirname(f) === UPLOAD_DIR ? f : null;
}

const server = http.createServer(function (req, res) {
  let u;
  try {
    u = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400); res.end(); return;
  }
  let p;
  try {
    p = decodeURIComponent(u.pathname);
  } catch (e) {
    res.writeHead(400); res.end(); return;
  }

  // ---- 文件上传/查询/删除接口（管理器直传用）----
  if (p === '/upload' || p === '/stat' || p === '/delete') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
      });
      res.end();
      return;
    }
    if (!authed(req)) { json(res, 403, { ok: false, error: '没有权限' }); return; }
    const name = safeName(u.searchParams.get('name'));
    const f = name && fileFor(name);
    if (!f) { json(res, 400, { ok: false, error: '名字不合法' }); return; }

    if (p === '/stat') {
      fs.stat(f, function (err, st) {
        json(res, 200, { ok: true, exists: !err && st.isFile(), size: err ? 0 : st.size });
      });
      return;
    }
    if (p === '/delete') {
      fs.unlink(f, function (err) {
        json(res, 200, { ok: true, missing: !!err });
      });
      return;
    }
    // /upload：请求体直接落盘，边收边写，不占内存
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const out = fs.createWriteStream(f);
    let done = false;
    function fail(msg) {
      if (done) return;
      done = true;
      try { fs.unlinkSync(f); } catch (e) { /* ignore */ }
      json(res, 500, { ok: false, error: msg });
    }
    req.on('error', function () { fail('接收失败'); });
    out.on('error', function () { fail('写入失败'); });
    out.on('finish', function () {
      if (done) return;
      done = true;
      json(res, 200, { ok: true, stored: name });
    });
    req.pipe(out);
    return;
  }

  if (p === '/' || p === '/index.html') {
    sendFile(req, res, PAGE, 'html');
    return;
  }
  let name = p.replace(/^\/+/, '');
  if (name.indexOf('\\') !== -1) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('没有这个文件');
    return;
  }
  const inFiles = name.indexOf('files/') === 0;
  if (inFiles) name = name.slice(6);
  if (name === '' || name.indexOf('/') !== -1 || name.indexOf('..') !== -1) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('没有这个文件');
    return;
  }
  const base = inFiles ? path.join(__dirname, 'files') : ROOT;
  const file = path.resolve(base, name);
  if (path.dirname(file) !== base) {
    res.writeHead(403); res.end('禁止访问'); return;
  }
  sendFile(req, res, file, /\.apk$/i.test(name) ? 'apk' : 'bin');
});

server.on('error', function (e) {
  if (e.code === 'EADDRINUSE' && port < 8100) {
    port++;
    server.listen(port);
  } else {
    console.error('启动失败：' + e.message);
    process.exit(1);
  }
});

server.listen(port, function () {
  console.log('');
  console.log('  APK 下载站已启动，文件目录：' + ROOT);
  console.log('');
  console.log('  本机打开：        http://localhost:' + port + '/');
  lanIPs().forEach(function (ip) {
    console.log('  手机/平板打开：   http://' + ip + ':' + port + '/');
  });
  console.log('');
  console.log('  首次启动若弹出 Windows 防火墙提示，请勾选「专用网络」并允许访问。');
  console.log('  手机/平板需与电脑连接同一个 WiFi。关闭此窗口即停止服务。');
  console.log('');
  if (!process.env.PORT && !process.env.APK_SITE_NO_BROWSER) {
    exec('cmd /c start "" http://localhost:' + port + '/', function () {});
  }
});
