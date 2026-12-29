(function (root, factory) {
  root.CoreView = factory(root.ArchProfiles, root.PipelineIR);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles, PipelineIR) {
  'use strict';

  const LANES = PipelineIR.LANES;
  const FONT_UI = '"Segoe UI Variable Text", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", sans-serif';
  const FONT_MONO = '"Cascadia Mono", "Consolas", "PingFang SC", "Microsoft YaHei UI", monospace';
  const ROLE_COLORS = PipelineIR.TENSOR_ROLE_COLORS;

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

  /**
   * Zero-jitter Core Microarchitecture View with rich Tensor Identity, Data Volume & BankGroup visualization.
   */
  function create(host) {
    let unitHitBoxes = [];
    let pathHitBoxes = [];
    let lastCodeKey = '';
    let lastActiveKey = '';

    function getActiveVersion() {
      return host.state.coreVer === 'A' ? host.getVerA() : host.getVerB();
    }

    function filterSubcores(mode) {
      if (mode === 'aic') return new Set(['AIC']);
      if (mode === 'aiv') return new Set(['AIV1', 'AIV2']);
      return new Set(['AIC', 'AIV1', 'AIV2']);
    }

    function roleStyle(role) {
      return ROLE_COLORS[role] || ROLE_COLORS.intermediate;
    }

    // -----------------------------------------------------------------------
    // 1. Slow Path: Build Source & Real Instruction List DOM (ONLY on change)
    // -----------------------------------------------------------------------
    function renderStructure() {
      const ds = host.getDS();
      const ver = getActiveVersion();
      const state = host.state;
      const srcScroll = document.getElementById('coreSrcScroll');
      const isaScroll = document.getElementById('coreIsaScroll');
      if (!srcScroll || !isaScroll) return;

      const codeKey = ds.id + ':' + state.coreVer + ':' + state.coreFilterLine;
      const lines = ds.sourceMap?.lines || (ds.source?.lines || []).map((t, i) => ({ line: i + 1, text: t }));

      const srcFileEl = document.getElementById('coreSrcFile');
      const isaFileEl = document.getElementById('coreIsaFile');
      if (srcFileEl) srcFileEl.textContent = ds.sourceMap?.file || ds.source?.file || 'kernel.cpp';
      if (isaFileEl) isaFileEl.textContent = ds.isa?.file || 'instructions.isa';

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
            lastActiveKey = '';
            renderStructure();
          };
        });

        const filteredIsa = state.coreFilterLine > 0
          ? ver.events.filter(e => e.srcLine === state.coreFilterLine)
          : ver.events.slice(0, 220);

        isaScroll.innerHTML = filteredIsa.map(ev => {
          const lane = LANES[ev.laneId];
          const sz = PipelineIR.fmtBytes(ev.bytes);
          const tag = ev.tensorName ? `${ev.tensorName}${sz ? ' ' + sz : ''}` : sz;
          return `<div class="i-line" data-evid="${ev.id}" title="${escHtml(ev.tensorName || '')} ${sz} ${ev.bankGroup || ''}">
            <span class="i-cyc">${ev.startCycle}c</span>
            <span class="i-pipe" style="background:${lane.color}">${lane.subcore}·${lane.short}</span>
            <span class="i-op">${escHtml(ev.opcode)}</span>
            <span class="i-tensor">${escHtml(tag)}</span>
            <span class="i-ln">${ev.srcLine ? 'L' + ev.srcLine : '—'}</span>
          </div>`;
        }).join('') || '<div class="empty-note">当前代码行未匹配到指令</div>';

        isaScroll.querySelectorAll('.i-line').forEach(el => {
          el.onclick = () => {
            const id = Number(el.dataset.evid);
            const ev = ver.events.find(e => e.id === id);
            if (ev) {
              state.playhead = ev.startUs + ev.durUs * 0.35;
              state.selectedEvent = { track: state.coreVer, ev };
              lastActiveKey = '';
              renderFrame();
            }
          };
        });
      }

      lastActiveKey = '';
      renderFrame();
    }

    // -----------------------------------------------------------------------
    // 2. Fast 60fps Path: Microarchitecture Canvas + Memoized Telemetry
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

      let vx = 0, vy = 0, vw = profile.canvas.width, vh = profile.canvas.height;
      if (state.coreViewMode === 'aic') { vy = 10; vh = 372; }
      else if (state.coreViewMode === 'aiv') { vy = 374; vh = 480; }

      const sc = Math.min((w - 16) / vw, (h - 16) / vh);
      const offX = (w - vw * sc) / 2 - vx * sc;
      const offY = (h - vh * sc) / 2 - vy * sc;

      ctx.save();
      ctx.translate(offX, offY);
      ctx.scale(sc, sc);

      const activeByPath = new Map();
      const activeByUnit = new Map();
      for (const ev of snap.active) {
        if (ev.pathId) {
          if (!activeByPath.has(ev.pathId)) activeByPath.set(ev.pathId, []);
          activeByPath.get(ev.pathId).push(ev);
        }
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

      const pinnedPaths = new Set();
      if (state.coreFilterLine > 0) {
        const ver = getActiveVersion();
        for (const ev of ver.events) {
          if (ev.srcLine === state.coreFilterLine && ev.pathId) pinnedPaths.add(ev.pathId);
        }
      }

      // Draw Subcores
      for (const scBox of profile.subcores) {
        if (!visibleSubs.has(scBox.id)) continue;
        const [x, y, bw, bh] = scBox.rect;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.5;
        drawRoundRect(ctx, x, y, bw, bh, 12);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = scBox.accent;
        ctx.font = `700 13px ${FONT_UI}`;
        ctx.textAlign = 'center';
        ctx.fillText(scBox.label, x + bw / 2, y + 18);
        ctx.restore();
      }

      // Draw Datapaths + Rich Tensor Identity Data Packets!
      pathHitBoxes = [];
      const activePacketLabels = [];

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
        ctx.globalAlpha = isLive ? 0.96 : (isPinned ? 0.78 : (p.layer === 'cross_core_fusion' ? 0.28 : 0.34));
        const lw = isLive ? 3.8 : (isPinned ? 2.6 : (p.layer === 'cross_core_fusion' ? 2.2 : 1.7));
        if (isLive) { ctx.shadowColor = p.color; ctx.shadowBlur = 9; }
        drawPolylineArrow(ctx, p.points, p.color, lw, isLive ? 9.5 : 6.5, p.bidirectional, p.dashed);
        ctx.restore();

        const mid = samplePolyline(p.points, 0.5);
        if (isLive) {
          const ev = liveEvents[0];
          const rs = roleStyle(ev.tensorRole);
          // Animated glowing flow pulses
          for (let dot = 0; dot < 3; dot++) {
            const prog = (ev.progress + dot * 0.33 + state.animPhase * 0.22) % 1;
            const pt = samplePolyline(p.points, prog);
            ctx.save();
            ctx.fillStyle = rs.fill;
            ctx.strokeStyle = rs.border;
            ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.arc(pt.x, pt.y, 4.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            ctx.restore();
          }
          // Queue rich Tensor Identity Packet Capsule to draw on top of units so never occluded
          const sz = PipelineIR.fmtBytes(ev.bytes);
          const parts = [ev.tensorName || p.label];
          if (sz) parts.push(sz);
          if (ev.bankGroup) parts.push(ev.bankGroup);
          activePacketLabels.push({
            x: mid.x,
            y: mid.y,
            text: parts.join(' · '),
            slot: ev.slot,
            rs
          });
        } else if (isPinned || p.layer !== 'cross_core_fusion') {
          ctx.save();
          ctx.font = `600 9.5px ${FONT_MONO}`;
          ctx.textAlign = 'center';
          const tw = ctx.measureText(p.label).width + 8;
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          drawRoundRect(ctx, mid.x - tw / 2, mid.y - 7.5, tw, 14, 4);
          ctx.fill();
          ctx.fillStyle = '#475569';
          ctx.fillText(p.label, mid.x, mid.y + 3);
          ctx.restore();
        }

        pathHitBoxes.push({ path: p, liveEvents, cx: offX + mid.x * sc, cy: offY + mid.y * sc });
      }

      // Draw Hardware Units (with Buffer Watermark + Resident Tensor Tags)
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
        const residents = snap.bufferResidents.get(u.id) || [];
        const isLive = !!activeEv;
        const isStalled = snap.stalled.some(s => s.srcMem === u.id || s.dstMem === u.id);
        const occ = snap.buffers[u.id];

        ctx.save();
        if (isLive) { ctx.shadowColor = st.border; ctx.shadowBlur = 12; }
        ctx.fillStyle = st.fill;
        ctx.strokeStyle = isStalled ? '#dc2626' : (isLive ? st.border : '#94a3b8');
        ctx.lineWidth = isLive || isStalled ? 2.5 : 1.2;
        drawRoundRect(ctx, x, y, bw, bh, 8);
        ctx.fill(); ctx.stroke();
        ctx.restore();

        // Buffer Occupancy Gauge & Resident Data Badge inside L1 / L0 / UB
        if (u.kind === 'buffer' && occ != null && bw >= 65) {
          const pad = 6;
          const barH = bh >= 100 ? 13 : 6;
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
            ctx.font = `700 9.5px ${FONT_UI}`;
            ctx.textAlign = 'center';
            ctx.fillText(`水位 ${occ}%`, x + bw / 2, by + 10);
          }

          // Resident Tensor + BankGroup pill inside wide/tall buffers (L1 / UB / L0C)
          if (residents.length && (bw >= 130 || bh >= 120)) {
            const topRes = residents[0];
            const sz = PipelineIR.fmtBytes(topRes.bytes);
            const rLbl = [topRes.tensorName, sz, topRes.bankGroup].filter(Boolean).join(' · ');
            const rs = roleStyle(topRes.tensorRole);
            ctx.save();
            ctx.font = `700 10px ${FONT_UI}`;
            const pw = Math.min(bw - 12, ctx.measureText(rLbl).width + 12);
            const px = x + (bw - pw) / 2;
            const py = bh >= 100 ? y + bh - 38 : y + 4;
            ctx.fillStyle = rs.fill;
            ctx.strokeStyle = rs.border;
            ctx.lineWidth = 1;
            drawRoundRect(ctx, px, py, pw, 16, 4);
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = rs.text;
            ctx.textAlign = 'center';
            ctx.fillText(rLbl, x + bw / 2, py + 11.5, pw - 6);
            ctx.restore();
          }
        }

        if (isLive && u.kind === 'compute') {
          const pulse = 0.22 + 0.18 * Math.sin(state.animPhase * 4.5);
          ctx.save();
          ctx.strokeStyle = `rgba(225, 29, 72, ${pulse})`;
          ctx.lineWidth = 4;
          drawRoundRect(ctx, x - 3, y - 3, bw + 6, bh + 6, 10);
          ctx.stroke();
          ctx.restore();
        }

        ctx.fillStyle = st.text;
        ctx.textAlign = 'center';
        ctx.font = `700 12.5px ${FONT_UI}`;
        const cy = u.id === 'OUT' ? (vy + vh / 2) : (y + (bh >= 50 ? bh * 0.38 : bh * 0.50));
        ctx.fillText(u.label, x + bw / 2, cy);

        if (u.sublabel && bh >= 34) {
          ctx.font = `500 10px ${FONT_MONO}`;
          ctx.globalAlpha = u.kind === 'sync' ? 0.9 : 0.78;
          const subTxt = isLive && activeEv.tensorName && bh >= 48
            ? `${activeEv.opcode} · ${activeEv.tensorName}`
            : u.sublabel;
          ctx.fillText(subTxt, x + bw / 2, cy + 14, bw - 10);
          ctx.globalAlpha = 1;
        }

        if (isStalled) {
          ctx.save();
          ctx.fillStyle = '#dc2626';
          drawRoundRect(ctx, x + bw - 54, y + 4, 50, 16, 4);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.font = `700 9.5px ${FONT_UI}`;
          ctx.fillText('WAIT 阻塞', x + bw - 29, y + 15);
          ctx.restore();
        }

        unitHitBoxes.push({ unit: u, occ, activeEv, residents, x: offX + x * sc, y: offY + y * sc, w: bw * sc, h: bh * sc });
      }

      // Draw Floating Tensor Identity Capsules cleanly on top layer
      for (const lbl of activePacketLabels) {
        ctx.save();
        ctx.font = `700 10.5px ${FONT_UI}`;
        const fullText = `${lbl.text} [${lbl.slot}]`;
        const tw = ctx.measureText(fullText).width + 12;
        const bx = Math.max(8, Math.min(profile.canvas.width - tw - 8, lbl.x - tw / 2));
        const by = lbl.y - 10;
        ctx.shadowColor = 'rgba(15,23,42,0.18)';
        ctx.shadowBlur = 6;
        ctx.fillStyle = lbl.rs.fill;
        ctx.strokeStyle = lbl.rs.border;
        ctx.lineWidth = 1.4;
        drawRoundRect(ctx, bx, by, tw, 18, 5);
        ctx.fill(); ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = lbl.rs.text;
        ctx.textAlign = 'center';
        ctx.fillText(fullText, bx + tw / 2, by + 12.5);
        ctx.restore();
      }

      // Dashed stall source arrow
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

    function updateTelemetryDOM(snap) {
      const ver = getActiveVersion();
      const state = host.state;
      const cyc = Math.round(state.playhead * (ver.freqGhz || 1.65) * 1000);
      const cycEl = document.getElementById('coreCycleReadout');
      if (cycEl) cycEl.textContent = `${cyc.toLocaleString()} cyc · ${state.playhead.toFixed(2)} μs`;
      const pr = document.getElementById('coreScrubReadout');
      if (pr) pr.textContent = host.fmtTime(state.playhead);

      // Memoize active instruction key so DOM ONLY updates when active instruction set changes!
      const activeKey = snap.active.map(e => e.id).join(',') + '|' + snap.stalled.map(e => e.id).join(',') + '|' + state.coreFilterLine;
      if (activeKey === lastActiveKey) return;
      lastActiveKey = activeKey;

      // Update source & instruction CSS active classes without rebuilding lists
      const srcScroll = document.getElementById('coreSrcScroll');
      const isaScroll = document.getElementById('coreIsaScroll');
      const activeIds = new Set(snap.active.map(e => e.id));
      let firstActiveEl = null;
      if (srcScroll) {
        srcScroll.querySelectorAll('.c-line').forEach(el => {
          const ln = Number(el.dataset.line);
          const on = snap.activeLines.has(ln);
          el.classList.toggle('active', on);
          if (on && !firstActiveEl) firstActiveEl = el;
        });
        if (state.playing && firstActiveEl) firstActiveEl.scrollIntoView({ block: 'nearest' });
      }
      if (isaScroll) {
        isaScroll.querySelectorAll('.i-line').forEach(el => {
          el.classList.toggle('active', activeIds.has(Number(el.dataset.evid)));
        });
      }

      const badge = document.getElementById('coreSrcBadge');
      if (badge) {
        const nums = Array.from(snap.activeLines.keys()).sort((a, b) => a - b);
        badge.textContent = state.coreFilterLine > 0
          ? `已锁定 Line ${state.coreFilterLine}`
          : (nums.length ? `并发 Line ${nums.join(', ')}` : '空闲');
      }
      const isaBadge = document.getElementById('coreIsaBadge');
      if (isaBadge) isaBadge.textContent = `活跃 ${snap.active.length} / ${ver.events.length} 条`;

      // Right Monitor: Active Instructions with Tensor Identity, Data Volume, BankGroup, L2 Policy, Throughput
      const activeList = document.getElementById('coreActiveInstList');
      if (activeList) {
        if (!snap.active.length) {
          activeList.innerHTML = '<div class="empty-note">当前 Cycle 处于空闲 / 同步间隙</div>';
        } else {
          activeList.innerHTML = snap.active.map(ev => {
            const lane = LANES[ev.laneId];
            const rs = roleStyle(ev.tensorRole);
            const sz = PipelineIR.fmtBytes(ev.bytes);
            const bwTxt = ev.bwGbs ? `${ev.bwGbs.toFixed(1)} GB/s` : '';
            return `
              <div class="mon-inst">
                <div class="mon-inst-top">
                  <span class="mon-pipe" style="background:${lane.color}">${lane.subcore} · ${lane.short}</span>
                  <span class="mon-slot ${ev.slot.toLowerCase()}">${ev.slot}</span>
                  <span class="mon-ln">${ev.srcLine ? 'L' + ev.srcLine : 'IR'}</span>
                </div>
                <div class="mon-tensor-row">
                  <span class="mon-tensor-pill" style="background:${rs.fill};border-color:${rs.border};color:${rs.text}">${escHtml(ev.tensorName || rs.label)}</span>
                  ${sz ? `<span class="mon-meta-chip">${sz}${ev.dtype ? ' · ' + escHtml(ev.dtype) : ''}</span>` : ''}
                  ${ev.bankGroup ? `<span class="mon-meta-chip bg">${escHtml(ev.bankGroup)}</span>` : ''}
                  ${ev.l2Policy ? `<span class="mon-meta-chip l2">${escHtml(ev.l2Policy)}</span>` : ''}
                </div>
                <div class="mon-inst-op mono">${escHtml(ev.opcode)}${ev.layout ? ' · ' + escHtml(ev.layout) : ''}</div>
                <div class="mon-inst-path">${escHtml(ev.srcMem)} → ${escHtml(ev.dstMem)}${bwTxt ? ' · ' + bwTxt : ''}</div>
              </div>
            `;
          }).join('');
        }
      }

      // Buffer Residency Bars + Resident Tensor/BankGroup tags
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
          const res = snap.bufferResidents.get(id) || [];
          const resTxt = res.map(r => [r.tensorName, PipelineIR.fmtBytes(r.bytes), r.bankGroup].filter(Boolean).join(' ')).join(' / ');
          return `
            <div class="buf-row">
              <div class="buf-head"><span>${lbl}</span><b class="mono">${val}%</b></div>
              ${resTxt ? `<div class="buf-res-tags" title="${escHtml(resTxt)}">${escHtml(resTxt)}</div>` : ''}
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
          stallBox.innerHTML = `<strong>✓ 当前拍无同步阻塞</strong><div>流水并行推进中（可点底部「⚡ 下一阻塞」定位空泡）</div>`;
        }
      }
    }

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
    }

    function renderFrame() {
      const ver = getActiveVersion();
      const snap = PipelineIR.sampleAtTime(ver, host.state.playhead);
      renderArchCanvas(snap);
      renderScrubber();
      updateTelemetryDOM(snap);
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
            const resHtml = (uHit.residents || []).map(r => {
              const sz = PipelineIR.fmtBytes(r.bytes);
              return `<div class="tt-row"><span>${r.state === 'writing' ? '正在写入' : '正在读取'}</span><b>${escHtml(r.tensorName)}${sz ? ' · ' + sz : ''}${r.bankGroup ? ' · ' + escHtml(r.bankGroup) : ''}</b></div>`;
            }).join('');
            host.showTooltip(e.clientX, e.clientY, `
              <strong>${escHtml(u.label)} ${u.sublabel ? '· ' + escHtml(u.sublabel) : ''}</strong>
              ${uHit.occ != null ? `<div class="tt-row"><span>当前水位</span><b>${uHit.occ}%</b></div>` : ''}
              ${resHtml || '<div class="tt-row"><span>驻留数据</span><b>空闲待命</b></div>'}
              <div class="tt-hint">点击跳转到该硬件单元关联的活跃指令</div>
            `);
            return;
          }
          const pHit = pathHitBoxes.find(b => Math.hypot(x - b.cx, y - b.cy) < 18);
          if (pHit) {
            const p = pHit.path;
            const ev = pHit.liveEvents[0];
            const sz = ev ? PipelineIR.fmtBytes(ev.bytes) : '';
            host.showTooltip(e.clientX, e.clientY, `
              <strong>通路 · ${escHtml(p.label)} (${escHtml(p.from)} → ${escHtml(p.to)})</strong>
              ${ev ? `
                <div class="tt-row"><span>搬运数据</span><b>${escHtml(ev.tensorName || ev.opcode)}${sz ? ' · ' + sz : ''}</b></div>
                ${ev.bankGroup ? `<div class="tt-row"><span>BankGroup</span><b>${escHtml(ev.bankGroup)}</b></div>` : ''}
                ${ev.dtype ? `<div class="tt-row"><span>精度 / 布局</span><b>${escHtml(ev.dtype)}${ev.layout ? ' · ' + escHtml(ev.layout) : ''}</b></div>` : ''}
                ${ev.bwGbs ? `<div class="tt-row"><span>估算瞬时带宽</span><b>${ev.bwGbs.toFixed(1)} GB/s</b></div>` : ''}
              ` : '<div class="tt-row"><span>活跃状态</span><b>当前拍空闲</b></div>'}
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
              host.toast(`已定位至 ${uHit.unit.label}: ${match.tensorName || match.opcode}`);
              lastActiveKey = '';
              renderFrame();
            }
          }
        });
      }

      const scrub = document.getElementById('coreMiniCanvas');
      if (scrub) {
        let scrubbing = false;
        const seek = (clientX) => {
          const rect = scrub.getBoundingClientRect();
          const r = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
          host.state.playhead = r * host.state.totalSpan;
          renderFrame();
        };
        scrub.addEventListener('mousedown', (e) => { scrubbing = true; seek(e.clientX); });
        window.addEventListener('mousemove', (e) => { if (scrubbing) seek(e.clientX); });
        window.addEventListener('mouseup', () => { scrubbing = false; });
      }
    }

    function invalidateCode() { lastCodeKey = ''; lastActiveKey = ''; }

    bindInteractions();
    return { renderStructure, renderFrame, invalidateCode, render: renderStructure };
  }

  return { create };
});
