'use strict';
/**
 * 一次性数据修复：恢复被误解散的公共聊天室。
 *
 * 背景：11-29 权限测试时，系统权限账号对公共大厅调用了 dissolve，
 * 而服务端没有「恢复解散」接口，导致公共聊天室一直处于 dissolved=true，
 * 全体用户无法发言（发消息 410）。这是脏数据，不是代码缺陷，
 * 因此不改服务端启动逻辑、不加每次启动强制修复，只把线上这一条记录改回来。
 *
 * 用法：node tools/fix-public-hall.js [roomId]
 * 不传 roomId 时自动找 kind=public 的那条房间。
 */
const { createWorkBuddyCloud, createMemoryStorage } = require('@tencent-ai/workbuddy-cloud-sdk');

const CFG = {
  resourceId: 'wbcs_4WsBKz3YcQTh2Cs2eU2Wwy',
  endpoint: 'https://qingliao-chat-33476.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_uYiIp668K7SSIukHhaRkrR_gzmtwmIBcZ4yAX8o6J6Vo0Tu0RFjr67S'
};
const TABLE = 'docs';

const cloud = createWorkBuddyCloud({
  endpoint: CFG.endpoint,
  oauthRelayBaseUrl: CFG.oauthRelayBaseUrl,
  publishableKey: CFG.publishableKey,
  storage: createMemoryStorage(),
  fetch: (input, init) => {
    const headers = new Headers(init && init.headers);
    if (!headers.has('origin')) headers.set('origin', CFG.endpoint);
    return fetch(input, Object.assign({}, init, { headers }));
  }
});

(async () => {
  const target = process.argv[2];
  const { data, error } = await cloud.database.from(TABLE).select('ns,id,k1,k2,doc');
  if (error) throw error;
  const rows = (data || []).filter((r) => r.ns === 'rooms' && (!target || r.id === target));
  const pub = rows.find((r) => {
    let d = r.doc;
    if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { } }
    return d && d.kind === 'public';
  });
  if (!pub) { console.log('未找到公共大厅记录', target || ''); return; }

  let doc = pub.doc;
  if (typeof doc === 'string') doc = JSON.parse(doc);
  console.log('修复前:', JSON.stringify({
    id: pub.id, name: doc.name, kind: doc.kind,
    dissolved: doc.dissolved, dissolvedAt: doc.dissolvedAt,
    dissolvedBy: doc.dissolvedBy, retainUntil: doc.retainUntil
  }));

  if (!doc.dissolved) { console.log('公共大厅未被解散，无需修复'); return; }

  delete doc.dissolved;
  delete doc.dissolvedAt;
  delete doc.dissolvedBy;
  delete doc.retainUntil;

  const { error: upErr } = await cloud.database.from(TABLE).upsert({
    ns: 'rooms', id: pub.id, k1: pub.k1, k2: pub.k2, doc: doc
  }, { onConflict: 'ns,id' });
  if (upErr) throw upErr;

  const { data: after, error: e2 } = await cloud.database.from(TABLE)
    .select('ns,id,doc').eq('ns', 'rooms').eq('id', pub.id);
  if (e2) throw e2;
  let d2 = after && after[0] && after[0].doc;
  if (typeof d2 === 'string') d2 = JSON.parse(d2);
  console.log('修复后:', JSON.stringify({
    id: pub.id, name: d2 && d2.name, kind: d2 && d2.kind,
    dissolved: d2 && d2.dissolved
  }));
  console.log(d2 && !d2.dissolved ? 'OK: 公共大厅已恢复' : 'FAIL: 仍未恢复');
})().catch((e) => { console.error('ERR', e && e.message); process.exit(1); });
