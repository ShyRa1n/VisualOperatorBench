(function (root, factory) {
  root.WorkbenchStore = factory(root.PipelineIR, root.AscendCMapper);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (PipelineIR, AscendCMapper) {
  'use strict';

  const HANDOFF_KEY = 'vob_wb_handoff_v2';

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * Shared multi-page Workbench Store.
   * Powers standalone `pipeline-workbench.html` and `core-workbench.html`
   * with unified dataset registry, PR #3 MatMulV3 real data, cross-page handoff,
   * and incoming drill-down context from `index.html`.
   */
  function createStore(options) {
    const opts = options || {};
    const RAW = window.NPU_WORKBENCH_DATA || { datasets: {}, onboardRows: [] };
    const DATASETS = {};

    // 1. Upgrade built-in example datasets into Unified 14-Lane Pipeline IR
    for (const [id, rawDs] of Object.entries(RAW.datasets || {})) {
      const upgraded = AscendCMapper.upgradeLegacyDataset(rawDs);
      if (upgraded && !/示例/.test(upgraded.shortName || '')) {
        upgraded.shortName = `[示例流水] ${upgraded.shortName || upgraded.name}`;
      }
      DATASETS[id] = upgraded;
    }

    // 2. Built-in PR #3 MatMulV3 Measured Datasets (exact PR #3 isolated segment measurements)
    const pr3Prefill = AscendCMapper.synthesizeFromOperatorCase({
      id: 'matmul_v3_pr3_s77768',
      op: 'MatMulV3',
      caseId: 'A5:P_00418:180 (s77768)',
      shape: 'M=3930, K=5120, N=5120',
      dtype: 'BF16',
      nativeUs: 577.785,
      measuredUs: 577.938,
      baseLabel: 'Native 实测 (PR #3)',
      baseShort: 'Native',
      candLabel: '10.01 实测 (PR #3)',
      candShort: '10.01',
      blockNum: 28,
      kernel: 'MatMulV3_ND_ND_ND_ND_BF16_BF16_BF16_BF16_high_performance_4162_mix_aic',
      name: '[PR #3 实测耗时 · IR 示例流水] MatMulV3 3930×5120×5120',
      shortName: '[PR #3 实测] MatMulV3 · 3930×5120×5120',
      hardwareNote: 'Ascend 950DT · PR #3 实测片段 (A5:P_00418:180) · 流水为 IR 推演示例',
      pmu: { aic_mac: 0.79, aic_mte2: 0.62, aic_mte1: 0.48, aic_fixpipe: 0.22, blk: 28, aic_l2_r_pct: 66.4 }
    });
    DATASETS[pr3Prefill.id] = pr3Prefill;

    const pr3Decode = AscendCMapper.synthesizeFromOperatorCase({
      id: 'matmul_v3_pr3_s01222',
      op: 'MatMulV3',
      caseId: 'A5:D_00228:110 (s01222)',
      shape: 'M=8, K=5120, N=32',
      dtype: 'BF16',
      nativeUs: 5.619,
      measuredUs: 5.532,
      baseLabel: 'Native 实测 (PR #3)',
      baseShort: 'Native',
      candLabel: '10.01 实测 (+1.55%)',
      candShort: '10.01',
      blockNum: 28,
      kernel: 'MatMulV3_ND_ND_ND_ND_BF16_BF16_BF16_BF16_high_performance_4162_mix_aic',
      name: '[PR #3 实测耗时 · IR 示例流水] MatMulV3 Decode 8×5120×32',
      shortName: '[PR #3 实测] MatMulV3 Decode · 8×5120×32',
      hardwareNote: 'Ascend 950DT · PR #3 实测片段 (A5:D_00228:110) · 流水为 IR 推演示例',
      pmu: { aic_mac: 0.24, aic_mte2: 0.76, aic_mte1: 0.34, aic_fixpipe: 0.18, blk: 28, aic_l2_r_pct: 58.2 }
    });
    DATASETS[pr3Decode.id] = pr3Decode;

    const state = {
      pageKind: opts.pageKind || 'pipeline', // 'pipeline' | 'core'
      opId: 'sparse_mla_125',
      verA: 'main',
      verB: 'AG',
      coreCount: 32,
      timeUnit: 'us',
      ratioMode: 'util',
      pipeActiveVer: 'B',
      pipeCompareMode: false,
      selectedCore: 0,
      focusedLane: -1,
      rangeSelectMode: false,
      rangeSelection: null,
      coreVer: 'B',
      coreViewMode: 'full',
      coreLayers: { gm_io: true, intra_compute: true, cross_core_fusion: true, scalar_sync: true },
      coreFilterLine: 0,
      playhead: 12.0,
      playing: false,
      speed: opts.pageKind === 'core' ? 0.25 : 1,
      totalSpan: 66,
      viewStart: 0,
      viewEnd: 66,
      selectedEvent: null,
      animPhase: 0,
      onboardRows: (RAW.onboardRows || []).slice(),
      pr3Stats: null,
      contextInfo: null,
      returnHash: ''
    };

    const getDS = () => DATASETS[state.opId] || Object.values(DATASETS)[0];
    const getVerA = () => getDS().versions[state.verA] || Object.values(getDS().versions)[0];
    const getVerB = () => getDS().versions[state.verB] || Object.values(getDS().versions)[0];

    function fmtTime(us, decimals = 2) {
      const f = getVerB().freqGhz || PipelineIR.DEFAULT_FREQ_GHZ;
      if (state.timeUnit === 'cycle') return Math.round(us * f * 1000).toLocaleString('en-US') + ' cyc';
      return us.toFixed(decimals) + ' μs';
    }

    function fmtTick(us, stepUs) {
      const f = getVerB().freqGhz || PipelineIR.DEFAULT_FREQ_GHZ;
      if (state.timeUnit === 'cycle') return Math.round(us * f * 1000).toLocaleString('en-US');
      if (stepUs < 0.2) return us.toFixed(2);
      if (stepUs < 1) return us.toFixed(1);
      return String(+us.toFixed(1));
    }

    function toast(msg) {
      const el = document.getElementById('toast');
      if (!el) return;
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(toast._t);
      toast._t = setTimeout(() => el.classList.remove('show'), 2200);
    }

    function showTooltip(clientX, clientY, html) {
      const el = document.getElementById('tooltip');
      if (!el) return;
      el.innerHTML = html;
      el.classList.add('show');
      const pad = 14;
      const x = Math.min(window.innerWidth - el.offsetWidth - pad, clientX + 14);
      const y = Math.min(window.innerHeight - el.offsetHeight - pad, clientY + 14);
      el.style.left = Math.max(8, x) + 'px';
      el.style.top = Math.max(8, y) + 'px';
    }

    function hideTooltip() {
      document.getElementById('tooltip')?.classList.remove('show');
    }

    function resetSpanForSelection(preservePlayhead) {
      const va = getVerA();
      const vb = getVerB();
      const maxA = va.events.reduce((m, e) => Math.max(m, e.startUs + e.durUs), va.traceSpanUs || va.formalUs);
      const maxB = vb.events.reduce((m, e) => Math.max(m, e.startUs + e.durUs), vb.traceSpanUs || vb.formalUs);
      const mx = Math.max(maxA, maxB, 1);
      state.totalSpan = mx * 1.04;
      state.viewStart = 0;
      state.viewEnd = state.totalSpan;
      state.rangeSelection = null;
      state.focusedLane = -1;
      state.coreFilterLine = 0;

      const anB = PipelineIR.analyzeVersion(vb, { coreCount: state.coreCount });
      state.selectedCore = Math.max(0, anB.cores.criticalCoreId);

      if (!preservePlayhead || state.playhead < 0 || state.playhead > state.totalSpan) {
        const targetEv = vb.events.find(e => e.pipe === 'CUBE' || e.pipe === 'FIXP_UB' || e.pipe === 'VECTOR') || vb.events[0];
        state.playhead = targetEv ? targetEv.startUs + targetEv.durUs * 0.4 : state.totalSpan * 0.25;
        state.selectedEvent = targetEv ? { track: 'B', ev: targetEv } : null;
      }
    }

    /**
     * Save current dataset + playhead + version state before navigating
     * between `pipeline-workbench.html` and `core-workbench.html`.
     */
    function saveCrossPageHandoff() {
      try {
        const ds = getDS();
        const isBuiltin = Boolean(RAW.datasets?.[ds.id] || ds.id === pr3Prefill.id || ds.id === pr3Decode.id);
        const payload = {
          ts: Date.now(),
          opId: state.opId,
          verA: state.verA,
          verB: state.verB,
          coreVer: state.coreVer,
          pipeActiveVer: state.pipeActiveVer,
          coreCount: state.coreCount,
          timeUnit: state.timeUnit,
          playhead: state.playhead,
          selectedCore: state.selectedCore,
          returnHash: state.returnHash,
          contextInfo: state.contextInfo,
          customDataset: isBuiltin ? null : ds
        };
        sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(payload));
      } catch (_) {}
    }

    function navigateToPeer(targetPage) {
      saveCrossPageHandoff();
      const params = new URLSearchParams();
      params.set('handoff', '1');
      params.set('dataset', state.opId);
      params.set('t', state.playhead.toFixed(4));
      if (state.returnHash) params.set('from', state.returnHash);
      location.href = `${targetPage}?${params.toString()}`;
    }

    /**
     * Restore either cross-page handoff (Pipeline <-> Core) or Operator Detail drill-down.
     */
    function applyIncomingContext() {
      const params = new URLSearchParams(location.search);
      const returnHash = params.get('from');
      if (returnHash) {
        state.returnHash = returnHash;
        const backBtn = document.getElementById('backToOpDetail');
        if (backBtn) backBtn.href = 'index.html' + (returnHash.startsWith('#') ? returnHash : '#' + returnHash);
      }

      // Case 1: Handoff from peer workbench page (Pipeline <-> Core)
      if (params.get('handoff') === '1') {
        try {
          const raw = sessionStorage.getItem(HANDOFF_KEY);
          if (raw) {
            const h = JSON.parse(raw);
            if (h.customDataset && h.customDataset.id) {
              DATASETS[h.customDataset.id] = h.customDataset;
            }
            if (h.opId && DATASETS[h.opId]) state.opId = h.opId;
            if (h.verA && getDS().versions[h.verA]) state.verA = h.verA;
            if (h.verB && getDS().versions[h.verB]) state.verB = h.verB;
            if (h.coreVer) state.coreVer = h.coreVer;
            if (h.pipeActiveVer) state.pipeActiveVer = h.pipeActiveVer;
            if (h.coreCount) state.coreCount = h.coreCount;
            if (h.timeUnit) state.timeUnit = h.timeUnit;
            if (Number.isFinite(h.playhead)) state.playhead = h.playhead;
            if (h.returnHash) {
              state.returnHash = h.returnHash;
              const backBtn = document.getElementById('backToOpDetail');
              if (backBtn) backBtn.href = 'index.html' + (h.returnHash.startsWith('#') ? h.returnHash : '#' + h.returnHash);
            }
            if (h.contextInfo) {
              state.contextInfo = h.contextInfo;
              renderContextBanner(h.contextInfo);
            }
            return true; // preserved playhead
          }
        } catch (_) {}
      }

      // Case 2: Incoming drill-down from `index.html` Operator Detail page
      const opParam = params.get('op');
      const caseParam = params.get('case');
      const pmuKey = params.get('pmuKey');
      let pmuPayload = null;
      if (pmuKey) {
        try {
          const raw = sessionStorage.getItem(pmuKey);
          if (raw) pmuPayload = JSON.parse(raw);
        } catch (_) {}
      }

      if (opParam || caseParam || pmuPayload) {
        const opName = pmuPayload?.op || opParam || 'Operator';
        const caseId = pmuPayload?.caseId || caseParam || '';
        const shape = pmuPayload?.shape || params.get('shape') || '';
        const dtype = pmuPayload?.dtype || params.get('dtype') || 'BF16';
        const measuredUs = Number(pmuPayload?.measuredUs || params.get('us') || 0);
        const kernel = pmuPayload?.kernel || params.get('kernel') || '';
        const model = pmuPayload?.model || params.get('model') || '';

        state.contextInfo = { opName, caseId, shape, dtype, measuredUs, kernel, model };
        renderContextBanner(state.contextInfo);

        if (/sparse.*mla/i.test(opName + ' ' + kernel) && !pmuPayload?.pmu) {
          state.opId = 'sparse_mla_125';
          state.verA = 'main';
          state.verB = 'AG';
        } else {
          const synth = AscendCMapper.synthesizeFromOperatorCase({
            id: 'drill_' + (caseId || opName).replace(/[^a-zA-Z0-9_]/g, '_'),
            op: opName,
            caseId,
            shape,
            dtype,
            measuredUs: measuredUs > 0 ? measuredUs : 18.5,
            nativeUs: measuredUs > 0 ? measuredUs * 1.14 : 21.0,
            kernel,
            pmu: pmuPayload?.pmu || {},
            blockNum: pmuPayload?.pmu?.blk || 28,
            name: `[算子下钻 · PMU推演] ${opName} · ${caseId || shape || '实测'}`,
            shortName: `[算子下钻] ${opName} · ${caseId || '实测'}`,
            hardwareNote: `Ascend 950DT · 算子详情下钻 (${opName}${caseId ? ' · ' + caseId : ''}) · 可导入真实 Trace 替换`
          });
          DATASETS[synth.id] = synth;
          state.opId = synth.id;
          state.verA = synth.defaultBase;
          state.verB = synth.defaultCand;
        }
      } else if (params.get('dataset') && DATASETS[params.get('dataset')]) {
        state.opId = params.get('dataset');
        const vKeys = Object.keys(getDS().versions);
        state.verA = getDS().defaultBase || vKeys[0];
        state.verB = getDS().defaultCand || vKeys[vKeys.length - 1];
      }
      return false;
    }

    function renderContextBanner(info) {
      const banner = document.getElementById('caseContextBanner');
      if (!banner || !info) return;
      banner.hidden = false;
      const tEl = document.getElementById('ctxTitle');
      const mEl = document.getElementById('ctxMeta');
      if (tEl) tEl.textContent = `${info.opName}${info.caseId ? ' · ' + info.caseId : ''}${info.model ? ' (' + info.model + ')' : ''}`;
      if (mEl) mEl.textContent = [info.shape, info.dtype, info.measuredUs > 0 ? info.measuredUs.toFixed(3) + ' μs' : '', info.kernel].filter(Boolean).join(' · ');
    }

    function populateSelectors() {
      const opSel = document.getElementById('opSelect');
      if (opSel) {
        opSel.innerHTML = '';
        for (const ds of Object.values(DATASETS)) {
          const o = document.createElement('option');
          o.value = ds.id;
          o.textContent = ds.shortName || ds.name;
          o.selected = ds.id === state.opId;
          opSel.appendChild(o);
        }
      }
      const ds = getDS();
      const hwSub = document.getElementById('hwSubtitle');
      if (hwSub) hwSub.textContent = ds.hardwareNote || 'Ascend 950DT · 1 AIC + 2 AIV';

      const fillVer = (sel, selected) => {
        if (!sel) return;
        sel.innerHTML = '';
        for (const v of Object.values(ds.versions)) {
          const o = document.createElement('option');
          o.value = v.id;
          o.textContent = `${v.shortLabel} · ${v.formalUs.toFixed(2)} μs`;
          o.selected = v.id === selected;
          sel.appendChild(o);
        }
      };
      fillVer(document.getElementById('verASelect'), state.verA);
      fillVer(document.getElementById('verBSelect'), state.verB);
      const coreSel = document.getElementById('coreSelect');
      if (coreSel) coreSel.value = String(state.coreCount);
      const unitSel = document.getElementById('unitSelect');
      if (unitSel) unitSel.value = state.timeUnit;
    }

    function registerDataset(ds, activate, onUpdated) {
      DATASETS[ds.id] = ds;
      if (activate) {
        state.opId = ds.id;
        const vKeys = Object.keys(ds.versions);
        state.verA = ds.defaultBase || vKeys[0];
        state.verB = ds.defaultCand || vKeys[vKeys.length - 1];
        populateSelectors();
        resetSpanForSelection(false);
        if (onUpdated) onUpdated();
      } else {
        populateSelectors();
      }
    }

    function importRawFile(file, onLoaded) {
      if (!file) return;
      const r = new FileReader();
      r.onload = () => {
        try {
          const text = String(r.result || '').trim();
          let ds = null;
          if (text.startsWith('{')) {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed.traceEvents)) {
              ds = AscendCMapper.translateMsopprof(parsed, { operator: file.name.replace(/\.json$/i, '') });
            } else if (parsed.schema_version || parsed.versions || Array.isArray(parsed.events)) {
              ds = PipelineIR.normalizeIR(Object.assign({ name: `[IR] ${file.name}`, shortName: `[IR] ${file.name}` }, parsed));
            }
          }
          if (!ds) {
            ds = AscendCMapper.translate({
              code: '',
              fileName: 'no_source_attached.ir',
              language: 'ascendc',
              instructions: text,
              format: 'auto',
              meta: { id: 'import_' + Date.now(), name: `[导入] ${file.name}`, shortName: `[导入] ${file.name}`, operator: file.name }
            });
          }
          registerDataset(ds, true, onLoaded);
          toast(`已通过统一 Pipeline IR 载入 ${file.name}`);
        } catch (err) {
          toast('导入失败: ' + err.message);
        }
      };
      r.readAsText(file);
    }

    async function loadPr3MatmulData(onLoaded) {
      if (location.protocol === 'file:') return;
      try {
        const resp = await fetch('data/matmul-rsi-summary.json', { cache: 'no-cache' });
        if (!resp.ok) return;
        const data = await resp.json();
        state.pr3Stats = data.stats;
        const rows = [];

        for (const m of (data.mappings || [])) {
          if (m.mapping_status !== 'exact' || !m.operator) continue;
          const s = m.shape;
          rows.push({
            source: 'rsi-matmul',
            sourceLabel: 'PR #3 实测片段',
            model: 'MatMulV3',
            operator: m.source_scene || 'MatMulV3',
            version: `10.01 (${m.source_phase})`,
            shape: `M=${s.M}, K=${s.K}, N=${s.N} · ${m.local_shape_id}`,
            dtype: s.dtype,
            measuredUs: m.operator.current_us,
            theoreticalUs: m.operator.native_us,
            gainPct: m.operator.gain_pct,
            achievementPct: null,
            mfuPct: null,
            mbuPct: null,
            blockNum: 28,
            kernel: `${m.kernel} · ${m.source_record_id} (E2E=${m.source_point_us.toFixed(2)}μs)`,
            sourceRecordId: m.source_record_id,
            localShapeId: m.local_shape_id
          });
        }

        for (const sc of (data.linear_scene_summary || [])) {
          rows.push({
            source: 'rsi-matmul',
            sourceLabel: 'PR #3 场景映射',
            model: 'MatMulV3',
            operator: sc.scene,
            version: sc.phases.join(' / '),
            shape: `${sc.records} A5 records · ${sc.local_shapes} shapes`,
            dtype: 'BF16',
            measuredUs: null, theoreticalUs: null, achievementPct: null,
            mfuPct: null, mbuPct: null, blockNum: null,
            kernel: `Provenance · exact=${data.stats.exact}, ambiguous=${data.stats.ambiguous}`
          });
        }

        for (const rd of (data.optimization_rounds || [])) {
          rows.push({
            source: 'rsi-matmul',
            sourceLabel: 'PR #3 优化轮次',
            model: 'MatMulV3 RSI',
            operator: rd.layer,
            version: `R${rd.round} · ${rd.version}`,
            shape: rd.mechanism,
            dtype: rd.decision,
            measuredUs: null, theoreticalUs: null, achievementPct: null,
            mfuPct: null, mbuPct: null, blockNum: 28,
            kernel: `decision=${rd.decision} · layer=${rd.layer}`
          });
        }

        state.onboardRows = state.onboardRows.filter(r => r.source !== 'rsi-matmul').concat(rows);
        const badge = document.getElementById('rsiBadge');
        if (badge) {
          badge.className = 'pill good';
          badge.textContent = `PR #3 MatMulV3 · ${data.stats.operator_measured} 实测 / ${data.stats.exact} exact`;
        }
        if (onLoaded) onLoaded();
      } catch (_) {}
    }

    return {
      DATASETS,
      state,
      escHtml,
      getDS,
      getVerA,
      getVerB,
      fmtTime,
      fmtTick,
      toast,
      showTooltip,
      hideTooltip,
      resetSpanForSelection,
      populateSelectors,
      registerDataset,
      importRawFile,
      applyIncomingContext,
      saveCrossPageHandoff,
      navigateToPeer,
      loadPr3MatmulData
    };
  }

  return { createStore };
});
