// Main Studio Controller
import {
  showToast,
  showConfirmModal,
  formatSeconds,
  colorizeLog,
  initPWA,
  initMobileNavigation,
  initChromeInteractions,
  initPasswordToggles
} from './ui.js';
import {
  bindStatusGetter,
  getPreviewMode,
  isHlsActive,
  isPreviewEnabled,
  updatePlayerAspectRatio,
  initHlsPreview,
  destroyHlsPreview,
  showPlaceholder,
  fetchRecordings,
  initPreviewAndRecordings
} from './preview.js';
import {
  bindConfigMutatedCallback,
  bindSceneAppliedLiveCallback,
  getCurrentFormConfig,
  saveActiveSettingsToStorage,
  initStudioControls,
  selectSceneByIndex
} from './studio.js';
import {
  initProFeatures,
  bindProCallbacks,
  updateProStatusUI
} from './features.js';

const srtUrlInput = document.getElementById('srtUrl');
const destRubikaStatusBadge = document.getElementById('destRubikaStatusBadge');
const destInstaStatusBadge = document.getElementById('destInstaStatusBadge');
const destYouTubeStatusBadge = document.getElementById('destYouTubeStatusBadge');

const startBtn = document.getElementById('startBtn');
const startBtnText = document.getElementById('startBtnText');
const stopBtn = document.getElementById('stopBtn');
const restartLiveBtn = document.getElementById('restartLiveBtn');

const ffmpegBadge = document.getElementById('ffmpegBadge');
const ffmpegDot = document.getElementById('ffmpegDot');
const ffmpegText = document.getElementById('ffmpegText');
const statusPill = document.getElementById('statusPill');
const statusPing = document.getElementById('statusPing');
const statusDot = document.getElementById('statusDot');
const statusLabel = document.getElementById('statusLabel');

const statUptime = document.getElementById('statUptime');
const statFps = document.getElementById('statFps');
const statBitrate = document.getElementById('statBitrate');
const statDrop = document.getElementById('statDrop');
const detailedStatusText = document.getElementById('detailedStatusText');

const instantRecordBtn = document.getElementById('instantRecordBtn');
const instantRecordBtnText = document.getElementById('instantRecordBtnText');
const manualRecordBadge = document.getElementById('manualRecordBadge');
const manualRecordTimer = document.getElementById('manualRecordTimer');

const terminalBox = document.getElementById('terminalBox');
const autoScrollCheckbox = document.getElementById('autoScrollCheckbox');
const copyLogsBtn = document.getElementById('copyLogsBtn');
const copyLogsText = document.getElementById('copyLogsText');
const clearLogsBtn = document.getElementById('clearLogsBtn');
const logCountBadge = document.getElementById('logCountBadge');

let currentStatus = 'idle';
let previousStatus = 'idle';
let isManualRecordingActive = false;
let lastLogSignature = '';

function syncHealthRailsAndDots(data) {
  const rOn = Boolean(document.getElementById('destRubikaEnable')?.checked);
  const iOn = Boolean(document.getElementById('destInstaEnable')?.checked);
  const yOn = Boolean(document.getElementById('destYouTubeEnable')?.checked);
  const activeCount = [rOn, iOn, yOn].filter(Boolean).length;

  const dotRubika = document.getElementById('dotRubika');
  const dotInsta = document.getElementById('dotInsta');
  const dotYouTube = document.getElementById('dotYouTube');
  if (dotRubika) dotRubika.classList.toggle('is-lime', rOn);
  if (dotInsta) dotInsta.classList.toggle('is-lime', iOn);
  if (dotYouTube) dotYouTube.classList.toggle('is-lime', yOn);

  const railDestFill = document.getElementById('railDestinationsFill');
  const railDestLabel = document.getElementById('railDestLabel');
  if (railDestFill) railDestFill.style.width = `${Math.round((activeCount / 3) * 100)}%`;
  if (railDestLabel) railDestLabel.textContent = `${activeCount} / 3`;

  const railStabilityFill = document.getElementById('railStabilityFill');
  const railFeedLabel = document.getElementById('railFeedLabel');
  const railBitrateFill = document.getElementById('railBitrateFill');
  const railBitrateLabel = document.getElementById('railBitrateLabel');

  if (data) {
    const fps = parseFloat(data.stats?.fps) || 0;
    const drops = parseInt(data.stats?.drop, 10) || 0;
    if (railStabilityFill && railFeedLabel) {
      if (data.state === 'live') {
        const stability = Math.max(25, Math.min(100, 100 - Math.min(drops, 60)));
        railStabilityFill.style.width = `${stability}%`;
        railFeedLabel.textContent = 'زنده';
      } else if (data.state === 'connecting') {
        railStabilityFill.style.width = '55%';
        railFeedLabel.textContent = 'در حال اتصال';
      } else if (data.state === 'error') {
        railStabilityFill.style.width = '18%';
        railFeedLabel.textContent = 'خطا';
      } else {
        railStabilityFill.style.width = '72%';
        railFeedLabel.textContent = 'آماده';
      }
    }
    if (railBitrateFill && railBitrateLabel) {
      if (data.state === 'live' && fps > 0) {
        const ratio = Math.max(20, Math.min(100, Math.round((fps / 30) * 100)));
        railBitrateFill.style.width = `${ratio}%`;
        railBitrateLabel.textContent = `${ratio}%`;
      } else {
        railBitrateFill.style.width = data.state === 'connecting' ? '42%' : '22%';
        railBitrateLabel.textContent = data.state === 'connecting' ? '...' : '0%';
      }
    }
  }
}

function updatePlatformBadge(badgeEl, status) {
  if (!badgeEl) return;
  if (status === 'live') {
    badgeEl.className =
      'platform-badge-slot px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#85ced1] text-[#0e1318] border border-[#85ced1] flex items-center gap-1';
    badgeEl.innerHTML =
      '<span class="w-1.5 h-1.5 rounded-full bg-[#0e1318] animate-pulse"></span><span>زنده</span>';
  } else if (status === 'connecting') {
    badgeEl.className =
      'platform-badge-slot px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#f2b84b]/20 text-[#f2b84b] border border-[#f2b84b]/40 flex items-center gap-1';
    badgeEl.innerHTML =
      '<span class="w-1.5 h-1.5 rounded-full bg-[#f2b84b] animate-ping"></span><span>در اتصال</span>';
  } else if (status === 'error') {
    badgeEl.className =
      'platform-badge-slot px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40 flex items-center gap-1';
    badgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span><span>قطع</span>';
  } else {
    badgeEl.className =
      'platform-badge-slot px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/10 text-[#c9d1dc] border border-white/10 flex items-center gap-1';
    badgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-400"></span><span>غیرفعال</span>';
  }
}

function updateUI(data) {
  previousStatus = currentStatus;
  currentStatus = data.state;

  if (ffmpegBadge && ffmpegDot && ffmpegText) {
    if (data.ffmpegInstalled) {
      ffmpegBadge.classList.remove('text-rose-400');
      ffmpegBadge.classList.add('text-[#d4dbe5]');
      ffmpegDot.className = 'w-1.5 h-1.5 rounded-full bg-[#85ced1]';
      ffmpegText.textContent = 'موتور آماده';
    } else {
      ffmpegBadge.classList.remove('text-[#d4dbe5]');
      ffmpegBadge.classList.add('text-rose-400');
      ffmpegDot.className = 'w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse';
      ffmpegText.textContent = 'بدون FFmpeg';
    }
  }

  if (statusPing) statusPing.classList.add('hidden');

  if (data.state === 'live') {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-extrabold bg-[#85ced1] border border-[#85ced1] text-[#0e1318]';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-[#0e1318]';
    if (statusPing) {
      statusPing.className = 'absolute inline-flex h-full w-full rounded-full bg-[#0e1318] opacity-50 animate-ping';
      statusPing.classList.remove('hidden');
    }
    if (statusLabel) statusLabel.textContent = 'پخش زنده';

    if (startBtn) startBtn.disabled = true;
    if (startBtnText) startBtnText.textContent = 'در حال ارسال لایو...';
    if (stopBtn) stopBtn.disabled = false;
    if (restartLiveBtn) restartLiveBtn.classList.remove('hidden');

    const justWentLive = previousStatus !== 'live';
    if (
      isPreviewEnabled() &&
      data.previewActive &&
      ((!isHlsActive() && getPreviewMode() !== 'telewebion') ||
        (justWentLive && getPreviewMode() === 'telewebion'))
    ) {
      initHlsPreview();
    }
  } else if (data.state === 'connecting') {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold bg-[#f2b84b]/20 border border-[#f2b84b]/50 text-[#f2b84b]';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-[#f2b84b] animate-ping';
    if (statusLabel) statusLabel.textContent = 'در حال اتصال...';

    if (startBtn) startBtn.disabled = true;
    if (startBtnText) startBtnText.textContent = 'در حال اتصال...';
    if (stopBtn) stopBtn.disabled = false;
    if (restartLiveBtn) restartLiveBtn.classList.add('hidden');

    if (getPreviewMode() !== 'telewebion') {
      const isTw = data.activeConfig && data.activeConfig.sourceType === 'telewebion';
      showPlaceholder(
        'در حال برقراری سیگنال لایو...',
        isTw
          ? 'در حال اتصال به پخش زنده تلوبیون و آماده‌سازی فید خروجی...'
          : 'در حال اتصال به ورودی SRT و آماده‌سازی فید پخش زنده...'
      );
    }
  } else if (data.state === 'failover') {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3 py-1 rounded-full text-[10.5px] font-bold bg-[#FFE46B] border border-[#FFE46B] text-[#15191f]';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-[#15191f] animate-ping';
    if (statusLabel) statusLabel.textContent = 'پرده پشتیبان';

    if (startBtn) startBtn.disabled = true;
    if (startBtnText) startBtnText.textContent = 'در حال بازگشت...';
    if (stopBtn) stopBtn.disabled = false;
    if (restartLiveBtn) restartLiveBtn.classList.remove('hidden');
  } else if (data.state === 'stopping') {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold bg-rose-500/20 border border-rose-400/50 text-rose-100';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-rose-500 animate-pulse';
    if (statusLabel) statusLabel.textContent = 'در حال توقف...';

    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (restartLiveBtn) restartLiveBtn.classList.add('hidden');
    if (getPreviewMode() !== 'telewebion') {
      destroyHlsPreview();
      showPlaceholder('در حال توقف استریم...', 'پردازش در حال بستن اتصالات می‌باشد.');
    }
  } else if (data.state === 'error') {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold bg-rose-500/20 border border-rose-400/50 text-rose-100';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-rose-500';
    if (statusLabel) statusLabel.textContent = 'خطا در لایو';

    if (startBtn) {
      startBtn.disabled = false;
      if (startBtnText) startBtnText.textContent = 'شروع مجدد لایو';
    }
    if (stopBtn) stopBtn.disabled = true;
    if (restartLiveBtn) restartLiveBtn.classList.add('hidden');
    if (getPreviewMode() !== 'telewebion') {
      destroyHlsPreview();
      showPlaceholder('سیگنال استریم قطع شد', data.statusText || 'ارتباط با ورودی یا مقصد استریم با خطا مواجه شد.');
    }
  } else {
    if (statusPill) {
      statusPill.className =
        'flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-bold bg-[#171e26] border border-white/15 text-[#e8ecf2] transition-all duration-200';
    }
    if (statusDot) statusDot.className = 'relative inline-flex rounded-full h-2 w-2 bg-slate-400';
    if (statusLabel) statusLabel.textContent = 'آماده';

    if (startBtn) {
      startBtn.disabled = false;
      if (startBtnText) startBtnText.textContent = 'شروع ارسال لایو';
    }
    if (stopBtn) stopBtn.disabled = true;
    if (restartLiveBtn) restartLiveBtn.classList.add('hidden');
    if (getPreviewMode() !== 'telewebion') {
      destroyHlsPreview();
    }
  }

  if (data.destinationsStatus) {
    updatePlatformBadge(destRubikaStatusBadge, data.destinationsStatus.rubika);
    updatePlatformBadge(destInstaStatusBadge, data.destinationsStatus.instagram);
    updatePlatformBadge(destYouTubeStatusBadge, data.destinationsStatus.youtube);
  }

  isManualRecordingActive = Boolean(data.isManualRecording);
  if (instantRecordBtn && manualRecordBadge && manualRecordTimer) {
    if (isManualRecordingActive) {
      instantRecordBtn.className = 'btn-brand-rose px-4 py-2 text-xs font-bold rounded-full flex items-center gap-1.5';
      if (instantRecordBtnText) instantRecordBtnText.textContent = 'توقف و ذخیره ضبط';
      manualRecordBadge.className =
        'text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-200 animate-pulse';
      manualRecordBadge.textContent = 'در حال ضبط...';
      manualRecordTimer.textContent = formatSeconds(data.manualRecordUptime || 0);
    } else {
      instantRecordBtn.className =
        'btn-brand-primary px-4 py-2 text-xs font-bold rounded-full flex items-center gap-1.5';
      if (instantRecordBtnText) instantRecordBtnText.textContent = 'شروع ضبط';
      manualRecordBadge.className =
        'text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-[#eef1f5] text-[#4c5563] border border-[#dce1e8]';
      manualRecordBadge.textContent = 'آماده';
      manualRecordTimer.textContent = '00:00:00';
    }
  }

  syncHealthRailsAndDots(data);
  updateProStatusUI(data);

  if (detailedStatusText) detailedStatusText.textContent = data.statusText || 'سیستم آماده اتصال است.';
  if (statUptime) statUptime.textContent = formatSeconds(data.uptime || 0);
  if (data.stats) {
    if (statFps) statFps.textContent = `${data.stats.fps || 0} FPS`;
    if (statBitrate) statBitrate.textContent = data.stats.bitrate || '0 kbps';
    if (statDrop) statDrop.textContent = String(data.stats.drop || 0);
  }

  if (Array.isArray(data.logs) && data.logs.length > 0 && terminalBox) {
    const signature = data.logs.join('\n');
    if (signature !== lastLogSignature) {
      lastLogSignature = signature;
      if (logCountBadge) logCountBadge.textContent = `${data.logs.length} خط`;
      terminalBox.innerHTML = data.logs.map(colorizeLog).join('\n');
      if (autoScrollCheckbox && autoScrollCheckbox.checked) {
        terminalBox.scrollTop = terminalBox.scrollHeight;
      }
    }
  }
}

async function pollStatus() {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) return;
    const data = await res.json();
    updateUI(data);
  } catch (_) {}
}

function initActions() {
  if (startBtn) {
    startBtn.addEventListener('click', async () => {
      const config = getCurrentFormConfig();

      if (config.sourceType === 'telewebion') {
        if (!config.telewebionInput) {
          showToast('ابتدا یک شبکه تلوبیون انتخاب کنید یا لینک آن را وارد نمایید.', 'warning');
          document.getElementById('telewebionInput')?.focus();
          return;
        }
      } else if (config.sourceType === 'local_media') {
        if (!config.localMediaFile) {
          showToast('ابتدا یک فایل ویدیوی محلی انتخاب و بارگذاری کنید.', 'warning');
          return;
        }
      } else if (config.sourceType === 'capture') {
        if (config.captureMode === 'webcam' && !config.captureVideoDevice) {
          showToast('ابتدا یک وب‌کم از لیست انتخاب کنید.', 'warning');
          return;
        }
      } else {
        if (!config.srtUrl) {
          showToast('آدرس فید ورودی SRT الزامی است.', 'warning');
          if (srtUrlInput) srtUrlInput.focus();
          return;
        }
        if (!config.srtUrl.toLowerCase().startsWith('srt://')) {
          showToast('آدرس ورودی باید با srt:// آغاز شود.', 'warning');
          if (srtUrlInput) srtUrlInput.focus();
          return;
        }
      }

      const hasValidDest = config.destinations.some((d) => d.enabled && d.streamUrl && d.streamKey);
      if (!hasValidDest) {
        showToast('حداقل یک مقصد استریم (روبیکا، اینستاگرام، یوتیوب) باید فعال و دارای کلید باشد.', 'warning');
        return;
      }

      saveActiveSettingsToStorage();
      startBtn.disabled = true;
      if (startBtnText) startBtnText.textContent = 'در حال ارسال دستور...';

      try {
        const res = await fetch('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config)
        });
        const result = await res.json();

        if (!res.ok || !result.success) {
          showToast(result.message || 'خطا در شروع لایو.', 'error');
          startBtn.disabled = false;
          if (startBtnText) startBtnText.textContent = 'شروع ارسال لایو';
        } else {
          showToast(result.message || 'ارسال استریم با موفقیت آغاز شد.', 'success');
          pollStatus();
          if (getPreviewMode() !== 'telewebion') {
            setTimeout(initHlsPreview, 2500);
          }
        }
      } catch (err) {
        showToast(`خطای ارتباط: ${err.message}`, 'error');
        startBtn.disabled = false;
        if (startBtnText) startBtnText.textContent = 'شروع ارسال لایو';
      }
    });
  }

  if (stopBtn) {
    stopBtn.addEventListener('click', async () => {
      stopBtn.disabled = true;
      try {
        const res = await fetch('/api/stop', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' }
        });
        const result = await res.json();
        showToast(result.message || 'درخواست توقف ارسال شد.', 'info');
        pollStatus();
        fetchRecordings();
      } catch (err) {
        showToast(`خطا در توقف: ${err.message}`, 'error');
        stopBtn.disabled = false;
      }
    });
  }

  if (restartLiveBtn) {
    restartLiveBtn.addEventListener('click', async () => {
      const ok = await showConfirmModal({
        title: 'بازنشانی استریم زنده',
        message: 'آیا مایل به بازنشانی استریم با تنظیمات و لایه‌های جدید هستید؟ ممکن است پخش چند ثانیه وقفه داشته باشد.',
        confirmText: 'بازنشانی استریم',
        cancelText: 'انصراف',
        variant: 'warning'
      });
      if (!ok) return;

      restartLiveBtn.disabled = true;
      showToast('در حال بازنشانی استریم با مشخصات جدید...', 'info');

      try {
        const res = await fetch('/api/restart', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(getCurrentFormConfig())
        });
        const data = await res.json();
        if (data.success) {
          showToast('استریم با تنظیمات جدید بازنشانی شد.', 'success');
          setTimeout(initHlsPreview, 2500);
        } else {
          showToast(data.message || 'خطا در بازنشانی استریم.', 'error');
        }
      } catch (err) {
        showToast(`خطا: ${err.message}`, 'error');
      } finally {
        restartLiveBtn.disabled = false;
      }
    });
  }

  if (instantRecordBtn) {
    instantRecordBtn.addEventListener('click', async () => {
      if (isManualRecordingActive) {
        instantRecordBtn.disabled = true;
        try {
          const res = await fetch('/api/record/stop', { method: 'POST' });
          const data = await res.json();
          if (data.success) {
            showToast(`فایل ضبط‌شده ذخیره شد: ${data.filename}`, 'success', {
              text: 'دانلود',
              href: `/api/recordings/download/${data.filename}`
            });
            fetchRecordings();
          } else {
            showToast(data.message || 'خطا در توقف ضبط.', 'error');
          }
        } catch (err) {
          showToast(`خطا: ${err.message}`, 'error');
        } finally {
          instantRecordBtn.disabled = false;
        }
      } else {
        if (currentStatus !== 'live' && currentStatus !== 'connecting' && currentStatus !== 'failover') {
          showToast('برای شروع ضبط، استریم لایو باید فعال باشد.', 'warning');
          return;
        }
        instantRecordBtn.disabled = true;
        try {
          const splitMinutes = parseInt(document.getElementById('autoSplitMinutesSelect')?.value || '0', 10) || 0;
          const res = await fetch('/api/record/start', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ autoSplitMinutes: splitMinutes })
          });
          const data = await res.json();
          if (data.success) {
            showToast(`ضبط ایمن MKV آغاز شد (${data.filename}).`, 'info');
          } else {
            showToast(data.message || 'خطا در شروع ضبط.', 'error');
          }
        } catch (err) {
          showToast(`خطا: ${err.message}`, 'error');
        } finally {
          instantRecordBtn.disabled = false;
        }
      }
    });
  }

  if (copyLogsBtn) {
    copyLogsBtn.addEventListener('click', () => {
      const text = terminalBox ? terminalBox.innerText : '';
      if (!text.trim()) {
        showToast('لاگی برای کپی وجود ندارد.', 'info');
        return;
      }
      navigator.clipboard
        .writeText(text)
        .then(() => {
          if (copyLogsText) copyLogsText.textContent = 'کپی شد!';
          copyLogsBtn.classList.add('!bg-[#85ced1]', '!text-[#0e1318]', '!border-[#85ced1]');
          setTimeout(() => {
            if (copyLogsText) copyLogsText.textContent = 'کپی لاگ';
            copyLogsBtn.classList.remove('!bg-[#85ced1]', '!text-[#0e1318]', '!border-[#85ced1]');
          }, 2000);
          showToast('لاگ‌ها در حافظه کپی شدند.', 'success');
        })
        .catch(() => {});
    });
  }

  if (clearLogsBtn) {
    clearLogsBtn.addEventListener('click', () => {
      if (terminalBox) terminalBox.innerHTML = '<span class="text-slate-500">[کنسول پاکسازی شد]</span>';
      if (logCountBadge) logCountBadge.textContent = '0 خط';
      lastLogSignature = '';
      showToast('ترمینال پاکسازی شد.', 'info');
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  bindStatusGetter(() => currentStatus);
  bindConfigMutatedCallback(() => {
    if (currentStatus === 'live' && restartLiveBtn) {
      restartLiveBtn.classList.remove('hidden');
    }
  });
  bindSceneAppliedLiveCallback(() => {
    pollStatus();
    if (getPreviewMode() !== 'telewebion') {
      destroyHlsPreview();
      setTimeout(initHlsPreview, 2200);
    }
  });

  initPWA(pollStatus);
  initMobileNavigation();
  initChromeInteractions();
  initPasswordToggles();
  initStudioControls();
  bindProCallbacks({
    getStatus: () => currentStatus,
    getConfig: () => getCurrentFormConfig(),
    refreshRecordings: fetchRecordings,
    onSceneHotkey: (idx) => selectSceneByIndex(idx)
  });
  initProFeatures();
  initPreviewAndRecordings();
  initActions();

  ['destRubikaEnable', 'destInstaEnable', 'destYouTubeEnable'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => syncHealthRailsAndDots(null));
  });
  syncHealthRailsAndDots(null);

  updatePlayerAspectRatio();
  pollStatus();
  fetchRecordings();
  setInterval(pollStatus, 1000);
  setInterval(fetchRecordings, 10000);
});
