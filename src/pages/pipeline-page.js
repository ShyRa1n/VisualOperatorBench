(() => {
  'use strict';

  const store = WorkbenchStore.createStore({ pageKind: 'pipeline' });
  const state = store.state;
  state.speed = 0.25;

  function syncZoomSlider() {
    const slider = document.getElementById('zoomSlider');
    if (!slider) return;
    const z = state.totalSpan / Math.max(0.001, state.viewEnd - state.viewStart);
    const val = Math.round((Math.log(Math.max(1, z)) / Math.log(32)) * 1000);
    slider.value = String(Math.max(0, Math.min(1000, val)));
  }

  function fitTightSpan(preservePlayhead) {
    const tight = pipelineView.computeTightSpan();
    state.totalSpan = tight;
    state.viewStart = 0;
    state.viewEnd = tight;
    if (!preservePlayhead || state.playhead > tight || state.playhead < 0) {
      state.playhead = Math.min(tight * 0.35, Math.max(0, state.playhead));
    }
    syncZoomSlider();
  }

  function zoomAround(ratio, factor) {
    const span = state.viewEnd - state.viewStart;
    const newSpan = Math.max(state.totalSpan / 32, Math.min(state.totalSpan, span * factor));
    const anchor = state.viewStart + ratio * span;
    let ns = anchor - ratio * newSpan;
    ns = Math.max(0, Math.min(state.totalSpan - newSpan, ns));
    state.viewStart = ns;
    state.viewEnd = ns + newSpan;
    syncZoomSlider();
    pipelineView.renderFrame();
  }

  function updatePlayButtons() {
    const btn = document.getElementById('playBtn');
    if (btn) btn.textContent = state.playing ? '⏸ 暂停' : '▶ 播放';
  }

  function selectCore(coreId) {
    state.selectedCore = Math.max(0, Math.min(31, Number(coreId || 0)));
    state.rangeSelection = null;
    fitTightSpan(true);
    pipelineView.renderStructure();
    store.toast(`已切换至 AI Core #${state.selectedCore}`);
  }

  function stepEvent(dir) {
    const rawVer = state.pipeActiveVer === 'A' ? store.getVerA() : store.getVerB();
    const pVer = PipelineIR.projectCoreVersion(rawVer, state.selectedCore, state.coreCount);
    const evs = pVer.events;
    if (!evs.length) return;
    let idx = evs.findIndex(e => e.startUs > state.playhead + 1e-4);
    if (dir > 0) { if (idx < 0) idx = 0; }
    else { idx = (idx < 0 ? evs.length - 1 : Math.max(0, idx - 2)); }
    const target = evs[idx];
    state.playhead = target.startUs + target.durUs * 0.25;
    state.selectedEvent = { track: state.pipeActiveVer, ev: target };
    pipelineView.renderStructure();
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
    zoomAround,
    selectCore,
    openCorePage: () => store.navigateToPeer('core-workbench.html'),
    registerDataset: (ds, activate) => store.registerDataset(ds, activate, () => { fitTightSpan(false); pipelineView.renderStructure(); }),
    renderStructure: () => { pipelineView.renderStructure(); updatePlayButtons(); },
    renderFrame: () => pipelineView.renderFrame(),
    renderAll: () => { pipelineView.renderStructure(); updatePlayButtons(); }
  };

  const pipelineView = PipelineView.create(host);
  const mapperModal = MapperModal.create(host);
  const drawer = WorkbenchDrawer.create(store, () => { fitTightSpan(false); pipelineView.renderStructure(); });

  function bindEvents() {
    document.getElementById('navToCoreBtn').onclick = () => store.navigateToPeer('core-workbench.html');
    document.getElementById('jumpToCoreFromSimple').onclick = () => store.navigateToPeer('core-workbench.html');
    document.getElementById('inspectInCoreBtn').onclick = () => {
      if (state.selectedEvent) {
        state.playhead = state.selectedEvent.ev.startUs + state.selectedEvent.ev.durUs * 0.3;
        state.coreVer = state.selectedEvent.track;
      }
      store.navigateToPeer('core-workbench.html');
    };

    document.getElementById('focusCriticalCoreBtn').onclick = () => {
      const ver = state.pipeActiveVer === 'A' ? store.getVerA() : store.getVerB();
      const an = PipelineIR.analyzeVersion(ver, { coreCount: state.coreCount });
      if (an.cores.criticalCoreId >= 0) selectCore(an.cores.criticalCoreId);
    };

    document.getElementById('opSelect').onchange = (e) => {
      state.opId = e.target.value;
      const ds = store.getDS();
      const vKeys = Object.keys(ds.versions);
      state.verA = ds.defaultBase || vKeys[0];
      state.verB = ds.defaultCand || vKeys[vKeys.length - 1];
      store.populateSelectors();
      store.resetSpanForSelection(false);
      fitTightSpan(false);
      pipelineView.renderStructure();
    };
    document.getElementById('verASelect').onchange = (e) => { state.verA = e.target.value; store.resetSpanForSelection(false); fitTightSpan(false); pipelineView.renderStructure(); };
    document.getElementById('verBSelect').onchange = (e) => { state.verB = e.target.value; store.resetSpanForSelection(false); fitTightSpan(false); pipelineView.renderStructure(); };
    document.getElementById('swapBtn').onclick = () => {
      const t = state.verA; state.verA = state.verB; state.verB = t;
      store.populateSelectors();
      fitTightSpan(true);
      pipelineView.renderStructure();
    };
    document.getElementById('coreSelect').onchange = (e) => { state.coreCount = Number(e.target.value); fitTightSpan(true); pipelineView.renderStructure(); };
    document.getElementById('unitSelect').onchange = (e) => { state.timeUnit = e.target.value; pipelineView.renderStructure(); };
    document.getElementById('resetBtn').onclick = () => { store.resetSpanForSelection(false); fitTightSpan(false); pipelineView.renderStructure(); store.toast('视图已重置'); };

    document.getElementById('ctxClearBtn').onclick = () => { document.getElementById('caseContextBanner').hidden = true; };
    document.getElementById('pipeClearRangeBtn').onclick = () => { state.rangeSelection = null; pipelineView.renderStructure(); };

    document.querySelectorAll('#pipeVerSeg button').forEach(b => {
      b.onclick = () => {
        const v = b.dataset.v;
        document.querySelectorAll('#pipeVerSeg button').forEach(x => x.classList.toggle('active', x === b));
        if (v === 'diff') {
          pipelineView.setCoreViewMode('diff');
          pipelineView.setAlertVerOverride('AB');
        } else {
          state.pipeActiveVer = v;
          pipelineView.setAlertVerOverride(null);
          pipelineView.setCoreViewMode(v);
          fitTightSpan(true);
          pipelineView.renderStructure();
        }
      };
    });
    document.querySelectorAll('#alertVerSeg button').forEach(b => {
      b.onclick = () => {
        const v = b.dataset.v;
        if (v === 'AB') {
          pipelineView.setAlertVerOverride('AB');
        } else {
          state.pipeActiveVer = v;
          pipelineView.setAlertVerOverride(v);
          document.querySelectorAll('#pipeVerSeg button').forEach(x => x.classList.toggle('active', x.dataset.v === v));
          pipelineView.setCoreViewMode(v);
          fitTightSpan(true);
          pipelineView.renderStructure();
        }
      };
    });
    document.querySelectorAll('#pipeCompareSeg button').forEach(b => {
      b.onclick = () => {
        state.pipeCompareMode = b.dataset.cmp === '1';
        document.querySelectorAll('#pipeCompareSeg button').forEach(x => x.classList.toggle('active', x === b));
        pipelineView.setAlertVerOverride(null);
        fitTightSpan(true);
        pipelineView.renderStructure();
      };
    });
    document.querySelectorAll('#ratioModeSeg button').forEach(b => {
      b.onclick = () => {
        state.ratioMode = b.dataset.mode;
        document.querySelectorAll('#ratioModeSeg button').forEach(x => x.classList.toggle('active', x === b));
        pipelineView.renderStructure();
      };
    });

    const togglePlay = () => {
      if (!state.playing && state.playhead >= state.totalSpan - 1e-4) {
        state.playhead = 0;
      }
      state.playing = !state.playing;
      updatePlayButtons();
    };
    document.getElementById('playBtn').onclick = togglePlay;
    document.getElementById('homeBtn').onclick = () => { state.playhead = 0; pipelineView.renderFrame(); };
    document.getElementById('prevEvtBtn').onclick = () => stepEvent(-1);
    document.getElementById('nextEvtBtn').onclick = () => stepEvent(1);
    document.getElementById('speedSelect').onchange = (e) => { state.speed = Number(e.target.value); };

    document.getElementById('zoomInBtn').onclick = () => zoomAround(0.5, 0.72);
    document.getElementById('zoomOutBtn').onclick = () => zoomAround(0.5, 1.38);
    document.getElementById('fitBtn').onclick = () => { fitTightSpan(true); pipelineView.renderFrame(); };
    document.getElementById('zoomSlider').oninput = (e) => {
      const z = Math.pow(32, Number(e.target.value) / 1000);
      const newSpan = state.totalSpan / z;
      const mid = (state.viewStart + state.viewEnd) / 2;
      const ns = Math.max(0, Math.min(state.totalSpan - newSpan, mid - newSpan / 2));
      state.viewStart = ns; state.viewEnd = ns + newSpan;
      pipelineView.renderFrame();
    };
    document.getElementById('pipeRangeModeBtn').onclick = (e) => {
      state.rangeSelectMode = !state.rangeSelectMode;
      e.target.classList.toggle('active', state.rangeSelectMode);
      store.toast(state.rangeSelectMode ? '在泳道上拖拽框选区间，松手后重算统计' : '已退出框选模式');
    };

    document.getElementById('openMapperBtn').onclick = () => mapperModal.open();
    document.getElementById('importBtn').onclick = () => document.getElementById('importInput').click();
    document.getElementById('importInput').onchange = (e) => {
      const f = e.target.files?.[0];
      if (f) store.importRawFile(f, () => { fitTightSpan(false); pipelineView.renderStructure(); });
      e.target.value = '';
    };

    window.addEventListener('keydown', (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (document.getElementById('mapperDialog')?.open) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); stepEvent(1); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); stepEvent(-1); }
    });
    window.addEventListener('resize', () => pipelineView.renderStructure());
  }

  // Zero-jitter 60fps Canvas-only animation loop (calm default pace: ~32s full sweep at 1x)
  let lastTs = performance.now();
  function tick(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    state.animPhase += dt * 0.75;
    if (state.playing) {
      const span = Math.max(1, state.totalSpan);
      state.playhead += dt * (span / 32) * state.speed;
      if (state.playhead >= state.totalSpan) {
        state.playhead = state.totalSpan;
        state.playing = false;
        updatePlayButtons();
      }
    }
    pipelineView.renderFrame();
    requestAnimationFrame(tick);
  }

  const preserved = store.applyIncomingContext();
  store.populateSelectors();
  store.resetSpanForSelection(preserved);
  fitTightSpan(preserved);
  bindEvents();
  pipelineView.renderStructure();
  drawer.render();
  store.loadPr3MatmulData(() => drawer.render());
  requestAnimationFrame(tick);
})();
