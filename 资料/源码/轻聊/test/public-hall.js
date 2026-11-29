'use strict';
/**
 * 公共大厅 / 官方 Bug反馈房间的回归测试（修 3.1.3 的错位 bug）：
 *   曾经 ensureBugRoom() 只按 official 标志找人，把公共大厅（kind=public）误认成
 *   反馈房间，改名成「Bug 反馈」并打官方标志 —— 结果主页上公共聊天室位置显示成
 *   Bug 反馈，房间列表里反而找不到它。
 *
 * 这里锁死几条不变量：
 *   1. 公共大厅永远叫「公共聊天室」、kind=public、不带 official
 *   2. 官方 Bug反馈 是独立的 group 房间，且 id 不等于 publicRoomId
 *   3. 官方房间对所有人默认可见、默认已是成员（进房间页「我已加入」）
 *   4. 两个房间都能正常发消息（没被删、没被封）
 */
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3311);

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else {
    fail++;
    console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra).slice(0, 300) : ''));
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
        const raw = Buffer.concat(cs).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (e) { }
        resolve({ status: res.statusCode, json, text: raw });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

async function register(prefix, nickname) {
  const username = prefix + crypto.randomBytes(3).toString('hex');
  const r = await req('POST', '/api/register', { username, password: 'pass1234', nickname });
  return { username, token: r.json && r.json.token, id: r.json && r.json.user && r.json.user.id };
}

(async () => {
  console.log('\n【公共大厅 + 官方 Bug反馈房间】');

  const A = await register('ph', '大厅甲');
  const B = await register('ph', '大厅乙');
  check('注册两个账号', !!A.token && !!B.token, { a: !!A.token, b: !!B.token });

  let r = await req('GET', '/api/rooms', null, A.token);
  check('/api/rooms 正常返回', r.status === 200 && Array.isArray(r.json.rooms), r.status);
  const rooms = r.json.rooms || [];
  const pubs = rooms.filter((x) => x.kind === 'public');
  const bugs = rooms.filter((x) => x.kind === 'group' && x.official);

  /* ---- 1. 公共大厅：只有一间、名字固定、不带官方标志 ---- */
  check('房间列表里有且只有一个公共大厅', pubs.length === 1, pubs);
  const pub = pubs[0] || {};
  check('公共大厅名字是「公共聊天室」', pub.name === '公共聊天室', pub.name);
  check('公共大厅 kind=public 且 publicHall=true', pub.kind === 'public' && pub.publicHall === true, pub);
  check('公共大厅没有 official 标志（不被反馈房间顶替）', !pub.official, pub.official);
  check('publicRoomId 指向公共大厅', r.json.publicRoomId === pub.id, {
    publicRoomId: r.json.publicRoomId, pubId: pub.id
  });
  check('公共大厅默认已加入', pub.joined === true, pub.joined);

  /* ---- 2. 官方 Bug反馈：独立群房间、自动可见 ---- */
  check('存在官方 Bug反馈 房间', bugs.length >= 1, bugs.length);
  const bug = bugs[0] || {};
  check('Bug反馈 名字正确', bug.name === 'Bug反馈', bug.name);
  check('Bug反馈 不是公共大厅（id 不同）', !!bug.id && bug.id !== pub.id, { bug: bug.id, pub: pub.id });
  check('Bug反馈 默认已加入（进房间页「我已加入」）', bug.joined === true, bug.joined);

  /* ---- 3. 新账号同样默认可见、默认是成员 ---- */
  r = await req('GET', '/api/rooms', null, B.token);
  const bRooms = (r.json && r.json.rooms) || [];
  const bBug = bRooms.find((x) => x.kind === 'group' && x.official);
  const bPub = bRooms.find((x) => x.kind === 'public');
  check('新账号也能看到 Bug反馈 房间', !!bBug, bRooms.map((x) => x.name));
  check('新账号默认就是 Bug反馈 成员', bBug && bBug.joined === true, bBug && bBug.joined);
  check('新账号看到的公共大厅名字也正确', bPub && bPub.name === '公共聊天室', bPub && bPub.name);

  /* ---- 4. 两个房间都还能正常发言 ---- */
  r = await req('POST', '/api/rooms/' + pub.id + '/messages', { kind: 'text', content: '公共大厅回声' }, A.token);
  check('公共大厅可以发消息', r.status === 200 && r.json.message && r.json.message.content === '公共大厅回声', r.json);

  r = await req('POST', '/api/rooms/' + bug.id + '/messages', { kind: 'text', content: '反馈房间回声' }, A.token);
  check('Bug反馈 可以发消息', r.status === 200 && r.json.message && r.json.message.content === '反馈房间回声', r.json);

  r = await req('GET', '/api/rooms/' + bug.id + '/messages', null, B.token);
  check('Bug反馈 消息别人读得到', r.status === 200 &&
    (r.json.messages || []).some((m) => m.content === '反馈房间回声'), r.status);

  /* ---- 5. 排序：公共大厅排第一（主页入口优先） ---- */
  check('房间列表第一位是公共大厅', rooms.length > 0 && rooms[0].kind === 'public', rooms[0] && rooms[0].name);

  console.log('\n  通过: ' + pass + '  失败: ' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('测试异常: ' + (e && e.stack || e));
  process.exit(1);
});
