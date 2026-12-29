(function (root, factory) {
  const arch = typeof module === 'object' && module.exports
    ? require('./arch-profiles.js')
    : root.ArchProfiles;
  const api = factory(arch);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PipelineIR = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles) {
  'use strict';

  const LANES = ArchProfiles.CANONICAL_LANES;
  const DEFAULT_FREQ_GHZ = 1.65;

  /**
   * Merge overlapping [start, end] intervals and return total active duration.
   */
  function unionDuration(intervals) {
    if (!intervals || !intervals.length) return 0;
    const sorted = intervals
      .filter(s => s[1] > s[0])
      .sort((a, b) => a[0] - b[0]);
    if (!sorted.length) return 0;
    let total = 0;
    let curStart = sorted[0][0];
    let curEnd = sorted[0][1];
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i][0] <= curEnd) {
        if (sorted[i][1] > curEnd) curEnd = sorted[i][1];
      } else {
        total += curEnd - curStart;
        curStart = sorted[i][0];
        curEnd = sorted[i][1];
      }
    }
    return total + (curEnd - curStart);
  }

  /**
   * Clip an event to an optional [winStart, winEnd] range.
   */
  function clipInterval(startUs, durUs, winStart, winEnd) {
    const eStart = startUs;
    const eEnd = startUs + Math.max(0, durUs);
    const s = winStart != null ? Math.max(eStart, winStart) : eStart;
    const e = winEnd != null ? Math.min(eEnd, winEnd) : eEnd;
    return e > s ? [s, e] : null;
  }

  /**
   * Normalize per-core cycle arrays from either explicit coreCycles or legacy coreLoads (%).
   */
  function buildCoreCycles(version, coreCount, freqGhz) {
    const f = freqGhz || DEFAULT_FREQ_GHZ;
    const explicit = coreCount === 28 ? version.coreCycles28 : version.coreCycles32;
    if (Array.isArray(explicit) && explicit.length) {
      return explicit.slice(0, coreCount).map(v => Math.max(0, Math.round(Number(v) || 0)));
    }
    const loads = coreCount === 28 ? version.coreLoads28 : version.coreLoads32;
    const baseSpanUs = version.traceSpanUs || version.formalUs || 20;
    const peakCycles = Math.round(baseSpanUs * f * 1000);
    if (Array.isArray(loads) && loads.length) {
      const maxLoad = Math.max(1, ...loads);
      return Array.from({ length: coreCount }, (_, i) => {
        const v = Number(loads[i]) || 0;
        if (v <= 0) return 0;
        return Math.round(peakCycles * (v / maxLoad));
      });
    }
    const active = Math.min(coreCount, version.activeCores || coreCount);
    return Array.from({ length: coreCount }, (_, i) => (i < active ? peakCycles : 0));
  }

  /**
   * Analyze a normalized IR version over full trace or a selected time window.
   * Produces the 4 Overview metrics required by the Pipeline View:
   *   1. Cycles & Load Balance
   *   2. C / V Load Ratio & Cross-Core Sync
   *   3. Component Breakdown (GM Transfer vs On-Chip Transfer vs Compute vs Control)
   *   4. Bound Classification (Compute-Bound vs Memory-Bound vs Sync-Bound) & Overlap Ratio
   */
  function analyzeVersion(version, opts) {
    const options = opts || {};
    const freqGhz = options.freqGhz || version.freqGhz || DEFAULT_FREQ_GHZ;
    const coreCount = options.coreCount || 32;
    const selectedCore = options.selectedCore != null ? options.selectedCore : -1;
    const winStart = options.winStart != null ? options.winStart : null;
    const winEnd = options.winEnd != null ? options.winEnd : null;

    const events = version.events || [];
    const byLane = Array.from({ length: LANES.length }, () => []);
    let maxEnd = 0;
    for (const ev of events) {
      const lid = ev.laneId;
      if (lid >= 0 && lid < LANES.length) byLane[lid].push(ev);
      const end = ev.startUs + ev.durUs;
      if (end > maxEnd) maxEnd = end;
    }

    const fullSpanUs = Math.max(0.001, maxEnd || version.traceSpanUs || version.formalUs || 1);
    const spanUs = (winStart != null && winEnd != null && winEnd > winStart)
      ? Math.max(0.001, winEnd - winStart)
      : fullSpanUs;

    // If a specific core is inspected, scale duration deterministically by that core's cycle ratio
    const coreCycles = buildCoreCycles(version, coreCount, freqGhz);
    const activeCoreVals = coreCycles.filter(c => c > 0);
    const maxCycles = activeCoreVals.length ? Math.max(...activeCoreVals) : Math.round(fullSpanUs * freqGhz * 1000);
    const minCycles = activeCoreVals.length ? Math.min(...activeCoreVals) : 0;
    const avgCycles = activeCoreVals.length
      ? Math.round(activeCoreVals.reduce((s, v) => s + v, 0) / activeCoreVals.length)
      : 0;
    const criticalCoreId = coreCycles.indexOf(maxCycles);
    const loadBalancePct = maxCycles > 0 ? (avgCycles / maxCycles) * 100 : 0;
    const tailLossPct = maxCycles > 0 ? ((maxCycles - avgCycles) / maxCycles) * 100 : 0;

    // Per-lane clipped intervals & active durations
    const laneIntervals = byLane.map(list => {
      const segs = [];
      for (const ev of list) {
        const clipped = clipInterval(ev.startUs, ev.durUs, winStart, winEnd);
        if (clipped) segs.push(clipped);
      }
      return segs;
    });
    const laneDurUs = laneIntervals.map(unionDuration);
    const laneUtilPct = laneDurUs.map(d => Math.min(100, (d / spanUs) * 100));
    const laneCycles = laneDurUs.map(d => Math.round(d * freqGhz * 1000));

    // Aggregate component durations (union over intervals so overlapping pipes are exact)
    const mte2Segs = [...laneIntervals[0], ...laneIntervals[6], ...laneIntervals[10]];
    const mte3Segs = [...laneIntervals[8], ...laneIntervals[12]];
    const fixpGmSegs = [...laneIntervals[3]];
    const gmAllSegs = [...mte2Segs, ...mte3Segs, ...fixpGmSegs];

    const mte1Segs = [...laneIntervals[1]];
    const fixpUbSegs = [...laneIntervals[4]];
    const onchipAllSegs = [...mte1Segs, ...fixpUbSegs];

    const cubeSegs = [...laneIntervals[2]];
    const vec1Segs = [...laneIntervals[7]];
    const vec2Segs = [...laneIntervals[11]];
    const vecAllSegs = [...vec1Segs, ...vec2Segs];
    const computeAllSegs = [...cubeSegs, ...vecAllSegs];

    const scalarSegs = [...laneIntervals[5], ...laneIntervals[9], ...laneIntervals[13]];

    // AIC vs AIV active union
    const aicActiveSegs = [
      ...laneIntervals[0], ...laneIntervals[1], ...laneIntervals[2],
      ...laneIntervals[3], ...laneIntervals[4]
    ];
    const aiv1ActiveSegs = [...laneIntervals[6], ...laneIntervals[7], ...laneIntervals[8]];
    const aiv2ActiveSegs = [...laneIntervals[10], ...laneIntervals[11], ...laneIntervals[12]];
    const aivCombinedSegs = [...aiv1ActiveSegs, ...aiv2ActiveSegs];

    const aicActiveUs = unionDuration(aicActiveSegs);
    const aiv1ActiveUs = unionDuration(aiv1ActiveSegs);
    const aiv2ActiveUs = unionDuration(aiv2ActiveSegs);
    const aivCombinedUs = unionDuration(aivCombinedSegs);

    const aicActivePct = Math.min(100, (aicActiveUs / spanUs) * 100);
    const aiv1ActivePct = Math.min(100, (aiv1ActiveUs / spanUs) * 100);
    const aiv2ActivePct = Math.min(100, (aiv2ActiveUs / spanUs) * 100);
    const aivCombinedPct = Math.min(100, (aivCombinedUs / spanUs) * 100);

    // Sync / Wait time from explicit stallCycles or idle gaps between AIC/AIV
    let explicitStallUs = 0;
    for (const ev of events) {
      if (ev.stallCycles > 0 && clipInterval(ev.startUs, ev.durUs, winStart, winEnd)) {
        explicitStallUs += ev.stallCycles / (freqGhz * 1000);
      }
    }
    const anyWorkUnionUs = unionDuration([...aicActiveSegs, ...aivCombinedSegs]);
    const idleGapUs = Math.max(0, spanUs - anyWorkUnionUs);
    const syncWaitUs = Math.min(spanUs, Math.max(explicitStallUs, idleGapUs * 0.65));
    const syncWaitPct = (syncWaitUs / spanUs) * 100;

    let cvDiagnosis = 'C / V 均衡协同';
    if (aicActivePct > 5 && aivCombinedPct <= 2) cvDiagnosis = '纯 Cube 计算型 (AIC 主导)';
    else if (aivCombinedPct > 5 && aicActivePct <= 2) cvDiagnosis = '纯 Vector 计算型 (AIV 主导)';
    else if (aicActivePct > aivCombinedPct * 1.35) cvDiagnosis = 'Cube 偏重 · AIV 存在等待空泡';
    else if (aivCombinedPct > aicActivePct * 1.35) cvDiagnosis = 'Vector 偏重 · AIC 存在拖尾等待';

    const cvSum = Math.max(0.001, aicActiveUs + aivCombinedUs);
    const cSharePct = (aicActiveUs / cvSum) * 100;
    const vSharePct = (aivCombinedUs / cvSum) * 100;

    // Component Breakdown helpers
    const mkComp = (label, us, color, scope) => ({
      label,
      scope,
      color,
      us,
      cycles: Math.round(us * freqGhz * 1000),
      pct: Math.min(100, (us / spanUs) * 100)
    });

    const mte2Us = unionDuration(mte2Segs);
    const mte3Us = unionDuration(mte3Segs);
    const fixpGmUs = unionDuration(fixpGmSegs);
    const gmTotalUs = unionDuration(gmAllSegs);

    const mte1Us = unionDuration(mte1Segs);
    const fixpUbUs = unionDuration(fixpUbSegs);
    const onchipTotalUs = unionDuration(onchipAllSegs);

    const cubeUs = unionDuration(cubeSegs);
    const vectorUs = unionDuration(vecAllSegs);
    const computeTotalUs = unionDuration(computeAllSegs);

    const scalarUs = unionDuration(scalarSegs);

    const components = {
      transferGm: {
        total: mkComp('GM 搬运合计', gmTotalUs, '#2563eb', 'gm'),
        items: [
          mkComp('MTE2 (GM→L1/UB)', mte2Us, '#2563eb', 'gm'),
          mkComp('MTE3 (UB→GM)', mte3Us, '#1d4ed8', 'gm'),
          mkComp('FixPipe → GM', fixpGmUs, '#e11d48', 'gm')
        ]
      },
      transferOnChip: {
        total: mkComp('片内搬运合计', onchipTotalUs, '#0891b2', 'onchip'),
        items: [
          mkComp('MTE1 (L1→L0)', mte1Us, '#0891b2', 'onchip'),
          mkComp('FixPipe → UB/L1', fixpUbUs, '#991b1b', 'onchip')
        ]
      },
      compute: {
        total: mkComp('计算合计', computeTotalUs, '#16a34a', 'compute'),
        items: [
          mkComp('Cube (AIC MMA)', cubeUs, '#16a34a', 'compute'),
          mkComp('Vector (AIV1/2)', vectorUs, '#4f46e5', 'compute')
        ]
      },
      control: {
        scalar: mkComp('Scalar 发射', scalarUs, '#64748b', 'control'),
        syncWait: mkComp('Sync / 空泡等待', syncWaitUs, '#d97706', 'control')
      }
    };

    // Bound Classification Engine (design doc §4.2.4)
    const pipeTotals = [
      { key: 'cube',    label: 'Cube 矩阵计算',   us: cubeUs,    kind: 'compute-cube' },
      { key: 'vector',  label: 'Vector 向量计算', us: vectorUs,  kind: 'compute-vector' },
      { key: 'mte2',    label: 'MTE2 (GM 搬入)',  us: mte2Us,    kind: 'memory-gm' },
      { key: 'mte3',    label: 'MTE3 (GM 写回)',  us: mte3Us,    kind: 'memory-gm' },
      { key: 'fixp_gm', label: 'FixPipe → GM',   us: fixpGmUs,  kind: 'memory-gm' },
      { key: 'mte1',    label: 'MTE1 (L1→L0)',    us: mte1Us,    kind: 'memory-onchip' },
      { key: 'fixp_ub', label: 'FixPipe → UB',    us: fixpUbUs,  kind: 'memory-onchip' }
    ];
    const maxPipe = pipeTotals.reduce((a, b) => (b.us > a.us ? b : a), pipeTotals[0]);
    const sumPipes = pipeTotals.reduce((s, p) => s + p.us, 0);
    const compPeakUs = Math.max(cubeUs, vectorUs);
    const gmPeakUs = Math.max(mte2Us, mte3Us, fixpGmUs);
    const onchipPeakUs = Math.max(mte1Us, fixpUbUs);
    const memPeakUs = Math.max(gmPeakUs, onchipPeakUs);
    const dominantUs = Math.max(compPeakUs, memPeakUs);
    const dominantPct = (dominantUs / spanUs) * 100;

    // Pipeline Overlap Ratio: 1 - (T_span - max(T_p)) / (sum(T_p) - max(T_p))
    let overlapRatioPct = 0;
    if (sumPipes > maxPipe.us + 1e-6) {
      const raw = 1 - Math.max(0, spanUs - maxPipe.us) / (sumPipes - maxPipe.us);
      overlapRatioPct = Math.max(0, Math.min(100, raw * 100));
    }

    let boundType, boundCategory, boundLabel, advice;
    if (dominantPct < 38 && (scalarUs / spanUs > 0.35 || syncWaitPct > 35)) {
      boundType = 'sync-scalar';
      boundCategory = 'Sync / Scalar-Bound';
      boundLabel = '调度与同步受限';
      advice = '计算与搬运均未打满，存在较多 Scalar 发射或核间同步空泡；建议增大单次 Tile 粒度、开启 Double Buffer 并减少细粒度同步。';
    } else if (compPeakUs >= memPeakUs) {
      if (cubeUs >= vectorUs) {
        boundType = 'compute-cube';
        boundCategory = 'Compute-Bound';
        boundLabel = '计算受限 · Cube 主导';
        advice = overlapRatioPct >= 70
          ? 'Cube 计算接近流水极限且搬运掩盖良好；可检查 L0A/L0B 复用与多核负载均衡（减少尾波拖尾）。'
          : 'Cube 为主瓶颈但流水重叠偏低；建议预取下一个 K-Tile 以进一步隐藏 MTE1/MTE2 启动延迟。';
      } else {
        boundType = 'compute-vector';
        boundCategory = 'Compute-Bound';
        boundLabel = '计算受限 · Vector 主导';
        advice = 'AIV 向量计算占比最高；建议检查 AIV1/AIV2 双核切分均衡性、向量化指令宽度及 UB Bank 冲突。';
      }
    } else if (gmPeakUs >= onchipPeakUs) {
      boundType = 'memory-gm';
      boundCategory = 'Memory-Bound';
      boundLabel = '搬运受限 · GM 带宽主导';
      advice = overlapRatioPct >= 70
        ? 'GM 访存（MTE2/MTE3/FixP→GM）已充分掩盖计算；建议提升 L2 命中率、优化 B 矩阵 L2 bypass / 分块复用以降低片外流量。'
        : 'GM 搬运耗时占比最高且掩盖不足；建议引入异步 Double Buffer 预取并拆分大粒度搬运。';
    } else {
      boundType = 'memory-onchip';
      boundCategory = 'Memory-Bound';
      boundLabel = '搬运受限 · 片内通道主导';
      advice = '片内搬运（MTE1 或 FixPipe→UB 直通）成为瓶颈；建议优化 L1/UB 驻留复用与 Ping-Pong 槽位排程。';
    }

    return {
      freqGhz,
      spanUs,
      fullSpanUs,
      spanCycles: Math.round(spanUs * freqGhz * 1000),
      isWindowed: winStart != null && winEnd != null,
      windowRange: winStart != null && winEnd != null ? [winStart, winEnd] : [0, fullSpanUs],
      byLane,
      laneDurUs,
      laneUtilPct,
      laneCycles,
      cores: {
        count: coreCount,
        activeCount: activeCoreVals.length,
        selectedCore,
        cycles: coreCycles,
        maxCycles,
        minCycles,
        avgCycles,
        criticalCoreId,
        loadBalancePct,
        tailLossPct
      },
      cv: {
        aicActiveUs,
        aiv1ActiveUs,
        aiv2ActiveUs,
        aivCombinedUs,
        aicActivePct,
        aiv1ActivePct,
        aiv2ActivePct,
        aivCombinedPct,
        cSharePct,
        vSharePct,
        syncWaitUs,
        syncWaitPct,
        diagnosis: cvDiagnosis
      },
      components,
      bound: {
        type: boundType,
        category: boundCategory,
        label: boundLabel,
        bottleneckPipe: maxPipe.label,
        bottleneckPct: Math.min(100, (maxPipe.us / spanUs) * 100),
        compPct: Math.min(100, (compPeakUs / spanUs) * 100),
        memPct: Math.min(100, (memPeakUs / spanUs) * 100),
        gmPct: Math.min(100, (gmPeakUs / spanUs) * 100),
        onchipPct: Math.min(100, (onchipPeakUs / spanUs) * 100),
        overlapRatioPct,
        advice
      }
    };
  }

  /**
   * Compute active events and per-buffer occupancy snapshot at a given timestamp `tUs`.
   */
  const TENSOR_ROLE_COLORS = {
    input_a:      { fill: '#e8f0fe', border: '#1a73e8', text: '#174ea6', label: '输入 A / Q' },
    input_b:      { fill: '#e4f7fb', border: '#129eaf', text: '#007b83', label: '权重 B / K' },
    weight:       { fill: '#e4f7fb', border: '#129eaf', text: '#007b83', label: '权重 W' },
    bias:         { fill: '#fef7e0', border: '#f9ab00', text: '#b06000', label: '偏置 Bias' },
    accum:        { fill: '#feefe3', border: '#e8710a', text: '#b06000', label: '累加 L0C' },
    intermediate: { fill: '#f3e8fd', border: '#9334e6', text: '#7627bb', label: '中间态' },
    output:       { fill: '#e6f4ea', border: '#1e8e3e', text: '#137333', label: '输出 Y/Out' },
    index:        { fill: '#f1f3f4', border: '#5f6368', text: '#3c4043', label: '索引 Idx' },
    sync:         { fill: '#fce8e6', border: '#d93025', text: '#a50e0e', label: '同步信号' }
  };

  function fmtBytes(bytes) {
    const b = Number(bytes || 0);
    if (!b || b <= 0) return '';
    if (b >= 1048576) return (b / 1048576).toFixed(b % 1048576 === 0 ? 0 : 1) + ' MB';
    if (b >= 1024) return (b / 1024).toFixed(b % 1024 === 0 ? 0 : 1) + ' KB';
    return Math.round(b) + ' B';
  }

  function sampleAtTime(version, tUs) {
    const events = version.events || [];
    const active = [];
    const activePaths = new Set();
    const activeUnits = new Set();
    const activeLines = new Map();
    const stalled = [];
    const bufferResidents = new Map();

    const addResident = (unitId, ev, st) => {
      if (!unitId) return;
      if (!bufferResidents.has(unitId)) bufferResidents.set(unitId, []);
      const list = bufferResidents.get(unitId);
      if (list.some(x => x.tensorName === ev.tensorName && x.state === st)) return;
      list.push({
        tensorName: ev.tensorName || ev.opcode,
        tensorRole: ev.tensorRole || 'intermediate',
        bytes: ev.bytes || 0,
        bankGroup: ev.bankGroup || '',
        dtype: ev.dtype || '',
        layout: ev.layout || '',
        l2Policy: ev.l2Policy || '',
        slot: ev.slot || 'PING',
        state: st
      });
    };

    for (const ev of events) {
      if (tUs >= ev.startUs && tUs <= ev.startUs + ev.durUs) {
        const progress = ev.durUs > 0 ? Math.max(0, Math.min(1, (tUs - ev.startUs) / ev.durUs)) : 0.5;
        const bwGbs = (ev.bytes > 0 && ev.durUs > 0) ? (ev.bytes / (ev.durUs * 1000)) : null;
        const item = Object.assign({}, ev, { progress, bwGbs });
        active.push(item);
        if (ev.pathId) activePaths.add(ev.pathId);
        if (ev.srcMem) { activeUnits.add(ev.srcMem); addResident(ev.srcMem, ev, 'reading'); }
        if (ev.dstMem) { activeUnits.add(ev.dstMem); addResident(ev.dstMem, ev, 'writing'); }
        if (ev.srcLine > 0) {
          if (!activeLines.has(ev.srcLine)) activeLines.set(ev.srcLine, []);
          activeLines.get(ev.srcLine).push(ev);
        }
        if (ev.stallCycles > 0 && progress < 0.35) {
          stalled.push(item);
        }
      }
    }

    // Dynamic buffer occupancy estimation combining base resources + live transfer progress
    const res = version.resources || { l1: 60, ub0: 45, ub1: 45 };
    const bump = (unitId) => {
      let delta = 0;
      for (const a of active) {
        if (a.dstMem === unitId) delta += Math.round(14 * a.progress);
        if (a.srcMem === unitId) delta -= Math.round(8 * a.progress);
      }
      return delta;
    };
    const buffers = {
      'AIC.L1':  Math.max(8, Math.min(98, (res.l1 || 58) + bump('AIC.L1'))),
      'AIC.L0A': Math.max(5, Math.min(96, (activeUnits.has('AIC.L0A') || activeUnits.has('AIC.CUBE') ? 76 : 32) + bump('AIC.L0A'))),
      'AIC.L0B': Math.max(5, Math.min(96, (activeUnits.has('AIC.L0B') || activeUnits.has('AIC.CUBE') ? 72 : 28) + bump('AIC.L0B'))),
      'AIC.L0C': Math.max(5, Math.min(98, (activeUnits.has('AIC.L0C') || activeUnits.has('AIC.FixP') ? 82 : 24) + bump('AIC.L0C'))),
      'AIV1.UB': Math.max(8, Math.min(98, (res.ub0 || 44) + bump('AIV1.UB'))),
      'AIV2.UB': Math.max(8, Math.min(98, (res.ub1 || 42) + bump('AIV2.UB')))
    };

    return { tUs, active, activePaths, activeUnits, activeLines, stalled, buffers, bufferResidents };
  }

  /**
   * Canonical IR -> Executable Pipeline Dataset validator & normalizer.
   * Works completely independently of source code (Ascend C source_map is optional).
   * Any upstream producer (msprof converter, CAModel simulator, Ascend C mapper, or
   * static IR generator) only needs to emit this operator-agnostic IR JSON.
   */
  function normalizeIR(irInput) {
    if (!irInput || typeof irInput !== 'object') {
      throw new Error('IR payload must be a JSON object');
    }
    const arch = ArchProfiles.get(irInput.arch_id || ArchProfiles.DEFAULT_ARCH_ID);
    const freqGhz = Number(irInput.freq_ghz || arch.freqGhz || DEFAULT_FREQ_GHZ);
    const laneByPipe = (subcore, pipe) => {
      const sc = String(subcore || 'AIC').toUpperCase();
      const p = String(pipe || 'SCALAR').toUpperCase();
      const hit = LANES.find(l => l.subcore === sc && l.pipe === p);
      if (hit) return hit.id;
      const byPipe = LANES.find(l => l.pipe === p);
      return byPipe ? byPipe.id : 5;
    };

    const rawVersions = irInput.versions || {
      ir_v1: {
        id: 'ir_v1',
        label: irInput.version_label || 'IR 指令流水',
        shortLabel: irInput.short_label || 'IR',
        formalUs: irInput.formal_us || irInput.formalUs,
        events: irInput.events || irInput.instructions || [],
        coreCycles32: irInput.core_cycles || irInput.coreCycles32,
        resources: irInput.resources
      }
    };

    const versions = {};
    for (const [vid, rv] of Object.entries(rawVersions)) {
      let maxEnd = 0;
      const events = (rv.events || []).map((e, idx) => {
        const laneId = Number.isInteger(e.laneId) ? e.laneId
          : Number.isInteger(e.lane_id) ? e.lane_id
          : laneByPipe(e.subcore, e.pipe);
        const lane = LANES[Math.max(0, Math.min(LANES.length - 1, laneId))];
        const startUs = e.startUs != null ? Number(e.startUs)
          : e.start_us != null ? Number(e.start_us)
          : Number(e.start_cycle || e.startCycle || 0) / (freqGhz * 1000);
        const durUs = e.durUs != null ? Number(e.durUs)
          : e.dur_us != null ? Number(e.dur_us)
          : Number(e.dur_cycle || e.durCycle || 200) / (freqGhz * 1000);
        const safeStart = Math.max(0, Number.isFinite(startUs) ? startUs : 0);
        const safeDur = Math.max(0.01, Number.isFinite(durUs) ? durUs : 0.1);
        if (safeStart + safeDur > maxEnd) maxEnd = safeStart + safeDur;
        return {
          id: e.id != null ? e.id : idx,
          laneId: lane.id,
          subcore: e.subcore || lane.subcore,
          pipe: e.pipe || lane.pipe,
          opcode: e.opcode || e.op || lane.short,
          args: e.args || '',
          startUs: safeStart,
          durUs: safeDur,
          startCycle: Math.round(safeStart * freqGhz * 1000),
          durCycle: Math.max(1, Math.round(safeDur * freqGhz * 1000)),
          bytes: Number(e.bytes || e.data_bytes || 0),
          tensorName: e.tensorName || e.tensor_name || e.tensor || '',
          tensorRole: e.tensorRole || e.tensor_role || 'intermediate',
          dtype: e.dtype || irInput.dtype || '',
          layout: e.layout || '',
          shapeTag: e.shapeTag || e.shape_tag || '',
          bankGroup: e.bankGroup || e.bank_group || '',
          l2Policy: e.l2Policy || e.l2_policy || '',
          pathId: e.pathId || e.path_id || lane.pathId,
          srcMem: e.srcMem || e.src_mem || 'OUT',
          dstMem: e.dstMem || e.dst_mem || 'AIC.L1',
          srcLine: Number(e.srcLine || e.src_line || e.line || 0),
          isaIdx: Number(e.isaIdx || idx),
          slot: e.slot || (idx % 2 === 0 ? 'PING' : 'PONG'),
          iterTag: e.iterTag || e.iter_tag || '',
          stallCycles: Number(e.stallCycles || e.stall_cycles || 0),
          stallReason: e.stallReason || e.stall_reason || '',
          deps: Array.isArray(e.deps) ? e.deps : []
        };
      }).sort((a, b) => a.startUs - b.startUs || a.laneId - b.laneId);

      versions[vid] = {
        id: vid,
        label: rv.label || vid,
        shortLabel: rv.shortLabel || vid,
        formalUs: Number(rv.formalUs || rv.formal_us || maxEnd || 1),
        traceSpanUs: Math.max(maxEnd, 0.1),
        freqGhz,
        note: rv.note || '标准 Pipeline IR 载入',
        activeCores32: rv.activeCores32 || 28,
        activeCores28: rv.activeCores28 || 28,
        coreCycles32: rv.coreCycles32 || rv.core_cycles || null,
        coreCycles28: rv.coreCycles28 || null,
        coreLoads32: rv.coreLoads32 || null,
        coreLoads28: rv.coreLoads28 || null,
        resources: rv.resources || { l1: 60, ub0: 46, ub1: 44, reg0: 20, reg1: 20, regTotal: 32, bankConflict: 1.5, l2Hit: 62.0 },
        waitRatios: rv.waitRatios || null,
        events
      };
    }

    const vKeys = Object.keys(versions);
    const meta = irInput.meta || {};
    return {
      schema_version: '2.0',
      arch_id: arch.id,
      id: irInput.id || meta.id || ('ir_' + Date.now()),
      name: irInput.name || meta.name || 'Standard IR Pipeline',
      shortName: irInput.shortName || meta.shortName || 'IR 流水',
      tag: irInput.tag || '标准 IR 载入',
      operator: irInput.operator || meta.operator || 'IR_Operator',
      shape: irInput.shape || meta.shape || '—',
      dtype: irInput.dtype || meta.dtype || 'BF16',
      hardwareNote: irInput.hardwareNote || meta.hardwareNote || `${arch.shortName} · Pipeline IR v2.0`,
      defaultBase: irInput.defaultBase || vKeys[0],
      defaultCand: irInput.defaultCand || vKeys[vKeys.length - 1],
      source: irInput.source || { file: 'no_source_attached.ir', lang: 'ir', lines: ['// 纯 IR 模式：未挂载算子源码（仍可完整查看指令流水与核内微架构动画）'] },
      sourceMap: irInput.sourceMap || irInput.source_map || {
        language: 'ir',
        file: 'no_source_attached.ir',
        lines: [{ line: 1, text: '// 纯 IR 模式：未挂载算子源码（仍可完整查看指令流水与核内微架构动画）', pipe: null, desc: '' }]
      },
      isa: irInput.isa || {
        file: 'ir_events.isa',
        lines: (versions[vKeys[0]]?.events || []).slice(0, 200).map((ev, i) => ({
          pc: '0x' + (0x1000 + i * 8).toString(16),
          pipe: ev.pipe,
          subcore: ev.subcore,
          op: ev.opcode,
          args: ev.args || `${ev.srcMem} -> ${ev.dstMem}`,
          locLine: ev.srcLine || 0
        }))
      },
      versions
    };
  }

  /**
   * Project a version to a specific AI Core (`coreId` in 0..31).
   * - If `version.eventsByCore[coreId]` exists (true multi-core trace), returns it directly.
   * - Otherwise deterministically projects the trace to that core's real cycle budget
   *   so selecting any of the 32 AI Cores updates both Dataflow and Instruction Pipeline.
   */
  function projectCoreVersion(version, coreId, coreCount) {
    const f = version.freqGhz || DEFAULT_FREQ_GHZ;
    const totalSlots = 32;
    const cycles32 = buildCoreCycles(version, totalSlots, f);
    const activeVals = cycles32.filter(c => c > 0);
    const maxCyc = activeVals.length ? Math.max(...activeVals) : Math.round((version.traceSpanUs || version.formalUs || 1) * f * 1000);
    const cid = Math.max(0, Math.min(totalSlots - 1, Number(coreId || 0)));
    const coreCyc = cycles32[cid] || 0;

    if (version.eventsByCore && Array.isArray(version.eventsByCore[cid])) {
      const evs = version.eventsByCore[cid];
      const maxEnd = evs.reduce((m, e) => Math.max(m, e.startUs + e.durUs), 0);
      return Object.assign({}, version, {
        selectedCoreId: cid,
        selectedCoreCycles: coreCyc,
        isCoreIdle: evs.length === 0,
        traceSpanUs: maxEnd || version.traceSpanUs,
        events: evs
      });
    }

    if (coreCyc <= 0 || (coreCount === 28 && cid >= 28)) {
      return Object.assign({}, version, {
        selectedCoreId: cid,
        selectedCoreCycles: 0,
        isCoreIdle: true,
        traceSpanUs: version.traceSpanUs || version.formalUs || 1,
        events: []
      });
    }

    const ratio = maxCyc > 0 ? (coreCyc / maxCyc) : 1;
    // Slight deterministic per-core skew on non-critical cores while keeping exact cycle duration
    const events = (version.events || []).map((ev, idx) => {
      const laneJitter = 1 + (((cid * 13 + ev.laneId * 7 + idx) % 7) - 3) * 0.008;
      const durScale = Math.max(0.25, ratio * laneJitter);
      const startUs = ev.startUs * ratio;
      const durUs = Math.max(0.01, ev.durUs * durScale);
      return Object.assign({}, ev, {
        startUs,
        durUs,
        startCycle: Math.round(startUs * f * 1000),
        durCycle: Math.max(1, Math.round(durUs * f * 1000))
      });
    });
    const maxEnd = events.reduce((m, e) => Math.max(m, e.startUs + e.durUs), 0);
    return Object.assign({}, version, {
      selectedCoreId: cid,
      selectedCoreCycles: coreCyc,
      isCoreIdle: false,
      traceSpanUs: Math.max(0.01, maxEnd),
      events
    });
  }

  /**
   * Automatic Hardware Unit Alert Diagnostics for the Pipeline Overview.
   */
  function diagnoseHardwareAlerts(analysis, version) {
    const alerts = [];
    const c = analysis.cores;
    const comp = analysis.components;
    const cv = analysis.cv;
    const res = version?.resources || {};

    // 1. Multi-core tail / load imbalance alert
    if (c.tailLossPct >= 12) {
      alerts.push({
        severity: 'critical',
        unit: `Core #${c.criticalCoreId}`,
        title: `多核木桶效应严重（拖尾 ${c.tailLossPct.toFixed(1)}%）`,
        detail: `Core #${c.criticalCoreId} 耗时 ${c.maxCycles.toLocaleString()} cyc，均值 ${c.avgCycles.toLocaleString()} cyc，负载均衡仅 ${c.loadBalancePct.toFixed(1)}%`,
        targetCore: c.criticalCoreId
      });
    } else if (c.tailLossPct >= 6) {
      alerts.push({
        severity: 'warn',
        unit: `Core #${c.criticalCoreId}`,
        title: `存在长尾核拖尾（+${c.tailLossPct.toFixed(1)}%）`,
        detail: `Core #${c.criticalCoreId} 为最慢核，建议优化 Tiling 切分均衡度`,
        targetCore: c.criticalCoreId
      });
    }

    // 2. Active core utilization alert (standard 32-core grid)
    if (c.activeCount < 32 && c.activeCount > 0) {
      const idleCnt = 32 - c.activeCount;
      alerts.push({
        severity: c.activeCount <= 16 ? 'critical' : 'warn',
        unit: 'AICORE 阵列',
        title: `核利用率不足（${c.activeCount}/32 核活跃）`,
        detail: `${idleCnt} 个 AI Core 处于空闲状态，存在核间算力浪费`
      });
    }

    // 3. GM Memory Transfer / L2 Hit alert
    const mte2Pct = comp.transferGm.items[0].pct;
    const gmPct = comp.transferGm.total.pct;
    if (gmPct >= 65 || (res.l2Hit != null && res.l2Hit < 45)) {
      alerts.push({
        severity: res.l2Hit != null && res.l2Hit < 40 ? 'critical' : 'warn',
        unit: 'MTE2 / GM',
        title: res.l2Hit != null && res.l2Hit < 45
          ? `L2 命中率偏低（${res.l2Hit.toFixed(1)}%）· GM 搬运压力大`
          : `GM 搬运通道高负载（${gmPct.toFixed(1)}%）`,
        detail: `MTE2 占空 ${mte2Pct.toFixed(1)}%，建议检查 L2 Bypass / 数据复用策略`,
        targetLane: 0
      });
    }

    // 4. UB Bank Conflict & On-chip Buffer Pressure alert
    if (res.bankConflict != null && res.bankConflict >= 2.5) {
      alerts.push({
        severity: res.bankConflict >= 4.0 ? 'critical' : 'warn',
        unit: 'AIV UB Bank',
        title: `UB Bank 冲突偏高（${res.bankConflict.toFixed(1)}%）`,
        detail: `向量访存存在 Bank 争用，建议检查 UB 对齐与 Double Buffer 排布`,
        targetLane: 7
      });
    }
    if (res.l1 != null && res.l1 >= 70) {
      alerts.push({
        severity: 'warn',
        unit: 'AIC L1 Buffer',
        title: `L1 片上缓存水位偏高（${res.l1}%）`,
        detail: `接近容量上限，可能制约更大 K-Tile 预取或 Double Buffer 深度`,
        targetLane: 1
      });
    }

    // 5. AIV1 vs AIV2 imbalance or Cross-core Sync Wait alert
    const aivDiff = Math.abs(cv.aiv1ActivePct - cv.aiv2ActivePct);
    if (aivDiff >= 10) {
      alerts.push({
        severity: 'warn',
        unit: 'AIV1 / AIV2',
        title: `双向量核负载失衡（差值 ${aivDiff.toFixed(1)}%）`,
        detail: `AIV1=${cv.aiv1ActivePct.toFixed(1)}% vs AIV2=${cv.aiv2ActivePct.toFixed(1)}%，建议对称切分向量任务`,
        targetLane: cv.aiv1ActivePct > cv.aiv2ActivePct ? 7 : 11
      });
    }
    if (cv.syncWaitPct >= 22) {
      alerts.push({
        severity: cv.syncWaitPct >= 35 ? 'critical' : 'warn',
        unit: 'SSBuf / Sync',
        title: `核间同步与流水空泡偏高（${cv.syncWaitPct.toFixed(1)}%）`,
        detail: `存在明显 WaitFlag / SSBuf 等待间隙，流水掩盖率 ${analysis.bound.overlapRatioPct.toFixed(1)}%`,
        targetLane: 5
      });
    }

    // 6. Scalar issue overhead alert
    if (comp.control.scalar.pct >= 40) {
      alerts.push({
        severity: 'warn',
        unit: 'SCALAR',
        title: `Scalar 发射占比偏高（${comp.control.scalar.pct.toFixed(1)}%）`,
        detail: `标量循环/控制指令开销显著，建议合并小粒度搬运或展开内层循环`,
        targetLane: 5
      });
    }

    if (!alerts.length) {
      alerts.push({
        severity: 'info',
        unit: 'AICORE 阵列',
        title: '硬件单元运行健康，无显著异常告警',
        detail: `负载均衡 ${c.loadBalancePct.toFixed(1)}%，流水掩盖率 ${analysis.bound.overlapRatioPct.toFixed(1)}%`
      });
    }

    return alerts;
  }

  return {
    SCHEMA_VERSION: '2.0',
    LANES,
    DEFAULT_FREQ_GHZ,
    TENSOR_ROLE_COLORS,
    fmtBytes,
    unionDuration,
    buildCoreCycles,
    projectCoreVersion,
    diagnoseHardwareAlerts,
    analyzeVersion,
    sampleAtTime,
    normalizeIR
  };
});
