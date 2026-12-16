(() => {
  'use strict';
  const storageKey = 'gpu-dashboard-theme';
  const designKey = 'gpu-dashboard-design';
  const root = document.documentElement;
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const validPreference = value => value === 'light' || value === 'dark' ? value : null;
  const validDesign = value => value === 'classic' ? value : 'v261011';
  let preference = null;
  let design = 'v261011';
  try {
    preference = validPreference(window.localStorage.getItem(storageKey));
    design = validDesign(window.localStorage.getItem(designKey));
  } catch {
    // The toggle also works when the browser disallows persistent storage.
  }

  function save(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Keep the choice for this page even if saving it is unavailable.
    }
    applyTheme();
  }

  function applyTheme() {
    const theme = preference || (systemTheme.matches ? 'dark' : 'light');
    const classic = design === 'classic';
    root.dataset.designVersion = design;
    root.dataset.theme = theme;
    document.querySelector('meta[name="design-version"]')?.setAttribute('content', design);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
      theme === 'dark' ? (classic ? '#0c0e1c' : '#0b0d18') : (classic ? '#f0f5ff' : '#ffffff'));
    const designButton = document.getElementById('design-toggle');
    if (designButton) {
      const next = classic ? 'Modern' : 'Classic';
      designButton.title = `Switch to ${next} design`;
      designButton.setAttribute('aria-label', designButton.title);
      designButton.querySelector('.design-toggle-label').textContent = next;
    }
    // Only Classic needs the original dashboard's variable font.
    if (classic && document.head && !document.getElementById('classic-font')) {
      const font = document.createElement('link');
      font.id = 'classic-font';
      font.rel = 'stylesheet';
      font.href = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css';
      document.head.append(font);
    }
    const button = document.getElementById('theme-toggle');
    if (button) {
      const next = theme === 'dark' ? 'light' : 'dark';
      button.setAttribute('aria-label', `Switch to ${next} mode`);
      button.title = `Switch to ${next} mode`;
      button.querySelector('.theme-toggle-label').textContent = next === 'dark' ? 'Dark mode' : 'Light mode';
      button.querySelector('.t-icon-swap').dataset.state = theme === 'dark' ? 'b' : 'a';
    }
  }

  // This script runs in the head before the stylesheet to avoid a light flash.
  applyTheme();
  const bindToggle = () => {
    applyTheme();
    const button = document.getElementById('theme-toggle');
    if (button) {
      // Set the saved/system theme without animating the initial page load.
      void button.offsetWidth;
      button.dataset.motionReady = 'true';
    }
    document.getElementById('theme-toggle')?.addEventListener('click', () => {
      preference = root.dataset.theme === 'dark' ? 'light' : 'dark';
      save(storageKey, preference);
    });
    document.getElementById('design-toggle')?.addEventListener('click', () => {
      design = design === 'classic' ? 'v261011' : 'classic';
      save(designKey, design);
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindToggle, {once: true});
  } else {
    bindToggle();
  }
  systemTheme.addEventListener('change', () => {
    if (preference === null) applyTheme();
  });
  window.addEventListener('storage', event => {
    if (event.key !== null && event.key !== storageKey && event.key !== designKey) return;
    if (event.key !== designKey) preference = validPreference(event.newValue);
    if (event.key !== storageKey) design = validDesign(event.newValue);
    applyTheme();
  });
})();
