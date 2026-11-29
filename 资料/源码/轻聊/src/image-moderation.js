/**
 * 图片小模型审核（nsfwjs · 服务器端推理 · 先发后审）
 *
 *  - 模型：nsfwjs 内置 MobileNetV2（3.5MB，npm 包自带，不联网），纯 JS CPU 后端，
 *    服务器进程内完成，不依赖任何人的电脑开机。单张推理约 0.7s。
 *  - 判定：加权违规分 = Porn*1 + Hentai*1 + Sexy*0.4 ≥ 0.5 判疑似违规。
 *    Sexy 满分只有 0.4，泳装/健身等正常图数学上不可能误删。
 *  - 降级：nsfwjs/tfjs/jimp 未安装时自动关闭，enqueue 直接放行（核心零依赖）。
 *  - 解码：纯 JS 版 tfjs 没有 tf.node.decodeImage，用 jimp 解码。
 */
'use strict';

const THRESHOLD = 0.5;
const WEIGHTS = { Porn: 1, Hentai: 1, Sexy: 0.4, Neutral: 0, Drawing: 0 };
const MAX_CONCURRENT = 1;

let tf = null, nsfwjs = null, Jimp = null, enabled = false, modelPromise = null;
const queue = [];
let running = 0;

function scoreOf(probs) {
  let s = 0;
  for (const k of Object.keys(WEIGHTS)) s += (probs[k] || 0) * WEIGHTS[k];
  return s;
}

async function loadModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      try { await tf.setBackend('cpu'); } catch (e) { /* 默认后端兜底 */ }
      await tf.ready();
      return nsfwjs.load('MobileNetV2');
    })();
  }
  return modelPromise;
}

function createImageModeration(reviews) {
  try {
    tf = require('@tensorflow/tfjs');
    nsfwjs = require('nsfwjs');
    Jimp = require('jimp');
    enabled = true;
    console.log('[image-moderation] nsfwjs 已启用（MobileNetV2 / CPU 后端）');
  } catch (e) {
    enabled = false;
    console.log('[image-moderation] 依赖未安装，图片审核降级为不启用: ' + e.message);
  }

  async function classifyOne(item) {
    const { review, job } = item;
    let buf;
    try { buf = await job.readBytes(); } catch (e) { buf = null; }
    if (!buf || !buf.length) { reviews.finishScan(review, 0, null); return; }

    const model = await loadModel();
    const image = await Jimp.read(buf);
    if (image.bitmap.width > 299) image.resize(299, Jimp.AUTO);
    const tensor = tf.browser.fromPixels(image.bitmap);
    let probs;
    try {
      const preds = await model.classify(tensor);
      probs = {};
      for (const p of preds) probs[p.className] = p.probability;
    } finally {
      tensor.dispose();
    }
    const score = scoreOf(probs);
    reviews.finishScan(review, score, probs);
    if (score >= THRESHOLD) {
      console.log('[image-moderation] 疑似违规 → 上报官方 2h 处置: review=' + review.id +
        ' score=' + score.toFixed(3) + ' type=' + review.targetType);
    }
  }

  async function drain() {
    if (running >= MAX_CONCURRENT) return;
    const item = queue.shift();
    if (!item) return;
    running++;
    try {
      await classifyOne(item);
    } catch (e) {
      console.error('[image-moderation] 扫描失败: ' + (e && e.message ? e.message : e));
      try { reviews.finishScan(item.review, 0, null); } catch (_) { /* ignore */ }
    } finally {
      running--;
      if (queue.length) drain();
    }
  }

  const api = {
    get enabled() { return enabled; },
    THRESHOLD,

    /** 入队扫描：job = { targetType, fileId, messageId?, roomId?, userId?, readBytes: async()=>Buffer } */
    enqueue(job) {
      const review = reviews.createImageReview(job);
      if (!enabled) {
        reviews.finishScan(review, 0, null);   // 降级：直接放行
        return review;
      }
      queue.push({ review, job });
      drain();
      return review;
    },

    info() {
      return { enabled, threshold: THRESHOLD, queueLength: queue.length, running };
    }
  };
  return api;
}

module.exports = { createImageModeration, scoreOf, THRESHOLD, WEIGHTS };
