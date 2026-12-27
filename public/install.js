(() => {
  'use strict';
  const standalone = window.matchMedia('(display-mode: standalone)');
  if (standalone.matches || navigator.standalone) return;
  const dismissedKey = 'gpu-dashboard-install-dismissed';
  const inApp = /KAKAOTALK|\bNAVER(?:APP)?\b/i.test(navigator.userAgent);

  // Keep the existing timestamp and its polling code intact on both dashboards.
  const timestamp = document.querySelector('.snapshot');
  const line = document.createElement('div');
  line.className = 'install-line';
  timestamp.replaceWith(line);
  line.append(timestamp);
  line.insertAdjacentHTML('beforeend', `
    <button id="install-app" type="button" aria-label="Install app" title="Install app">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
      <span>Install app</span>
    </button>`);

  // motion.js binds its standard dismissal and focus behavior to static dialogs.
  document.body.insertAdjacentHTML('beforeend', `
    <dialog id="install-dialog" class="t-modal" aria-labelledby="install-title">
      <div class="dialog-head"><span class="eyebrow">NLP STATUS</span>
        <button type="button" class="icon-button" data-dialog-close aria-label="Close installation instructions">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg>
        </button>
      </div>
      <h2 id="install-title">Add to Home Screen</h2>
      ${inApp ? `<h3>Open in your browser first</h3>
      <p>Use the app menu to open this page in Safari or Chrome. You can also copy the link and paste it into your browser.</p>
      <button type="button" id="install-copy">Copy link</button>
      <p role="status" id="install-copy-status"></p>
      <input id="install-link" aria-label="Dashboard link" type="text" readonly hidden>` : ''}
      <h3>iPhone or iPad · Safari</h3>
      <p>Tap Share, then Add to Home Screen. Turn on Open as Web App if shown, then tap Add.</p>
      <h3>Android · Chrome</h3>
      <p>Open the ⋮ menu. Under Install and shortcuts or Add to Home screen, choose Install.</p>
    </dialog>`);

  const button = document.getElementById('install-app');
  const help = document.getElementById('install-dialog');
  // Keep a labeled install icon available in the same place after dismissal.
  function rememberDismissal() {
    button.classList.add('install-compact');
    try { window.localStorage.setItem(dismissedKey, '1'); } catch { /* Page only. */ }
  }
  try {
    if (window.localStorage.getItem(dismissedKey) === '1') button.classList.add('install-compact');
  } catch { /* Storage may be disabled in an in-app browser. */ }
  help.addEventListener('close', () => {
    if (!help.open) rememberDismissal();
  });

  if (inApp) {
    // Preserve the selected dashboard without copying query parameters or fragments.
    const link = document.getElementById('install-link');
    const status = document.getElementById('install-copy-status');
    link.value = window.location.origin + window.location.pathname;
    document.getElementById('install-copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(link.value);
        link.hidden = true;
        status.textContent = 'Link copied.';
      } catch {
        status.textContent = 'Select and copy this link.';
        link.hidden = false;
        link.select();
      }
    });
  }
  let pending;
  window.addEventListener('beforeinstallprompt', event => {
    // Leave Chrome's normal desktop install flow alone.
    if (button.hidden || (!button.getClientRects().length && !button.closest('#mobile-actions'))) return;
    event.preventDefault();
    pending = event;
  });
  window.addEventListener('appinstalled', () => { pending = null; button.hidden = true; });
  button.addEventListener('click', async () => {
    if (pending) {
      const prompt = pending;
      pending = null;
      try {
        const result = await prompt.prompt();
        const choice = result?.outcome ? result : await prompt.userChoice;
        if (choice?.outcome === 'dismissed') rememberDismissal();
        return;
      } catch { /* An expired prompt can still fall back to manual installation. */ }
    }
    window.dashboardMotion.openDialog(help);
  });
})();
