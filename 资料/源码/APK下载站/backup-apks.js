var https = require('https');
var fs = require('fs');
var path = require('path');

var HOST = 'apk-download-site.app.workbuddy.host';
var SHARE = '?sharecode=QQKVVQEL2D';
var OUTDIR = 'D:/.workbuddy/2026-11-10-21-12-56/.apk-backup-tmp';
fs.mkdirSync(OUTDIR, { recursive: true });

function get(p, out, cb) {
  var req = https.request({
    host: HOST, path: p + SHARE, method: 'GET',
    headers: { 'User-Agent': 'curl/8' }
  }, function (res) {
    if (res.statusCode !== 200) { res.resume(); cb(new Error('HTTP ' + res.statusCode + ' ' + p)); return; }
    var ws = fs.createWriteStream(out);
    res.pipe(ws);
    ws.on('finish', function () { cb(null, res.headers['content-length']); });
    ws.on('error', cb);
  });
  req.on('error', cb);
  req.setTimeout(300000, function () { req.destroy(); cb(new Error('timeout ' + p)); });
  req.end();
}

function enc(s) { return encodeURIComponent(s); }

// 26 个启用中的 APK（目录清单 2026-11-21）
var NAMES = [
  '哔哩终端_原版.apk', '泰拉瑞亚_1.2.12801.apk', '单机斗地主_3.6.6.apk', '植物大战僵尸_2.9.05.apk',
  '割绳子_1.38.0.apk', '水果忍者_2.45.0.apk', 'Via浏览器_7.0.0.beta.apk', '中国象棋单机_1.1.2.apk',
  '植物大战僵尸2_10.3.1.apk', '俄罗斯方块_3.0.10.apk', '矢量跑酷_1.3.4.apk', '小黄人快跑_8.2.0.apk',
  '滑雪大冒险老版_2.3.7.07.apk', '铁锈战争_1.15.apk', '鳄鱼小顽皮爱洗澡_1.11.1.apk', '泡泡龙_15.2.8.apk',
  '我的世界_0.16.2_armv7.apk', '几何冲刺_2.2.11.apk', '捣蛋猪_2.3.5.apk', 'SmashHit_1.4.3.apk',
  '疯狂喷气机_1.87.3.apk', '神庙逃亡1_1.108.0.apk', '钢琴块2_3.1.0.969.apk', '饥饿鲨进化_11.5.0.apk',
  '单机五子棋_1.1.1.apk', '炸弹小分队BombSquad_1.7.17.apk'
];

var i = 0, fail = 0;
function next() {
  if (i >= NAMES.length) {
    console.log(fail === 0 ? 'ALL_OK ' + NAMES.length : 'FAILURES ' + fail + '/' + NAMES.length);
    process.exit(fail === 0 ? 0 : 1);
  }
  var n = NAMES[i++];
  var out = path.join(OUTDIR, n);
  fs.stat(out, function (e, st) {
    // 已存在且 >10MB 视为已完成（断点续传式跳过）
    if (!e && st.size > 10240) { console.log('SKIP ' + n); next(); return; }
    get('/files/' + enc(n), out, function (err) {
      if (err) { fail++; console.log('FAIL ' + n + ' :: ' + err.message); if (!fs.existsSync(out) || fs.statSync(out).size === 0) { try { fs.unlinkSync(out); } catch (x) {} } }
      else console.log('OK ' + n);
      next();
    });
  });
}
next();
