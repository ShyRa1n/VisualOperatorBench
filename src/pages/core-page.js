(() => {
  'use strict';

  const store = WorkbenchStore.createStore({ pageKind: 'core' });
  const state = store.state;
  // Disable scalar/SSBuf overlay on Core Workbench for clean datapath-focused view
  state.coreLayers.scalar_sync = false;

  function updatePlayButtons() {
    const btn = document.getElementById('corePlayBtn');
    if (btn) btn.textContent = state.playing ? '⏸ 暂停' : '▶ 播放';
  }

  function stepEvent(dir) {
    const ver = state.coreVer === 'A' ? store.getVerA() : store.getVerB();
    const evs = ver.events;
    if (!evs.length) return;
    let idx = evs.findIndex(e => e.startUs > state.playhead + 1e-4);
    if (dir > 0) { if (idx < 0) idx = 0; }
    else { idx = (idx < 0 ? evs.length - 1 : Math.max(0, idx - 2)); }
    const target = evs[idx];
    state.playhead = target.startUs + target.durUs * 0.25;
    state.selectedEvent = { track: state.coreVer, ev: target };
    coreView.renderFrame();
  }

  function getActiveVerSpan() {
    const ver = state.coreVer === 'A' ? store.getVerA() : store.getVerB();
    let maxEnd = 0;
    for (const ev of (ver?.events || [])) {
      const end = ev.startUs + ev.durUs;
      if (end > maxEnd) maxEnd = end;
    }
    return Math.max(0.01, maxEnd || ver?.traceSpanUs || state.totalSpan || 1);
  }

  function fmtSubcoreLabel(sc) {
    if (sc === 'AIV1') return 'AIV0';
    if (sc === 'AIV2') return 'AIV1';
    return sc || '';
  }

  function jumpToNextStall() {
    const ver = state.coreVer === 'A' ? store.getVerA() : store.getVerB();
    const stalls = ver.events.filter(e => e.stallCycles > 0);
    if (!stalls.length) {
      store.toast('当前流水未检测到显式同步阻塞事件');
      return;
    }
    const next = stalls.find(e => e.startUs > state.playhead + 1e-3) || stalls[0];
    state.playhead = next.startUs + next.durUs * 0.15;
    state.selectedEvent = { track: state.coreVer, ev: next };
    store.toast(`已跳转至阻塞点: ${fmtSubcoreLabel(next.subcore)}·${next.opcode} (${next.stallCycles} cyc)`);
    coreView.renderFrame();
  }

  const host = {
    state,
    getDS: store.getDS,
    getVerA: store.getVerA,
    getVerB: store.getVerB,
    fmtTime: store.fmtTime,
    fmtTick: store.fmtTick,
    toast: store.toast,
    showTooltip: store.showTooltip,
    hideTooltip: store.hideTooltip,
    registerDataset: (ds, activate) => store.registerDataset(ds, activate, () => { coreView.invalidateCode(); coreView.renderStructure(); }),
    renderStructure: () => { coreView.renderStructure(); updatePlayButtons(); },
    renderFrame: () => coreView.renderFrame(),
    renderAll: () => { coreView.renderStructure(); updatePlayButtons(); }
  };

  const coreView = CoreView.create(host);
  const mapperModal = MapperModal.create(host);
  const drawer = WorkbenchDrawer.create(store, () => { coreView.invalidateCode(); coreView.renderStructure(); });

  function bindEvents() {
    document.getElementById('navToPipelineBtn').onclick = () => store.navigateToPeer('pipeline-workbench.html');

    document.getElementById('opSelect').onchange = (e) => {
      state.opId = e.target.value;
      const ds = store.getDS();
      const vKeys = Object.keys(ds.versions);
      state.verA = ds.defaultBase || vKeys[0];
      state.verB = ds.defaultCand || vKeys[vKeys.length - 1];
      store.populateSelectors();
      store.resetSpanForSelection(false);
      coreView.invalidateCode();
      coreView.renderStructure();
    };
    document.getElementById('verASelect').onchange = (e) => { state.verA = e.target.value; store.resetSpanForSelection(false); coreView.invalidateCode(); coreView.renderStructure(); };
    document.getElementById('verBSelect').onchange = (e) => { state.verB = e.target.value; store.resetSpanForSelection(false); coreView.invalidateCode(); coreView.renderStructure(); };
    document.getElementById('swapBtn').onclick = () => {
      const t = state.verA; state.verA = state.verB; state.verB = t;
      store.populateSelectors();
      coreView.invalidateCode();
      coreView.renderStructure();
    };
    document.getElementById('unitSelect').onchange = (e) => { state.timeUnit = e.target.value; coreView.renderFrame(); };
    document.getElementById('resetBtn').onclick = () => { store.resetSpanForSelection(false); coreView.invalidateCode(); coreView.renderStructure(); store.toast('视图已重置'); };
    document.getElementById('ctxClearBtn').onclick = () => { document.getElementById('caseContextBanner').hidden = true; };

    document.querySelectorAll('#coreLayerToggles input[data-layer]').forEach(inp => {
      inp.onchange = () => {
        state.coreLayers[inp.dataset.layer] = inp.checked;
        inp.closest('.layer-chip')?.classList.toggle('active', inp.checked);
        coreView.renderFrame();
      };
    });
    document.querySelectorAll('#coreModeSeg button').forEach(b => {
      b.onclick = () => {
        state.coreViewMode = b.dataset.mode;
        document.querySelectorAll('#coreModeSeg button').forEach(x => x.classList.toggle('active', x === b));
        coreView.renderFrame();
      };
    });
    document.querySelectorAll('#coreVerSeg button').forEach(b => {
      b.onclick = () => {
        state.coreVer = b.dataset.v;
        document.querySelectorAll('#coreVerSeg button').forEach(x => x.classList.toggle('active', x === b));
        coreView.invalidateCode();
        coreView.renderStructure();
      };
    });

    const togglePlay = () => {
      if (!state.playing && state.playhead >= getActiveVerSpan() - 1e-4) {
        state.playhead = 0;
      }
      state.playing = !state.playing;
      updatePlayButtons();
    };
    document.getElementById('corePlayBtn').onclick = togglePlay;
    document.getElementById('coreHomeBtn').onclick = () => { state.playhead = 0; coreView.renderFrame(); };
    document.getElementById('corePrevBtn').onclick = () => stepEvent(-1);
    document.getElementById('coreNextBtn').onclick = () => stepEvent(1);
    document.getElementById('coreStepBackBtn').onclick = () => {
      const f = store.getVerB().freqGhz || 1.65;
      state.playhead = Math.max(0, state.playhead - 50 / (f * 1000));
      coreView.renderFrame();
    };
    document.getElementById('coreStepFwdBtn').onclick = () => {
      const f = store.getVerB().freqGhz || 1.65;
      state.playhead = Math.min(getActiveVerSpan(), state.playhead + 50 / (f * 1000));
      coreView.renderFrame();
    };
    document.getElementById('coreNextStallBtn').onclick = jumpToNextStall;
    const speedSel = document.getElementById('coreSpeedSelect');
    if (speedSel) {
      state.speed = Number(speedSel.value) || 0.25;
      speedSel.onchange = (e) => { state.speed = Number(e.target.value); };
    }

    document.getElementById('openMapperBtn').onclick = () => mapperModal.open();
    document.getElementById('importBtn').onclick = () => document.getElementById('importInput').click();
    document.getElementById('importInput').onchange = (e) => {
      const f = e.target.files?.[0];
      if (f) store.importRawFile(f, () => { coreView.invalidateCode(); coreView.renderStructure(); });
      e.target.value = '';
    };

    window.addEventListener('keydown', (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (document.getElementById('mapperDialog')?.open) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); stepEvent(1); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); stepEvent(-1); }
    });
    window.addEventListener('resize', () => coreView.renderFrame());
  }

  // Zero-jitter 60fps Canvas-only animation loop with event-density-aware slow-motion pacing
  let lastTs = performance.now();
  function tick(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    const speedNorm = Math.max(0.02, Number(state.speed || 0.25));
    // Keep visual pulses calm at ultra-slow speeds so micro-steps are easy to inspect
    state.animPhase += dt * (0.35 + 0.85 * Math.min(1.5, speedNorm));
    if (state.playing) {
      const ver = state.coreVer === 'A' ? store.getVerA() : store.getVerB();
      const evCount = Math.max(1, (ver && ver.events ? ver.events.length : 20));
      const span = getActiveVerSpan();
      // Base 1x duration scales with instruction count (~36s for small traces, ~240s for 400+ event traces)
      // and loops cleanly at the active version's actual last event (no empty trailing air).
      const baseDurationSec = Math.max(36, Math.min(240, evCount * 0.65));
      state.playhead += dt * (span / baseDurationSec) * speedNorm;
      if (state.playhead >= span) {
        state.playhead = span;
        state.playing = false;
        updatePlayButtons();
      }
    }
    coreView.renderFrame();
    requestAnimationFrame(tick);
  }

  const preserved = store.applyIncomingContext();
  store.populateSelectors();
  store.resetSpanForSelection(preserved);
  bindEvents();
  coreView.renderStructure();
  drawer.render();
  store.loadPr3MatmulData(() => drawer.render());
  requestAnimationFrame(tick);
})();
