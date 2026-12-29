(function (root, factory) {
  root.CoreView = factory(root.ArchProfiles, root.PipelineIR);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles, PipelineIR) {
  'use strict';

  const LANES = PipelineIR.LANES;

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(10, Math.round(rect.width));
    const h = Math.max(10, Math.round(rect.height));
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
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

  /**
   * Sample point (x, y) and tangent angle along a polyline at normalized progress t in [0, 1].
   */
  function samplePolyline(pts, t) {
    let total = 0;
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dy = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dy);
      segs.push({ len, p0: pts[i], p1: pts[i + 1], angle: Math.atan2(dy, dx) });
      total += len;
    }
    if (total <= 0) return { x: pts[0][0], y: pts[0][1], angle: 0 };
    let target = Math.max(0, Math.min(1, t)) * total;
    for (const s of segs) {
      if (target <= s.len || s === segs[segs.length - 1]) {
        const r = s.len > 0 ? target / s.len : 0;
        return {
          x: s.p0[0] + (s.p1[0] - s.p0[0]) * r,
          y: s.p0[1] + (s.p1[1] - s.p0[1]) * r,
          angle: s.angle
        };
      }
      target -= s.len;
    }
    return { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1], angle: 0 };
  }

  function drawPolylineArrow(ctx, pts, color, width, headLen, bidirectional, dashed) {
    if (!pts || pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (dashed) ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.setLineDash([]);

    const drawHead = (from, to) => {
      const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
      const hl = headLen || 7;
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

  function create(host) {
    let unitHitBoxes = [];
    let pathHitBoxes = [];
    let lastCodeKey = '';

    function getActiveVersion() {
      return host.state.coreVer === 'A' ? host.getVerA() : host.getVerB();
    }

    function filterSubcores(mode) {
      if (mode === 'aic') return new Set(['AIC']);
      if (mode === 'aiv') return new Set(['AIV1', 'AIV2']);
      return new Set(['AIC', 'AIV1', 'AIV2']);
    }

    // -----------------------------------------------------------------------
    // 1. Center Interactive AICORE (1 AIC + 2 AIV) Microarchitecture Canvas
    // -----------------------------------------------------------------------
    function renderArchCanvas(snap) {
      const canvas = document.getElementById('coreArchCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const ds = host.getDS();
      const profile = ArchProfiles.get(ds.arch_id);
      const visibleSubs = filterSubcores(state.coreViewMode);
      const layers = state.coreLayers;

      // Compute tight viewport bounds based on view mode (full 1AIC+2AIV / AIC only / AIV only)
      let vx = 0, vy = 0, vw = profile.canvas.width, vh = profile.canvas.height;
      if (state.coreViewMode === 'aic') {
        vy = 10; vh = 372;
      } else if (state.coreViewMode === 'aiv') {
        vy = 374; vh = 480;
      }

      const sc = Math.min((w - 16) / vw, (h - 16) / vh);
      const offX = (w - vw * sc) / 2 - vx * sc;
      const offY = (h - vh * sc) / 2 - vy * sc;

      ctx.save();
      ctx.translate(offX, offY);
      ctx.scale(sc, sc);

      // Map active events by pathId and by unitId
      const activeByPath = new Map();
      const activeByUnit = new Map();
      for (const ev of snap.active) {
        if (ev.pathId) {
          if (!activeByPath.has(ev.pathId)) activeByPath.set(ev.pathId, []);
          activeByPath.get(ev.pathId).push(ev);
        }
        // Also light up secondary paths for Cube & FixPipe stages
        if (ev.pipe === 'CUBE') {
          for (const pid of ['path_l0_to_cube', 'path_l0b_to_cube', 'path_cube_to_l0c']) {
            if (!activeByPath.has(pid)) activeByPath.set(pid, []);
            activeByPath.get(pid).push(ev);
          }
          ['AIC.L0A', 'AIC.L0B', 'AIC.CUBE', 'AIC.L0C'].forEach(u => activeByUnit.set(u, ev));
        } else if (ev.pipe === 'FIXP_GM' || ev.pipe === 'FIXP_UB') {
          if (!activeByPath.has('path_l0c_to_fixp')) activeByPath.set('path_l0c_to_fixp', []);
          activeByPath.get('path_l0c_to_fixp').push(ev);
          ['AIC.L0C', 'AIC.FixP'].forEach(u => activeByUnit.set(u, ev));
        }
        if (ev.srcMem) activeByUnit.set(ev.srcMem, ev);
        if (ev.dstMem) activeByUnit.set(ev.dstMem, ev);
      }

      // If a source line is pinned/filtered, highlight its associated paths subtly
      const pinnedPaths = new Set();
      if (state.coreFilterLine > 0) {
        const ver = getActiveVersion();
        for (const ev of ver.events) {
          if (ev.srcLine === state.coreFilterLine && ev.pathId) pinnedPaths.add(ev.pathId);
        }
      }

      // Draw AIC / AIV1 / AIV2 Subcore Enclosures
      for (const scBox of profile.subcores) {
        if (!visibleSubs.has(scBox.id)) continue;
        const [x, y, bw, bh] = scBox.rect;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        drawRoundRect(ctx, x, y, bw, bh, 12);
        ctx.fill();
        ctx.stroke();

        // Top subtle accent strip & title
        ctx.fillStyle = scBox.accent;
        ctx.font = '700 13px "Segoe UI Variable Text", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(scBox.label, x + bw / 2, y + 18);
        ctx.restore();
      }

      // Draw Datapaths (organized by layer toggles — dim static lines, glowing animated packets when live!)
      pathHitBoxes = [];
      for (const p of profile.paths) {
        if (!layers[p.layer]) continue;
        const fromUnit = profile.units.find(u => u.id === p.from);
        const toUnit = profile.units.find(u => u.id === p.to);
        if (fromUnit?.parent && !visibleSubs.has(fromUnit.parent)) continue;
        if (toUnit?.parent && !visibleSubs.has(toUnit.parent)) continue;

        const liveEvents = activeByPath.get(p.id) || [];
        const isLive = liveEvents.length > 0;
        const isPinned = pinnedPaths.has(p.id);

        ctx.save();
        const alpha = isLive ? 0.96 : (isPinned ? 0.78 : (p.layer === 'cross_core_fusion' ? 0.30 : 0.34));
        ctx.globalAlpha = alpha;
        const lw = isLive ? 3.8 : (isPinned ? 2.6 : (p.layer === 'cross_core_fusion' ? 2.2 : 1.7));
        if (isLive) {
          ctx.shadowColor = p.color;
          ctx.shadowBlur = 9;
        }
        drawPolylineArrow(ctx, p.points, p.color, lw, isLive ? 9.5 : 6.5, p.bidirectional, p.dashed);
        ctx.restore();

        // Animated flowing Ping/Pong data packets along active path
        if (isLive) {
          for (let k = 0; k < Math.min(2, liveEvents.length); k++) {
            const ev = liveEvents[k];
            const slotColor = ev.slot === 'PONG' ? '#059669' : '#2563eb';
            for (let dot = 0; dot < 3; dot++) {
              const prog = (ev.progress + dot * 0.32 + state.animPhase * 0.25) % 1;
              const pt = samplePolyline(p.points, prog);
              ctx.save();
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = slotColor;
              ctx.lineWidth = 2.4;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, 4.8, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
              ctx.restore();
            }
          }
        }

        // Compact label on midpoint when live or non-crowded
        const mid = samplePolyline(p.points, 0.5);
        if (isLive || isPinned || p.layer !== 'cross_core_fusion') {
          ctx.save();
          ctx.font = (isLive ? '700 10.5px' : '600 9px') + ' "Cascadia Mono", monospace';
          ctx.textAlign = 'center';
          const text = isLive ? `${p.label} [${liveEvents[0].slot}]` : p.label;
          const tw = ctx.measureText(text).width + 8;
          ctx.fillStyle = isLive ? '#ffffff' : 'rgba(255,255,255,0.82)';
          drawRoundRect(ctx, mid.x - tw / 2, mid.y - 8, tw, 15, 4);
          ctx.fill();
          if (isLive) {
            ctx.strokeStyle = p.color;
            ctx.lineWidth = 1.1;
            ctx.stroke();
          }
          ctx.fillStyle = isLive ? p.color : '#475569';
          ctx.fillText(text, mid.x, mid.y + 3);
          ctx.restore();
        }

        pathHitBoxes.push({
          path: p,
          liveEvents,
          cx: offX + mid.x * sc,
          cy: offY + mid.y * sc
        });
      }

      // Draw Hardware Units (Buffers with live Occupancy Gauges, Compute Engines with Pulse)
      unitHitBoxes = [];
      const unitStyle = {
        gm:      { fill: '#99f6e4', border: '#0d9488', text: '#134e4a' },
        buffer:  { fill: '#fde68a', border: '#d97706', text: '#78350f' },
        compute: { fill: '#fecdd3', border: '#e11d48', text: '#881337' },
        scalar:  { fill: '#f1f5f9', border: '#64748b', text: '#1e293b' },
        sync:    { fill: '#991b1b', border: '#7f1d1d', text: '#ffffff' }
      };

      for (const u of profile.units) {
        if (u.parent && !visibleSubs.has(u.parent)) continue;
        if (u.id === 'SSBuf' && !layers.scalar_sync) continue;
        const [x, y, bw, bh] = u.rect;
        const st = unitStyle[u.kind] || unitStyle.scalar;
        const activeEv = activeByUnit.get(u.id);
        const isLive = !!activeEv;
        const isStalled = snap.stalled.some(s => s.srcMem === u.id || s.dstMem === u.id);
        const occ = snap.buffers[u.id];

        ctx.save();
        if (isLive) {
          ctx.shadowColor = st.border;
          ctx.shadowBlur = 12;
        }
        ctx.fillStyle = st.fill;
        ctx.strokeStyle = isStalled ? '#dc2626' : (isLive ? st.border : '#94a3b8');
        ctx.lineWidth = isLive || isStalled ? 2.5 : 1.2;
        drawRoundRect(ctx, x, y, bw, bh, 8);
        ctx.fill();
        ctx.stroke();
        ctx.restore();

        // Buffer Occupancy Gauge inside buffer blocks (L1 / L0A / L0B / L0C / UB)
        if (u.kind === 'buffer' && occ != null && bw >= 65) {
          const pad = 6;
          const barH = bh >= 100 ? 12 : 6;
          const by = y + bh - barH - 5;
          const maxW = bw - pad * 2;
          ctx.fillStyle = 'rgba(120, 53, 15, 0.14)';
          drawRoundRect(ctx, x + pad, by, maxW, barH, 3);
          ctx.fill();
          ctx.fillStyle = occ >= 85 ? '#dc2626' : '#d97706';
          drawRoundRect(ctx, x + pad, by, maxW * (occ / 100), barH, 3);
          ctx.fill();
          if (bh >= 100) {
            ctx.fillStyle = '#ffffff';
            ctx.font = '700 9px "Cascadia Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`水位 ${occ}%`, x + bw / 2, by + 9.5);
          }
        }

        // Compute pulse ring when active
        if (isLive && u.kind === 'compute') {
          const pulse = 0.25 + 0.2 * Math.sin(state.animPhase * 4.5);
          ctx.save();
          ctx.strokeStyle = `rgba(225, 29, 72, ${pulse})`;
          ctx.lineWidth = 4;
          drawRoundRect(ctx, x - 3, y - 3, bw + 6, bh + 6, 10);
          ctx.stroke();
          ctx.restore();
        }

        // Unit Labels
        ctx.fillStyle = st.text;
        ctx.textAlign = 'center';
        ctx.font = '700 12.5px "Segoe UI Variable Text", sans-serif';
        const cy = u.id === 'OUT' ? (vy + vh / 2) : (y + (bh >= 50 ? bh * 0.42 : bh * 0.52));
        ctx.fillText(u.label, x + bw / 2, cy);

        if (u.sublabel && bh >= 34) {
          ctx.font = '500 9.5px "Cascadia Mono", monospace';
          ctx.globalAlpha = u.kind === 'sync' ? 0.9 : 0.78;
          ctx.fillText(isLive && activeEv.opcode && bh >= 48 ? activeEv.opcode : u.sublabel, x + bw / 2, cy + 14);
          ctx.globalAlpha = 1;
        }

        // Stall lock badge
        if (isStalled) {
          ctx.save();
          ctx.fillStyle = '#dc2626';
          drawRoundRect(ctx, x + bw - 54, y + 4, 50, 16, 4);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.font = '700 9px "Segoe UI Variable Text", sans-serif';
          ctx.fillText('WAIT 阻塞', x + bw - 29, y + 15);
          ctx.restore();
        }

        unitHitBoxes.push({
          unit: u,
          occ,
          activeEv,
          x: offX + x * sc,
          y: offY + y * sc,
          w: bw * sc,
          h: bh * sc
        });
      }

      // Draw dashed Stall-Source arrow if any instruction is waiting on cross-core sync
      if (snap.stalled.length && visibleSubs.size > 1) {
        const ssUnit = profile.units.find(u => u.id === 'SSBuf');
        for (const st of snap.stalled) {
          const dstUnit = profile.units.find(u => u.id === st.srcMem || u.id === st.dstMem);
          if (ssUnit && dstUnit && ssUnit.id !== dstUnit.id) {
            const p0 = [ssUnit.rect[0] + ssUnit.rect[2] / 2, ssUnit.rect[1] + ssUnit.rect[3] / 2];
            const p1 = [dstUnit.rect[0] + dstUnit.rect[2] / 2, dstUnit.rect[1] + dstUnit.rect[3] / 2];
            drawPolylineArrow(ctx, [p0, p1], '#dc2626', 2.2, 8, false, true);
          }
        }
      }

      ctx.restore();
    }

    // -----------------------------------------------------------------------
    // 2. Left Pane: Ascend C Source Code <-> Real Instruction Dual Linkage
    // -----------------------------------------------------------------------
    function renderCodeAndInstructions(snap) {
      const ds = host.getDS();
      const ver = getActiveVersion();
      const state = host.state;
      const srcScroll = document.getElementById('coreSrcScroll');
      const isaScroll = document.getElementById('coreIsaScroll');
      if (!srcScroll || !isaScroll) return;

      const codeKey = ds.id + ':' + state.coreVer + ':' + state.coreFilterLine;
      const lines = ds.sourceMap?.lines || (ds.source?.lines || []).map((t, i) => ({ line: i + 1, text: t }));
      const isaLines = ds.isa?.lines || [];

      document.getElementById('coreSrcFile').textContent = ds.sourceMap?.file || ds.source?.file || 'kernel.cpp';
      document.getElementById('coreIsaFile').textContent = ds.isa?.file || 'instructions.isa';

      // Rebuild DOM only when dataset/version/filter changes
      if (codeKey !== lastCodeKey) {
        lastCodeKey = codeKey;
        srcScroll.innerHTML = lines.map(l => {
          const badge = l.pipe ? `<span class="src-pipe-tag" data-pipe="${l.pipe}">${escHtml(l.pipe)}</span>` : '';
          const pinned = state.coreFilterLine === l.line ? ' pinned' : '';
          return `<div class="c-line${pinned}" data-line="${l.line}" title="${escHtml(l.desc || '点击筛选并跳转到此代码行触发的指令')}">
            <span class="ln">${l.line}</span>
            <span class="ct">${escHtml(l.text)}</span>
            ${badge}
          </div>`;
        }).join('');

        srcScroll.querySelectorAll('.c-line').forEach(el => {
          el.onclick = () => {
            const ln = Number(el.dataset.line);
            state.coreFilterLine = state.coreFilterLine === ln ? 0 : ln;
            const match = ver.events.find(e => e.srcLine === ln);
            if (match) {
              state.playhead = match.startUs + match.durUs * 0.3;
              state.selectedEvent = { track: state.coreVer, ev: match };
            }
            lastCodeKey = '';
            host.renderAll();
          };
        });

        const filteredIsa = state.coreFilterLine > 0
          ? ver.events.filter(e => e.srcLine === state.coreFilterLine)
          : ver.events.slice(0, 180);

        isaScroll.innerHTML = filteredIsa.map(ev => {
          const lane = LANES[ev.laneId];
          return `<div class="i-line" data-evid="${ev.id}">
            <span class="i-cyc">${ev.startCycle}c</span>
            <span class="i-pipe" style="background:${lane.color}">${lane.subcore}·${lane.short}</span>
            <span class="i-op">${escHtml(ev.opcode)}</span>
            <span class="i-ln">L${ev.srcLine}</span>
          </div>`;
        }).join('') || '<div class="empty-note">当前代码行未匹配到指令</div>';

        isaScroll.querySelectorAll('.i-line').forEach(el => {
          el.onclick = () => {
            const id = Number(el.dataset.evid);
            const ev = ver.events.find(e => e.id === id);
            if (ev) {
              state.playhead = ev.startUs + ev.durUs * 0.35;
              state.selectedEvent = { track: state.coreVer, ev };
              host.renderAll();
            }
          };
        });
      }

      // Update live multi-pipe active highlights without rebuilding DOM
      const activeIds = new Set(snap.active.map(e => e.id));
      let firstActiveLineEl = null;
      srcScroll.querySelectorAll('.c-line').forEach(el => {
        const ln = Number(el.dataset.line);
        const evs = snap.activeLines.get(ln);
        el.classList.toggle('active', !!evs);
        if (evs && !firstActiveLineEl) firstActiveLineEl = el;
      });
      if (state.playing && firstActiveLineEl) {
        firstActiveLineEl.scrollIntoView({ block: 'nearest' });
      }

      isaScroll.querySelectorAll('.i-line').forEach(el => {
        const id = Number(el.dataset.evid);
        el.classList.toggle('active', activeIds.has(id));
      });

      const badge = document.getElementById('coreSrcBadge');
      if (badge) {
        const activeLineNums = Array.from(snap.activeLines.keys()).sort((a, b) => a - b);
        badge.textContent = state.coreFilterLine > 0
          ? `已锁定 Line ${state.coreFilterLine} (再次点击取消)`
          : (activeLineNums.length ? `并发执行 Line ${activeLineNums.join(', ')}` : '空闲');
      }
      const isaBadge = document.getElementById('coreIsaBadge');
      if (isaBadge) {
        isaBadge.textContent = `活跃 ${snap.active.length} / 共 ${ver.events.length} 条`;
      }
    }

    // -----------------------------------------------------------------------
    // 3. Right Column: Cycle Real-Time Telemetry & Buffer Monitor
    // -----------------------------------------------------------------------
    function renderMonitor(snap) {
      const ver = getActiveVersion();
      const cyc = Math.round(host.state.playhead * (ver.freqGhz || 1.65) * 1000);
      const cycEl = document.getElementById('coreCycleReadout');
      if (cycEl) cycEl.textContent = `${cyc.toLocaleString()} cyc · ${host.state.playhead.toFixed(2)} μs`;

      const activeList = document.getElementById('coreActiveInstList');
      if (activeList) {
        if (!snap.active.length) {
          activeList.innerHTML = '<div class="empty-note">当前 Cycle 处于空闲 / 同步间隙</div>';
        } else {
          activeList.innerHTML = snap.active.map(ev => {
            const lane = LANES[ev.laneId];
            return `
              <div class="mon-inst">
                <div class="mon-inst-top">
                  <span class="mon-pipe" style="background:${lane.color}">${lane.subcore} · ${lane.short}</span>
                  <span class="mon-slot ${ev.slot.toLowerCase()}">${ev.slot}</span>
                  <span class="mon-ln">L${ev.srcLine}</span>
                </div>
                <div class="mon-inst-op mono">${escHtml(ev.opcode)}</div>
                <div class="mon-inst-path">${escHtml(ev.srcMem)} → ${escHtml(ev.dstMem)} · ${(ev.progress * 100).toFixed(0)}%</div>
              </div>
            `;
          }).join('');
        }
      }

      const bufList = document.getElementById('coreBufferList');
      if (bufList) {
        const items = [
          ['AIC.L1', 'L1 Buffer (512KB)'],
          ['AIC.L0A', 'L0A (64KB)'],
          ['AIC.L0B', 'L0B (64KB)'],
          ['AIC.L0C', 'L0C Accum (256KB)'],
          ['AIV1.UB', 'AIV1 UB (256KB)'],
          ['AIV2.UB', 'AIV2 UB (256KB)']
        ];
        bufList.innerHTML = items.map(([id, lbl]) => {
          const val = snap.buffers[id] || 0;
          const col = val >= 85 ? '#dc2626' : val >= 65 ? '#d97706' : '#0d9488';
          return `
            <div class="buf-row">
              <div class="buf-head"><span>${lbl}</span><b class="mono">${val}%</b></div>
              <div class="buf-bar"><i style="width:${val}%;background:${col}"></i></div>
            </div>
          `;
        }).join('');
      }

      const stallBox = document.getElementById('coreStallBox');
      if (stallBox) {
        if (snap.stalled.length) {
          stallBox.className = 'stall-box warn';
          stallBox.innerHTML = `<strong>⚠ 检测到流水阻塞 (${snap.stalled.length})</strong>` +
            snap.stalled.map(s => `<div>${escHtml(s.subcore)}·${escHtml(s.opcode)} · ${escHtml(s.stallReason || 'WaitFlag')} (${s.stallCycles} cyc)</div>`).join('');
        } else {
          stallBox.className = 'stall-box ok';
          stallBox.innerHTML = `<strong>✓ 当前拍无同步阻塞</strong><div>流水并行推进中（可点底部「跳至下一阻塞」定位空泡）</div>`;
        }
      }
    }

    // -----------------------------------------------------------------------
    // 4. Bottom Microarchitecture Timeline Scrubber
    // -----------------------------------------------------------------------
    function renderScrubber() {
      const canvas = document.getElementById('coreMiniCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const ver = getActiveVersion();
      const total = Math.max(0.001, host.state.totalSpan);
      for (const ev of ver.events) {
        const x = (ev.startUs / total) * w;
        const bw = Math.max(1.5, (ev.durUs / total) * w);
        const y = 3 + (ev.laneId / LANES.length) * (h - 6);
        ctx.fillStyle = ev.stallCycles > 0 ? '#f59e0b' : LANES[ev.laneId].color;
        ctx.globalAlpha = 0.78;
        ctx.fillRect(x, y, bw, Math.max(2, (h - 6) / LANES.length));
      }
      ctx.globalAlpha = 1;

      const px = (host.state.playhead / total) * w;
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();

      const pr = document.getElementById('coreScrubReadout');
      if (pr) pr.textContent = host.fmtTime(host.state.playhead);
    }

    function bindInteractions() {
      const canvas = document.getElementById('coreArchCanvas');
      if (canvas) {
        canvas.addEventListener('mousemove', (e) => {
          const rect = canvas.getBoundingClientRect();
          const x = e.clientX - rect.left, y = e.clientY - rect.top;
          const uHit = unitHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (uHit) {
            const u = uHit.unit;
            host.showTooltip(e.clientX, e.clientY, `
              <strong>${escHtml(u.label)} ${u.sublabel ? '· ' + escHtml(u.sublabel) : ''}</strong>
              ${uHit.occ != null ? `<div class="tt-row"><span>当前水位</span><b>${uHit.occ}%</b></div>` : ''}
              ${uHit.activeEv ? `<div class="tt-row"><span>活跃指令</span><b>${escHtml(uHit.activeEv.opcode)} (Line ${uHit.activeEv.srcLine})</b></div>` : '<div class="tt-row"><span>状态</span><b>空闲待命</b></div>'}
              <div class="tt-hint">点击跳转到该硬件单元关联的指令时刻</div>
            `);
            return;
          }
          const pHit = pathHitBoxes.find(b => Math.hypot(x - b.cx, y - b.cy) < 16);
          if (pHit) {
            const p = pHit.path;
            host.showTooltip(e.clientX, e.clientY, `
              <strong>通路 · ${escHtml(p.label)} (${escHtml(p.from)} → ${escHtml(p.to)})</strong>
              <div class="tt-row"><span>所属图层</span><b>${escHtml(p.layer)}</b></div>
              <div class="tt-row"><span>活跃状态</span><b>${pHit.liveEvents.length ? pHit.liveEvents[0].opcode + ' [' + pHit.liveEvents[0].slot + ']' : '空闲'}</b></div>
            `);
            return;
          }
          host.hideTooltip();
        });
        canvas.addEventListener('mouseleave', () => host.hideTooltip());
        canvas.addEventListener('click', (e) => {
          const rect = canvas.getBoundingClientRect();
          const x = e.clientX - rect.left, y = e.clientY - rect.top;
          const uHit = unitHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (uHit) {
            const ver = getActiveVersion();
            const match = ver.events.find(ev => ev.srcMem === uHit.unit.id || ev.dstMem === uHit.unit.id);
            if (match) {
              host.state.playhead = match.startUs + match.durUs * 0.35;
              host.state.selectedEvent = { track: host.state.coreVer, ev: match };
              host.toast(`已定位至 ${uHit.unit.label} 活跃指令: ${match.opcode}`);
              host.renderAll();
            }
          }
        });
      }

      // Scrubber drag/click
      const scrub = document.getElementById('coreMiniCanvas');
      if (scrub) {
        let scrubbing = false;
        const seek = (clientX) => {
          const rect = scrub.getBoundingClientRect();
          const r = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
          host.state.playhead = r * host.state.totalSpan;
          host.renderAll();
        };
        scrub.addEventListener('mousedown', (e) => { scrubbing = true; seek(e.clientX); });
        window.addEventListener('mousemove', (e) => { if (scrubbing) seek(e.clientX); });
        window.addEventListener('mouseup', () => { scrubbing = false; });
      }
    }

    function invalidateCode() { lastCodeKey = ''; }

    function render() {
      const ver = getActiveVersion();
      const snap = PipelineIR.sampleAtTime(ver, host.state.playhead);
      renderArchCanvas(snap);
      renderCodeAndInstructions(snap);
      renderMonitor(snap);
      renderScrubber();
    }

    bindInteractions();
    return { render, invalidateCode };
  }

  return { create };
});
