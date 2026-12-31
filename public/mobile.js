(() => {
  'use strict';
  const mobile = window.matchMedia('(max-width: 740px)');
  const grid = document.getElementById('node-grid');
  const more = document.getElementById('mobile-more');
  const actions = document.getElementById('mobile-actions');
  const refresh = document.getElementById('retry-live');
  const [groups, rules, storage, theme, design, install] = ['show-groups', 'show-rules', 'storage-open', 'theme-toggle', 'design-toggle', 'install-app']
    .map(id => document.getElementById(id));

  function showActions(open) {
    actions.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
  }

  // Move the original controls so their listeners and saved state survive rotation.
  function syncHeader() {
    const focus = document.activeElement;
    showActions(false);
    more.hidden = !mobile.matches;
    if (mobile.matches) {
      actions.append(groups, rules, storage, theme, design);
      if (install) actions.append(install);
      if (actions.contains(focus)) more.focus();
    } else {
      refresh.before(groups, rules, storage);
      refresh.after(theme, design);
      if (install) document.querySelector('.install-line').append(install);
      if (focus === more || [groups, rules, storage, theme, design, install].includes(focus)) groups.focus();
    }
  }

  more.addEventListener('click', () => showActions(actions.hidden));
  actions.addEventListener('click', event => {
    if (!event.target.closest('button')) return;
    showActions(false);
    more.focus({preventScroll:true}); // Dialog close should restore focus to a visible button.
  }, true);
  function dismissOutside(event) {
    if (!actions.hidden && !more.contains(event.target) && !actions.contains(event.target)) showActions(false);
  }
  document.addEventListener('click', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  document.addEventListener('keydown', event => {
    if (!actions.hidden && event.key === 'Escape') {
      event.preventDefault();
      showActions(false);
      more.focus({preventScroll:true});
    }
  });
  mobile.addEventListener('change', syncHeader);
  if (mobile.matches) syncHeader();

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
