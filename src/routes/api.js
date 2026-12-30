const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { UPLOADS_DIR, RECORDINGS_DIR } = require('../config/paths');
const { appendLog } = require('../services/logger');
const { listRecordings } = require('../services/recordingCleaner');
const streamManager = require('../services/streamManager');
const { testProxyConnection, detectSystemProxy } = require('../services/proxyTunnel');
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
  limits: { fileSize: 120 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.webm', '.mp4', '.mov', '.mkv'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('فرمت فایل مجاز نیست (PNG/JPG/WEBP/GIF/WEBM/MP4/MOV/MKV).'));
    }
  }
});

// Upload local media video for Media Source loop
const mediaStorage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `media_${Date.now()}${ext}`);
  }
});

const mediaUpload = multer({
  storage: mediaStorage,
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const allowed = ['.mp4', '.mkv', '.mov', '.webm', '.avi', '.flv', '.ts', '.gif'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('فرمت ویدیو مجاز نیست (MP4/MKV/MOV/WEBM/GIF).'));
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

// Scene switching (supports Studio Mode Cut / Fade transition)
router.post('/scene/switch', async (req, res) => {
  const { scene, config, transition } = req.body || {};
  if (!scene) {
    return res.status(400).json({ success: false, message: 'نام سکانس الزامی است.' });
  }
  const result = await streamManager.switchScene(scene, config || null, { transition: transition || 'cut' });
  return res.json({
    success: true,
    message: result.message || `سکانس فعال به «${scene}» تغییر یافت.`,
    currentScene: result.currentScene,
    appliedLive: Boolean(result.appliedLive)
  });
});

// Upload local media video source
router.post('/upload-media', (req, res) => {
  mediaUpload.single('media')(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    if (!req.file) return res.status(400).json({ success: false, message: 'فایلی ارسال نشده است.' });
    appendLog(`[سیستم] ویدیوی محلی بارگذاری شد: ${req.file.filename}`);
    return res.json({
      success: true,
      filename: req.file.filename,
      originalName: req.file.originalname,
      sizeMb: (req.file.size / (1024 * 1024)).toFixed(2),
      message: 'فایل ویدیو با موفقیت بارگذاری شد.'
    });
  });
});

// Hardware encoders & capture devices discovery
router.get('/encoders', (_, res) => {
  return res.json({ success: true, ...streamManager.getEncodersInfo() });
});

router.get('/devices', (_, res) => {
  return res.json({ success: true, ...streamManager.getCaptureDevicesInfo() });
});

// Independent live destination toggle / custom RTMP control
router.post('/destination/toggle', async (req, res) => {
  const result = await streamManager.toggleDestinationLive(req.body || {});
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, ...result });
});

// Live audio mixer (Mute / Gain / Delay ms / Loudnorm / Limiter)
router.post('/audio/update', async (req, res) => {
  const result = await streamManager.setLiveAudioState(req.body || {});
  if (!result.ok) {
    return res.status(400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, ...result });
});

// Instant Replay Buffer save (30 / 60 / 120 seconds)
router.post('/replay/save', async (req, res) => {
  const seconds = parseInt((req.body && req.body.seconds) || 30, 10) || 30;
  const result = await streamManager.saveReplayBuffer(seconds);
  if (!result.ok) {
    return res.status(result.status || 400).json({ success: false, message: result.message });
  }
  return res.json({ success: true, ...result });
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

router.get('/proxy/detect', async (_, res) => {
  try {
    const result = await detectSystemProxy();
    return res.json({ success: true, ...result });
  } catch (err) {
    return res.status(500).json({ success: false, found: false, message: err.message });
  }
});

router.post('/proxy/test', async (req, res) => {
  const { url, host, port } = req.body || {};
  try {
    let targetUrl = url;
    if (!targetUrl || !String(targetUrl).trim()) {
      const detected = await detectSystemProxy({ testHost: host || 'www.instagram.com', testPort: parseInt(port, 10) || 443 });
      if (!detected.found) {
        return res.status(400).json({ success: false, message: 'هیچ پروکسی محلی فعالی پیدا نشد.' });
      }
      return res.json({
        success: true,
        message: `پروکسی سیستم خودکار شناسایی و متصل شد (${detected.url} • ${detected.latencyMs}ms).`,
        proxy: detected.url,
        ...detected
      });
    }
    const result = await testProxyConnection(targetUrl, host || 'www.instagram.com', parseInt(port, 10) || 443);
    return res.json({
      success: true,
      message: `اتصال پروکسی برقرار شد (${result.proxy} • ${result.latencyMs}ms).`,
      ...result
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message || 'خطا در اتصال به پروکسی.' });
  }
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

// On-demand crash-safe MKV recording endpoints (auto-remux to MP4)
router.post('/record/start', (req, res) => {
  const result = streamManager.startManualRecording(req.body || {});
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
