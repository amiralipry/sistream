// Multi-View Studio Shell Controller (4 focused pages; Logs live exclusively on main dashboard)
const VIEW_STORAGE_KEY = 'pryst_active_view_v2';

const VALID_VIEWS = new Set(['dashboard', 'source', 'quality', 'media']);

export function switchStudioView(viewName, { persist = true } = {}) {
  const validView = VALID_VIEWS.has(viewName) ? viewName : 'dashboard';
  document.body.dataset.activeView = validView;

  document.querySelectorAll('[data-view-panel]').forEach((el) => {
    const allowed = (el.getAttribute('data-view-panel') || '')
      .split(/\s+/)
      .filter(Boolean);
    const shouldShow = allowed.includes(validView);
    el.classList.toggle('view-hidden', !shouldShow);
    if (shouldShow) {
      el.classList.remove('sheet-panel-hidden');
    }
  });

  document.querySelectorAll('[data-view-tab]').forEach((btn) => {
    const isAct = btn.getAttribute('data-view-tab') === validView;
    btn.classList.toggle('is-active', isAct);
    btn.setAttribute('aria-current', isAct ? 'page' : 'false');
  });

  const sheet = document.getElementById('whiteSheetSection');
  if (sheet) {
    const isSheetView = validView === 'source' || validView === 'quality' || validView === 'media';
    sheet.classList.toggle('is-flat-host', !isSheetView);
  }

  const grid = document.getElementById('sheetContentGrid');
  if (grid) {
    grid.classList.toggle('is-single-view', validView === 'source' || validView === 'quality');
  }

  if (persist) {
    try { sessionStorage.setItem(VIEW_STORAGE_KEY, validView); } catch (_) {}
  }

  const mainScroll = document.getElementById('studioMainScroll');
  if (mainScroll) mainScroll.scrollTop = 0;
  else window.scrollTo(0, 0);
}

export function initStudioViews() {
  document.querySelectorAll('[data-view-tab]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const target = btn.getAttribute('data-view-tab');
      if (target) switchStudioView(target);
    });
  });

  document.querySelectorAll('a[href="#whiteSheetSection"]').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      switchStudioView('source');
    });
  });

  let initial = 'dashboard';
  try {
    const saved = sessionStorage.getItem(VIEW_STORAGE_KEY);
    if (saved && VALID_VIEWS.has(saved)) initial = saved;
  } catch (_) {}

  switchStudioView(initial, { persist: false });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initStudioViews, { once: true });
} else {
  initStudioViews();
}
