(function (root, factory) {
  root.PipelineView = factory(root.ArchProfiles, root.PipelineIR);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles, PipelineIR) {
  'use strict';

  const LANES = PipelineIR.LANES;
  const SIMPLE = ArchProfiles.SIMPLIFIED_DATAFLOW;
  const TOP_PAD = 6, ROW_H = 21, GROUP_GAP = 6, BOT_PAD = 6;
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

  function drawArrow(ctx, x1, y1, x2, y2, color, width, headLen) {
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const hl = headLen || 7;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - hl * Math.cos(angle - 0.45), y2 - hl * Math.sin(angle - 0.45));
    ctx.lineTo(x2 - hl * Math.cos(angle + 0.45), y2 - hl * Math.sin(angle + 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /**
   * Zero-jitter Pipeline View:
   * - `renderStructure()`: updates DOM cards, lane labels, ratio bars, A/B layout & delta badges
   *                        ONLY when dataset/version/range/selection changes.
   * - `renderFrame()`:     pure 60fps Canvas repaint (simplified dataflow A & B + timeline + ruler)
   *                        with ZERO DOM rebuilds and memoized chip updates.
   */
  function create(host) {
    const simpleHitBoxes = { A: [], B: [] };
    let coreBarHits = [];
    let dragState = null;
    let cachedAnA = null;
    let cachedAnB = null;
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

    // -----------------------------------------------------------------------
    // 1. Slow Path: Structure & Top 4-Card Multi-Core Overview (DOM updates)
    // -----------------------------------------------------------------------
    function renderOverview() {
      const state = host.state;
      const verA = host.getVerA();
      const verB = host.getVerB();
      const range = state.rangeSelection;
      const winOpts = {
        coreCount: state.coreCount,
        selectedCore: state.selectedCore,
        winStart: range ? range[0] : null,
        winEnd: range ? range[1] : null
      };
      cachedAnA = PipelineIR.analyzeVersion(verA, winOpts);
      cachedAnB = PipelineIR.analyzeVersion(verB, winOpts);
      const an = state.pipeActiveVer === 'A' ? cachedAnA : cachedAnB;

      const rangeBanner = document.getElementById('pipeRangeBanner');
      if (rangeBanner) {
        if (an.isWindowed) {
          rangeBanner.hidden = false;
          document.getElementById('pipeRangeText').textContent =
            `局部窗口统计: ${fmtTime(range[0])} — ${fmtTime(range[1])} (${fmtCycles(an.spanCycles)} cyc)`;
        } else {
          rangeBanner.hidden = true;
        }
      }

      // Card 1: Cycles & Load Balance
      const c = an.cores;
      document.getElementById('ovCyclesSummary').innerHTML = `
        <div class="ov-stat-row">
          <div><small>Max (木桶)</small><b class="mono danger">${fmtCycles(c.maxCycles)}</b></div>
          <div><small>Avg 均值</small><b class="mono">${fmtCycles(c.avgCycles)}</b></div>
          <div><small>负载均衡</small><b class="mono ${c.loadBalancePct >= 88 ? 'good' : 'warn'}">${c.loadBalancePct.toFixed(1)}%</b></div>
          <div><small>拖尾损耗</small><b class="mono ${c.tailLossPct <= 10 ? 'good' : 'danger'}">${c.tailLossPct.toFixed(1)}%</b></div>
        </div>
        <div class="ov-sub-meta">活跃 ${c.activeCount}/${c.count} 核 · 最慢核 <b>Core #${c.criticalCoreId >= 0 ? c.criticalCoreId : 0}</b> · 点击核柱切换焦点</div>
      `;
      renderCoreCyclesChart(c, state.selectedCore);

      // Card 2: C / V Load Ratio
      const cv = an.cv;
      document.getElementById('ovCvBody').innerHTML = `
        <div class="cv-bar-wrap" title="Cube (AIC) vs Vector (AIV) 相对负载占比">
          <div class="cv-seg cube" style="width:${cv.cSharePct.toFixed(1)}%"><span>C ${cv.cSharePct.toFixed(0)}%</span></div>
          <div class="cv-seg vec" style="width:${cv.vSharePct.toFixed(1)}%"><span>V ${cv.vSharePct.toFixed(0)}%</span></div>
        </div>
        <div class="cv-metrics-grid">
          <div class="cv-m"><i style="background:#16a34a"></i><span>AIC (Cube)</span><b class="mono">${cv.aicActivePct.toFixed(1)}%</b></div>
          <div class="cv-m"><i style="background:#4f46e5"></i><span>AIV1 (Vec)</span><b class="mono">${cv.aiv1ActivePct.toFixed(1)}%</b></div>
          <div class="cv-m"><i style="background:#7c3aed"></i><span>AIV2 (Vec)</span><b class="mono">${cv.aiv2ActivePct.toFixed(1)}%</b></div>
          <div class="cv-m"><i style="background:#d97706"></i><span>Sync / 空泡</span><b class="mono">${cv.syncWaitPct.toFixed(1)}%</b></div>
        </div>
        <div class="cv-diag-pill">${escHtml(cv.diagnosis)}</div>
      `;

      // Card 3: Component Breakdown
      const comp = an.components;
      const barRow = (item) => `
        <div class="comp-row" title="${escHtml(item.label)}: ${item.us.toFixed(2)} μs (${fmtCycles(item.cycles)} cyc, ${item.pct.toFixed(1)}%)">
          <span class="comp-lbl">${escHtml(item.label)}</span>
          <div class="comp-track"><i style="width:${Math.min(100, item.pct).toFixed(1)}%;background:${item.color}"></i></div>
          <span class="comp-val mono">${item.pct.toFixed(1)}%</span>
        </div>
      `;
      document.getElementById('ovCompBody').innerHTML = `
        <div class="comp-group">
          <div class="comp-group-head"><span>搬运 · GM (片外)</span><b class="mono">${comp.transferGm.total.pct.toFixed(1)}%</b></div>
          ${comp.transferGm.items.map(barRow).join('')}
        </div>
        <div class="comp-group">
          <div class="comp-group-head"><span>搬运 · 片内直通</span><b class="mono">${comp.transferOnChip.total.pct.toFixed(1)}%</b></div>
          ${comp.transferOnChip.items.map(barRow).join('')}
        </div>
        <div class="comp-group">
          <div class="comp-group-head"><span>计算 · Cube / Vector</span><b class="mono">${comp.compute.total.pct.toFixed(1)}%</b></div>
          ${comp.compute.items.map(barRow).join('')}
        </div>
      `;

      // Card 4: Bound Classification
      const b = an.bound;
      const badgeCls = b.type.startsWith('compute') ? 'comp' : (b.type.startsWith('memory') ? 'mem' : 'sync');
      document.getElementById('ovBoundBody').innerHTML = `
        <div class="bound-hero ${badgeCls}">
          <span class="bound-tag">${escHtml(b.category)}</span>
          <strong>${escHtml(b.label)}</strong>
        </div>
        <div class="bound-compare">
          <div class="bc-row">
            <span>计算峰值</span>
            <div class="bc-bar"><i style="width:${b.compPct.toFixed(1)}%;background:#16a34a"></i></div>
            <b class="mono">${b.compPct.toFixed(1)}%</b>
          </div>
          <div class="bc-row">
            <span>搬运峰值</span>
            <div class="bc-bar"><i style="width:${b.memPct.toFixed(1)}%;background:#2563eb"></i></div>
            <b class="mono">${b.memPct.toFixed(1)}%</b>
          </div>
          <div class="bc-row">
            <span>流水掩盖率</span>
            <div class="bc-bar"><i style="width:${b.overlapRatioPct.toFixed(1)}%;background:#0d9488"></i></div>
            <b class="mono">${b.overlapRatioPct.toFixed(1)}%</b>
          </div>
        </div>
        <div class="bound-meta">主瓶颈：<b>${escHtml(b.bottleneckPipe)} (${b.bottleneckPct.toFixed(1)}%)</b></div>
        <p class="bound-advice">${escHtml(b.advice)}</p>
      `;
    }

    function renderCoreCyclesChart(coreData, selectedCore) {
      const canvas = document.getElementById('ovCyclesCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const cycles = coreData.cycles;
      const n = cycles.length;
      const maxVal = Math.max(1, coreData.maxCycles);
      const padL = 6, padR = 6, padT = 8, padB = 14;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const gap = 2;
      const barW = Math.max(3, (plotW - gap * (n - 1)) / n);

      coreBarHits = [];
      const avgY = padT + plotH * (1 - coreData.avgCycles / maxVal);
      ctx.save();
      ctx.strokeStyle = 'rgba(26,115,232,0.45)';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, avgY);
      ctx.lineTo(w - padR, avgY);
      ctx.stroke();
      ctx.restore();

      for (let i = 0; i < n; i++) {
        const val = cycles[i];
        const x = padL + i * (barW + gap);
        const bh = val > 0 ? Math.max(3, (val / maxVal) * plotH) : 2;
        const y = padT + plotH - bh;
        const isCritical = i === coreData.criticalCoreId && val > 0;
        const isSel = i === selectedCore;
        const isSlow = val > coreData.avgCycles * 1.06;

        ctx.fillStyle = val <= 0 ? '#e2e8f0'
          : isCritical ? '#dc2626'
          : isSlow ? '#f59e0b'
          : '#2563eb';
        drawRoundRect(ctx, x, y, barW, bh, 2);
        ctx.fill();

        if (isSel) {
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 1.6;
          drawRoundRect(ctx, x - 1, Math.max(padT - 2, y - 1), barW + 2, bh + 2, 2.5);
          ctx.stroke();
        }
        coreBarHits.push({ idx: i, x, y: padT, w: barW + gap, h: plotH + padB, val });
      }

      ctx.fillStyle = '#64748b';
      ctx.font = '9.5px "Cascadia Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('C0', padL, h - 2);
      ctx.textAlign = 'center';
      ctx.fillText('C' + Math.floor(n / 2), padL + plotW / 2, h - 2);
      ctx.textAlign = 'right';
      ctx.fillText('C' + (n - 1), w - padR, h - 2);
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
      const verA = host.getVerA();
      const verB = host.getVerB();

      if (stack) stack.classList.toggle('dual', dual);
      if (slotA) slotA.hidden = !dual && host.state.pipeActiveVer !== 'A';
      if (slotB) slotB.hidden = !dual && host.state.pipeActiveVer !== 'B';

      const setSlotHead = (k, ver, an) => {
        const badge = document.getElementById('pipeSimpleBadge' + k);
        const meta = document.getElementById('pipeSimpleMeta' + k);
        if (badge) badge.textContent = `版本 ${k} · ${ver.shortLabel}`;
        if (meta && an) meta.textContent = `${ver.formalUs.toFixed(2)} μs · ${an.bound.category}`;
      };
      setSlotHead('A', verA, cachedAnA);
      setSlotHead('B', verB, cachedAnB);

      if (deltaEl) {
        if (dual && cachedAnA && cachedAnB) {
          deltaEl.hidden = false;
          const dTime = verB.formalUs - verA.formalUs;
          const dCube = cachedAnB.laneUtilPct[2] - cachedAnA.laneUtilPct[2];
          const dMte2 = cachedAnB.components.transferGm.items[0].pct - cachedAnA.components.transferGm.items[0].pct;
          const dOv = cachedAnB.bound.overlapRatioPct - cachedAnA.bound.overlapRatioPct;
          const fmtD = (v, suffix, invertGood) => {
            const good = invertGood ? v <= 0 : v >= 0;
            return `<b class="${good ? 'good' : 'bad'}">${v >= 0 ? '+' : ''}${v.toFixed(1)}${suffix}</b>`;
          };
          deltaEl.innerHTML = `
            <span>A→B 耗时 ${fmtD(dTime, 'μs', true)}</span>
            <span>Cube ${fmtD(dCube, '%', false)}</span>
            <span>MTE2 ${fmtD(dMte2, '%', true)}</span>
            <span>掩盖率 ${fmtD(dOv, '%', false)}</span>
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

      const verA = host.getVerA();
      const verB = host.getVerB();
      const dual = isDualCompare();

      const blockA = document.getElementById('pipeTrackBlockA');
      const blockB = document.getElementById('pipeTrackBlockB');
      if (blockA) blockA.hidden = !dual && state.pipeActiveVer !== 'A';
      if (blockB) blockB.hidden = !dual && state.pipeActiveVer !== 'B';

      const setBanner = (k, ver, an) => {
        const badge = document.getElementById('pipeBadge' + k);
        const stats = document.getElementById('pipeStats' + k);
        if (badge) badge.textContent = `版本 ${k} · ${ver.shortLabel}`;
        if (stats) {
          stats.innerHTML = `
            <span>实测 <b>${ver.formalUs.toFixed(2)} μs</b></span>
            <span>周期 <b>${fmtCycles(an.spanCycles)} cyc</b></span>
            <span>Bound <b>${escHtml(an.bound.category)}</b></span>
            <span>掩盖率 <b>${an.bound.overlapRatioPct.toFixed(0)}%</b></span>
          `;
        }
      };
      setBanner('A', verA, cachedAnA);
      setBanner('B', verB, cachedAnB);

      if (blockA && !blockA.hidden) buildLaneDOM('A', cachedAnA, verA);
      if (blockB && !blockB.hidden) buildLaneDOM('B', cachedAnB, verB);

      const selBar = document.getElementById('pipeSelectedInfo');
      if (selBar) {
        if (state.selectedEvent) {
          const ev = state.selectedEvent.ev;
          const lane = LANES[ev.laneId];
          const bytesTxt = PipelineIR.fmtBytes(ev.bytes);
          selBar.innerHTML = `已选：<b>${escHtml(lane.full)}</b> · <code>${escHtml(ev.opcode)}</code>${ev.tensorName ? ' · ' + escHtml(ev.tensorName) : ''}${bytesTxt ? ' (' + bytesTxt + ')' : ''} · Line ${ev.srcLine}`;
        } else {
          selBar.textContent = '点击任意指令查看依赖；Shift+拖拽可框选局部区间重算顶部指标';
        }
      }

      lastChipKey = '';
      renderFrame();
    }

    // -----------------------------------------------------------------------
    // 2. Fast 60fps Path: Canvas-only Repaint (ZERO DOM rebuild / ZERO jitter)
    // -----------------------------------------------------------------------
    function renderSimplifiedCanvas(trackKey, ver, an) {
      const canvas = document.getElementById('pipeSimpleCanvas' + trackKey);
      if (!canvas || !an) return null;
      const slot = document.getElementById('pipeSimpleSlot' + trackKey);
      if (slot && slot.hidden) return null;

      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const snap = PipelineIR.sampleAtTime(ver, state.playhead);
      const activeLaneSet = new Set(snap.active.map(e => e.laneId));

      const sc = Math.min(w / SIMPLE.width, h / SIMPLE.height);
      const offX = (w - SIMPLE.width * sc) / 2;
      const offY = (h - SIMPLE.height * sc) / 2;

      ctx.save();
      ctx.translate(offX, offY);
      ctx.scale(sc, sc);

      ctx.fillStyle = 'rgba(37, 99, 235, 0.035)';
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.16)';
      ctx.lineWidth = 1;
      drawRoundRect(ctx, 102, 14, 310, 204, 10);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#2563eb';
      ctx.font = '600 10px "Segoe UI Variable Text", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('AIC · 矩阵核通路', 112, 26);

      ctx.fillStyle = 'rgba(79, 70, 229, 0.035)';
      ctx.strokeStyle = 'rgba(79, 70, 229, 0.16)';
      drawRoundRect(ctx, 102, 272, 310, 140, 10);
      ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#4f46e5';
      ctx.fillText('AIV1 / AIV2 · 双向量核通路', 112, 285);

      for (const edge of SIMPLE.edges) {
        const pct = Math.max(...edge.lanes.map(l => an.laneUtilPct[l] || 0));
        const isLive = edge.lanes.some(l => activeLaneSet.has(l));
        const isFocused = edge.lanes.includes(state.focusedLane);
        const pts = edge.points;
        const baseW = 1.6 + Math.min(4.2, (pct / 100) * 4.5);

        ctx.save();
        ctx.globalAlpha = isLive || isFocused ? 0.96 : (pct > 1 ? 0.52 : 0.2);
        const p0 = pts[0], p1 = pts[pts.length - 1];
        drawArrow(ctx, p0[0], p0[1], p1[0], p1[1], edge.color, isLive ? baseW + 1.4 : baseW, isLive ? 8.5 : 6.5);
        if (edge.bidirectional) {
          drawArrow(ctx, p1[0], p1[1], p0[0], p0[1], edge.color, isLive ? baseW + 1.4 : baseW, 6.5);
        }

        if (isLive) {
          const t = (state.animPhase * 0.85) % 1;
          const px = p0[0] + (p1[0] - p0[0]) * t;
          const py = p0[1] + (p1[1] - p0[1]) * t;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath(); ctx.arc(px, py, 3.6, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = edge.color;
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        const mx = (p0[0] + p1[0]) / 2;
        const my = (p0[1] + p1[1]) / 2 - 8;
        ctx.globalAlpha = 1;
        ctx.font = (isLive ? '700 ' : '600 ') + '9.5px "Cascadia Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = isLive ? edge.color : '#475569';
        ctx.fillText(`${edge.label} ${pct.toFixed(0)}%`, mx, my);
        ctx.restore();
      }

      const hits = [];
      const fills = {
        gm: ['#ccfbf1', '#0d9488'],
        buffer: ['#fef3c7', '#d97706'],
        compute: ['#dcfce7', '#16a34a'],
        fixp: ['#ffe4e6', '#e11d48'],
        vector: ['#e0e7ff', '#4f46e5'],
        sync: ['#fee2e2', '#991b1b']
      };

      for (const node of SIMPLE.nodes) {
        const [x, y, nw, nh] = node.rect;
        const pct = Math.max(...node.lanes.map(l => an.laneUtilPct[l] || 0));
        const isLive = node.lanes.some(l => activeLaneSet.has(l));
        const isFocused = node.lanes.includes(state.focusedLane);
        const [bg, stroke] = fills[node.kind] || ['#f8fafc', '#64748b'];

        ctx.save();
        if (isLive) {
          ctx.shadowColor = stroke;
          ctx.shadowBlur = 10;
        }
        ctx.fillStyle = bg;
        ctx.strokeStyle = isLive || isFocused ? stroke : '#cbd5e1';
        ctx.lineWidth = isLive || isFocused ? 2.2 : 1.2;
        drawRoundRect(ctx, x, y, nw, nh, 8);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        if (nh >= 48) {
          const bw = nw - 16;
          ctx.fillStyle = 'rgba(15,23,42,0.08)';
          drawRoundRect(ctx, x + 8, y + nh - 10, bw, 4, 2);
          ctx.fill();
          ctx.fillStyle = stroke;
          drawRoundRect(ctx, x + 8, y + nh - 10, bw * Math.min(1, pct / 100), 4, 2);
          ctx.fill();
        }

        ctx.fillStyle = '#0f172a';
        ctx.font = '700 11.5px "Segoe UI Variable Text", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(node.label, x + nw / 2, y + (nh < 45 ? 16 : 24));
        ctx.fillStyle = '#475569';
        ctx.font = '500 9px "Segoe UI Variable Text", sans-serif';
        ctx.fillText(node.sub, x + nw / 2, y + (nh < 45 ? 29 : 39));
        if (nh >= 65) {
          ctx.fillStyle = stroke;
          ctx.font = '700 10px "Cascadia Mono", monospace';
          ctx.fillText(pct.toFixed(1) + '%', x + nw / 2, y + 54);
        }

        hits.push({ node, pct, x: offX + x * sc, y: offY + y * sc, w: nw * sc, h: nh * sc });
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

      ctx.strokeStyle = '#cbd5e1';
      ctx.fillStyle = '#475569';
      ctx.font = '10px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';

      const first = Math.ceil(viewStart / step) * step;
      for (let t = first; t <= viewEnd + 1e-6; t += step) {
        const x = ((t - viewStart) / span) * w;
        ctx.beginPath(); ctx.moveTo(x, h - 7); ctx.lineTo(x, h); ctx.stroke();
        ctx.fillText(host.fmtTick(t, step), Math.max(20, Math.min(w - 20, x)), h - 10);
      }

      if (playhead >= viewStart && playhead <= viewEnd) {
        const px = ((playhead - viewStart) / span) * w;
        ctx.fillStyle = '#dc2626';
        ctx.beginPath();
        ctx.moveTo(px, h);
        ctx.lineTo(px - 5, h - 8);
        ctx.lineTo(px + 5, h - 8);
        ctx.closePath();
        ctx.fill();
      }
    }

    function renderMinimap() {
      const canvas = document.getElementById('pipeMinimapCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const ver = state.pipeActiveVer === 'A' ? host.getVerA() : host.getVerB();
      const total = Math.max(0.001, state.totalSpan);

      for (const ev of ver.events) {
        const x = (ev.startUs / total) * w;
        const bw = Math.max(1.2, (ev.durUs / total) * w);
        const y = 3 + (ev.laneId / LANES.length) * (h - 6);
        ctx.fillStyle = LANES[ev.laneId].color;
        ctx.globalAlpha = 0.7;
        ctx.fillRect(x, y, bw, Math.max(1.5, (h - 6) / LANES.length));
      }
      ctx.globalAlpha = 1;

      const px = (state.playhead / total) * w;
      ctx.strokeStyle = '#dc2626';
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

    function renderTrackCanvas(trackKey, ver) {
      const block = document.getElementById('pipeTrackBlock' + trackKey);
      if (block && block.hidden) return;
      const canvas = document.getElementById('pipeCanvas' + trackKey);
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const { viewStart, viewEnd, playhead, focusedLane, selectedEvent, rangeSelection } = state;
      const span = Math.max(0.001, viewEnd - viewStart);
      const xOf = (t) => ((t - viewStart) / span) * w;

      for (let i = 0; i < LANES.length; i++) {
        const y = LANE_Y[i];
        ctx.fillStyle = i === focusedLane ? 'rgba(37, 99, 235, 0.08)' : (i % 2 === 0 ? '#ffffff' : '#f8fafc');
        ctx.fillRect(0, y, w, ROW_H);
        if (i === 6 || i === 10) {
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(0, y - GROUP_GAP, w, GROUP_GAP);
        }
      }

      const rawStep = span / Math.max(4, Math.floor(w / 95));
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
      ctx.strokeStyle = 'rgba(203,213,225,0.45)';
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
      for (const ev of ver.events) {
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
        ctx.globalAlpha = isDim ? 0.22 : (ev.slot === 'PONG' ? 0.84 : 0.96);
        ctx.fillStyle = lane.color;
        drawRoundRect(ctx, x1, y, bw, bh, 3);
        ctx.fill();

        if (ev.stallCycles > 0 && bw > 6) {
          ctx.fillStyle = '#f59e0b';
          ctx.fillRect(x1, y, Math.min(4, bw * 0.25), bh);
        }
        if (isSel) {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = 2;
          drawRoundRect(ctx, x1 - 0.5, y - 0.5, bw + 1, bh + 1, 3.5);
          ctx.stroke();
        }
        if (bw >= 38) {
          ctx.globalAlpha = isDim ? 0.35 : 1;
          ctx.fillStyle = '#ffffff';
          ctx.font = '600 9.5px "Cascadia Mono", monospace';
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
        ctx.strokeStyle = '#dc2626';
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
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
      }
    }

    function renderFrame() {
      const state = host.state;
      const verA = host.getVerA();
      const verB = host.getVerB();

      const snapA = renderSimplifiedCanvas('A', verA, cachedAnA);
      const snapB = renderSimplifiedCanvas('B', verB, cachedAnB);
      const mainSnap = (state.pipeActiveVer === 'A' ? snapA : snapB) || snapB || snapA;

      renderTrackCanvas('A', verA);
      renderTrackCanvas('B', verB);
      renderRuler();
      renderMinimap();

      // Lightweight textContent-only updates (zero DOM reflow/jitter!)
      const ph = document.getElementById('pipePlayheadReadout');
      if (ph) ph.textContent = `t = ${fmtTime(state.playhead)}`;
      const winBadge = document.getElementById('pipeWindowBadge');
      if (winBadge) winBadge.textContent = `${fmtTime(state.viewStart)} — ${fmtTime(state.viewEnd)}`;
      const zr = document.getElementById('pipeZoomReadout');
      if (zr) zr.textContent = (state.totalSpan / Math.max(0.01, state.viewEnd - state.viewStart)).toFixed(1) + '×';

      // Memoized chip DOM update: ONLY touch innerHTML when active lanes actually change!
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
    function hitTestTrack(trackKey, ver, canvas, clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const { viewStart, viewEnd } = host.state;
      const span = Math.max(0.001, viewEnd - viewStart);
      const tUs = viewStart + (x / Math.max(1, rect.width)) * span;

      let laneId = -1;
      for (let i = 0; i < LANES.length; i++) {
        if (y >= LANE_Y[i] && y <= LANE_Y[i] + ROW_H) { laneId = i; break; }
      }
      if (laneId < 0) return { tUs, ev: null, laneId: -1 };
      const tol = span * (3 / Math.max(100, rect.width));
      const ev = ver.events.find(e => e.laneId === laneId && tUs >= e.startUs - tol && tUs <= e.startUs + e.durUs + tol) || null;
      return { tUs, ev, laneId };
    }

    function bindTrack(trackKey) {
      const canvas = document.getElementById('pipeCanvas' + trackKey);
      if (!canvas) return;
      const getVer = () => (trackKey === 'A' ? host.getVerA() : host.getVerB());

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
          trackKey,
          mode: isRange ? 'range' : (canPan ? 'pan' : 'scrub'),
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
          host.state.viewStart = ns;
          host.state.viewEnd = ns + span;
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
            <strong>${escHtml(lane.full)} · ${escHtml(ev.opcode)}</strong>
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
          host.showTooltip(e.clientX, e.clientY, `<strong>版本 ${trackKey} · ${escHtml(hit.node.label)}</strong><div class="tt-row"><span>${escHtml(hit.node.sub)}</span><b>${hit.pct.toFixed(1)}%</b></div><div class="tt-hint">点击聚焦右侧关联泳道</div>`);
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
          if (hit) {
            host.state.selectedCore = hit.idx;
            host.toast(`已聚焦 Core #${hit.idx} (${fmtCycles(hit.val)} cycles)`);
            host.renderStructure();
          }
        });
        coreCanvas.addEventListener('mousemove', (e) => {
          const rect = coreCanvas.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const hit = coreBarHits.find(b => x >= b.x && x <= b.x + b.w);
          if (hit) {
            host.showTooltip(e.clientX, e.clientY, `<strong>Core #${hit.idx}</strong><div class="tt-row"><span>总执行周期</span><b>${hit.val.toLocaleString()} cycles</b></div><div class="tt-hint">点击切换核焦点</div>`);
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
          host.state.viewStart = ns;
          host.state.viewEnd = ns + span;
          renderFrame();
        });
      }
    }

    bindAll();
    return { renderStructure, renderFrame, render: renderStructure };
  }

  return { create };
});
