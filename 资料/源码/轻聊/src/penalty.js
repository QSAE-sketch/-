'use strict';
/**
 * 举报计点 + 阶梯封禁（3.1.3）
 *
 * 规则（官方定案）：
 *   · 被举报且官方判定「不留」（确认违规）→ 被举报人 +1 点
 *   · 举报被官方判定「留」（举报不成立）→ 举报人 +2 点（一次虚假举报 = 被举报两次）
 *   · 举报成立（有人被处置）→ 举报人 -1 点（成功举报可以把自己的点数消掉，最低 0）
 *   · 点数达到门槛自动封禁，封禁后点数清零、封禁次数 +1
 *
 * 门槛与时长按「第几次被封」阶梯变化：
 *   第 1 次：20 点 / 封 7 天
 *   第 2 次：15 点 / 封 14 天
 *   第 3 次：10 点 / 封 28 天
 *   第 4 次及以后：5 点 / 封 56 天（之后每次翻倍）
 *
 * 点数 / 封禁次数 / 到期时间都直接记在用户文档上（users 命名空间），
 * 不另建集合——账号注销时随用户一起消失，也不会出现孤儿记录。
 */

const { now } = require('./util');

const DAY = 24 * 60 * 60 * 1000;
/** 首次封禁天数，之后每封一次翻倍 */
const BASE_BAN_DAYS = 7;
/** 天数上限，防止指数膨胀成天文数字（约 11 年） */
const MAX_BAN_DAYS = 4096;
/** 第 1 / 2 / 3 / 4+ 次封禁所需的举报点数 */
const THRESHOLDS = [20, 15, 10, 5];

/** 已封禁次数 → 本次封禁需要的点数 */
function thresholdOf(banCount) {
  const n = Math.max(0, Math.floor(Number(banCount) || 0));
  return n >= THRESHOLDS.length - 1 ? THRESHOLDS[THRESHOLDS.length - 1] : THRESHOLDS[n];
}

/** 已封禁次数 → 本次封禁天数（7、14、28、56……） */
function banDaysOf(banCount) {
  const n = Math.max(0, Math.floor(Number(banCount) || 0));
  const raw = BASE_BAN_DAYS * Math.pow(2, n);
  return Math.min(MAX_BAN_DAYS, Math.round(raw));
}

/** 前端展示用的门槛表（第 1~4 次，第 4 次代表「及以后」） */
function table() {
  const out = [];
  for (let i = 0; i < THRESHOLDS.length; i++) {
    out.push({
      times: i + 1,
      banCount: i,
      threshold: thresholdOf(i),
      days: banDaysOf(i)
    });
  }
  return out;
}

function createPenalty(db) {
  /** 补齐老账号缺失的字段（幂等，只在不全时写一次） */
  function ensure(u) {
    if (!u || !u.id) return u;
    let dirty = false;
    if (typeof u.reportPoints !== 'number' || !isFinite(u.reportPoints)) { u.reportPoints = 0; dirty = true; }
    if (typeof u.banCount !== 'number' || !isFinite(u.banCount)) { u.banCount = 0; dirty = true; }
    if (typeof u.bannedUntil !== 'number' || !isFinite(u.bannedUntil)) { u.bannedUntil = 0; dirty = true; }
    if (dirty) db.put('users', u);
    return u;
  }

  /** 是否处于封禁中（到期自动解封，不写库） */
  function isBanned(u) {
    return !!(u && Number(u.bannedUntil) > now());
  }

  function banRemainMs(u) {
    const until = Number(u && u.bannedUntil) || 0;
    return until > now() ? until - now() : 0;
  }

  /** 当前状态：给「我的」页与封禁提示页用 */
  function status(u) {
    ensure(u);
    const banCount = Math.max(0, Number(u && u.banCount) || 0);
    const points = Math.max(0, Number(u && u.reportPoints) || 0);
    const threshold = thresholdOf(banCount);
    return {
      points,
      banCount,
      threshold,
      remainToBan: Math.max(0, threshold - points),
      banned: isBanned(u),
      bannedUntil: Number(u && u.bannedUntil) || 0,
      banRemainMs: banRemainMs(u),
      nextBanDays: banDaysOf(banCount),
      table: table()
    };
  }

  /** 加减点数（可为负，最低 0）；不自动封禁，由调用方决定时机 */
  function addPoints(u, delta) {
    if (!u || !u.id) return 0;
    ensure(u);
    const before = Math.max(0, Number(u.reportPoints) || 0);
    u.reportPoints = Math.max(0, before + Math.floor(Number(delta) || 0));
    db.put('users', u);
    return u.reportPoints;
  }

  /** 踢掉该账号的全部登录态（封禁后必须立刻下线） */
  function kickSessions(userId) {
    const list = db.byIdx('sessions', 'k2', userId);
    for (const s of list) db.del('sessions', s.id);
    return list.length;
  }

  /**
   * 检查是否达到门槛；达到则封禁。
   * @returns null 或 { days, until, banCount, points }
   */
  function checkAndBan(u) {
    if (!u || !u.id) return null;
    ensure(u);
    if (isBanned(u)) return null;              // 已在封禁期内，不叠加
    const banCount = Math.max(0, Number(u.banCount) || 0);
    const threshold = thresholdOf(banCount);
    const points = Math.max(0, Number(u.reportPoints) || 0);
    if (points < threshold) return null;

    const days = banDaysOf(banCount);
    const until = now() + days * DAY;
    u.banCount = banCount + 1;
    u.bannedUntil = until;
    u.reportPoints = 0;                        // 封一次清零，下次按新门槛重新积
    u.lastBan = { at: now(), days: days, banCount: u.banCount, until: until };
    db.put('users', u);
    /*
     * 不主动踢掉会话：全局闸门已经把封禁账号挡在「查看状态 / 退出登录」之外，
     * 保留会话反而更好——客户端下一次请求就会收到 banned 标记，直接切到封禁提示页，
     * 而不是莫名其妙掉回登录页。到期后同一会话自动恢复可用。
     */
    return { days: days, until: until, banCount: u.banCount };
  }

  /** 官方处置举报：remove = 举报成立，keep = 举报不成立 */
  function settleReport(targetUser, reporterUser, decision) {
    const out = { target: null, reporter: null, targetBan: null, reporterBan: null };
    if (decision === 'remove') {
      // 举报成立：被举报人 +1 点；举报人 -1 点（成功举报可消点）
      if (targetUser && targetUser.id && reporterUser && targetUser.id === reporterUser.id) {
        // 自举报不计数
      } else {
        if (targetUser) {
          addPoints(targetUser, 1);
          out.target = { userId: targetUser.id, points: targetUser.reportPoints };
          out.targetBan = checkAndBan(targetUser);
        }
        if (reporterUser) {
          addPoints(reporterUser, -1);
          out.reporter = { userId: reporterUser.id, points: reporterUser.reportPoints };
        }
      }
    } else if (decision === 'keep') {
      // 举报不成立：举报人 +2 点（虚假举报 = 被举报两次）
      if (reporterUser && reporterUser.id) {
        addPoints(reporterUser, 2);
        out.reporter = { userId: reporterUser.id, points: reporterUser.reportPoints };
        out.reporterBan = checkAndBan(reporterUser);
      }
    }
    return out;
  }

  return {
    DAY, BASE_BAN_DAYS, MAX_BAN_DAYS, THRESHOLDS,
    ensure, isBanned, banRemainMs, status, addPoints, checkAndBan,
    settleReport, kickSessions, table, thresholdOf, banDaysOf
  };
}

module.exports = {
  createPenalty, table, thresholdOf, banDaysOf,
  DAY, BASE_BAN_DAYS, MAX_BAN_DAYS, THRESHOLDS
};
