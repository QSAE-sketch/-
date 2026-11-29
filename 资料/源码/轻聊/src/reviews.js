/**
 * 内容审查单（3.1.1 合规补强，参考旧 3.2.0 的设计重写）
 *
 * 两类审查共用一张表（db ns = reviews），规则由官方定案：
 *
 *  1. 图片小模型审核（kind=image，先发后审）
 *     - 发出即入队（status=scanning），扫描中图片对所有人不可查看
 *     - 小模型判疑似违规 → pending 并上报官方，2 小时内不可查看
 *       官方 2 小时内处理：keep 无害恢复可见 / delete 违规删除
 *     - 官方 2 小时不处理 → 自动删除
 *     - 判为正常 → clean，恢复可见
 *
 *  2. 用户举报（kind=report）
 *     - 被举报内容进入 pending，窗口 12 小时
 *     - 期间消息可查看，但文件不可下载
 *     - 官方处理：keep 保留 / delete 删除
 *     - 官方 12 小时不处理 → 自动删除
 *
 * 本模块只管状态机与可见性判定；字节删除 / 消息清除由 server.js 注入回调执行。
 */
'use strict';

const { randomId, now } = require('./util');

/** 图片审核处置窗口：2 小时（测试可用环境变量缩短） */
const IMAGE_WINDOW_MS = Number(process.env.REVIEW_IMAGE_WINDOW_MS) > 0
  ? Number(process.env.REVIEW_IMAGE_WINDOW_MS)
  : 2 * 60 * 60 * 1000;
/** 举报处置窗口：12 小时（测试可用环境变量缩短） */
const REPORT_WINDOW_MS = Number(process.env.REVIEW_REPORT_WINDOW_MS) > 0
  ? Number(process.env.REVIEW_REPORT_WINDOW_MS)
  : 12 * 60 * 60 * 1000;
/** scanning 卡死兜底：超过 10 分钟没结果按 pending 处理 */
const SCANNING_STUCK_MS = 10 * 60 * 1000;
/** clean 单留底 24 小时后清理 */
const CLEAN_RETAIN_MS = 24 * 60 * 60 * 1000;

function createReviews(db) {
  function createImageReview(payload) {
    const doc = {
      id: randomId('rv_'),
      kind: 'image',
      status: 'scanning',
      targetType: payload.targetType || 'message-image',   // message-image / avatar
      fileId: payload.fileId || null,
      messageId: payload.messageId || null,
      roomId: payload.roomId || null,
      userId: payload.userId || null,
      score: null, probs: null, deadline: null,
      action: null, handledBy: null, handledAt: null,
      createdAt: now()
    };
    return db.put('reviews', doc);
  }

  function createReportReview(payload) {
    const doc = {
      id: randomId('rv_'),
      kind: 'report',
      status: 'pending',
      targetType: payload.targetKind || 'message',          // message / file
      targetId: payload.targetId || null,
      messageId: payload.targetKind === 'message' ? payload.targetId : null,
      fileId: payload.targetKind === 'file' ? payload.targetId : null,
      roomId: payload.roomId || null,
      reporterId: payload.reporterId || null,
      reason: String(payload.reason || '').slice(0, 500),
      feedbackId: payload.feedbackId || null,
      score: null, probs: null, deadline: now() + REPORT_WINDOW_MS,
      action: null, handledBy: null, handledAt: null,
      createdAt: now()
    };
    return db.put('reviews', doc);
  }

  /** 小模型扫完：低分 clean 放行；高分 pending + 2h 窗口 */
  function finishScan(review, score, probs) {
    if (!review || review.status !== 'scanning') return review;
    review.score = score;
    review.probs = probs || null;
    if (score < 0.5) {
      review.status = 'clean';
    } else {
      review.status = 'pending';
      review.deadline = now() + IMAGE_WINDOW_MS;
    }
    db.put('reviews', review);
    return review;
  }

  /** 官方处置：keep 保留 / delete 删除 */
  function handle(review, action, user) {
    if (!review || review.status === 'handled') return review;
    if (['keep', 'delete'].indexOf(action) === -1) throw new Error('无效的处置动作');
    review.status = 'handled';
    review.action = action;
    review.handledBy = user ? user.id : null;
    review.handledAt = now();
    db.put('reviews', review);
    return review;
  }

  function get(id) { return db.get('reviews', id); }

  /** 官方待处理列表（scanning + pending，按时间正序） */
  function pendingList() {
    const list = db.byIdx('reviews', 'k1', 'pending').concat(db.byIdx('reviews', 'k1', 'scanning'));
    list.sort((a, b) => a.createdAt - b.createdAt);
    return list;
  }

  /** 某目标的全部未结审查单 */
  function activeOf(targetId) {
    return db.list('reviews').filter((r) =>
      (r.fileId === targetId || r.messageId === targetId || r.targetId === targetId) &&
      (r.status === 'scanning' || r.status === 'pending'));
  }

  /**
   * 文件字节是否被审查拦截：
   *  - image scanning/pending：完全不可查看
   *  - report pending：不可下载（消息本体仍可查看）
   */
  function fileBlocked(fileId) {
    if (!fileId) return null;
    const list = db.byIdx('reviews', 'k2', String(fileId));
    for (const r of list) {
      if (r.status === 'scanning' || r.status === 'pending') return r;
    }
    return null;
  }

  /** 头像是否被审查挂起 */
  function avatarBlocked(userId) {
    if (!userId) return null;
    const list = db.byIdx('reviews', 'k2', String(userId));
    for (const r of list) {
      if (r.kind === 'image' && r.targetType === 'avatar' &&
          (r.status === 'scanning' || r.status === 'pending')) return r;
    }
    return null;
  }

  /**
   * 定时清扫：到期未处理自动删除。
   * deps = { purgeImage(review), purgeTarget(review) }
   */
  function sweep(deps) {
    const t = now();
    let n = 0;
    for (const r of db.list('reviews')) {
      if (r.status === 'scanning' && t - r.createdAt > SCANNING_STUCK_MS) {
        r.status = 'pending';
        r.deadline = r.createdAt + IMAGE_WINDOW_MS;
        db.put('reviews', r);
        continue;
      }
      if (r.status !== 'pending') continue;
      const dl = r.deadline || (r.createdAt + (r.kind === 'report' ? REPORT_WINDOW_MS : IMAGE_WINDOW_MS));
      if (t < dl) continue;
      try {
        if (r.kind === 'report' && deps.purgeTarget) deps.purgeTarget(r);
        else if (deps.purgeImage) deps.purgeImage(r);
      } catch (e) {
        console.error('[reviews] 到期自动删除失败 id=' + r.id + ': ' + (e && e.message ? e.message : e));
        continue;
      }
      r.status = 'handled';
      r.action = 'delete';
      r.handledBy = null;
      r.handledAt = t;
      r.autoPurged = true;
      db.put('reviews', r);
      n++;
    }
    // 过期 clean 单清理
    for (const r of db.list('reviews')) {
      if (r.status === 'clean' && t - (r.handledAt || r.createdAt) > CLEAN_RETAIN_MS) {
        db.del('reviews', r.id);
      }
    }
    return n;
  }

  function summary(r) {
    return {
      id: r.id, kind: r.kind, status: r.status, targetType: r.targetType,
      targetId: r.targetId || r.fileId || r.messageId || null,
      fileId: r.fileId, messageId: r.messageId, roomId: r.roomId,
      reporterId: r.reporterId, reason: r.reason, feedbackId: r.feedbackId,
      score: r.score, probs: r.probs, deadline: r.deadline,
      remainMs: r.deadline ? Math.max(0, r.deadline - now()) : null,
      createdAt: r.createdAt
    };
  }

  return {
    IMAGE_WINDOW_MS, REPORT_WINDOW_MS, SCANNING_STUCK_MS, CLEAN_RETAIN_MS,
    createImageReview, createReportReview, finishScan, handle, get,
    pendingList, activeOf, fileBlocked, avatarBlocked, sweep, summary
  };
}

module.exports = { createReviews, IMAGE_WINDOW_MS, REPORT_WINDOW_MS, SCANNING_STUCK_MS, CLEAN_RETAIN_MS };
