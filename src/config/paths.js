const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// When packaged in a Windows install directory (e.g. Program Files), write runtime data under PRYST_DATA_DIR.
const DATA_DIR = process.env.PRYST_DATA_DIR
  ? path.resolve(process.env.PRYST_DATA_DIR)
  : ROOT_DIR;

const IS_CUSTOM_DATA_DIR = path.resolve(DATA_DIR) !== path.resolve(ROOT_DIR);
const PREVIEW_DIR = IS_CUSTOM_DATA_DIR
  ? path.join(DATA_DIR, 'preview')
  : path.join(PUBLIC_DIR, 'preview');
const PREVIEW_REL_PREFIX = IS_CUSTOM_DATA_DIR ? 'preview' : 'public/preview';
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');

function ensureDirectories() {
  [PUBLIC_DIR, DATA_DIR, PREVIEW_DIR, UPLOADS_DIR, RECORDINGS_DIR, SNAPSHOTS_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });
}

function cleanPreviewFiles() {
  if (!fs.existsSync(PREVIEW_DIR)) return;
  try {
    const files = fs.readdirSync(PREVIEW_DIR);
    for (const f of files) {
      if (f.endsWith('.m3u8') || f.endsWith('.ts') || f.endsWith('.tmp')) {
        try {
          fs.unlinkSync(path.join(PREVIEW_DIR, f));
        } catch (_) {}
      }
    }
  } catch (_) {}
}

function searchForBinary(dir, binaryName, maxDepth) {
  if (maxDepth < 0) return null;
  try {
    const files = fs.readdirSync(dir, { withFileTypes: true });
    for (const file of files) {
      const fullPath = path.join(dir, file.name);
      if (file.isFile() && file.name.toLowerCase() === binaryName.toLowerCase()) {
        return fullPath;
      }
      if (file.isDirectory() && maxDepth > 0) {
        const res = searchForBinary(fullPath, binaryName, maxDepth - 1);
        if (res) return res;
      }
    }
  } catch (_) {}
  return null;
}

function findBinaryPath(binaryName, envVarName) {
  if (envVarName && process.env[envVarName] && fs.existsSync(process.env[envVarName])) {
    return process.env[envVarName];
  }

  // Check bundled FFmpeg inside desktop install tree (app/../ffmpeg/bin or ROOT_DIR/ffmpeg/bin)
  const bundledCandidates = [
    path.join(ROOT_DIR, 'ffmpeg', 'bin', binaryName),
    path.join(ROOT_DIR, '..', 'ffmpeg', 'bin', binaryName),
    path.join(DATA_DIR, 'ffmpeg', 'bin', binaryName)
  ];
  for (const b of bundledCandidates) {
    if (fs.existsSync(b)) return b;
  }

  try {
    const baseName = binaryName.replace(/\.exe$/i, '');
    const cmd = process.platform === 'win32' ? `where.exe ${baseName}` : `which ${baseName}`;
    const result = execSync(cmd, { stdio: ['pipe', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
    if (result) {
      const firstLine = result.split(/\r?\n/)[0].trim();
      if (fs.existsSync(firstLine)) return firstLine;
    }
  } catch (_) {}

  if (process.platform === 'win32') {
    const candidates = [
      `C:\\ffmpeg\\bin\\${binaryName}`,
      `C:\\Program Files\\ffmpeg\\bin\\${binaryName}`,
      `C:\\ProgramData\\chocolatey\\bin\\${binaryName}`
    ];

    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      const wingetLinks = path.join(localAppData, 'Microsoft', 'WinGet', 'Links', binaryName);
      if (fs.existsSync(wingetLinks)) candidates.unshift(wingetLinks);

      const wingetDir = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
      if (fs.existsSync(wingetDir)) {
        try {
          const dirs = fs.readdirSync(wingetDir);
          for (const d of dirs) {
            if (d.toLowerCase().includes('ffmpeg')) {
              const found = searchForBinary(path.join(wingetDir, d), binaryName, 3);
              if (found) candidates.unshift(found);
            }
          }
        } catch (_) {}
      }
    }

    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
  }

  return null;
}

function findFFmpegPath() {
  const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  return findBinaryPath(exe, 'FFMPEG_PATH');
}

function findFFprobePath() {
  if (process.env.FFPROBE_PATH && fs.existsSync(process.env.FFPROBE_PATH)) {
    return process.env.FFPROBE_PATH;
  }
  const ffmpegBin = findFFmpegPath();
  if (ffmpegBin) {
    const sibling = path.join(
      path.dirname(ffmpegBin),
      process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    );
    if (fs.existsSync(sibling)) return sibling;
  }
  const exe = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe';
  return findBinaryPath(exe, 'FFPROBE_PATH');
}

function ensureStandbyCard() {
  const standbyPath = path.join(UPLOADS_DIR, 'standby_card.png');
  if (fs.existsSync(standbyPath)) return;
  const ffmpegBin = findFFmpegPath();
  if (!ffmpegBin) return;
  try {
    execSync(
      `"${ffmpegBin}" -v error -y -f lavfi -i color=c=#153047:s=720x1280 -vf "drawtext=fontfile='C\\:/Windows/Fonts/tahoma.ttf':text='PrySt Studio':fontcolor=#9bc2db:fontsize=30:x=(w-text_w)/2:y=(h-text_h)/2-64,drawtext=fontfile='C\\:/Windows/Fonts/tahoma.ttf':text='به زودی بازمی‌گردیم':fontcolor=white:fontsize=46:x=(w-text_w)/2:y=(h-text_h)/2,drawtext=fontfile='C\\:/Windows/Fonts/tahoma.ttf':text='لطفاً شکیبا باشید':fontcolor=#cbdceb:fontsize=22:x=(w-text_w)/2:y=(h-text_h)/2+64" -frames:v 1 "${standbyPath}"`,
      { stdio: 'ignore' }
    );
  } catch (_) {}
}

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  PUBLIC_DIR,
  PREVIEW_DIR,
  PREVIEW_REL_PREFIX,
  UPLOADS_DIR,
  RECORDINGS_DIR,
  SNAPSHOTS_DIR,
  ensureDirectories,
  cleanPreviewFiles,
  findFFmpegPath,
  findFFprobePath,
  ensureStandbyCard
};
