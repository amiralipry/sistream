// Custom Frameless Desktop Window Controls (headerless mode: floating pill + top drag strip)
(function initWindowControls() {
  const webview = window.chrome && window.chrome.webview;
  if (!webview || typeof webview.postMessage !== 'function') return;

  const controls = document.getElementById('desktopWindowControls');
  const dragStrip = document.getElementById('framelessDragStrip');
  const sidebarBrand = document.getElementById('sidebarBrandDrag');

  if (controls) {
    controls.classList.remove('hidden');
    controls.classList.add('flex');
    controls.querySelectorAll('[data-win-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const action = btn.getAttribute('data-win-action');
        if (action) webview.postMessage({ action });
      });
    });
  }

  const bindDrag = (el) => {
    if (!el) return;
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.window-no-drag, button, a, input, select, textarea, label')) return;
      webview.postMessage({ action: 'drag' });
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('.window-no-drag, button, a, input, select, textarea, label')) return;
      webview.postMessage({ action: 'maximize' });
    });
  };

  bindDrag(dragStrip);
  bindDrag(sidebarBrand);
})();
