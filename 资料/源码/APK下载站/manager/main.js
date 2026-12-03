const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const { createWorkBuddyCloud } = require('@tencent-ai/workbuddy-cloud-sdk');

const publicConfig = {
  endpoint: 'https://apk-download-site.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: '[已隐去]'
};

const SITE_HOST = 'apk-download-site.app.workbuddy.host';
const SITE_SHARE = 'QQKVVQEL2D';
const UPLOAD_KEY = publicConfig.publishableKey;

const cloud = createWorkBuddyCloud({
  endpoint: publicConfig.endpoint,
  oauthRelayBaseUrl: publicConfig.oauthRelayBaseUrl,
  publishableKey: publicConfig.publishableKey
});

const SITE_FILES = 'D:/.workbuddy/2026-11-10-21-12-56/apk-site/files';
let cachePath = '';
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1020,
    height: 680,
    title: '下载站管理',
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'ui.html'));
}

app.whenReady().then(async function () {
  cachePath = path.join(app.getPath('userData'), 'manifest.json');
  if (process.env.APK_MANAGER_SELFTEST === '1') {
    let text;
    try {
      const probe = await loadCloud();
      text = 'SELFTEST_OK rows=' + probe.length + ' first=' + (probe[0] ? probe[0].name : 'none');
    } catch (e) {
      text = 'SELFTEST_FAIL ' + e.message;
    }
    try { fs.writeFileSync(path.join(app.getPath('userData'), 'selftest.txt'), text, 'utf8'); } catch (e) { /* ignore */ }
    try { fs.writeFileSync(path.join(path.dirname(process.execPath), 'selftest.txt'), text, 'utf8'); } catch (e) { /* ignore */ }
    app.quit();
    return;
  }
  createWindow();
});
app.on('window-all-closed', function () { app.quit(); });

function normalize(row) {
  return {
    id: row.id,
    name: row.file_name,
    label: row.display_name,
    size: row.size_label,
    type: row.file_type || 'APK',
    stored: row.stored_name || '',
    enabled: row.enabled !== false,
    url: row.download_url || ''
  };
}

async function loadCloud() {
  const r = await cloud.database.from('apk_catalog')
    .select('id, file_name, display_name, size_label, sort_order, enabled, download_url, file_type, stored_name')
    .order('sort_order');
  if (r.error) throw new Error(r.error.message || '云端读取失败');
  return (r.data || []).map(normalize);
}

function readCache() {
  try { return JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch (e) { return null; }
}
function writeCache(rows) {
  try { fs.writeFileSync(cachePath, JSON.stringify(rows, null, 2), 'utf8'); } catch (e) { /* ignore */ }
}

// ---- 站点文件直传（serve.js 的 /stat /upload /delete 接口）----

// 该条目的文件是否托管在站点上，托管则返回服务器上的文件名
function serverFileName(r) {
  if (r.url) return null;                       // 外部链接，不管文件
  if (r.stored) return r.stored;                // 非 APK 托管名（xxx.bin）
  if (/\.apk$/i.test(r.name)) return r.name;    // APK 用本名
  return null;
}

function siteStat(name) {
  return new Promise(function (resolve) {
    const req = https.request({
      host: SITE_HOST,
      path: '/stat?sharecode=' + SITE_SHARE + '&name=' + encodeURIComponent(name),
      method: 'GET',
      headers: { 'x-upload-key': UPLOAD_KEY }
    }, function (res) {
      let d = '';
      res.on('data', function (c) { d += c; });
      res.on('end', function () {
        try { resolve(JSON.parse(d)); } catch (e) { resolve({ ok: false }); }
      });
    });
    req.on('error', function () { resolve({ ok: false }); });
    req.end();
  });
}

function siteUpload(localPath, name) {
  return new Promise(function (resolve) {
    let size = 0;
    try { size = fs.statSync(localPath).size; } catch (e) { return resolve({ ok: false, error: '本地文件读不到' }); }
    const req = https.request({
      host: SITE_HOST,
      path: '/upload?sharecode=' + SITE_SHARE + '&name=' + encodeURIComponent(name),
      method: 'POST',
      headers: {
        'x-upload-key': UPLOAD_KEY,
        'Content-Type': 'application/octet-stream',
        'Content-Length': size
      }
    }, function (res) {
      let d = '';
      res.on('data', function (c) { d += c; });
      res.on('end', function () {
        if (res.statusCode === 200) resolve({ ok: true });
        else resolve({ ok: false, error: 'HTTP ' + res.statusCode + ' ' + d.slice(0, 120) });
      });
    });
    req.on('error', function (e) { resolve({ ok: false, error: e.message }); });
    fs.createReadStream(localPath).pipe(req);
  });
}

function siteDelete(name) {
  return new Promise(function (resolve) {
    const req = https.request({
      host: SITE_HOST,
      path: '/delete?sharecode=' + SITE_SHARE + '&name=' + encodeURIComponent(name),
      method: 'POST',
      headers: { 'x-upload-key': UPLOAD_KEY, 'Content-Length': 0 }
    }, function (res) {
      res.resume();
      res.on('end', function () { resolve({ ok: res.statusCode === 200 }); });
    });
    req.on('error', function () { resolve({ ok: false }); });
    req.end();
  });
}

// 保存清单前/后，把文件本体和云端对齐：缺的上传，删掉的清理
async function syncFiles(rows, removedRows) {
  const notes = [];
  for (const r of rows) {
    const fn = serverFileName(r);
    if (!fn) continue;
    const localPath = path.join(SITE_FILES, fn);
    let local = null;
    try { local = fs.statSync(localPath); } catch (e) { /* 本地没有 */ }
    const remote = await siteStat(fn);
    if (local && (!remote.exists || remote.size !== local.size)) {
      const up = await siteUpload(localPath, fn);
      if (up.ok) notes.push('已上传 ' + r.name);
      else notes.push('上传失败 ' + r.name + '：' + (up.error || '未知'));
    } else if (!local && !remote.exists) {
      notes.push('缺文件本体 ' + r.name + '（点「选择本地文件」重新选一次）');
    }
  }
  for (const r of removedRows) {
    const fn = serverFileName(r);
    if (!fn) continue;
    await siteDelete(fn);
    try { fs.unlinkSync(path.join(SITE_FILES, fn)); } catch (e) { /* 本来就没有 */ }
  }
  return notes;
}

ipcMain.handle('load', async function () {
  try {
    const rows = await loadCloud();
    writeCache(rows);
    return { ok: true, rows: rows, note: '已从云端读取 ' + rows.length + ' 项' };
  } catch (e) {
    const cached = readCache();
    return { ok: false, rows: cached || [], note: '云端连接失败：' + e.message + (cached ? '，已加载本地缓存' : '') };
  }
});

ipcMain.handle('cache', function (e, rows) { writeCache(rows); return true; });

ipcMain.handle('save', async function (e, rows) {
  try {
    const current = await loadCloud();
    const byName = new Map(current.map(function (r) { return [r.name, r]; }));
    const wanted = new Set(rows.map(function (r) { return r.name; }));

    for (const r of current) {
      if (!wanted.has(r.name)) {
        const d = await cloud.database.from('apk_catalog').delete().eq('id', r.id).select();
        if (d.error) throw new Error('删除 ' + r.name + ' 失败：' + d.error.message);
      }
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const payload = {
        file_name: r.name,
        display_name: r.label || r.name,
        size_label: r.size || '',
        file_type: r.type || '其他',
        stored_name: r.stored || null,
        sort_order: i,
        enabled: r.enabled !== false,
        download_url: r.url || null
      };
      const old = byName.get(r.name);
      let out;
      if (old) out = await cloud.database.from('apk_catalog').update(payload).eq('id', old.id).select();
      else out = await cloud.database.from('apk_catalog').insert(payload).select();
      if (out.error) throw new Error((old ? '更新 ' : '新增 ') + r.name + ' 失败：' + out.error.message);
      if (!out.data || !out.data.length) throw new Error(r.name + ' 未写入（权限被拒）');
    }
    writeCache(rows);
    const removedRows = current.filter(function (r) { return !wanted.has(r.name); });
    const fileNotes = await syncFiles(rows, removedRows);
    let note = '已同步 ' + rows.length + ' 项到云端，线上即时生效';
    if (fileNotes.length) note += '\n' + fileNotes.join('\n');
    return { ok: true, note: note };
  } catch (e) {
    return { ok: false, note: e.message };
  }
});

function guessType(name) {
  const ext = path.extname(name).replace(/^\./, '').toUpperCase();
  if (!ext) return '其他';
  const map = {
    APK: 'APK', TXT: 'TXT', MD: 'TXT', LOG: 'TXT', JSON: 'TXT', CSV: 'TXT',
    PPT: 'PPTX', PPTX: 'PPTX', DOC: 'DOCX', DOCX: 'DOCX',
    XLS: 'XLSX', XLSX: 'XLSX', PDF: 'PDF', PY: 'PY', JS: 'PY',
    ZIP: '压缩包', RAR: '压缩包', '7Z': '压缩包',
    PNG: '图片', JPG: '图片', JPEG: '图片', GIF: '图片', BMP: '图片',
    MP4: '视频', MP3: '音频'
  };
  return map[ext] || ext.slice(0, 10);
}

ipcMain.handle('pick-file', async function () {
  const r = await dialog.showOpenDialog(win, {
    title: '选择本地文件（任意类型）',
    properties: ['openFile']
  });
  if (r.canceled || !r.filePaths.length) return null;
  const src = r.filePaths[0];
  const name = path.basename(src);
  const isApk = /\.apk$/i.test(name);
  const stored = isApk ? '' : (name + '.bin');
  const destName = isApk ? name : stored;
  let copied = false;
  try {
    fs.mkdirSync(SITE_FILES, { recursive: true });
    const dest = path.join(SITE_FILES, destName);
    if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
    copied = true;
  } catch (e) { copied = false; }
  const size = fs.statSync(src).size;
  const label = size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB'
    : (size >= 1024 ? Math.round(size / 1024) + ' KB' : size + ' B');
  return {
    name: name,
    stored: stored,
    size: label,
    type: guessType(name),
    copied: copied,
    isApk: isApk
  };
});
