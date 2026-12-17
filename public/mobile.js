(() => {
  'use strict';
  const mobile = window.matchMedia('(max-width: 740px)');
  const grid = document.getElementById('node-grid');
  // Keep this page's choices by server ID across polls and rotation.
  const folded = new Set();

  function setFolded(button, collapse) {
    const id = button.dataset.foldNode;
    if (collapse) folded.add(id);
    else folded.delete(id);
    button.setAttribute('aria-expanded', String(!collapse));
    button.setAttribute('aria-label', (collapse ? 'Expand ' : 'Collapse ') + button.parentElement.getAttribute('aria-label'));
  }

  function syncNodes(focusedFold) {
    if (!mobile.matches) return;
    let focusTarget;
    grid.querySelectorAll('button.node-summary[data-node]').forEach((summary, index) => {
      const card = summary.parentElement;
      const id = summary.dataset.node;
      const regions = card.querySelectorAll('.resource-metrics, .node-storage, .gpu-jobs-summary');
      if (!regions.length) return;
      let button = card.querySelector('.node-fold');
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'node-fold';
        button.dataset.foldNode = id;
        button.setAttribute('aria-controls', Array.from(regions, (region, part) => {
          region.id ||= 'server-details-' + index + '-' + part;
          return region.id;
        }).join(' '));
        button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
        button.addEventListener('click', () => setFolded(button, !folded.has(id)));
        summary.after(button);
      }
      // A rotation can hide a GPU link that currently has keyboard focus.
      if (id === focusedFold || (folded.has(id) && card.querySelector('.gpu-jobs-summary :focus'))) focusTarget = button;
      setFolded(button, folded.has(id));
    });
    if (focusTarget || focusedFold !== undefined) {
      (focusTarget || document.getElementById('jobs-shortcut')).focus({preventScroll: true});
    }
  }

  mobile.addEventListener('change', () => {
    if (mobile.matches) return syncNodes();
    for (const button of grid.querySelectorAll('.node-fold')) {
      if (button === document.activeElement) button.previousElementSibling.focus({preventScroll: true});
      button.remove();
    }
  });
  window.dashboardMobile = {syncNodes};
  syncNodes();
})();
