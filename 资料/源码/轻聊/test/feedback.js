'use strict';
/**
 * 反馈箱 / 举报专项（3.1.0 之上从零补建的功能）：
 *   1. 普通用户提交 bug / idea / complaint 三类
 *   2. 我的反馈列表只看到自己的，含官方回复与未读
 *   3. 参数校验：空标题 / 空内容 / 超长 / 非法 type
 *   4. 非官方访问官方接口被 403 拒绝
 *   5. 官方看到全部反馈，回复 bug / idea（文字）
 *   6. 官方处置 complaint：keep（留）/ remove（不留，删除被举报消息）
 *   7. 举报只能走 decide，反馈只能走 reply，不能混用
 *   8. 标记已读清掉未读状态
 */
const http = require('http');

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

const uniq = 'fb' + Date.now().toString(36);

(async () => {
  // 普通用户 A / B
  let r = await req('POST', '/api/register', { username: uniq + 'a', password: 'pass1234', nickname: '用户甲' });
  check('注册用户甲', r.status === 200 && !!(r.json && r.json.token), r.status);
  const tokA = r.json && r.json.token;
  r = await req('POST', '/api/register', { username: uniq + 'b', password: 'pass1234', nickname: '用户乙' });
  const tokB = r.json && r.json.token;
  check('注册用户乙', !!tokB, r.status);

  // 官方权限：用独立随机账号 + 权限密钥激活，避免和 perm.js 共用「刘子墨」账号互相干扰
  const permKey = process.env.PERM_KEY || 'lz-qingliao-2026';
  r = await req('POST', '/api/register', { username: uniq + 'admin', password: 'pass1234', nickname: '测试官方' });
  let tokOfficial = r.json && r.json.token;
  check('官方测试账号注册', !!tokOfficial, r.status);
  r = await req('POST', '/api/login', { username: uniq + 'admin', password: 'pass1234', permKey }, null);
  tokOfficial = r.json && r.json.token || tokOfficial;
  r = await req('GET', '/api/me', null, tokOfficial);
  check('官方账号具最高权限', !!(r.json && r.json.user && r.json.user.masterUntil > Date.now()), r.json && r.json.user);

  /* ---- 1. 参数校验 ---- */
  r = await req('POST', '/api/feedback', { type: 'bug', title: '', content: 'x' }, tokA);
  check('空标题被拒', r.status === 400, r.status);
  r = await req('POST', '/api/feedback', { type: 'bug', title: '标题', content: '' }, tokA);
  check('空内容被拒', r.status === 400, r.status);
  r = await req('POST', '/api/feedback', { type: 'hack', title: '标题', content: '内容' }, tokA);
  check('非法类型回落为 bug', r.status === 200 && r.json.feedback.type === 'bug', r.json);

  /* ---- 2. 提交三类 ---- */
  r = await req('POST', '/api/feedback', { type: 'bug', title: '登录失败', content: '验证码收不到' }, tokA);
  check('提交问题反馈', r.status === 200 && r.json.feedback.type === 'bug', r.json);
  const bugId = r.json.feedback.id;
  r = await req('POST', '/api/feedback', { type: 'idea', title: '加个夜间模式', content: '希望支持深色' }, tokA);
  check('提交功能建议', r.status === 200 && r.json.feedback.type === 'idea', r.json);
  const ideaId = r.json.feedback.id;

  // 举报：引用一条真实消息
  r = await req('GET', '/api/rooms', null, tokA);
  const pub = (r.json.rooms || []).find((x) => x.kind === 'public');
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '这是一条待举报消息' }, tokA);
  const msgId = r.json && r.json.message && r.json.message.id;
  check('被举报消息已发送', !!msgId, r.json);
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报违规', content: '这条消息有问题',
    refMessageId: msgId, refRoomId: pub.id, refQuote: '这是一条待举报消息'
  }, tokB);
  check('提交举报', r.status === 200 && r.json.feedback.type === 'complaint', r.json);
  const complaintId = r.json.feedback.id;

  /* ---- 3. 我的反馈隔离 ---- */
  r = await req('GET', '/api/feedback/mine', null, tokA);
  const mineA = (r.json && r.json.feedback) || [];
  check('甲只看到自己的非举报反馈', mineA.length === 3 && mineA.every((f) => f.type !== 'complaint'), mineA);
  r = await req('GET', '/api/feedback/mine', null, tokB);
  const mineB = (r.json && r.json.feedback) || [];
  check('乙只看到自己的举报', mineB.length === 1 && mineB[0].type === 'complaint', mineB);

  /* ---- 4. 非官方访问官方接口被拒 ---- */
  r = await req('GET', '/api/feedback', null, tokA);
  check('普通用户看全部反馈被 403', r.status === 403, r.status);
  r = await req('POST', '/api/feedback/' + bugId + '/reply', { reply: 'x' }, tokA);
  check('普通用户回复被 403', r.status === 403, r.status);
  r = await req('POST', '/api/feedback/' + complaintId + '/decide', { decision: 'keep' }, tokA);
  check('普通用户处置举报被 403', r.status === 403, r.status);

  /* ---- 5. 官方看全部 ---- */
  r = await req('GET', '/api/feedback', null, tokOfficial);
  const allFb = (r.json && r.json.feedback) || [];
  check('官方看到全部三类反馈', allFb.length >= 3, allFb.length);
  check('官方看到待处理计数', typeof r.json.pending === 'number', r.json.pending);

  /* ---- 6. 混用校验 ---- */
  r = await req('POST', '/api/feedback/' + complaintId + '/reply', { reply: 'x' }, tokOfficial);
  check('举报不能走文字回复接口', r.status === 400, r.status);
  r = await req('POST', '/api/feedback/' + bugId + '/decide', { decision: 'keep' }, tokOfficial);
  check('反馈不能走处置接口', r.status === 400, r.status);

  /* ---- 7. 官方文字回复 bug / idea ---- */
  r = await req('POST', '/api/feedback/' + bugId + '/reply', { reply: '请检查短信网关' }, tokOfficial);
  check('官方回复问题反馈', r.status === 200 && r.json.feedback.reply === '请检查短信网关', r.json);
  r = await req('POST', '/api/feedback/' + ideaId + '/reply', { reply: '已纳入计划' }, tokOfficial);
  check('官方回复功能建议', r.status === 200 && r.json.feedback.status === 'handled', r.json);
  r = await req('GET', '/api/feedback/mine', null, tokA);
  const replied = (r.json.feedback || []).filter((f) => f.status === 'handled');
  check('甲看到两条已回复', replied.length === 2 && replied.every((f) => !!f.reply), replied);

  /* ---- 8. 举报处置：留 ---- */
  r = await req('POST', '/api/feedback/' + complaintId + '/decide', { decision: 'keep', reply: '核实无违规' }, tokOfficial);
  check('官方「留」处置举报', r.status === 200 && r.json.feedback.decision === 'keep', r.json);
  r = await req('GET', '/api/feedback/mine', null, tokB);
  check('乙看到处置结果「留」', r.json.feedback[0].decision === 'keep', r.json.feedback[0]);

  /* ---- 9. 举报处置：不留（删消息） ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '第二条举报目标' }, tokA);
  const msgId2 = r.json && r.json.message && r.json.message.id;
  r = await req('POST', '/api/feedback', {
    type: 'complaint', title: '举报二', content: '请删除',
    refMessageId: msgId2, refRoomId: pub.id, refQuote: '第二条举报目标'
  }, tokB);
  const complaintId2 = r.json.feedback.id;
  r = await req('POST', '/api/feedback/' + complaintId2 + '/decide', { decision: 'remove', reply: '违规已删除' }, tokOfficial);
  check('官方「不留」处置举报', r.status === 200 && r.json.feedback.decision === 'remove' && r.json.deletedMessage === true, r.json);
  r = await req('GET', '/api/rooms/' + pub.id + '/messages', null, tokA);
  const purgedIds = (r.json && r.json.purgedIds) || [];
  check('被举报消息同步清除', purgedIds.indexOf(msgId2) !== -1, purgedIds);

  /* ---- 10. 标记已读 ---- */
  r = await req('POST', '/api/feedback/' + bugId + '/seen', {}, tokA);
  check('标记已读成功', r.status === 200, r.status);
  r = await req('GET', '/api/feedback/mine', null, tokA);
  const seen = (r.json.feedback || []).find((f) => f.id === bugId);
  check('已读状态已落库', !!(seen && seen.seenAt), seen);

  console.log('\n通过: ' + pass + '  失败: ' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常:', e);
  console.log('\n通过: ' + pass + '  失败: ' + (fail + 1));
  process.exit(1);
});
