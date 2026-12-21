const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { UPLOADS_DIR, RECORDINGS_DIR } = require('../config/paths');
const { appendLog } = require('../services/logger');
const { listRecordings } = require('../services/recordingCleaner');
const streamManager = require('../services/streamManager');
const {
  getChannelsCatalog,
  resolveTelewebionStream,
  rewriteAndTrimPlaylist,
  isAllowedProxyUrl,
  fetchWithTimeout
} = require('../services/telewebion');
const { Readable } = require('stream');

const router = express.Router();

// Multer configuration for overlay uploads
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `overlay_${Date.now()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const allowed = ['.png', '.jpg', '.jpeg', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('تنها فایل‌های تصویری با پسوند PNG، JPG، JPEG یا WEBP مجاز هستند.'));
    }
  }
});

// Upload overlay image
router.post('/upload-overlay', (req, res) => {
  upload.single('overlay')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'فایلی ارسال نشده است.' });
    }

    const relativeUrl = `/uploads/${req.file.filename}`;
    appendLog(`[سیستم] تصویر بارگذاری شد: ${req.file.filename}`);

    return res.json({
      success: true,
      message: 'تصویر با موفقیت بارگذاری شد.',
      filePath: relativeUrl,
      filename: req.file.filename,
      originalName: req.file.originalname
    });
  });
});

// Delete overlay image
router.post('/delete-overlay', (req, res) => {
  const { filename } = req.body || {};
  if (!filename) {
    return res.status(400).json({ success: false, message: 'نام فایل الزامی است.' });
  }

  const targetPath = path.join(UPLOADS_DIR, path.basename(filename));
  if (fs.existsSync(targetPath)) {
    try {
      fs.unlinkSync(targetPath);
      return res.json({ success: true, message: 'تصویر با موفقیت حذف شد.' });
    } catch (_) {
      return res.status(500).json({ success: false, message: 'خطا در حذف فایل.' });
    }
  }
  return res.json({ success: true, message: 'فایل قبلاً حذف شده بود.' });
});

// Live overlay update registration
router.post('/overlay/live-update', (req, res) => {
  streamManager.updateActiveOverlays(req.body && req.body.overlays);
  return res.json({ success: true, message: 'مشخصات لایه‌ها ثبت شد.' });
});

// Scene switching
router.post('/scene/switch', async (req, res) => {
  const { scene, config } = req.body || {};
  if (!scene) {
    return res.status(400).json({ success: false, message: 'نام سکانس الزامی است.' });
  }
  const result = await streamManager.switchScene(scene, config || null);
  return res.json({
    success: true,
    message: result.message || `سکانس فعال به «${scene}» تغییر یافت.`,
    currentScene: result.currentScene,
    appliedLive: Boolean(result.appliedLive)
  });
});

// Telewebion Live Channels & Stream Resolver
router.get('/telewebion/channels', (_, res) => {
  res.json({ success: true, ...getChannelsCatalog() });
});

router.post('/telewebion/preview-start', async (req, res) => {
  const result = await streamManager.startTelewebionPreview(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, ...result });
});

router.post('/telewebion/preview-stop', (_, res) => {
  const result = streamManager.stopTelewebionPreview();
  return res.json({ success: true, message: result.message });
});

router.post('/telewebion/build-zone-mask', async (req, res) => {
  const result = await streamManager.buildCustomZoneMask(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, ...result });
});

router.post('/telewebion/resolve', async (req, res) => {
  const { input, quality } = req.body || {};
  try {
    const result = await resolveTelewebionStream(input, quality || '720p');
    if (!result.ok) {
      return res.status(result.status || 400).json({ success: false, message: result.message });
    }
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, message: `خطا در واکشی لینک تلوبیون: ${err.message}` });
  }
});

// Safe CORS-bypassing HLS proxy for Telewebion in-browser preview
router.get('/telewebion/proxy', async (req, res) => {
  const targetUrl = String(req.query.url || '').trim();
  if (!targetUrl || !isAllowedProxyUrl(targetUrl)) {
    return res.status(403).send('آدرس درخواست‌شده مجاز نیست.');
  }

  let upstream;
  try {
    const extraHeaders = {};
    if (req.headers.range) extraHeaders.Range = req.headers.range;
    upstream = await fetchWithTimeout(targetUrl, 12000, extraHeaders);
  } catch (err) {
    return res.status(502).send(`خطای ارتباط با سرور تلوبیون: ${err.message}`);
  }

  if (!upstream.ok && upstream.status !== 206) {
    return res.status(upstream.status).send(`پاسخ نامعتبر از سرور تلوبیون (${upstream.status})`);
  }

  const finalUrl = upstream.url || targetUrl;
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  const isPlaylist =
    contentType.includes('mpegurl') ||
    contentType.includes('m3u') ||
    /\.m3u8(\?|$)/i.test(finalUrl);

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

  if (isPlaylist) {
    try {
      const text = await upstream.text();
      if (!text.includes('#EXTM3U')) {
        return res.status(502).send('فهرست پخش HLS معتبر نیست.');
      }
      const rewritten = rewriteAndTrimPlaylist(text, finalUrl, 10);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
      return res.send(rewritten);
    } catch (err) {
      return res.status(502).send(`خطا در پردازش پلی‌لیست: ${err.message}`);
    }
  }

  // Binary TS/AAC/MP4 media segment streaming
  res.status(upstream.status);
  if (contentType) res.setHeader('Content-Type', contentType);
  else if (/\.ts(\?|$)/i.test(finalUrl)) res.setHeader('Content-Type', 'video/mp2t');
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) res.setHeader('Content-Length', contentLength);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) res.setHeader('Content-Range', contentRange);
  res.setHeader('Cache-Control', 'public, max-age=30');

  if (!upstream.body) {
    return res.end();
  }

  const nodeStream = Readable.fromWeb(upstream.body);
  res.on('close', () => {
    if (!res.writableEnded) nodeStream.destroy();
  });
  nodeStream.on('error', () => {
    if (!res.headersSent) res.status(502).end();
    else res.end();
  });
  nodeStream.pipe(res);
});

// Stream control endpoints
router.get('/status', (_, res) => {
  res.json(streamManager.getStatusSnapshot());
});

router.post('/start', async (req, res) => {
  const result = await streamManager.startStream(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: result.message });
});

router.post('/stop', (_, res) => {
  const result = streamManager.stopStream();
  if (!result.ok) {
    return res.status(result.status || 500).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: result.message });
});

router.post('/restart', async (req, res) => {
  const result = await streamManager.restartStreamDeliberately(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: result.message });
});

// On-demand recording endpoints
router.post('/record/start', (_, res) => {
  const result = streamManager.startManualRecording();
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: result.message, filename: result.filename });
});

router.post('/record/stop', async (_, res) => {
  const result = await streamManager.stopManualRecording();
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, message: result.message, filename: result.filename });
});

// Recordings archive
router.get('/recordings', (_, res) => {
  res.json({ success: true, recordings: listRecordings() });
});

router.get('/recordings/download/:filename', (req, res) => {
  const safeFilename = path.basename(req.params.filename);
  const filePath = path.join(RECORDINGS_DIR, safeFilename);
  if (!fs.existsSync(filePath)) {
    return res.status(404).send('فایل مورد نظر یافت نشد.');
  }
  return res.download(filePath, safeFilename);
});

router.delete('/recordings/:filename', (req, res) => {
  const safeFilename = path.basename(req.params.filename);
  const filePath = path.join(RECORDINGS_DIR, safeFilename);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      return res.json({ success: true, message: 'فایل با موفقیت حذف شد.' });
    } catch (_) {
      return res.status(500).json({ success: false, message: 'خطا در حذف فایل.' });
    }
  }
  return res.status(404).json({ success: false, message: 'فایل یافت نشد.' });
});

module.exports = router;
