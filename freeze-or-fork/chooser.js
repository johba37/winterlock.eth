/* Account chooser tabs on /freeze-or-fork/. Plain JS, no libraries, no network calls. */
(function () {
  'use strict';

  var root = document.getElementById('chooser');
  if (!root) return;

  var tablist = root.querySelector('[role="tablist"]');
  if (!tablist) return;

  var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
  if (!tabs.length) return;

  function activate(tab, moveFocus) {
    var targetId = tab.getAttribute('aria-controls');

    for (var i = 0; i < tabs.length; i++) {
      var current = tabs[i];
      var selected = current === tab;
      current.setAttribute('aria-selected', selected ? 'true' : 'false');
      current.setAttribute('tabindex', selected ? '0' : '-1');

      var panelId = current.getAttribute('aria-controls');
      var panel = panelId ? document.getElementById(panelId) : null;
      if (panel) {
        panel.hidden = panelId !== targetId;
      }
    }

    if (moveFocus) {
      tab.focus();
    }
  }

  tablist.addEventListener('click', function (event) {
    var tab = event.target && event.target.closest ? event.target.closest('[role="tab"]') : null;
    if (!tab || tabs.indexOf(tab) === -1) return;
    activate(tab, false);
  });

  tablist.addEventListener('keydown', function (event) {
    var tab = event.target && event.target.closest ? event.target.closest('[role="tab"]') : null;
    if (!tab) return;

    var index = tabs.indexOf(tab);
    if (index === -1) return;

    var nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % tabs.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    activate(tabs[nextIndex], true);
  });
})();
