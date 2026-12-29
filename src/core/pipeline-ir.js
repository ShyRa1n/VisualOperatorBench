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

    // Derive deterministic per-core resource telemetry when real per-core PMU map is not supplied
    const baseRes = version.resources || { l1: 60, ub0: 46, ub1: 44, bankConflict: 1.8, l2Hit: 58.0 };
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

    // Estimate MTE 512B cacheline utilization from MTE2/MTE3 transfer sizes if available, else correlate with L2 hit
    let derivedCacheline = baseRes.mteCachelineUtil != null ? Number(baseRes.mteCachelineUtil)
      : (baseRes.cachelineUtil != null ? Number(baseRes.cachelineUtil) : null);
    if (derivedCacheline == null) {
      const mteEvs = events.filter(e => e.pipe === 'MTE2' || e.pipe === 'MTE3' || e.pipe === 'MTE1');
      const sizedMte = mteEvs.filter(e => Number(e.bytes || 0) > 0);
      if (sizedMte.length > 0) {
        let sumEff = 0;
        for (const e of sizedMte) {
          const b = Number(e.bytes);
          const aligned = Math.ceil(b / 512) * 512;
          let eff = (b / Math.max(512, aligned)) * 100;
          if (b < 4096) eff *= 0.72; // small burst cacheline inefficiency
          if (e.l2Policy && /bypass/i.test(e.l2Policy)) eff = Math.min(100, eff * 0.92);
          sumEff += eff;
        }
        derivedCacheline = +(sumEff / sizedMte.length).toFixed(1);
      } else {
        const l2Base = baseRes.l2Hit != null ? Number(baseRes.l2Hit) : 58;
        derivedCacheline = +Math.max(42, Math.min(96, l2Base + 14)).toFixed(1);
      }
    }

    // Detect real BankGroup contention from overlapping events when bankGroup metadata is present
    let derivedBgConflict = baseRes.bankGroupConflict != null ? Number(baseRes.bankGroupConflict) : null;
    if (derivedBgConflict == null) {
      const bgEvs = events.filter(e => e.bankGroup);
      if (bgEvs.length >= 2) {
        let overlapPairs = 0;
        for (let i = 0; i < bgEvs.length; i++) {
          for (let j = i + 1; j < bgEvs.length; j++) {
            const a = bgEvs[i], b = bgEvs[j];
            if (a.bankGroup === b.bankGroup && a.startUs < b.startUs + b.durUs && b.startUs < a.startUs + a.durUs) {
              overlapPairs++;
            }
          }
        }
        derivedBgConflict = +(Math.min(18, (overlapPairs / bgEvs.length) * 12)).toFixed(1);
      } else {
        derivedBgConflict = +Math.max(0.4, (baseRes.bankConflict || 1.8) * 1.45).toFixed(1);
      }
    }

    const perCoreRes = (version.resourcesByCore && version.resourcesByCore[cid]) ? version.resourcesByCore[cid] : {
      l1: Math.max(15, Math.min(96, Math.round((baseRes.l1 || 60) + (((cid * 11 + 3) % 15) - 6)))),
      ub0: Math.max(12, Math.min(95, Math.round((baseRes.ub0 || 46) + (((cid * 7 + 5) % 13) - 5)))),
      ub1: Math.max(12, Math.min(95, Math.round((baseRes.ub1 || 44) + (((cid * 9 + 2) % 13) - 5)))),
      bankConflict: +Math.max(0.2, (baseRes.bankConflict || 1.8) + (((cid * 13 + 1) % 9) - 4) * 0.35).toFixed(1),
      bankGroupConflict: +Math.max(0.3, derivedBgConflict + (((cid * 11 + 7) % 9) - 4) * 0.45).toFixed(1),
      l2Hit: +Math.max(20, Math.min(98, (baseRes.l2Hit || 58.0) + (((cid * 17 + 4) % 11) - 5) * 2.2)).toFixed(1),
      mteCachelineUtil: +Math.max(35, Math.min(98, derivedCacheline + (((cid * 19 + 5) % 11) - 5) * 2.4)).toFixed(1)
    };
    const maxEnd = events.reduce((m, e) => Math.max(m, e.startUs + e.durUs), 0);
    return Object.assign({}, version, {
      selectedCoreId: cid,
      selectedCoreCycles: coreCyc,
      isCoreIdle: false,
      resources: perCoreRes,
      traceSpanUs: Math.max(0.01, maxEnd),
      events
    });
  }

  /**
   * Centralized Alert Thresholds (explicitly surfaced in UI and Agent Diagnostic Report).
   */
  const ALERT_THRESHOLDS = {
    // 硬件告警阈值 (按硬件单元)
    ubUtilMinPct: 45,            // UB 容量利用率 < 45% 告警 (< 25% 严重)
    ubNoConflictMinPct: 97.5,    // UB 无 Bank 冲突率 < 97.5% (即 Bank Conflict > 2.5%)
    ubNoConflictCritPct: 96.0,
    ubBgNoConflictMinPct: 97.0,  // UB 无 BankGroup 冲突率 < 97.0% (即 BankGroup 冲突率 > 3.0%)
    ubBgNoConflictCritPct: 94.5,
    mteCachelineMinPct: 75,      // MTE Cacheline 利用率 < 75% 告警 (< 55% 严重)
    mteCachelineCritPct: 55,
    mteL2HitMinPct: 55,          // MTE L2 命中率 < 55% 告警 (< 40% 严重)
    mteL2HitCritPct: 40,
    scalarNonOverheadMinPct: 85, // 非 Scalar 有效占比 < 85% (即 Scalar 时长占比 > 15% 告警, > 28% 严重)
    scalarMaxPct: 15,
    scalarCritPct: 28,
    scalarInstMaxPct: 20,        // Scalar 指令数占比 > 20% 告警
    cubeUtilMinPct: 65,          // Cube 算力利用率 < 65% 告警 (< 40% 严重)
    cubeUtilCritPct: 40,
    l1HeadroomMinPct: 25,        // L1 剩余可用余量 < 25% (即水位 > 75%)
    l1HeadroomCritPct: 15,
    vectorUtilMinPct: 55,        // Vector 算力利用率 < 55% 告警 (< 30% 严重)
    vectorUtilCritPct: 30,
    aivSymmetryMinPct: 90,       // AIV1/AIV2 对称度 < 90% 告警
    // 流水告警 / 断连阈值
    pipeBreakGapPct: 4.5,        // 单通道相邻指令间隔 > 总时长 4.5% 视为流水断连
    overlapMinPct: 70,           // 流水掩盖率 < 70% 告警 (< 50% 严重)
    overlapCritPct: 50,
    effectiveExecMinPct: 80,     // 有效执行占比(非同步空泡) < 80% 告警 (< 66% 严重)
    effectiveExecCritPct: 66,
    concurrencyMin: 1.8,         // 核内多通道并发度 < 1.8x 告警
    loadBalanceMinPct: 88,       // 多核负载均衡度 < 88% 告警 (< 78% 严重)
    tailEffMinPct: 90            // 尾核效率(100-拖尾损耗) < 90% 告警 (< 82% 严重)
  };

  const HW_UNIT_ORDER = ['UB', 'MTE', 'SCALAR', 'CUBE', 'VECTOR'];

  /**
   * Detect concrete pipeline breaks (断连) on key compute/transfer lanes from instruction gaps.
   */
  function detectPipelineBreaks(coreAnalysis, spanUs) {
    const breaks = [];
    const minGapUs = Math.max(0.15, spanUs * (ALERT_THRESHOLDS.pipeBreakGapPct / 100));
    const checkLanes = [
      { id: 2,  name: 'AIC.CUBE' },
      { id: 7,  name: 'AIV1.VECTOR' },
      { id: 11, name: 'AIV2.VECTOR' },
      { id: 0,  name: 'AIC.MTE2' },
      { id: 6,  name: 'AIV1.MTE2' }
    ];
    for (const lane of checkLanes) {
      const evs = (coreAnalysis.byLane[lane.id] || []).slice().sort((a, b) => a.startUs - b.startUs);
      if (evs.length < 2) continue;
      let curEnd = evs[0].startUs + evs[0].durUs;
      let prevEv = evs[0];
      for (let i = 1; i < evs.length; i++) {
        const nextEv = evs[i];
        const gap = nextEv.startUs - curEnd;
        if (gap >= minGapUs) {
          breaks.push({
            laneId: lane.id,
            laneName: lane.name,
            startUs: curEnd,
            endUs: nextEv.startUs,
            gapUs: gap,
            gapPct: (gap / spanUs) * 100,
            prevOp: prevEv.opcode,
            nextOp: nextEv.opcode
          });
        }
        if (nextEv.startUs + nextEv.durUs > curEnd) {
          curEnd = nextEv.startUs + nextEv.durUs;
          prevEv = nextEv;
        }
      }
    }
    breaks.sort((a, b) => b.gapUs - a.gapUs);
    return breaks.slice(0, 6).sort((a, b) => a.startUs - b.startUs);
  }

  /**
   * Per-Core Hardware & Pipeline Alert Diagnostics.
   * Splits alerts into:
   *  - category: 'hardware' (grouped by hwUnit: UB / MTE / SCALAR / CUBE / VECTOR)
   *  - category: 'pipeline' (流水断连1..N + Overlap / Sync Bubble / Concurrency / Multi-Core Load Balance)
   * Every alert states an explicit threshold condition (< or > threshold) and actionable advice for Agent iteration.
   */
  function diagnoseCoreHardwareAlerts(coreAnalysis, globalAnalysis, projCoreVer, coreId) {
    const cid = Number(coreId || 0);
    const tag = `Core #${cid}`;
    const c = globalAnalysis.cores;
    const coreCyc = c.cycles[cid] || 0;
    const T = ALERT_THRESHOLDS;
    const alerts = [];

    // Idle / unallocated core
    if (!projCoreVer || projCoreVer.isCoreIdle || coreCyc <= 0) {
      alerts.push({
        id: 'pipe.core.idle',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: 'warn',
        metricName: '单核任务分配率',
        actualText: '0.0%',
        thresholdText: '< 100% 阈值',
        unit: `${tag} · 流水空闲`,
        title: `断连0: ${tag} 任务分配率低于 100% 阈值（0 cycles 空闲）`,
        detail: `当前阵列仅 ${c.activeCount}/32 核活跃，${tag} 未分配 Block；可调整 Tiling 切分粒度以充分利用 32 核，或点击跳转最慢核 Core #${c.criticalCoreId}。`,
        suggestion: `将算子 Grid/BlockDim 扩展至 32 核以消除 ${tag} 闲置，降低最慢核 Core #${c.criticalCoreId} 负载。`,
        targetCore: c.criticalCoreId
      });
      return alerts;
    }

    const comp = coreAnalysis.components;
    const cv = coreAnalysis.cv;
    const res = projCoreVer.resources || {};
    const events = projCoreVer.events || [];
    const spanUs = Math.max(1e-6, coreAnalysis.spanUs);
    const deltaPct = c.avgCycles > 0 ? ((coreCyc - c.avgCycles) / c.avgCycles) * 100 : 0;

    // ===================== A. 硬件告警 (按硬件单元分组: UB / MTE / SCALAR / CUBE / VECTOR) =====================

    // 1. UB 单元 (利用率低 + Bank Conflict + BankGroup 冲突率)
    const ubAvg = (res.ub0 != null && res.ub1 != null) ? (res.ub0 + res.ub1) / 2 : (res.ub0 != null ? res.ub0 : null);
    if (ubAvg != null && ubAvg < T.ubUtilMinPct) {
      alerts.push({
        id: 'hw.ub.util',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'UB',
        severity: ubAvg < 25 ? 'critical' : 'warn',
        metricName: 'UB 容量利用率',
        actualText: `${ubAvg.toFixed(1)}%`,
        thresholdText: `低于 ${T.ubUtilMinPct}% 阈值`,
        unit: `${tag} · UB 利用率`,
        title: `UB 利用率低（${ubAvg.toFixed(1)}%）`,
        detail: `AIV1 UB ${res.ub0 ?? '—'}% · AIV2 UB ${res.ub1 ?? '—'}%，单次 Tile 偏小未充分利用片上 UB。`,
        suggestion: '增大单次 UB Tile 尺寸并启用 Double Buffer。',
        targetCore: cid,
        targetLane: 7
      });
    }
    if (res.bankConflict != null) {
      const ubNoConflictPct = Math.max(0, 100 - res.bankConflict);
      if (ubNoConflictPct < T.ubNoConflictMinPct) {
        alerts.push({
          id: 'hw.ub.bank_conflict',
          coreId: cid,
          category: 'hardware',
          hwUnit: 'UB',
          severity: ubNoConflictPct < T.ubNoConflictCritPct ? 'critical' : 'warn',
          metricName: 'UB 无 Bank 冲突率',
          actualText: `${ubNoConflictPct.toFixed(1)}% (冲突 ${res.bankConflict.toFixed(1)}%)`,
          thresholdText: `无冲突 < ${T.ubNoConflictMinPct}% 阈值`,
          unit: `${tag} · UB Bank Conflict`,
          title: `Bank Conflict 过高（${res.bankConflict.toFixed(1)}%）`,
          detail: `AIV1 UB ${res.ub0 ?? '—'}% · AIV2 UB ${res.ub1 ?? '—'}%，同周期读写争用同一 Bank。`,
          suggestion: 'UB 张量基址增加 32B/64B Padding 错开 Bank。',
          targetCore: cid,
          targetLane: 7
        });
      }
    }
    if (res.bankGroupConflict != null) {
      const bgNoConflictPct = Math.max(0, 100 - res.bankGroupConflict);
      if (bgNoConflictPct < T.ubBgNoConflictMinPct) {
        alerts.push({
          id: 'hw.ub.bankgroup_conflict',
          coreId: cid,
          category: 'hardware',
          hwUnit: 'UB',
          severity: bgNoConflictPct < T.ubBgNoConflictCritPct ? 'critical' : 'warn',
          metricName: 'UB 无 BankGroup 冲突率',
          actualText: `${bgNoConflictPct.toFixed(1)}% (BG 冲突 ${res.bankGroupConflict.toFixed(1)}%)`,
          thresholdText: `无冲突 < ${T.ubBgNoConflictMinPct}% 阈值`,
          unit: `${tag} · BankGroup 冲突`,
          title: `BankGroup 冲突过高（${res.bankGroupConflict.toFixed(1)}%）`,
          detail: `并发 Vector/MTE3 指令命中同一 BankGroup 引发端口争用。`,
          suggestion: 'Ping/Pong 与并发读写张量分置不同 BankGroup（如 BG0-3 vs BG4-7）。',
          targetCore: cid,
          targetLane: 7
        });
      }
    }

    // 2. MTE 单元 (Cacheline 未满 & L2 命中率低)
    const cachelineUtil = res.mteCachelineUtil != null ? Number(res.mteCachelineUtil) : null;
    if (cachelineUtil != null && cachelineUtil < T.mteCachelineMinPct) {
      const crit = cachelineUtil < T.mteCachelineCritPct;
      alerts.push({
        id: 'hw.mte.cacheline',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'MTE',
        severity: crit ? 'critical' : 'warn',
        metricName: 'MTE Cacheline 利用率',
        actualText: `${cachelineUtil.toFixed(1)}%`,
        thresholdText: `低于 ${T.mteCachelineMinPct}% 阈值`,
        unit: `${tag} · MTE Cacheline`,
        title: `Cacheline 未满（${cachelineUtil.toFixed(1)}%）`,
        detail: `MTE2/MTE3 存在非 512B 对齐或小粒度跨步搬运（GM 占空 ${comp.transferGm.total.pct.toFixed(1)}%）。`,
        suggestion: '对齐 GM 搬运至 512B 整倍并合并小 Burst，优先使用连续/NZ 排布。',
        targetCore: cid,
        targetLane: 0
      });
    }

    if (res.l2Hit != null && res.l2Hit < T.mteL2HitMinPct) {
      const crit = res.l2Hit < T.mteL2HitCritPct;
      alerts.push({
        id: 'hw.mte.l2hit',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'MTE',
        severity: crit ? 'critical' : 'warn',
        metricName: 'MTE L2 缓存命中率',
        actualText: `${res.l2Hit.toFixed(1)}%`,
        thresholdText: `低于 ${T.mteL2HitMinPct}% 阈值`,
        unit: `${tag} · MTE L2`,
        title: `L2 命中率低（${res.l2Hit.toFixed(1)}%）`,
        detail: `MTE2 存在较多 L2 缺失与片外带宽竞争（MTE2 占空 ${comp.transferGm.items[0].pct.toFixed(1)}%）。`,
        suggestion: '对流式权重启用 L2 Bypass / Swizzle 分块，提升多核 L2 复用。',
        targetCore: cid,
        targetLane: 0
      });
    }

    // 3. SCALAR 单元 (Scalar 运算单元过多 — use union across AIC/AIV1/AIV2 to avoid >100% double-counting)
    const scalarEvents = events.filter(e => e.pipe === 'SCALAR');
    const scalarDurUs = unionDuration(scalarEvents.map(e => [e.startUs, e.startUs + e.durUs]));
    const scalarTimePct = Math.min(100, (scalarDurUs / spanUs) * 100);
    const scalarInstCount = scalarEvents.length;
    const scalarInstPct = events.length > 0 ? (scalarInstCount / events.length) * 100 : 0;
    const nonScalarEffPct = Math.max(0, 100 - scalarTimePct);
    if (scalarTimePct > T.scalarMaxPct || scalarInstPct > T.scalarInstMaxPct) {
      const crit = scalarTimePct >= T.scalarCritPct || scalarInstPct >= 35;
      alerts.push({
        id: 'hw.scalar.overload',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'SCALAR',
        severity: crit ? 'critical' : 'warn',
        metricName: '非 Scalar 有效占比 / Scalar 运算占比',
        actualText: `非标量 ${nonScalarEffPct.toFixed(1)}% (Scalar ${scalarTimePct.toFixed(1)}%)`,
        thresholdText: `有效 < ${T.scalarNonOverheadMinPct}% 阈值`,
        unit: `${tag} · SCALAR`,
        title: `Scalar 运算过多（${scalarTimePct.toFixed(1)}%）`,
        detail: `标量指令 ${scalarInstCount}/${events.length} 条（${scalarInstPct.toFixed(1)}%），非标量有效占比 ${nonScalarEffPct.toFixed(1)}%。`,
        suggestion: '地址与循环计算提出内层 Tile，展开短循环、合并细粒度 DMA 发射。',
        targetCore: cid,
        targetLane: 5
      });
    }

    // 4. CUBE 单元 (Cube 利用率 & L1 余量)
    const cubeUtilPct = coreAnalysis.laneUtilPct[2] || 0;
    const hasCubeWork = (coreAnalysis.byLane[2] && coreAnalysis.byLane[2].length > 0) || cv.aicActivePct > 0;
    if (hasCubeWork && cubeUtilPct < T.cubeUtilMinPct) {
      const crit = cubeUtilPct < T.cubeUtilCritPct;
      alerts.push({
        id: 'hw.cube.util',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'CUBE',
        severity: crit ? 'critical' : 'warn',
        metricName: 'Cube 算力利用率',
        actualText: `${cubeUtilPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.cubeUtilMinPct}% 阈值`,
        unit: `${tag} · CUBE`,
        title: `Cube 利用率低（${cubeUtilPct.toFixed(1)}%）`,
        detail: `AIC 总活跃 ${cv.aicActivePct.toFixed(1)}%，矩阵单元存在等待 L0A/L0B 供数间隙。`,
        suggestion: '增大 M/N/K 分块提升算术强度，检查 L0A/L0B 双缓冲预取。',
        targetCore: cid,
        targetLane: 2
      });
    }
    if (res.l1 != null) {
      const l1HeadroomPct = Math.max(0, 100 - res.l1);
      if (l1HeadroomPct < T.l1HeadroomMinPct) {
        alerts.push({
          id: 'hw.l1.headroom',
          coreId: cid,
          category: 'hardware',
          hwUnit: 'CUBE',
          severity: l1HeadroomPct < T.l1HeadroomCritPct ? 'critical' : 'warn',
          metricName: 'L1 缓存余量',
          actualText: `${l1HeadroomPct.toFixed(0)}% (水位 ${res.l1}%)`,
          thresholdText: `低于 ${T.l1HeadroomMinPct}% 阈值`,
          unit: `${tag} · AIC L1`,
          title: `L1 余量不足（余量 ${l1HeadroomPct.toFixed(0)}%）`,
          detail: `AIC L1 水位达 ${res.l1}%（近 512 KB 上限），制约 K-Tile 双缓冲驻留。`,
          suggestion: '适度缩减单次 L1 驻留块或按需释放 L1→L0A/L0B。',
          targetCore: cid,
          targetLane: 1
        });
      }
    }

    // 5. VECTOR 单元 (AIV1 / AIV2 利用率与双核对称度)
    const hasVecWork = cv.aivCombinedPct > 0.5;
    const vecPeakPct = Math.max(coreAnalysis.laneUtilPct[7] || 0, coreAnalysis.laneUtilPct[11] || 0);
    if (hasVecWork && vecPeakPct < T.vectorUtilMinPct) {
      const crit = vecPeakPct < T.vectorUtilCritPct;
      alerts.push({
        id: 'hw.vector.util',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'VECTOR',
        severity: crit ? 'critical' : 'warn',
        metricName: 'Vector 算力利用率',
        actualText: `${vecPeakPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.vectorUtilMinPct}% 阈值`,
        unit: `${tag} · VECTOR`,
        title: `Vector 利用率低（${vecPeakPct.toFixed(1)}%）`,
        detail: `AIV1=${cv.aiv1ActivePct.toFixed(1)}% · AIV2=${cv.aiv2ActivePct.toFixed(1)}%，向量核未饱和。`,
        suggestion: '提升向量指令 256B 满宽发射率，减少尾块与标量分支。',
        targetCore: cid,
        targetLane: 7
      });
    }
    const aivDiff = Math.abs(cv.aiv1ActivePct - cv.aiv2ActivePct);
    const aivSymmetryPct = Math.max(0, 100 - aivDiff);
    if (hasVecWork && aivSymmetryPct < T.aivSymmetryMinPct) {
      alerts.push({
        id: 'hw.vector.symmetry',
        coreId: cid,
        category: 'hardware',
        hwUnit: 'VECTOR',
        severity: aivSymmetryPct < 80 ? 'critical' : 'warn',
        metricName: 'AIV1/AIV2 对称度',
        actualText: `${aivSymmetryPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.aivSymmetryMinPct}% 阈值`,
        unit: `${tag} · AIV1/AIV2`,
        title: `AIV1/2 对称度低（${aivSymmetryPct.toFixed(1)}%）`,
        detail: `AIV1=${cv.aiv1ActivePct.toFixed(1)}% vs AIV2=${cv.aiv2ActivePct.toFixed(1)}%，双向量核切分不均。`,
        suggestion: '按行/列均分 AIV1 与 AIV2 的 UB Tile 负载。',
        targetCore: cid,
        targetLane: cv.aiv1ActivePct > cv.aiv2ActivePct ? 7 : 11
      });
    }

    // ===================== B. 流水告警 (流水断连1..N + 掩盖率 / 空泡 / 并发度 / 多核均衡) =====================

    // B1. Concrete Pipeline Breaks (断连1, 断连2, ...) detected directly on timeline gaps
    const pipeBreaks = detectPipelineBreaks(coreAnalysis, spanUs);
    pipeBreaks.forEach((bk, idx) => {
      const continuityPct = Math.max(0, 100 - bk.gapPct);
      const minContPct = +(100 - T.pipeBreakGapPct).toFixed(1);
      alerts.push({
        id: `pipe.break.${idx + 1}`,
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: bk.gapPct >= 10 ? 'critical' : 'warn',
        metricName: `${bk.laneName} 流水连续率`,
        actualText: `空断 ${bk.gapUs.toFixed(2)}μs (连续率 ${continuityPct.toFixed(1)}%)`,
        thresholdText: `低于 ${minContPct}% 阈值`,
        unit: `断连${idx + 1} · ${bk.laneName}`,
        title: `${bk.laneName} 空断 ${bk.gapUs.toFixed(2)}μs`,
        detail: `@${bk.startUs.toFixed(2)}→${bk.endUs.toFixed(2)}μs（${bk.prevOp}→${bk.nextOp}），连续率 ${continuityPct.toFixed(1)}%。`,
        suggestion: `提前预取上一级搬运或放宽 ${bk.startUs.toFixed(2)}μs 处 WaitFlag。`,
        targetCore: cid,
        targetLane: bk.laneId,
        jumpTimeUs: bk.startUs + bk.gapUs * 0.5,
        breakStartUs: bk.startUs,
        breakEndUs: bk.endUs
      });
    });

    // B2. 流水掩盖率 (Overlap Ratio)
    const overlapPct = coreAnalysis.bound.overlapRatioPct;
    if (overlapPct < T.overlapMinPct) {
      alerts.push({
        id: 'pipe.overlap',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: overlapPct < T.overlapCritPct ? 'critical' : 'warn',
        metricName: '流水掩盖率',
        actualText: `${overlapPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.overlapMinPct}% 阈值`,
        unit: `${tag} · 流水掩盖`,
        title: `流水掩盖率偏低（${overlapPct.toFixed(1)}%）`,
        detail: `搬运与计算重叠不足，主瓶颈为 ${coreAnalysis.bound.bottleneckPipe}。`,
        suggestion: '开启 Ping-Pong 双缓冲，提前 1~2 拍预取下一 Tile。',
        targetCore: cid,
        targetLane: 0
      });
    }

    // B3. 有效执行占比 (100 - Sync/SSBuf 空泡)
    const effectiveExecPct = Math.max(0, 100 - cv.syncWaitPct);
    if (effectiveExecPct < T.effectiveExecMinPct) {
      alerts.push({
        id: 'pipe.sync_bubble',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: effectiveExecPct < T.effectiveExecCritPct ? 'critical' : 'warn',
        metricName: '有效执行占比(非空泡)',
        actualText: `${effectiveExecPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.effectiveExecMinPct}% 阈值`,
        unit: `${tag} · 同步空泡`,
        title: `有效执行占比低（空泡 ${cv.syncWaitPct.toFixed(1)}%）`,
        detail: `WaitFlag / SSBuf 核间同步间隙较多，导致计算单元空等。`,
        suggestion: '放宽细粒度同步点，改为基于 Ping-Pong 槽位的异步同步。',
        targetCore: cid,
        targetLane: 5
      });
    }

    // B4. 核内多通道并发度
    const totalPipeDurUs = coreAnalysis.laneDurUs.reduce((s, d) => s + d, 0);
    const concurrency = totalPipeDurUs / spanUs;
    if (concurrency < T.concurrencyMin) {
      alerts.push({
        id: 'pipe.concurrency',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: concurrency < 1.3 ? 'critical' : 'warn',
        metricName: '核内流水并发度',
        actualText: `${concurrency.toFixed(2)}×`,
        thresholdText: `低于 ${T.concurrencyMin}× 阈值`,
        unit: `${tag} · 流水并发`,
        title: `核内并发度低（${concurrency.toFixed(2)}×）`,
        detail: `平均仅 ${concurrency.toFixed(2)} 条通道并行工作，存在串行依赖链。`,
        suggestion: '跨迭代交错排程 MTE2/MTE1/Cube/FixP/Vector 阶段。',
        targetCore: cid,
        targetLane: 2
      });
    }

    // B5. 多核负载均衡与木桶尾核效率
    if (c.loadBalancePct < T.loadBalanceMinPct) {
      alerts.push({
        id: 'pipe.load_balance',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: c.loadBalancePct < 78 ? 'critical' : 'warn',
        metricName: '多核负载均衡度',
        actualText: `${c.loadBalancePct.toFixed(1)}%`,
        thresholdText: `低于 ${T.loadBalanceMinPct}% 阈值`,
        unit: `${tag} · 多核均衡`,
        title: `多核均衡度低（${c.loadBalancePct.toFixed(1)}%）`,
        detail: `最慢核 Core #${c.criticalCoreId} ${c.maxCycles.toLocaleString()} cyc vs 均值 ${c.avgCycles.toLocaleString()} cyc。`,
        suggestion: `调整 Block 切分，将 Core #${c.criticalCoreId} 冗余分块均摊至轻载核。`,
        targetCore: c.criticalCoreId
      });
    }
    const tailEffPct = Math.max(0, 100 - c.tailLossPct);
    if (cid === c.criticalCoreId && tailEffPct < T.tailEffMinPct) {
      alerts.push({
        id: 'pipe.tail_core',
        coreId: cid,
        category: 'pipeline',
        hwUnit: 'PIPELINE',
        severity: tailEffPct < 82 ? 'critical' : 'warn',
        metricName: '木桶核尾核效率',
        actualText: `${tailEffPct.toFixed(1)}%`,
        thresholdText: `低于 ${T.tailEffMinPct}% 阈值`,
        unit: `${tag} · 木桶拖尾`,
        title: `木桶核拖尾损耗（${c.tailLossPct.toFixed(1)}%）`,
        detail: `${tag} 高于阵列均值 +${deltaPct.toFixed(1)}%，直接拉长整体时延。`,
        suggestion: '拆解尾波大 Tile（如 Split-K / 尾块均摊）。',
        targetCore: cid
      });
    }

    // Assign realistic chronological trigger timestamps (triggerUs) so alerts roll smoothly with the timeline
    const laneTimes = (laneIds) => {
      const ts = [];
      for (const lid of laneIds) {
        for (const e of (coreAnalysis.byLane[lid] || [])) ts.push(e.startUs);
      }
      ts.sort((a, b) => a - b);
      return ts;
    };
    const pickTs = (ts, frac, fallback) => {
      if (!ts.length) return fallback;
      const idx = Math.min(ts.length - 1, Math.max(0, Math.floor(ts.length * frac)));
      return ts[idx];
    };
    const ubTs = laneTimes([6, 7, 8, 10, 11, 12]);
    const mteTs = laneTimes([0, 1, 6, 8, 10, 12]);
    const scaTs = laneTimes([5, 9, 13]);
    const cubeTs = laneTimes([1, 2]);
    const vecTs = laneTimes([7, 11]);
    const unitRank = { UB: 0, MTE: 0, SCALAR: 0, CUBE: 0, VECTOR: 0, PIPELINE: 0 };

    for (const a of alerts) {
      if (a.breakStartUs != null) {
        a.triggerUs = a.breakStartUs;
      } else {
        const rank = unitRank[a.hwUnit] || 0;
        unitRank[a.hwUnit] = rank + 1;
        const frac = Math.min(0.85, 0.12 + rank * 0.28);
        if (a.hwUnit === 'UB') a.triggerUs = pickTs(ubTs, frac, spanUs * frac);
        else if (a.hwUnit === 'MTE') a.triggerUs = pickTs(mteTs, frac, spanUs * frac);
        else if (a.hwUnit === 'SCALAR') a.triggerUs = pickTs(scaTs, frac, spanUs * frac);
        else if (a.hwUnit === 'CUBE') a.triggerUs = pickTs(cubeTs, frac, spanUs * frac);
        else if (a.hwUnit === 'VECTOR') a.triggerUs = pickTs(vecTs, frac, spanUs * frac);
        else a.triggerUs = spanUs * Math.min(0.92, 0.30 + rank * 0.16);
      }
    }

    return alerts;
  }

  /**
   * Generate structured plain-text diagnostic alert report for Agent automated optimization iterations.
   */
  function formatAgentAlertReport(opts) {
    const o = opts || {};
    const cid = Number(o.coreId || 0);
    const coreLabel = 'core' + String(cid).padStart(2, '0');
    const c = o.globalAnalysis ? o.globalAnalysis.cores : null;
    const ca = o.coreAnalysis || null;
    const alerts = o.alerts || [];
    const hwAlerts = alerts.filter(a => a.category === 'hardware');
    const pipeAlerts = alerts.filter(a => a.category === 'pipeline');

    const lines = [];
    lines.push(`[NPU_DIAGNOSTIC_REPORT]`);
    lines.push(
      `Operator: ${o.opName || 'Unknown'} | Version: ${o.versionLabel || 'B'} | Core: ${coreLabel}` +
      (c ? ` (${c.activeCount}/32 active, ${Math.round(c.cycles[cid] || 0).toLocaleString()} cycles, Balance=${c.loadBalancePct.toFixed(1)}%)` : '') +
      (ca ? ` | Bound: ${ca.bound.category} (${ca.bound.bottleneckPipe})` : '')
    );

    // Optional A/B comparison diff section for Agent iteration loops
    if (o.compareA && Array.isArray(o.compareA.alerts)) {
      const aList = o.compareA.alerts;
      const keyOf = (x) => (x.id && x.id.startsWith('pipe.break.')) ? `break:${x.metricName}` : x.id;
      const aKeys = new Set(aList.map(keyOf));
      const bKeys = new Set(alerts.map(keyOf));
      const resolved = aList.filter(x => !bKeys.has(keyOf(x)));
      const regressed = alerts.filter(x => !aKeys.has(keyOf(x)));
      const persisting = alerts.filter(x => aKeys.has(keyOf(x)));
      const aHw = aList.filter(x => x.category === 'hardware').length;
      const aPipe = aList.filter(x => x.category === 'pipeline').length;
      lines.push('');
      lines.push(`[AB_ALERT_DIFF]`);
      lines.push(
        `Baseline ${o.compareA.versionLabel || 'A'} (HW=${aHw}, PIPE=${aPipe}) -> Current ${o.versionLabel || 'B'} (HW=${hwAlerts.length}, PIPE=${pipeAlerts.length}) | 已消除=${resolved.length}, 新增=${regressed.length}, 持续=${persisting.length}`
      );
      if (resolved.length) lines.push(`- [已消除] ${resolved.map(x => `[${x.hwUnit}] ${x.title}`).join('; ')}`);
      if (regressed.length) lines.push(`- [新增告警] ${regressed.map(x => `[${x.hwUnit}] ${x.title} (${x.thresholdText})`).join('; ')}`);
      if (persisting.length) lines.push(`- [持续存在] ${persisting.map(x => `[${x.hwUnit}] ${x.title}`).join('; ')}`);
    }

    lines.push('');
    lines.push(`[HARDWARE_ALERTS] (按硬件单元分组 · 共 ${hwAlerts.length} 项)`);
    if (!hwAlerts.length) {
      lines.push(`- [OK] ${coreLabel} 所有硬件单元（MTE/SCALAR/CUBE/VECTOR/UB/L1）指标均满足阈值要求。`);
    } else {
      for (const unit of HW_UNIT_ORDER) {
        const group = hwAlerts.filter(a => a.hwUnit === unit);
        for (const a of group) {
          lines.push(`- [${a.severity.toUpperCase()}][${unit}] ${a.metricName} = ${a.actualText} (${a.thresholdText}) | ${a.detail} | 建议: ${a.suggestion}`);
        }
      }
    }

    lines.push('');
    lines.push(`[PIPELINE_ALERTS] (流水调度与并行 · 共 ${pipeAlerts.length} 项)`);
    if (!pipeAlerts.length) {
      lines.push(`- [OK] ${coreLabel} 流水掩盖、并发度与多核均衡均满足阈值要求。`);
    } else {
      for (const a of pipeAlerts) {
        lines.push(`- [${a.severity.toUpperCase()}][PIPELINE] ${a.metricName} = ${a.actualText} (${a.thresholdText}) | ${a.detail} | 建议: ${a.suggestion}`);
      }
    }

    const prioritized = [
      ...alerts.filter(a => a.severity === 'critical'),
      ...alerts.filter(a => a.severity === 'warn')
    ];
    if (prioritized.length) {
      lines.push('');
      lines.push(`[AGENT_ITERATION_ACTIONS]`);
      prioritized.slice(0, 6).forEach((a, idx) => {
        const p = a.severity === 'critical' ? 'P0' : 'P1';
        const cat = a.category === 'hardware' ? `HW:${a.hwUnit}` : 'PIPE';
        lines.push(`${idx + 1}. [${p}][${cat}] ${a.title} -> ${a.suggestion}`);
      });
    }
    return lines.join('\n');
  }

  /**
   * Evaluate per-core AIC / V0(AIV1) / V1(AIV2) utilization & alert summaries across all 32 AI Cores.
   */
  function diagnoseAllCoresAlerts(rawVersion, globalAnalysis, coreCount) {
    const byCore = [];
    for (let cid = 0; cid < 32; cid++) {
      const pVer = projectCoreVersion(rawVersion, cid, coreCount);
      const cAn = analyzeVersion(pVer, { coreCount: 32, selectedCore: cid });
      const alerts = diagnoseCoreHardwareAlerts(cAn, globalAnalysis, pVer, cid);
      const hwAlerts = alerts.filter(a => a.category === 'hardware');
      const pipeAlerts = alerts.filter(a => a.category === 'pipeline');
      const hasCrit = alerts.some(a => a.severity === 'critical');
      const hasWarn = alerts.some(a => a.severity === 'warn');
      const aicBase = pVer.isCoreIdle ? 0 : cAn.cv.aicActivePct;
      const v0Base = pVer.isCoreIdle ? 0 : cAn.cv.aiv1ActivePct;
      const v1Base = pVer.isCoreIdle ? 0 : cAn.cv.aiv2ActivePct;
      byCore.push({
        coreId: cid,
        isIdle: pVer.isCoreIdle,
        cycles: pVer.selectedCoreCycles,
        aicPct: aicBase,
        v0Pct: v0Base,
        v1Pct: v1Base,
        hwCount: hwAlerts.length,
        pipeCount: pipeAlerts.length,
        severity: pVer.isCoreIdle ? 'idle' : (hasCrit ? 'critical' : (hasWarn ? 'warn' : 'ok')),
        alerts
      });
    }
    return byCore;
  }

  /**
   * Backward-compatible global wrapper (delegates to selected core or critical core).
   */
  function diagnoseHardwareAlerts(analysis, version) {
    const cid = analysis.cores.selectedCore >= 0 ? analysis.cores.selectedCore : Math.max(0, analysis.cores.criticalCoreId);
    const pVer = projectCoreVersion(version, cid, analysis.cores.count || 32);
    return diagnoseCoreHardwareAlerts(analysis, analysis, pVer, cid);
  }

  return {
    SCHEMA_VERSION: '2.0',
    LANES,
    DEFAULT_FREQ_GHZ,
    TENSOR_ROLE_COLORS,
    ALERT_THRESHOLDS,
    HW_UNIT_ORDER,
    fmtBytes,
    unionDuration,
    buildCoreCycles,
    projectCoreVersion,
    diagnoseCoreHardwareAlerts,
    diagnoseAllCoresAlerts,
    diagnoseHardwareAlerts,
    formatAgentAlertReport,
    analyzeVersion,
    sampleAtTime,
    normalizeIR
  };
});
