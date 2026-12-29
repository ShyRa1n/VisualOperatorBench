(() => {
  'use strict';

  const RAW = window.NPU_WORKBENCH_DATA || { datasets: {}, onboardRows: [] };
  const DATASETS = {};

  // 1. Upgrade legacy NPU_WORKBENCH_DATA datasets into Unified 14-Lane Pipeline IR
  for (const [id, rawDs] of Object.entries(RAW.datasets || {})) {
    const upgraded = AscendCMapper.upgradeLegacyDataset(rawDs);
    if (upgraded && !/示例/.test(upgraded.shortName || '')) {
      upgraded.shortName = `[示例流水] ${upgraded.shortName || upgraded.name}`;
    }
    DATASETS[id] = upgraded;
  }

  // 2. Built-in PR #3 MatMulV3 Measured Dataset (real PR #3 isolated segment timing + IR example pipeline)
  const pr3DefaultDataset = AscendCMapper.synthesizeFromOperatorCase({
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
  DATASETS[pr3DefaultDataset.id] = pr3DefaultDataset;

  const pr3DecodeDataset = AscendCMapper.synthesizeFromOperatorCase({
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
  DATASETS[pr3DecodeDataset.id] = pr3DecodeDataset;

  let ONBOARD_ROWS = (RAW.onboardRows || []).slice();

  // -------------------------------------------------------------------------
  // Shared Workbench State
  // -------------------------------------------------------------------------
  const state = {
    activeTab: 'pipeline', // 'pipeline' | 'core'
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
    rangeSelection: null, // [startUs, endUs] or null
    coreVer: 'B',
    coreViewMode: 'full', // 'full' | 'aic' | 'aiv'
    coreLayers: { gm_io: true, intra_compute: true, cross_core_fusion: true, scalar_sync: true },
    coreFilterLine: 0,
    playhead: 12.0,
    playing: false,
    speed: 1,
    totalSpan: 66,
    viewStart: 0,
    viewEnd: 66,
    selectedEvent: null, // { track: 'A'|'B', ev }
    drawerOpen: false,
    drawerTab: 'all',
    drawerSearch: '',
    drawerSort: { col: 'measuredUs', dir: 1 },
    animPhase: 0
  };

  const getDS = () => DATASETS[state.opId] || Object.values(DATASETS)[0];
  const getVerA = () => getDS().versions[state.verA] || Object.values(getDS().versions)[0];
  const getVerB = () => getDS().versions[state.verB] || Object.values(getDS().versions)[0];

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmtTime(us, decimals = 2) {
    const f = getVerB().freqGhz || PipelineIR.DEFAULT_FREQ_GHZ;
    if (state.timeUnit === 'cycle') {
      return Math.round(us * f * 1000).toLocaleString('en-US') + ' cyc';
    }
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

  // -------------------------------------------------------------------------
  // Dataset Registration & Selectors
  // -------------------------------------------------------------------------
  function populateSelectors() {
    const opSel = document.getElementById('opSelect');
    opSel.innerHTML = '';
    for (const ds of Object.values(DATASETS)) {
      const o = document.createElement('option');
      o.value = ds.id;
      o.textContent = ds.shortName || ds.name;
      o.selected = ds.id === state.opId;
      opSel.appendChild(o);
    }

    const ds = getDS();
    document.getElementById('hwSubtitle').textContent = ds.hardwareNote || 'Ascend 950DT · 1 AIC + 2 AIV';

    const fillVer = (sel, selected) => {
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
    document.getElementById('coreSelect').value = String(state.coreCount);
    document.getElementById('unitSelect').value = state.timeUnit;
  }

  function resetSpanForSelection() {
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

    // Pick critical slowest core by default
    const anB = PipelineIR.analyzeVersion(vb, { coreCount: state.coreCount });
    state.selectedCore = Math.max(0, anB.cores.criticalCoreId);

    // Choose an informative initial playhead where compute or fixpipe is active
    const targetEv = vb.events.find(e => e.pipe === 'CUBE' || e.pipe === 'FIXP_UB' || e.pipe === 'VECTOR') || vb.events[0];
    state.playhead = targetEv ? targetEv.startUs + targetEv.durUs * 0.4 : state.totalSpan * 0.25;
    state.selectedEvent = targetEv ? { track: 'B', ev: targetEv } : null;
  }

  function registerDataset(ds, activate) {
    DATASETS[ds.id] = ds;
    if (activate) {
      state.opId = ds.id;
      const vKeys = Object.keys(ds.versions);
      state.verA = ds.defaultBase || vKeys[0];
      state.verB = ds.defaultCand || vKeys[vKeys.length - 1];
      populateSelectors();
      resetSpanForSelection();
      coreView.invalidateCode();
      renderAll();
    } else {
      populateSelectors();
    }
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
    renderAll();
  }

  function syncZoomSlider() {
    const slider = document.getElementById('zoomSlider');
    if (!slider) return;
    const z = state.totalSpan / Math.max(0.001, state.viewEnd - state.viewStart);
    const val = Math.round((Math.log(Math.max(1, z)) / Math.log(32)) * 1000);
    slider.value = String(Math.max(0, Math.min(1000, val)));
  }

  function switchTab(tab) {
    state.activeTab = tab === 'core' ? 'core' : 'pipeline';
    document.getElementById('viewPipeline').hidden = state.activeTab !== 'pipeline';
    document.getElementById('viewCore').hidden = state.activeTab !== 'core';
    document.querySelectorAll('#viewTabs button').forEach(b => {
      const active = b.dataset.view === state.activeTab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    requestAnimationFrame(renderAll);
  }

  function stepEvent(dir) {
    const ver = state.activeTab === 'core'
      ? (state.coreVer === 'A' ? getVerA() : getVerB())
      : (state.pipeActiveVer === 'A' ? getVerA() : getVerB());
    const evs = ver.events;
    if (!evs.length) return;
    let idx = evs.findIndex(e => e.startUs > state.playhead + 1e-4);
    if (dir > 0) {
      if (idx < 0) idx = 0;
    } else {
      idx = (idx < 0 ? evs.length - 1 : Math.max(0, idx - 2));
    }
    const target = evs[idx];
    state.playhead = target.startUs + target.durUs * 0.25;
    state.selectedEvent = { track: state.activeTab === 'core' ? state.coreVer : state.pipeActiveVer, ev: target };
    renderAll();
  }

  function jumpToNextStall() {
    const ver = state.coreVer === 'A' ? getVerA() : getVerB();
    const stalls = ver.events.filter(e => e.stallCycles > 0);
    if (!stalls.length) {
      toast('当前流水未检测到显式同步阻塞事件');
      return;
    }
    const next = stalls.find(e => e.startUs > state.playhead + 1e-3) || stalls[0];
    state.playhead = next.startUs + next.durUs * 0.15;
    state.selectedEvent = { track: state.coreVer, ev: next };
    toast(`已跳转至阻塞点: ${next.subcore}·${next.opcode} (${next.stallCycles} cyc)`);
    renderAll();
  }

  function renderAll() {
    if (state.activeTab === 'pipeline') pipelineView.render();
    else coreView.render();
    const playLabel = state.playing ? '⏸ 暂停' : '▶ 播放';
    const b1 = document.getElementById('playBtn');
    const b2 = document.getElementById('corePlayBtn');
    if (b1) b1.textContent = playLabel;
    if (b2) b2.textContent = playLabel;
  }

  const host = {
    state,
    getDS,
    getVerA,
    getVerB,
    fmtTime,
    fmtTick,
    toast,
    showTooltip,
    hideTooltip,
    zoomAround,
    switchTab,
    registerDataset,
    renderAll
  };

  const pipelineView = PipelineView.create(host);
  const coreView = CoreView.create(host);
  const mapperModal = MapperModal.create(host);

  // -------------------------------------------------------------------------
  // Operator Detail -> Hardware Workbench Drill-Down Handler (URL + sessionStorage)
  // -------------------------------------------------------------------------
  function handleIncomingDrilldown() {
    const params = new URLSearchParams(location.search);
    const viewParam = params.get('view');
    const opParam = params.get('op');
    const caseParam = params.get('case');
    const shapeParam = params.get('shape');
    const dtypeParam = params.get('dtype');
    const usParam = params.get('us');
    const kernelParam = params.get('kernel');
    const modelParam = params.get('model');
    const returnHash = params.get('from');

    if (returnHash) {
      const backBtn = document.getElementById('backToOpDetail');
      if (backBtn) backBtn.href = 'index.html' + (returnHash.startsWith('#') ? returnHash : '#' + returnHash);
    }

    // Read optional rich PMU payload staged in sessionStorage by Operator Detail page
    let pmuPayload = null;
    const pmuKey = params.get('pmuKey');
    if (pmuKey) {
      try {
        const raw = sessionStorage.getItem(pmuKey);
        if (raw) pmuPayload = JSON.parse(raw);
      } catch (_) {}
    }

    if (opParam || caseParam || pmuPayload) {
      const opName = pmuPayload?.op || opParam || 'Operator';
      const caseId = pmuPayload?.caseId || caseParam || '';
      const shape = pmuPayload?.shape || shapeParam || '';
      const dtype = pmuPayload?.dtype || dtypeParam || 'BF16';
      const measuredUs = Number(pmuPayload?.measuredUs || usParam || 0);
      const kernel = pmuPayload?.kernel || kernelParam || '';
      const model = pmuPayload?.model || modelParam || '';

      // Show context banner
      const banner = document.getElementById('caseContextBanner');
      if (banner) {
        banner.hidden = false;
        document.getElementById('ctxTitle').textContent =
          `${opName}${caseId ? ' · ' + caseId : ''}${model ? ' (' + model + ')' : ''}`;
        document.getElementById('ctxMeta').textContent =
          [shape, dtype, measuredUs > 0 ? measuredUs.toFixed(3) + ' μs' : '', kernel].filter(Boolean).join(' · ');
      }

      // If it matches SparseFlashMla directly, select real trace; otherwise synthesize via Ascend C Mapping Layer!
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
          name: `${opName} · ${caseId || shape || '算子下钻'} (Ascend C 硬件工作台)`,
          shortName: `${opName} · ${caseId || '下钻实例'}`,
          hardwareNote: `Ascend 950DT · 算子详情下钻 (${opName}${caseId ? ' · ' + caseId : ''})`
        });
        DATASETS[synth.id] = synth;
        state.opId = synth.id;
        state.verA = synth.defaultBase;
        state.verB = synth.defaultCand;
      }
    }

    if (viewParam === 'core') state.activeTab = 'core';
  }

  // -------------------------------------------------------------------------
  // Bottom Drawer: Onboard Data + PR #3 MatMulV3 Real Measured Data
  // -------------------------------------------------------------------------
  function renderOnboardTable() {
    const q = state.drawerSearch.trim().toLowerCase();
    let rows = ONBOARD_ROWS.filter(r => {
      if (state.drawerTab !== 'all' && r.source !== state.drawerTab) return false;
      if (!q) return true;
      return [r.model, r.version, r.shape, r.kernel, r.sourceLabel, r.operator, r.sourceRecordId, r.localShapeId]
        .join(' ').toLowerCase().includes(q);
    });

    const { col, dir } = state.drawerSort;
    rows.sort((a, b) => {
      const av = a[col], bv = b[col];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });

    const pr3Count = ONBOARD_ROWS.filter(r => r.source === 'rsi-matmul').length;
    document.getElementById('drawerKpis').innerHTML = `
      <span><b>${rows.length}</b>当前条数</span>
      <span><b>${pr3Count}</b>PR #3 MatMulV3</span>
      <span><b>${ONBOARD_ROWS.length}</b>汇总总条数</span>
    `;

    const tbody = document.getElementById('onboardTbody');
    tbody.innerHTML = rows.map((r, idx) => {
      const canInspect = r.measuredUs != null && r.measuredUs > 0;
      const gainStr = r.gainPct != null
        ? `<span style="color:${r.gainPct >= 0 ? '#16a34a' : '#dc2626'};font-weight:700">${r.gainPct >= 0 ? '+' : ''}${r.gainPct.toFixed(2)}%</span>`
        : (r.achievementPct != null ? `<span style="color:${r.achievementPct >= 70 ? '#16a34a' : '#d97706'};font-weight:700">${r.achievementPct.toFixed(1)}%</span>` : '—');
      return `
        <tr data-row-idx="${idx}">
          <td><span class="pill ${r.source === 'rsi-matmul' ? 'warn' : (r.source === 'real-minimax' ? 'good' : 'info')}">${escHtml(r.sourceLabel)}</span></td>
          <td><b>${escHtml(r.model)}</b>${r.operator ? ` <small style="color:var(--wb-muted)">${escHtml(r.operator)}</small>` : ''}</td>
          <td>${escHtml(r.version)}</td>
          <td class="mono">${escHtml(r.shape)}</td>
          <td>${escHtml(r.dtype)}</td>
          <td class="num"><b>${r.measuredUs == null ? '—' : r.measuredUs.toFixed(3)}</b></td>
          <td class="num">${r.theoreticalUs == null ? '—' : r.theoreticalUs.toFixed(3)}</td>
          <td class="num">${gainStr}</td>
          <td class="num">${r.mfuPct == null ? '—' : r.mfuPct.toFixed(1) + '%'}</td>
          <td class="num">${r.mbuPct == null ? '—' : r.mbuPct.toFixed(1) + '%'}</td>
          <td class="num">${r.blockNum == null ? '—' : r.blockNum}</td>
          <td class="mono" style="color:var(--wb-muted);max-width:240px;overflow:hidden;text-overflow:ellipsis" title="${escHtml(r.kernel)}">${escHtml(r.kernel)}</td>
          <td>${canInspect ? `<button class="btn-mini arch-jump-btn" data-inspect-row="${idx}">流水分析 ↗</button>` : '<span style="color:var(--wb-dim);font-size:11px">映射/轮次摘要</span>'}</td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-inspect-row]').forEach(btn => {
      btn.onclick = () => {
        const r = rows[Number(btn.dataset.inspectRow)];
        if (!r) return;
        const synth = AscendCMapper.synthesizeFromOperatorCase({
          id: 'drawer_' + (r.localShapeId || r.model || 'row').replace(/[^a-zA-Z0-9_]/g, '_') + '_' + Math.round(r.measuredUs * 100),
          op: r.model || r.operator || 'MatMulV3',
          caseId: r.sourceRecordId || r.localShapeId || r.version,
          shape: r.shape,
          dtype: r.dtype,
          measuredUs: r.measuredUs,
          nativeUs: r.theoreticalUs || r.measuredUs * 1.05,
          kernel: r.kernel,
          blockNum: r.blockNum || 28,
          pmu: {
            aic_mac: r.aicMacRatio != null ? r.aicMacRatio : undefined,
            aic_mte2: r.aicMte2Ratio != null ? r.aicMte2Ratio : undefined,
            aic_mte1: r.aicMte1Ratio != null ? r.aicMte1Ratio : undefined,
            aic_fixpipe: r.aicFixpRatio != null ? r.aicFixpRatio : undefined,
            aiv_vec: r.aivVecRatio != null ? r.aivVecRatio : undefined,
            blk: r.blockNum || 28,
            aic_l2_r_pct: r.l2ReadHitPct || 62
          },
          name: `${r.model} · ${r.shape} (${r.sourceLabel})`,
          shortName: `${r.model} · ${r.localShapeId || r.version}`,
          hardwareNote: `Ascend 950DT · ${r.sourceLabel} · ${r.sourceRecordId || r.shape}`
        });
        registerDataset(synth, true);
        state.drawerOpen = false;
        document.getElementById('drawer').classList.remove('open');
        toast(`已加载实测用例流水: ${r.model} (${r.shape})`);
      };
    });
  }

  async function loadPr3MatmulData() {
    if (location.protocol === 'file:') return;
    try {
      const resp = await fetch('data/matmul-rsi-summary.json', { cache: 'no-cache' });
      if (!resp.ok) return;
      const data = await resp.json();
      const rows = [];

      // 1. Exact isolated MatMulV3 operator measurements (PR #3 real measurements!)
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
          theoreticalUs: m.operator.native_us, // Native baseline for isolated segment comparison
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

      // 2. Linear Scene Provenance Summaries
      for (const sc of (data.linear_scene_summary || [])) {
        rows.push({
          source: 'rsi-matmul',
          sourceLabel: 'PR #3 场景映射',
          model: 'MatMulV3',
          operator: sc.scene,
          version: sc.phases.join(' / '),
          shape: `${sc.records} A5 records · ${sc.local_shapes} shapes`,
          dtype: 'BF16',
          measuredUs: null,
          theoreticalUs: null,
          achievementPct: null,
          mfuPct: null,
          mbuPct: null,
          blockNum: null,
          kernel: `Provenance · exact=${data.stats.exact}, ambiguous=${data.stats.ambiguous}`
        });
      }

      // 3. Real 12 RSI Optimization Rounds (fixed from PR #3's optimization_rounds schema)
      for (const rd of (data.optimization_rounds || [])) {
        rows.push({
          source: 'rsi-matmul',
          sourceLabel: 'PR #3 优化轮次',
          model: 'MatMulV3 RSI',
          operator: rd.layer,
          version: `R${rd.round} · ${rd.version}`,
          shape: rd.mechanism,
          dtype: rd.decision,
          measuredUs: null,
          theoreticalUs: null,
          achievementPct: null,
          mfuPct: null,
          mbuPct: null,
          blockNum: 28,
          kernel: `decision=${rd.decision} · layer=${rd.layer}`
        });
      }

      ONBOARD_ROWS = ONBOARD_ROWS.filter(r => r.source !== 'rsi-matmul').concat(rows);
      const badge = document.getElementById('rsiBadge');
      if (badge) {
        badge.className = 'pill good';
        badge.textContent = `PR #3 MatMulV3 · ${data.stats.operator_measured} 实测 / ${data.stats.exact} exact`;
      }
      renderOnboardTable();
    } catch (_) {}
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------
  function bindEvents() {
    // View tabs (Pipeline vs Core)
    document.querySelectorAll('#viewTabs button').forEach(b => {
      b.onclick = () => switchTab(b.dataset.view);
    });

    // Selectors
    document.getElementById('opSelect').onchange = (e) => {
      state.opId = e.target.value;
      const ds = getDS();
      const vKeys = Object.keys(ds.versions);
      state.verA = ds.defaultBase || vKeys[0];
      state.verB = ds.defaultCand || vKeys[vKeys.length - 1];
      populateSelectors();
      resetSpanForSelection();
      coreView.invalidateCode();
      renderAll();
    };
    document.getElementById('verASelect').onchange = (e) => { state.verA = e.target.value; resetSpanForSelection(); coreView.invalidateCode(); renderAll(); };
    document.getElementById('verBSelect').onchange = (e) => { state.verB = e.target.value; resetSpanForSelection(); coreView.invalidateCode(); renderAll(); };
    document.getElementById('swapBtn').onclick = () => {
      const t = state.verA; state.verA = state.verB; state.verB = t;
      populateSelectors(); coreView.invalidateCode(); renderAll();
    };
    document.getElementById('coreSelect').onchange = (e) => { state.coreCount = Number(e.target.value); renderAll(); };
    document.getElementById('unitSelect').onchange = (e) => { state.timeUnit = e.target.value; renderAll(); };
    document.getElementById('resetBtn').onclick = () => { resetSpanForSelection(); syncZoomSlider(); renderAll(); toast('视图已重置'); };

    // Context Banner & Range Banner
    document.getElementById('ctxClearBtn').onclick = () => { document.getElementById('caseContextBanner').hidden = true; };
    document.getElementById('pipeClearRangeBtn').onclick = () => { state.rangeSelection = null; renderAll(); };

    // Pipeline Controls
    document.querySelectorAll('#pipeVerSeg button').forEach(b => {
      b.onclick = () => {
        state.pipeActiveVer = b.dataset.v;
        document.querySelectorAll('#pipeVerSeg button').forEach(x => x.classList.toggle('active', x === b));
        renderAll();
      };
    });
    document.querySelectorAll('#pipeCompareSeg button').forEach(b => {
      b.onclick = () => {
        state.pipeCompareMode = b.dataset.cmp === '1';
        document.querySelectorAll('#pipeCompareSeg button').forEach(x => x.classList.toggle('active', x === b));
        renderAll();
      };
    });
    document.querySelectorAll('#ratioModeSeg button').forEach(b => {
      b.onclick = () => {
        state.ratioMode = b.dataset.mode;
        document.querySelectorAll('#ratioModeSeg button').forEach(x => x.classList.toggle('active', x === b));
        renderAll();
      };
    });

    const togglePlay = () => { state.playing = !state.playing; renderAll(); };
    document.getElementById('playBtn').onclick = togglePlay;
    document.getElementById('corePlayBtn').onclick = togglePlay;
    document.getElementById('homeBtn').onclick = () => { state.playhead = 0; renderAll(); };
    document.getElementById('coreHomeBtn').onclick = () => { state.playhead = 0; renderAll(); };
    document.getElementById('prevEvtBtn').onclick = () => stepEvent(-1);
    document.getElementById('nextEvtBtn').onclick = () => stepEvent(1);
    document.getElementById('corePrevBtn').onclick = () => stepEvent(-1);
    document.getElementById('coreNextBtn').onclick = () => stepEvent(1);
    document.getElementById('speedSelect').onchange = (e) => { state.speed = Number(e.target.value); };
    document.getElementById('coreSpeedSelect').onchange = (e) => { state.speed = Number(e.target.value); };

    document.getElementById('coreStepBackBtn').onclick = () => {
      const f = getVerB().freqGhz || 1.65;
      state.playhead = Math.max(0, state.playhead - 50 / (f * 1000));
      renderAll();
    };
    document.getElementById('coreStepFwdBtn').onclick = () => {
      const f = getVerB().freqGhz || 1.65;
      state.playhead = Math.min(state.totalSpan, state.playhead + 50 / (f * 1000));
      renderAll();
    };
    document.getElementById('coreNextStallBtn').onclick = jumpToNextStall;

    document.getElementById('zoomInBtn').onclick = () => zoomAround(0.5, 0.72);
    document.getElementById('zoomOutBtn').onclick = () => zoomAround(0.5, 1.38);
    document.getElementById('fitBtn').onclick = () => {
      state.viewStart = 0; state.viewEnd = state.totalSpan; syncZoomSlider(); renderAll();
    };
    document.getElementById('zoomSlider').oninput = (e) => {
      const z = Math.pow(32, Number(e.target.value) / 1000);
      const newSpan = state.totalSpan / z;
      const mid = (state.viewStart + state.viewEnd) / 2;
      const ns = Math.max(0, Math.min(state.totalSpan - newSpan, mid - newSpan / 2));
      state.viewStart = ns; state.viewEnd = ns + newSpan;
      renderAll();
    };
    document.getElementById('pipeRangeModeBtn').onclick = (e) => {
      state.rangeSelectMode = !state.rangeSelectMode;
      e.target.classList.toggle('active', state.rangeSelectMode);
      toast(state.rangeSelectMode ? '在泳道上拖拽框选区间，松手后重算顶部指标' : '已退出框选模式');
    };

    document.getElementById('jumpToCoreFromSimple').onclick = () => switchTab('core');
    document.getElementById('inspectInCoreBtn').onclick = () => {
      if (state.selectedEvent) {
        state.playhead = state.selectedEvent.ev.startUs + state.selectedEvent.ev.durUs * 0.3;
        state.coreVer = state.selectedEvent.track;
      }
      switchTab('core');
    };

    // Core View Layer Toggles & Mode Controls
    document.querySelectorAll('#coreLayerToggles input[data-layer]').forEach(inp => {
      inp.onchange = () => {
        state.coreLayers[inp.dataset.layer] = inp.checked;
        inp.closest('.layer-chip')?.classList.toggle('active', inp.checked);
        renderAll();
      };
    });
    document.querySelectorAll('#coreModeSeg button').forEach(b => {
      b.onclick = () => {
        state.coreViewMode = b.dataset.mode;
        document.querySelectorAll('#coreModeSeg button').forEach(x => x.classList.toggle('active', x === b));
        renderAll();
      };
    });
    document.querySelectorAll('#coreVerSeg button').forEach(b => {
      b.onclick = () => {
        state.coreVer = b.dataset.v;
        document.querySelectorAll('#coreVerSeg button').forEach(x => x.classList.toggle('active', x === b));
        coreView.invalidateCode();
        renderAll();
      };
    });

    // Mapper Modal & Raw Trace Direct Import
    document.getElementById('openMapperBtn').onclick = () => mapperModal.open();
    document.getElementById('importBtn').onclick = () => document.getElementById('importInput').click();
    document.getElementById('importInput').onchange = (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => {
        try {
          const text = String(r.result || '').trim();
          let ds = null;
          if (text.startsWith('{')) {
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed.traceEvents)) {
              ds = AscendCMapper.translateMsopprof(parsed, { operator: f.name.replace(/\.json$/i, '') });
            } else if (parsed.schema_version || parsed.versions || Array.isArray(parsed.events)) {
              ds = PipelineIR.normalizeIR(Object.assign({ name: `IR 载入 · ${f.name}`, shortName: `[IR] ${f.name}` }, parsed));
            }
          }
          if (!ds) {
            ds = AscendCMapper.translate({
              code: '',
              fileName: 'no_source_attached.ir',
              language: 'ascendc',
              instructions: text,
              format: 'auto',
              meta: { id: 'import_' + Date.now(), name: `[导入] ${f.name}`, shortName: `[导入] ${f.name}`, operator: f.name }
            });
          }
          registerDataset(ds, true);
          toast(`已通过统一 Pipeline IR 载入 ${f.name}`);
        } catch (err) {
          toast('导入失败: ' + err.message);
        }
      };
      r.readAsText(f);
      e.target.value = '';
    };

    // Bottom Drawer
    document.getElementById('drawerHandle').onclick = () => {
      state.drawerOpen = !state.drawerOpen;
      document.getElementById('drawer').classList.toggle('open', state.drawerOpen);
    };
    document.querySelectorAll('#drawerTabSeg button').forEach(b => {
      b.onclick = () => {
        state.drawerTab = b.dataset.tab;
        document.querySelectorAll('#drawerTabSeg button').forEach(x => x.classList.toggle('active', x === b));
        renderOnboardTable();
      };
    });
    document.getElementById('drawerSearch').oninput = (e) => { state.drawerSearch = e.target.value; renderOnboardTable(); };
    document.querySelectorAll('#onboardTable thead th[data-col]').forEach(th => {
      th.onclick = () => {
        const col = th.dataset.col;
        state.drawerSort = state.drawerSort.col === col
          ? { col, dir: -state.drawerSort.dir }
          : { col, dir: 1 };
        renderOnboardTable();
      };
    });

    // Keyboard shortcuts (ignored inside inputs/dialogs)
    window.addEventListener('keydown', (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (document.getElementById('mapperDialog')?.open) return;
      if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); stepEvent(1); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); stepEvent(-1); }
    });

    window.addEventListener('resize', () => renderAll());
  }

  // Smooth 60fps animation loop for flowing packets & playhead advance
  let lastTs = performance.now();
  function tick(now) {
    const dt = Math.min(0.05, (now - lastTs) / 1000);
    lastTs = now;
    state.animPhase += dt * 1.4;
    if (state.playing) {
      const span = Math.max(1, state.totalSpan);
      state.playhead += dt * (span / 12) * state.speed;
      if (state.playhead > state.totalSpan) state.playhead = 0;
      renderAll();
    } else if (state.activeTab === 'core' || state.activeTab === 'pipeline') {
      // Gently animate active packet flow dots even while paused on an active cycle
      renderAll();
    }
    requestAnimationFrame(tick);
  }

  // Boot
  handleIncomingDrilldown();
  populateSelectors();
  resetSpanForSelection();
  bindEvents();
  switchTab(state.activeTab);
  renderOnboardTable();
  loadPr3MatmulData();
  requestAnimationFrame(tick);
})();
