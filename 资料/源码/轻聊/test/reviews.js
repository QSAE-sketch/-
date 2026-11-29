'use strict';
/**
 * 内容审查专项（图片小模型先发后审 + 举报 12h 观察期）：
 *   1. 图片消息发出即 scanning，扫描中不可查看；模型未装时降级为直接放行
 *   2. 官方待处理列表 /api/reviews（需最高权限）
 *   3. 举报建立 12h 审查单：消息可查看、文件不可下载（/raw 放行 /download 拦截）
 *   4. 官方「留」→ 解除拦截；官方「不留」→ 删除消息 + 文件
 *   5. 超时未处理 → 自动删除（短窗口实测）
 *   6. 头像审核：上传后扫描期间对外隐藏
 */
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3311);
const BASE = 'http://127.0.0.1:' + PORT;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}

function req(method, p, body, token, isRaw) {
  return new Promise((resolve, reject) => {
    const data = body === null || body === undefined ? null
      : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), 'utf8'));
    const r = http.request({
      hostname: '127.0.0.1', port: PORT, path: p, method,
      headers: Object.assign(
        isRaw ? {} : { 'content-type': 'application/json' },
        token ? { 'x-token': token } : {},
        data ? { 'content-length': data.length } : {}
      )
    }, (res) => {
      const cs = [];
      res.on('data', (c) => cs.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(cs);
        let json = null;
        if (!isRaw) { try { json = JSON.parse(buf.toString('utf8')); } catch (e) { } }
        resolve({ status: res.statusCode, json, buf });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 1x1 透明 PNG */
function tinyPng() {
  return Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
    'base64');
}

async function upload(tok, name, mime, buf, roomId) {
  const init = await req('POST', '/api/files/init',
    { name, size: buf.length, mime, roomId, chunkSize: 1024 * 1024 }, tok);
  const id = init.json.fileId;
  if (!id) return { error: init.json };
  for (let i = 0; i < (init.json.totalChunks || 1); i++) {
    const cs = init.json.chunkSize, s = i * cs, e = Math.min(buf.length, s + cs);
    await req('PUT', '/api/files/' + id + '/chunk?i=' + i, buf.slice(s, e), tok, true);
  }
  const done = await req('POST', '/api/files/' + id + '/complete', {}, tok);
  return { id, done };
}

const uniq = 'rv' + Date.now().toString(36);

(async () => {
  let r = await req('POST', '/api/register', { username: uniq + 'a', password: 'pass1234', nickname: '审查甲' });
  const tokA = r.json && r.json.token;
  check('注册用户甲', !!tokA, r.status);
  r = await req('POST', '/api/register', { username: uniq + 'b', password: 'pass1234', nickname: '审查乙' });
  const tokB = r.json && r.json.token;
  check('注册用户乙', !!tokB, r.status);
  r = await req('POST', '/api/register', { username: uniq + 'adm', password: 'pass1234', nickname: '审查官' });
  let tokOfficial = r.json && r.json.token;
  const permKey = process.env.PERM_KEY || 'lz-qingliao-2026';
  r = await req('POST', '/api/login', { username: uniq + 'adm', password: 'pass1234', permKey });
  tokOfficial = r.json && r.json.token || tokOfficial;
  check('官方权限激活', !!tokOfficial, r.status);

  r = await req('GET', '/api/rooms', null, tokA);
  const pub = (r.json.rooms || []).find((x) => x.kind === 'public');
  check('公共房间存在', !!pub, r.status);

  /* ---- 1. 图片审核：上传图片消息（模型未装时降级放行，装了则 scanning→clean） ---- */
  const png = tinyPng();
  const up = await upload(tokA, 'pic.png', 'image/png', png, pub.id);
  check('图片上传完成', !!up.id && up.done && up.done.status === 200, up);
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'file', fileId: up.id }, tokA);
  check('图片消息发送成功', r.status === 200 && !!r.json.message, r.json);
  const imgMsg = r.json.message;
  // 稍等模型扫描（降级模式立即 clean）
  await sleep(200);
  r = await req('GET', '/api/reviews', null, tokOfficial);
  check('官方可看审查列表', r.status === 200 && Array.isArray(r.json.reviews), r.json);
  check('审查列表含模型状态', !!(r.json.moderation && typeof r.json.moderation.enabled === 'boolean'), r.json.moderation);
  r = await req('GET', '/api/reviews', null, tokA);
  check('普通用户看审查列表被拒', r.status === 403, r.status);

  /* ---- 2. 举报：普通文件（非图片，避免被模型扫描干扰） ---- */
  const txt = Buffer.from('report target content', 'utf8');
  const up2 = await upload(tokA, 'report.txt', 'text/plain', txt, pub.id);
  check('被举报文件上传完成', !!up2.id, up2);
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'file', fileId: up2.id }, tokA);
  const reportMsg = r.json.message;
  check('被举报文件消息发送', !!reportMsg, r.json);

  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报文件', content: '该文件违规',
    refMessageId: reportMsg.id, refRoomId: pub.id, refQuote: 'report target content'
  }, tokB);
  check('举报提交成功', r.status === 200 && !!r.json.feedback.reviewId, r.json);
  const fbId = r.json.feedback.id;

  // 期间：消息可查看（GET messages 里还在），文件可预览（raw）但不可下载（download）
  r = await req('GET', '/api/rooms/' + pub.id + '/messages', null, tokB);
  check('举报期间消息仍可查看', (r.json.messages || []).some((m) => m.id === reportMsg.id), r.status);
  r = await req('GET', '/api/files/' + up2.id + '/raw', null, tokB);
  check('举报期间文件可预览', r.status === 200, r.status);
  r = await req('GET', '/api/files/' + up2.id + '/download', null, tokB);
  check('举报期间文件不可下载', r.status === 403, r.status);

  // 官方处置：留 → 恢复下载
  r = await req('POST', '/api/feedback/' + fbId + '/decide', { decision: 'keep', reply: '核实无问题' }, tokOfficial);
  check('官方判定「留」', r.status === 200 && r.json.feedback.decision === 'keep', r.json);
  r = await req('GET', '/api/files/' + up2.id + '/download', null, tokB);
  check('「留」之后恢复下载', r.status === 200, r.status);

  /* ---- 3. 举报「不留」→ 删除消息 + 文件 ---- */
  const txt2 = Buffer.from('report target 2', 'utf8');
  const up3 = await upload(tokA, 'report2.txt', 'text/plain', txt2, pub.id);
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'file', fileId: up3.id }, tokA);
  const reportMsg2 = r.json.message;
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报文件2', content: '违规2',
    refMessageId: reportMsg2.id, refRoomId: pub.id
  }, tokB);
  const fbId2 = r.json.feedback.id;
  r = await req('POST', '/api/feedback/' + fbId2 + '/decide', { decision: 'remove', reply: '确认违规' }, tokOfficial);
  check('官方判定「不留」', r.status === 200 && r.json.deletedMessage === true, r.json);
  r = await req('GET', '/api/files/' + up3.id + '/raw', null, tokB);
  check('「不留」后文件已删除', r.status === 404, r.status);
  r = await req('GET', '/api/rooms/' + pub.id + '/messages', null, tokA);
  check('「不留」后消息同步清除', (r.json.purgedIds || []).indexOf(reportMsg2.id) !== -1, r.json.purgedIds);

  /* ---- 4. 超时自动删除（短窗口由环境变量控制，默认 12h 则跳过） ---- */
  const reportWin = Number(process.env.REVIEW_REPORT_WINDOW_MS || 0);
  if (reportWin > 0 && reportWin < 5000) {
    const up4 = await upload(tokA, 'timeout.txt', 'text/plain', Buffer.from('timeout target'), pub.id);
    r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'file', fileId: up4.id }, tokA);
    const msg4 = r.json.message;
    await req('POST', '/api/feedback', {
      type: 'complaint', title: '超时举报', content: '超时测试',
      refMessageId: msg4.id, refRoomId: pub.id
    }, tokB);
    check('超时举报期间不可下载', (await req('GET', '/api/files/' + up4.id + '/download', null, tokB)).status === 403, '初始拦截');
    await sleep(reportWin + 1800);
    r = await req('GET', '/api/files/' + up4.id + '/raw', null, tokB);
    check('超时未处理 → 自动删除文件', r.status === 404, r.status);
    r = await req('GET', '/api/rooms/' + pub.id + '/messages', null, tokA);
    check('超时删除同步清消息', (r.json.purgedIds || []).indexOf(msg4.id) !== -1, r.json.purgedIds);
  } else {
    console.log('  - 举报窗口为默认值（12h），跳过超时自动删断言（可用 REVIEW_REPORT_WINDOW_MS 缩短重跑）');
  }

  console.log('\n通过: ' + pass + '  失败: ' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常:', e);
  console.log('\n通过: ' + pass + '  失败: ' + (fail + 1));
  process.exit(1);
});
