(function (root, factory) {
  root.PipelineView = factory(root.ArchProfiles, root.PipelineIR);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles, PipelineIR) {
  'use strict';

  const LANES = PipelineIR.LANES;
  const ARCH = ArchProfiles.SIMPLIFIED_DATAFLOW;
  const TOP_PAD = 6, ROW_H = 22, GROUP_GAP = 7, BOT_PAD = 6;
  const LANE_Y = LANES.map((_, i) => TOP_PAD + i * ROW_H + (i >= 6 ? GROUP_GAP : 0) + (i >= 10 ? GROUP_GAP : 0));
  const TRACK_H = LANE_Y[LANES.length - 1] + ROW_H + BOT_PAD;

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(10, Math.round(rect.width));
    const h = Math.max(10, Math.round(rect.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawRoundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function samplePolyline(pts, t) {
    let total = 0;
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dy = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dy);
      segs.push({ len, p0: pts[i], p1: pts[i + 1] });
      total += len;
    }
    if (total <= 0) return { x: pts[0][0], y: pts[0][1] };
    let target = Math.max(0, Math.min(1, t)) * total;
    for (const s of segs) {
      if (target <= s.len || s === segs[segs.length - 1]) {
        const r = s.len > 0 ? target / s.len : 0;
        return { x: s.p0[0] + (s.p1[0] - s.p0[0]) * r, y: s.p0[1] + (s.p1[1] - s.p0[1]) * r };
      }
      target -= s.len;
    }
    return { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] };
  }

  function drawPolylineArrow(ctx, pts, color, width, headLen, bidirectional) {
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();

    const drawHead = (from, to) => {
      const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
      const hl = headLen || 6.5;
      ctx.beginPath();
      ctx.moveTo(to[0], to[1]);
      ctx.lineTo(to[0] - hl * Math.cos(a - 0.44), to[1] - hl * Math.sin(a - 0.44));
      ctx.lineTo(to[0] - hl * Math.cos(a + 0.44), to[1] - hl * Math.sin(a + 0.44));
      ctx.closePath();
      ctx.fill();
    };
    drawHead(pts[pts.length - 2], pts[pts.length - 1]);
    if (bidirectional) drawHead(pts[1], pts[0]);
    ctx.restore();
  }

  /**
   * Pipeline View (Google M3):
   * - Top: Unified 32-Core Horizontal AI Core Overview + Runtime Stats + Hardware Unit Alerts
   * - Bottom-Left: Detailed AIC + AIV1 + AIV2 separated Intra-Core Architecture (single OR A/B dual)
   * - Bottom-Right: Tightly-fitted 14-Lane Instruction Pipeline for the selected AI Core
   */
  function create(host) {
    const simpleHitBoxes = { A: [], B: [] };
    let coreBarHits = [];
    let dragState = null;
    let cachedAnA = null;
    let cachedAnB = null;
    let projVerA = null;
    let projVerB = null;
    let lastChipKey = '';

    function fmtCycles(c) {
      if (c >= 1e6) return (c / 1e6).toFixed(2) + 'M';
      if (c >= 1e3) return (c / 1e3).toFixed(1) + 'K';
      return String(Math.round(c));
    }

    function fmtTime(us) {
      return host.fmtTime(us);
    }

    function isDualCompare() {
      return Boolean(host.state.pipeCompareMode && host.state.verA !== host.state.verB);
    }

    function getProjectedVersions() {
      const cid = host.state.selectedCore;
      const cnt = host.state.coreCount;
      projVerA = PipelineIR.projectCoreVersion(host.getVerA(), cid, cnt);
      projVerB = PipelineIR.projectCoreVersion(host.getVerB(), cid, cnt);
      return { projVerA, projVerB };
    }

    /**
     * Compute a tight timeline span with minimal trailing blank space (~1.5% margin).
     */
    function computeTightSpan() {
      const { projVerA: pA, projVerB: pB } = getProjectedVersions();
      const maxOf = (v) => v.events.reduce((m, e) => Math.max(m, e.startUs + e.durUs), 0);
      const endA = maxOf(pA);
      const endB = maxOf(pB);
      let activeEnd = 0;
      if (isDualCompare()) activeEnd = Math.max(endA, endB);
      else activeEnd = host.state.pipeActiveVer === 'A' ? endA : endB;
      if (activeEnd <= 0.01) {
        const rawActive = host.state.pipeActiveVer === 'A' ? host.getVerA() : host.getVerB();
        activeEnd = rawActive.traceSpanUs || rawActive.formalUs || 10;
      }
      return activeEnd * 1.015;
    }

    // -----------------------------------------------------------------------
    // 1. Slow Path: Top 32-Core AI Core Overview + Hardware Alerts + Lanes
    // -----------------------------------------------------------------------
    function renderOverview() {
      const state = host.state;
      const { projVerA: pA, projVerB: pB } = getProjectedVersions();
      const range = state.rangeSelection;
      const winOpts = {
        coreCount: 32, // Standardized 32-core horizontal layout
        selectedCore: state.selectedCore,
        winStart: range ? range[0] : null,
        winEnd: range ? range[1] : null
      };

      // Global multi-core analysis uses full version core cycles; per-core lane stats use projected core
      const rawVer = state.pipeActiveVer === 'A' ? host.getVerA() : host.getVerB();
      const globalAn = PipelineIR.analyzeVersion(rawVer, winOpts);
      cachedAnA = PipelineIR.analyzeVersion(pA, winOpts);
      cachedAnB = PipelineIR.analyzeVersion(pB, winOpts);
      const coreAn = state.pipeActiveVer === 'A' ? cachedAnA : cachedAnB;

      // Range selection notice
      const rangeBanner = document.getElementById('pipeRangeBanner');
      if (rangeBanner) {
        if (coreAn.isWindowed) {
          rangeBanner.hidden = false;
          document.getElementById('pipeRangeText').textContent =
            `Core #${state.selectedCore} 局部窗口统计: ${fmtTime(range[0])} — ${fmtTime(range[1])} (${fmtCycles(coreAn.spanCycles)} cyc)`;
        } else {
          rangeBanner.hidden = true;
        }
      }

      // Selected core tags across page
      const c = globalAn.cores;
      const selCyc = c.cycles[state.selectedCore] || 0;
      const deltaVsAvg = c.avgCycles > 0 && selCyc > 0 ? ((selCyc - c.avgCycles) / c.avgCycles) * 100 : 0;
      const selBadgeText = selCyc > 0 ? `Core #${state.selectedCore} · ${fmtCycles(selCyc)} cyc` : `Core #${state.selectedCore} · 空闲`;
      const b1 = document.getElementById('selectedCoreBadge');
      const b2 = document.getElementById('simpleCoreTag');
      const b3 = document.getElementById('pipeCoreTag');
      if (b1) b1.textContent = '当前选中：' + selBadgeText;
      if (b2) b2.textContent = `Core #${state.selectedCore}`;
      if (b3) b3.textContent = `Core #${state.selectedCore}`;

      // Runtime KPI Strip (AI Core overall + selected single core)
      const utilPct = (c.activeCount / 32) * 100;
      const selUs = selCyc / ((rawVer.freqGhz || 1.65) * 1000);
      document.getElementById('ovCyclesSummary').innerHTML = `
        <div class="akpi">
          <small>活跃 AI Core</small>
          <b class="mono ${utilPct >= 85 ? 'good' : (utilPct >= 50 ? 'warn' : 'danger')}">${c.activeCount} / 32</b>
          <span class="sub">阵列利用率 ${utilPct.toFixed(1)}%</span>
        </div>
        <div class="akpi">
          <small>Max Cycles (木桶)</small>
          <b class="mono danger">${fmtCycles(c.maxCycles)}</b>
          <span class="sub">最慢核 Core #${c.criticalCoreId >= 0 ? c.criticalCoreId : 0}</span>
        </div>
        <div class="akpi">
          <small>Avg / Min Cycles</small>
          <b class="mono">${fmtCycles(c.avgCycles)}</b>
          <span class="sub">Min ${fmtCycles(c.minCycles)}</span>
        </div>
        <div class="akpi">
          <small>多核负载均衡</small>
          <b class="mono ${c.loadBalancePct >= 88 ? 'good' : 'warn'}">${c.loadBalancePct.toFixed(1)}%</b>
          <span class="sub">拖尾损耗 ${c.tailLossPct.toFixed(1)}%</span>
        </div>
        <div class="akpi focus">
          <small>当前单核 Core #${state.selectedCore}</small>
          <b class="mono">${selCyc > 0 ? fmtCycles(selCyc) : '空闲 (0)'}</b>
          <span class="sub">${selCyc > 0 ? `${selUs.toFixed(2)} μs (${deltaVsAvg >= 0 ? '+' : ''}${deltaVsAvg.toFixed(1)}% vs 均值)` : '未分配计算任务'}</span>
        </div>
        <div class="akpi">
          <small>单核主导特征</small>
          <b class="mono" style="font-size:13px">${selCyc > 0 ? escHtml(coreAn.bound.category) : 'Idle'}</b>
          <span class="sub">${selCyc > 0 ? `掩盖率 ${coreAn.bound.overlapRatioPct.toFixed(0)}% · ${escHtml(coreAn.bound.bottleneckPipe)}` : '点击活跃核查看流水'}</span>
        </div>
      `;

      // 32-Core Horizontal Distribution Chart + Clickable 32-Slot Selector
      renderCoreCyclesChart(c, state.selectedCore, state.coreCount);
      renderCoreSelectorStrip(c, state.selectedCore, state.coreCount);

      // Hardware Unit Alerts
      const alerts = PipelineIR.diagnoseHardwareAlerts(globalAn, rawVer);
      const critCnt = alerts.filter(a => a.severity === 'critical').length;
      const warnCnt = alerts.filter(a => a.severity === 'warn').length;
      const alertBadge = document.getElementById('hwAlertsBadge');
      if (alertBadge) {
        if (critCnt > 0) { alertBadge.className = 'pill warn'; alertBadge.style.background = '#fce8e6'; alertBadge.style.color = '#c5221f'; alertBadge.textContent = `严重 ${critCnt} · 警告 ${warnCnt}`; }
        else if (warnCnt > 0) { alertBadge.className = 'pill warn'; alertBadge.style.background = ''; alertBadge.style.color = ''; alertBadge.textContent = `${warnCnt} 项告警`; }
        else { alertBadge.className = 'pill good'; alertBadge.style.background = ''; alertBadge.style.color = ''; alertBadge.textContent = '运行健康'; }
      }
      const alertsList = document.getElementById('hwAlertsList');
      if (alertsList) {
        alertsList.innerHTML = alerts.map((a, idx) => `
          <button type="button" class="alert-item ${a.severity}" data-alert-idx="${idx}" title="点击定位关联核或硬件通道">
            <div class="alert-top">
              <span class="alert-unit">${escHtml(a.unit)}</span>
              <span>${escHtml(a.title)}</span>
            </div>
            <div class="alert-detail">${escHtml(a.detail)}</div>
          </button>
        `).join('');
        alertsList.querySelectorAll('[data-alert-idx]').forEach(btn => {
          btn.onclick = () => {
            const a = alerts[Number(btn.dataset.alertIdx)];
            if (!a) return;
            if (a.targetCore != null && a.targetCore >= 0) {
              host.selectCore(a.targetCore);
            } else if (a.targetLane != null) {
              host.state.focusedLane = host.state.focusedLane === a.targetLane ? -1 : a.targetLane;
              host.renderStructure();
            }
          };
        });
      }
    }

    function renderCoreCyclesChart(coreData, selectedCore, maxAvailCores) {
      const canvas = document.getElementById('ovCyclesCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const n = 32;
      const cycles = Array.from({ length: n }, (_, i) => (i < maxAvailCores ? (coreData.cycles[i] || 0) : 0));
      const maxVal = Math.max(1, coreData.maxCycles);
      const padL = 6, padR = 6, padT = 10, padB = 6;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const gap = 3;
      const barW = Math.max(4, (plotW - gap * (n - 1)) / n);

      coreBarHits = [];

      // Subtle horizontal grid + Avg dashed line
      const avgY = padT + plotH * (1 - coreData.avgCycles / maxVal);
      ctx.save();
      ctx.strokeStyle = 'rgba(26,115,232,0.5)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(padL, avgY); ctx.lineTo(w - padR, avgY); ctx.stroke();
      ctx.fillStyle = '#1a73e8';
      ctx.font = '600 9.5px "Roboto Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText('Avg ' + fmtCycles(coreData.avgCycles), w - padR - 2, Math.max(padT + 9, avgY - 3));
      ctx.restore();

      for (let i = 0; i < n; i++) {
        const val = cycles[i];
        const x = padL + i * (barW + gap);
        const bh = val > 0 ? Math.max(4, (val / maxVal) * plotH) : 3;
        const y = padT + plotH - bh;
        const isCritical = i === coreData.criticalCoreId && val > 0;
        const isSel = i === selectedCore;
        const isSlow = val > coreData.avgCycles * 1.05;

        ctx.fillStyle = val <= 0 ? '#e0e3e7'
          : isSel ? '#1a73e8'
          : isCritical ? '#d93025'
          : isSlow ? '#f9ab00'
          : '#669df6';
        drawRoundRect(ctx, x, y, barW, bh, 3);
        ctx.fill();

        if (isSel) {
          ctx.strokeStyle = '#174ea6';
          ctx.lineWidth = 2;
          drawRoundRect(ctx, x - 1, Math.max(padT - 2, y - 1), barW + 2, bh + 2, 4);
          ctx.stroke();
        }
        coreBarHits.push({ idx: i, x, y: 0, w: barW + gap, h, val });
      }
    }

    function renderCoreSelectorStrip(coreData, selectedCore, maxAvailCores) {
      const strip = document.getElementById('coreSelectorStrip');
      if (!strip) return;
      strip.innerHTML = Array.from({ length: 32 }, (_, i) => {
        const val = i < maxAvailCores ? (coreData.cycles[i] || 0) : 0;
        const cls = [
          'core-pill-btn',
          val <= 0 ? 'idle' : (i === coreData.criticalCoreId ? 'critical' : 'active-core'),
          i === selectedCore ? 'selected' : ''
        ].filter(Boolean).join(' ');
        const tip = val > 0 ? `Core #${i}: ${val.toLocaleString()} cycles (点击切换)` : `Core #${i}: 空闲`;
        return `<button type="button" class="${cls}" data-core="${i}" title="${tip}">C${i}</button>`;
      }).join('');

      strip.querySelectorAll('[data-core]').forEach(btn => {
        btn.onclick = () => host.selectCore(Number(btn.dataset.core));
      });
    }

    function buildLaneDOM(trackKey, analysis, ver) {
      const labelsEl = document.getElementById('pipeLabels' + trackKey);
      const ratiosEl = document.getElementById('pipeRatios' + trackKey);
      const wrapEl = document.getElementById('pipeWrap' + trackKey);
      if (!labelsEl || !ratiosEl || !wrapEl) return;

      wrapEl.style.height = TRACK_H + 'px';
      labelsEl.style.height = TRACK_H + 'px';
      ratiosEl.style.height = TRACK_H + 'px';

      labelsEl.innerHTML = LANES.map((l, i) => `
        <div class="lane-lbl ${host.state.focusedLane === i ? 'focused' : ''}" data-lane="${i}" style="top:${LANE_Y[i]}px;height:${ROW_H}px" title="点击聚焦 ${escHtml(l.full)}">
          <span class="grp ${l.subcore.toLowerCase()}">${l.subcore}</span>
          <span class="dot" style="background:${l.color}"></span>
          <span class="name">${l.short}</span>
        </div>
      `).join('');

      const waitMode = host.state.ratioMode === 'wait';
      ratiosEl.innerHTML = LANES.map((l, i) => {
        const util = analysis.laneUtilPct[i] || 0;
        const dur = analysis.laneDurUs[i] || 0;
        const waitVal = ver.waitRatios && ver.waitRatios[i] != null ? ver.waitRatios[i] * 100 : null;
        const val = waitMode ? (waitVal != null ? waitVal : 0) : util;
        const txt = waitMode
          ? (waitVal != null ? waitVal.toFixed(1) + '%' : '—')
          : util.toFixed(1) + '%';
        return `
          <div class="lane-ratio" style="top:${LANE_Y[i]}px;height:${ROW_H}px" title="${escHtml(l.full)}: ${dur.toFixed(2)} μs">
            <div class="rbar"><i style="width:${Math.min(100, val).toFixed(1)}%;background:${l.color}"></i></div>
            <span class="rval mono">${txt}</span>
          </div>
        `;
      }).join('');

      labelsEl.querySelectorAll('.lane-lbl').forEach(el => {
        el.onclick = () => {
          const lid = Number(el.dataset.lane);
          host.state.focusedLane = host.state.focusedLane === lid ? -1 : lid;
          host.renderStructure();
        };
      });
    }

    function syncSimpleDataflowSlots() {
      const dual = isDualCompare();
      const stack = document.getElementById('pipeSimpleStack');
      const slotA = document.getElementById('pipeSimpleSlotA');
      const slotB = document.getElementById('pipeSimpleSlotB');
      const deltaEl = document.getElementById('pipeSimpleDelta');

      if (stack) stack.classList.toggle('dual', dual);
      if (slotA) slotA.hidden = !dual && host.state.pipeActiveVer !== 'A';
      if (slotB) slotB.hidden = !dual && host.state.pipeActiveVer !== 'B';

      const setSlotHead = (k, pVer, an) => {
        const badge = document.getElementById('pipeSimpleBadge' + k);
        const meta = document.getElementById('pipeSimpleMeta' + k);
        if (badge) badge.textContent = `版本 ${k} · ${pVer.shortLabel}`;
        if (meta && an) {
          meta.textContent = pVer.isCoreIdle
            ? `Core #${pVer.selectedCoreId} 空闲`
            : `Core #${pVer.selectedCoreId} · ${fmtCycles(pVer.selectedCoreCycles)} cyc · ${an.bound.category}`;
        }
      };
      setSlotHead('A', projVerA, cachedAnA);
      setSlotHead('B', projVerB, cachedAnB);

      if (deltaEl) {
        if (dual && cachedAnA && cachedAnB) {
          deltaEl.hidden = false;
          const dTime = projVerB.traceSpanUs - projVerA.traceSpanUs;
          const dCube = cachedAnB.laneUtilPct[2] - cachedAnA.laneUtilPct[2];
          const dV1 = cachedAnB.laneUtilPct[7] - cachedAnA.laneUtilPct[7];
          const dV2 = cachedAnB.laneUtilPct[11] - cachedAnA.laneUtilPct[11];
          const fmtD = (v, suffix, invertGood) => {
            const good = invertGood ? v <= 0 : v >= 0;
            return `<b class="${good ? 'good' : 'bad'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}${suffix}</b>`;
          };
          deltaEl.innerHTML = `
            <span>Core #${host.state.selectedCore} A→B 耗时 ${fmtD(dTime, 'μs', true)}</span>
            <span>Cube ${fmtD(dCube, '%', false)}</span>
            <span>AIV1 ${fmtD(dV1, '%', false)}</span>
            <span>AIV2 ${fmtD(dV2, '%', false)}</span>
          `;
        } else {
          deltaEl.hidden = true;
        }
      }
    }

    function renderStructure() {
      const state = host.state;
      renderOverview();
      syncSimpleDataflowSlots();

      const dual = isDualCompare();
      const blockA = document.getElementById('pipeTrackBlockA');
      const blockB = document.getElementById('pipeTrackBlockB');
      if (blockA) blockA.hidden = !dual && state.pipeActiveVer !== 'A';
      if (blockB) blockB.hidden = !dual && state.pipeActiveVer !== 'B';

      const setBanner = (k, pVer, an) => {
        const badge = document.getElementById('pipeBadge' + k);
        const stats = document.getElementById('pipeStats' + k);
        if (badge) badge.textContent = `版本 ${k} · ${pVer.shortLabel} · Core #${pVer.selectedCoreId}`;
        if (stats) {
          stats.innerHTML = pVer.isCoreIdle
            ? `<span>状态 <b>空闲 (0 cyc)</b></span>`
            : `
              <span>单核周期 <b>${fmtCycles(pVer.selectedCoreCycles)} cyc</b></span>
              <span>轨迹跨度 <b>${pVer.traceSpanUs.toFixed(2)} μs</b></span>
              <span>Cube <b>${an.laneUtilPct[2].toFixed(1)}%</b></span>
              <span>AIV1 / AIV2 <b>${an.laneUtilPct[7].toFixed(1)}% / ${an.laneUtilPct[11].toFixed(1)}%</b></span>
              <span>掩盖率 <b>${an.bound.overlapRatioPct.toFixed(0)}%</b></span>
            `;
        }
      };
      setBanner('A', projVerA, cachedAnA);
      setBanner('B', projVerB, cachedAnB);

      if (blockA && !blockA.hidden) buildLaneDOM('A', cachedAnA, projVerA);
      if (blockB && !blockB.hidden) buildLaneDOM('B', cachedAnB, projVerB);

      const selBar = document.getElementById('pipeSelectedInfo');
      if (selBar) {
        if (state.selectedEvent) {
          const ev = state.selectedEvent.ev;
          const lane = LANES[ev.laneId];
          const bytesTxt = PipelineIR.fmtBytes(ev.bytes);
          selBar.innerHTML = `已选：<b>${escHtml(lane.full)}</b> · <code>${escHtml(ev.opcode)}</code>${ev.tensorName ? ' · ' + escHtml(ev.tensorName) : ''}${bytesTxt ? ' (' + bytesTxt + ')' : ''}`;
        } else {
          selBar.textContent = '点击任意指令查看依赖；Shift+拖拽可框选局部区间重算统计';
        }
      }

      lastChipKey = '';
      renderFrame();
    }

    // -----------------------------------------------------------------------
    // 2. Fast 60fps Path: Detailed AIC + AIV1 + AIV2 Architecture + Timeline
    // -----------------------------------------------------------------------
    function renderDetailedDataflowCanvas(trackKey, pVer, an) {
      const canvas = document.getElementById('pipeSimpleCanvas' + trackKey);
      if (!canvas || !an || !pVer) return null;
      const slot = document.getElementById('pipeSimpleSlot' + trackKey);
      if (slot && slot.hidden) return null;

      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const snap = PipelineIR.sampleAtTime(pVer, state.playhead);
      const activeLaneSet = new Set(snap.active.map(e => e.laneId));

      const sc = Math.min((w - 8) / ARCH.width, (h - 8) / ARCH.height);
      const offX = (w - ARCH.width * sc) / 2;
      const offY = (h - ARCH.height * sc) / 2;

      ctx.save();
      ctx.translate(offX, offY);
      ctx.scale(sc, sc);

      // 1. Subcore Enclosures: AIC, AIV1, AIV2 (explicitly separated!)
      for (const scBox of ARCH.subcores) {
        const [x, y, bw, bh] = scBox.rect;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#dadce0';
        ctx.lineWidth = 1.3;
        drawRoundRect(ctx, x, y, bw, bh, 10);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = scBox.accent;
        ctx.font = '700 10.5px "Google Sans", "Segoe UI Variable Text", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(scBox.label, x + 10, y + 14);
        ctx.restore();
      }

      // 2. Datapaths (GM / On-Chip / Compute / Cross-Core Fusion FixP->UB1/2 & UB1/2<->L1 / SSBuf)
      for (const edge of ARCH.edges) {
        const pct = Math.max(...edge.lanes.map(l => an.laneUtilPct[l] || 0));
        const isLive = edge.lanes.some(l => activeLaneSet.has(l));
        const isFocused = edge.lanes.includes(state.focusedLane);
        const baseW = edge.group === 'sync' ? 1.3 : (1.4 + Math.min(2.8, (pct / 100) * 3.0));

        ctx.save();
        ctx.globalAlpha = isLive || isFocused ? 0.96 : (pct > 1 ? 0.56 : 0.24);
        if (isLive) { ctx.shadowColor = edge.color; ctx.shadowBlur = 7; }
        drawPolylineArrow(ctx, edge.points, edge.color, isLive ? baseW + 1.2 : baseW, isLive ? 7.5 : 5.5, edge.bidirectional);

        if (isLive) {
          const pt = samplePolyline(edge.points, (state.animPhase * 0.85) % 1);
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = edge.color;
          ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(pt.x, pt.y, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        }

        if (edge.label) {
          const mid = samplePolyline(edge.points, 0.5);
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 1;
          ctx.font = (isLive ? '700 ' : '600 ') + '8.5px "Roboto Mono", monospace';
          ctx.textAlign = 'center';
          const txt = isLive || pct > 1 ? `${edge.label} ${pct.toFixed(0)}%` : edge.label;
          const tw = ctx.measureText(txt).width + 6;
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          drawRoundRect(ctx, mid.x - tw / 2, mid.y - 6.5, tw, 12, 3);
          ctx.fill();
          ctx.fillStyle = isLive ? edge.color : '#5f6368';
          ctx.fillText(txt, mid.x, mid.y + 2.5);
        }
        ctx.restore();
      }

      // 3. Detailed Hardware Units
      const hits = [];
      const fills = {
        gm:      ['#e4f7fb', '#007b83', '#004d52'],
        buffer:  ['#fef7e0', '#e37400', '#7c3f00'],
        compute: ['#e6f4ea', '#1e8e3e', '#0d652d'],
        fixp:    ['#fce8e6', '#d93025', '#a50e0e'],
        vector:  ['#ede7f6', '#5e35b1', '#311b92'],
        scalar:  ['#f1f3f4', '#5f6368', '#3c4043'],
        sync:    ['#a50e0e', '#7f1d1d', '#ffffff']
      };

      for (const node of ARCH.nodes) {
        const [x, y, nw, nh] = node.rect;
        const pct = Math.max(...node.lanes.map(l => an.laneUtilPct[l] || 0));
        const isLive = node.lanes.some(l => activeLaneSet.has(l));
        const isFocused = node.lanes.includes(state.focusedLane);
        const [bg, stroke, fg] = fills[node.kind] || fills.scalar;

        ctx.save();
        if (isLive) { ctx.shadowColor = stroke; ctx.shadowBlur = 9; }
        ctx.fillStyle = bg;
        ctx.strokeStyle = isLive || isFocused ? stroke : '#bdc1c6';
        ctx.lineWidth = isLive || isFocused ? 2 : 1.1;
        drawRoundRect(ctx, x, y, nw, nh, 6);
        ctx.fill(); ctx.stroke();
        ctx.restore();

        // Utilization strip inside bottom of tall/wide units
        if (nh >= 34 && nw >= 54 && node.kind !== 'gm' && node.kind !== 'sync') {
          const bw = nw - 10;
          ctx.fillStyle = 'rgba(32,33,36,0.08)';
          drawRoundRect(ctx, x + 5, y + nh - 7, bw, 3.5, 2);
          ctx.fill();
          ctx.fillStyle = stroke;
          drawRoundRect(ctx, x + 5, y + nh - 7, bw * Math.min(1, pct / 100), 3.5, 2);
          ctx.fill();
        }

        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.font = (nh < 30 ? '700 9.5px' : '700 10.5px') + ' "Google Sans", "Segoe UI Variable Text", sans-serif';
        const cy = node.id === 'GM' ? y + nh / 2 : (y + (nh >= 50 ? nh * 0.40 : nh * 0.50));
        ctx.fillText(node.label, x + nw / 2, cy);

        if (node.sub && nh >= 32) {
          ctx.font = '500 8px "Roboto Mono", monospace';
          ctx.globalAlpha = node.kind === 'sync' ? 0.92 : 0.78;
          ctx.fillText(node.sub, x + nw / 2, cy + 11, nw - 6);
          ctx.globalAlpha = 1;
        }
        if (nh >= 64 && node.id !== 'GM') {
          ctx.fillStyle = stroke;
          ctx.font = '700 9.5px "Roboto Mono", monospace';
          ctx.fillText(pct.toFixed(1) + '%', x + nw / 2, cy + 24);
        }

        hits.push({ node, pct, x: offX + x * sc, y: offY + y * sc, w: nw * sc, h: nh * sc });
      }

      if (pVer.isCoreIdle) {
        ctx.fillStyle = 'rgba(248, 249, 250, 0.72)';
        ctx.fillRect(0, 0, ARCH.width, ARCH.height);
        ctx.fillStyle = '#5f6368';
        ctx.font = '600 15px "Google Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`Core #${pVer.selectedCoreId} 当前空闲（未分配指令）`, ARCH.width / 2, ARCH.height / 2);
      }

      simpleHitBoxes[trackKey] = hits;
      ctx.restore();
      return snap;
    }

    function renderRuler() {
      const canvas = document.getElementById('pipeRulerCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const { viewStart, viewEnd, playhead } = host.state;
      const span = Math.max(0.001, viewEnd - viewStart);
      const rawStep = span / Math.max(4, Math.floor(w / 95));
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;

      ctx.strokeStyle = '#dadce0';
      ctx.fillStyle = '#5f6368';
      ctx.font = '10px "Roboto Mono", monospace';
      ctx.textAlign = 'center';

      const first = Math.ceil(viewStart / step) * step;
      for (let t = first; t <= viewEnd + 1e-6; t += step) {
        const x = ((t - viewStart) / span) * w;
        ctx.beginPath(); ctx.moveTo(x, h - 7); ctx.lineTo(x, h); ctx.stroke();
        ctx.fillText(host.fmtTick(t, step), Math.max(20, Math.min(w - 20, x)), h - 10);
      }

      if (playhead >= viewStart && playhead <= viewEnd) {
        const px = ((playhead - viewStart) / span) * w;
        ctx.fillStyle = '#d93025';
        ctx.beginPath();
        ctx.moveTo(px, h); ctx.lineTo(px - 5, h - 8); ctx.lineTo(px + 5, h - 8);
        ctx.closePath(); ctx.fill();
      }
    }

    function renderMinimap() {
      const canvas = document.getElementById('pipeMinimapCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const ver = state.pipeActiveVer === 'A' ? projVerA : projVerB;
      if (!ver) return;
      const total = Math.max(0.001, state.totalSpan);

      for (const ev of ver.events) {
        const x = (ev.startUs / total) * w;
        const bw = Math.max(1.2, (ev.durUs / total) * w);
        const y = 3 + (ev.laneId / LANES.length) * (h - 6);
        ctx.fillStyle = LANES[ev.laneId].color;
        ctx.globalAlpha = 0.72;
        ctx.fillRect(x, y, bw, Math.max(1.5, (h - 6) / LANES.length));
      }
      ctx.globalAlpha = 1;

      const px = (state.playhead / total) * w;
      ctx.strokeStyle = '#d93025';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();

      const vp = document.getElementById('pipeMinimapViewport');
      if (vp) {
        vp.style.left = ((state.viewStart / total) * 100).toFixed(2) + '%';
        vp.style.width = Math.max(2, ((state.viewEnd - state.viewStart) / total) * 100).toFixed(2) + '%';
      }
      const spanEl = document.getElementById('pipeMinimapSpan');
      if (spanEl) spanEl.textContent = (((state.viewEnd - state.viewStart) / total) * 100).toFixed(0) + '%';
    }

    function renderTrackCanvas(trackKey, pVer) {
      const block = document.getElementById('pipeTrackBlock' + trackKey);
      if (block && block.hidden) return;
      const canvas = document.getElementById('pipeCanvas' + trackKey);
      if (!canvas || !pVer) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const { viewStart, viewEnd, playhead, focusedLane, selectedEvent, rangeSelection } = state;
      const span = Math.max(0.001, viewEnd - viewStart);
      const xOf = (t) => ((t - viewStart) / span) * w;

      for (let i = 0; i < LANES.length; i++) {
        const y = LANE_Y[i];
        ctx.fillStyle = i === focusedLane ? 'rgba(26, 115, 232, 0.08)' : (i % 2 === 0 ? '#ffffff' : '#f8f9fa');
        ctx.fillRect(0, y, w, ROW_H);
        if (i === 6 || i === 10) {
          ctx.fillStyle = '#e8eaed';
          ctx.fillRect(0, y - GROUP_GAP, w, GROUP_GAP);
        }
      }

      if (pVer.isCoreIdle) {
        ctx.fillStyle = '#80868b';
        ctx.font = '500 13px "Google Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`Core #${pVer.selectedCoreId} 当前空闲，无执行指令（点击顶部蓝色/红色活跃核查看流水）`, w / 2, h / 2);
        return;
      }

      const rawStep = span / Math.max(4, Math.floor(w / 95));
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
      ctx.strokeStyle = 'rgba(218,220,224,0.55)';
      ctx.lineWidth = 1;
      for (let t = Math.ceil(viewStart / step) * step; t <= viewEnd; t += step) {
        const gx = xOf(t);
        ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke();
      }

      if (rangeSelection) {
        const rx1 = Math.max(0, xOf(rangeSelection[0]));
        const rx2 = Math.min(w, xOf(rangeSelection[1]));
        if (rx2 > rx1) {
          ctx.fillStyle = 'rgba(26, 115, 232, 0.11)';
          ctx.fillRect(rx1, 0, rx2 - rx1, h);
          ctx.strokeStyle = 'rgba(26, 115, 232, 0.55)';
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(rx1, 0, rx2 - rx1, h);
          ctx.setLineDash([]);
        }
      }

      const byId = new Map();
      for (const ev of pVer.events) {
        byId.set(ev.id, ev);
        const eEnd = ev.startUs + ev.durUs;
        if (eEnd < viewStart || ev.startUs > viewEnd) continue;
        const x1 = Math.max(0, xOf(ev.startUs));
        const x2 = Math.min(w, xOf(eEnd));
        const bw = Math.max(1.8, x2 - x1);
        const y = LANE_Y[ev.laneId] + 2.5;
        const bh = ROW_H - 5;
        const lane = LANES[ev.laneId];
        const isSel = selectedEvent && selectedEvent.track === trackKey && selectedEvent.ev.id === ev.id;
        const isDim = focusedLane >= 0 && focusedLane !== ev.laneId;

        ctx.save();
        ctx.globalAlpha = isDim ? 0.22 : (ev.slot === 'PONG' ? 0.85 : 0.96);
        ctx.fillStyle = lane.color;
        drawRoundRect(ctx, x1, y, bw, bh, 3);
        ctx.fill();

        if (ev.stallCycles > 0 && bw > 6) {
          ctx.fillStyle = '#f9ab00';
          ctx.fillRect(x1, y, Math.min(4, bw * 0.25), bh);
        }
        if (isSel) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#202124';
          ctx.lineWidth = 2;
          drawRoundRect(ctx, x1 - 0.5, y - 0.5, bw + 1, bh + 1, 3.5);
          ctx.stroke();
        }
        if (bw >= 38) {
          ctx.globalAlpha = isDim ? 0.35 : 1;
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 9.5px "Roboto Mono", monospace';
          ctx.textAlign = 'left';
          const lbl = ev.opcode.length * 6 < bw - 6 ? ev.opcode : lane.short;
          ctx.fillText(lbl, x1 + 4, y + bh - 4);
        }
        ctx.restore();
      }

      if (selectedEvent && selectedEvent.track === trackKey && selectedEvent.ev.deps?.length) {
        const cur = selectedEvent.ev;
        const cx = xOf(cur.startUs);
        const cy = LANE_Y[cur.laneId] + ROW_H / 2;
        ctx.save();
        ctx.strokeStyle = '#d93025';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 3]);
        for (const dep of cur.deps) {
          const prev = byId.get(dep.fromId);
          if (!prev) continue;
          const px = xOf(prev.startUs + prev.durUs);
          const py = LANE_Y[prev.laneId] + ROW_H / 2;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.bezierCurveTo((px + cx) / 2, py, (px + cx) / 2, cy, cx, cy);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (dragState && dragState.trackKey === trackKey && dragState.mode === 'range') {
        const rx1 = Math.min(dragState.startX, dragState.curX);
        const rx2 = Math.max(dragState.startX, dragState.curX);
        ctx.fillStyle = 'rgba(26, 115, 232, 0.18)';
        ctx.fillRect(rx1, 0, rx2 - rx1, h);
        ctx.strokeStyle = '#1a73e8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(rx1, 0, rx2 - rx1, h);
      }

      if (playhead >= viewStart && playhead <= viewEnd) {
        const px = xOf(playhead);
        ctx.strokeStyle = '#d93025';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
      }
    }

    function renderFrame() {
      const state = host.state;
      const snapA = renderDetailedDataflowCanvas('A', projVerA, cachedAnA);
      const snapB = renderDetailedDataflowCanvas('B', projVerB, cachedAnB);
      const mainSnap = (state.pipeActiveVer === 'A' ? snapA : snapB) || snapB || snapA;

      renderTrackCanvas('A', projVerA);
      renderTrackCanvas('B', projVerB);
      renderRuler();
      renderMinimap();

      const ph = document.getElementById('pipePlayheadReadout');
      if (ph) ph.textContent = `t = ${fmtTime(state.playhead)}`;
      const winBadge = document.getElementById('pipeWindowBadge');
      if (winBadge) winBadge.textContent = `${fmtTime(state.viewStart)} — ${fmtTime(state.viewEnd)}`;
      const zr = document.getElementById('pipeZoomReadout');
      if (zr) zr.textContent = (state.totalSpan / Math.max(0.01, state.viewEnd - state.viewStart)).toFixed(1) + '×';

      const activeChips = document.getElementById('pipeSimpleChips');
      if (activeChips && mainSnap) {
        const activeLaneIds = [...new Set(mainSnap.active.map(e => e.laneId))].sort((a, b) => a - b);
        const key = activeLaneIds.join(',');
        if (key !== lastChipKey) {
          lastChipKey = key;
          if (!activeLaneIds.length) {
            activeChips.innerHTML = '<span class="muted-chip">当前时刻无活跃指令</span>';
          } else {
            activeChips.innerHTML = activeLaneIds.map(lid => {
              const lane = LANES[lid];
              return `<span class="live-chip" style="border-color:${lane.color};color:${lane.color}"><i style="background:${lane.color}"></i>${escHtml(lane.subcore)}·${escHtml(lane.short)}</span>`;
            }).join('');
          }
        }
      }
    }

    // -----------------------------------------------------------------------
    // 3. Interactions
    // -----------------------------------------------------------------------
    function hitTestTrack(trackKey, pVer, canvas, clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left, y = clientY - rect.top;
      const { viewStart, viewEnd } = host.state;
      const span = Math.max(0.001, viewEnd - viewStart);
      const tUs = viewStart + (x / Math.max(1, rect.width)) * span;

      let laneId = -1;
      for (let i = 0; i < LANES.length; i++) {
        if (y >= LANE_Y[i] && y <= LANE_Y[i] + ROW_H) { laneId = i; break; }
      }
      if (laneId < 0 || !pVer) return { tUs, ev: null, laneId: -1 };
      const tol = span * (3 / Math.max(100, rect.width));
      const ev = pVer.events.find(e => e.laneId === laneId && tUs >= e.startUs - tol && tUs <= e.startUs + e.durUs + tol) || null;
      return { tUs, ev, laneId };
    }

    function bindTrack(trackKey) {
      const canvas = document.getElementById('pipeCanvas' + trackKey);
      if (!canvas) return;
      const getVer = () => (trackKey === 'A' ? projVerA : projVerB);

      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
        host.zoomAround(ratio, e.deltaY < 0 ? 0.78 : 1.28);
      }, { passive: false });

      canvas.addEventListener('mousedown', (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const isRange = e.shiftKey || host.state.rangeSelectMode;
        const span = host.state.viewEnd - host.state.viewStart;
        const canPan = !isRange && span < host.state.totalSpan * 0.99;
        dragState = {
          trackKey, mode: isRange ? 'range' : (canPan ? 'pan' : 'scrub'),
          startX: x, curX: x, moved: false,
          origStart: host.state.viewStart, origEnd: host.state.viewEnd,
          width: Math.max(1, rect.width)
        };
      });

      window.addEventListener('mousemove', (e) => {
        if (!dragState || dragState.trackKey !== trackKey) return;
        const rect = canvas.getBoundingClientRect();
        const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        if (Math.abs(x - dragState.startX) > 4) dragState.moved = true;
        dragState.curX = x;
        if (dragState.mode === 'pan' && dragState.moved) {
          const dxRatio = (x - dragState.startX) / dragState.width;
          const span = dragState.origEnd - dragState.origStart;
          let ns = dragState.origStart - dxRatio * span;
          ns = Math.max(0, Math.min(host.state.totalSpan - span, ns));
          host.state.viewStart = ns; host.state.viewEnd = ns + span;
          renderFrame();
        } else if (dragState.mode === 'range') {
          renderTrackCanvas(trackKey, getVer());
        }
      });

      window.addEventListener('mouseup', (e) => {
        if (!dragState || dragState.trackKey !== trackKey) return;
        const ds = dragState;
        dragState = null;
        if (ds.mode === 'range' && ds.moved) {
          const span = host.state.viewEnd - host.state.viewStart;
          const t1 = host.state.viewStart + (Math.min(ds.startX, ds.curX) / ds.width) * span;
          const t2 = host.state.viewStart + (Math.max(ds.startX, ds.curX) / ds.width) * span;
          if (t2 - t1 > 0.02) {
            host.state.rangeSelection = [t1, t2];
            host.state.rangeSelectMode = false;
            document.getElementById('pipeRangeModeBtn')?.classList.remove('active');
            host.toast(`已框选局部统计窗口: ${fmtTime(t1)} — ${fmtTime(t2)}`);
            host.renderStructure();
          }
          return;
        }
        if (!ds.moved) {
          const hit = hitTestTrack(trackKey, getVer(), canvas, e.clientX, e.clientY);
          host.state.playhead = Math.max(0, Math.min(host.state.totalSpan, hit.tUs));
          host.state.pipeActiveVer = trackKey;
          if (hit.ev) {
            host.state.selectedEvent = { track: trackKey, ev: hit.ev };
            host.state.coreVer = trackKey;
          }
          host.renderStructure();
        }
      });

      canvas.addEventListener('mousemove', (e) => {
        if (dragState) return;
        const hit = hitTestTrack(trackKey, getVer(), canvas, e.clientX, e.clientY);
        if (hit.ev) {
          const ev = hit.ev;
          const lane = LANES[ev.laneId];
          const bytesTxt = PipelineIR.fmtBytes(ev.bytes);
          host.showTooltip(e.clientX, e.clientY, `
            <strong>Core #${host.state.selectedCore} · ${escHtml(lane.full)} · ${escHtml(ev.opcode)}</strong>
            ${ev.tensorName ? `<div class="tt-row"><span>数据归属</span><b>${escHtml(ev.tensorName)}${bytesTxt ? ' · ' + bytesTxt : ''}</b></div>` : ''}
            ${ev.bankGroup ? `<div class="tt-row"><span>BankGroup</span><b>${escHtml(ev.bankGroup)}</b></div>` : ''}
            <div class="tt-row"><span>起止时间</span><b>${fmtTime(ev.startUs)} → ${fmtTime(ev.startUs + ev.durUs)}</b></div>
            <div class="tt-row"><span>持续时长</span><b>${ev.durUs.toFixed(3)} μs (${ev.durCycle.toLocaleString()} cyc)</b></div>
            <div class="tt-row"><span>通路 / 槽位</span><b>${escHtml(ev.srcMem)} → ${escHtml(ev.dstMem)} · ${ev.slot}</b></div>
            ${ev.stallCycles ? `<div class="tt-row warn"><span>同步阻塞</span><b>${ev.stallCycles} cyc (${escHtml(ev.stallReason)})</b></div>` : ''}
            <div class="tt-hint">点击选中指令 · 双击跳转到独立「核内流水」页回放</div>
          `);
        } else {
          host.hideTooltip();
        }
      });

      canvas.addEventListener('mouseleave', () => host.hideTooltip());
      canvas.addEventListener('dblclick', (e) => {
        const hit = hitTestTrack(trackKey, getVer(), canvas, e.clientX, e.clientY);
        if (hit.ev) {
          host.state.playhead = hit.ev.startUs + hit.ev.durUs * 0.35;
          host.state.selectedEvent = { track: trackKey, ev: hit.ev };
          host.state.coreVer = trackKey;
          host.openCorePage();
        }
      });
    }

    function bindSimpleCanvas(trackKey) {
      const canvas = document.getElementById('pipeSimpleCanvas' + trackKey);
      if (!canvas) return;
      canvas.addEventListener('click', (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        const hit = (simpleHitBoxes[trackKey] || []).find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
        if (hit && hit.node.lanes.length) {
          const target = hit.node.lanes[0];
          host.state.focusedLane = host.state.focusedLane === target ? -1 : target;
          host.renderStructure();
        }
      });
      canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        const hit = (simpleHitBoxes[trackKey] || []).find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
        if (hit) {
          host.showTooltip(e.clientX, e.clientY, `
            <strong>Core #${host.state.selectedCore} · 版本 ${trackKey} · ${escHtml(hit.node.label)}</strong>
            <div class="tt-row"><span>${escHtml(hit.node.sub)}</span><b>${hit.pct.toFixed(1)}%</b></div>
            <div class="tt-hint">点击聚焦右侧对应指令泳道</div>
          `);
        } else {
          host.hideTooltip();
        }
      });
      canvas.addEventListener('mouseleave', () => host.hideTooltip());
    }

    function bindAll() {
      bindTrack('A');
      bindTrack('B');
      bindSimpleCanvas('A');
      bindSimpleCanvas('B');

      const coreCanvas = document.getElementById('ovCyclesCanvas');
      if (coreCanvas) {
        coreCanvas.addEventListener('click', (e) => {
          const rect = coreCanvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const hit = coreBarHits.find(b => x >= b.x && x <= b.x + b.w);
          if (hit) host.selectCore(hit.idx);
        });
        coreCanvas.addEventListener('mousemove', (e) => {
          const rect = coreCanvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const hit = coreBarHits.find(b => x >= b.x && x <= b.x + b.w);
          if (hit) {
            host.showTooltip(e.clientX, e.clientY, `
              <strong>AI Core #${hit.idx}</strong>
              <div class="tt-row"><span>执行周期</span><b>${hit.val > 0 ? hit.val.toLocaleString() + ' cycles' : '空闲 (0)'}</b></div>
              <div class="tt-hint">点击切换到 Core #${hit.idx} 的核内数据流与指令流水</div>
            `);
          } else host.hideTooltip();
        });
        coreCanvas.addEventListener('mouseleave', () => host.hideTooltip());
      }

      const mmWrap = document.getElementById('pipeMinimapWrap');
      if (mmWrap) {
        mmWrap.addEventListener('mousedown', (e) => {
          const rect = mmWrap.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          const span = host.state.viewEnd - host.state.viewStart;
          const center = ratio * host.state.totalSpan;
          const ns = Math.max(0, Math.min(host.state.totalSpan - span, center - span / 2));
          host.state.viewStart = ns; host.state.viewEnd = ns + span;
          renderFrame();
        });
      }
    }

    bindAll();
    return { computeTightSpan, renderStructure, renderFrame, render: renderStructure };
  }

  return { create };
});
