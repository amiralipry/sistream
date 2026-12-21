const { spawn, exec, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const {
  PREVIEW_DIR,
  UPLOADS_DIR,
  RECORDINGS_DIR,
  cleanPreviewFiles,
  findFFmpegPath
} = require('../config/paths');
const { appendLog, appendRawDivider, getRecentLogs } = require('./logger');
const {
  resolveTelewebionStream,
  TELEWEBION_FFMPEG_HEADERS,
  TELEWEBION_USER_AGENT
} = require('./telewebion');

let ffmpegProcess = null;
let previewProcess = null;
let isStartingPreview = false;
let isStarting = false;
let streamState = 'idle'; // 'idle' | 'connecting' | 'live' | 'error' | 'stopping'
let statusText = 'آماده برای اتصال';
let startTime = null;
let isStoppingManually = false;
let autoReconnectTimer = null;
let activeConfig = null;

const destinationsLiveStatus = {
  rubika: 'disabled',
  youtube: 'disabled',
  instagram: 'disabled'
};
let verticalTeeSlaveMap = [];
let currentSceneName = 'scene_live';

// Independent on-demand recording (polls completed HLS TS segments directly -> lossless faststart MP4)
let manualRecordTimer = null;
let manualRecordFd = null;
let manualRecordSegments = new Set();
let manualRecordLastSeq = -1;
let manualRecordSegmentCount = 0;
let isManualRecordingActive = false;
let isFinalizingManualRecord = false;
let manualRecordStartTime = null;
let currentManualRecordFile = null;
let currentManualRecordTempTs = null;
let currentSessionRecordFile = null;
let currentSessionRecordTempTs = null;

function collectNewHlsSegments({ startFromLatest = false } = {}) {
  if (!isManualRecordingActive || manualRecordFd === null) return;
  const hlsManifest = path.join(PREVIEW_DIR, 'stream.m3u8');
  if (!fs.existsSync(hlsManifest)) return;

  let content = '';
  try {
    content = fs.readFileSync(hlsManifest, 'utf8');
  } catch (_) {
    return;
  }

  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const seqLine = lines.find((l) => l.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
  const mediaSeq = seqLine ? parseInt(seqLine.slice('#EXT-X-MEDIA-SEQUENCE:'.length), 10) : -1;

  // Detect stream restart (media sequence reset) so new stream000.ts segments aren't skipped
  if (mediaSeq >= 0 && manualRecordLastSeq >= 0 && mediaSeq < manualRecordLastSeq) {
    manualRecordSegments.clear();
  }
  if (mediaSeq >= 0) {
    manualRecordLastSeq = mediaSeq;
  }

  const segmentNames = lines.filter((l) => !l.startsWith('#') && l.endsWith('.ts'));
  if (segmentNames.length === 0) return;

  if (startFromLatest && segmentNames.length > 1) {
    // Mark older segments as already seen so recording begins right at the live edge
    for (let i = 0; i < segmentNames.length - 1; i++) {
      manualRecordSegments.add(segmentNames[i]);
    }
  }

  for (const segName of segmentNames) {
    const safeName = path.basename(segName);
    if (manualRecordSegments.has(safeName)) continue;

    const segPath = path.join(PREVIEW_DIR, safeName);
    try {
      const data = fs.readFileSync(segPath);
      if (data && data.length > 0 && manualRecordFd !== null) {
        fs.writeSync(manualRecordFd, data);
        manualRecordSegments.add(safeName);
        manualRecordSegmentCount++;
      }
    } catch (_) {
      // File may be momentarily busy; retry on the next 400ms poll
    }
  }
}

function finalizeTsToMp4(tsPath, mp4Path) {
  return new Promise((resolve) => {
    if (!tsPath || !fs.existsSync(tsPath)) {
      return resolve({ ok: false, reason: 'missing' });
    }
    try {
      const stat = fs.statSync(tsPath);
      if (stat.size < 1024) {
        try { fs.unlinkSync(tsPath); } catch (_) {}
        return resolve({ ok: false, reason: 'empty' });
      }
    } catch (_) {
      return resolve({ ok: false, reason: 'stat_error' });
    }

    const ffmpegBin = findFFmpegPath();
    if (!ffmpegBin) {
      return resolve({ ok: false, reason: 'no_ffmpeg' });
    }

    const remuxArgs = [
      '-hide_banner', '-y', '-loglevel', 'error',
      '-fflags', '+genpts',
      '-i', tsPath,
      '-map', '0:v?', '-map', '0:a?',
      '-c', 'copy',
      '-bsf:a', 'aac_adtstoasc',
      '-movflags', '+faststart',
      mp4Path
    ];

    let errBuf = '';
    const remux = spawn(ffmpegBin, remuxArgs, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    remux.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });

    remux.on('error', (err) => {
      appendLog(`[خطای تبدیل ضبط]: ${err.message}`);
      resolve({ ok: false, reason: err.message });
    });

    remux.on('close', (code) => {
      if (code === 0 && fs.existsSync(mp4Path)) {
        try {
          const outStat = fs.statSync(mp4Path);
          if (outStat.size > 0) {
            try { fs.unlinkSync(tsPath); } catch (_) {}
            const sizeMb = (outStat.size / (1024 * 1024)).toFixed(2);
            appendLog(`[سیستم] فایل ضبط‌شده نهایی و آماده پخش شد: ${path.basename(mp4Path)} (${sizeMb} MB)`);
            return resolve({ ok: true, size: outStat.size });
          }
        } catch (_) {}
      }
      appendLog(`[خطای تبدیل ضبط] کد ${code}${errBuf.trim() ? ': ' + errBuf.trim() : ''} — فایل موقت TS حفظ شد.`);
      resolve({ ok: false, reason: errBuf.trim() || `exit_${code}` });
    });
  });
}

let currentStats = {
  frame: 0,
  fps: 0,
  q: 0,
  size: '0kB',
  time: '00:00:00',
  bitrate: '0kbits/s',
  speed: '0x',
  drop: 0
};

function parseFFmpegStderr(chunkStr) {
  const frameMatch = chunkStr.match(/frame=\s*(\d+)/);
  const fpsMatch = chunkStr.match(/fps=\s*([\d.]+)/);
  const qMatch = chunkStr.match(/q=\s*([\d.-]+)/);
  const sizeMatch = chunkStr.match(/size=\s*(\S+)/);
  const timeMatch = chunkStr.match(/time=\s*([\d:.]+)/);
  const bitrateMatch = chunkStr.match(/bitrate=\s*(\S+)/);
  const speedMatch = chunkStr.match(/speed=\s*([\d.x]+)/);
  const dropMatch = chunkStr.match(/drop=\s*(\d+)/i);

  if (frameMatch || timeMatch || speedMatch || fpsMatch) {
    if (frameMatch) currentStats.frame = parseInt(frameMatch[1], 10);
    if (fpsMatch) currentStats.fps = parseFloat(fpsMatch[1]);
    if (qMatch) currentStats.q = parseFloat(qMatch[1]);
    if (sizeMatch) currentStats.size = sizeMatch[1];
    if (timeMatch) currentStats.time = timeMatch[1];
    if (bitrateMatch && bitrateMatch[1] !== 'N/A') currentStats.bitrate = bitrateMatch[1];
    if (speedMatch) currentStats.speed = speedMatch[1];
    if (dropMatch) currentStats.drop = parseInt(dropMatch[1], 10);

    if (streamState === 'connecting' && currentStats.frame >= 2) {
      streamState = 'live';
      statusText = 'در حال پخش زنده (ارتباط پایدار)';
    }

    if (currentStats.frame >= 2) {
      if (destinationsLiveStatus.rubika === 'connecting') destinationsLiveStatus.rubika = 'live';
      if (destinationsLiveStatus.youtube === 'connecting') destinationsLiveStatus.youtube = 'live';
      if (destinationsLiveStatus.instagram === 'connecting') destinationsLiveStatus.instagram = 'live';
    }
  }

  const lower = chunkStr.toLowerCase();
  const slaveMatch = lower.match(/slave muxer #(\d+) failed/);
  if (slaveMatch) {
    const idx = parseInt(slaveMatch[1], 10);
    const platform = verticalTeeSlaveMap[idx];
    if (platform === 'rubika') destinationsLiveStatus.rubika = 'error';
    if (platform === 'instagram') destinationsLiveStatus.instagram = 'error';
    appendLog(`[هشدار ارتباط] اتصال به «${platform || ('Slave #' + idx)}» با خطا مواجه شد.`);
  }

  // FIFO auto-recovery status updates
  const isInstaRef = lower.includes('instagram.com') || lower.includes('fbcdn.net') || lower.includes('rtmps://');
  if (lower.includes('attempting recovery') || lower.includes('recovery successful')) {
    if (lower.includes('recovery successful')) {
      if (destinationsLiveStatus.instagram === 'connecting' || destinationsLiveStatus.instagram === 'error') {
        destinationsLiveStatus.instagram = 'live';
      }
      if (destinationsLiveStatus.youtube === 'connecting' || destinationsLiveStatus.youtube === 'error') {
        destinationsLiveStatus.youtube = 'live';
      }
      if (destinationsLiveStatus.rubika === 'connecting' || destinationsLiveStatus.rubika === 'error') {
        destinationsLiveStatus.rubika = 'live';
      }
    } else if (isInstaRef) {
      destinationsLiveStatus.instagram = 'connecting';
    } else if (lower.includes('youtube.com')) {
      destinationsLiveStatus.youtube = 'connecting';
    }
  }

  const hasErr =
    lower.includes('error') ||
    lower.includes('fail') ||
    lower.includes('refused') ||
    lower.includes('closed') ||
    lower.includes('broken pipe') ||
    lower.includes('connection reset') ||
    lower.includes('cannot read rtmp handshake') ||
    lower.includes('end of file');

  if (hasErr) {
    if (lower.includes('rubika.ir')) destinationsLiveStatus.rubika = 'error';
    if (isInstaRef) destinationsLiveStatus.instagram = 'error';
    if (lower.includes('youtube.com')) destinationsLiveStatus.youtube = 'error';
  }
}

/**
 * Builds FFmpeg filter stages for:
 *  1) Pixel-exact Telewebion 'TW' watermark removal (removelogo mask, delogo fallback)
 *  2) User-defined custom removal zones (top-left/right TV logos, moving tickers, subtitles)
 *     supporting both 'delogo' (smart edge interpolation) and 'blur' (smooth soft boxblur).
 * All coordinates are percentage-based on the raw source frame (srcW x srcH) and strictly clamped
 * to [1, srcW - 2] / [1, srcH - 2] so FFmpeg never throws EINVAL.
 */
function buildLogoRemovalStages({
  isTelewebion,
  telewebionRemoveLogo,
  telewebionLogoRect,
  delogoZones,
  srcW,
  srcH,
  inputLabel = '[0:v]',
  tagPrefix = 'lr'
}) {
  const stages = [];
  let cur = inputLabel;
  let stepIdx = 0;

  if (srcW < 64 || srcH < 64) {
    return { stages, outputLabel: cur };
  }

  // 1) Telewebion 'TW' watermark
  if (isTelewebion && telewebionRemoveLogo) {
    const outTag = `[${tagPrefix}_tw]`;
    const maskRelPath = `src/assets/tw_masks/tw_mask_${srcW}x${srcH}.png`;
    const maskAbsPath = path.join(__dirname, '..', 'assets', 'tw_masks', `tw_mask_${srcW}x${srcH}.png`);
    if (fs.existsSync(maskAbsPath)) {
      stages.push(`${cur}removelogo=filename=${maskRelPath}${outTag}`);
      cur = outTag;
    } else {
      const rect = telewebionLogoRect && typeof telewebionLogoRect === 'object' ? telewebionLogoRect : {};
      const rightPct = Math.max(0.002, Math.min(0.4, (parseFloat(rect.rightPct ?? 1.5) || 0) / 100));
      const bottomPct = Math.max(0.002, Math.min(0.4, (parseFloat(rect.bottomPct ?? 2.4) || 0) / 100));
      const wPct = Math.max(0.01, Math.min(0.3, (parseFloat(rect.wPct ?? 4.4) || 0) / 100));
      const hPct = Math.max(0.01, Math.min(0.3, (parseFloat(rect.hPct ?? 5.0) || 0) / 100));

      const dlW = Math.max(4, Math.min(srcW - 4, Math.round(srcW * wPct)));
      const dlH = Math.max(4, Math.min(srcH - 4, Math.round(srcH * hPct)));
      const dlX = Math.max(1, Math.min(srcW - dlW - 2, Math.round(srcW * (1 - rightPct - wPct))));
      const dlY = Math.max(1, Math.min(srcH - dlH - 2, Math.round(srcH * (1 - bottomPct - hPct))));

      stages.push(`${cur}delogo=x=${dlX}:y=${dlY}:w=${dlW}:h=${dlH}${outTag}`);
      cur = outTag;
    }
  }

  // 2) Custom user-defined removal zones (TV logos, subtitles, animated tickers)
  if (Array.isArray(delogoZones) && delogoZones.length > 0) {
    for (const z of delogoZones) {
      if (!z || !z.enabled) continue;
      const xPct = Math.max(0.002, Math.min(0.95, (parseFloat(z.xPct ?? 2) || 0) / 100));
      const yPct = Math.max(0.002, Math.min(0.95, (parseFloat(z.yPct ?? 3) || 0) / 100));
      const wPct = Math.max(0.02, Math.min(0.99, (parseFloat(z.wPct ?? 12) || 0) / 100));
      const hPct = Math.max(0.02, Math.min(0.6, (parseFloat(z.hPct ?? 12) || 0) / 100));

      let zw = Math.max(8, Math.min(srcW - 4, Math.round(srcW * wPct)));
      let zh = Math.max(8, Math.min(srcH - 4, Math.round(srcH * hPct)));
      // Keep even dims for clean yuv420p crop/overlay
      if (zw % 2 !== 0) zw = Math.max(8, zw - 1);
      if (zh % 2 !== 0) zh = Math.max(8, zh - 1);

      const zx = Math.max(1, Math.min(srcW - zw - 2, Math.round(srcW * xPct)));
      const zy = Math.max(1, Math.min(srcH - zh - 2, Math.round(srcH * yPct)));

      const mode = z.mode === 'blur' ? 'blur' : z.mode === 'mask' ? 'mask' : 'delogo';
      const outTag = `[${tagPrefix}_z${stepIdx}]`;

      if (mode === 'mask' && z.id) {
        const safeId = String(z.id).replace(/[^a-zA-Z0-9_-]/g, '');
        const maskFileName = `zone_${safeId}_${srcW}x${srcH}.png`;
        const maskRelPath = `src/assets/custom_masks/${maskFileName}`;
        const maskAbsPath = path.join(__dirname, '..', 'assets', 'custom_masks', maskFileName);
        if (safeId && fs.existsSync(maskAbsPath)) {
          stages.push(`${cur}removelogo=filename=${maskRelPath}${outTag}`);
          cur = outTag;
          stepIdx++;
          continue;
        }
        // Fallback to delogo if user hasn't scanned the mask yet
      }

      if (mode === 'blur') {
        const bMain = `[${tagPrefix}_zb_m${stepIdx}]`;
        const bSrc = `[${tagPrefix}_zb_s${stepIdx}]`;
        const bPatch = `[${tagPrefix}_zb_p${stepIdx}]`;
        const blurRadius = Math.max(4, Math.min(18, Math.round(Math.min(zw, zh) / 4)));
        stages.push(`${cur}split=2${bMain}${bSrc}`);
        stages.push(`${bSrc}crop=${zw}:${zh}:${zx}:${zy},boxblur=${blurRadius}:3${bPatch}`);
        stages.push(`${bMain}${bPatch}overlay=${zx}:${zy}${outTag}`);
      } else {
        stages.push(`${cur}delogo=x=${zx}:y=${zy}:w=${zw}:h=${zh}${outTag}`);
      }

      cur = outTag;
      stepIdx++;
    }
  }

  return { stages, outputLabel: cur };
}

function startFFmpegProcess(config) {
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    throw new Error('نرم‌افزار FFmpeg در سیستم یافت نشد.');
  }

  cleanPreviewFiles();

  const {
    sourceType = 'srt',
    srtUrl = '',
    resolvedInputUrl = '',
    telewebionChannelName = '',
    telewebionQuality = '720p',
    telewebionResolution = '',
    telewebionSourceWidth = 0,
    telewebionSourceHeight = 0,
    telewebionRemoveLogo = true,
    telewebionLogoRect = null,
    delogoZones = [],
    destinations = [],
    width = 720,
    height = 1280,
    bitrate = 2500,
    fps = 30,
    audioBitrate = 128,
    encoderPreset = 'veryfast',
    lowBandwidthMode = false,
    crf = 26,
    rotation = '0',
    scalingMode = 'crop',
    passthrough = false,
    overlays = [],
    enableOverlay = false,
    overlayPath = '',
    overlayPosition = 'top_right',
    overlayMarginX = 25,
    overlayMarginY = 25,
    overlayScale = 20,
    overlayOpacity = 100,
    overlayRotation = '0',
    instaAntiCropMargin = 15,
    audioGain = '100%',
    autoRecordOnStart = false
  } = config;

  const finalWidth = parseInt(width, 10) || 720;
  const finalHeight = parseInt(height, 10) || 1280;
  const finalFps = parseInt(fps, 10) || 30;
  const finalBitrate = Math.max(250, parseInt(bitrate, 10) || 2500);
  const allowedAudioBitrates = [48, 64, 96, 128, 160];
  const parsedAudioBit = parseInt(audioBitrate, 10) || 128;
  const finalAudioBitrate = allowedAudioBitrates.includes(parsedAudioBit) ? parsedAudioBit : 128;
  const finalAudioChannels = finalAudioBitrate <= 48 ? 1 : 2;
  const allowedPresets = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'];
  const finalPreset = allowedPresets.includes(String(encoderPreset || '').toLowerCase())
    ? String(encoderPreset).toLowerCase()
    : 'fast';
  const finalCrf = Math.max(18, Math.min(34, parseInt(crf, 10) || 26));
  const useSmartVbr = Boolean(lowBandwidthMode);

  const safeWidth = finalWidth % 2 === 0 ? finalWidth : finalWidth + 1;
  const safeHeight = finalHeight % 2 === 0 ? finalHeight : finalHeight + 1;

  function buildVideoCodecArgs(targetBitrate, targetFps) {
    const gop = Math.max(25, targetFps * 2);
    if (useSmartVbr) {
      return [
        '-c:v', 'libx264',
        '-profile:v', 'high',
        '-level', '4.0',
        '-preset', finalPreset,
        '-pix_fmt', 'yuv420p',
        '-r', `${targetFps}`,
        '-crf', `${finalCrf}`,
        '-maxrate', `${targetBitrate}k`,
        '-bufsize', `${Math.round(targetBitrate * 2.5)}k`,
        '-bf', '2',
        '-refs', finalPreset === 'medium' ? '3' : '2',
        '-g', `${gop}`,
        '-keyint_min', `${gop}`,
        '-sc_threshold', '0',
        '-x264-params', `aq-mode=3:aq-strength=0.9:rc-lookahead=30:keyint=${gop}:min-keyint=${gop}:scenecut=0`
      ];
    }

    return [
      '-c:v', 'libx264',
      '-preset', finalPreset,
      '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p',
      '-r', `${targetFps}`,
      '-b:v', `${targetBitrate}k`,
      '-maxrate', `${targetBitrate}k`,
      '-bufsize', `${targetBitrate * 2}k`,
      '-g', `${gop}`
    ];
  }

  // Instagram-specific encoder: Main profile, NO B-frames, strict CFR, tight smooth bitrate, stereo AAC-LC
  function buildInstagramCodecArgs(targetBitrate, targetFps) {
    const igFps = targetFps > 30 ? 30 : targetFps;
    const gop = Math.max(25, igFps * 2);
    const igLevel = safeWidth <= 720 && safeHeight <= 1280 ? '3.1' : '4.0';
    const igBit = Math.max(400, Math.min(2800, targetBitrate));
    const igAudioBit = Math.max(64, Math.min(128, finalAudioBitrate));
    return [
      '-c:v', 'libx264',
      '-profile:v', 'main',
      '-level', igLevel,
      '-preset', finalPreset === 'medium' ? 'fast' : finalPreset,
      '-pix_fmt', 'yuv420p',
      '-fps_mode', 'cfr',
      '-r', `${igFps}`,
      '-b:v', `${igBit}k`,
      '-minrate', `${Math.round(igBit * 0.8)}k`,
      '-maxrate', `${igBit}k`,
      '-bufsize', `${Math.round(igBit * 1.25)}k`,
      '-bf', '0',
      '-g', `${gop}`,
      '-keyint_min', `${gop}`,
      '-sc_threshold', '0',
      '-x264-params', `force-cfr=1:keyint=${gop}:min-keyint=${gop}:scenecut=0:bframes=0`,
      '-af', 'aresample=async=1000:first_pts=0,aformat=channel_layouts=stereo:sample_rates=44100,volume=' + (audioGain === '0%' ? '0.0' : audioGain === '125%' ? '1.25' : audioGain === '150%' ? '1.5' : audioGain === '200%' ? '2.0' : '1.0'),
      '-c:a', 'aac',
      '-b:a', `${igAudioBit}k`,
      '-ar', '44100',
      '-ac', '2'
    ];
  }

  function buildResilientRtmpOutputArgs(url) {
    return [
      '-tcp_nodelay', '1',
      '-rtmp_buffer', '5000',
      '-f', 'fifo',
      '-fifo_format', 'flv',
      '-format_opts', 'flvflags=no_duration_filesize',
      '-queue_size', '2000',
      '-drop_pkts_on_overflow', '1',
      '-attempt_recovery', '1',
      '-recover_any_error', '1',
      '-recovery_wait_time', '3',
      '-restart_with_keyframe', '1',
      '-max_recovery_attempts', '0',
      url
    ];
  }

  const audioCodecArgs = [
    '-c:a', 'aac',
    '-b:a', `${finalAudioBitrate}k`,
    '-ar', '44100',
    '-ac', `${finalAudioChannels}`
  ];

  const teeFifoOptions = useSmartVbr
    ? 'queue_size=10000:drop_pkts_on_overflow=1:attempt_recovery=1:recover_any_error=1:recovery_wait_time=3'
    : 'queue_size=5000:drop_pkts_on_overflow=1:attempt_recovery=1:recover_any_error=1:recovery_wait_time=2';

  let rubikaTarget = null;
  let youtubeTarget = null;
  let instaTarget = null;
  const otherTargets = [];

  if (Array.isArray(destinations) && destinations.length > 0) {
    for (const d of destinations) {
      if (d.enabled && d.streamUrl && d.streamKey) {
        const cleanBaseUrl = d.streamUrl.trim().replace(/\/+$/, '');
        const cleanKey = d.streamKey.trim().replace(/^\/+/, '');
        const targetUrl = `${cleanBaseUrl}/${cleanKey}`;
        const n = (d.name || '').trim().toLowerCase();

        if (d.name === 'روبیکا' || n.includes('rubika') || n.includes('روبیکا')) {
          rubikaTarget = { name: 'روبیکا', url: targetUrl, aspect: 'vertical' };
        } else if (d.name === 'یوتیوب' || n.includes('youtube') || n.includes('yt') || n.includes('یوتیوب')) {
          const rawYtBitrate = parseInt(d.bitrate, 10) || 3500;
          youtubeTarget = {
            name: 'یوتیوب',
            url: targetUrl,
            aspect: d.aspect || 'horizontal',
            width: d.aspect === 'vertical' ? safeWidth : (useSmartVbr && finalBitrate <= 1000 ? 960 : 1280),
            height: d.aspect === 'vertical' ? safeHeight : (useSmartVbr && finalBitrate <= 1000 ? 540 : 720),
            bitrate: useSmartVbr ? Math.min(rawYtBitrate, finalBitrate) : rawYtBitrate,
            fitMode: d.ytFitMode || 'blur'
          };
        } else if (d.name === 'اینستاگرام' || n.includes('insta') || n.includes('اینستاگرام')) {
          instaTarget = {
            name: 'اینستاگرام',
            url: targetUrl,
            antiCrop: d.instaAntiCrop !== false,
            marginPct: Math.max(5, Math.min(35, parseInt(d.instaAntiCropMargin || instaAntiCropMargin, 10) || 15)),
            bitrate: useSmartVbr ? Math.min(2800, Math.max(350, finalBitrate)) : Math.min(2800, Math.max(600, finalBitrate))
          };
        } else {
          otherTargets.push({ name: d.name || 'سفارشی', url: targetUrl });
        }
      }
    }
  }

  if (!rubikaTarget && !youtubeTarget && !instaTarget && otherTargets.length === 0 && config.streamUrl && config.streamKey) {
    const cleanBaseUrl = config.streamUrl.trim().replace(/\/+$/, '');
    const cleanKey = config.streamKey.trim().replace(/^\/+/, '');
    rubikaTarget = { name: 'روبیکا', url: `${cleanBaseUrl}/${cleanKey}`, aspect: 'vertical' };
  }

  if (!rubikaTarget && !youtubeTarget && !instaTarget && otherTargets.length === 0) {
    throw new Error('حداقل یک مقصد فعال برای ارسال استریم (روبیکا، یوتیوب، اینستاگرام) الزامی است.');
  }

  destinationsLiveStatus.rubika = rubikaTarget ? 'connecting' : 'disabled';
  destinationsLiveStatus.youtube = youtubeTarget ? 'connecting' : 'disabled';
  destinationsLiveStatus.instagram = instaTarget ? 'connecting' : 'disabled';
  verticalTeeSlaveMap = [];

  const verticalTeeOutputs = [];

  if (rubikaTarget) {
    verticalTeeSlaveMap.push('rubika');
    verticalTeeOutputs.push(`[f=flv:onfail=ignore:flvflags=no_duration_filesize]${rubikaTarget.url}`);
  }

  for (const t of otherTargets) {
    verticalTeeSlaveMap.push('other');
    verticalTeeOutputs.push(`[f=flv:onfail=ignore:flvflags=no_duration_filesize]${t.url}`);
  }

  // Always route Instagram & YouTube on dedicated resilient fifo outputs (avoids tee escaping bugs on fbcdn.net query strings & isolates disconnects)
  verticalTeeOutputs.push(
    `[f=hls:onfail=ignore:hls_time=2:hls_list_size=10:hls_flags=delete_segments+temp_file:hls_segment_filename=public/preview/stream%03d.ts]public/preview/stream.m3u8`
  );

  if (autoRecordOnStart) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    currentSessionRecordFile = `live_${timestamp}.mp4`;
    currentSessionRecordTempTs = path.join(RECORDINGS_DIR, `.tmp_live_${timestamp}.ts`);
    // Record crash-proof MPEG-TS during live; remux losslessly to faststart MP4 on close
    verticalTeeOutputs.push(
      `[f=mpegts:onfail=ignore]recordings/.tmp_live_${timestamp}.ts`
    );
  } else {
    currentSessionRecordFile = null;
    currentSessionRecordTempTs = null;
  }

  const verticalTeeString = verticalTeeOutputs.join('|');

  const isTelewebion = sourceType === 'telewebion';
  let finalInputUrl = '';
  let inputLabel = '';

  const ffmpegArgs = ['-hide_banner', '-y', '-threads', '0'];

  if (isTelewebion) {
    finalInputUrl = (resolvedInputUrl || '').trim();
    if (!/^https?:\/\//i.test(finalInputUrl)) {
      throw new Error('آدرس جریان زنده تلوبیون نامعتبر است.');
    }
    inputLabel = `تلوبیون (${telewebionChannelName || 'شبکه زنده'}${telewebionResolution ? ' • ' + telewebionResolution : ''})`;
    ffmpegArgs.push(
      '-readrate', '1.0',
      '-readrate_initial_burst', '0.5',
      '-readrate_catchup', '1.05',
      '-user_agent', TELEWEBION_USER_AGENT,
      '-headers', TELEWEBION_FFMPEG_HEADERS,
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '5',
      '-rw_timeout', '15000000',
      '-http_persistent', '0',
      '-live_start_index', '-4',
      '-allowed_extensions', 'ALL',
      '-analyzeduration', '10000000',
      '-probesize', '10000000',
      '-fflags', '+genpts+discardcorrupt',
      '-err_detect', 'ignore_err',
      '-thread_queue_size', '8192',
      '-i', finalInputUrl
    );
  } else {
    let cleanSrtUrl = (srtUrl || '').trim();
    const sep = cleanSrtUrl.includes('?') ? '&' : '?';
    const queryParams = [];
    if (!cleanSrtUrl.includes('rcvbuf=')) queryParams.push('rcvbuf=67108864');
    if (!cleanSrtUrl.includes('latency=')) queryParams.push('latency=2000000');
    if (!cleanSrtUrl.includes('lossmaxttl=')) queryParams.push('lossmaxttl=100');
    if (!cleanSrtUrl.includes('mode=')) queryParams.push('mode=caller');
    if (queryParams.length > 0) cleanSrtUrl += `${sep}${queryParams.join('&')}`;
    finalInputUrl = cleanSrtUrl;
    inputLabel = `SRT (${cleanSrtUrl})`;

    ffmpegArgs.push(
      '-analyzeduration', '10000000',
      '-probesize', '10000000',
      '-fflags', '+genpts+discardcorrupt',
      '-err_detect', 'ignore_err',
      '-thread_queue_size', '8192',
      '-i', finalInputUrl
    );
  }

  const validOverlays = [];
  if (Array.isArray(overlays) && overlays.length > 0) {
    for (const ov of overlays) {
      if (ov && ov.enabled && ov.path) {
        const filename = path.basename(ov.path);
        const fullPath = path.join(UPLOADS_DIR, filename);
        if (fs.existsSync(fullPath)) {
          validOverlays.push({ ...ov, fullPath, filename });
        }
      }
    }
  }

  if (validOverlays.length === 0 && enableOverlay && !passthrough && overlayPath) {
    const filename = path.basename(overlayPath);
    const fullPath = path.join(UPLOADS_DIR, filename);
    if (fs.existsSync(fullPath)) {
      validOverlays.push({
        fullPath,
        filename,
        position: overlayPosition || 'top_right',
        marginX: overlayMarginX || 25,
        marginY: overlayMarginY || 25,
        scale: overlayScale || 20,
        opacity: overlayOpacity || 100,
        rotation: overlayRotation || '0'
      });
    }
  }

  validOverlays.forEach((ov) => {
    ffmpegArgs.push('-thread_queue_size', '1024', '-loop', '1', '-i', ov.fullPath);
  });

  let gainMultiplier = 1.0;
  if (audioGain === '0%') gainMultiplier = 0.0;
  else if (audioGain === '125%') gainMultiplier = 1.25;
  else if (audioGain === '150%') gainMultiplier = 1.5;
  else if (audioGain === '200%') gainMultiplier = 2.0;

  const audioLayout = finalAudioChannels === 1 ? 'mono' : 'stereo';
  const audioFilter = `aresample=async=1000:first_pts=0,aformat=channel_layouts=${audioLayout}:sample_rates=44100,volume=${gainMultiplier}`;

  if (passthrough) {
    ffmpegArgs.push(
      '-c:v', 'copy', '-c:a', 'copy',
      '-flags', '+global_header',
      '-f', 'tee', '-use_fifo', '1',
      '-fifo_options', teeFifoOptions,
      '-map', '0:v', '-map', '0:a?',
      verticalTeeString
    );
    if (instaTarget) {
      ffmpegArgs.push(
        '-map', '0:v', '-map', '0:a?',
        '-c:v', 'copy', '-c:a', 'copy', '-bsf:a', 'aac_adtstoasc',
        ...buildResilientRtmpOutputArgs(instaTarget.url)
      );
    }
    if (youtubeTarget) {
      ffmpegArgs.push(
        '-map', '0:v', '-map', '0:a?',
        '-c:v', 'copy', '-c:a', 'copy', '-bsf:a', 'aac_adtstoasc',
        ...buildResilientRtmpOutputArgs(youtubeTarget.url)
      );
    }
  } else {
    const filterParts = [];

    let currentV = '[0:v]';

    // Smart Telewebion 'TW' watermark + custom TV logo / subtitle / ticker removal zones
    {
      let srcW = parseInt(telewebionSourceWidth, 10) || 0;
      let srcH = parseInt(telewebionSourceHeight, 10) || 0;
      if ((!srcW || !srcH) && telewebionResolution) {
        const resM = String(telewebionResolution).match(/(\d+)\s*x\s*(\d+)/i);
        if (resM) {
          srcW = parseInt(resM[1], 10);
          srcH = parseInt(resM[2], 10);
        }
      }
      const { stages, outputLabel } = buildLogoRemovalStages({
        isTelewebion,
        telewebionRemoveLogo,
        telewebionLogoRect,
        delogoZones,
        srcW,
        srcH,
        inputLabel: currentV,
        tagPrefix: 'lr'
      });
      if (stages.length > 0) {
        filterParts.push(...stages);
        currentV = outputLabel;
      }
    }

    if (rotation === '90' || rotation === '90_cw') {
      filterParts.push(`${currentV}transpose=1[v_rot]`);
      currentV = '[v_rot]';
    } else if (rotation === '270' || rotation === '90_ccw') {
      filterParts.push(`${currentV}transpose=2[v_rot]`);
      currentV = '[v_rot]';
    } else if (rotation === '180') {
      filterParts.push(`${currentV}transpose=2,transpose=2[v_rot]`);
      currentV = '[v_rot]';
    }

    if (scalingMode === 'crop') {
      filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight}:force_original_aspect_ratio=increase,crop=${safeWidth}:${safeHeight},setsar=1[v_base]`);
    } else if (scalingMode === 'fit') {
      filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight}:force_original_aspect_ratio=decrease,pad=${safeWidth}:${safeHeight}:(ow-iw)/2:(oh-ih)/2,setsar=1[v_base]`);
    } else {
      filterParts.push(`${currentV}scale=${safeWidth}:${safeHeight},setsar=1[v_base]`);
    }

    if (validOverlays.length === 0) {
      filterParts.push(`[v_base]null[v_master]`);
    } else {
      let currentBase = '[v_base]';
      validOverlays.forEach((ov, idx) => {
        const inputIdx = idx + 1;
        let curOv = `[${inputIdx}:v]`;

        if (ov.rotation === '90' || ov.rotation === '90_cw') {
          filterParts.push(`${curOv}transpose=1[ov_rot_${idx}]`);
          curOv = `[ov_rot_${idx}]`;
        } else if (ov.rotation === '270' || ov.rotation === '90_ccw') {
          filterParts.push(`${curOv}transpose=2[ov_rot_${idx}]`);
          curOv = `[ov_rot_${idx}]`;
        } else if (ov.rotation === '180') {
          filterParts.push(`${curOv}transpose=2,transpose=2[ov_rot_${idx}]`);
          curOv = `[ov_rot_${idx}]`;
        }

        const alphaVal = Math.max(0.1, Math.min(1.0, (parseInt(ov.opacity, 10) || 100) / 100)).toFixed(2);
        const mX = Math.max(0, Math.min(safeWidth, parseInt(ov.marginX, 10) || 25));
        const mY = Math.max(0, Math.min(safeHeight, parseInt(ov.marginY, 10) || 25));

        let posExpr = `W-w-${mX}:${mY}`;
        if (ov.position === 'top_left') posExpr = `${mX}:${mY}`;
        else if (ov.position === 'bottom_right') posExpr = `W-w-${mX}:H-h-${mY}`;
        else if (ov.position === 'bottom_left') posExpr = `${mX}:H-h-${mY}`;
        else if (ov.position === 'center') posExpr = `(W-w)/2:(H-h)/2`;
        else if (ov.position === 'full_frame') posExpr = `0:0`;
        else if (ov.position === 'custom') {
          const xRatio = (Math.max(0, Math.min(100, parseFloat(ov.xPct ?? 50))) / 100).toFixed(4);
          const yRatio = (Math.max(0, Math.min(100, parseFloat(ov.yPct ?? 50))) / 100).toFixed(4);
          posExpr = `W*${xRatio}-w/2:H*${yRatio}-h/2`;
        }

        const scalePct = Math.max(5, Math.min(100, parseInt(ov.scale, 10) || 20));
        let targetW = Math.round(safeWidth * (scalePct / 100));
        if (targetW % 2 !== 0) targetW += 1;

        if (ov.position === 'full_frame') {
          filterParts.push(`${curOv}scale=${safeWidth}:${safeHeight},format=rgba,colorchannelmixer=aa=${alphaVal}[ov_f_${idx}]`);
          posExpr = '0:0';
        } else {
          filterParts.push(`${curOv}scale=${targetW}:-2,format=rgba,colorchannelmixer=aa=${alphaVal}[ov_f_${idx}]`);
        }

        const nextBase = idx === validOverlays.length - 1 ? '[v_master]' : `[v_comp_${idx}]`;
        filterParts.push(`${currentBase}[ov_f_${idx}]overlay=${posExpr}:shortest=1${nextBase}`);
        currentBase = nextBase;
      });
    }

    const needInstaBranch = Boolean(instaTarget);
    const needYtBranch = Boolean(youtubeTarget && youtubeTarget.aspect === 'horizontal');

    let splitCount = 1;
    if (needInstaBranch) splitCount++;
    if (needYtBranch) splitCount++;

    if (splitCount === 3) {
      filterParts.push(`[v_master]split=3[v_rubika][v_for_insta][v_for_yt]`);
    } else if (splitCount === 2) {
      if (needInstaBranch) {
        filterParts.push(`[v_master]split=2[v_rubika][v_for_insta]`);
      } else {
        filterParts.push(`[v_master]split=2[v_rubika][v_for_yt]`);
      }
    } else {
      filterParts.push(`[v_master]null[v_rubika]`);
    }

    if (needInstaBranch) {
      if (instaTarget.antiCrop) {
        const marginPct = instaTarget.marginPct || 15;
        const scaleFactor = (100 - marginPct) / 100;
        let innerW = Math.round(safeWidth * scaleFactor);
        let innerH = Math.round(safeHeight * scaleFactor);
        if (innerW % 2 !== 0) innerW -= 1;
        if (innerH % 2 !== 0) innerH -= 1;

        // Fast low-res blur (identical look, ~15x less CPU than full-res boxblur=25:5)
        const blurW = Math.max(64, Math.round(safeWidth / 4 / 2) * 2);
        const blurH = Math.max(64, Math.round(safeHeight / 4 / 2) * 2);

        filterParts.push(`[v_for_insta]split=2[insta_bg][insta_fg]`);
        filterParts.push(`[insta_bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=8:2,scale=${safeWidth}:${safeHeight}[insta_bg_blur]`);
        filterParts.push(`[insta_fg]scale=${innerW}:${innerH}[insta_fg_scaled]`);
        filterParts.push(`[insta_bg_blur][insta_fg_scaled]overlay=(W-w)/2:(H-h)/2,setsar=1[v_insta]`);
      } else {
        filterParts.push(`[v_for_insta]null[v_insta]`);
      }
    }

    if (needYtBranch) {
      const ytW = youtubeTarget.width || 1280;
      const ytH = youtubeTarget.height || 720;
      const ytFit = youtubeTarget.fitMode || 'blur';

      if (ytFit === 'blur') {
        const blurW = Math.max(64, Math.round(ytW / 4 / 2) * 2);
        const blurH = Math.max(64, Math.round(ytH / 4 / 2) * 2);
        filterParts.push(`[v_for_yt]split=2[yt_bg][yt_fg]`);
        filterParts.push(`[yt_bg]scale=${blurW}:${blurH}:force_original_aspect_ratio=increase,crop=${blurW}:${blurH},boxblur=8:2,scale=${ytW}:${ytH}[bg_blurred]`);
        filterParts.push(`[yt_fg]scale=-2:${ytH}[fg_scaled]`);
        filterParts.push(`[bg_blurred][fg_scaled]overlay=(W-w)/2:0,setsar=1[v_yt]`);
      } else if (ytFit === 'fit') {
        filterParts.push(`[v_for_yt]scale=${ytW}:${ytH}:force_original_aspect_ratio=decrease,pad=${ytW}:${ytH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v_yt]`);
      } else {
        filterParts.push(`[v_for_yt]scale=${ytW}:${ytH}:force_original_aspect_ratio=increase,crop=${ytW}:${ytH},setsar=1[v_yt]`);
      }
    }

    ffmpegArgs.push('-filter_complex', filterParts.join(';'));

    ffmpegArgs.push(
      '-map', '[v_rubika]', '-map', '0:a?',
      ...buildVideoCodecArgs(finalBitrate, finalFps),
      '-af', audioFilter,
      ...audioCodecArgs,
      '-flags', '+global_header',
      '-f', 'tee', '-use_fifo', '1',
      '-fifo_options', teeFifoOptions,
      verticalTeeString
    );

    if (needInstaBranch) {
      const instaBit = instaTarget.bitrate || finalBitrate;
      ffmpegArgs.push(
        '-map', '[v_insta]', '-map', '0:a?',
        ...buildInstagramCodecArgs(instaBit, finalFps),
        ...buildResilientRtmpOutputArgs(instaTarget.url)
      );
    }

    if (needYtBranch) {
      const ytBitrate = youtubeTarget.bitrate || finalBitrate;
      ffmpegArgs.push(
        '-map', '[v_yt]', '-map', '0:a?',
        ...buildVideoCodecArgs(ytBitrate, finalFps),
        '-af', audioFilter,
        ...audioCodecArgs,
        ...buildResilientRtmpOutputArgs(youtubeTarget.url)
      );
    }
  }

  appendRawDivider();
  appendLog(`[سیستم] آغاز پردازش جدید FFmpeg:`);
  appendLog(`[سیستم] ورودی فعال: ${inputLabel}`);
  if (isTelewebion) {
    appendLog(`[سیستم] لینک لبه HLS تلوبیون: ${finalInputUrl}`);
    if (telewebionRemoveLogo && !passthrough) {
      appendLog(`[سیستم] حذف دقیق لوگوی تلوبیون (removelogo mask) فعال است.`);
    }
  }
  const activeNames = [];
  if (rubikaTarget) activeNames.push('روبیکا (تمام‌کادر بدون برش)');
  if (instaTarget) activeNames.push(`اینستاگرام (حاشیه امن بلور ${instaTarget.marginPct}٪)`);
  if (youtubeTarget) activeNames.push(`یوتیوب (${youtubeTarget.aspect === 'horizontal' ? 'افقی ۱۶:۹' : 'عمودی'})`);
  appendLog(`[سیستم] مقصدهای فعال: ${activeNames.join('، ')}`);

  if (autoRecordOnStart && currentSessionRecordFile) {
    appendLog(`[سیستم] ضبط خودکار فعال است: ${currentSessionRecordFile}`);
  } else {
    appendLog(`[سیستم] ضبط خودکار غیرفعال است (ضبط تنها با کلیک کاربر آغاز می‌شود).`);
  }

  if (!passthrough) {
    const modeTag = useSmartVbr ? `کم‌حجم هوشمند (CRF ${finalCrf} • max ${finalBitrate}k • ${finalPreset})` : `نرخ ثابت (CBR ${finalBitrate}k • ${finalPreset})`;
    appendLog(`[سیستم] مشخصات ویدیو: ${safeWidth}x${safeHeight} (${finalFps} FPS) | ${modeTag} | صدا: ${finalAudioBitrate}k ${audioLayout} | چرخش: ${rotation}°`);
    if (validOverlays.length > 0) {
      appendLog(`[سیستم] لایه‌های تصویری فعال: ${validOverlays.length} لایه (${validOverlays.map((o) => o.filename).join(', ')})`);
    }
  }

  const proc = spawn(ffmpegBin, ffmpegArgs, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  ffmpegProcess = proc;

  startTime = Date.now();
  streamState = 'connecting';
  statusText = isTelewebion
    ? `در حال اتصال به پخش زنده تلوبیون (${telewebionChannelName || telewebionQuality}) و ارسال به مقصدها...`
    : 'در حال برقراری اتصال SRT و ارسال به مقصدهای لایو...';

  proc.stdout.on('data', (data) => {
    data.toString('utf8').split(/\r?\n/).forEach((line) => appendLog(line));
  });

  proc.stderr.on('data', (data) => {
    if (ffmpegProcess !== proc) return;
    const text = data.toString('utf8');
    parseFFmpegStderr(text);
    text.split(/\r?\n/).forEach((line) => appendLog(line));
  });

  proc.on('error', (err) => {
    if (ffmpegProcess !== proc) return;
    appendLog(`[خطای FFmpeg]: ${err.message}`);
    streamState = 'error';
    statusText = `خطا در اجرای FFmpeg: ${err.message}`;
    destinationsLiveStatus.rubika = 'error';
    destinationsLiveStatus.youtube = 'error';
    destinationsLiveStatus.instagram = 'error';
    ffmpegProcess = null;
  });

  proc.on('close', (code) => {
    appendLog(`[سیستم] فرآیند FFmpeg متوقف شد (کد: ${code})`);

    // Finalize auto-record TS -> faststart MP4 even after unexpected disconnects
    if (currentSessionRecordTempTs && currentSessionRecordFile) {
      const tsFile = currentSessionRecordTempTs;
      const mp4File = path.join(RECORDINGS_DIR, currentSessionRecordFile);
      currentSessionRecordTempTs = null;
      finalizeTsToMp4(tsFile, mp4File).catch(() => {});
    }

    // Ignore stale close events from a replaced process (e.g., deliberate restart)
    if (ffmpegProcess !== proc) {
      return;
    }

    const wasManual = isStoppingManually;
    ffmpegProcess = null;
    startTime = null;
    destinationsLiveStatus.rubika = 'disabled';
    destinationsLiveStatus.youtube = 'disabled';
    destinationsLiveStatus.instagram = 'disabled';

    if (wasManual) {
      streamState = 'idle';
      statusText = 'استریم توسط کاربر متوقف شد.';
      cleanPreviewFiles();
    } else if (code === 0) {
      streamState = 'idle';
      statusText = 'پایان استریم.';
      cleanPreviewFiles();
    } else {
      streamState = 'error';
      statusText = `استریم قطع شد (کد: ${code}).`;

      if (config.autoReconnect !== false && !isStoppingManually) {
        appendLog(`[سیستم] تلاش برای اتصال مجدد خودکار طی ۳ ثانیه آینده...`);
        streamState = 'connecting';
        statusText = 'در حال تلاش مجدد خودکار طی ۳ ثانیه...';

        if (autoReconnectTimer) clearTimeout(autoReconnectTimer);
        autoReconnectTimer = setTimeout(async () => {
          autoReconnectTimer = null;
          if (isStoppingManually || ffmpegProcess || isStarting) return;

          appendLog(`[سیستم] راه‌اندازی مجدد خودکار استریم...`);
          try {
            let reconnectConfig = { ...config };
            if (reconnectConfig.sourceType === 'telewebion' && reconnectConfig.telewebionInput) {
              appendLog(`[سیستم] در حال دریافت مجدد آدرس فعال از تلوبیون...`);
              const resolved = await resolveTelewebionStream(
                reconnectConfig.telewebionInput,
                reconnectConfig.telewebionQuality || '720p'
              );
              if (isStoppingManually || ffmpegProcess || isStarting) return;
              if (!resolved.ok) {
                throw new Error(resolved.message);
              }
              reconnectConfig = {
                ...reconnectConfig,
                resolvedInputUrl: resolved.selectedVariant.url,
                telewebionChannelName: resolved.channelName,
                telewebionResolution: resolved.selectedVariant.resolution || resolved.selectedVariant.label || resolved.selectedVariant.key,
                telewebionSourceWidth: resolved.selectedVariant.width || 0,
                telewebionSourceHeight: resolved.selectedVariant.height || 0
              };
              activeConfig = reconnectConfig;
            }
            if (!isStoppingManually && !ffmpegProcess && !isStarting) {
              startFFmpegProcess(reconnectConfig);
            }
          } catch (err) {
            if (!isStoppingManually) {
              streamState = 'error';
              statusText = `خطا در اتصال مجدد خودکار: ${err.message}`;
              appendLog(`[خطا] اتصال مجدد ناموفق: ${err.message}`);
            }
          }
        }, 3000);
      } else {
        cleanPreviewFiles();
      }
    }
  });

  return true;
}

async function prepareInputConfig(config) {
  const sourceType = config.sourceType === 'telewebion' ? 'telewebion' : 'srt';
  if (sourceType === 'telewebion') {
    const rawInput = config.telewebionInput || config.telewebionUrl || '';
    const quality = config.telewebionQuality || '720p';
    const resolved = await resolveTelewebionStream(rawInput, quality);
    if (!resolved.ok) {
      return { ok: false, status: resolved.status || 400, message: resolved.message };
    }
    return {
      ok: true,
      config: {
        ...config,
        sourceType: 'telewebion',
        telewebionInput: rawInput,
        telewebionQuality: quality,
        resolvedInputUrl: resolved.selectedVariant.url,
        telewebionChannelName: resolved.channelName,
        telewebionResolution: resolved.selectedVariant.resolution || resolved.selectedVariant.label || resolved.selectedVariant.key,
        telewebionSourceWidth: resolved.selectedVariant.width || 0,
        telewebionSourceHeight: resolved.selectedVariant.height || 0,
        telewebionRemoveLogo: config.telewebionRemoveLogo !== false,
        telewebionLogoRect: config.telewebionLogoRect || null
      }
    };
  }

  const { srtUrl } = config;
  if (!srtUrl || typeof srtUrl !== 'string' || !srtUrl.trim().toLowerCase().startsWith('srt://')) {
    return { ok: false, status: 400, message: 'آدرس ورودی SRT معتبر الزامی است (srt://).' };
  }
  return {
    ok: true,
    config: {
      ...config,
      sourceType: 'srt'
    }
  };
}

async function startStream(config) {
  if (ffmpegProcess || isStarting) {
    return { ok: false, status: 400, message: 'یک استریم در حال حاضر فعال یا در حال اتصال است. ابتدا آن را متوقف کنید.' };
  }

  // Hand off cleanly if preview-only FFmpeg is currently writing to public/preview/stream.m3u8
  if (previewProcess) {
    stopTelewebionPreview();
    await new Promise((r) => setTimeout(r, 250));
  }

  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }

  isStoppingManually = false;
  isStarting = true;

  try {
    if (config.sourceType === 'telewebion') {
      streamState = 'connecting';
      statusText = 'در حال دریافت لینک پخش زنده از سرور تلوبیون...';
    }

    const prepared = await prepareInputConfig(config);
    if (!prepared.ok) {
      streamState = 'idle';
      statusText = prepared.message;
      return prepared;
    }

    if (isStoppingManually) {
      streamState = 'idle';
      statusText = 'استریم توسط کاربر متوقف شد.';
      return { ok: false, status: 409, message: 'شروع استریم توسط کاربر لغو شد.' };
    }

    activeConfig = prepared.config;
    currentStats = {
      frame: 0,
      fps: 0,
      q: 0,
      size: '0kB',
      time: '00:00:00',
      bitrate: `${activeConfig.bitrate || 2500}kbits/s`,
      speed: '0x',
      drop: 0
    };

    startFFmpegProcess(activeConfig);
    return {
      ok: true,
      message:
        activeConfig.sourceType === 'telewebion'
          ? `ارسال پخش زنده تلوبیون (${activeConfig.telewebionChannelName}) آغاز شد.`
          : 'ارسال استریم آغاز شد.'
    };
  } catch (err) {
    streamState = 'error';
    statusText = `خطا: ${err.message}`;
    return { ok: false, status: 500, message: err.message };
  } finally {
    isStarting = false;
  }
}

async function restartStreamDeliberately(partialConfig = {}) {
  if (!activeConfig && !partialConfig.sourceType) {
    return { ok: false, status: 400, message: 'استریم فعالی وجود ندارد.' };
  }

  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }

  const mergedConfig = { ...(activeConfig || {}), ...partialConfig };
  appendLog('[سیستم] درخواست بازنشانی استریم با تنظیمات جدید توسط کاربر صادر شد.');

  const prepared = await prepareInputConfig(mergedConfig);
  if (!prepared.ok) {
    return prepared;
  }

  activeConfig = prepared.config;
  const oldProc = ffmpegProcess;
  ffmpegProcess = null;
  isStoppingManually = false;

  if (oldProc) {
    try {
      if (process.platform === 'win32') {
        try { oldProc.stdin.write('q'); } catch (_) {}
        exec(`taskkill /pid ${oldProc.pid} /T /F`, () => {});
      } else {
        oldProc.kill('SIGKILL');
      }
    } catch (_) {}
  }

  setTimeout(() => {
    if (isStoppingManually) return;
    try {
      startFFmpegProcess(activeConfig);
      appendLog(`[سیستم] استریم با تنظیمات جدید بازنشانی شد.`);
    } catch (err) {
      streamState = 'error';
      statusText = `خطا در به‌روزرسانی استریم: ${err.message}`;
      appendLog(`[خطا] خطا در به‌روزرسانی استریم: ${err.message}`);
    }
  }, 350);

  return { ok: true, message: 'فرآیند بازنشانی استریم با موفقیت آغاز شد.' };
}

function stopStream() {
  isStoppingManually = true;
  isStarting = false;

  if (autoReconnectTimer) {
    clearTimeout(autoReconnectTimer);
    autoReconnectTimer = null;
  }

  if (isManualRecordingActive) {
    // Gracefully finalize manual recording instead of killing mid-write
    stopManualRecording().catch(() => {});
  }

  if (!ffmpegProcess) {
    streamState = 'idle';
    statusText = 'استریم غیرفعال است.';
    cleanPreviewFiles();
    return { ok: true, message: 'استریم فعالی وجود نداشت.' };
  }

  streamState = 'stopping';
  statusText = 'در حال توقف...';
  appendLog('[سیستم] درخواست توقف لایو صادر شد.');

  const proc = ffmpegProcess;
  const pid = proc.pid;

  try {
    if (process.platform === 'win32') {
      try {
        proc.stdin.write('q');
        proc.stdin.end();
      } catch (_) {}
      setTimeout(() => {
        if (ffmpegProcess && ffmpegProcess.pid === pid) {
          try { exec(`taskkill /pid ${pid} /T /F`, () => {}); } catch (_) {}
        }
      }, 4500);
    } else {
      proc.kill('SIGINT');
      setTimeout(() => {
        if (ffmpegProcess && ffmpegProcess.pid === pid) {
          try { proc.kill('SIGKILL'); } catch (_) {}
        }
      }, 4500);
    }

    return { ok: true, message: 'دستور توقف ارسال شد.' };
  } catch (err) {
    return { ok: false, status: 500, message: `خطا در توقف: ${err.message}` };
  }
}

function startManualRecording() {
  if (isManualRecordingActive || isFinalizingManualRecord) {
    return { ok: false, status: 400, message: 'ضبط دستی در حال حاضر فعال یا در حال ذخیره‌سازی است.' };
  }
  if (!ffmpegProcess) {
    return { ok: false, status: 400, message: 'استریم لایو فعال نیست.' };
  }

  const hlsManifest = path.join(PREVIEW_DIR, 'stream.m3u8');
  if (!fs.existsSync(hlsManifest)) {
    return { ok: false, status: 400, message: 'فید پیش‌نمایش هنوز برای ضبط آماده نشده است. چند ثانیه دیگر تلاش کنید.' };
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `record_${timestamp}.mp4`;
  const tempTsPath = path.join(RECORDINGS_DIR, `.tmp_record_${timestamp}.ts`);

  try {
    manualRecordFd = fs.openSync(tempTsPath, 'w');
    manualRecordSegments = new Set();
    manualRecordLastSeq = -1;
    manualRecordSegmentCount = 0;
    isManualRecordingActive = true;
    manualRecordStartTime = Date.now();
    currentManualRecordFile = filename;
    currentManualRecordTempTs = tempTsPath;

    // Immediately grab the latest live segment, then poll every 400ms
    collectNewHlsSegments({ startFromLatest: true });
    manualRecordTimer = setInterval(() => {
      collectNewHlsSegments({ startFromLatest: false });
    }, 400);

    appendLog(`[سیستم] ضبط دستی آغاز شد (جمع‌آوری مستقیم سگمنت‌های TS → MP4): ${filename}`);
    return { ok: true, message: 'فرآیند ضبط با موفقیت آغاز شد.', filename };
  } catch (err) {
    if (manualRecordFd !== null) {
      try { fs.closeSync(manualRecordFd); } catch (_) {}
      manualRecordFd = null;
    }
    isManualRecordingActive = false;
    manualRecordStartTime = null;
    currentManualRecordTempTs = null;
    return { ok: false, status: 500, message: `خطا در شروع ضبط: ${err.message}` };
  }
}

async function stopManualRecording() {
  if (!isManualRecordingActive || !currentManualRecordFile) {
    return { ok: false, status: 400, message: 'هیچ ضبط فعالی وجود ندارد.' };
  }

  // Final sweep to capture any segment written right before stopping
  collectNewHlsSegments({ startFromLatest: false });

  if (manualRecordTimer) {
    clearInterval(manualRecordTimer);
    manualRecordTimer = null;
  }

  const savedFile = currentManualRecordFile;
  const tempTsPath = currentManualRecordTempTs;
  const finalMp4Path = path.join(RECORDINGS_DIR, savedFile);
  const segCount = manualRecordSegmentCount;

  isManualRecordingActive = false;
  isFinalizingManualRecord = true;
  manualRecordStartTime = null;
  currentManualRecordTempTs = null;

  if (manualRecordFd !== null) {
    try { fs.closeSync(manualRecordFd); } catch (_) {}
    manualRecordFd = null;
  }

  try {
    if (tempTsPath && fs.existsSync(tempTsPath)) {
      const remuxRes = await finalizeTsToMp4(tempTsPath, finalMp4Path);
      if (!remuxRes.ok) {
        return {
          ok: false,
          status: 500,
          message:
            remuxRes.reason === 'empty'
              ? 'مدت یا حجم ضبط بسیار کوتاه بود و فایلی ذخیره نشد.'
              : 'خطا در نهایی‌سازی فایل MP4 (نسخه خام TS حفظ شده است).'
        };
      }
    }

    appendLog(`[سیستم] ضبط دستی نهایی شد (${segCount} سگمنت): ${savedFile}`);
    return { ok: true, message: 'ضبط با موفقیت متوقف و آماده پخش شد.', filename: savedFile };
  } finally {
    isFinalizingManualRecord = false;
    manualRecordSegments.clear();
  }
}

async function switchScene(sceneName, config = null) {
  currentSceneName = sceneName;
  appendLog(`[سیستم] سوییچ به سکانس: ${sceneName}`);

  if (ffmpegProcess && config && typeof config === 'object') {
    const res = await restartStreamDeliberately(config);
    return {
      currentScene: currentSceneName,
      appliedLive: Boolean(res && res.ok),
      message: res && res.ok ? `سکانس «${sceneName}» روی پخش زنده اعمال شد.` : (res && res.message) || ''
    };
  }

  return {
    currentScene: currentSceneName,
    appliedLive: false,
    message: `سکانس فعال به «${sceneName}» تغییر یافت.`
  };
}

function updateActiveOverlays(overlays) {
  if (activeConfig && overlays) {
    activeConfig.overlays = overlays;
  }
  appendLog(`[سیستم] تنظیمات لایه‌های گرافیکی به‌روزرسانی شد.`);
}

function getStatusSnapshot() {
  const detectedFFmpeg = findFFmpegPath();
  const uptime = ffmpegProcess && startTime ? Math.floor((Date.now() - startTime) / 1000) : 0;
  const previewActive = fs.existsSync(path.join(PREVIEW_DIR, 'stream.m3u8'));
  const manualRecordUptime =
    isManualRecordingActive && manualRecordStartTime
      ? Math.floor((Date.now() - manualRecordStartTime) / 1000)
      : 0;

  return {
    running: ffmpegProcess !== null,
    state: streamState,
    statusText,
    uptime,
    stats: currentStats,
    logs: getRecentLogs(50),
    ffmpegInstalled: Boolean(detectedFFmpeg),
    ffmpegPath: detectedFFmpeg || null,
    previewActive,
    destinationsStatus: destinationsLiveStatus,
    currentScene: currentSceneName,
    isManualRecording: isManualRecordingActive,
    manualRecordUptime,
    manualRecordFile: currentManualRecordFile,
    masterRecordFile: currentSessionRecordFile,
    activeConfig: activeConfig
      ? {
          sourceType: activeConfig.sourceType || 'srt',
          srtUrl: activeConfig.srtUrl,
          telewebionInput: activeConfig.telewebionInput || '',
          telewebionQuality: activeConfig.telewebionQuality || '720p',
          telewebionChannelName: activeConfig.telewebionChannelName || '',
          telewebionResolution: activeConfig.telewebionResolution || '',
          telewebionRemoveLogo: activeConfig.telewebionRemoveLogo !== false,
          width: activeConfig.width,
          height: activeConfig.height,
          bitrate: activeConfig.bitrate,
          fps: activeConfig.fps,
          rotation: activeConfig.rotation,
          scalingMode: activeConfig.scalingMode,
          passthrough: activeConfig.passthrough,
          instaAntiCrop: activeConfig.instaAntiCrop,
          instaAntiCropMargin: activeConfig.instaAntiCropMargin,
          autoRecordOnStart: activeConfig.autoRecordOnStart,
          autoReconnect: activeConfig.autoReconnect
        }
      : null
  };
}

function stopTelewebionPreview() {
  isStartingPreview = false;
  if (!previewProcess) return { ok: true, message: 'پیش‌نمایش فعالی وجود نداشت.' };

  const proc = previewProcess;
  const pid = proc.pid;
  previewProcess = null;
  try {
    if (process.platform === 'win32') {
      try { proc.stdin.write('q'); proc.stdin.end(); } catch (_) {}
      try { execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' }); } catch (_) {}
    } else {
      proc.kill('SIGKILL');
    }
  } catch (_) {}
  if (!ffmpegProcess) {
    cleanPreviewFiles();
  }
  appendLog('[سیستم] پیش‌نمایش نهایی تلوبیون متوقف شد.');
  return { ok: true, message: 'پیش‌نمایش متوقف شد.' };
}

async function startTelewebionPreview(config = {}) {
  if (ffmpegProcess) {
    return { ok: false, status: 400, message: 'استریم لایو در حال پخش است؛ خروجی نهایی هم‌اکنون در مانیتور نمایش داده می‌شود.' };
  }
  if (isStartingPreview) {
    return { ok: false, status: 409, message: 'پیش‌نمایش در حال راه‌اندازی است.' };
  }

  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    return { ok: false, status: 500, message: 'نرم‌افزار FFmpeg در سیستم یافت نشد.' };
  }

  stopTelewebionPreview();
  isStartingPreview = true;
  try {
    const rawInput = config.input || config.telewebionInput || '';
    const quality = config.quality || config.telewebionQuality || '720p';
    const removeLogo = config.removeLogo !== false && config.telewebionRemoveLogo !== false;

    const resolved = await resolveTelewebionStream(rawInput, quality);
    if (!resolved.ok) {
      return { ok: false, status: resolved.status || 400, message: resolved.message };
    }
    if (!isStartingPreview || ffmpegProcess) {
      return { ok: false, status: 409, message: 'پیش‌نمایش لغو شد.' };
    }

    cleanPreviewFiles();

    const srcW = resolved.selectedVariant.width || 0;
    const srcH = resolved.selectedVariant.height || 0;
    const delogoZones = Array.isArray(config.delogoZones) ? config.delogoZones : [];
    const { stages, outputLabel } = buildLogoRemovalStages({
      isTelewebion: true,
      telewebionRemoveLogo: removeLogo,
      telewebionLogoRect: config.logoRect || null,
      delogoZones,
      srcW,
      srcH,
      inputLabel: '[0:v]',
      tagPrefix: 'pv'
    });

    const filterComplexParts = [...stages, `${outputLabel}setsar=1[pv_out]`];

    const args = [
      '-hide_banner', '-y', '-loglevel', 'error',
      '-readrate', '1.0', '-readrate_initial_burst', '1.0', '-readrate_catchup', '1.05',
      '-user_agent', TELEWEBION_USER_AGENT,
      '-headers', TELEWEBION_FFMPEG_HEADERS,
      '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5',
      '-rw_timeout', '15000000', '-http_persistent', '0',
      '-live_start_index', '-3',
      '-allowed_extensions', 'ALL',
      '-fflags', '+genpts+discardcorrupt', '-err_detect', 'ignore_err',
      '-i', resolved.selectedVariant.url,
      '-filter_complex', filterComplexParts.join(';'),
      '-map', '[pv_out]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
      '-r', '25', '-crf', '24', '-maxrate', '2000k', '-bufsize', '4000k', '-g', '25',
      '-c:a', 'aac', '-b:a', '96k', '-ar', '44100', '-ac', '2',
      '-f', 'hls',
      '-hls_time', '1',
      '-hls_list_size', '6',
      '-hls_flags', 'delete_segments+temp_file',
      '-hls_segment_filename', 'public/preview/stream%03d.ts',
      'public/preview/stream.m3u8'
    ];

    const proc = spawn(ffmpegBin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    previewProcess = proc;

    proc.stderr.on('data', (d) => {
      if (previewProcess !== proc) return;
      const txt = d.toString('utf8').trim();
      if (txt) appendLog(`[پیش‌نمایش تلوبیون] ${txt}`);
    });

    proc.on('close', () => {
      if (previewProcess === proc) {
        previewProcess = null;
      }
    });

    appendLog(`[سیستم] پیش‌نمایش نهایی تلوبیون آغاز شد: ${resolved.channelName} (${resolved.selectedVariant.key})${removeLogo ? ' + removelogo' : ''}`);

    // Wait up to 9s for the first stream.m3u8 manifest to be written so HLS.js starts instantaneously
    const manifestPath = path.join(PREVIEW_DIR, 'stream.m3u8');
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline && previewProcess === proc) {
      if (fs.existsSync(manifestPath)) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    if (previewProcess !== proc) {
      return { ok: false, status: 500, message: 'پیش‌نمایش تلوبیون متوقف شد.' };
    }

    return {
      ok: true,
      previewUrl: '/preview/stream.m3u8',
      channelName: resolved.channelName,
      quality: resolved.selectedVariant.key,
      resolution: resolved.selectedVariant.resolution || resolved.selectedVariant.key,
      removeLogo
    };
  } catch (err) {
    return { ok: false, status: 500, message: `خطا در شروع پیش‌نمایش: ${err.message}` };
  } finally {
    isStartingPreview = false;
  }
}

function cleanupOnExit() {
  if (autoReconnectTimer) clearTimeout(autoReconnectTimer);
  if (previewProcess) {
    try { execSync(`taskkill /pid ${previewProcess.pid} /T /F`, { stdio: 'ignore' }); } catch (_) {}
    previewProcess = null;
  }
  if (manualRecordTimer) {
    clearInterval(manualRecordTimer);
    manualRecordTimer = null;
  }
  if (manualRecordFd !== null) {
    try { fs.closeSync(manualRecordFd); } catch (_) {}
    manualRecordFd = null;
  }
  if (ffmpegProcess) {
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /pid ${ffmpegProcess.pid} /T /F`, { stdio: 'ignore' });
      } else {
        ffmpegProcess.kill('SIGKILL');
      }
    } catch (_) {}
  }
  cleanPreviewFiles();
}

async function buildCustomZoneMask({
  zoneId,
  input,
  quality = '720p',
  xPct = 2,
  yPct = 3,
  wPct = 12,
  hPct = 12,
  threshold = 185
} = {}) {
  const safeId = String(zoneId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) {
    return { ok: false, status: 400, message: 'شناسه ناحیه نامعتبر است.' };
  }

  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) {
    return { ok: false, status: 500, message: 'نرم‌افزار FFmpeg در سیستم یافت نشد.' };
  }

  const resolved = await resolveTelewebionStream(input, quality);
  if (!resolved.ok) {
    return { ok: false, status: resolved.status || 400, message: resolved.message };
  }

  const srcW = resolved.selectedVariant.width || 0;
  const srcH = resolved.selectedVariant.height || 0;
  if (srcW < 64 || srcH < 64) {
    return { ok: false, status: 400, message: 'ابعاد ویدیو برای ساخت ماسک نامشخص است.' };
  }

  const customMaskDir = path.join(__dirname, '..', 'assets', 'custom_masks');
  if (!fs.existsSync(customMaskDir)) {
    fs.mkdirSync(customMaskDir, { recursive: true });
  }

  const xp = Math.max(0.002, Math.min(0.95, (parseFloat(xPct) || 0) / 100));
  const yp = Math.max(0.002, Math.min(0.95, (parseFloat(yPct) || 0) / 100));
  const wp = Math.max(0.02, Math.min(0.99, (parseFloat(wPct) || 0) / 100));
  const hp = Math.max(0.02, Math.min(0.6, (parseFloat(hPct) || 0) / 100));
  const thresh = Math.max(60, Math.min(245, parseInt(threshold, 10) || 185));

  const x1 = Math.max(1, Math.round(srcW * xp));
  const y1 = Math.max(1, Math.round(srcH * yp));
  const x2 = Math.min(srcW - 2, Math.round(srcW * (xp + wp)));
  const y2 = Math.min(srcH - 2, Math.round(srcH * (yp + hp)));

  const maskFileName = `zone_${safeId}_${srcW}x${srcH}.png`;
  const maskAbsPath = path.join(customMaskDir, maskFileName);

  // Extract a live frame, keep ONLY bright logo pixels inside the zone box, dilate 1px for crisp anti-aliased edge coverage
  const filterExpr = `format=gray,geq=lum='if(between(X,${x1},${x2})*between(Y,${y1},${y2})*gt(lum(X,Y),${thresh}),255,0)',dilation`;
  const args = [
    '-hide_banner', '-y', '-loglevel', 'error',
    '-user_agent', TELEWEBION_USER_AGENT,
    '-headers', TELEWEBION_FFMPEG_HEADERS,
    '-live_start_index', '-1',
    '-i', resolved.selectedVariant.url,
    '-vf', filterExpr,
    '-frames:v', '1',
    maskAbsPath
  ];

  const code = await new Promise((resolve) => {
    const p = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    let errBuf = '';
    p.stderr.on('data', (d) => { errBuf += d.toString('utf8'); });
    const timer = setTimeout(() => {
      try { p.kill('SIGKILL'); } catch (_) {}
      resolve({ exit: -1, err: 'timeout' });
    }, 15000);
    p.on('close', (c) => {
      clearTimeout(timer);
      resolve({ exit: c, err: errBuf.trim() });
    });
  });

  if (code.exit !== 0 || !fs.existsSync(maskAbsPath)) {
    return {
      ok: false,
      status: 500,
      message: `خطا در اسکن ماسک لوگو${code.err ? ': ' + code.err : '.'}`
    };
  }

  appendLog(`[سیستم] ماسک دقیق removelogo ساخته شد: ${maskFileName} (${srcW}x${srcH})`);
  return {
    ok: true,
    zoneId: safeId,
    maskFile: maskFileName,
    width: srcW,
    height: srcH,
    resolution: `${srcW}x${srcH}`,
    message: `ماسک دقیق ناحیه با موفقیت ساخته شد (${srcW}x${srcH}).`
  };
}

module.exports = {
  startStream,
  stopStream,
  restartStreamDeliberately,
  startManualRecording,
  stopManualRecording,
  startTelewebionPreview,
  stopTelewebionPreview,
  buildCustomZoneMask,
  switchScene,
  updateActiveOverlays,
  getStatusSnapshot,
  cleanupOnExit
};
