// Priority 1 & 2 Studio Pro Features Controller:
// - Hardware Encoder discovery & selection (NVENC / QSV / AMF / x264)
// - Live Audio Mixer + VU Meter + Mute + Delay ms + Loudnorm + Limiter
// - Failover / Standby Slate settings
// - Local Media Source (upload/loop) & Screen/Webcam Capture device picker
// - Independent Custom RTMP Destinations (Aparat, Twitch, custom server) + live per-platform toggle
// - Replay Buffer (30 / 60 / 120s) + Safe MKV Recording Auto-Split
// - Studio Mode (Preview / Program + Cut / Fade transition)
// - Keyboard Hotkeys + Cheatsheet Modal
import { showToast, escapeHtml } from './ui.js';

const CUSTOM_DESTS_KEY = 'pryst_custom_destinations_v1';
const PRO_SETTINGS_KEY = 'pryst_pro_settings_v1';

let customDestinations = [];
let proSettings = {
  encoder: 'auto',
  failoverEnabled: true,
  failoverBgColor: '#0e1318',
  failoverImage: '',
  audioMuted: false,
  audioGain: '100%',
  audioDelayMs: 0,
  audioLoudnorm: false,
  audioLimiter: true,
  autoSplitMinutes: 0,
  replaySeconds: 30,
  studioMode: false,
  studioTransition: 'fade',
  localMediaFile: '',
  localMediaOriginalName: '',
  localMediaLoop: true,
  captureMode: 'desktop',
  captureVideoDevice: '',
  captureAudioDevice: ''
};

let statusGetter = () => 'idle';
let configGetter = () => ({});
let onRefreshRecordings = () => {};
let onSceneSwitchRequest = null;

function loadState() {
  try {
    const rawDests = localStorage.getItem(CUSTOM_DESTS_KEY);
    if (rawDests) {
      const parsed = JSON.parse(rawDests);
      if (Array.isArray(parsed)) customDestinations = parsed;
    }
  } catch (_) {}

  try {
    const rawPro = localStorage.getItem(PRO_SETTINGS_KEY);
    if (rawPro) {
      const parsed = JSON.parse(rawPro);
      if (parsed && typeof parsed === 'object') {
        proSettings = { ...proSettings, ...parsed };
      }
    }
  } catch (_) {}
}

function saveCustomDests() {
  try { localStorage.setItem(CUSTOM_DESTS_KEY, JSON.stringify(customDestinations)); } catch (_) {}
}

function saveProSettings() {
  try { localStorage.setItem(PRO_SETTINGS_KEY, JSON.stringify(proSettings)); } catch (_) {}
}

export function getProConfigPatch() {
  return {
    encoder: proSettings.encoder,
    failoverEnabled: proSettings.failoverEnabled,
    failoverBgColor: proSettings.failoverBgColor,
    failoverImage: proSettings.failoverImage,
    audioMuted: proSettings.audioMuted,
    audioGain: proSettings.audioGain,
    audioDelayMs: proSettings.audioDelayMs,
    audioLoudnorm: proSettings.audioLoudnorm,
    audioLimiter: proSettings.audioLimiter,
    autoSplitMinutes: proSettings.autoSplitMinutes,
    localMediaFile: proSettings.localMediaFile,
    localMediaLoop: proSettings.localMediaLoop,
    captureMode: proSettings.captureMode,
    captureVideoDevice: proSettings.captureVideoDevice,
    captureAudioDevice: proSettings.captureAudioDevice
  };
}

export function getCustomDestinationsPayload() {
  return customDestinations.map((d) => ({
    id: d.id,
    key: d.id,
    name: d.name || 'سفارشی',
    streamUrl: (d.streamUrl || '').trim(),
    streamKey: (d.streamKey || '').trim(),
    enabled: Boolean(d.enabled),
    useProxy: Boolean(d.useProxy)
  }));
}

export function getStudioModeState() {
  return {
    enabled: Boolean(proSettings.studioMode),
    transition: proSettings.studioTransition || 'fade'
  };
}

export function bindProCallbacks({ getStatus, getConfig, refreshRecordings, onSceneHotkey }) {
  if (getStatus) statusGetter = getStatus;
  if (getConfig) configGetter = getConfig;
  if (refreshRecordings) onRefreshRecordings = refreshRecordings;
  if (onSceneHotkey) onSceneSwitchRequest = onSceneHotkey;
}

// ====================== Hardware Encoder Detection ======================
async function loadHardwareEncoders() {
  const sel = document.getElementById('hwEncoderSelect');
  const badge = document.getElementById('hwEncoderDetectedBadge');
  if (!sel) return;

  try {
    const res = await fetch('/api/encoders');
    const data = await res.json();
    if (!data.success || !Array.isArray(data.encoders)) return;

    const prevVal = proSettings.encoder || 'auto';
    sel.innerHTML = '';

    const rec = data.encoders.find((e) => e.id === data.recommended);
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = `خودکار (${rec ? rec.label : 'CPU x264'})`;
    sel.appendChild(autoOpt);

    data.encoders.forEach((enc) => {
      const opt = document.createElement('option');
      opt.value = enc.id;
      opt.disabled = !enc.available;
      opt.textContent = enc.available ? `${enc.label} ✓` : `${enc.label} (غیرفعال)`;
      sel.appendChild(opt);
    });

    sel.value = Array.from(sel.options).some((o) => o.value === prevVal && !o.disabled) ? prevVal : 'auto';
    if (badge) {
      const gpuReady = data.encoders.find((e) => e.type === 'gpu' && e.available);
      badge.textContent = gpuReady ? `GPU آماده: ${gpuReady.label}` : 'فقط CPU (x264)';
    }
  } catch (_) {}
}

// ====================== Capture Devices (Webcam / Mic) ======================
async function loadCaptureDevices() {
  const camSel = document.getElementById('captureVideoSelect');
  const micSel = document.getElementById('captureAudioSelect');
  if (!camSel && !micSel) return;

  try {
    const res = await fetch('/api/devices');
    const data = await res.json();
    if (!data.success) return;

    if (camSel) {
      camSel.innerHTML = '<option value="">انتخاب وب‌کم...</option>';
      (data.video || []).forEach((v) => {
        const opt = document.createElement('option');
        opt.value = v;
        opt.textContent = v;
        camSel.appendChild(opt);
      });
      if (proSettings.captureVideoDevice) camSel.value = proSettings.captureVideoDevice;
    }

    if (micSel) {
      micSel.innerHTML = '<option value="">بدون میکروفون (بی‌صدا)</option>';
      (data.audio || []).forEach((a) => {
        const opt = document.createElement('option');
        opt.value = a;
        opt.textContent = a;
        micSel.appendChild(opt);
      });
      if (proSettings.captureAudioDevice) micSel.value = proSettings.captureAudioDevice;
    }
  } catch (_) {}
}

// ====================== Live VU Meter & Audio Sync ======================
export function updateProStatusUI(data) {
  if (!data) return;

  // Encoder badge on dashboard KPI / footer
  const encPill = document.getElementById('activeEncoderPill');
  if (encPill && data.encoderLabel) {
    encPill.textContent = data.encoderLabel;
  }

  // Failover warning pill
  const foPill = document.getElementById('failoverActiveBadge');
  if (foPill) {
    foPill.classList.toggle('hidden', !data.isFailoverActive);
  }

  // Replay Buffer status
  const repBadge = document.getElementById('replayBufferInfo');
  if (repBadge && data.replayBuffer) {
    const sec = data.replayBuffer.bufferedSeconds || 0;
    const mb = data.replayBuffer.bytesMb || 0;
    repBadge.textContent = sec > 0 ? `${sec}s آماده (${mb}MB)` : 'در انتظار پخش';
  }

  // Audio VU Meter
  const meter = data.audioMeter;
  const vuBar = document.getElementById('audioVuBar');
  const vuPeak = document.getElementById('audioVuPeak');
  const vuDb = document.getElementById('audioVuDb');
  const vuClip = document.getElementById('audioVuClip');
  if (meter && vuBar) {
    const pct = Math.max(0, Math.min(100, meter.levelPct || 0));
    const peakPct = Math.max(0, Math.min(100, meter.peakPct || 0));
    vuBar.style.width = `${pct}%`;
    vuBar.classList.toggle('is-hot', peakPct >= 82 && !meter.clipping);
    vuBar.classList.toggle('is-clip', Boolean(meter.clipping));
    if (vuPeak) vuPeak.style.left = `${peakPct}%`;
    if (vuDb) {
      vuDb.textContent = data.audioState?.muted
        ? 'MUTE'
        : meter.rmsDb <= -59
          ? '-∞ dB'
          : `${Number(meter.rmsDb).toFixed(1)} dB`;
    }
    if (vuClip) vuClip.classList.toggle('hidden', !meter.clipping);
  }

  // Sync mute buttons
  if (data.audioState) {
    syncMuteButtons(Boolean(data.audioState.muted));
  }

  // Sync custom destination status badges
  if (data.customDestinationsStatus) {
    customDestinations.forEach((d) => {
      const badge = document.querySelector(`[data-custom-status="${d.id}"]`);
      if (!badge) return;
      const st = data.customDestinationsStatus[d.id] || 'disabled';
      if (st === 'live') {
        badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-[#9EEB67] text-[#15191f]';
        badge.textContent = 'زنده';
      } else if (st === 'connecting') {
        badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-[#FFE46B] text-[#15191f]';
        badge.textContent = 'اتصال...';
      } else if (st === 'error') {
        badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-rose-500 text-white';
        badge.textContent = 'قطع';
      } else {
        badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-white/10 text-[#c2cbd5]';
        badge.textContent = d.enabled ? 'آماده' : 'غیرفعال';
      }
    });
  }
}

function syncMuteButtons(muted) {
  proSettings.audioMuted = muted;
  ['quickMuteBtn', 'mixerMuteBtn'].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.classList.toggle('is-muted', muted);
    btn.setAttribute('aria-pressed', String(muted));
    const lbl = btn.querySelector('[data-mute-label]');
    if (lbl) lbl.textContent = muted ? 'بی‌صدا' : 'صدا فعال';
  });
}

async function pushLiveAudioUpdate(patch, { silent = false } = {}) {
  proSettings = { ...proSettings, ...patch };
  saveProSettings();
  try {
    const res = await fetch('/api/audio/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        muted: proSettings.audioMuted,
        gain: proSettings.audioGain,
        delayMs: proSettings.audioDelayMs,
        loudnorm: proSettings.audioLoudnorm,
        limiter: proSettings.audioLimiter
      })
    });
    const data = await res.json();
    if (!silent && data.success) {
      showToast(data.appliedLive ? 'تنظیمات صدا روی آنتن اعمال شد (بدون قطع شبکه‌ها).' : 'تنظیمات صدا ذخیره شد.', 'success');
    }
  } catch (_) {}
}

// ====================== Independent Live Toggle for Built-in Destinations ======================
export async function toggleBuiltInDestinationLive(key, label, payload) {
  const st = statusGetter();
  if (st !== 'live' && st !== 'connecting' && st !== 'failover') return;
  try {
    const res = await fetch('/api/destination/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, name: label, ...payload })
    });
    const data = await res.json();
    if (data.success && data.appliedLive) {
      showToast(data.message, 'success');
    } else if (!res.ok) {
      showToast(data.message || 'خطا در تغییر وضعیت مقصد.', 'error');
    }
  } catch (err) {
    showToast(`خطا: ${err.message}`, 'error');
  }
}

// ====================== Custom RTMP Destinations (Aparat / Twitch / Custom) ======================
function renderCustomDestinations() {
  const list = document.getElementById('customDestinationsList');
  if (!list) return;

  if (customDestinations.length === 0) {
    list.innerHTML = '<p class="text-[10.5px] text-[#8d98a6] text-center py-1.5">مقصد سفارشی (آپارات، توییچ، سرور اختصاصی...) ثبت نشده است.</p>';
    return;
  }

  list.innerHTML = customDestinations
    .map(
      (d, idx) => `
      <div class="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#11161d]/85 border border-white/[0.08]">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <label class="apple-toggle apple-toggle-dark shrink-0" title="فعال/غیرفعال کردن">
            <input type="checkbox" class="apple-toggle-input custom-dest-toggle" data-idx="${idx}" ${d.enabled ? 'checked' : ''}>
            <span class="apple-toggle-track"><span class="apple-toggle-thumb"></span></span>
          </label>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-[11.5px] font-bold text-white truncate">${escapeHtml(d.name)}</span>
              <span data-custom-status="${escapeHtml(d.id)}" class="px-2 py-0.5 rounded-full text-[9.5px] font-bold bg-white/10 text-[#c2cbd5]">${d.enabled ? 'آماده' : 'غیرفعال'}</span>
            </div>
            <span dir="ltr" class="text-[9.5px] font-mono-code text-[#8d98a6] truncate block max-w-[260px]">${escapeHtml(d.streamUrl)}${d.useProxy ? ' • پروکسی' : ' • مستقیم'}</span>
          </div>
        </div>
        <button type="button" class="custom-dest-delete px-2 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500 text-rose-300 hover:text-white text-[10px] font-bold transition-colors" data-idx="${idx}">حذف</button>
      </div>
    `
    )
    .join('');

  list.querySelectorAll('.custom-dest-toggle').forEach((chk) => {
    chk.addEventListener('change', async () => {
      const idx = parseInt(chk.getAttribute('data-idx'), 10);
      const d = customDestinations[idx];
      if (!d) return;
      d.enabled = chk.checked;
      saveCustomDests();
      const st = statusGetter();
      if (st === 'live' || st === 'connecting' || st === 'failover') {
        try {
          const res = await fetch('/api/destination/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...d, key: d.id })
          });
          const data = await res.json();
          if (data.success) showToast(data.message, 'success');
          else showToast(data.message || 'خطا در تغییر مقصد سفارشی.', 'error');
        } catch (_) {}
      }
    });
  });

  list.querySelectorAll('.custom-dest-delete').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = parseInt(btn.getAttribute('data-idx'), 10);
      const d = customDestinations[idx];
      if (!d) return;
      if (d.enabled && (statusGetter() === 'live' || statusGetter() === 'failover')) {
        await fetch('/api/destination/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...d, key: d.id, enabled: false })
        }).catch(() => {});
      }
      customDestinations.splice(idx, 1);
      saveCustomDests();
      renderCustomDestinations();
      showToast(`مقصد «${d.name}» حذف شد.`, 'info');
    });
  });
}

function initCustomDestinationsUI() {
  renderCustomDestinations();
  const addBtn = document.getElementById('addCustomDestBtn');
  const form = document.getElementById('customDestForm');
  const saveBtn = document.getElementById('saveCustomDestBtn');
  const cancelBtn = document.getElementById('cancelCustomDestBtn');
  const nameIn = document.getElementById('customDestName');
  const urlIn = document.getElementById('customDestUrl');
  const keyIn = document.getElementById('customDestKey');
  const proxyIn = document.getElementById('customDestProxy');

  if (addBtn && form) {
    addBtn.addEventListener('click', () => form.classList.toggle('hidden'));
  }
  if (cancelBtn && form) {
    cancelBtn.addEventListener('click', () => form.classList.add('hidden'));
  }
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const name = (nameIn?.value || '').trim();
      const streamUrl = (urlIn?.value || '').trim();
      const streamKey = (keyIn?.value || '').trim();
      if (!name || !streamUrl || !streamKey) {
        showToast('نام، آدرس RTMP و کلید پخش الزامی است.', 'warning');
        return;
      }
      const newDest = {
        id: `custom_${Date.now()}`,
        name,
        streamUrl,
        streamKey,
        useProxy: Boolean(proxyIn?.checked),
        enabled: true
      };
      customDestinations.push(newDest);
      saveCustomDests();
      renderCustomDestinations();
      if (nameIn) nameIn.value = '';
      if (urlIn) urlIn.value = '';
      if (keyIn) keyIn.value = '';
      if (form) form.classList.add('hidden');

      const st = statusGetter();
      if (st === 'live' || st === 'connecting' || st === 'failover') {
        try {
          const res = await fetch('/api/destination/toggle', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...newDest, key: newDest.id })
          });
          const data = await res.json();
          if (data.success) showToast(data.message, 'success');
        } catch (_) {}
      } else {
        showToast(`مقصد «${name}» اضافه شد.`, 'success');
      }
    });
  }
}

// ====================== Replay Buffer Save ======================
async function triggerReplaySave(secondsOverride) {
  const seconds = parseInt(secondsOverride || proSettings.replaySeconds || 30, 10) || 30;
  const st = statusGetter();
  if (st !== 'live' && st !== 'failover') {
    showToast('برای ذخیره Replay، استریم لایو باید فعال باشد.', 'warning');
    return;
  }
  const btn = document.getElementById('saveReplayBtn');
  if (btn) btn.disabled = true;
  try {
    const res = await fetch('/api/replay/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seconds })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`${data.message} (${data.sizeMb} MB)`, 'success', {
        text: 'دانلود',
        href: `/api/recordings/download/${encodeURIComponent(data.filename)}`
      });
      onRefreshRecordings();
    } else {
      showToast(data.message || 'خطا در ذخیره Replay.', 'error');
    }
  } catch (err) {
    showToast(`خطا: ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ====================== Hotkeys Controller & Cheatsheet ======================
function openHotkeysModal(show) {
  const m = document.getElementById('hotkeysModal');
  if (!m) return;
  m.classList.toggle('hidden', !show);
}

function initHotkeys() {
  document.getElementById('openHotkeysBtn')?.addEventListener('click', () => openHotkeysModal(true));
  document.getElementById('closeHotkeysBtn')?.addEventListener('click', () => openHotkeysModal(false));
  document.getElementById('hotkeysModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'hotkeysModal') openHotkeysModal(false);
  });

  document.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    if (e.key === 'Escape') {
      openHotkeysModal(false);
      return;
    }
    if (isTyping) return;

    if (e.key === '?' || e.key === 'F1') {
      e.preventDefault();
      openHotkeysModal(true);
      return;
    }

    if (!e.altKey) return;
    const k = e.key.toLowerCase();

    if (k === 'm') {
      e.preventDefault();
      const next = !proSettings.audioMuted;
      syncMuteButtons(next);
      pushLiveAudioUpdate({ muted: next });
    } else if (k === 'r') {
      e.preventDefault();
      document.getElementById('instantRecordBtn')?.click();
    } else if (k === 'b') {
      e.preventDefault();
      triggerReplaySave();
    } else if (k === 's') {
      e.preventDefault();
      const st = statusGetter();
      if (st === 'live' || st === 'connecting' || st === 'failover') {
        document.getElementById('stopBtn')?.click();
      } else {
        document.getElementById('startBtn')?.click();
      }
    } else if (k === 'enter') {
      e.preventDefault();
      document.getElementById('studioTakeFadeBtn')?.click();
    } else if (/^[1-5]$/.test(k)) {
      e.preventDefault();
      const idx = parseInt(k, 10) - 1;
      if (typeof onSceneSwitchRequest === 'function') {
        onSceneSwitchRequest(idx);
      }
    }
  });
}

// ====================== Hydrate & Bind All Pro Controls ======================
export function initProFeatures() {
  loadState();

  // Hardware Encoder select
  const encSel = document.getElementById('hwEncoderSelect');
  if (encSel) {
    encSel.addEventListener('change', () => {
      proSettings.encoder = encSel.value || 'auto';
      saveProSettings();
      showToast('انکودر انتخاب شد (در شروع یا بازنشانی بعدی اعمال می‌شود).', 'info');
    });
  }
  loadHardwareEncoders();

  // Capture device picker
  loadCaptureDevices();
  document.getElementById('refreshDevicesBtn')?.addEventListener('click', () => {
    loadCaptureDevices();
    showToast('لیست وب‌کم‌ها و میکروفون‌ها بروز شد.', 'info');
  });

  const capModeSel = document.getElementById('captureModeSelect');
  const capCamRow = document.getElementById('captureWebcamRow');
  if (capModeSel) {
    capModeSel.value = proSettings.captureMode || 'desktop';
    if (capCamRow) capCamRow.classList.toggle('hidden', capModeSel.value !== 'webcam');
    capModeSel.addEventListener('change', () => {
      proSettings.captureMode = capModeSel.value;
      if (capCamRow) capCamRow.classList.toggle('hidden', capModeSel.value !== 'webcam');
      saveProSettings();
    });
  }
  document.getElementById('captureVideoSelect')?.addEventListener('change', (e) => {
    proSettings.captureVideoDevice = e.target.value;
    saveProSettings();
  });
  document.getElementById('captureAudioSelect')?.addEventListener('change', (e) => {
    proSettings.captureAudioDevice = e.target.value;
    saveProSettings();
  });

  // Local Media Upload
  const mediaInput = document.getElementById('localMediaFileInput');
  const mediaLabel = document.getElementById('localMediaFileLabel');
  const mediaLoopChk = document.getElementById('localMediaLoopCheckbox');
  if (mediaLabel && proSettings.localMediaOriginalName) {
    mediaLabel.textContent = proSettings.localMediaOriginalName;
  }
  if (mediaLoopChk) {
    mediaLoopChk.checked = proSettings.localMediaLoop !== false;
    mediaLoopChk.addEventListener('change', () => {
      proSettings.localMediaLoop = mediaLoopChk.checked;
      saveProSettings();
    });
  }
  if (mediaInput) {
    mediaInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('media', file);
      if (mediaLabel) mediaLabel.textContent = 'در حال بارگذاری...';
      try {
        const res = await fetch('/api/upload-media', { method: 'POST', body: fd });
        const data = await res.json();
        if (data.success) {
          proSettings.localMediaFile = data.filename;
          proSettings.localMediaOriginalName = `${data.originalName} (${data.sizeMb} MB)`;
          if (mediaLabel) mediaLabel.textContent = proSettings.localMediaOriginalName;
          saveProSettings();
          showToast('فایل ویدیوی محلی آماده پخش است.', 'success');
        } else {
          if (mediaLabel) mediaLabel.textContent = 'خطا در بارگذاری';
          showToast(data.message || 'خطا در بارگذاری ویدیو.', 'error');
        }
      } catch (err) {
        showToast(`خطا: ${err.message}`, 'error');
      }
    });
  }

  // Failover / Standby Slate
  const foChk = document.getElementById('failoverEnabledCheckbox');
  const foColor = document.getElementById('failoverBgColorInput');
  const foImgInput = document.getElementById('failoverImageInput');
  const foImgLabel = document.getElementById('failoverImageLabel');
  if (foChk) {
    foChk.checked = proSettings.failoverEnabled !== false;
    foChk.addEventListener('change', () => {
      proSettings.failoverEnabled = foChk.checked;
      saveProSettings();
    });
  }
  if (foColor) {
    foColor.value = proSettings.failoverBgColor || '#0e1318';
    foColor.addEventListener('change', () => {
      proSettings.failoverBgColor = foColor.value;
      saveProSettings();
    });
  }
  if (foImgInput) {
    foImgInput.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const fd = new FormData();
      fd.append('overlay', f);
      try {
        const res = await fetch('/api/upload-overlay', { method: 'POST', body: fd });
        const data = await res.json();
        if (data.success) {
          proSettings.failoverImage = data.filename;
          if (foImgLabel) foImgLabel.textContent = f.name;
          saveProSettings();
          showToast('تصویر پرده پشتیبان ذخیره شد.', 'success');
        }
      } catch (_) {}
    });
  }

  // Audio Mixer & Filters
  syncMuteButtons(Boolean(proSettings.audioMuted));
  ['quickMuteBtn', 'mixerMuteBtn'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => {
      const next = !proSettings.audioMuted;
      syncMuteButtons(next);
      pushLiveAudioUpdate({ muted: next });
    });
  });

  const gainSel = document.getElementById('audioGainSelect');
  const delayInput = document.getElementById('audioDelayMsInput');
  const loudnormChk = document.getElementById('audioLoudnormCheckbox');
  const limiterChk = document.getElementById('audioLimiterCheckbox');
  const applyAudioBtn = document.getElementById('applyAudioFiltersBtn');

  if (gainSel) gainSel.value = proSettings.audioGain || '100%';
  if (delayInput) delayInput.value = String(proSettings.audioDelayMs || 0);
  if (loudnormChk) loudnormChk.checked = Boolean(proSettings.audioLoudnorm);
  if (limiterChk) limiterChk.checked = proSettings.audioLimiter !== false;

  applyAudioBtn?.addEventListener('click', () => {
    pushLiveAudioUpdate({
      gain: gainSel ? gainSel.value : '100%',
      delayMs: delayInput ? parseInt(delayInput.value, 10) || 0 : 0,
      loudnorm: loudnormChk ? loudnormChk.checked : false,
      limiter: limiterChk ? limiterChk.checked : true
    });
  });

  // Safe Recording Auto-Split
  const splitSel = document.getElementById('autoSplitMinutesSelect');
  if (splitSel) {
    splitSel.value = String(proSettings.autoSplitMinutes || 0);
    splitSel.addEventListener('change', () => {
      proSettings.autoSplitMinutes = parseInt(splitSel.value, 10) || 0;
      saveProSettings();
    });
  }

  // Replay Buffer
  const repSel = document.getElementById('replaySecondsSelect');
  if (repSel) {
    repSel.value = String(proSettings.replaySeconds || 30);
    repSel.addEventListener('change', () => {
      proSettings.replaySeconds = parseInt(repSel.value, 10) || 30;
      saveProSettings();
    });
  }
  document.getElementById('saveReplayBtn')?.addEventListener('click', () => triggerReplaySave());
  document.getElementById('quickReplayBtn')?.addEventListener('click', () => triggerReplaySave());

  // Studio Mode Controls
  const studioChk = document.getElementById('studioModeCheckbox');
  const studioBar = document.getElementById('studioModeBar');
  if (studioChk) {
    studioChk.checked = Boolean(proSettings.studioMode);
    if (studioBar) studioBar.classList.toggle('hidden', !studioChk.checked);
    studioChk.addEventListener('change', () => {
      proSettings.studioMode = studioChk.checked;
      if (studioBar) studioBar.classList.toggle('hidden', !studioChk.checked);
      saveProSettings();
      showToast(studioChk.checked ? 'حالت استودیو (Preview / Program) فعال شد.' : 'حالت مستقیم سکانس‌ها فعال شد.', 'info');
    });
  }
  document.getElementById('studioTakeCutBtn')?.addEventListener('click', async () => {
    const cfg = configGetter();
    const res = await fetch('/api/scene/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scene: cfg.activeSceneId || 'scene_live', config: cfg, transition: 'cut' })
    }).then((r) => r.json()).catch(() => null);
    if (res && res.success) showToast(res.message, 'success');
  });
  document.getElementById('studioTakeFadeBtn')?.addEventListener('click', async () => {
    const cfg = configGetter();
    const res = await fetch('/api/scene/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scene: cfg.activeSceneId || 'scene_live', config: cfg, transition: 'fade' })
    }).then((r) => r.json()).catch(() => null);
    if (res && res.success) showToast(res.message, 'success');
  });

  initCustomDestinationsUI();
  initHotkeys();
}
