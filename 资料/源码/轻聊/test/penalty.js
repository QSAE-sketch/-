'use strict';
/**
 * 举报计点 + 阶梯封禁专项（3.1.3）
 *
 * 覆盖：
 *   1. 门槛 / 天数公式（纯函数）
 *   2. 举报成立（不留）→ 被举报人 +1 点、举报人 -1 点（最低 0）
 *   3. 举报不成立（留）→ 举报人 +2 点（虚假举报）
 *   4. 防滥用：不能举报自己、同一内容不能重复举报
 *   5. 点数到 20 → 自动封禁 7 天，封禁后点数清零、封禁次数 +1
 *   6. 封禁账号：全局接口 403 + banned 标记；登录被拒；/api/penalty 仍可读
 *   7. 第 2 次门槛降为 15 点
 */

const http = require('http');
const { thresholdOf, banDaysOf, table } = require('../src/penalty');

const PORT = Number(process.env.PORT || 3311);

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : ''));
  }
}

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const r = http.request({
      hostname: '127.0.0.1', port: PORT, path: p, method,
      headers: Object.assign(
        { 'content-type': 'application/json' },
        token ? { 'x-token': token } : {},
        data ? { 'content-length': data.length } : {}
      )
    }, (res) => {
      const cs = [];
      res.on('data', (c) => cs.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(cs).toString('utf8')); } catch (e) { }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const uniq = 'pn' + Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;

/* 提交举报 + 官方处置，返回处置结果 */
async function report(tokReporter, tokOfficial, pubId, msgId, decision, quote) {
  const r1 = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报', content: '违规内容',
    refMessageId: msgId, refRoomId: pubId, refQuote: quote || ''
  }, tokReporter);
  if (r1.status !== 200) return { err: r1 };
  const id = r1.json.feedback.id;
  const r2 = await req('POST', '/api/feedback/' + id + '/decide', { decision, reply: '' }, tokOfficial);
  return { id, decide: r2 };
}

(async () => {
  /* ---- 1. 纯函数：门槛与天数 ---- */
  check('第 1 次门槛 20 点', thresholdOf(0) === 20, thresholdOf(0));
  check('第 2 次门槛 15 点', thresholdOf(1) === 15, thresholdOf(1));
  check('第 3 次门槛 10 点', thresholdOf(2) === 10, thresholdOf(2));
  check('第 4 次及以后 5 点', thresholdOf(3) === 5 && thresholdOf(9) === 5, [thresholdOf(3), thresholdOf(9)]);
  check('首次封 7 天', banDaysOf(0) === 7, banDaysOf(0));
  check('封禁天数逐次翻倍 7/14/28/56', [0, 1, 2, 3].map(banDaysOf).join(',') === '7,14,28,56', [0, 1, 2, 3].map(banDaysOf));
  check('门槛表四处', table().length === 4 && table()[0].threshold === 20 && table()[3].days === 56, table());

  /* ---- 账号 ---- */
  let r = await req('POST', '/api/register', { username: uniq + 't', password: 'pass1234', nickname: '被举报者' });
  const tokT = r.json && r.json.token;
  check('注册被举报者', !!tokT, r.status);
  r = await req('POST', '/api/register', { username: uniq + 'r', password: 'pass1234', nickname: '举报人' });
  const tokR = r.json && r.json.token;
  check('注册举报人', !!tokR, r.status);

  const permKey = process.env.PERM_KEY || 'lz-qingliao-2026';
  r = await req('POST', '/api/register', { username: uniq + 'o', password: 'pass1234', nickname: '测试官方' });
  let tokO = r.json && r.json.token;
  r = await req('POST', '/api/login', { username: uniq + 'o', password: 'pass1234', permKey }, null);
  tokO = (r.json && r.json.token) || tokO;
  r = await req('GET', '/api/me', null, tokO);
  check('官方账号已激活系统权限', !!(r.json && r.json.user && r.json.user.masterUntil > Date.now()), r.json && r.json.user);

  r = await req('GET', '/api/rooms', null, tokT);
  const pub = (r.json.rooms || []).find((x) => x.kind === 'public');
  check('拿到公共房间', !!pub, r.json && r.json.rooms && r.json.rooms.length);

  /* ---- 初始状态 ---- */
  r = await req('GET', '/api/penalty', null, tokT);
  check('新账号 0 点 / 门槛 20 / 未封禁',
    r.json && r.json.penalty && r.json.penalty.points === 0 &&
    r.json.penalty.threshold === 20 && r.json.penalty.banned === false &&
    r.json.penalty.banCount === 0 && r.json.penalty.nextBanDays === 7, r.json);
  r = await req('GET', '/api/me', null, tokT);
  check('/api/me 下发 penalty', r.json && r.json.penalty && r.json.penalty.threshold === 20, r.json);

  /* ---- 2. 举报成立：被举报人 +1，举报人 -1（最低 0） ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '第一条违规' }, tokT);
  const m1 = r.json && r.json.message && r.json.message.id;
  let o = await report(tokR, tokO, pub.id, m1, 'remove');
  check('举报成立处置成功', o.decide && o.decide.status === 200, o);
  check('处置结果含被举报人 +1 点', !!(o.decide && o.decide.json && o.decide.json.outcome &&
    o.decide.json.outcome.target && o.decide.json.outcome.target.points === 1),
  o.decide && o.decide.json && (o.decide.json.outcome || o.decide.json));
  r = await req('GET', '/api/penalty', null, tokT);
  check('被举报人积到 1 点', r.json.penalty.points === 1, r.json.penalty);
  r = await req('GET', '/api/penalty', null, tokR);
  check('举报人点数最低为 0（成功举报不扣成负数）', r.json.penalty.points === 0, r.json.penalty);

  /* ---- 3. 防滥用 ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '重复举报目标' }, tokT);
  const m2 = r.json.message.id;
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报自己', content: 'x', refMessageId: m2, refRoomId: pub.id
  }, tokT);
  check('不能举报自己的消息', r.status === 400, r.status);
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报', content: 'x', refMessageId: m2, refRoomId: pub.id
  }, tokR);
  check('首次举报成功', r.status === 200, r.status);
  const falseId = r.json.feedback.id;
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报', content: 'x', refMessageId: m2, refRoomId: pub.id
  }, tokR);
  check('同一内容重复举报被拒 409', r.status === 409, r.status);

  /* ---- 4. 虚假举报：举报人 +2 ---- */
  // 复用上面那条仍在待处理的举报（m2），官方判「留」= 举报不成立
  r = await req('POST', '/api/feedback/' + falseId + '/decide', { decision: 'keep', reply: '' }, tokO);
  check('保留处置成功', r.status === 200, r.json);
  check('保留处置结果不带被举报人加点', !(r.json.outcome && r.json.outcome.target), r.json.outcome);
  r = await req('GET', '/api/penalty', null, tokR);
  check('虚假举报一次记 2 点', r.json.penalty.points === 2, r.json.penalty);
  r = await req('GET', '/api/penalty', null, tokT);
  check('举报不成立时被举报人不加点', r.json.penalty.points === 1, r.json.penalty);

  /* ---- 5. 成功举报可以消点 ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '第二条违规' }, tokT);
  const m3 = r.json.message.id;
  o = await report(tokR, tokO, pub.id, m3, 'remove');
  r = await req('GET', '/api/penalty', null, tokR);
  check('成功举报 1 次消掉 1 点（2 → 1）', r.json.penalty.points === 1, r.json.penalty);

  /* ---- 6. 攒到 20 点自动封禁 ---- */
  // 当前 T 已有 2 点，继续判定违规直到点数到 20 → 触发封禁
  let lastBan = null, banPoints = 0, rounds = 0;
  for (let i = 0; i < 30 && !lastBan; i++) {
    const rr = await req('POST', '/api/rooms/' + pub.id + '/messages',
      { kind: 'text', content: '违规消息 #' + i }, tokT);
    const mid = rr.json && rr.json.message && rr.json.message.id;
    if (!mid) { check('第 ' + i + ' 条消息发送失败', false, rr.json); break; }
    const oo = await report(tokR, tokO, pub.id, mid, 'remove');
    rounds++;
    const oc = oo.decide && oo.decide.json && oo.decide.json.outcome;
    if (oc && oc.target) banPoints = oc.target.points;
    if (oc && oc.targetBan) lastBan = oc.targetBan;
  }
  check('第 20 点触发封禁', !!lastBan && banPoints === 20, { lastBan, banPoints, rounds });
  check('首次封禁 7 天', lastBan && lastBan.days === 7, lastBan);
  check('封禁次数记为 1', lastBan && lastBan.banCount === 1, lastBan);

  r = await req('GET', '/api/penalty', null, tokT);
  const st = (r.json && r.json.penalty) || {};
  check('封禁后点数清零', st.points === 0, st);
  check('封禁状态为真', st.banned === true, st);
  check('剩余时间约 7 天', st.banRemainMs > 6.9 * DAY && st.banRemainMs <= 7 * DAY, st.banRemainMs);
  check('第 2 次门槛降为 15', st.threshold === 15 && st.nextBanDays === 14, st);

  /* ---- 7. 封禁拦截 ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '封禁后还想发言' }, tokT);
  check('封禁账号发消息被 403 拦截', r.status === 403 && r.json && r.json.banned === true, r.json);
  r = await req('GET', '/api/rooms', null, tokT);
  check('封禁账号读房间列表也被拦', r.status === 403 && r.json.banned === true, r.status);
  r = await req('POST', '/api/feedback', { type: 'bug', title: 't', content: 'c' }, tokT);
  check('封禁账号提交反馈被拦', r.status === 403, r.status);
  r = await req('POST', '/api/login', { username: uniq + 't', password: 'pass1234' }, null);
  check('封禁账号登录被拒并带 banned', r.status === 403 && r.json && r.json.banned === true, r.json);
  check('登录拒绝文案含剩余时间', !!(r.json && /剩余/.test(r.json.error)), r.json && r.json.error);
  r = await req('GET', '/api/penalty', null, tokT);
  check('封禁中仍可查询自己的处罚状态', r.status === 200 && r.json.penalty.banned === true, r.status);

  /* ---- 8. 举报人不受影响 ---- */
  r = await req('GET', '/api/rooms', null, tokR);
  check('举报人账号正常可用', r.status === 200, r.status);

  /* ---- 9. 官方看到的举报带被举报人点数 ---- */
  r = await req('GET', '/api/feedback', null, tokO);
  const withTarget = (r.json.feedback || []).filter((f) => f.type === 'complaint' && f.targetName);
  check('官方列表下发被举报人与点数', withTarget.length > 0 &&
    typeof withTarget[0].targetPoints === 'number' &&
    typeof withTarget[0].targetBanCount === 'number', withTarget.slice(0, 1));

  console.log('\n  通过: ' + pass + '  失败: ' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常', e);
  process.exit(1);
});
