/* Interactive "Who signs what" walkthrough on /how-it-works/. Its four steps are tabs
   (design/visuals/tabs.js shows them); this script keeps the diagram, the counter, Previous and
   Next in step with the shown tab, and says what changed.
   Plain JS, no libraries, no network calls, no animation loops. */
(function () {
  'use strict';

  var root = document.getElementById('signer-flow');
  if (!root) return;

  var tabs = Array.prototype.slice.call(root.querySelectorAll('[role="tab"]'));
  if (!tabs.length) return;

  var prevBtn = root.querySelector('[data-step-prev]');
  var nextBtn = root.querySelector('[data-step-next]');
  var counter = root.querySelector('[data-step-counter]');
  var liveRegion = document.getElementById('signer-flow-status');

  var actors = {
    admin: root.querySelector('[data-actor="admin"]'),
    slots: root.querySelector('[data-actor="slots"]'),
    browser: root.querySelector('[data-actor="browser"]')
  };

  var actorStatuses = {
    admin: root.querySelector('[data-actor-status="admin"]'),
    slots: root.querySelector('[data-actor-status="slots"]'),
    browser: root.querySelector('[data-actor-status="browser"]')
  };

  var links = {
    adminSlots: root.querySelector('[data-link="admin-slots"]'),
    slotsBrowser: root.querySelector('[data-link="slots-browser"]')
  };

  var slotEls = {
    1: root.querySelector('[data-slot="1"]'),
    2: root.querySelector('[data-slot="2"]'),
    3: root.querySelector('[data-slot="3"]')
  };

  // A slot's state is a state mark: its glyph from icons.svg and its word. Filled and active are
  // yes, cleared is no (danger); an empty slot shows its word alone, muted.
  var SPRITE = '../design/icons.svg';
  var SLOT_MARKS = {
    filled: ['state-mark--protected', 'state-yes'],
    active: ['state-mark--protected', 'state-yes'],
    cleared: ['state-mark--danger', 'state-no']
  };

  function showSlotState(el, state, text) {
    var mark = SLOT_MARKS[state];
    el.className = 'flow-slot__state state-mark ' + (mark ? mark[0] : 't-muted');
    el.textContent = '';
    if (mark) {
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
      svg.setAttribute('class', 'state-mark__glyph');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      use.setAttribute('href', SPRITE + '#' + mark[1]);
      svg.appendChild(use);
      el.appendChild(svg);
    }
    el.appendChild(document.createTextNode(text));
  }

  var STEPS = {
    1: {
      label: 'Fill a slot',
      actors: {
        admin: { active: true, tone: 'active', status: 'Active: signs setSlot' },
        slots: { active: true, tone: 'active', status: 'Slot 1 filled with device key' },
        browser: { active: false, tone: 'idle', status: 'Provides device key' }
      },
      links: {
        adminSlots: { state: 'active', glyph: '\u2192' },
        slotsBrowser: { state: 'muted', glyph: '\u2190' }
      },
      slots: {
        1: { state: 'filled', text: 'Filled' },
        2: { state: 'empty', text: 'Empty' },
        3: { state: 'empty', text: 'Empty' }
      },
      announce: 'Step 1 of 4: Fill a slot. Admin key signs setSlot; Slot 1 filled with device key.'
    },
    2: {
      label: 'Certify a tree',
      actors: {
        admin: { active: false, tone: 'idle', status: 'Idle \u2014 offline' },
        slots: { active: true, tone: 'active', status: 'Slot 1 active' },
        browser: { active: true, tone: 'active', status: 'Active: device key certifies 1,024-key tree' }
      },
      links: {
        adminSlots: { state: 'idle', glyph: '\u2014' },
        slotsBrowser: { state: 'active', glyph: '\u2190' }
      },
      slots: {
        1: { state: 'active', text: 'Active' },
        2: { state: 'empty', text: 'Empty' },
        3: { state: 'empty', text: 'Empty' }
      },
      announce: 'Step 2 of 4: Certify a tree. Admin key stays offline; browser device key certifies a 1,024-key tree under Slot 1.'
    },
    3: {
      label: 'Sign a Safe tx',
      actors: {
        admin: { active: false, tone: 'idle', status: 'Idle \u2014 never signs Safe txs' },
        slots: { active: true, tone: 'active', status: 'Slot 1 verifies WOTS key' },
        browser: { active: true, tone: 'active', status: 'Active: signs tx with 1 fresh one-time key, 1,832 B' }
      },
      links: {
        adminSlots: { state: 'idle', glyph: '\u2014' },
        slotsBrowser: { state: 'active', glyph: '\u2190' }
      },
      slots: {
        1: { state: 'active', text: 'Verifies' },
        2: { state: 'empty', text: 'Empty' },
        3: { state: 'empty', text: 'Empty' }
      },
      announce: 'Step 3 of 4: Sign a Safe transaction. Browser signs with one fresh one-time key, 1,832 bytes; Slot 1 verifies it.'
    },
    4: {
      label: 'Revoke a device',
      actors: {
        admin: { active: true, tone: 'active', status: 'Active: signs setSlot to empty Slot 1' },
        slots: { active: true, tone: 'danger', status: 'Slot 1 cleared \u2014 trees stop counting' },
        browser: { active: false, tone: 'danger', status: 'Lost device locked out' }
      },
      links: {
        adminSlots: { state: 'active', glyph: '\u2192' },
        slotsBrowser: { state: 'revoked', glyph: '\u00d7' }
      },
      slots: {
        1: { state: 'cleared', text: 'Cleared' },
        2: { state: 'empty', text: 'Empty' },
        3: { state: 'empty', text: 'Empty' }
      },
      announce: 'Step 4 of 4: Revoke a device. Admin key signs setSlot to empty Slot 1; lost device is locked out and its trees stop counting.'
    }
  };

  var currentStep = 1;

  function setStep(stepNum, options) {
    var opts = options || {};
    var n = Math.max(1, Math.min(tabs.length, stepNum));
    var state = STEPS[n];
    if (!state) return;

    currentStep = n;
    root.setAttribute('data-step', String(n));

    var actorKeys = ['admin', 'slots', 'browser'];
    for (var a = 0; a < actorKeys.length; a++) {
      var key = actorKeys[a];
      var card = actors[key];
      var statusEl = actorStatuses[key];
      var actorState = state.actors[key];
      if (card && actorState) {
        card.setAttribute('data-active', actorState.active ? 'true' : 'false');
        card.setAttribute('data-tone', actorState.tone);
      }
      if (statusEl && actorState) {
        statusEl.textContent = actorState.status;
      }
    }

    if (links.adminSlots) {
      links.adminSlots.setAttribute('data-state', state.links.adminSlots.state);
      links.adminSlots.textContent = state.links.adminSlots.glyph;
    }
    if (links.slotsBrowser) {
      links.slotsBrowser.setAttribute('data-state', state.links.slotsBrowser.state);
      links.slotsBrowser.textContent = state.links.slotsBrowser.glyph;
    }

    for (var s = 1; s <= 3; s++) {
      var slotEl = slotEls[s];
      var slotInfo = state.slots[s];
      if (!slotEl || !slotInfo) continue;
      slotEl.setAttribute('data-slot-state', slotInfo.state);
      var stateText = slotEl.querySelector('.flow-slot__state');
      if (stateText) {
        showSlotState(stateText, slotInfo.state, slotInfo.text);
      }
    }

    if (counter) {
      counter.textContent = 'Step ' + n + ' of ' + tabs.length;
    }

    // A button that turns disabled under focus hands focus to the other one.
    var focusedBefore = document.activeElement;
    if (prevBtn) {
      prevBtn.disabled = n === 1;
    }
    if (nextBtn) {
      nextBtn.disabled = n === tabs.length;
    }
    if (focusedBefore === prevBtn && prevBtn.disabled && nextBtn) {
      nextBtn.focus();
    } else if (focusedBefore === nextBtn && nextBtn.disabled && prevBtn) {
      prevBtn.focus();
    }

    if (opts.announce && liveRegion) {
      liveRegion.textContent = state.announce;
    }
  }

  root.addEventListener('tabs:change', function (event) {
    var index = tabs.indexOf(event.detail);
    if (index === -1) return;
    setStep(index + 1, { announce: true });
  });

  if (prevBtn) {
    prevBtn.addEventListener('click', function () {
      if (currentStep > 1) {
        tabs[currentStep - 2].click();
      }
    });
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', function () {
      if (currentStep < tabs.length) {
        tabs[currentStep].click();
      }
    });
  }

  var shown = 0;
  for (var t = 0; t < tabs.length; t++) {
    if (tabs[t].getAttribute('aria-selected') === 'true') shown = t;
  }
  setStep(shown + 1, { announce: false });
})();
