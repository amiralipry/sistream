// Live Phone HLS Preview & Recordings Archive Modal
import { showToast, showConfirmModal, escapeHtml } from './ui.js';

const previewVideo = document.getElementById('previewVideo');
const playerWrapper = document.getElementById('playerWrapper');
const twPreviewMask = document.getElementById('twPreviewMask');
const playerPlaceholder = document.getElementById('playerPlaceholder');
const placeholderTitle = document.getElementById('placeholderTitle');
const placeholderDesc = document.getElementById('placeholderDesc');
const phoneAspectTag = document.getElementById('phoneAspectTag');
const phoneOrientationTag = document.getElementById('phoneOrientationTag');
const phoneDevice = document.getElementById('phoneDevice');
const rotatePhoneBtn = document.getElementById('rotatePhoneBtn');
const rotatePhoneBtnLabel = document.getElementById('rotatePhoneBtnLabel');
const phoneLiveClock = document.getElementById('phoneLiveClock');
const togglePreviewCheckbox = document.getElementById('togglePreviewCheckbox');
const unmuteBtn = document.getElementById('unmuteBtn');
const forceReloadPreviewBtn = document.getElementById('forceReloadPreviewBtn');
const fullscreenPreviewBtn = document.getElementById('fullscreenPreviewBtn');
const fsEnterIcon = document.getElementById('fsEnterIcon');
const fsExitIcon = document.getElementById('fsExitIcon');
const videoWidthInput = document.getElementById('videoWidth');
const videoHeightInput = document.getElementById('videoHeight');

const recordingsList = document.getElementById('recordingsList');
const refreshRecordingsBtn = document.getElementById('refreshRecordingsBtn');
const recordingModal = document.getElementById('recordingModal');
const modalVideoPlayer = document.getElementById('modalVideoPlayer');
const modalVideoTitle = document.getElementById('modalVideoTitle');
const modalVideoSubtitle = document.getElementById('modalVideoSubtitle');
const modalDownloadBtn = document.getElementById('modalDownloadBtn');
const closeModalBtn = document.getElementById('closeModalBtn');
const modalCloseActionBtn = document.getElementById('modalCloseActionBtn');

let hlsInstance = null;
let hlsRetryTimer = null;
let statusGetter = () => 'idle';
let previewMode = 'studio'; // 'studio' | 'telewebion'
let externalPreviewUrl = '';
let externalPreviewLabel = '';
let onExternalPreviewChange = () => {};
let twMaskState = {
  enabled: true,
  rect: { wPct: 4.4, hPct: 5.0, rightPct: 1.5, bottomPct: 2.4 }
};

export function setTelewebionMaskConfig(enabled, rect) {
  twMaskState.enabled = Boolean(enabled);
  if (rect && typeof rect === 'object') {
    twMaskState.rect = {
      wPct: parseFloat(rect.wPct ?? 4.4) || 4.4,
      hPct: parseFloat(rect.hPct ?? 5.0) || 5.0,
      rightPct: parseFloat(rect.rightPct ?? 1.5) || 1.5,
      bottomPct: parseFloat(rect.bottomPct ?? 2.4) || 2.4
    };
  }
  applyTelewebionPreviewMask();
}

function applyTelewebionPreviewMask() {
  if (!twPreviewMask || !previewVideo || !playerWrapper) return;
  if (
    previewMode !== 'telewebion' ||
    !twMaskState.enabled ||
    !previewVideo.videoWidth ||
    !previewVideo.videoHeight
  ) {
    twPreviewMask.classList.add('hidden');
    return;
  }

  const wrapW = previewVideo.clientWidth || playerWrapper.clientWidth;
  const wrapH = previewVideo.clientHeight || playerWrapper.clientHeight;
  if (!wrapW || !wrapH) {
    twPreviewMask.classList.add('hidden');
    return;
  }

  const videoRatio = previewVideo.videoWidth / previewVideo.videoHeight;
  const wrapRatio = wrapW / wrapH;

  let renderW = wrapW;
  let renderH = wrapH;
  let offsetX = 0;
  let offsetY = 0;

  if (videoRatio > wrapRatio) {
    renderW = wrapW;
    renderH = wrapW / videoRatio;
    offsetY = (wrapH - renderH) / 2;
  } else {
    renderH = wrapH;
    renderW = wrapH * videoRatio;
    offsetX = (wrapW - renderW) / 2;
  }

  const { wPct, hPct, rightPct, bottomPct } = twMaskState.rect;
  const maskW = renderW * (wPct / 100);
  const maskH = renderH * (hPct / 100);
  const left = offsetX + renderW * (1 - rightPct / 100 - wPct / 100);
  const top = offsetY + renderH * (1 - bottomPct / 100 - hPct / 100);

  twPreviewMask.style.width = `${Math.max(4, maskW)}px`;
  twPreviewMask.style.height = `${Math.max(4, maskH)}px`;
  twPreviewMask.style.left = `${left}px`;
  twPreviewMask.style.top = `${top}px`;
  twPreviewMask.classList.remove('hidden');
}

export function bindStatusGetter(fn) {
  statusGetter = fn;
}

export function bindExternalPreviewChangeCallback(fn) {
  onExternalPreviewChange = fn;
}

export function getPreviewMode() {
  return previewMode;
}

export function isHlsActive() {
  return Boolean(hlsInstance);
}

export function isPreviewEnabled() {
  return !togglePreviewCheckbox || togglePreviewCheckbox.checked;
}

const PHONE_ORIENT_KEY = 'pryst_phone_orientation';
let isPhoneLandscape = false;

function applyPhoneOrientation(landscape, { persist = false } = {}) {
  isPhoneLandscape = Boolean(landscape);
  if (phoneDevice) {
    phoneDevice.classList.toggle('is-landscape', isPhoneLandscape);
  }
  if (rotatePhoneBtn) {
    rotatePhoneBtn.classList.toggle('is-landscape', isPhoneLandscape);
    rotatePhoneBtn.setAttribute('aria-pressed', String(isPhoneLandscape));
  }
  if (rotatePhoneBtnLabel) {
    rotatePhoneBtnLabel.textContent = isPhoneLandscape ? 'عمودی' : 'افقی';
  }
  if (phoneOrientationTag) {
    phoneOrientationTag.textContent = isPhoneLandscape ? 'افقی' : 'عمودی';
  }
  if (previewVideo) {
    const w = parseInt(videoWidthInput?.value, 10) || 720;
    const h = parseInt(videoHeightInput?.value, 10) || 1280;
    if (previewMode === 'telewebion') {
      previewVideo.classList.toggle('is-contain', !isPhoneLandscape);
    } else {
      const ratioMismatch = (w > h && !isPhoneLandscape) || (w < h && isPhoneLandscape);
      previewVideo.classList.toggle('is-contain', ratioMismatch);
    }
  }
  if (persist) {
    try {
      localStorage.setItem(PHONE_ORIENT_KEY, isPhoneLandscape ? 'landscape' : 'portrait');
    } catch (_) {}
  }
  // Re-align telewebion preview mask after rotation transition settles
  setTimeout(applyTelewebionPreviewMask, 460);
}

export function updatePlayerAspectRatio() {
  if (previewMode === 'telewebion') {
    if (previewVideo) previewVideo.classList.toggle('is-contain', !isPhoneLandscape);
    if (phoneAspectTag) {
      phoneAspectTag.textContent = externalPreviewLabel || 'تلوبیون (۱۶:۹ زنده)';
    }
    return;
  }

  const w = parseInt(videoWidthInput?.value, 10) || 720;
  const h = parseInt(videoHeightInput?.value, 10) || 1280;
  if (previewVideo) {
    const ratioMismatch = (w > h && !isPhoneLandscape) || (w < h && isPhoneLandscape);
    previewVideo.classList.toggle('is-contain', ratioMismatch);
  }
  if (phoneAspectTag) {
    phoneAspectTag.textContent = w < h ? `${w}×${h} (عمودی ۹:۱۶)` : `${w}×${h} (افقی ۱۶:۹)`;
  }
}

export function startPhoneClock() {
  const tick = () => {
    if (phoneLiveClock) {
      phoneLiveClock.textContent = new Date().toLocaleTimeString('fa-IR', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
    }
  };
  tick();
  setInterval(tick, 1000);
}

export function hidePlaceholder() {
  if (playerPlaceholder) {
    playerPlaceholder.style.display = 'none';
    playerPlaceholder.classList.add('opacity-0', 'pointer-events-none');
  }
}

export function showPlaceholder(title, desc) {
  if (playerPlaceholder) {
    playerPlaceholder.style.display = 'flex';
    playerPlaceholder.classList.remove('opacity-0', 'pointer-events-none');
  }
  if (placeholderTitle && title) placeholderTitle.textContent = title;
  if (placeholderDesc && desc) placeholderDesc.textContent = desc;
}

async function checkHlsStreamReady() {
  try {
    const res = await fetch(`/preview/stream.m3u8?t=${Date.now()}`, { method: 'HEAD', cache: 'no-store' });
    return res.ok;
  } catch (_) {
    return false;
  }
}

export async function initHlsPreview() {
  if (!isPreviewEnabled()) {
    destroyHlsPreview();
    return;
  }

  // Starting studio relay preview exits external Telewebion monitor mode
  if (previewMode === 'telewebion') {
    previewMode = 'studio';
    externalPreviewUrl = '';
    externalPreviewLabel = '';
    onExternalPreviewChange(false);
    applyTelewebionPreviewMask();
  }

  updatePlayerAspectRatio();
  if (previewVideo) previewVideo.muted = true;

  const currentStatus = statusGetter();
  const ready = await checkHlsStreamReady();
  if (!ready && (currentStatus === 'live' || currentStatus === 'connecting')) {
    if (hlsRetryTimer) clearTimeout(hlsRetryTimer);
    hlsRetryTimer = setTimeout(initHlsPreview, 1200);
    return;
  }

  const streamSrc = `/preview/stream.m3u8?t=${Date.now()}`;

  if (window.Hls && window.Hls.isSupported()) {
    if (hlsInstance) {
      hlsInstance.destroy();
      hlsInstance = null;
    }

    hlsInstance = new window.Hls({
      lowLatencyMode: true,
      backBufferLength: 4,
      liveSyncDurationCount: 2,
      liveMaxLatencyDurationCount: 3,
      manifestLoadingMaxRetry: 12,
      manifestLoadingRetryDelay: 1000,
      levelLoadingMaxRetry: 12,
      levelLoadingRetryDelay: 1000
    });

    hlsInstance.loadSource(streamSrc);
    hlsInstance.attachMedia(previewVideo);

    hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
      previewVideo.play().catch(() => {});
      hidePlaceholder();
      if (unmuteBtn) unmuteBtn.classList.remove('hidden');
    });

    hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
      if (data.fatal) {
        const st = statusGetter();
        switch (data.type) {
          case window.Hls.ErrorTypes.NETWORK_ERROR:
            if (hlsRetryTimer) clearTimeout(hlsRetryTimer);
            hlsRetryTimer = setTimeout(() => {
              if (hlsInstance && previewMode === 'studio' && (statusGetter() === 'live' || statusGetter() === 'connecting')) {
                hlsInstance.startLoad();
              }
            }, 1500);
            break;
          case window.Hls.ErrorTypes.MEDIA_ERROR:
            hlsInstance.recoverMediaError();
            break;
          default:
            if (st !== 'live' && st !== 'connecting') {
              destroyHlsPreview();
            }
            break;
        }
      }
    });
  } else if (previewVideo && previewVideo.canPlayType('application/vnd.apple.mpegurl')) {
    previewVideo.src = streamSrc;
    previewVideo.addEventListener(
      'loadedmetadata',
      () => {
        previewVideo.play().catch(() => {});
        hidePlaceholder();
        if (unmuteBtn) unmuteBtn.classList.remove('hidden');
      },
      { once: true }
    );
  }
}

export function startExternalPreview(proxyUrl, channelLabel = 'تلوبیون زنده') {
  if (!proxyUrl) return;

  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (hlsRetryTimer) {
    clearTimeout(hlsRetryTimer);
    hlsRetryTimer = null;
  }

  previewMode = 'telewebion';
  externalPreviewUrl = proxyUrl;
  externalPreviewLabel = channelLabel;
  onExternalPreviewChange(true);

  if (togglePreviewCheckbox) togglePreviewCheckbox.checked = true;
  updatePlayerAspectRatio();

  showPlaceholder('در حال اتصال به تلوبیون...', `در حال دریافت پخش زنده ${channelLabel}...`);

  if (previewVideo) {
    previewVideo.muted = true;
  }

  const streamSrc = proxyUrl.includes('?') ? `${proxyUrl}&_t=${Date.now()}` : `${proxyUrl}?_t=${Date.now()}`;

  if (window.Hls && window.Hls.isSupported()) {
    hlsInstance = new window.Hls({
      lowLatencyMode: false,
      backBufferLength: 10,
      maxBufferLength: 16,
      liveSyncDurationCount: 3,
      liveMaxLatencyDurationCount: 7,
      manifestLoadingMaxRetry: 8,
      manifestLoadingRetryDelay: 1200,
      fragLoadingMaxRetry: 6,
      fragLoadingRetryDelay: 1000
    });

    hlsInstance.loadSource(streamSrc);
    hlsInstance.attachMedia(previewVideo);

    hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
      previewVideo.play().catch(() => {});
      hidePlaceholder();
      if (unmuteBtn) unmuteBtn.classList.remove('hidden');
    });

    hlsInstance.on(window.Hls.Events.ERROR, (_, data) => {
      if (data.fatal && previewMode === 'telewebion') {
        switch (data.type) {
          case window.Hls.ErrorTypes.NETWORK_ERROR:
            if (hlsRetryTimer) clearTimeout(hlsRetryTimer);
            hlsRetryTimer = setTimeout(() => {
              if (hlsInstance && previewMode === 'telewebion') {
                hlsInstance.startLoad();
              }
            }, 1800);
            break;
          case window.Hls.ErrorTypes.MEDIA_ERROR:
            hlsInstance.recoverMediaError();
            break;
          default:
            showPlaceholder('خطا در پخش تلوبیون', 'پخش این شبکه متوقف شد. دکمه تازه‌سازی را بزنید یا کیفیت دیگری انتخاب کنید.');
            break;
        }
      }
    });
  } else if (previewVideo && previewVideo.canPlayType('application/vnd.apple.mpegurl')) {
    previewVideo.src = streamSrc;
    previewVideo.addEventListener(
      'loadedmetadata',
      () => {
        previewVideo.play().catch(() => {});
        hidePlaceholder();
        if (unmuteBtn) unmuteBtn.classList.remove('hidden');
      },
      { once: true }
    );
  }
}

export function stopExternalPreview() {
  const wasExternal = previewMode === 'telewebion';
  previewMode = 'studio';
  externalPreviewUrl = '';
  externalPreviewLabel = '';
  if (wasExternal) {
    onExternalPreviewChange(false);
    destroyHlsPreview();
    updatePlayerAspectRatio();
  }
}

export function destroyHlsPreview() {
  if (hlsInstance) {
    hlsInstance.destroy();
    hlsInstance = null;
  }
  if (hlsRetryTimer) {
    clearTimeout(hlsRetryTimer);
    hlsRetryTimer = null;
  }
  if (previewVideo) {
    previewVideo.pause();
    previewVideo.removeAttribute('src');
    previewVideo.load();
  }
  showPlaceholder(
    'پخش زنده غیرفعال است',
    'برای پخش پیش‌نمایش در موبایل، آدرس ورودی یا کانال تلوبیون را مشخص کنید.'
  );
  if (unmuteBtn) unmuteBtn.classList.add('hidden');
  applyTelewebionPreviewMask();
}

// ====================== Recordings List & In-Browser Modal ======================
export async function fetchRecordings() {
  if (!recordingsList) return;
  try {
    const res = await fetch('/api/recordings');
    const data = await res.json();
    if (data.success && Array.isArray(data.recordings)) {
      if (data.recordings.length === 0) {
        recordingsList.innerHTML =
          '<span class="text-slate-400 block text-center py-2">فایل ضبط‌شده‌ای وجود ندارد.</span>';
      } else {
        recordingsList.innerHTML = data.recordings
          .map((r) => {
            const dateStr = new Date(r.createdAt || r.mtime).toLocaleDateString('fa-IR', {
              month: 'numeric',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            });

            return `
              <div class="flex flex-wrap sm:flex-nowrap items-center justify-between p-2.5 rounded-2xl bg-[#f3f5f8] hover:bg-white border border-[#e1e5eb] gap-2.5 transition-colors">
                <div class="min-w-0 flex-1 space-y-0.5">
                  <span dir="ltr" class="font-mono-code font-bold text-[11.5px] text-[#0e1318] block truncate text-left" title="${escapeHtml(r.filename)}">${escapeHtml(r.filename)}</span>
                  <div class="flex items-center gap-2 text-[10.5px] text-[#737d8c] font-medium">
                    <span dir="ltr" class="font-mono-code font-bold text-[#0e1318] bg-[#85ced1]/70 px-2 py-0.5 rounded-full">${r.sizeMb} MB</span>
                    <span>${dateStr}</span>
                  </div>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-rec-play="${encodeURIComponent(r.filename)}"
                    data-rec-size="${r.sizeMb} MB"
                    class="btn-brand-emerald px-3 py-1 rounded-full text-[11px] font-bold flex items-center gap-1"
                    title="پخش ویدیو در مرورگر"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
                    </svg>
                    <span>پخش</span>
                  </button>

                  <a
                    href="/api/recordings/download/${encodeURIComponent(r.filename)}"
                    download
                    class="btn-brand-primary px-3 py-1 rounded-full text-[11px] font-bold text-white flex items-center gap-1"
                    title="دانلود فایل"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                    <span>دانلود</span>
                  </a>

                  <button
                    type="button"
                    data-rec-delete="${encodeURIComponent(r.filename)}"
                    class="btn-brand-rose p-1.5 rounded-full text-[11px] font-bold text-white"
                    title="حذف فایل"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
              </div>
            `;
          })
          .join('');
      }
    }
  } catch (_) {}
}

function openRecordingModal(encodedFilename, sizeInfo) {
  if (!recordingModal) return;
  const filename = decodeURIComponent(encodedFilename);
  if (modalVideoTitle) modalVideoTitle.textContent = filename;
  if (modalVideoSubtitle) modalVideoSubtitle.textContent = sizeInfo ? `حجم فایل: ${sizeInfo}` : '';
  if (modalDownloadBtn) modalDownloadBtn.href = `/api/recordings/download/${encodedFilename}`;
  if (modalVideoPlayer) {
    modalVideoPlayer.src = `/recordings/${encodedFilename}`;
    recordingModal.classList.remove('hidden');
    modalVideoPlayer.play().catch(() => {});
  }
}

function closeRecordingModal() {
  if (!recordingModal) return;
  if (modalVideoPlayer) {
    modalVideoPlayer.pause();
    modalVideoPlayer.removeAttribute('src');
    modalVideoPlayer.load();
  }
  recordingModal.classList.add('hidden');
}

export function initPreviewAndRecordings() {
  startPhoneClock();

  try {
    const savedOrient = localStorage.getItem(PHONE_ORIENT_KEY);
    if (savedOrient === 'landscape') {
      applyPhoneOrientation(true);
    }
  } catch (_) {}

  if (rotatePhoneBtn) {
    rotatePhoneBtn.addEventListener('click', () => {
      applyPhoneOrientation(!isPhoneLandscape, { persist: true });
    });
  }

  if (previewVideo) {
    previewVideo.addEventListener('playing', () => {
      hidePlaceholder();
      if (unmuteBtn) unmuteBtn.classList.remove('hidden');
      applyTelewebionPreviewMask();
    });
    previewVideo.addEventListener('loadedmetadata', applyTelewebionPreviewMask);
    previewVideo.addEventListener('resize', applyTelewebionPreviewMask);
  }
  window.addEventListener('resize', applyTelewebionPreviewMask);
  if (playerWrapper && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(applyTelewebionPreviewMask).observe(playerWrapper);
  }

  if (unmuteBtn) {
    unmuteBtn.addEventListener('click', () => {
      if (previewVideo) {
        previewVideo.muted = false;
        previewVideo.volume = 1.0;
      }
      unmuteBtn.classList.add('hidden');
      showToast('صدای مانیتورینگ متصل شد.', 'info');
    });
  }

  if (forceReloadPreviewBtn) {
    forceReloadPreviewBtn.addEventListener('click', () => {
      showToast('در حال تازه‌سازی فید پیش‌نمایش...', 'info');
      if (previewMode === 'telewebion' && externalPreviewUrl) {
        startExternalPreview(externalPreviewUrl, externalPreviewLabel);
      } else {
        destroyHlsPreview();
        setTimeout(initHlsPreview, 400);
      }
    });
  }

  const syncFullscreenUi = () => {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    const isFs = Boolean(fsEl && (fsEl === previewVideo || fsEl === playerWrapper));
    if (fullscreenPreviewBtn) {
      fullscreenPreviewBtn.setAttribute('aria-pressed', isFs ? 'true' : 'false');
      fullscreenPreviewBtn.title = isFs ? 'خروج از تمام صفحه' : 'تمام صفحه';
    }
    if (fsEnterIcon) fsEnterIcon.classList.toggle('hidden', isFs);
    if (fsExitIcon) fsExitIcon.classList.toggle('hidden', !isFs);
  };

  const togglePreviewFullscreen = async () => {
    const target = playerWrapper || previewVideo;
    if (!target) return;
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    try {
      if (fsEl) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else if (target.requestFullscreen) {
        await target.requestFullscreen();
      } else if (target.webkitRequestFullscreen) {
        target.webkitRequestFullscreen();
      } else if (previewVideo && previewVideo.webkitEnterFullscreen) {
        previewVideo.webkitEnterFullscreen();
      } else {
        showToast('مرورگر از حالت تمام صفحه پشتیبانی نمی‌کند.', 'warning');
      }
    } catch (_) {
      showToast('امکان باز کردن حالت تمام صفحه وجود نداشت.', 'warning');
    }
  };

  if (fullscreenPreviewBtn) {
    fullscreenPreviewBtn.addEventListener('click', togglePreviewFullscreen);
  }
  if (previewVideo) {
    previewVideo.addEventListener('dblclick', togglePreviewFullscreen);
  }
  document.addEventListener('fullscreenchange', syncFullscreenUi);
  document.addEventListener('webkitfullscreenchange', syncFullscreenUi);

  if (togglePreviewCheckbox) {
    togglePreviewCheckbox.addEventListener('change', () => {
      if (togglePreviewCheckbox.checked) {
        if (previewMode === 'telewebion' && externalPreviewUrl) {
          startExternalPreview(externalPreviewUrl, externalPreviewLabel);
        } else if (statusGetter() === 'live') {
          initHlsPreview();
        }
      } else {
        if (previewMode === 'telewebion') {
          stopExternalPreview();
        } else {
          destroyHlsPreview();
        }
      }
    });
  }

  if (recordingsList) {
    recordingsList.addEventListener('click', async (e) => {
      const playBtn = e.target.closest('[data-rec-play]');
      if (playBtn) {
        openRecordingModal(
          playBtn.getAttribute('data-rec-play'),
          playBtn.getAttribute('data-rec-size')
        );
        return;
      }

      const delBtn = e.target.closest('[data-rec-delete]');
      if (delBtn) {
        const encoded = delBtn.getAttribute('data-rec-delete');
        const ok = await showConfirmModal({
          title: 'حذف فایل ضبط‌شده',
          message: `آیا از حذف دائمی فایل «${decodeURIComponent(encoded)}» اطمینان دارید؟`,
          confirmText: 'حذف فایل',
          cancelText: 'انصراف',
          variant: 'danger'
        });
        if (!ok) return;

        try {
          const res = await fetch(`/api/recordings/${encoded}`, { method: 'DELETE' });
          const data = await res.json();
          if (data.success) {
            showToast('فایل ضبط‌شده با موفقیت حذف شد.', 'info');
            fetchRecordings();
          } else {
            showToast(data.message || 'خطا در حذف فایل.', 'error');
          }
        } catch (err) {
          showToast(`خطا در حذف فایل: ${err.message}`, 'error');
        }
      }
    });
  }

  if (closeModalBtn) closeModalBtn.addEventListener('click', closeRecordingModal);
  if (modalCloseActionBtn) modalCloseActionBtn.addEventListener('click', closeRecordingModal);
  if (recordingModal) {
    recordingModal.addEventListener('click', (e) => {
      if (e.target === recordingModal) closeRecordingModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && recordingModal && !recordingModal.classList.contains('hidden')) {
      closeRecordingModal();
    }
  });

  if (refreshRecordingsBtn) refreshRecordingsBtn.addEventListener('click', fetchRecordings);
}
