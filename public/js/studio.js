// Studio Configuration: Per-Platform Profiles & Popup Settings, Multi-Image Overlays & Custom Scenes
import { showToast, showConfirmModal, escapeHtml } from './ui.js';
import {
  updatePlayerAspectRatio,
  startExternalPreview,
  stopExternalPreview,
  getPreviewMode,
  bindExternalPreviewChangeCallback,
  setTelewebionMaskConfig
} from './preview.js';
import {
  openSceneEditor,
  initSceneEditorModal,
  normalizeScene,
  buildSceneOverlaysPayload
} from './sceneEditor.js';
import {
  getProConfigPatch,
  getCustomDestinationsPayload,
  getStudioModeState,
  toggleBuiltInDestinationLive
} from './features.js';

// Core Inputs
const srtUrlInput = document.getElementById('srtUrl');
const sourceTabButtons = document.querySelectorAll('[data-source-tab]');
const srtSourcePanel = document.getElementById('srtSourcePanel');
const telewebionSourcePanel = document.getElementById('telewebionSourcePanel');
const localMediaSourcePanel = document.getElementById('localMediaSourcePanel');
const captureSourcePanel = document.getElementById('captureSourcePanel');
const telewebionInput = document.getElementById('telewebionInput');
const telewebionResolveBtn = document.getElementById('telewebionResolveBtn');
const telewebionResolveBtnText = document.getElementById('telewebionResolveBtnText');
const telewebionQualitySelect = document.getElementById('telewebionQualitySelect');
const telewebionPreviewBtn = document.getElementById('telewebionPreviewBtn');
const telewebionStopPreviewBtn = document.getElementById('telewebionStopPreviewBtn');
const telewebionStatusDot = document.getElementById('telewebionStatusDot');
const telewebionStatusText = document.getElementById('telewebionStatusText');
const telewebionMetaBadge = document.getElementById('telewebionMetaBadge');
const telewebionSearchInput = document.getElementById('telewebionSearchInput');
const telewebionCategoriesEl = document.getElementById('telewebionCategories');
const telewebionChannelsGrid = document.getElementById('telewebionChannelsGrid');
const telewebionRemoveLogoCheckbox = document.getElementById('telewebionRemoveLogo');
const telewebionLogoTuneToggle = document.getElementById('telewebionLogoTuneToggle');
const telewebionLogoTunePanel = document.getElementById('telewebionLogoTunePanel');
const twLogoWInput = document.getElementById('twLogoW');
const twLogoHInput = document.getElementById('twLogoH');
const twLogoRightInput = document.getElementById('twLogoRight');
const twLogoBottomInput = document.getElementById('twLogoBottom');
const twLogoWVal = document.getElementById('twLogoWVal');
const twLogoHVal = document.getElementById('twLogoHVal');
const twLogoRightVal = document.getElementById('twLogoRightVal');
const twLogoBottomVal = document.getElementById('twLogoBottomVal');
const twLogoResetBtn = document.getElementById('twLogoResetBtn');
const delogoZonesListEl = document.getElementById('delogoZonesList');
const addDelogoZoneBtns = document.querySelectorAll('[data-add-delogo-zone]');

const destRubikaEnable = document.getElementById('destRubikaEnable');
const destInstaEnable = document.getElementById('destInstaEnable');
const destYouTubeEnable = document.getElementById('destYouTubeEnable');

const rubikaQuickProfile = document.getElementById('rubikaQuickProfile');
const instaQuickProfile = document.getElementById('instaQuickProfile');
const youtubeQuickProfile = document.getElementById('youtubeQuickProfile');

const rubikaSummaryText = document.getElementById('rubikaSummaryText');
const instaSummaryText = document.getElementById('instaSummaryText');
const youtubeSummaryText = document.getElementById('youtubeSummaryText');

// Local Proxy / Tunnel Controls (Auto-detect + Manual + Off)
const proxyModeSelect = document.getElementById('proxyModeSelect');
const proxyOptionsBody = document.getElementById('proxyOptionsBody');
const proxyManualRow = document.getElementById('proxyManualRow');
const proxyUrlInput = document.getElementById('proxyUrlInput');
const proxyApplyInstaCheckbox = document.getElementById('proxyApplyInsta');
const proxyApplyYouTubeCheckbox = document.getElementById('proxyApplyYouTube');
const proxyApplyRubikaCheckbox = document.getElementById('proxyApplyRubika');
const testProxyBtn = document.getElementById('testProxyBtn');
const proxyStatusText = document.getElementById('proxyStatusText');
const proxyPresetBtns = document.querySelectorAll('[data-proxy-preset]');

// Video Encoding
const videoWidthInput = document.getElementById('videoWidth');
const videoHeightInput = document.getElementById('videoHeight');
const videoBitrateInput = document.getElementById('videoBitrate');
const targetFpsSelect = document.getElementById('targetFps');
const lowBandwidthModeCheckbox = document.getElementById('lowBandwidthMode');
const audioBitrateSelect = document.getElementById('audioBitrate');
const encoderPresetSelect = document.getElementById('encoderPreset');
const videoCrfInput = document.getElementById('videoCrf');
const videoCrfVal = document.getElementById('videoCrfVal');
const crfControlRow = document.getElementById('crfControlRow');
const estimatedDataUsage = document.getElementById('estimatedDataUsage');
const bwPresetButtons = document.querySelectorAll('[data-bw-preset]');
const videoRotationSelect = document.getElementById('videoRotation');
const scalingModeSelect = document.getElementById('scalingMode');
const passthroughCheckbox = document.getElementById('passthroughCheckbox');
const filterControlsGroup = document.getElementById('filterControlsGroup');
const autoRecordCheckbox = document.getElementById('autoRecordCheckbox');

// Scenes & Overlays
const newSceneNameInput = document.getElementById('newSceneNameInput');
const addNewSceneBtn = document.getElementById('addNewSceneBtn');
const scenesContainer = document.getElementById('scenesContainer');
const addNewOverlayBtn = document.getElementById('addNewOverlayBtn');
const overlaysContainer = document.getElementById('overlaysContainer');

// Platform Config Popup Modal Elements
const platformConfigModal = document.getElementById('platformConfigModal');
const platformConfigCard = document.getElementById('platformConfigCard');
const platformModalIcon = document.getElementById('platformModalIcon');
const platformModalTitle = document.getElementById('platformModalTitle');
const platformModalSubtitle = document.getElementById('platformModalSubtitle');
const closePlatformModalBtn = document.getElementById('closePlatformModalBtn');
const platformProfileCount = document.getElementById('platformProfileCount');
const modalPlatformProfileSelect = document.getElementById('modalPlatformProfileSelect');
const modalPlatformProfileName = document.getElementById('modalPlatformProfileName');
const modalSavePlatformProfileBtn = document.getElementById('modalSavePlatformProfileBtn');
const modalDeletePlatformProfileBtn = document.getElementById('modalDeletePlatformProfileBtn');
const modalPlatformUrl = document.getElementById('modalPlatformUrl');
const modalPlatformKey = document.getElementById('modalPlatformKey');
const modalRubikaOptions = document.getElementById('modalRubikaOptions');
const pasteRubikaClipboardBtn = document.getElementById('pasteRubikaClipboardBtn');
const rubikaRawPasteInput = document.getElementById('rubikaRawPasteInput');
const modalInstaOptions = document.getElementById('modalInstaOptions');
const modalInstaAntiCrop = document.getElementById('modalInstaAntiCrop');
const modalInstaMarginBox = document.getElementById('modalInstaMarginBox');
const modalInstaAntiCropMargin = document.getElementById('modalInstaAntiCropMargin');
const modalInstaAntiCropMarginVal = document.getElementById('modalInstaAntiCropMarginVal');
const modalYouTubeOptions = document.getElementById('modalYouTubeOptions');
const modalYouTubeAspect = document.getElementById('modalYouTubeAspect');
const modalYouTubeFitMode = document.getElementById('modalYouTubeFitMode');
const modalYouTubeBitrate = document.getElementById('modalYouTubeBitrate');
const modalApplyPlatformBtn = document.getElementById('modalApplyPlatformBtn');
const modalCancelPlatformBtn = document.getElementById('modalCancelPlatformBtn');

// Storage Keys
const ACTIVE_SETTINGS_KEY = 'rubika_studio_config_v6';
const LEGACY_SETTINGS_KEY = 'rubika_studio_config_v5';
const PLATFORM_PROFILES_KEY = 'rubika_studio_platform_profiles_v1';
const OVERLAYS_STORAGE_KEY = 'rubika_studio_overlays_v5';
const SCENES_STORAGE_KEY = 'rubika_studio_scenes_v5';

// Platform Metadata
const PLATFORM_META = {
  rubika: {
    label: 'روبیکا',
    subtitle: 'مدیریت پروفایل‌ها، سرور RTMP و کلید پخش روبیکا',
    urlPlaceholder: 'rtmp://5.106.7.96/stream/ یا IP اختصاصی',
    keyPlaceholder: 'کلید پخش روبیکا',
    iconClass: 'w-7 h-7 flex items-center justify-center shrink-0',
    iconSvg:
      '<img src="/icons/rubika.svg" alt="روبیکا" class="w-5 h-5 object-contain" />'
  },
  instagram: {
    label: 'اینستاگرام',
    subtitle: 'مدیریت پروفایل‌ها، کلید پخش و حاشیه امن ضد برش اینستاگرام',
    urlPlaceholder: 'rtmps://live-upload.instagram.com:443/rtmp/',
    keyPlaceholder: 'کلید پخش اینستاگرام',
    iconClass: 'w-7 h-7 flex items-center justify-center shrink-0',
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" viewBox="0 0 24 24" fill="none"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="url(#instaGradModal)"/><rect x="6.2" y="6.2" width="11.6" height="11.6" rx="3.4" stroke="#fff" stroke-width="1.6"/><circle cx="12" cy="12" r="2.75" stroke="#fff" stroke-width="1.6"/><circle cx="15.35" cy="8.65" r="0.9" fill="#fff"/><defs><linearGradient id="instaGradModal" x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse"><stop stop-color="#FEDA75"/><stop offset="0.28" stop-color="#FA7E1E"/><stop offset="0.55" stop-color="#D62976"/><stop offset="0.8" stop-color="#962FBF"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs></svg>'
  },
  youtube: {
    label: 'یوتیوب',
    subtitle: 'مدیریت پروفایل‌ها، کلید پخش و کادربندی یوتیوب',
    urlPlaceholder: 'rtmp://a.rtmp.youtube.com/live2',
    keyPlaceholder: 'کلید پخش یوتیوب',
    iconClass: 'w-7 h-7 flex items-center justify-center shrink-0',
    iconSvg:
      '<svg xmlns="http://www.w3.org/2000/svg" class="w-5 h-5" viewBox="0 0 24 24" fill="none"><path d="M21.58 7.19a2.75 2.75 0 00-1.94-1.95C17.93 4.8 12 4.8 12 4.8s-5.93 0-7.64.44A2.75 2.75 0 002.42 7.2 28.9 28.9 0 002 12a28.9 28.9 0 00.42 4.81 2.75 2.75 0 001.94 1.95c1.71.44 7.64.44 7.64.44s5.93 0 7.64-.44a2.75 2.75 0 001.94-1.95A28.9 28.9 0 0022 12a28.9 28.9 0 00-.42-4.81z" fill="#FF0033"/><path d="M10 15.1V8.9l5.25 3.1L10 15.1z" fill="#fff"/></svg>'
  }
};

// Built-in Default Profiles per Social Platform
const DEFAULT_PLATFORM_PROFILES = {
  rubika: {
    'پیش‌فرض روبیکا (تمام‌کادر)': {
      streamUrl: 'rtmp://live.rubika.ir/live',
      streamKey: ''
    }
  },
  instagram: {
    'اینستاگرام - حاشیه امن ۱۵٪': {
      streamUrl: 'rtmps://live-upload.instagram.com:443/rtmp/',
      streamKey: '',
      instaAntiCrop: true,
      instaAntiCropMargin: 15
    },
    'اینستاگرام - بدون حاشیه': {
      streamUrl: 'rtmps://live-upload.instagram.com:443/rtmp/',
      streamKey: '',
      instaAntiCrop: false,
      instaAntiCropMargin: 15
    }
  },
  youtube: {
    'یوتیوب - افقی ۱۶:۹ (تاری کناره‌ها)': {
      streamUrl: 'rtmp://a.rtmp.youtube.com/live2',
      streamKey: '',
      aspect: 'horizontal',
      ytFitMode: 'blur',
      bitrate: 3500
    },
    'یوتیوب - عمودی شورتز ۹:۱۶': {
      streamUrl: 'rtmp://a.rtmp.youtube.com/live2',
      streamKey: '',
      aspect: 'vertical',
      ytFitMode: 'blur',
      bitrate: 2800
    }
  }
};

// Active State per Platform
const platformState = {
  rubika: {
    enabled: true,
    activeProfile: 'پیش‌فرض روبیکا (تمام‌کادر)',
    streamUrl: 'rtmp://live.rubika.ir/live',
    streamKey: ''
  },
  instagram: {
    enabled: false,
    activeProfile: 'اینستاگرام - حاشیه امن ۱۵٪',
    streamUrl: 'rtmps://live-upload.instagram.com:443/rtmp/',
    streamKey: '',
    instaAntiCrop: true,
    instaAntiCropMargin: 15
  },
  youtube: {
    enabled: false,
    activeProfile: 'یوتیوب - افقی ۱۶:۹ (تاری کناره‌ها)',
    streamUrl: 'rtmp://a.rtmp.youtube.com/live2',
    streamKey: '',
    aspect: 'horizontal',
    ytFitMode: 'blur',
    bitrate: 3500
  }
};

let activeModalPlatform = null;
let overlaysList = [];
let currentSceneName = 'scene_live';

// Source & Telewebion State
let activeSourceType = 'srt'; // 'srt' | 'telewebion'
let telewebionChannels = [];
let telewebionCategories = [];
let telewebionChannelsLoaded = false;
let telewebionActiveCategory = 'all';
let telewebionResolved = null;
let telewebionPreferredQuality = '720p';
let telewebionResolveSeq = 0;
const DEFAULT_TW_LOGO_RECT = { wPct: 4.4, hPct: 5.0, rightPct: 1.5, bottomPct: 2.4 };
let telewebionLogoRect = { ...DEFAULT_TW_LOGO_RECT };
let delogoZones = [];

const DELOGO_ZONE_PRESETS = {
  top_left: { name: 'لوگوی بالا چپ', xPct: 2.0, yPct: 3.0, wPct: 12.0, hPct: 12.0, mode: 'mask', threshold: 185 },
  top_right: { name: 'لوگوی بالا راست', xPct: 86.0, yPct: 3.0, wPct: 12.0, hPct: 12.0, mode: 'mask', threshold: 185 },
  bottom_bar: { name: 'زیرنویس / نوار پایین', xPct: 0.5, yPct: 86.0, wPct: 99.0, hPct: 12.0, mode: 'blur', threshold: 185 },
  top_bar: { name: 'نوار متحرک بالا', xPct: 0.5, yPct: 1.0, wPct: 99.0, hPct: 10.0, mode: 'blur', threshold: 185 }
};

function renderDelogoZonesList() {
  if (!delogoZonesListEl) return;
  if (delogoZones.length === 0) {
    delogoZonesListEl.innerHTML =
      '<p class="text-[10px] text-slate-400 text-center py-1">هیچ ناحیه اضافه‌ای تعریف نشده است. از دکمه‌های بالا استفاده کنید.</p>';
    return;
  }

  delogoZonesListEl.innerHTML = delogoZones
    .map(
      (z, idx) => `
        <div class="p-2 rounded-xl bg-white border border-brand-border/80 space-y-1.5" data-dz-idx="${idx}">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <label class="apple-toggle shrink-0" title="فعال/غیرفعال">
                <input type="checkbox" class="apple-toggle-input dz-toggle" data-idx="${idx}" ${z.enabled ? 'checked' : ''}>
                <span class="apple-toggle-track"><span class="apple-toggle-thumb"></span></span>
              </label>
              <span class="text-[11px] font-bold text-brand-950 truncate">${escapeHtml(z.name || `ناحیه ${idx + 1}`)}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <select class="bento-input px-1.5 py-0.5 text-[10px] font-semibold text-brand-900 dz-mode" data-idx="${idx}">
                <option value="mask" ${z.mode === 'mask' ? 'selected' : ''}>دقیق مثل TW (ماسک)</option>
                <option value="delogo" ${z.mode === 'delogo' ? 'selected' : ''}>حذف هوشمند</option>
                <option value="blur" ${z.mode === 'blur' ? 'selected' : ''}>محو نرم (بلر)</option>
              </select>
              <button type="button" class="btn-brand-rose px-1.5 py-0.5 rounded-lg text-[10px] font-bold dz-delete" data-idx="${idx}">حذف</button>
            </div>
          </div>

          ${
            z.mode === 'mask'
              ? `
            <div class="flex flex-wrap items-center justify-between gap-1.5 p-1.5 rounded-lg bg-brand-50/70 border border-brand-200/70 text-[10px]">
              <div class="flex items-center gap-1.5">
                <span class="w-1.5 h-1.5 rounded-full ${z.maskReady ? 'bg-[#85ced1] ring-1 ring-[#0e1318]/30' : 'bg-amber-500'}"></span>
                <span class="font-semibold ${z.maskReady ? 'text-[#0e1318]' : 'text-amber-800'}">${z.maskReady ? `ماسک دقیق آماده (${z.maskRes || ''})` : 'ماسک هنوز اسکن نشده'}</span>
              </div>
              <div class="flex items-center gap-1.5">
                <span class="text-slate-500">حساسیت:</span>
                <input type="number" min="60" max="245" step="5" value="${z.threshold || 185}" class="bento-input w-14 px-1 py-0.5 text-[10px] font-mono-code text-center dz-thresh" data-idx="${idx}">
                <button type="button" class="btn-brand-primary px-2 py-0.5 rounded-lg text-[10px] font-bold dz-scan" data-idx="${idx}">اسکن ماسک</button>
              </div>
            </div>
          `
              : ''
          }

          <div class="grid grid-cols-2 gap-x-2.5 gap-y-1 text-[10px]">
            <div class="flex items-center gap-1.5">
              <span class="text-slate-500 w-10 shrink-0">چپ:</span>
              <input type="range" min="0.2" max="95" step="0.5" value="${z.xPct}" class="w-full dz-slider" data-idx="${idx}" data-prop="xPct">
              <span class="font-mono-code font-bold text-brand-900 w-8 text-left">${Number(z.xPct).toFixed(1)}%</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-slate-500 w-10 shrink-0">بالا:</span>
              <input type="range" min="0.2" max="95" step="0.5" value="${z.yPct}" class="w-full dz-slider" data-idx="${idx}" data-prop="yPct">
              <span class="font-mono-code font-bold text-brand-900 w-8 text-left">${Number(z.yPct).toFixed(1)}%</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-slate-500 w-10 shrink-0">عرض:</span>
              <input type="range" min="2" max="99" step="0.5" value="${z.wPct}" class="w-full dz-slider" data-idx="${idx}" data-prop="wPct">
              <span class="font-mono-code font-bold text-brand-900 w-8 text-left">${Number(z.wPct).toFixed(1)}%</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-slate-500 w-10 shrink-0">ارتفاع:</span>
              <input type="range" min="2" max="50" step="0.5" value="${z.hPct}" class="w-full dz-slider" data-idx="${idx}" data-prop="hPct">
              <span class="font-mono-code font-bold text-brand-900 w-8 text-left">${Number(z.hPct).toFixed(1)}%</span>
            </div>
          </div>
        </div>
      `
    )
    .join('');

  delogoZonesListEl.querySelectorAll('.dz-toggle').forEach((el) => {
    el.addEventListener('change', () => {
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      if (delogoZones[idx]) {
        delogoZones[idx].enabled = el.checked;
        notifyConfigChange();
      }
    });
  });

  delogoZonesListEl.querySelectorAll('.dz-mode').forEach((el) => {
    el.addEventListener('change', () => {
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      if (delogoZones[idx]) {
        const val = el.value;
        delogoZones[idx].mode = val === 'blur' ? 'blur' : val === 'mask' ? 'mask' : 'delogo';
        renderDelogoZonesList();
        notifyConfigChange();
      }
    });
  });

  delogoZonesListEl.querySelectorAll('.dz-thresh').forEach((el) => {
    el.addEventListener('change', () => {
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      if (delogoZones[idx]) {
        delogoZones[idx].threshold = Math.max(60, Math.min(245, parseInt(el.value, 10) || 185));
        notifyConfigChange();
      }
    });
  });

  delogoZonesListEl.querySelectorAll('.dz-scan').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = parseInt(btn.getAttribute('data-idx'), 10);
      const z = delogoZones[idx];
      if (!z) return;
      const inputVal = (telewebionInput?.value || '').trim();
      const quality = telewebionQualitySelect?.value || telewebionPreferredQuality || '720p';
      if (!inputVal) {
        showToast('ابتدا یک شبکه تلوبیون انتخاب کنید.', 'warning');
        return;
      }

      btn.disabled = true;
      const origTxt = btn.textContent;
      btn.textContent = 'در حال اسکن...';
      try {
        const res = await fetch('/api/telewebion/build-zone-mask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            zoneId: z.id,
            input: inputVal,
            quality,
            xPct: z.xPct,
            yPct: z.yPct,
            wPct: z.wPct,
            hPct: z.hPct,
            threshold: z.threshold || 185
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          showToast(data.message || 'خطا در ساخت ماسک.', 'error');
          return;
        }
        z.maskReady = true;
        z.maskRes = data.resolution;
        renderDelogoZonesList();
        notifyConfigChange();
        showToast(data.message || 'ماسک دقیق با موفقیت ساخته شد.', 'success');
        if (getPreviewMode() === 'telewebion') {
          launchTelewebionFinalPreview(inputVal, quality);
        }
      } catch (err) {
        showToast(`خطا: ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = origTxt;
      }
    });
  });

  delogoZonesListEl.querySelectorAll('.dz-delete').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      if (delogoZones[idx]) {
        delogoZones.splice(idx, 1);
        renderDelogoZonesList();
        notifyConfigChange();
        showToast('ناحیه حذف شد.', 'info');
      }
    });
  });

  delogoZonesListEl.querySelectorAll('.dz-slider').forEach((el) => {
    el.addEventListener('input', () => {
      const idx = parseInt(el.getAttribute('data-idx'), 10);
      const prop = el.getAttribute('data-prop');
      if (delogoZones[idx] && prop) {
        delogoZones[idx][prop] = parseFloat(el.value) || 0;
        const valSpan = el.parentElement.querySelector('span:last-child');
        if (valSpan) valSpan.textContent = `${Number(el.value).toFixed(1)}%`;
        notifyConfigChange();
      }
    });
  });
}
let scenesList = [
  { id: 'scene_live', name: 'صحنه اصلی زنده', desc: 'فید مستقیم بدون نشان', overlaysEnabled: false, isDefault: true },
  { id: 'scene_logo', name: 'تصویر با نشان و لوگو', desc: 'پخش زنده همراه لایه‌ها', overlaysEnabled: true, isDefault: true },
  { id: 'scene_standby', name: 'کارت انتظار استندبای', desc: 'پرده پیش از آغاز پخش', overlaysEnabled: false, isDefault: true },
  { id: 'scene_mute', name: 'حالت سکوت استودیو', desc: 'تصویر زنده با قطع صدا', overlaysEnabled: false, isDefault: true }
];

let onConfigMutated = () => {};
let onSceneAppliedLive = () => {};

export function bindConfigMutatedCallback(fn) {
  onConfigMutated = fn;
}

export function bindSceneAppliedLiveCallback(fn) {
  onSceneAppliedLive = fn;
}

function notifyConfigChange() {
  saveActiveSettingsToStorage();
  onConfigMutated();
}

// ====================== Per-Platform Profile Store ======================
function getAllPlatformProfiles() {
  const base = {
    rubika: { ...DEFAULT_PLATFORM_PROFILES.rubika },
    instagram: { ...DEFAULT_PLATFORM_PROFILES.instagram },
    youtube: { ...DEFAULT_PLATFORM_PROFILES.youtube }
  };

  try {
    const raw = localStorage.getItem(PLATFORM_PROFILES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      ['rubika', 'instagram', 'youtube'].forEach((key) => {
        if (parsed[key] && typeof parsed[key] === 'object') {
          base[key] = { ...base[key], ...parsed[key] };
        }
      });
    }
  } catch (_) {}

  return base;
}

function saveAllPlatformProfiles(allProfiles) {
  localStorage.setItem(PLATFORM_PROFILES_KEY, JSON.stringify(allProfiles));
  renderAllQuickProfileSelects();
}

function renderQuickProfileSelect(platformKey, selectEl) {
  if (!selectEl) return;
  const profiles = getAllPlatformProfiles()[platformKey] || {};
  const names = Object.keys(profiles);
  selectEl.innerHTML = '';
  names.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    selectEl.appendChild(opt);
  });

  if (platformState[platformKey].activeProfile && profiles[platformState[platformKey].activeProfile]) {
    selectEl.value = platformState[platformKey].activeProfile;
  } else if (names.length > 0) {
    selectEl.value = names[0];
    platformState[platformKey].activeProfile = names[0];
  }
}

function renderAllQuickProfileSelects() {
  renderQuickProfileSelect('rubika', rubikaQuickProfile);
  renderQuickProfileSelect('instagram', instaQuickProfile);
  renderQuickProfileSelect('youtube', youtubeQuickProfile);
}

function applyProfileToPlatform(platformKey, profileName, silent = false) {
  const profiles = getAllPlatformProfiles()[platformKey] || {};
  const prof = profiles[profileName];
  if (!prof) return;

  platformState[platformKey] = {
    ...platformState[platformKey],
    ...prof,
    activeProfile: profileName
  };

  updatePlatformSummaries();
  renderAllQuickProfileSelects();
  notifyConfigChange();

  if (!silent) {
    showToast(`پروفایل «${profileName}» برای ${PLATFORM_META[platformKey].label} اعمال شد.`, 'info');
  }
}

function updatePlatformSummaries() {
  // Rubika
  if (rubikaSummaryText) {
    const r = platformState.rubika;
    const keyTag = r.streamKey ? 'کلید ثبت شده' : 'کلید تنظیم نشده';
    rubikaSummaryText.textContent = `تمام‌کادر ۷۲۰×۱۲۸۰ • ${keyTag}`;
    rubikaSummaryText.className = `platform-tile-summary text-[10.5px] leading-snug line-clamp-2 ${r.streamKey ? 'text-[#9aa4b2]' : 'text-[#d8dfe9] font-semibold'}`;
  }

  // Instagram
  if (instaSummaryText) {
    const ig = platformState.instagram;
    const keyTag = ig.streamKey ? 'کلید ثبت شده' : 'کلید تنظیم نشده';
    const cropTag = ig.instaAntiCrop !== false ? `حاشیه امن ${ig.instaAntiCropMargin || 15}٪` : 'تمام‌کادر بدون حاشیه';
    instaSummaryText.textContent = `${cropTag} • ${keyTag}`;
    instaSummaryText.className = `platform-tile-summary text-[10.5px] leading-snug line-clamp-2 ${ig.streamKey ? 'text-[#9aa4b2]' : 'text-[#f2b84b] font-medium'}`;
  }

  // YouTube
  if (youtubeSummaryText) {
    const yt = platformState.youtube;
    const keyTag = yt.streamKey ? 'کلید ثبت شده' : 'کلید تنظیم نشده';
    const aspectTag = yt.aspect === 'vertical' ? 'عمودی ۹:۱۶' : 'افقی ۱۶:۹';
    youtubeSummaryText.textContent = `${aspectTag} • ${yt.bitrate || 3500}k • ${keyTag}`;
    youtubeSummaryText.className = `platform-tile-summary text-[10.5px] leading-snug line-clamp-2 ${yt.streamKey ? 'text-[#9aa4b2]' : 'text-[#f2b84b] font-medium'}`;
  }
}

// ====================== Platform Settings Popup Modal ======================
function renderModalProfilesDropdown(platformKey, preferredName = null) {
  if (!modalPlatformProfileSelect) return;
  const profiles = getAllPlatformProfiles()[platformKey] || {};
  const names = Object.keys(profiles);

  modalPlatformProfileSelect.innerHTML = '';
  names.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    modalPlatformProfileSelect.appendChild(opt);
  });

  if (preferredName && profiles[preferredName]) {
    modalPlatformProfileSelect.value = preferredName;
  } else if (platformState[platformKey].activeProfile && profiles[platformState[platformKey].activeProfile]) {
    modalPlatformProfileSelect.value = platformState[platformKey].activeProfile;
  }

  if (platformProfileCount) {
    platformProfileCount.textContent = `${names.length.toLocaleString('fa-IR')} پروفایل`;
  }
}

function populateModalFieldsFromData(platformKey, data) {
  if (modalPlatformUrl) modalPlatformUrl.value = data.streamUrl || '';
  if (modalPlatformKey) {
    modalPlatformKey.value = data.streamKey || '';
    modalPlatformKey.type = 'password';
    const pwdBtn = platformConfigModal?.querySelector('.toggle-pwd-btn');
    if (pwdBtn) {
      pwdBtn.querySelector('.eye-open')?.classList.remove('hidden');
      pwdBtn.querySelector('.eye-closed')?.classList.add('hidden');
    }
  }

  if (platformKey === 'instagram') {
    const antiCrop = data.instaAntiCrop !== false;
    const margin = Math.max(5, Math.min(35, parseInt(data.instaAntiCropMargin, 10) || 15));
    if (modalInstaAntiCrop) modalInstaAntiCrop.checked = antiCrop;
    if (modalInstaAntiCropMargin) modalInstaAntiCropMargin.value = margin;
    if (modalInstaAntiCropMarginVal) modalInstaAntiCropMarginVal.textContent = `${margin}%`;
    if (modalInstaMarginBox) {
      modalInstaMarginBox.classList.toggle('opacity-40', !antiCrop);
      modalInstaMarginBox.classList.toggle('pointer-events-none', !antiCrop);
    }
  } else if (platformKey === 'youtube') {
    if (modalYouTubeAspect) modalYouTubeAspect.value = data.aspect || 'horizontal';
    if (modalYouTubeFitMode) modalYouTubeFitMode.value = data.ytFitMode || 'blur';
    if (modalYouTubeBitrate) modalYouTubeBitrate.value = parseInt(data.bitrate, 10) || 3500;
  }
}

function collectModalFields(platformKey) {
  const base = {
    streamUrl: modalPlatformUrl ? modalPlatformUrl.value.trim() : '',
    streamKey: modalPlatformKey ? modalPlatformKey.value.trim() : ''
  };

  if (platformKey === 'instagram') {
    base.instaAntiCrop = modalInstaAntiCrop ? modalInstaAntiCrop.checked : true;
    base.instaAntiCropMargin = modalInstaAntiCropMargin ? parseInt(modalInstaAntiCropMargin.value, 10) || 15 : 15;
  } else if (platformKey === 'youtube') {
    base.aspect = modalYouTubeAspect ? modalYouTubeAspect.value : 'horizontal';
    base.ytFitMode = modalYouTubeFitMode ? modalYouTubeFitMode.value : 'blur';
    base.bitrate = modalYouTubeBitrate ? parseInt(modalYouTubeBitrate.value, 10) || 3500 : 3500;
  }

  return base;
}

function openPlatformModal(platformKey) {
  if (!platformConfigModal || !PLATFORM_META[platformKey]) return;
  activeModalPlatform = platformKey;
  const meta = PLATFORM_META[platformKey];

  if (platformModalIcon) {
    platformModalIcon.className = meta.iconClass;
    platformModalIcon.innerHTML = meta.iconSvg;
  }
  if (platformModalTitle) platformModalTitle.textContent = `تنظیمات و پروفایل‌های ${meta.label}`;
  if (platformModalSubtitle) platformModalSubtitle.textContent = meta.subtitle;
  if (modalPlatformUrl) modalPlatformUrl.placeholder = meta.urlPlaceholder;
  if (modalPlatformKey) modalPlatformKey.placeholder = meta.keyPlaceholder;
  if (modalPlatformProfileName) modalPlatformProfileName.value = '';

  // Toggle platform-specific option panels
  if (modalRubikaOptions) modalRubikaOptions.classList.toggle('hidden', platformKey !== 'rubika');
  if (modalInstaOptions) modalInstaOptions.classList.toggle('hidden', platformKey !== 'instagram');
  if (modalYouTubeOptions) modalYouTubeOptions.classList.toggle('hidden', platformKey !== 'youtube');

  renderModalProfilesDropdown(platformKey);
  populateModalFieldsFromData(platformKey, platformState[platformKey]);

  platformConfigModal.classList.remove('hidden');
  requestAnimationFrame(() => {
    platformConfigModal.classList.remove('opacity-0');
    if (platformConfigCard) platformConfigCard.classList.remove('scale-95', 'opacity-0');
  });
}

function closePlatformModal() {
  if (!platformConfigModal) return;
  platformConfigModal.classList.add('opacity-0');
  if (platformConfigCard) platformConfigCard.classList.add('scale-95', 'opacity-0');
  setTimeout(() => {
    platformConfigModal.classList.add('hidden');
    activeModalPlatform = null;
  }, 180);
}

function initPlatformModalHandlers() {
  document.querySelectorAll('[data-open-platform]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPlatformModal(btn.getAttribute('data-open-platform'));
    });
  });

  if (closePlatformModalBtn) closePlatformModalBtn.addEventListener('click', closePlatformModal);
  if (modalCancelPlatformBtn) modalCancelPlatformBtn.addEventListener('click', closePlatformModal);
  if (platformConfigModal) {
    platformConfigModal.addEventListener('click', (e) => {
      if (e.target === platformConfigModal) closePlatformModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && platformConfigModal && !platformConfigModal.classList.contains('hidden')) {
      const confirmModal = document.getElementById('confirmModal');
      if (confirmModal && !confirmModal.classList.contains('hidden')) return;
      closePlatformModal();
    }
  });

  // Smart auto-extract for Rubika "کپی متن" popup (Stream url + Stream key + optional bitrate/dimensions)
  function normalizeDigitsAndBidi(input) {
    return String(input || '')
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u200b\ufeff]/g, '')
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  }

  function parseStreamTextBlock(rawText) {
    const text = normalizeDigitsAndBidi(rawText);
    if (!text.trim()) return null;

    let streamUrl = '';
    const urlMatch = text.match(/\/?(rtmps?:\/\/[^\s"'<>]+)/i);
    if (urlMatch) {
      streamUrl = urlMatch[1].replace(/\/+$/, '');
      if (urlMatch[0].startsWith('/')) {
        streamUrl = `${streamUrl}/`;
      }
    }

    let streamKey = '';
    const keySectionMatch = text.match(/stream\s*key\s*:?\s*([\s\S]*?)(?=(?:\n\s*(?:با\s*استفاده|مناسب\s*ترین|مناسب‌ترین|توجه|note|recommended))|$)/i);
    if (keySectionMatch && keySectionMatch[1]) {
      streamKey = keySectionMatch[1].replace(/\s+/g, '').trim();
    }

    // Fallback: if no "Stream key:" label, look for a key with ?pt=...
    if (!streamKey) {
      const fallbackMatch = text.match(/([a-z0-9]{16,}(?:\?pt=[a-z0-9._-]+)?)/i);
      if (fallbackMatch && !streamUrl.includes(fallbackMatch[1])) {
        streamKey = fallbackMatch[1].trim();
      }
    }

    const widthMatch = text.match(/عرض\s*(\d{3,4})\s*px/i);
    const heightMatch = text.match(/ارتفاع\s*(\d{3,4})\s*px/i);
    const bitrateMatch = text.match(/بیت\s*ریت\s*(\d{3,5})\s*kbps/i);

    if (!streamUrl && !streamKey) return null;
    return {
      streamUrl,
      streamKey,
      width: widthMatch ? parseInt(widthMatch[1], 10) : null,
      height: heightMatch ? parseInt(heightMatch[1], 10) : null,
      bitrate: bitrateMatch ? parseInt(bitrateMatch[1], 10) : null
    };
  }

  function applyParsedRubikaBlock(rawText, fromField = false) {
    const parsed = parseStreamTextBlock(rawText);
    if (!parsed) {
      if (!fromField) {
        showToast('متن کلیپ‌بورد شامل Stream url یا Stream key معتبر نبود.', 'warning');
      }
      return false;
    }
    if (parsed.streamUrl && modalPlatformUrl) {
      modalPlatformUrl.value = parsed.streamUrl;
    }
    if (parsed.streamKey && modalPlatformKey) {
      modalPlatformKey.value = parsed.streamKey;
    }
    if (rubikaRawPasteInput) {
      rubikaRawPasteInput.value = '';
    }
    const details = [];
    if (parsed.streamUrl) details.push('آدرس سرور');
    if (parsed.streamKey) details.push('کلید پخش');
    if (parsed.width && parsed.height && videoWidthInput && videoHeightInput) {
      videoWidthInput.value = parsed.width;
      videoHeightInput.value = parsed.height;
      details.push(`${parsed.width}×${parsed.height}`);
    }
    if (parsed.bitrate && videoBitrateInput) {
      videoBitrateInput.value = parsed.bitrate;
      details.push(`${parsed.bitrate}kbps`);
    }
    updateDataUsageEstimate();
    showToast(`استخراج خودکار انجام شد: ${details.join('، ')}`, 'success');
    return true;
  }

  [modalPlatformUrl, modalPlatformKey].forEach((inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
      if (!text) return;
      const looksLikeBlock = /stream\s*key/i.test(text) || (/rtmps?:\/\//i.test(text) && (text.includes('\n') || /\?pt=/i.test(text)));
      if (looksLikeBlock && applyParsedRubikaBlock(text, true)) {
        e.preventDefault();
      }
    });
  });

  if (rubikaRawPasteInput) {
    rubikaRawPasteInput.addEventListener('paste', (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData('text') || '';
      if (text && applyParsedRubikaBlock(text, false)) {
        e.preventDefault();
      }
    });
    rubikaRawPasteInput.addEventListener('input', () => {
      if (/rtmps?:\/\//i.test(rubikaRawPasteInput.value) && /stream\s*key/i.test(rubikaRawPasteInput.value)) {
        applyParsedRubikaBlock(rubikaRawPasteInput.value, true);
      }
    });
  }

  if (pasteRubikaClipboardBtn) {
    pasteRubikaClipboardBtn.addEventListener('click', async () => {
      try {
        if (!navigator.clipboard || !navigator.clipboard.readText) {
          throw new Error('مرورگر دسترسی مستقیم به کلیپ‌بورد را ندارد؛ متن را داخل کادر زیر پیست کنید.');
        }
        const text = await navigator.clipboard.readText();
        applyParsedRubikaBlock(text, false);
      } catch (err) {
        showToast(err.message || 'دسترسی به کلیپ‌بورد مجاز نشد؛ متن را با Ctrl+V داخل کادر پیست کنید.', 'warning');
        if (rubikaRawPasteInput) rubikaRawPasteInput.focus();
      }
    });
  }

  // Instagram margin slider inside popup
  if (modalInstaAntiCropMargin) {
    modalInstaAntiCropMargin.addEventListener('input', () => {
      if (modalInstaAntiCropMarginVal) {
        modalInstaAntiCropMarginVal.textContent = `${modalInstaAntiCropMargin.value}%`;
      }
    });
  }

  if (modalInstaAntiCrop) {
    modalInstaAntiCrop.addEventListener('change', () => {
      const enabled = modalInstaAntiCrop.checked;
      if (modalInstaMarginBox) {
        modalInstaMarginBox.classList.toggle('opacity-40', !enabled);
        modalInstaMarginBox.classList.toggle('pointer-events-none', !enabled);
      }
    });
  }

  // Selecting a profile inside the popup loads it immediately into the modal form
  if (modalPlatformProfileSelect) {
    modalPlatformProfileSelect.addEventListener('change', () => {
      if (!activeModalPlatform) return;
      const selected = modalPlatformProfileSelect.value;
      const profiles = getAllPlatformProfiles()[activeModalPlatform] || {};
      if (profiles[selected]) {
        populateModalFieldsFromData(activeModalPlatform, profiles[selected]);
        showToast(`اطلاعات پروفایل «${selected}» بارگذاری شد.`, 'info');
      }
    });
  }

  // Save new or update selected profile for this platform
  if (modalSavePlatformProfileBtn) {
    modalSavePlatformProfileBtn.addEventListener('click', () => {
      if (!activeModalPlatform) return;
      const typedName = modalPlatformProfileName ? modalPlatformProfileName.value.trim() : '';
      const targetName = typedName || (modalPlatformProfileSelect ? modalPlatformProfileSelect.value : '');
      if (!targetName) {
        showToast('نامی برای پروفایل وارد کنید.', 'warning');
        modalPlatformProfileName?.focus();
        return;
      }

      const data = collectModalFields(activeModalPlatform);
      const all = getAllPlatformProfiles();
      all[activeModalPlatform][targetName] = data;
      saveAllPlatformProfiles(all);

      platformState[activeModalPlatform] = {
        ...platformState[activeModalPlatform],
        ...data,
        activeProfile: targetName
      };

      if (modalPlatformProfileName) modalPlatformProfileName.value = '';
      renderModalProfilesDropdown(activeModalPlatform, targetName);
      renderAllQuickProfileSelects();
      updatePlatformSummaries();
      notifyConfigChange();

      showToast(`پروفایل «${targetName}» برای ${PLATFORM_META[activeModalPlatform].label} ذخیره شد.`, 'success');
    });
  }

  // Delete custom profile for this platform (via custom glassmorphic confirm popup)
  if (modalDeletePlatformProfileBtn) {
    modalDeletePlatformProfileBtn.addEventListener('click', async () => {
      if (!activeModalPlatform || !modalPlatformProfileSelect) return;
      const name = modalPlatformProfileSelect.value;
      if (DEFAULT_PLATFORM_PROFILES[activeModalPlatform][name]) {
        showToast('پروفایل‌های پیش‌فرض قابل حذف نیستند.', 'warning');
        return;
      }

      const ok = await showConfirmModal({
        title: 'حذف پروفایل شبکه',
        message: `آیا از حذف پروفایل «${name}» از ${PLATFORM_META[activeModalPlatform].label} اطمینان دارید؟`,
        confirmText: 'حذف پروفایل',
        cancelText: 'انصراف',
        variant: 'danger'
      });
      if (!ok) return;

      const all = getAllPlatformProfiles();
      if (all[activeModalPlatform][name]) {
        delete all[activeModalPlatform][name];
        saveAllPlatformProfiles(all);

        const remaining = Object.keys(all[activeModalPlatform]);
        const fallbackName = remaining[0];
        if (fallbackName) {
          applyProfileToPlatform(activeModalPlatform, fallbackName, true);
          renderModalProfilesDropdown(activeModalPlatform, fallbackName);
          populateModalFieldsFromData(activeModalPlatform, all[activeModalPlatform][fallbackName]);
        }
        showToast(`پروفایل «${name}» حذف شد.`, 'info');
      }
    });
  }

  // Apply & Close popup
  if (modalApplyPlatformBtn) {
    modalApplyPlatformBtn.addEventListener('click', () => {
      if (!activeModalPlatform) return;
      const data = collectModalFields(activeModalPlatform);
      const selectedProfile = modalPlatformProfileSelect ? modalPlatformProfileSelect.value : platformState[activeModalPlatform].activeProfile;

      platformState[activeModalPlatform] = {
        ...platformState[activeModalPlatform],
        ...data,
        activeProfile: selectedProfile
      };

      // Also keep custom profile synced with latest edits if user modified their saved profile
      const all = getAllPlatformProfiles();
      if (selectedProfile && all[activeModalPlatform][selectedProfile]) {
        all[activeModalPlatform][selectedProfile] = { ...all[activeModalPlatform][selectedProfile], ...data };
        saveAllPlatformProfiles(all);
      }

      updatePlatformSummaries();
      notifyConfigChange();
      showToast(`تنظیمات ${PLATFORM_META[activeModalPlatform].label} ذخیره و اعمال شد.`, 'success');
      closePlatformModal();
    });
  }

  // Main-row quick profile dropdowns
  const bindQuickSelect = (el, platformKey) => {
    if (!el) return;
    el.addEventListener('change', () => {
      applyProfileToPlatform(platformKey, el.value);
    });
  };
  bindQuickSelect(rubikaQuickProfile, 'rubika');
  bindQuickSelect(instaQuickProfile, 'instagram');
  bindQuickSelect(youtubeQuickProfile, 'youtube');

  // Enable/Disable toggles (independent live toggle without interrupting other platforms!)
  if (destRubikaEnable) {
    destRubikaEnable.addEventListener('change', () => {
      platformState.rubika.enabled = destRubikaEnable.checked;
      notifyConfigChange();
      toggleBuiltInDestinationLive('rubika', 'روبیکا', {
        streamUrl: (platformState.rubika.streamUrl || '').trim(),
        streamKey: (platformState.rubika.streamKey || '').trim(),
        enabled: destRubikaEnable.checked,
        aspect: 'vertical'
      });
    });
  }
  if (destInstaEnable) {
    destInstaEnable.addEventListener('change', () => {
      platformState.instagram.enabled = destInstaEnable.checked;
      notifyConfigChange();
      toggleBuiltInDestinationLive('instagram', 'اینستاگرام', {
        streamUrl: (platformState.instagram.streamUrl || '').trim(),
        streamKey: (platformState.instagram.streamKey || '').trim(),
        enabled: destInstaEnable.checked,
        instaAntiCrop: platformState.instagram.instaAntiCrop !== false,
        instaAntiCropMargin: parseInt(platformState.instagram.instaAntiCropMargin, 10) || 15
      });
    });
  }
  if (destYouTubeEnable) {
    destYouTubeEnable.addEventListener('change', () => {
      platformState.youtube.enabled = destYouTubeEnable.checked;
      notifyConfigChange();
      toggleBuiltInDestinationLive('youtube', 'یوتیوب', {
        streamUrl: (platformState.youtube.streamUrl || '').trim(),
        streamKey: (platformState.youtube.streamKey || '').trim(),
        enabled: destYouTubeEnable.checked,
        aspect: platformState.youtube.aspect || 'horizontal',
        ytFitMode: platformState.youtube.ytFitMode || 'blur',
        bitrate: parseInt(platformState.youtube.bitrate, 10) || 3500
      });
    });
  }
}

// ====================== Multi-Image Overlays ======================
function saveOverlaysToStorage() {
  localStorage.setItem(OVERLAYS_STORAGE_KEY, JSON.stringify(overlaysList));
}

function loadOverlaysFromStorage() {
  try {
    const raw = localStorage.getItem(OVERLAYS_STORAGE_KEY);
    overlaysList = raw ? JSON.parse(raw) : [];
  } catch (_) {
    overlaysList = [];
  }
  renderOverlaysList();
}

function renderOverlaysList() {
  if (!overlaysContainer) return;

  if (overlaysList.length === 0) {
    overlaysContainer.innerHTML = `
      <div class="p-4 rounded-2xl border border-dashed border-[#cfd6e0] bg-[#f3f5f8] text-center space-y-1.5">
        <p class="text-xs text-[#4c5563] font-medium">هیچ نشان یا تصویری اضافه نشده است.</p>
        <p class="text-[11px] text-[#737d8c]">با زدن دکمه «افزودن تصویر» می‌توانید لوگو، نشان یا بنر روی تصویر قرار دهید.</p>
      </div>
    `;
    return;
  }

  overlaysContainer.innerHTML = overlaysList
    .map((ov, index) => {
      const hasImage = Boolean(ov.path);
      return `
        <div class="p-3 rounded-2xl border border-[#e1e5eb] bg-[#f4f7f9] space-y-2.5" data-overlay-id="${ov.id}">
          <div class="flex items-center justify-between pb-1.5 border-b border-[#e5e9ef]">
            <div class="flex items-center gap-2">
              <span class="w-2 h-2 rounded-full ${ov.enabled ? 'bg-[#85ced1] ring-2 ring-[#0e1318]/20' : 'bg-slate-300'}"></span>
              <span class="text-xs font-bold text-[#0e1318]">${escapeHtml(ov.name || `لایه تصویر ${index + 1}`)}</span>
            </div>

            <div class="flex items-center gap-2">
              <label class="apple-toggle flex items-center gap-1.5" title="فعال/غیرفعال‌سازی این لایه">
                <input type="checkbox" class="apple-toggle-input overlay-toggle-input" data-index="${index}" ${ov.enabled ? 'checked' : ''}>
                <span class="apple-toggle-track"><span class="apple-toggle-thumb"></span></span>
              </label>

              <button type="button" class="btn-brand-rose px-2.5 py-1 text-[10.5px] font-bold rounded-full overlay-delete-btn" data-index="${index}" title="حذف این لایه">
                حذف
              </button>
            </div>
          </div>

          <div class="flex items-center gap-3">
            ${
              hasImage
                ? `
              <div class="w-12 h-12 rounded-xl border border-brand-border bg-slate-50 p-1 shrink-0 flex items-center justify-center overflow-hidden">
                <img src="${ov.path}" alt="نشان" class="w-full h-full object-contain">
              </div>
              <div class="flex-1 min-w-0">
                <span class="font-mono-code font-bold text-xs text-brand-950 block truncate">${escapeHtml(ov.filename || 'تصویر')}</span>
                <label class="cursor-pointer text-[11px] text-brand-700 hover:text-brand-900 font-bold block mt-0.5">
                  تغییر فایل
                  <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/webm,video/mp4" class="hidden overlay-file-input" data-index="${index}">
                </label>
              </div>
            `
                : `
              <label class="w-full py-2.5 px-3 rounded-xl border border-dashed border-brand-primary/40 bg-brand-50/50 hover:bg-brand-50 cursor-pointer flex items-center justify-center gap-2 text-xs font-bold text-brand-900 transition-all">
                <svg xmlns="http://www.w3.org/2000/svg" class="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                <span>انتخاب فایل لوگو / نشان</span>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif,video/webm,video/mp4" class="hidden overlay-file-input" data-index="${index}">
              </label>
            `
            }
          </div>

          <div class="grid grid-cols-2 gap-2 pt-1 border-t border-brand-border/40">
            <div>
              <label class="block text-[10px] text-slate-500 mb-0.5">موقعیت در صفحه</label>
              <select class="w-full bento-input px-2 py-1 text-[11px] font-semibold text-brand-900 overlay-position-select" data-index="${index}">
                <option value="top_right" ${ov.position === 'top_right' ? 'selected' : ''}>بالا - راست</option>
                <option value="top_left" ${ov.position === 'top_left' ? 'selected' : ''}>بالا - چپ</option>
                <option value="bottom_right" ${ov.position === 'bottom_right' ? 'selected' : ''}>پایین - راست</option>
                <option value="bottom_left" ${ov.position === 'bottom_left' ? 'selected' : ''}>پایین - چپ</option>
                <option value="center" ${ov.position === 'center' ? 'selected' : ''}>مرکز صفحه</option>
                <option value="full_frame" ${ov.position === 'full_frame' ? 'selected' : ''}>تمام‌کادر (پوشش کامل)</option>
              </select>
            </div>

            <div>
              <label class="block text-[10px] text-slate-500 mb-0.5">چرخش لایه</label>
              <select class="w-full bento-input px-2 py-1 text-[11px] font-semibold text-brand-900 overlay-rotation-select" data-index="${index}">
                <option value="0" ${ov.rotation === '0' ? 'selected' : ''}>بدون چرخش (۰°)</option>
                <option value="90" ${ov.rotation === '90' ? 'selected' : ''}>۹۰° ساعتگرد</option>
                <option value="270" ${ov.rotation === '270' ? 'selected' : ''}>۹۰° پادساعتگرد</option>
                <option value="180" ${ov.rotation === '180' ? 'selected' : ''}>۱۸۰° وارونه</option>
              </select>
            </div>
          </div>

          <div class="space-y-1.5 pt-1 border-t border-brand-border/40 text-[11px]">
            <div class="flex items-center gap-2">
              <span class="text-slate-500 text-[10px] shrink-0 w-16">فاصله افقی:</span>
              <input type="range" min="0" max="400" value="${ov.marginX || 25}" class="w-full overlay-marginX-slider" data-index="${index}">
              <span class="font-mono-code font-bold text-brand-900 text-[10px] w-9 text-left">${ov.marginX || 25}px</span>
            </div>

            <div class="flex items-center gap-2">
              <span class="text-slate-500 text-[10px] shrink-0 w-16">فاصله عمودی:</span>
              <input type="range" min="0" max="400" value="${ov.marginY || 25}" class="w-full overlay-marginY-slider" data-index="${index}">
              <span class="font-mono-code font-bold text-brand-900 text-[10px] w-9 text-left">${ov.marginY || 25}px</span>
            </div>

            <div class="flex items-center gap-2 ${ov.position === 'full_frame' ? 'opacity-40 pointer-events-none' : ''}">
              <span class="text-slate-500 text-[10px] shrink-0 w-16">اندازه نشان:</span>
              <input type="range" min="5" max="100" value="${ov.scale || 20}" class="w-full overlay-scale-slider" data-index="${index}">
              <span class="font-mono-code font-bold text-brand-900 text-[10px] w-9 text-left">${ov.position === 'full_frame' ? 'کامل' : `${ov.scale || 20}%`}</span>
            </div>

            <div class="flex items-center gap-2">
              <span class="text-slate-500 text-[10px] shrink-0 w-16">شفافیت:</span>
              <input type="range" min="10" max="100" value="${ov.opacity || 100}" class="w-full overlay-opacity-slider" data-index="${index}">
              <span class="font-mono-code font-bold text-brand-900 text-[10px] w-9 text-left">${ov.opacity || 100}%</span>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  attachOverlayEventListeners();
}

function attachOverlayEventListeners() {
  if (!overlaysContainer) return;

  overlaysContainer.querySelectorAll('.overlay-toggle-input').forEach((input) => {
    input.addEventListener('change', (e) => {
      const idx = parseInt(e.target.getAttribute('data-index'), 10);
      if (overlaysList[idx]) {
        overlaysList[idx].enabled = e.target.checked;
        saveOverlaysToStorage();
        notifyConfigChange();
      }
    });
  });

  overlaysContainer.querySelectorAll('.overlay-delete-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-index'), 10);
      if (overlaysList[idx]) {
        overlaysList.splice(idx, 1);
        saveOverlaysToStorage();
        renderOverlaysList();
        notifyConfigChange();
        showToast('لایه تصویری حذف شد.', 'info');
      }
    });
  });

  overlaysContainer.querySelectorAll('.overlay-file-input').forEach((input) => {
    input.addEventListener('change', async (e) => {
      const idx = parseInt(input.getAttribute('data-index'), 10);
      const file = e.target.files[0];
      if (!file || !overlaysList[idx]) return;

      const formData = new FormData();
      formData.append('overlay', file);

      try {
        showToast('در حال بارگذاری تصویر نشان...', 'info');
        const res = await fetch('/api/upload-overlay', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.success) {
          overlaysList[idx].path = data.filePath;
          overlaysList[idx].filename = data.filename;
          overlaysList[idx].enabled = true;
          saveOverlaysToStorage();
          renderOverlaysList();
          notifyConfigChange();
          showToast('تصویر نشان با موفقیت ثبت شد.', 'success');
        } else {
          showToast(data.message || 'خطا در بارگذاری تصویر.', 'error');
        }
      } catch (err) {
        showToast(`خطای ارتباط: ${err.message}`, 'error');
      }
    });
  });

  overlaysContainer.querySelectorAll('.overlay-position-select').forEach((sel) => {
    sel.addEventListener('change', () => {
      const idx = parseInt(sel.getAttribute('data-index'), 10);
      if (overlaysList[idx]) {
        overlaysList[idx].position = sel.value;
        saveOverlaysToStorage();
        renderOverlaysList();
        notifyConfigChange();
      }
    });
  });

  overlaysContainer.querySelectorAll('.overlay-rotation-select').forEach((sel) => {
    sel.addEventListener('change', () => {
      const idx = parseInt(sel.getAttribute('data-index'), 10);
      if (overlaysList[idx]) {
        overlaysList[idx].rotation = sel.value;
        saveOverlaysToStorage();
        notifyConfigChange();
      }
    });
  });

  const bindRange = (selector, prop, unit) => {
    overlaysContainer.querySelectorAll(selector).forEach((slider) => {
      slider.addEventListener('input', () => {
        const idx = parseInt(slider.getAttribute('data-index'), 10);
        if (overlaysList[idx]) {
          overlaysList[idx][prop] = parseInt(slider.value, 10);
          saveOverlaysToStorage();
          const display = slider.parentElement.querySelector('span:last-child');
          if (display) display.textContent = `${slider.value}${unit}`;
          notifyConfigChange();
        }
      });
    });
  };

  bindRange('.overlay-marginX-slider', 'marginX', 'px');
  bindRange('.overlay-marginY-slider', 'marginY', 'px');
  bindRange('.overlay-scale-slider', 'scale', '%');
  bindRange('.overlay-opacity-slider', 'opacity', '%');
}

// ====================== Custom Scenes & Visual Editor Integration ======================
function saveScenesToStorage() {
  localStorage.setItem(SCENES_STORAGE_KEY, JSON.stringify(scenesList));
}

function getActiveSceneObject() {
  return scenesList.find((s) => s.id === currentSceneName || s.name === currentSceneName) || scenesList[0] || null;
}

function loadScenesFromStorage() {
  try {
    const raw = localStorage.getItem(SCENES_STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw);
      if (Array.isArray(stored) && stored.length > 0) {
        scenesList = stored.map(normalizeScene);
      }
    } else {
      scenesList = scenesList.map((s) =>
        normalizeScene({
          ...s,
          sourceMode: s.id === 'scene_standby' ? 'color' : 'live',
          audioGain: s.id === 'scene_mute' || s.id === 'scene_standby' ? '0%' : '100%'
        })
      );
    }
  } catch (_) {
    scenesList = scenesList.map(normalizeScene);
  }
  renderScenesList();
}

function openEditorForScene(sceneId) {
  const idx = scenesList.findIndex((s) => s.id === sceneId);
  if (idx === -1) return;

  openSceneEditor(scenesList[idx], (updatedScene) => {
    scenesList[idx] = normalizeScene(updatedScene);
    saveScenesToStorage();
    renderScenesList();
    if (currentSceneName === updatedScene.id) {
      notifyConfigChange();
    }
  });
}

function renderScenesList() {
  if (!scenesContainer) return;
  const countBadge = document.getElementById('scenesCountBadge');
  if (countBadge) countBadge.textContent = String(scenesList.length);

  scenesContainer.innerHTML = scenesList
    .map((raw) => {
      const sc = normalizeScene(raw);
      const isActive = currentSceneName === sc.id || currentSceneName === sc.name;
      const txtCount = sc.textLayers.filter((t) => t.enabled && (t.text || '').trim()).length;
      const imgCount = sc.imageLayers.filter((i) => i.enabled && i.path).length;

      const metaParts = [];
      if (sc.sourceMode === 'color') metaParts.push('پرده رنگی');
      else if (sc.sourceMode === 'image') metaParts.push('پس‌زمینه تصویر');
      if (txtCount > 0) metaParts.push(`${txtCount} متن`);
      if (imgCount > 0) metaParts.push(`${imgCount} عکس`);
      if (sc.audioGain === '0%') metaParts.push('بی‌صدا');
      const subtitle = metaParts.length > 0 ? metaParts.join(' • ') : sc.desc || 'فید مستقیم';

      return `
        <div
          class="scene-btn px-3.5 py-2.5 rounded-2xl border ${isActive ? 'is-active-scene border-[#72d2dc]/60 text-[#eefbff]' : 'border-white/10 bg-[#132030]/75 hover:bg-[#1a2c42]/85 text-[#e6f0f8]'} text-right flex flex-col justify-between transition-colors relative group cursor-pointer"
          data-scene-id="${sc.id}"
        >
          <div class="flex items-center justify-between gap-1.5">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-1.5 h-1.5 rounded-full shrink-0 ${isActive ? 'bg-[#72e6cf]' : 'bg-[#6e859c]'}"></span>
              <span class="text-xs font-bold truncate ${isActive ? 'text-[#f2fcff]' : 'text-[#e6f0f8]'}">${escapeHtml(sc.name)}</span>
            </div>

            <div class="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                class="edit-scene-btn p-1 rounded-full ${isActive ? 'text-[#d8f8ff] hover:bg-white/15' : 'text-[#a1b7cc] hover:bg-white/10 hover:text-white'} transition-colors"
                data-scene-id="${sc.id}"
                title="ویرایش بصری سکانس (متن، عکس، پس‌زمینه)"
              >
                <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
              </button>
              ${
                !sc.isDefault
                  ? `<button type="button" class="delete-scene-btn p-1 rounded-full ${isActive ? 'text-[#d8f8ff]/80 hover:text-rose-300 hover:bg-rose-500/20' : 'text-[#8ba2b8] hover:text-rose-400 hover:bg-rose-500/15'} transition-colors" data-scene-id="${sc.id}" title="حذف سکانس">
                      <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 pointer-events-none" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>`
                  : ''
              }
            </div>
          </div>
          <span class="text-[10px] ${isActive ? 'text-[#c9eef6] font-medium' : 'text-[#8ca3b9]'} mt-0.5 block truncate px-0.5">${escapeHtml(subtitle)}</span>
        </div>
      `;
    })
    .join('');

  attachSceneEventListeners();
}

function attachSceneEventListeners() {
  if (!scenesContainer) return;

  scenesContainer.querySelectorAll('.edit-scene-btn').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditorForScene(btn.getAttribute('data-scene-id'));
    });
  });

  scenesContainer.querySelectorAll('.scene-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      if (e.target.closest('.delete-scene-btn') || e.target.closest('.edit-scene-btn')) return;
      const scId = btn.getAttribute('data-scene-id');
      const sc = scenesList.find((s) => s.id === scId);
      if (!sc) return;

      currentSceneName = sc.id;
      renderScenesList();

      if (sc.overlaysEnabled !== undefined) {
        overlaysList.forEach((ov) => {
          ov.enabled = sc.overlaysEnabled;
        });
        saveOverlaysToStorage();
        renderOverlaysList();
      }

      // Studio Mode: stage scene in Preview without pushing to live air until Cut/Fade is pressed
      if (getStudioModeState().enabled) {
        showToast(`سکانس «${sc.name}» در Preview آماده شد — برای پخش دکمه «ارسال به آنتن» را بزنید.`, 'info');
        notifyConfigChange();
        return;
      }

      try {
        const res = await fetch('/api/scene/switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scene: sc.name, config: getCurrentFormConfig(), transition: 'fade' })
        });
        const data = await res.json();
        if (data && data.appliedLive) {
          showToast(data.message || `سکانس «${sc.name}» روی پخش زنده اعمال شد.`, 'success');
          onSceneAppliedLive();
        } else {
          showToast(`سکانس «${sc.name}» فعال شد.`, 'success');
        }
      } catch (_) {
        showToast(`سکانس «${sc.name}» فعال شد.`, 'success');
      }

      notifyConfigChange();
    });
  });

  scenesContainer.querySelectorAll('.delete-scene-btn').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const scId = btn.getAttribute('data-scene-id');
      const idx = scenesList.findIndex((s) => s.id === scId);
      if (idx === -1 || scenesList[idx].isDefault) return;

      const deletedName = scenesList[idx].name;
      const ok = await showConfirmModal({
        title: 'حذف سکانس',
        message: `آیا از حذف سکانس «${deletedName}» اطمینان دارید؟`,
        confirmText: 'حذف سکانس',
        cancelText: 'انصراف',
        variant: 'danger'
      });
      if (!ok) return;

      scenesList.splice(idx, 1);
      if (currentSceneName === scId) currentSceneName = scenesList[0]?.id || 'scene_live';
      saveScenesToStorage();
      renderScenesList();
      notifyConfigChange();
      showToast(`سکانس «${deletedName}» حذف شد.`, 'info');
    });
  });
}

// ====================== Input Source & Telewebion Live Integration ======================
function setTelewebionStatus(mode, text, meta = '') {
  if (telewebionStatusDot) {
    if (mode === 'ok') telewebionStatusDot.className = 'w-2 h-2 rounded-full bg-[#85ced1] ring-1 ring-[#0e1318]/25 shrink-0';
    else if (mode === 'loading') telewebionStatusDot.className = 'w-2 h-2 rounded-full bg-amber-500 animate-ping shrink-0';
    else if (mode === 'error') telewebionStatusDot.className = 'w-2 h-2 rounded-full bg-rose-500 shrink-0';
    else telewebionStatusDot.className = 'w-2 h-2 rounded-full bg-slate-400 shrink-0';
  }
  if (telewebionStatusText) telewebionStatusText.textContent = text;
  if (telewebionMetaBadge) {
    if (meta) {
      telewebionMetaBadge.textContent = meta;
      telewebionMetaBadge.classList.remove('hidden');
    } else {
      telewebionMetaBadge.textContent = '';
      telewebionMetaBadge.classList.add('hidden');
    }
  }
}

function setSourceType(type, save = true) {
  const allowed = ['srt', 'telewebion', 'local_media', 'capture'];
  activeSourceType = allowed.includes(type) ? type : 'srt';
  sourceTabButtons.forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-source-tab') === activeSourceType);
  });
  if (srtSourcePanel) srtSourcePanel.classList.toggle('hidden', activeSourceType !== 'srt');
  if (telewebionSourcePanel) telewebionSourcePanel.classList.toggle('hidden', activeSourceType !== 'telewebion');
  if (localMediaSourcePanel) localMediaSourcePanel.classList.toggle('hidden', activeSourceType !== 'local_media');
  if (captureSourcePanel) captureSourcePanel.classList.toggle('hidden', activeSourceType !== 'capture');

  if (activeSourceType === 'telewebion' && !telewebionChannelsLoaded) {
    loadTelewebionChannels();
  }
  if (save) notifyConfigChange();
}

function renderTelewebionCategories() {
  if (!telewebionCategoriesEl) return;
  telewebionCategoriesEl.innerHTML = telewebionCategories
    .map(
      (cat) => `
        <button
          type="button"
          class="tw-cat-chip px-2.5 py-1 rounded-full text-[10px] font-bold ${telewebionActiveCategory === cat.key ? 'is-active' : ''}"
          data-tw-cat="${escapeHtml(cat.key)}"
        >
          ${escapeHtml(cat.label)} (${cat.count.toLocaleString('fa-IR')})
        </button>
      `
    )
    .join('');

  telewebionCategoriesEl.querySelectorAll('[data-tw-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      telewebionActiveCategory = btn.getAttribute('data-tw-cat') || 'all';
      renderTelewebionCategories();
      renderTelewebionChannels();
    });
  });
}

function renderTelewebionChannels() {
  if (!telewebionChannelsGrid) return;
  const query = (telewebionSearchInput ? telewebionSearchInput.value : '').trim().toLowerCase();
  const currentInput = (telewebionInput ? telewebionInput.value : '').trim().toLowerCase();

  const filtered = telewebionChannels.filter((ch) => {
    const matchCat = telewebionActiveCategory === 'all' || ch.category === telewebionActiveCategory;
    if (!matchCat) return false;
    if (!query) return true;
    return (
      ch.name.toLowerCase().includes(query) ||
      ch.slug.toLowerCase().includes(query) ||
      (ch.categoryLabel || '').toLowerCase().includes(query)
    );
  });

  if (filtered.length === 0) {
    telewebionChannelsGrid.innerHTML =
      '<span class="col-span-full text-center text-[11px] text-slate-400 py-3">شبکه‌ای با این جستجو یافت نشد.</span>';
    return;
  }

  telewebionChannelsGrid.innerHTML = filtered
    .map((ch) => {
      const isSelected = currentInput === ch.slug || (telewebionResolved && telewebionResolved.slug === ch.slug);
      return `
        <button
          type="button"
          class="tw-channel-btn p-2 rounded-xl text-right flex items-center justify-between gap-1.5 ${isSelected ? 'is-selected' : ''}"
          data-tw-slug="${escapeHtml(ch.slug)}"
          title="${escapeHtml(ch.name)} (${escapeHtml(ch.slug)})"
        >
          <span class="text-[11px] font-bold truncate">${escapeHtml(ch.name)}</span>
          <span class="w-1.5 h-1.5 rounded-full shrink-0 ${isSelected ? 'bg-[#85ced1]' : 'bg-slate-300'}"></span>
        </button>
      `;
    })
    .join('');

  telewebionChannelsGrid.querySelectorAll('[data-tw-slug]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const slug = btn.getAttribute('data-tw-slug');
      if (!slug) return;
      if (telewebionInput) telewebionInput.value = slug;
      notifyConfigChange();
      const shouldAutoSwitchPreview = getPreviewMode() === 'telewebion';
      const resolved = await resolveTelewebionChannel(slug, telewebionPreferredQuality, { silent: false });
      if (resolved && shouldAutoSwitchPreview) {
        await launchTelewebionFinalPreview(slug, telewebionQualitySelect?.value || telewebionPreferredQuality || '720p');
      }
    });
  });
}

async function loadTelewebionChannels() {
  if (!telewebionChannelsGrid) return;
  try {
    const res = await fetch('/api/telewebion/channels');
    const data = await res.json();
    if (data.success && Array.isArray(data.channels)) {
      telewebionChannels = data.channels;
      telewebionCategories = Array.isArray(data.categories) ? data.categories : [];
      telewebionChannelsLoaded = true;
      renderTelewebionCategories();
      renderTelewebionChannels();
    } else {
      telewebionChannelsGrid.innerHTML =
        '<span class="col-span-full text-center text-[11px] text-rose-500 py-3">خطا در دریافت فهرست شبکه‌های تلوبیون.</span>';
    }
  } catch (_) {
    telewebionChannelsGrid.innerHTML =
      '<span class="col-span-full text-center text-[11px] text-rose-500 py-3">ارتباط با سرور برای دریافت لیست شبکه‌ها برقرار نشد.</span>';
  }
}

function populateTelewebionQualitySelect(variants, selectedKey) {
  if (!telewebionQualitySelect) return;
  telewebionQualitySelect.innerHTML = '';

  if (Array.isArray(variants) && variants.length > 0) {
    // Show highest-to-lowest for convenience
    [...variants].reverse().forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.key;
      const bwKbps = v.bandwidth ? ` • ${Math.round(v.bandwidth / 1000)}k` : '';
      opt.textContent = `${v.label}${bwKbps}`;
      telewebionQualitySelect.appendChild(opt);
    });
  } else {
    [
      ['1080p50', '1080p 50fps (فوق‌روان)'],
      ['1080p', '1080p (Full HD)'],
      ['720p', '720p (HD - پیشنهادی)'],
      ['480p', '480p (اقتصادی)'],
      ['240p', '240p (کم‌مصرف)']
    ].forEach(([val, lbl]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      telewebionQualitySelect.appendChild(opt);
    });
  }

  const bestOpt = document.createElement('option');
  bestOpt.value = 'best';
  bestOpt.textContent = 'بالاترین کیفیت موجود';
  telewebionQualitySelect.appendChild(bestOpt);

  const lowOpt = document.createElement('option');
  lowOpt.value = 'lowest';
  lowOpt.textContent = 'کمترین کیفیت موجود';
  telewebionQualitySelect.appendChild(lowOpt);

  const hasExact = Array.from(telewebionQualitySelect.options).some((o) => o.value === selectedKey);
  if (hasExact) {
    telewebionQualitySelect.value = selectedKey;
  } else if (Array.from(telewebionQualitySelect.options).some((o) => o.value === telewebionPreferredQuality)) {
    telewebionQualitySelect.value = telewebionPreferredQuality;
  }
}

function getActiveTelewebionVariant(resolved) {
  if (!resolved || !Array.isArray(resolved.variants) || resolved.variants.length === 0) {
    return resolved?.selectedVariant || null;
  }
  const desired = (telewebionQualitySelect ? telewebionQualitySelect.value : telewebionPreferredQuality) || '720p';
  if (desired === 'best') return resolved.variants[resolved.variants.length - 1];
  if (desired === 'lowest') return resolved.variants[0];
  return (
    resolved.variants.find((v) => v.key === desired) ||
    resolved.selectedVariant ||
    resolved.variants[0]
  );
}

async function resolveTelewebionChannel(rawInput, quality = '720p', { silent = false } = {}) {
  const input = (rawInput || '').trim();
  if (!input) {
    setTelewebionStatus('error', 'نام شبکه، لینک لایو تلوبیون یا آدرس m3u8 را وارد کنید.');
    if (!silent) showToast('ابتدا یک شبکه یا لینک تلوبیون را انتخاب کنید.', 'warning');
    return null;
  }

  const seq = ++telewebionResolveSeq;
  if (telewebionResolveBtn) telewebionResolveBtn.disabled = true;
  if (telewebionResolveBtnText) telewebionResolveBtnText.textContent = 'در حال بررسی...';
  setTelewebionStatus('loading', 'در حال دریافت اطلاعات و کیفیت‌های فعال از تلوبیون...');

  try {
    const res = await fetch('/api/telewebion/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input, quality })
    });
    const data = await res.json();

    // Ignore stale responses if user clicked another channel in the meantime
    if (seq !== telewebionResolveSeq) return null;

    if (!res.ok || !data.success) {
      telewebionResolved = null;
      setTelewebionStatus('error', data.message || 'خطا در دریافت پخش زنده این شبکه.');
      if (!silent) showToast(data.message || 'خطا در دریافت پخش زنده تلوبیون.', 'error');
      return null;
    }

    telewebionResolved = data;
    const selectedKey = data.selectedVariant?.key || quality;
    populateTelewebionQualitySelect(data.variants, selectedKey);
    const activeVar = getActiveTelewebionVariant(data);
    const metaParts = [];
    if (activeVar?.resolution) metaParts.push(activeVar.resolution);
    else if (activeVar?.key) metaParts.push(activeVar.key);
    if (activeVar?.bandwidth) metaParts.push(`${Math.round(activeVar.bandwidth / 1000)} kbps`);

    setTelewebionStatus(
      'ok',
      `متصل و آماده: ${data.channelName} (${data.variants.length.toLocaleString('fa-IR')} کیفیت فعال)`,
      metaParts.join(' • ')
    );
    renderTelewebionChannels();
    notifyConfigChange();
    if (!silent) showToast(`پخش زنده «${data.channelName}» آماده است.`, 'success');
    return data;
  } catch (err) {
    if (seq !== telewebionResolveSeq) return null;
    telewebionResolved = null;
    setTelewebionStatus('error', `خطای ارتباط با سرور: ${err.message}`);
    if (!silent) showToast(`خطای ارتباط: ${err.message}`, 'error');
    return null;
  } finally {
    if (seq === telewebionResolveSeq) {
      if (telewebionResolveBtn) telewebionResolveBtn.disabled = false;
      if (telewebionResolveBtnText) telewebionResolveBtnText.textContent = 'بررسی و دریافت کیفیت';
    }
  }
}

function syncTelewebionLogoUI() {
  if (twLogoWInput) twLogoWInput.value = telewebionLogoRect.wPct;
  if (twLogoHInput) twLogoHInput.value = telewebionLogoRect.hPct;
  if (twLogoRightInput) twLogoRightInput.value = telewebionLogoRect.rightPct;
  if (twLogoBottomInput) twLogoBottomInput.value = telewebionLogoRect.bottomPct;
  if (twLogoWVal) twLogoWVal.textContent = `${Number(telewebionLogoRect.wPct).toFixed(1)}%`;
  if (twLogoHVal) twLogoHVal.textContent = `${Number(telewebionLogoRect.hPct).toFixed(1)}%`;
  if (twLogoRightVal) twLogoRightVal.textContent = `${Number(telewebionLogoRect.rightPct).toFixed(1)}%`;
  if (twLogoBottomVal) twLogoBottomVal.textContent = `${Number(telewebionLogoRect.bottomPct).toFixed(1)}%`;
  setTelewebionMaskConfig(
    telewebionRemoveLogoCheckbox ? telewebionRemoveLogoCheckbox.checked : true,
    telewebionLogoRect
  );
}

async function launchTelewebionFinalPreview(inputVal, quality) {
  const removeLogo = telewebionRemoveLogoCheckbox ? telewebionRemoveLogoCheckbox.checked : true;
  if (telewebionPreviewBtn) telewebionPreviewBtn.disabled = true;
  setTelewebionStatus('loading', removeLogo ? 'در حال آماده‌سازی پیش‌نمایش نهایی (با حذف لوگو)...' : 'در حال آماده‌سازی پیش‌نمایش...');

  try {
    const res = await fetch('/api/telewebion/preview-start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: inputVal,
        quality,
        removeLogo,
        logoRect: { ...telewebionLogoRect },
        delogoZones: delogoZones.map((z) => ({ ...z }))
      })
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      setTelewebionStatus('error', data.message || 'خطا در شروع پیش‌نمایش نهایی.');
      showToast(data.message || 'خطا در شروع پیش‌نمایش.', 'error');
      return;
    }

    setTelewebionStatus(
      'ok',
      `پیش‌نمایش نهایی فعال: ${data.channelName}${data.removeLogo ? ' (لوگو حذف شده)' : ''}`,
      data.resolution || data.quality
    );
    startExternalPreview(
      `${data.previewUrl}?t=${Date.now()}`,
      `${data.channelName} • ${data.quality}${data.removeLogo ? ' (بی‌لوگو)' : ''}`
    );
    showToast(`پیش‌نمایش نهایی «${data.channelName}» در مانیتور فعال شد.`, 'success');
  } catch (err) {
    setTelewebionStatus('error', `خطا در شروع پیش‌نمایش: ${err.message}`);
    showToast(`خطا: ${err.message}`, 'error');
  } finally {
    if (telewebionPreviewBtn) telewebionPreviewBtn.disabled = false;
  }
}

function initTelewebionHandlers() {
  sourceTabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      setSourceType(btn.getAttribute('data-source-tab'));
    });
  });

  if (telewebionLogoTuneToggle && telewebionLogoTunePanel) {
    telewebionLogoTuneToggle.addEventListener('click', () => {
      telewebionLogoTunePanel.classList.toggle('hidden');
    });
  }

  if (telewebionRemoveLogoCheckbox) {
    telewebionRemoveLogoCheckbox.addEventListener('change', () => {
      syncTelewebionLogoUI();
      notifyConfigChange();
      if (getPreviewMode() === 'telewebion' && telewebionInput?.value?.trim()) {
        launchTelewebionFinalPreview(
          telewebionInput.value.trim(),
          telewebionQualitySelect?.value || telewebionPreferredQuality || '720p'
        );
      }
    });
  }

  [
    [twLogoWInput, 'wPct'],
    [twLogoHInput, 'hPct'],
    [twLogoRightInput, 'rightPct'],
    [twLogoBottomInput, 'bottomPct']
  ].forEach(([el, key]) => {
    if (!el) return;
    el.addEventListener('input', () => {
      telewebionLogoRect[key] = parseFloat(el.value) || DEFAULT_TW_LOGO_RECT[key];
      syncTelewebionLogoUI();
      notifyConfigChange();
    });
  });

  if (twLogoResetBtn) {
    twLogoResetBtn.addEventListener('click', () => {
      telewebionLogoRect = { ...DEFAULT_TW_LOGO_RECT };
      syncTelewebionLogoUI();
      notifyConfigChange();
      showToast('ابعاد ناحیه حذف لوگو به حالت پیش‌فرض بازنشانی شد.', 'info');
    });
  }

  syncTelewebionLogoUI();
  renderDelogoZonesList();

  addDelogoZoneBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-add-delogo-zone');
      const preset = DELOGO_ZONE_PRESETS[key];
      if (!preset) return;
      delogoZones.push({
        id: `dz_${Date.now()}`,
        enabled: true,
        ...preset
      });
      renderDelogoZonesList();
      notifyConfigChange();
      showToast(`ناحیه «${preset.name}» اضافه شد.`, 'success');
    });
  });

  bindExternalPreviewChangeCallback((isActive) => {
    if (telewebionStopPreviewBtn) {
      telewebionStopPreviewBtn.classList.toggle('hidden', !isActive);
    }
    if (telewebionPreviewBtn) {
      const span = telewebionPreviewBtn.querySelector('span');
      if (span) span.textContent = isActive ? 'به‌روزرسانی پخش' : 'پخش در مانیتور';
    }
  });

  if (telewebionResolveBtn) {
    telewebionResolveBtn.addEventListener('click', () => {
      resolveTelewebionChannel(telewebionInput?.value || '', telewebionQualitySelect?.value || '720p');
    });
  }

  if (telewebionInput) {
    telewebionInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        resolveTelewebionChannel(telewebionInput.value, telewebionQualitySelect?.value || '720p');
      }
    });
    telewebionInput.addEventListener('input', () => {
      if (telewebionResolved && telewebionResolved.slug !== telewebionInput.value.trim().toLowerCase()) {
        // Keep preview accurate; mark stale on next play/relay
      }
      renderTelewebionChannels();
      notifyConfigChange();
    });
  }

  if (telewebionQualitySelect) {
    telewebionQualitySelect.addEventListener('change', () => {
      telewebionPreferredQuality = telewebionQualitySelect.value || '720p';
      if (telewebionResolved) {
        const activeVar = getActiveTelewebionVariant(telewebionResolved);
        if (activeVar) {
          const metaParts = [];
          if (activeVar.resolution) metaParts.push(activeVar.resolution);
          else if (activeVar.key) metaParts.push(activeVar.key);
          if (activeVar.bandwidth) metaParts.push(`${Math.round(activeVar.bandwidth / 1000)} kbps`);
          setTelewebionStatus(
            'ok',
            `متصل و آماده: ${telewebionResolved.channelName} (${telewebionResolved.variants.length.toLocaleString('fa-IR')} کیفیت فعال)`,
            metaParts.join(' • ')
          );
          if (getPreviewMode() === 'telewebion' && telewebionInput?.value?.trim()) {
            launchTelewebionFinalPreview(telewebionInput.value.trim(), telewebionPreferredQuality);
          }
        }
      }
      notifyConfigChange();
    });
  }

  if (telewebionPreviewBtn) {
    telewebionPreviewBtn.addEventListener('click', async () => {
      const inputVal = (telewebionInput?.value || '').trim();
      const quality = telewebionQualitySelect?.value || telewebionPreferredQuality || '720p';
      if (!inputVal) {
        showToast('ابتدا یک شبکه تلوبیون انتخاب کنید یا لینک آن را وارد نمایید.', 'warning');
        telewebionInput?.focus();
        return;
      }

      await resolveTelewebionChannel(inputVal, quality, { silent: true });
      await launchTelewebionFinalPreview(inputVal, quality);
    });
  }

  if (telewebionStopPreviewBtn) {
    telewebionStopPreviewBtn.addEventListener('click', async () => {
      stopExternalPreview();
      try {
        await fetch('/api/telewebion/preview-stop', { method: 'POST' });
      } catch (_) {}
      showToast('پیش‌نمایش زنده تلوبیون متوقف شد.', 'info');
    });
  }

  if (telewebionSearchInput) {
    telewebionSearchInput.addEventListener('input', renderTelewebionChannels);
  }
}

// ====================== Low-Bandwidth Smart Encoding Presets ======================
const BANDWIDTH_PRESETS = {
  ultra_low: {
    label: 'فوق‌کم‌حجم (اینترنت خیلی ضعیف)',
    shortW: 480,
    longH: 854,
    bitrate: 650,
    fps: 25,
    audioBitrate: 48,
    encoderPreset: 'faster',
    lowBandwidthMode: true,
    crf: 28,
    twQuality: '480p'
  },
  low: {
    label: 'اینترنت ضعیف (متعادل و شفاف)',
    shortW: 540,
    longH: 960,
    bitrate: 950,
    fps: 25,
    audioBitrate: 64,
    encoderPreset: 'fast',
    lowBandwidthMode: true,
    crf: 26,
    twQuality: '480p'
  },
  balanced: {
    label: 'متعادل HD',
    shortW: 720,
    longH: 1280,
    bitrate: 1500,
    fps: 30,
    audioBitrate: 96,
    encoderPreset: 'fast',
    lowBandwidthMode: true,
    crf: 24,
    twQuality: '720p'
  },
  high: {
    label: 'کیفیت بالا (اینترنت پرسرعت)',
    shortW: 720,
    longH: 1280,
    bitrate: 2500,
    fps: 30,
    audioBitrate: 128,
    encoderPreset: 'veryfast',
    lowBandwidthMode: false,
    crf: 22,
    twQuality: '720p'
  }
};

function updateDataUsageEstimate() {
  const vBit = Math.max(250, parseInt(videoBitrateInput?.value, 10) || 950);
  const aBit = parseInt(audioBitrateSelect?.value, 10) || 64;
  const smart = lowBandwidthModeCheckbox ? lowBandwidthModeCheckbox.checked : true;
  const crfVal = parseInt(videoCrfInput?.value, 10) || 26;

  if (videoCrfVal) videoCrfVal.textContent = String(crfVal);
  if (crfControlRow) {
    crfControlRow.classList.toggle('opacity-40', !smart);
    crfControlRow.classList.toggle('pointer-events-none', !smart);
  }

  if (!estimatedDataUsage) return;
  const maxMbPerHour = Math.round(((vBit + aBit) * 3600) / 8 / 1024);
  if (smart) {
    // Typical Capped-CRF scenes average ~55-75% of maxrate depending on motion
    const lowMb = Math.round((((vBit * 0.52) + aBit) * 3600) / 8 / 1024);
    estimatedDataUsage.textContent = `~${lowMb.toLocaleString('fa-IR')} تا ${maxMbPerHour.toLocaleString('fa-IR')} MB/ساعت`;
  } else {
    estimatedDataUsage.textContent = `~${maxMbPerHour.toLocaleString('fa-IR')} MB/ساعت (ثابت)`;
  }
}

function applyBandwidthPreset(presetKey) {
  const preset = BANDWIDTH_PRESETS[presetKey];
  if (!preset) return;

  const curW = parseInt(videoWidthInput?.value, 10) || 720;
  const curH = parseInt(videoHeightInput?.value, 10) || 1280;
  const isHorizontal = curW > curH;

  if (videoWidthInput) videoWidthInput.value = isHorizontal ? preset.longH : preset.shortW;
  if (videoHeightInput) videoHeightInput.value = isHorizontal ? preset.shortW : preset.longH;
  if (videoBitrateInput) videoBitrateInput.value = preset.bitrate;
  if (targetFpsSelect) targetFpsSelect.value = String(preset.fps);
  if (audioBitrateSelect) audioBitrateSelect.value = String(preset.audioBitrate);
  if (encoderPresetSelect) encoderPresetSelect.value = preset.encoderPreset;
  if (lowBandwidthModeCheckbox) lowBandwidthModeCheckbox.checked = preset.lowBandwidthMode;
  if (videoCrfInput) videoCrfInput.value = String(preset.crf);

  // Also lower Telewebion download quality on low-bandwidth presets
  if (activeSourceType === 'telewebion' && preset.twQuality) {
    telewebionPreferredQuality = preset.twQuality;
    if (
      telewebionQualitySelect &&
      Array.from(telewebionQualitySelect.options).some((o) => o.value === preset.twQuality)
    ) {
      telewebionQualitySelect.value = preset.twQuality;
    }
  }

  updatePlayerAspectRatio();
  updateDataUsageEstimate();
  notifyConfigChange();
  showToast(`پروفایل «${preset.label}» اعمال شد.`, 'success');
}

function initBandwidthPresetHandlers() {
  bwPresetButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      bwPresetButtons.forEach((b) => b.classList.remove('is-active'));
      btn.classList.add('is-active');
      applyBandwidthPreset(btn.getAttribute('data-bw-preset'));
    });
  });

  [lowBandwidthModeCheckbox, audioBitrateSelect, encoderPresetSelect, videoCrfInput]
    .filter(Boolean)
    .forEach((el) => {
      el.addEventListener('change', () => {
        updateDataUsageEstimate();
        notifyConfigChange();
      });
      el.addEventListener('input', () => {
        updateDataUsageEstimate();
        notifyConfigChange();
      });
    });

  updateDataUsageEstimate();
}

// ====================== Form Config & Persistence ======================
export function getCurrentFormConfig() {
  const r = platformState.rubika;
  const yt = platformState.youtube;
  const ig = platformState.instagram;
  const activeScene = getActiveSceneObject();

  const destinations = [
    {
      name: 'روبیکا',
      streamUrl: (r.streamUrl || '').trim(),
      streamKey: (r.streamKey || '').trim(),
      enabled: destRubikaEnable ? destRubikaEnable.checked : r.enabled,
      aspect: 'vertical'
    },
    {
      name: 'یوتیوب',
      streamUrl: (yt.streamUrl || '').trim(),
      streamKey: (yt.streamKey || '').trim(),
      enabled: destYouTubeEnable ? destYouTubeEnable.checked : yt.enabled,
      aspect: yt.aspect || 'horizontal',
      ytFitMode: yt.ytFitMode || 'blur',
      bitrate: parseInt(yt.bitrate, 10) || 3500,
      width: yt.aspect === 'vertical' ? 720 : 1280,
      height: yt.aspect === 'vertical' ? 1280 : 720
    },
    {
      name: 'اینستاگرام',
      streamUrl: (ig.streamUrl || '').trim(),
      streamKey: (ig.streamKey || '').trim(),
      enabled: destInstaEnable ? destInstaEnable.checked : ig.enabled,
      instaAntiCrop: ig.instaAntiCrop !== false,
      instaAntiCropMargin: parseInt(ig.instaAntiCropMargin, 10) || 15
    }
  ];

  // Merge built-in + custom RTMP destinations
  const customDests = getCustomDestinationsPayload();
  const allDestinations = [...destinations, ...customDests];

  // Combine Scene layers + Global overlay layers cleanly in proper Z-order
  const sceneLayers = buildSceneOverlaysPayload(activeScene);
  const bgLayers = sceneLayers.filter((l) => l.id.endsWith('_bg') || l.id.endsWith('_bgimg'));
  const fgSceneLayers = sceneLayers.filter((l) => !l.id.endsWith('_bg') && !l.id.endsWith('_bgimg'));
  const mergedOverlays = [...bgLayers, ...overlaysList, ...fgSceneLayers];
  const proPatch = getProConfigPatch();

  return {
    ...proPatch,
    sourceType: activeSourceType,
    srtUrl: srtUrlInput ? srtUrlInput.value.trim() : '',
    telewebionInput: telewebionInput ? telewebionInput.value.trim() : '',
    telewebionQuality: telewebionQualitySelect ? telewebionQualitySelect.value : telewebionPreferredQuality,
    telewebionChannelName: telewebionResolved?.channelName || '',
    telewebionRemoveLogo: telewebionRemoveLogoCheckbox ? telewebionRemoveLogoCheckbox.checked : true,
    telewebionLogoRect: { ...telewebionLogoRect },
    delogoZones: delogoZones.map((z) => ({ ...z })),
    destinations: allDestinations,
    platformState: {
      rubika: { ...r, enabled: destRubikaEnable ? destRubikaEnable.checked : r.enabled },
      instagram: { ...ig, enabled: destInstaEnable ? destInstaEnable.checked : ig.enabled },
      youtube: { ...yt, enabled: destYouTubeEnable ? destYouTubeEnable.checked : yt.enabled }
    },
    instaAntiCropMargin: parseInt(ig.instaAntiCropMargin, 10) || 15,
    width: parseInt(videoWidthInput?.value, 10) || 720,
    height: parseInt(videoHeightInput?.value, 10) || 1280,
    bitrate: parseInt(videoBitrateInput?.value, 10) || 950,
    fps: parseInt(targetFpsSelect?.value, 10) || 25,
    audioBitrate: parseInt(audioBitrateSelect?.value, 10) || 64,
    encoderPreset: encoderPresetSelect ? encoderPresetSelect.value : 'fast',
    lowBandwidthMode: lowBandwidthModeCheckbox ? lowBandwidthModeCheckbox.checked : true,
    crf: parseInt(videoCrfInput?.value, 10) || 26,
    rotation: videoRotationSelect ? videoRotationSelect.value : '0',
    scalingMode: scalingModeSelect ? scalingModeSelect.value : 'crop',
    passthrough: passthroughCheckbox ? passthroughCheckbox.checked : false,
    autoRecordOnStart: autoRecordCheckbox ? autoRecordCheckbox.checked : false,
    audioGain: activeScene?.audioGain === '0%' ? '0%' : (proPatch.audioGain || activeScene?.audioGain || '100%'),
    activeSceneId: activeScene?.id || 'scene_live',
    overlays: mergedOverlays,
    proxy: {
      mode: proxyModeSelect ? proxyModeSelect.value : 'auto',
      enabled: proxyModeSelect ? proxyModeSelect.value !== 'off' : true,
      url: proxyUrlInput ? proxyUrlInput.value.trim() : '',
      applyTo: {
        instagram: proxyApplyInstaCheckbox ? proxyApplyInstaCheckbox.checked : true,
        youtube: proxyApplyYouTubeCheckbox ? proxyApplyYouTubeCheckbox.checked : true,
        rubika: proxyApplyRubikaCheckbox ? proxyApplyRubikaCheckbox.checked : false,
        other: false
      }
    },
    autoReconnect: true
  };
}

export function saveActiveSettingsToStorage() {
  localStorage.setItem(ACTIVE_SETTINGS_KEY, JSON.stringify(getCurrentFormConfig()));
}

function handlePassthroughToggle() {
  const isPass = passthroughCheckbox.checked;
  if (filterControlsGroup) {
    filterControlsGroup.classList.toggle('opacity-40', isPass);
    filterControlsGroup.classList.toggle('pointer-events-none', isPass);
  }
  if (overlaysContainer) {
    overlaysContainer.classList.toggle('opacity-40', isPass);
    overlaysContainer.classList.toggle('pointer-events-none', isPass);
  }
  notifyConfigChange();
}

function hydrateSavedSettings() {
  try {
    const raw = localStorage.getItem(ACTIVE_SETTINGS_KEY) || localStorage.getItem(LEGACY_SETTINGS_KEY);
    if (!raw) return;
    const cfg = JSON.parse(raw);

    if (cfg.srtUrl !== undefined && srtUrlInput) srtUrlInput.value = cfg.srtUrl;
    if (cfg.telewebionInput !== undefined && telewebionInput) telewebionInput.value = cfg.telewebionInput;
    if (cfg.telewebionQuality !== undefined) {
      telewebionPreferredQuality = cfg.telewebionQuality || '720p';
      if (telewebionQualitySelect && Array.from(telewebionQualitySelect.options).some((o) => o.value === telewebionPreferredQuality)) {
        telewebionQualitySelect.value = telewebionPreferredQuality;
      }
    }
    if (cfg.telewebionRemoveLogo !== undefined && telewebionRemoveLogoCheckbox) {
      telewebionRemoveLogoCheckbox.checked = Boolean(cfg.telewebionRemoveLogo);
    }
    if (cfg.telewebionLogoRect && typeof cfg.telewebionLogoRect === 'object') {
      telewebionLogoRect = {
        ...DEFAULT_TW_LOGO_RECT,
        ...cfg.telewebionLogoRect
      };
    }
    if (Array.isArray(cfg.delogoZones)) {
      delogoZones = cfg.delogoZones;
    }
    syncTelewebionLogoUI();
    renderDelogoZonesList();
    if (['srt', 'telewebion', 'local_media', 'capture'].includes(cfg.sourceType)) {
      setSourceType(cfg.sourceType, false);
    } else {
      setSourceType('srt', false);
    }
    if (cfg.width !== undefined && videoWidthInput) videoWidthInput.value = cfg.width;
    if (cfg.height !== undefined && videoHeightInput) videoHeightInput.value = cfg.height;
    if (cfg.bitrate !== undefined && videoBitrateInput) videoBitrateInput.value = cfg.bitrate;
    if (cfg.fps !== undefined && targetFpsSelect) targetFpsSelect.value = cfg.fps;
    if (cfg.audioBitrate !== undefined && audioBitrateSelect) audioBitrateSelect.value = String(cfg.audioBitrate);
    if (cfg.encoderPreset !== undefined && encoderPresetSelect) encoderPresetSelect.value = cfg.encoderPreset;
    if (cfg.lowBandwidthMode !== undefined && lowBandwidthModeCheckbox) {
      lowBandwidthModeCheckbox.checked = Boolean(cfg.lowBandwidthMode);
    }
    if (cfg.crf !== undefined && videoCrfInput) videoCrfInput.value = String(cfg.crf);
    updateDataUsageEstimate();
    if (cfg.rotation !== undefined && videoRotationSelect) videoRotationSelect.value = cfg.rotation;
    if (cfg.scalingMode !== undefined && scalingModeSelect) scalingModeSelect.value = cfg.scalingMode;
    if (cfg.passthrough !== undefined && passthroughCheckbox) {
      passthroughCheckbox.checked = cfg.passthrough;
      handlePassthroughToggle();
    }
    if (cfg.autoRecordOnStart !== undefined && autoRecordCheckbox) {
      autoRecordCheckbox.checked = cfg.autoRecordOnStart;
    }

    // Load structured platformState (v6) or migrate destinations (v5)
    if (cfg.platformState) {
      ['rubika', 'instagram', 'youtube'].forEach((k) => {
        if (cfg.platformState[k]) {
          platformState[k] = { ...platformState[k], ...cfg.platformState[k] };
        }
      });
    } else if (Array.isArray(cfg.destinations)) {
      cfg.destinations.forEach((d) => {
        if (d.name === 'روبیکا') {
          platformState.rubika.enabled = Boolean(d.enabled);
          if (d.streamUrl) platformState.rubika.streamUrl = d.streamUrl;
          if (d.streamKey) platformState.rubika.streamKey = d.streamKey;
        } else if (d.name === 'اینستاگرام') {
          platformState.instagram.enabled = Boolean(d.enabled);
          if (d.streamUrl) platformState.instagram.streamUrl = d.streamUrl;
          if (d.streamKey) platformState.instagram.streamKey = d.streamKey;
          if (d.instaAntiCrop !== undefined) platformState.instagram.instaAntiCrop = d.instaAntiCrop;
          if (d.instaAntiCropMargin !== undefined) platformState.instagram.instaAntiCropMargin = d.instaAntiCropMargin;
        } else if (d.name === 'یوتیوب') {
          platformState.youtube.enabled = Boolean(d.enabled);
          if (d.streamUrl) platformState.youtube.streamUrl = d.streamUrl;
          if (d.streamKey) platformState.youtube.streamKey = d.streamKey;
          if (d.aspect) platformState.youtube.aspect = d.aspect;
          if (d.ytFitMode) platformState.youtube.ytFitMode = d.ytFitMode;
          if (d.bitrate) platformState.youtube.bitrate = d.bitrate;
        }
      });
    }

    if (cfg.activeSceneId && scenesList.some((s) => s.id === cfg.activeSceneId)) {
      currentSceneName = cfg.activeSceneId;
      renderScenesList();
    }

    if (destRubikaEnable) destRubikaEnable.checked = Boolean(platformState.rubika.enabled);
    if (destInstaEnable) destInstaEnable.checked = Boolean(platformState.instagram.enabled);
    if (destYouTubeEnable) destYouTubeEnable.checked = Boolean(platformState.youtube.enabled);

    if (cfg.proxy && typeof cfg.proxy === 'object') {
      if (proxyModeSelect) {
        if (cfg.proxy.mode && ['auto', 'manual', 'off'].includes(cfg.proxy.mode)) {
          proxyModeSelect.value = cfg.proxy.mode;
        } else if (cfg.proxy.enabled && cfg.proxy.url) {
          proxyModeSelect.value = 'manual';
        } else {
          proxyModeSelect.value = 'auto';
        }
      }
      if (proxyUrlInput && cfg.proxy.url !== undefined) proxyUrlInput.value = cfg.proxy.url;
      if (cfg.proxy.applyTo && typeof cfg.proxy.applyTo === 'object') {
        if (proxyApplyInstaCheckbox && cfg.proxy.applyTo.instagram !== undefined) {
          proxyApplyInstaCheckbox.checked = Boolean(cfg.proxy.applyTo.instagram);
        }
        if (proxyApplyYouTubeCheckbox && cfg.proxy.applyTo.youtube !== undefined) {
          proxyApplyYouTubeCheckbox.checked = Boolean(cfg.proxy.applyTo.youtube);
        }
        if (proxyApplyRubikaCheckbox && cfg.proxy.applyTo.rubika !== undefined) {
          proxyApplyRubikaCheckbox.checked = Boolean(cfg.proxy.applyTo.rubika);
        }
      }
    }
    syncProxyUiState();
  } catch (_) {}
}

function syncProxyUiState() {
  const mode = proxyModeSelect ? proxyModeSelect.value : 'auto';
  if (proxyOptionsBody) {
    proxyOptionsBody.classList.toggle('opacity-45', mode === 'off');
    proxyOptionsBody.classList.toggle('pointer-events-none', mode === 'off');
  }
  if (proxyManualRow) {
    proxyManualRow.classList.toggle('hidden', mode !== 'manual');
  }
}

async function runProxyAutoDetect(silent = false) {
  if (!proxyStatusText) return;
  if (!silent) {
    proxyStatusText.textContent = 'detecting...';
    proxyStatusText.className = 'text-[10px] font-semibold text-[#8a94a3] mr-auto';
  }
  try {
    const res = await fetch('/api/proxy/detect');
    const data = await res.json();
    if (data && data.found && data.url) {
      proxyStatusText.textContent = `${data.url} (${data.latencyMs}ms)`;
      proxyStatusText.className = 'text-[10px] font-bold text-[#85ced1] mr-auto';
      if (!silent) showToast(`پروکسی سیستم خودکار شناسایی شد: ${data.url} (${data.latencyMs}ms)`, 'success');
    } else {
      proxyStatusText.textContent = 'direct / TUN';
      proxyStatusText.className = 'text-[10px] font-semibold text-[#f2b84b] mr-auto';
      if (!silent) showToast('پروکسی محلی فعالی پیدا نشد؛ استریم مستقیم (یا از طریق TUN) ارسال می‌شود.', 'warning');
    }
  } catch (_) {
    if (!silent) {
      proxyStatusText.textContent = 'error';
      proxyStatusText.className = 'text-[10px] font-bold text-rose-400 mr-auto';
    }
  }
}

function initProxyControls() {
  syncProxyUiState();
  if ((proxyModeSelect ? proxyModeSelect.value : 'auto') === 'auto') {
    runProxyAutoDetect(true);
  }
  if (proxyModeSelect) {
    proxyModeSelect.addEventListener('change', () => {
      syncProxyUiState();
      if (proxyModeSelect.value === 'auto') {
        runProxyAutoDetect(true);
      } else if (proxyModeSelect.value === 'off' && proxyStatusText) {
        proxyStatusText.textContent = 'all direct';
        proxyStatusText.className = 'text-[10px] font-semibold text-[#8a94a3] mr-auto';
      }
      notifyConfigChange();
    });
  }
  [proxyUrlInput, proxyApplyInstaCheckbox, proxyApplyYouTubeCheckbox, proxyApplyRubikaCheckbox].forEach((el) => {
    if (!el) return;
    el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
      notifyConfigChange();
    });
  });
  proxyPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      if (proxyUrlInput) {
        proxyUrlInput.value = btn.getAttribute('data-proxy-preset') || '';
      }
      if (proxyModeSelect) {
        proxyModeSelect.value = 'manual';
        syncProxyUiState();
      }
      notifyConfigChange();
    });
  });
  if (testProxyBtn) {
    testProxyBtn.addEventListener('click', async () => {
      const mode = proxyModeSelect ? proxyModeSelect.value : 'auto';
      const url = mode === 'manual' && proxyUrlInput ? proxyUrlInput.value.trim() : '';
      if (mode === 'manual' && !url) {
        showToast('ابتدا آدرس پروکسی دستی را وارد کنید یا حالت را روی «خودکار» بگذارید.', 'warning');
        return;
      }
      testProxyBtn.disabled = true;
      testProxyBtn.textContent = 'در حال بررسی...';
      try {
        const res = await fetch('/api/proxy/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.message || 'خطا در تست پروکسی');
        }
        if (proxyStatusText) {
          proxyStatusText.textContent = `${data.proxy || data.url} (${data.latencyMs}ms)`;
          proxyStatusText.className = 'text-[10px] font-bold text-[#85ced1] mr-auto';
        }
        showToast(data.message, 'success');
      } catch (err) {
        if (proxyStatusText) {
          proxyStatusText.textContent = 'ناموفق';
          proxyStatusText.className = 'text-[10px] font-bold text-rose-400 mr-auto';
        }
        showToast(err.message, 'error');
      } finally {
        testProxyBtn.disabled = false;
        testProxyBtn.textContent = 'تشخیص و تست';
      }
    });
  }
}

export function selectSceneByIndex(idx) {
  const sc = scenesList[idx];
  if (!sc) return;
  const el = scenesContainer?.querySelector(`[data-scene-id="${sc.id}"]`);
  if (el) el.click();
}

export function initStudioControls() {
  loadScenesFromStorage();
  loadOverlaysFromStorage();
  hydrateSavedSettings();
  renderAllQuickProfileSelects();
  updatePlatformSummaries();
  initPlatformModalHandlers();
  initSceneEditorModal();
  initTelewebionHandlers();
  initBandwidthPresetHandlers();
  initProxyControls();

  if (addNewOverlayBtn) {
    addNewOverlayBtn.addEventListener('click', () => {
      overlaysList.push({
        id: `ov_${Date.now()}`,
        name: `نشان ${overlaysList.length + 1}`,
        path: '',
        filename: '',
        position: 'top_right',
        marginX: 25,
        marginY: 25,
        scale: 20,
        opacity: 100,
        rotation: '0',
        enabled: true
      });
      saveOverlaysToStorage();
      renderOverlaysList();
      notifyConfigChange();
      showToast('لایه جدید اضافه شد. اکنون تصویر خود را انتخاب کنید.', 'info');
    });
  }

  if (addNewSceneBtn && newSceneNameInput) {
    addNewSceneBtn.addEventListener('click', () => {
      const name = newSceneNameInput.value.trim();
      if (!name) {
        showToast('نامی برای سکانس جدید وارد کنید.', 'warning');
        newSceneNameInput.focus();
        return;
      }

      const newScene = normalizeScene({
        id: `scene_${Date.now()}`,
        name,
        desc: 'سکانس سفارشی',
        sourceMode: 'live',
        audioGain: '100%',
        isDefault: false
      });

      scenesList.push(newScene);
      currentSceneName = newScene.id;
      saveScenesToStorage();
      newSceneNameInput.value = '';
      renderScenesList();
      notifyConfigChange();
      openEditorForScene(newScene.id);
    });
  }

  [
    srtUrlInput,
    videoWidthInput,
    videoHeightInput,
    videoBitrateInput,
    targetFpsSelect,
    videoRotationSelect,
    scalingModeSelect,
    autoRecordCheckbox
  ]
    .filter(Boolean)
    .forEach((el) => {
      el.addEventListener('change', () => {
        updatePlayerAspectRatio();
        updateDataUsageEstimate();
        notifyConfigChange();
      });
      el.addEventListener('input', () => {
        updatePlayerAspectRatio();
        updateDataUsageEstimate();
        notifyConfigChange();
      });
    });

  if (passthroughCheckbox) {
    passthroughCheckbox.addEventListener('change', handlePassthroughToggle);
  }
}
