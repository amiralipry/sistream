// Ice-Glass Custom Select Enhancer (Portal-mounted frosted icemorphism dropdowns)
// Keeps native <select> elements intact for full JS compatibility, form state, and accessibility.

const CHEVRON_SVG = `<svg class="ice-select-chevron" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const CHECK_SVG = `<svg class="ice-select-check" xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

const enhancedMap = new WeakMap();
let activeState = null;
let portalEl = null;

function ensurePortal() {
  if (portalEl && document.body.contains(portalEl)) return portalEl;
  portalEl = document.createElement('div');
  portalEl.id = 'iceSelectPortal';
  portalEl.className = 'ice-select-dropdown';
  portalEl.setAttribute('role', 'listbox');
  portalEl.setAttribute('tabindex', '-1');
  portalEl.hidden = true;
  document.body.appendChild(portalEl);
  return portalEl;
}

function getSelectedLabel(select) {
  if (!select || select.options.length === 0) return '—';
  const opt = select.selectedOptions && select.selectedOptions[0]
    ? select.selectedOptions[0]
    : select.options[Math.max(0, select.selectedIndex)];
  return opt ? opt.textContent.trim() : '—';
}

function positionPortal(trigger) {
  if (!portalEl || portalEl.hidden) return;
  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 8;
  const gap = 6;

  // Match trigger width (with comfortable minimum)
  const desiredWidth = Math.min(Math.max(rect.width, 168), vw - margin * 2);
  portalEl.style.width = `${desiredWidth}px`;

  // Measure actual rendered height
  const maxMenuH = Math.min(280, vh - margin * 2);
  portalEl.style.maxHeight = `${maxMenuH}px`;
  const menuH = Math.min(portalEl.scrollHeight + 12, maxMenuH);

  const spaceBelow = vh - rect.bottom - margin;
  const spaceAbove = rect.top - margin;
  const openUp = spaceBelow < Math.min(menuH, 220) && spaceAbove > spaceBelow;

  portalEl.dataset.placement = openUp ? 'top' : 'bottom';
  const top = openUp
    ? Math.max(margin, rect.top - gap - menuH)
    : Math.min(vh - margin - menuH, rect.bottom + gap);

  // Align right edge in RTL, clamping cleanly inside viewport
  const isRtl = getComputedStyle(trigger).direction === 'rtl';
  let left = isRtl ? rect.right - desiredWidth : rect.left;
  left = Math.max(margin, Math.min(left, vw - margin - desiredWidth));

  portalEl.style.top = `${Math.round(top)}px`;
  portalEl.style.left = `${Math.round(left)}px`;
}

function scrollIntoDropdown(menu, el) {
  if (!menu || !el) return;
  const elTop = el.offsetTop;
  const elBottom = elTop + el.offsetHeight;
  const viewTop = menu.scrollTop;
  const viewBottom = viewTop + menu.clientHeight;
  if (elTop < viewTop) {
    menu.scrollTop = Math.max(0, elTop - 6);
  } else if (elBottom > viewBottom) {
    menu.scrollTop = elBottom - menu.clientHeight + 6;
  }
}

function closeActiveMenu(restoreFocus = false) {
  if (!activeState) return;
  const { trigger, select } = activeState;
  trigger.classList.remove('is-open');
  trigger.setAttribute('aria-expanded', 'false');
  activeState = null;

  if (portalEl) {
    portalEl.classList.remove('is-visible');
    const captured = portalEl;
    window.setTimeout(() => {
      if (!activeState && captured) {
        captured.hidden = true;
        captured.innerHTML = '';
      }
    }, 180);
  }

  if (restoreFocus && trigger && !select.disabled) {
    try { trigger.focus({ preventScroll: true }); } catch (_) {}
  }
}

function selectOptionIndex(select, idx) {
  if (idx < 0 || idx >= select.options.length) return;
  const opt = select.options[idx];
  if (opt.disabled) return;
  const changed = select.selectedIndex !== idx;
  select.selectedIndex = idx;
  const state = enhancedMap.get(select);
  if (state) state.sync();
  if (changed) {
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  closeActiveMenu(true);
}

function renderPortalOptions(select) {
  const menu = ensurePortal();
  menu.innerHTML = '';
  const listDir = getComputedStyle(select).direction || 'rtl';
  menu.style.direction = listDir;

  const opts = Array.from(select.options);
  if (opts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'ice-select-empty';
    empty.textContent = 'گزینه‌ای موجود نیست';
    menu.appendChild(empty);
    return;
  }

  opts.forEach((opt, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'option';
    btn.className = 'ice-select-option';
    btn.dataset.index = String(idx);
    const isSelected = idx === select.selectedIndex;
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    if (isSelected) btn.classList.add('is-selected');
    if (opt.disabled) {
      btn.disabled = true;
      btn.classList.add('is-disabled');
    }

    const labelSpan = document.createElement('span');
    labelSpan.className = 'ice-select-option-label';
    labelSpan.textContent = opt.textContent.trim();
    btn.appendChild(labelSpan);

    if (isSelected) {
      const checkWrap = document.createElement('span');
      checkWrap.className = 'ice-select-check-wrap';
      checkWrap.innerHTML = CHECK_SVG;
      btn.appendChild(checkWrap);
    }

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      selectOptionIndex(select, idx);
    });

    menu.appendChild(btn);
  });
}

function openMenu(select, trigger) {
  if (select.disabled) return;
  if (activeState && activeState.select === select) {
    closeActiveMenu(true);
    return;
  }
  closeActiveMenu(false);

  const menu = ensurePortal();
  renderPortalOptions(select);
  menu.hidden = false;
  menu.classList.remove('is-visible');
  positionPortal(trigger);

  activeState = { select, trigger, focusedIdx: Math.max(0, select.selectedIndex) };
  trigger.classList.add('is-open');
  trigger.setAttribute('aria-expanded', 'true');

  requestAnimationFrame(() => {
    if (activeState && activeState.select === select) {
      menu.classList.add('is-visible');
      const selectedBtn = menu.querySelector('.ice-select-option.is-selected');
      scrollIntoDropdown(menu, selectedBtn);
    }
  });
}

function enhanceSelect(select) {
  if (!select || enhancedMap.has(select) || select.multiple || select.size > 1) return;

  const parent = select.parentNode;
  if (!parent) return;

  const wrapper = document.createElement('div');
  wrapper.className = 'ice-select-wrap';

  // Preserve sizing utility classes cleanly on wrapper
  const preservePatterns = [
    /^w-/, /^flex-1$/, /^min-w-/, /^max-w-/, /^sm:w-/, /^sm:flex-/, /^shrink-0$/, /^col-span-/
  ];
  const keptForTrigger = [];
  select.classList.forEach((cls) => {
    if (preservePatterns.some((rx) => rx.test(cls))) {
      wrapper.classList.add(cls);
    } else if (cls !== 'hidden') {
      keptForTrigger.push(cls);
    }
  });

  // Distinguish compact/tile variant from standard field variant
  const isTile = select.classList.contains('platform-tile-select');
  const isCompact = select.classList.contains('text-[10.5px]') || select.classList.contains('text-[11px]');

  parent.insertBefore(wrapper, select);
  wrapper.appendChild(select);
  select.classList.add('ice-select-native');
  select.setAttribute('tabindex', '-1');
  select.setAttribute('aria-hidden', 'true');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = `ice-select-trigger ${isTile ? 'is-tile' : ''} ${isCompact ? 'is-compact' : ''}`;
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  if (select.title) trigger.title = select.title;
  if (select.id) trigger.dataset.for = select.id;

  const valueSpan = document.createElement('span');
  valueSpan.className = 'ice-select-value';
  const chevronWrap = document.createElement('span');
  chevronWrap.className = 'ice-select-chevron-wrap';
  chevronWrap.innerHTML = CHEVRON_SVG;

  trigger.appendChild(valueSpan);
  trigger.appendChild(chevronWrap);
  wrapper.appendChild(trigger);

  const sync = () => {
    const nextLabel = getSelectedLabel(select);
    if (valueSpan.textContent !== nextLabel) {
      valueSpan.textContent = nextLabel;
    }
    const isDisabled = Boolean(select.disabled);
    if (trigger.disabled !== isDisabled) {
      trigger.disabled = isDisabled;
      trigger.classList.toggle('is-disabled', isDisabled);
    }
    trigger.classList.toggle('is-hidden-select', select.classList.contains('hidden'));
    if (activeState && activeState.select === select) {
      renderPortalOptions(select);
      positionPortal(trigger);
    }
  };

  // Intercept programmatic `select.value = ...` and `select.selectedIndex = ...`
  const nativeValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  if (nativeValueDesc && nativeValueDesc.get && nativeValueDesc.set) {
    Object.defineProperty(select, 'value', {
      configurable: true,
      get() {
        return nativeValueDesc.get.call(this);
      },
      set(v) {
        nativeValueDesc.set.call(this, v);
        sync();
      }
    });
  }

  const nativeIdxDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  if (nativeIdxDesc && nativeIdxDesc.get && nativeIdxDesc.set) {
    Object.defineProperty(select, 'selectedIndex', {
      configurable: true,
      get() {
        return nativeIdxDesc.get.call(this);
      },
      set(v) {
        nativeIdxDesc.set.call(this, v);
        sync();
      }
    });
  }

  // Sync label when user or app changes native select or updates options
  select.addEventListener('change', sync);
  const optObserver = new MutationObserver(sync);
  optObserver.observe(select, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled', 'selected', 'label', 'class']
  });

  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu(select, trigger);
  });

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!activeState || activeState.select !== select) {
        openMenu(select, trigger);
      }
    }
  });

  sync();
  enhancedMap.set(select, { wrapper, trigger, sync, observer: optObserver });
}

function handleGlobalClick(e) {
  if (!activeState) return;
  if (activeState.trigger.contains(e.target)) return;
  if (portalEl && portalEl.contains(e.target)) return;
  closeActiveMenu(false);
}

function handleGlobalKeydown(e) {
  if (!activeState) return;
  const { select } = activeState;
  const menu = portalEl;
  if (!menu) return;

  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeActiveMenu(true);
    return;
  }

  const options = Array.from(menu.querySelectorAll('.ice-select-option:not(.is-disabled)'));
  if (options.length === 0) return;

  const currentIdx = Math.max(
    0,
    options.findIndex((o) => Number(o.dataset.index) === activeState.focusedIdx)
  );

  const highlight = (arrIdx) => {
    const clamped = Math.max(0, Math.min(options.length - 1, arrIdx));
    options.forEach((o) => o.classList.remove('is-focused'));
    const target = options[clamped];
    target.classList.add('is-focused');
    scrollIntoDropdown(menu, target);
    activeState.focusedIdx = Number(target.dataset.index);
  };

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    highlight(currentIdx + 1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    highlight(currentIdx - 1);
  } else if (e.key === 'Home') {
    e.preventDefault();
    highlight(0);
  } else if (e.key === 'End') {
    e.preventDefault();
    highlight(options.length - 1);
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    selectOptionIndex(select, activeState.focusedIdx);
  }
}

export function initIceSelects() {
  document.querySelectorAll('select').forEach(enhanceSelect);

  // Enhance any dynamically inserted <select> elements
  const domObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'SELECT') enhanceSelect(node);
        else if (node.querySelectorAll) node.querySelectorAll('select').forEach(enhanceSelect);
      }
    }
  });
  domObserver.observe(document.body, { childList: true, subtree: true });

  document.addEventListener('click', handleGlobalClick, true);
  document.addEventListener('keydown', handleGlobalKeydown, true);
  window.addEventListener('resize', () => {
    if (activeState) closeActiveMenu(false);
  });
  window.addEventListener('scroll', (e) => {
    if (!activeState) return;
    if (portalEl && portalEl.contains(e.target)) return;
    closeActiveMenu(false);
  }, true);
}

// Auto-initialize once DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initIceSelects, { once: true });
} else {
  initIceSelects();
}
