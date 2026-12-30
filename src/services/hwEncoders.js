const { execFileSync, spawnSync } = require('child_process');

let cachedProbe = {
  bin: null,
  encoders: null
};

const HW_CANDIDATES = [
  { id: 'h264_nvenc', label: 'NVIDIA NVENC', type: 'gpu', vendor: 'nvidia' },
  { id: 'h264_qsv', label: 'Intel Quick Sync (QSV)', type: 'gpu', vendor: 'intel' },
  { id: 'h264_amf', label: 'AMD AMF', type: 'gpu', vendor: 'amd' }
];

function testEncoder(ffmpegBin, encoderId) {
  try {
    const args = [
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'lavfi',
      '-i', 'nullsrc=s=320x240:d=0.15:r=25',
      '-c:v', encoderId
    ];
    if (encoderId === 'h264_qsv') {
      args.push('-pix_fmt', 'nv12');
    } else {
      args.push('-pix_fmt', 'yuv420p');
    }
    args.push('-f', 'null', '-');

    execFileSync(ffmpegBin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 7000,
      windowsHide: true
    });
    return { available: true, reason: '' };
  } catch (err) {
    const stderr = err && err.stderr ? err.stderr.toString('utf8').trim() : '';
    const shortLine = stderr.split(/\r?\n/).find((l) => l.trim()) || (err && err.message) || 'Unavailable';
    return { available: false, reason: shortLine.slice(0, 140) };
  }
}

/**
 * Probes FFmpeg once per binary path to discover working hardware H.264 encoders.
 */
function detectHardwareEncoders(ffmpegBin) {
  if (!ffmpegBin) {
    return [
      { id: 'libx264', label: 'CPU (x264)', type: 'cpu', vendor: 'cpu', available: false, reason: 'FFmpeg not found' }
    ];
  }
  if (cachedProbe.bin === ffmpegBin && cachedProbe.encoders) {
    return cachedProbe.encoders;
  }

  const list = [];
  for (const cand of HW_CANDIDATES) {
    const res = testEncoder(ffmpegBin, cand.id);
    list.push({ ...cand, ...res });
  }
  list.push({ id: 'libx264', label: 'CPU (x264)', type: 'cpu', vendor: 'cpu', available: true, reason: '' });

  cachedProbe = { bin: ffmpegBin, encoders: list };
  return list;
}

/**
 * Resolves the effective encoder to use given user preference ('auto' | 'libx264' | 'h264_qsv' | 'h264_nvenc' | 'h264_amf').
 */
function resolveBestEncoder(ffmpegBin, requested = 'auto') {
  const encoders = detectHardwareEncoders(ffmpegBin);
  const availMap = new Map(encoders.map((e) => [e.id, e]));
  const req = String(requested || 'auto').toLowerCase().trim();

  if (req && req !== 'auto') {
    const picked = availMap.get(req);
    if (picked && picked.available) {
      return { id: picked.id, label: picked.label, fallbackFrom: null };
    }
    // Requested GPU encoder isn't working on this system -> safe fallback to best available
    const fallback = encoders.find((e) => e.available) || { id: 'libx264', label: 'CPU (x264)' };
    return { id: fallback.id, label: fallback.label, fallbackFrom: req };
  }

  const preferredOrder = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'libx264'];
  for (const id of preferredOrder) {
    const item = availMap.get(id);
    if (item && item.available) {
      return { id: item.id, label: item.label, fallbackFrom: null };
    }
  }
  return { id: 'libx264', label: 'CPU (x264)', fallbackFrom: null };
}

/**
 * Builds FFmpeg H.264 encoder arguments tailored for CPU x264, Intel QSV, NVIDIA NVENC, or AMD AMF.
 */
function buildVideoCodecArgs({
  encoder = 'libx264',
  bitrate = 1200,
  fps = 25,
  lowBandwidthMode = true,
  crf = 26,
  preset = 'fast',
  width = 720,
  height = 1280,
  strictInstagram = false
}) {
  const safeFps = strictInstagram ? Math.min(30, fps) : fps;
  const gop = Math.max(25, safeFps * 2);
  const safeBit = strictInstagram ? Math.max(400, Math.min(2800, bitrate)) : Math.max(250, bitrate);
  const useVbr = Boolean(lowBandwidthMode) && !strictInstagram;

  if (encoder === 'h264_qsv') {
    const qsvPresetMap = {
      ultrafast: 'veryfast',
      superfast: 'veryfast',
      veryfast: 'veryfast',
      faster: 'faster',
      fast: 'fast',
      medium: 'medium'
    };
    const qsvPreset = qsvPresetMap[preset] || 'veryfast';
    const args = [
      '-c:v', 'h264_qsv',
      '-preset', qsvPreset,
      '-profile:v', strictInstagram ? 'main' : 'high',
      '-pix_fmt', 'nv12',
      '-r', `${safeFps}`,
      '-g', `${gop}`,
      '-keyint_min', `${gop}`,
      '-bf', strictInstagram ? '0' : '2',
      '-b:v', `${safeBit}k`,
      '-maxrate', `${safeBit}k`,
      '-bufsize', `${Math.round(safeBit * (strictInstagram ? 1.25 : 2))}k`
    ];
    if (useVbr) {
      args.push('-global_quality', `${Math.max(18, Math.min(36, crf))}`, '-look_ahead', '0');
    }
    return args;
  }

  if (encoder === 'h264_nvenc') {
    const nvPresetMap = {
      ultrafast: 'p1',
      superfast: 'p2',
      veryfast: 'p3',
      faster: 'p4',
      fast: 'p4',
      medium: 'p5'
    };
    const nvPreset = nvPresetMap[preset] || 'p4';
    const args = [
      '-c:v', 'h264_nvenc',
      '-preset', nvPreset,
      '-tune', 'll',
      '-profile:v', strictInstagram ? 'main' : 'high',
      '-pix_fmt', 'yuv420p',
      '-r', `${safeFps}`,
      '-g', `${gop}`,
      '-keyint_min', `${gop}`,
      '-no-scenecut', '1',
      '-bf', strictInstagram ? '0' : '2'
    ];
    if (useVbr) {
      args.push(
        '-rc', 'vbr',
        '-cq', `${Math.max(18, Math.min(36, crf))}`,
        '-b:v', '0',
        '-maxrate', `${safeBit}k`,
        '-bufsize', `${Math.round(safeBit * 2.2)}k`
      );
    } else {
      args.push(
        '-rc', 'cbr',
        '-b:v', `${safeBit}k`,
        '-maxrate', `${safeBit}k`,
        '-bufsize', `${Math.round(safeBit * (strictInstagram ? 1.25 : 2))}k`
      );
    }
    return args;
  }

  if (encoder === 'h264_amf') {
    return [
      '-c:v', 'h264_amf',
      '-usage', 'lowlatency',
      '-profile:v', strictInstagram ? 'main' : 'high',
      '-pix_fmt', 'yuv420p',
      '-r', `${safeFps}`,
      '-g', `${gop}`,
      '-bf', '0',
      '-rc', strictInstagram ? 'cbr' : useVbr ? 'vbr_latency' : 'cbr',
      '-b:v', `${safeBit}k`,
      '-maxrate', `${safeBit}k`,
      '-bufsize', `${Math.round(safeBit * (strictInstagram ? 1.25 : 2))}k`
    ];
  }

  // CPU libx264 (default, ultra-compatible)
  if (strictInstagram) {
    const igLevel = width <= 720 && height <= 1280 ? '3.1' : '4.0';
    return [
      '-c:v', 'libx264',
      '-profile:v', 'main',
      '-level', igLevel,
      '-preset', preset === 'medium' ? 'fast' : preset,
      '-pix_fmt', 'yuv420p',
      '-fps_mode', 'cfr',
      '-r', `${safeFps}`,
      '-b:v', `${safeBit}k`,
      '-minrate', `${Math.round(safeBit * 0.8)}k`,
      '-maxrate', `${safeBit}k`,
      '-bufsize', `${Math.round(safeBit * 1.25)}k`,
      '-bf', '0',
      '-g', `${gop}`,
      '-keyint_min', `${gop}`,
      '-sc_threshold', '0',
      '-x264-params', `force-cfr=1:keyint=${gop}:min-keyint=${gop}:scenecut=0:bframes=0`
    ];
  }

  if (useVbr) {
    return [
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-level', '4.0',
      '-preset', preset,
      '-pix_fmt', 'yuv420p',
      '-r', `${safeFps}`,
      '-crf', `${crf}`,
      '-maxrate', `${safeBit}k`,
      '-bufsize', `${Math.round(safeBit * 2.5)}k`,
      '-bf', '2',
      '-refs', preset === 'medium' ? '3' : '2',
      '-g', `${gop}`,
      '-keyint_min', `${gop}`,
      '-sc_threshold', '0',
      '-x264-params', `aq-mode=3:aq-strength=0.9:rc-lookahead=30:keyint=${gop}:min-keyint=${gop}:scenecut=0`
    ];
  }

  return [
    '-c:v', 'libx264',
    '-preset', preset,
    '-tune', 'zerolatency',
    '-pix_fmt', 'yuv420p',
    '-r', `${safeFps}`,
    '-b:v', `${safeBit}k`,
    '-maxrate', `${safeBit}k`,
    '-bufsize', `${safeBit * 2}k`,
    '-g', `${gop}`
  ];
}

/**
 * Lists Windows DirectShow webcams and microphones via FFmpeg.
 */
function listCaptureDevices(ffmpegBin) {
  const result = { video: [], audio: [], hasDesktop: process.platform === 'win32' };
  if (!ffmpegBin || process.platform !== 'win32') return result;

  const proc = spawnSync(ffmpegBin, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], {
    encoding: 'utf8',
    timeout: 6000,
    windowsHide: true
  });
  const output = `${proc.stdout || ''}\n${proc.stderr || ''}`;

  for (const line of output.split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"\s+\((video|audio)\)/i);
    if (!m) continue;
    const name = m[1];
    const kind = m[2].toLowerCase();
    if (kind === 'video' && !result.video.includes(name)) {
      result.video.push(name);
    } else if (kind === 'audio' && !result.audio.includes(name)) {
      result.audio.push(name);
    }
  }
  return result;
}

module.exports = {
  detectHardwareEncoders,
  resolveBestEncoder,
  buildVideoCodecArgs,
  listCaptureDevices
};
