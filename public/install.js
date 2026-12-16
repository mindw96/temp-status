(() => {
  'use strict';
  const standalone = window.matchMedia('(display-mode: standalone)');
  if (standalone.matches || navigator.standalone) return;

  // Keep the existing timestamp and its polling code intact on both dashboards.
  const timestamp = document.querySelector('.snapshot');
  const line = document.createElement('div');
  line.className = 'install-line';
  timestamp.replaceWith(line);
  line.append(timestamp);
  line.insertAdjacentHTML('beforeend', `
    <button id="install-app" type="button">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/></svg>
      Install app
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
      <h3>iPhone or iPad · Safari</h3>
      <p>Tap Share, then Add to Home Screen. Turn on Open as Web App if shown, then tap Add.</p>
      <h3>Android · Chrome</h3>
      <p>Open the ⋮ menu. Under Install and shortcuts or Add to Home screen, choose Install.</p>
    </dialog>`);

  const button = document.getElementById('install-app');
  const help = document.getElementById('install-dialog');
  let pending;
  window.addEventListener('beforeinstallprompt', event => {
    // Leave Chrome's normal desktop install flow alone.
    if (!button.getClientRects().length) return;
    event.preventDefault();
    pending = event;
  });
  window.addEventListener('appinstalled', () => { pending = null; button.hidden = true; });
  button.addEventListener('click', async () => {
    if (pending) {
      const prompt = pending;
      pending = null;
      try {
        await prompt.prompt();
        return;
      } catch { /* An expired prompt can still fall back to manual installation. */ }
    }
    window.dashboardMotion.openDialog(help);
  });
})();
