(() => {
  'use strict';
  // Local integration for the transitions.dev recipes in motion.css.
  // Keep native dialog focus trapping, Escape handling and focus restoration.
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const closeTimers = new WeakMap();
  const openers = new WeakMap();
  const closeDelay = dialog => {
    if (reducedMotion.matches) return 0;
    const value = getComputedStyle(dialog).getPropertyValue('--modal-close-dur').trim();
    return (parseFloat(value) || 150) * (value.endsWith('ms') ? 1 : 1000);
  };

  // A single job may appear on several GPUs and in several table columns.
  // Save its exact control before replacing the DOM, even with motion disabled.
  const jobActions = ['job-name', 'job-reason', 'job-priority-button', 'table-arrow'];
  const nodeFallback = ['#retry-live:not(:disabled)', '#job-search'];
  function captureFocus(root = document) {
    const active = document.activeElement;
    if (!active || !root.contains(active)) return;
    const {node, job, a100Job, poolNode, ruleServer} = active.dataset;
    if (poolNode !== undefined) {
      return {active, targets: [`#dialog-content [data-pool-node="${CSS.escape(poolNode)}"]`, '#close-dialog']};
    }
    if (ruleServer !== undefined) {
      return {active, targets: [`#dialog-content [data-rule-server="${CSS.escape(ruleServer)}"]`, '#close-dialog']};
    }
    if (node !== undefined) {
      return {active, targets: [`#node-grid [data-node="${CSS.escape(node)}"]`, ...nodeFallback]};
    }
    if (active.id === 'waiting-help') return {active, targets: ['#waiting-help', ...nodeFallback]};
    if (active.id === 'pin-job') return {active, targets: ['#close-dialog']};
    if (a100Job !== undefined) {
      return {active, targets: [`#a100-job-cards [data-a100-job="${CSS.escape(a100Job)}"]`, '#a100-search']};
    }
    if (job === undefined) return;
    const id = `[data-job="${CSS.escape(job)}"]`;
    const gpu = active.closest('[data-gpu-index]')?.dataset;
    if (gpu) {
      const server = CSS.escape(gpu.gpuServer);
      const device = gpu.gpuUuid ? `[data-gpu-uuid="${CSS.escape(gpu.gpuUuid)}"]` : `[data-gpu-index="${CSS.escape(gpu.gpuIndex)}"]`;
      const link = `[data-gpu-server="${server}"]${device} .gpu-job-link${id}`;
      return {active, targets: active.closest('dialog')
        ? [`#dialog-content ${link}`, '#close-dialog']
        : [`#node-grid ${link}`, `#node-grid [data-node="${server}"]`, ...nodeFallback]};
    }
    const action = jobActions.find(name => active.classList.contains(name));
    if (action && active.closest('#job-rows')) {
      return {active, targets: [`#job-rows .${action}${id}`, `#job-rows .job-name${id}`, '#job-search']};
    }
  }
  function restoreFocus(previous) {
    if (!previous || (previous.active.isConnected && !previous.active.hidden)) return;
    for (const selector of previous.targets) {
      const target = document.querySelector(selector);
      if (!target || target.disabled || target.hidden) continue;
      target.focus({preventScroll: true});
      return;
    }
  }

  function openDialog(dialog) {
    clearTimeout(closeTimers.get(dialog));
    closeTimers.delete(dialog);
    dialog.classList.remove('is-closing');
    if (!dialog.open) {
      openers.set(dialog, captureFocus());
      dialog.classList.remove('is-open');
      dialog.showModal();
      // Establish the initial scale before starting the copied CSS transition.
      void dialog.offsetWidth;
    } else if (!dialog.contains(document.activeElement)) {
      // Opening a GPU's job replaces the node detail in the same dialog.
      dialog.querySelector('[data-dialog-close]')?.focus({preventScroll: true});
    }
    dialog.classList.add('is-open');
  }

  function closeDialog(dialog) {
    if (!dialog.open || closeTimers.has(dialog)) return;
    dialog.classList.remove('is-open');
    dialog.classList.add('is-closing');
    const finish = () => {
      closeTimers.delete(dialog);
      dialog.close();
      dialog.classList.remove('is-closing');
      restoreFocus(openers.get(dialog));
      openers.delete(dialog);
    };
    const delay = closeDelay(dialog);
    if (delay) closeTimers.set(dialog, setTimeout(finish, delay));
    else finish();
  }

  document.querySelectorAll('dialog.t-modal').forEach(dialog => {
    dialog.querySelector('[data-dialog-close]')?.addEventListener('click', () => closeDialog(dialog));
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      closeDialog(dialog);
    });
    const outside = event => {
      if (event.target !== dialog) return false;
      const bounds = dialog.getBoundingClientRect();
      return event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom;
    };
    let pressedBackdrop = false;
    dialog.addEventListener('pointerdown', event => {pressedBackdrop = outside(event);});
    dialog.addEventListener('click', event => {
      if (pressedBackdrop && outside(event)) closeDialog(dialog);
      pressedBackdrop = false;
    });
    dialog.addEventListener('close', () => {
      // Ignore a queued close event if the dialog has already reopened.
      if (dialog.open) return;
      clearTimeout(closeTimers.get(dialog));
      closeTimers.delete(dialog);
      dialog.classList.remove('is-open', 'is-closing');
    });
  });

  document.querySelectorAll('.t-acc').forEach(accordion => {
    const head = accordion.querySelector('.t-acc-head');
    const panel = accordion.querySelector('.t-acc-panel');
    head.addEventListener('click', () => {
      const open = accordion.dataset.open !== 'true';
      accordion.dataset.open = String(open);
      head.setAttribute('aria-expanded', String(open));
      panel.inert = !open;
      panel.setAttribute('aria-hidden', String(!open));
    });
  });

  // Stageshow's Meter and content reveals, adapted for real updates.
  // See third-party/stageshow/NOTICE.md. Text/ARIA always hold the latest data.
  const updates = new Set();
  const moving = new WeakMap();
  const canAnimate = () => !document.hidden && !reducedMotion.matches;
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
  };
  function stopUpdate(animation) {
    updates.delete(animation);
    const target = animation.effect?.target;
    if (target && moving.get(target) === animation) {
      moving.delete(target);
      target.classList.remove('is-updating');
    }
    animation.cancel();
  }
  function stopWithin(root) {
    for (const animation of updates) if (root.contains(animation.effect?.target)) stopUpdate(animation);
  }
  function animateUpdate(element, frames, options) {
    if (!canAnimate() || !visible(element) || typeof element.animate !== 'function') return;
    const previous = moving.get(element);
    if (previous) stopUpdate(previous);
    element.classList.add('is-updating');
    const animation = element.animate(frames, options);
    updates.add(animation);
    moving.set(element, animation);
    const clean = () => {
      updates.delete(animation);
      if (moving.get(element) === animation) {
        moving.delete(element);
        element.classList.remove('is-updating');
      }
    };
    animation.finished.then(clean, clean);
  }
  function meterEntries(root) {
    const entries = new Map();
    root.querySelectorAll('.live-node').forEach(node => {
      const id = node.querySelector('.node-summary[data-node]')?.dataset.node;
      node.querySelectorAll('.gpu-meter[role="meter"], .storage-meter[role="meter"]').forEach(meter => {
        const gpu = meter.closest('[data-gpu-index]');
        const key = JSON.stringify([id, gpu ? `gpu:${gpu.dataset.gpuIndex}` : 'storage', meter.getAttribute('aria-label')]);
        const fill = meter.firstElementChild;
        if (fill && visible(meter)) entries.set(key, {fill, value: Number(meter.getAttribute('aria-valuenow'))});
      });
    });
    return entries;
  }
  function captureMeters(root) {
    const previous = new Map();
    if (canAnimate()) for (const [key, {fill, value}] of meterEntries(root)) {
      previous.set(key, {value, clip: getComputedStyle(fill).clipPath, moving: moving.has(fill)});
    }
    stopWithin(root);
    return previous;
  }
  function animateMeters(root, previous) {
    if (!previous?.size || !canAnimate()) return;
    for (const [key, {fill, value}] of meterEntries(root)) {
      const before = previous.get(key);
      // Missing/invalid reports have no entry: never animate from stale values
      // on recovery, or invent a zero baseline for newly collected devices.
      if (!before || (before.value === value && !before.moving)) continue;
      animateUpdate(fill, [{clipPath: before.clip}, {clipPath: fill.style.clipPath}],
        {duration: 360, easing: 'cubic-bezier(0.45, 0, 0.2, 1)'});
    }
  }
  function captureRows(root) {
    const keys = [...root.querySelectorAll('[data-motion-row]')].map(row => row.dataset.motionRow);
    const opacity = moving.has(root) ? getComputedStyle(root).opacity : null;
    // Capture current opacity before cancelling an interrupted list change.
    stopWithin(root);
    return {keys, opacity};
  }
  function animateRows(root, previous) {
    if (!previous) return;
    const rows = [...root.querySelectorAll('[data-motion-row]')];
    if (!canAnimate() || !previous.keys.length) return;
    const keys = rows.map(row => row.dataset.motionRow);
    if (keys.length === previous.keys.length && keys.every((key, index) => key === previous.keys[index])) return;
    // Reveal the latest list as a whole: travelling table rows can overlap or
    // clip text when sorting, filtering or wrapping changes their geometry.
    animateUpdate(root, [{opacity: previous.opacity ?? 0.5}, {opacity: 1}],
      {duration: 180, easing: 'cubic-bezier(0.25, 0.8, 0.25, 1)'});
  }
  function revealContent(element) {
    const current = moving.has(element) ? getComputedStyle(element) : null;
    animateUpdate(element, [{opacity: current?.opacity ?? 0.5, transform: current?.transform ?? 'translateY(8px)'}, {opacity: 1, transform: 'translateY(0)'}],
      {duration: 200, easing: 'cubic-bezier(0.25, 0.8, 0.25, 1)'});
  }
  const settleUpdates = () => {for (const animation of updates) stopUpdate(animation);};
  reducedMotion.addEventListener('change', () => {if (reducedMotion.matches) settleUpdates();});
  document.addEventListener('visibilitychange', () => {if (document.hidden) settleUpdates();});

  window.dashboardMotion = {openDialog, closeDialog, captureFocus, restoreFocus, captureMeters, animateMeters, captureRows, animateRows, revealContent};
})();
