// Telewebion Live Channel Catalog, Stream Resolver & Safe HLS Proxy Helpers
const { URL } = require('url');
const net = require('net');

const TELEWEBION_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Referer: 'https://telewebion.ir/',
  Origin: 'https://telewebion.ir',
  Accept: '*/*'
};

const TELEWEBION_FFMPEG_HEADERS = 'Referer: https://telewebion.ir/\r\nOrigin: https://telewebion.ir\r\n';
const TELEWEBION_USER_AGENT = TELEWEBION_HEADERS['User-Agent'];

const CATEGORY_LABELS = {
  all: 'همه شبکه‌ها',
  national: 'سراسری',
  sports: 'ورزشی',
  entertainment: 'تفریحی و فیلم',
  news: 'خبری',
  culture: 'فرهنگی و آموزشی',
  international: 'برون‌مرزی',
  provincial: 'استانی'
};

// Verified live Telewebion channels (ncdn.telewebion.ir/{slug}/live/playlist.m3u8)
const CHANNELS = [
  // National
  { slug: 'tv1', name: 'شبکه یک', category: 'national' },
  { slug: 'tv2', name: 'شبکه دو', category: 'national' },
  { slug: 'tv3', name: 'شبکه سه', category: 'national' },
  { slug: 'tv4', name: 'شبکه چهار', category: 'national' },
  { slug: 'tehran', name: 'شبکه تهران (پنج)', category: 'national' },
  { slug: 'ofogh', name: 'شبکه افق', category: 'national' },
  { slug: 'omid', name: 'شبکه امید', category: 'national' },
  { slug: 'sepehr', name: 'شبکه سپهر', category: 'national' },

  // Sports
  { slug: 'varzesh', name: 'شبکه ورزش', category: 'sports' },

  // Entertainment & Movies
  { slug: 'nasim', name: 'شبکه نسیم', category: 'entertainment' },
  { slug: 'hdtest', name: 'شبکه تماشا', category: 'entertainment' },
  { slug: 'ifilm', name: 'آی‌فیلم فارسی', category: 'entertainment' },
  { slug: 'namayesh', name: 'شبکه نمایش', category: 'entertainment' },
  { slug: 'pooya', name: 'شبکه پویا و نهال', category: 'entertainment' },

  // News
  { slug: 'irinn', name: 'شبکه خبر', category: 'news' },
  { slug: 'irinn2', name: 'شبکه خبر ۲', category: 'news' },

  // Culture, Education & Religion
  { slug: 'mostanad', name: 'شبکه مستند', category: 'culture' },
  { slug: 'amouzesh', name: 'شبکه آموزش', category: 'culture' },
  { slug: 'salamat', name: 'شبکه سلامت', category: 'culture' },
  { slug: 'quran', name: 'شبکه قرآن و معارف', category: 'culture' },

  // International
  { slug: 'presstv', name: 'پرس تی‌وی (Press TV)', category: 'international' },
  { slug: 'alalam', name: 'شبکه العالم', category: 'international' },

  // Provincial
  { slug: 'razavi', name: 'خراسان رضوی', category: 'provincial' },
  { slug: 'esfahan', name: 'اصفهان', category: 'provincial' },
  { slug: 'fars', name: 'فارس', category: 'provincial' },
  { slug: 'sahand', name: 'سهند (آذربایجان شرقی)', category: 'provincial' },
  { slug: 'sabalan', name: 'سبلان (اردبیل)', category: 'provincial' },
  { slug: 'baran', name: 'باران (گیلان)', category: 'provincial' },
  { slug: 'tabarestan', name: 'طبرستان (مازندران)', category: 'provincial' },
  { slug: 'khoozestan', name: 'خوزستان', category: 'provincial' },
  { slug: 'abadan', name: 'آبادان', category: 'provincial' },
  { slug: 'khalijefars', name: 'خلیج فارس (هرمزگان)', category: 'provincial' },
  { slug: 'bushehr', name: 'بوشهر', category: 'provincial' },
  { slug: 'kerman', name: 'کرمان', category: 'provincial' },
  { slug: 'hamoon', name: 'هامون (سیستان و بلوچستان)', category: 'provincial' },
  { slug: 'zagros', name: 'زاگرس (کرمانشاه)', category: 'provincial' },
  { slug: 'kordestan', name: 'کردستان', category: 'provincial' },
  { slug: 'mahabad', name: 'مهاباد', category: 'provincial' },
  { slug: 'ilam', name: 'ایلام', category: 'provincial' },
  { slug: 'aflak', name: 'افلاک (لرستان)', category: 'provincial' },
  { slug: 'aftab', name: 'آفتاب (مرکزی)', category: 'provincial' },
  { slug: 'alborz', name: 'البرز', category: 'provincial' },
  { slug: 'qazvin', name: 'قزوین', category: 'provincial' },
  { slug: 'noor', name: 'نور (قم)', category: 'provincial' },
  { slug: 'eshragh', name: 'اشراق (زنجان)', category: 'provincial' },
  { slug: 'semnan', name: 'سمنان', category: 'provincial' },
  { slug: 'taban', name: 'تابان (یزد)', category: 'provincial' },
  { slug: 'atrak', name: 'اترک (خراسان شمالی)', category: 'provincial' },
  { slug: 'kish', name: 'کیش', category: 'provincial' }
].map((ch) => ({
  ...ch,
  categoryLabel: CATEGORY_LABELS[ch.category] || ch.category,
  pageUrl: `https://telewebion.ir/live/${ch.slug}`,
  playlistUrl: `https://ncdn.telewebion.ir/${ch.slug}/live/playlist.m3u8`
}));

const CHANNEL_MAP = new Map(CHANNELS.map((c) => [c.slug, c]));

// Allowed origins dynamically registered from validated custom m3u8 URLs (SSRF protection)
const allowedCustomOrigins = new Set();

function isTelewebionHost(hostname) {
  if (!hostname || typeof hostname !== 'string') return false;
  return /^(?:[a-z0-9-]+\.)*telewebion\.(?:ir|com)$/i.test(hostname.trim());
}

function isPrivateOrLocalHost(hostname) {
  const host = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1'
  ) {
    return true;
  }

  const ipType = net.isIP(host);
  if (ipType === 4) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  } else if (ipType === 6) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  }
  return false;
}

function isAllowedProxyUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (isTelewebionHost(parsed.hostname)) return true;
    if (isPrivateOrLocalHost(parsed.hostname)) return false;
    return allowedCustomOrigins.has(parsed.origin);
  } catch (_) {
    return false;
  }
}

function registerAllowedOrigin(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !isPrivateOrLocalHost(parsed.hostname)) {
      if (allowedCustomOrigins.size > 50) {
        const first = allowedCustomOrigins.values().next().value;
        allowedCustomOrigins.delete(first);
      }
      allowedCustomOrigins.add(parsed.origin);
    }
  } catch (_) {}
}

function getChannelsCatalog() {
  const categories = Object.entries(CATEGORY_LABELS).map(([key, label]) => ({
    key,
    label,
    count: key === 'all' ? CHANNELS.length : CHANNELS.filter((c) => c.category === key).length
  }));
  return { channels: CHANNELS, categories };
}

/**
 * Accepts:
 *  - Bare slug: "tv3", "varzesh"
 *  - Telewebion live page URL: "https://telewebion.ir/live/tv3", "https://www.telewebion.com/live/varzesh?..."
 *  - Direct m3u8 URL: "https://ncdn.telewebion.ir/tv3/live/playlist.m3u8" or any public http(s)://...m3u8
 */
function parseTelewebionInput(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { ok: false, message: 'نام شبکه، لینک لایو تلوبیون یا آدرس m3u8 را وارد کنید.' };
  }

  // Case 1: bare slug (letters, digits, hyphen, underscore)
  if (/^[a-zA-Z0-9_-]{2,48}$/.test(trimmed)) {
    const slug = trimmed.toLowerCase();
    const known = CHANNEL_MAP.get(slug);
    return {
      ok: true,
      kind: 'slug',
      slug,
      channelName: known ? known.name : `کانال ${slug}`,
      masterUrl: `https://ncdn.telewebion.ir/${slug}/live/playlist.m3u8`
    };
  }

  // Normalize missing protocol if user pasted "telewebion.ir/live/tv3"
  let candidate = trimmed;
  if (/^(?:www\.)?telewebion\.(?:ir|com)\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (_) {
    return {
      ok: false,
      message: 'فرمت ورودی معتبر نیست. نام شبکه (مثل tv3) یا لینک کامل تلوبیون (مثل https://telewebion.ir/live/tv3) را وارد کنید.'
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, message: 'تنها آدرس‌های http و https پشتیبانی می‌شوند.' };
  }

  // Case 2: Telewebion website live page URL
  if (isTelewebionHost(parsed.hostname)) {
    const liveMatch = parsed.pathname.match(/\/live\/([a-zA-Z0-9_-]+)/i);
    if (liveMatch) {
      const slug = liveMatch[1].toLowerCase();
      const known = CHANNEL_MAP.get(slug);
      return {
        ok: true,
        kind: 'slug',
        slug,
        channelName: known ? known.name : `کانال ${slug}`,
        masterUrl: `https://ncdn.telewebion.ir/${slug}/live/playlist.m3u8`
      };
    }

    // Direct Telewebion CDN m3u8 URL
    if (parsed.pathname.toLowerCase().includes('.m3u8')) {
      const cdnMatch = parsed.pathname.match(/\/(?:ek\/)?([a-zA-Z0-9_-]+)\/live\//i);
      const slug = cdnMatch ? cdnMatch[1].toLowerCase() : null;
      const known = slug ? CHANNEL_MAP.get(slug) : null;
      return {
        ok: true,
        kind: 'hls',
        slug,
        channelName: known ? known.name : 'لینک مستقیم تلوبیون',
        masterUrl: parsed.href
      };
    }

    return {
      ok: false,
      message: 'در لینک واردشده، شناسه پخش زنده یافت نشد. مثال معتبر: https://telewebion.ir/live/tv3'
    };
  }

  // Case 3: Custom public HLS m3u8 URL
  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, message: 'استفاده از آدرس‌های داخلی یا لوکال مجاز نیست.' };
  }

  return {
    ok: true,
    kind: 'hls',
    slug: null,
    channelName: parsed.hostname,
    masterUrl: parsed.href
  };
}

function parseAttributes(attrStr) {
  const attrs = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let m;
  while ((m = regex.exec(attrStr)) !== null) {
    attrs[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[2];
  }
  return attrs;
}

function inferVariantQualityKey(urlStr, width, height, name) {
  const lowerUrl = (urlStr || '').toLowerCase();
  const lowerName = (name || '').toLowerCase();

  if (lowerUrl.includes('108050p') || lowerName.includes('50fps') || lowerName.includes('1080p50')) {
    return { key: '1080p50', label: '1080p 50fps (فوق‌روان)', score: 108050 };
  }
  if (lowerUrl.includes('1080p') || height >= 1000) {
    return { key: '1080p', label: '1080p (Full HD)', score: 108000 };
  }
  if (lowerUrl.includes('720p') || (height >= 680 && height < 1000)) {
    return { key: '720p', label: '720p (HD)', score: 72000 };
  }
  if (lowerUrl.includes('576p') || (height >= 520 && height < 680)) {
    return { key: '576p', label: '576p (استاندارد)', score: 57600 };
  }
  if (lowerUrl.includes('480p') || (height >= 400 && height < 520)) {
    return { key: '480p', label: '480p (اقتصادی)', score: 48000 };
  }
  if (lowerUrl.includes('360p') || (height >= 300 && height < 400)) {
    return { key: '360p', label: '360p (متوسط)', score: 36000 };
  }
  if (lowerUrl.includes('240p') || (height > 0 && height < 300)) {
    return { key: '240p', label: '240p (کم‌مصرف)', score: 24000 };
  }
  const h = height || 0;
  return { key: h ? `${h}p` : 'auto', label: h ? `${h}p` : (name || 'کیفیت خودکار'), score: h * 100 };
}

function parseMasterPlaylist(content, baseUrl) {
  const lines = content.split(/\r?\n/);
  const variants = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;

    const attrs = parseAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
    let uriLine = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next || next.startsWith('#')) continue;
      uriLine = next;
      i = j;
      break;
    }
    if (!uriLine) continue;

    let resolvedUrl;
    try {
      resolvedUrl = new URL(uriLine, baseUrl).href;
    } catch (_) {
      continue;
    }

    const resMatch = (attrs.RESOLUTION || '').match(/(\d+)x(\d+)/i);
    const width = resMatch ? parseInt(resMatch[1], 10) : 0;
    const height = resMatch ? parseInt(resMatch[2], 10) : 0;
    const bandwidth = parseInt(attrs.BANDWIDTH || attrs['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
    const qInfo = inferVariantQualityKey(uriLine, width, height, attrs.NAME || '');

    variants.push({
      key: qInfo.key,
      label: qInfo.label,
      rawName: attrs.NAME || qInfo.label,
      resolution: width && height ? `${width}x${height}` : null,
      width,
      height,
      bandwidth,
      codecs: attrs.CODECS || null,
      url: resolvedUrl,
      score: qInfo.score + Math.min(99, Math.round(bandwidth / 100000))
    });
  }

  // Deduplicate identical URLs and sort ascending by quality
  const seen = new Set();
  const unique = [];
  for (const v of variants) {
    if (!seen.has(v.url)) {
      seen.add(v.url);
      unique.push(v);
    }
  }
  unique.sort((a, b) => a.score - b.score || a.bandwidth - b.bandwidth);
  return unique;
}

function selectVariant(variants, preferredQuality = '720p') {
  if (!Array.isArray(variants) || variants.length === 0) return null;
  if (variants.length === 1) return variants[0];

  const pref = String(preferredQuality || '720p').toLowerCase().trim();
  if (pref === 'best' || pref === 'highest') {
    return variants[variants.length - 1];
  }
  if (pref === 'lowest' || pref === 'min') {
    return variants[0];
  }

  const exact = variants.find((v) => v.key.toLowerCase() === pref);
  if (exact) return exact;

  // Fallback to target height <= preferred, or closest available
  const targetHeight = parseInt(pref, 10) || 720;
  const underOrEqual = variants.filter((v) => v.height > 0 && v.height <= targetHeight && v.key !== '1080p50');
  if (underOrEqual.length > 0) {
    return underOrEqual[underOrEqual.length - 1];
  }

  // Otherwise pick the lowest quality above target (e.g. if channel only has 1080p)
  const above = variants.filter((v) => v.height > targetHeight);
  if (above.length > 0) {
    return above[0];
  }

  return variants[Math.min(variants.length - 1, Math.floor(variants.length / 2))];
}

async function fetchWithTimeout(url, timeoutMs = 10000, extraHeaders = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        ...TELEWEBION_HEADERS,
        ...extraHeaders
      }
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveTelewebionStream(rawInput, preferredQuality = '720p') {
  const parsed = parseTelewebionInput(rawInput);
  if (!parsed.ok) {
    return { ok: false, status: 400, message: parsed.message };
  }

  let response;
  try {
    response = await fetchWithTimeout(parsed.masterUrl, 12000);
  } catch (err) {
    const isTimeout = err && (err.name === 'AbortError' || /abort|timeout/i.test(err.message));
    return {
      ok: false,
      status: 502,
      message: isTimeout
        ? 'پاسخ از سرور تلوبیون با وقفه مواجه شد. اتصال اینترنت را بررسی کرده و دوباره تلاش کنید.'
        : `خطا در اتصال به سرور تلوبیون: ${err.message}`
    };
  }

  if (!response.ok) {
    if (response.status === 404) {
      return {
        ok: false,
        status: 404,
        message: `کانال «${parsed.slug || parsed.channelName}» در پخش زنده تلوبیون یافت نشد یا در حال حاضر غیرفعال است.`
      };
    }
    return {
      ok: false,
      status: 502,
      message: `سرور تلوبیون پاسخ نامعتبر برگرداند (کد HTTP ${response.status}).`
    };
  }

  const resolvedMasterUrl = response.url || parsed.masterUrl;
  const body = await response.text();

  if (!body || !body.includes('#EXTM3U')) {
    return {
      ok: false,
      status: 502,
      message: 'محتوای دریافت‌شده یک فهرست پخش زنده HLS معتبر نیست.'
    };
  }

  // Register origins for safe preview proxying
  registerAllowedOrigin(parsed.masterUrl);
  registerAllowedOrigin(resolvedMasterUrl);

  let variants = parseMasterPlaylist(body, resolvedMasterUrl);

  // Already a single media playlist (no master variants)
  if (variants.length === 0) {
    if (body.includes('#EXTINF:')) {
      variants = [
        {
          key: 'auto',
          label: 'کیفیت خودکار (تک‌استریم)',
          rawName: 'Auto',
          resolution: null,
          width: 0,
          height: 0,
          bandwidth: 0,
          codecs: null,
          url: resolvedMasterUrl,
          score: 72000
        }
      ];
    } else {
      return {
        ok: false,
        status: 502,
        message: 'هیچ جریان ویدیویی فعالی در پلی‌لیست این شبکه یافت نشد.'
      };
    }
  }

  const selected = selectVariant(variants, preferredQuality);
  if (!selected) {
    return { ok: false, status: 502, message: 'امکان انتخاب کیفیت مناسب از این شبکه وجود ندارد.' };
  }

  registerAllowedOrigin(selected.url);

  const proxyUrl = `/api/telewebion/proxy?url=${encodeURIComponent(selected.url)}`;

  return {
    ok: true,
    slug: parsed.slug,
    kind: parsed.kind,
    channelName: parsed.channelName,
    masterUrl: parsed.masterUrl,
    resolvedMasterUrl,
    selectedVariant: selected,
    proxyUrl,
    variants: variants.map(({ score, ...rest }) => ({
      ...rest,
      proxyUrl: `/api/telewebion/proxy?url=${encodeURIComponent(rest.url)}`
    })),
    checkedAt: Date.now()
  };
}

/**
 * Rewrites an HLS playlist (master or media) so every URL routes through /api/telewebion/proxy,
 * and trims huge DVR live media playlists (Telewebion serves ~4h windows) down to the last N segments
 * so browser HLS.js preview loads instantaneously with zero stutter or memory bloat.
 */
function rewriteAndTrimPlaylist(content, baseUrl, maxLiveSegments = 10) {
  const lines = content.split(/\r?\n/);
  const isMaster = lines.some((l) => l.trim().startsWith('#EXT-X-STREAM-INF:'));
  const hasEndList = lines.some((l) => l.trim() === '#EXT-X-ENDLIST');

  const wrapProxy = (uri) => {
    try {
      const abs = new URL(uri, baseUrl).href;
      registerAllowedOrigin(abs);
      return `/api/telewebion/proxy?url=${encodeURIComponent(abs)}`;
    } catch (_) {
      return uri;
    }
  };

  const rewriteAttrUris = (line) =>
    line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${wrapProxy(uri)}"`);

  if (isMaster) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) continue;
      // Fix Telewebion's minor quirk where EXT-X-VERSION lacks leading '#'
      if (trimmed.startsWith('EXT-X-')) {
        out.push(`#${trimmed}`);
        continue;
      }
      if (trimmed.startsWith('#')) {
        out.push(rewriteAttrUris(trimmed));
      } else {
        out.push(wrapProxy(trimmed));
      }
    }
    return out.join('\n') + '\n';
  }

  // Media playlist: parse header + segments
  const headerLines = [];
  const segments = [];
  let mediaSequence = 0;
  let discontinuitySequence = 0;
  let currentMeta = [];
  let activeKeyLine = null;
  let activeMapLine = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('EXT-X-')) {
      lines[i] = `#${trimmed}`;
    }
    const line = lines[i].trim();

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length).trim(), 10) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
      discontinuitySequence =
        parseInt(line.slice('#EXT-X-DISCONTINUITY-SEQUENCE:'.length).trim(), 10) || 0;
      continue;
    }
    if (line.startsWith('#EXT-X-KEY:')) {
      const rewritten = rewriteAttrUris(line);
      if (segments.length === 0 && currentMeta.length === 0) {
        activeKeyLine = rewritten;
      } else {
        currentMeta.push(rewritten);
      }
      continue;
    }
    if (line.startsWith('#EXT-X-MAP:')) {
      const rewritten = rewriteAttrUris(line);
      if (segments.length === 0 && currentMeta.length === 0) {
        activeMapLine = rewritten;
      } else {
        currentMeta.push(rewritten);
      }
      continue;
    }

    if (line.startsWith('#EXTINF:') || line.startsWith('#EXT-X-PROGRAM-DATE-TIME:') || line === '#EXT-X-DISCONTINUITY' || line.startsWith('#EXT-X-BYTERANGE:')) {
      currentMeta.push(line);
      continue;
    }

    if (line.startsWith('#')) {
      if (segments.length === 0 && currentMeta.length === 0) {
        headerLines.push(rewriteAttrUris(line));
      }
      continue;
    }

    // Segment URI line
    segments.push({
      meta: currentMeta,
      uri: wrapProxy(line)
    });
    currentMeta = [];
  }

  let startIdx = 0;
  if (!hasEndList && segments.length > maxLiveSegments) {
    startIdx = segments.length - maxLiveSegments;
  }

  let skippedDiscontinuities = 0;
  let carriedKey = activeKeyLine;
  let carriedMap = activeMapLine;

  for (let i = 0; i < startIdx; i++) {
    for (const m of segments[i].meta) {
      if (m === '#EXT-X-DISCONTINUITY') skippedDiscontinuities++;
      else if (m.startsWith('#EXT-X-KEY:')) carriedKey = m;
      else if (m.startsWith('#EXT-X-MAP:')) carriedMap = m;
    }
  }

  const out = [];
  if (!headerLines.some((h) => h === '#EXTM3U')) {
    out.push('#EXTM3U');
  }
  for (const h of headerLines) out.push(h);
  out.push(`#EXT-X-MEDIA-SEQUENCE:${mediaSequence + startIdx}`);
  if (discontinuitySequence + skippedDiscontinuities > 0) {
    out.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuitySequence + skippedDiscontinuities}`);
  }
  if (carriedKey) out.push(carriedKey);
  if (carriedMap) out.push(carriedMap);

  for (let i = startIdx; i < segments.length; i++) {
    for (const m of segments[i].meta) out.push(m);
    out.push(segments[i].uri);
  }
  if (hasEndList) out.push('#EXT-X-ENDLIST');

  return out.join('\n') + '\n';
}

module.exports = {
  TELEWEBION_HEADERS,
  TELEWEBION_FFMPEG_HEADERS,
  TELEWEBION_USER_AGENT,
  getChannelsCatalog,
  parseTelewebionInput,
  resolveTelewebionStream,
  rewriteAndTrimPlaylist,
  isAllowedProxyUrl,
  fetchWithTimeout
};
