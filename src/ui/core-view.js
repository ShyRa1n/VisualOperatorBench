(function (root, factory) {
  root.CoreView = factory(root.ArchProfiles, root.PipelineIR);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (ArchProfiles, PipelineIR) {
  'use strict';

  const LANES = PipelineIR.LANES;
  const ROLE_COLORS = PipelineIR.TENSOR_ROLE_COLORS;

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Zero-indexed Ascend A5 naming helpers (internal AIV1/AIV2 -> displayed AIV0/AIV1)
  function fmtSubcore(sc) {
    if (sc === 'AIV1') return 'AIV0';
    if (sc === 'AIV2') return 'AIV1';
    return sc || '';
  }

  function fmtMem(m) {
    return String(m || '')
      .replace(/^AIV1\./, 'AIV0.')
      .replace(/^AIV2\./, 'AIV1.')
      .replace(/\.SFU$/, '.VEC')
      .replace(/\.VECTOR$/, '.VEC')
      .replace(/\.SCALAR$/, '.Scalar')
      .replace(/^OUT$/, 'GM')
      .replace(/^SSBuf$/, 'Sync');
  }

  function getVersionSpan(ver, fallbackSpan) {
    let maxEnd = 0;
    for (const ev of (ver && ver.events ? ver.events : [])) {
      const end = ev.startUs + ev.durUs;
      if (end > maxEnd) maxEnd = end;
    }
    return Math.max(0.01, maxEnd || (ver && ver.traceSpanUs) || fallbackSpan || 1);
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
    if (dashed) ctx.setLineDash([4, 3.5]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    ctx.setLineDash([]);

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

  // Draw reference-style rounded pipe pill badge with subtle circular port dot
  function drawPipePill(ctx, cx, cy, label, pipe) {
    const palette = {
      MTE2:    { fill: '#fde2e4', border: '#e5989b', text: '#334155' },
      MTE3:    { fill: '#dbeafe', border: '#93c5fd', text: '#1e3a8a' },
      MTE1:    { fill: '#e0f2fe', border: '#7dd3fc', text: '#0c4a6e' },
      FIXP_GM: { fill: '#fef3c7', border: '#fcd34d', text: '#78350f' },
      FIXP_UB: { fill: '#fef3c7', border: '#fbbf24', text: '#78350f' },
      UB_L1:   { fill: '#dcfce7', border: '#86efac', text: '#14532d' },
      CUBE:    { fill: '#dcfce7', border: '#86efac', text: '#14532d' },
      VECTOR:  { fill: '#dcfce7', border: '#86efac', text: '#14532d' },
      SCALAR:  { fill: '#f1f5f9', border: '#cbd5e1', text: '#475569' },
      SYNC:    { fill: '#fee2e2', border: '#fca5a5', text: '#991b1b' }
    };
    const st = palette[pipe] || palette.SCALAR;
    ctx.save();
    ctx.font = '600 8.5px "Segoe UI Variable Text", sans-serif';
    const showDot = /^(MTE1|MTE2|MTE3|FixPipe|UB0→L1|L1→UB0|UB1→L1|L1→UB1|UB2→L1|L1→UB2)$/.test(label);
    const tw = ctx.measureText(label).width + (showDot ? 18 : 10);
    const th = 14;
    const x = cx - tw / 2;
    const y = cy - th / 2;
    ctx.fillStyle = st.fill;
    ctx.strokeStyle = st.border;
    ctx.lineWidth = 0.9;
    drawRoundRect(ctx, x, y, tw, th, th / 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = st.text;
    ctx.textAlign = 'center';
    ctx.fillText(label, showDot ? cx - 4 : cx, cy + 3);

    if (showDot) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = st.border;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(x + tw - 6.5, cy, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Parse BankGroup strings such as "BG0-1", "BG4-5", "BG2", "L0C-B0" into [start, end]
  function parseBankGroupRange(bgStr, numBgs) {
    if (!bgStr || !numBgs) return null;
    const s = String(bgStr).toUpperCase();
    const mRange = s.match(/BG\s*(\d+)\s*[-~]\s*(\d+)/);
    if (mRange) {
      const a = Math.max(0, Math.min(numBgs - 1, parseInt(mRange[1], 10)));
      const b = Math.max(a, Math.min(numBgs - 1, parseInt(mRange[2], 10)));
      return [a, b];
    }
    const mSingle = s.match(/(?:BG|B)\s*(\d+)/);
    if (mSingle) {
      const a = Math.max(0, Math.min(numBgs - 1, parseInt(mSingle[1], 10)));
      return [a, a];
    }
    return null;
  }

  // Infer realistic byte volume when an instruction omits `bytes` (e.g. legacy CUBE/VECTOR tuples)
  function resolveAllocBytes(unitId, ev) {
    if (ev.bytes > 0) return { bytes: ev.bytes, estimated: false };
    const args = String(ev.args || '');
    const mM = args.match(/\bM\s*=\s*(\d+)/i);
    const mN = args.match(/\bN\s*=\s*(\d+)/i);
    const mK = args.match(/\bK\s*=\s*(\d+)/i);
    if (unitId === 'AIC.L0C' && mM && mN) {
      return { bytes: Number(mM[1]) * Number(mN[1]) * 4, estimated: true };
    }
    if (unitId === 'AIC.L0A' && mM && mK) {
      return { bytes: Number(mM[1]) * Number(mK[1]) * 2, estimated: true };
    }
    if (unitId === 'AIC.L0B' && mK && mN) {
      return { bytes: Number(mK[1]) * Number(mN[1]) * 2, estimated: true };
    }
    const defaults = {
      'AIC.L1': 32768,
      'AIC.L0A': 16384,
      'AIC.L0B': 16384,
      'AIC.BT': 4096,
      'AIC.FP': 4096,
      'AIC.L0C': 32768,
      'AIV1.UB': 16384,
      'AIV2.UB': 16384,
      'AIV1.REG': 4096,
      'AIV2.REG': 4096
    };
    return { bytes: defaults[unitId] || 4096, estimated: true };
  }

  /**
   * Build true-capacity cell-level occupancy for every on-chip buffer unit (1 cell = 1 KB).
   * Combines active transfers (writing/reading with live progress) and recently written
   * resident tensors so fine 1KB cells accurately reflect tile footprint, Ping/Pong, and BankGroup.
   */
  function buildBufferCellMap(profile, ver, snap) {
    const gridCfg = profile.capacityGrid || { cellKb: 1, cellSize: 8, gap: 0, pad: 0 };
    const cellKb = gridCfg.cellKb || 1;
    const cellBytes = cellKb * 1024;
    const events = ver.events || [];
    const tUs = snap.tUs;
    const result = new Map();

    const activeEntries = new Map();
    const pushActive = (uid, item) => {
      if (!activeEntries.has(uid)) activeEntries.set(uid, []);
      const arr = activeEntries.get(uid);
      if (arr.some(x => x.ev.id === item.ev.id && x.state === item.state)) return;
      arr.push(item);
    };

    for (const ev of snap.active) {
      if (ev.dstMem) pushActive(ev.dstMem, { ev, state: 'writing', progress: ev.progress });
      if (ev.srcMem && ev.srcMem !== ev.dstMem) pushActive(ev.srcMem, { ev, state: 'reading', progress: ev.progress });

      if (ev.pipe === 'CUBE') {
        pushActive('AIC.L0A', {
          ev: Object.assign({}, ev, {
            tensorName: ev.tensorName ? `${ev.tensorName} · A` : 'L0A 左矩阵',
            tensorRole: 'input_a',
            bytes: ev.bytes > 0 ? Math.min(32768, Math.max(8192, Math.round(ev.bytes / 2))) : 0
          }),
          state: 'reading',
          progress: ev.progress
        });
        pushActive('AIC.L0B', {
          ev: Object.assign({}, ev, {
            tensorName: ev.tensorName ? `${ev.tensorName} · B` : 'L0B 右矩阵',
            tensorRole: 'input_b',
            bytes: ev.bytes > 0 ? Math.min(32768, Math.max(8192, Math.round(ev.bytes / 2))) : 0
          }),
          state: 'reading',
          progress: ev.progress
        });
        pushActive('AIC.L0C', { ev, state: 'writing', progress: ev.progress });
      } else if (ev.pipe === 'FIXP_GM' || ev.pipe === 'FIXP_UB') {
        pushActive('AIC.L0C', { ev, state: 'reading', progress: ev.progress });
      } else if (ev.pipe === 'VECTOR') {
        const regId = ev.subcore === 'AIV2' ? 'AIV2.REG' : 'AIV1.REG';
        const ubId = ev.subcore === 'AIV2' ? 'AIV2.UB' : 'AIV1.UB';
        pushActive(regId, {
          ev: Object.assign({}, ev, { bytes: 4096, tensorName: ev.tensorName || 'VR 向量寄存器' }),
          state: 'writing',
          progress: ev.progress
        });
        pushActive(ubId, { ev, state: 'reading', progress: ev.progress });
      }
    }

    // Track recently completed writes (still resident until consumed by a subsequent read on the same slot)
    const residentMap = new Map();
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const endUs = ev.startUs + ev.durUs;
      if (ev.startUs > tUs) break;
      if (endUs > tUs) continue;

      const writeUnit = ev.pipe === 'CUBE' ? 'AIC.L0C' : ev.dstMem;
      if (writeUnit) {
        if (!residentMap.has(writeUnit)) residentMap.set(writeUnit, new Map());
        const key = `${ev.slot || 'PING'}|${ev.tensorName || ev.opcode}`;
        residentMap.get(writeUnit).set(key, ev);
      }

      const readUnits = [];
      if (ev.srcMem && ev.srcMem !== writeUnit) readUnits.push(ev.srcMem);
      if (ev.pipe === 'CUBE') { readUnits.push('AIC.L0A', 'AIC.L0B'); }
      if (ev.pipe === 'FIXP_GM' || ev.pipe === 'FIXP_UB') { readUnits.push('AIC.L0C'); }
      for (const ru of readUnits) {
        const rSlotMap = residentMap.get(ru);
        if (!rSlotMap || !rSlotMap.size) continue;
        const evSlot = ev.slot || 'PING';
        for (const [k, rev] of rSlotMap.entries()) {
          if ((rev.slot || 'PING') === evSlot && (rev.startUs + rev.durUs) <= ev.startUs + 1e-6) {
            rSlotMap.delete(k);
            break;
          }
        }
      }
    }

    for (const u of profile.units) {
      if (u.kind !== 'buffer' || !u.grid) continue;
      const { cols, rows, splitAxis, bankGroups } = u.grid;
      const totalCells = cols * rows;
      const cells = new Array(totalCells).fill(null);
      const allocations = [];
      let overflow = false;

      const queue = [];
      const seenActiveKey = new Set();
      for (const act of (activeEntries.get(u.id) || [])) {
        const k = `${act.ev.slot || 'PING'}|${act.ev.tensorName || act.ev.opcode}`;
        seenActiveKey.add(k);
        queue.push(act);
      }
      const resEntries = residentMap.get(u.id);
      if (resEntries) {
        const recent = Array.from(resEntries.values())
          .sort((a, b) => (b.startUs + b.durUs) - (a.startUs + a.durUs))
          .slice(0, 4);
        for (const rev of recent) {
          const k = `${rev.slot || 'PING'}|${rev.tensorName || rev.opcode}`;
          if (seenActiveKey.has(k)) continue;
          queue.push({ ev: rev, state: 'resident', progress: 1 });
        }
      }

      // Candidate cell index ordering respecting BankGroup columns & Ping/Pong partition
      const getCandidateIndices = (slot, bgStr) => {
        const halfRows = Math.max(1, Math.floor(rows / 2));
        const halfCols = Math.max(1, Math.floor(cols / 2));
        const isPong = String(slot || '').toUpperCase() === 'PONG';
        const bgRange = parseBankGroupRange(bgStr, bankGroups);
        const primary = [];
        const secondary = [];

        if (splitAxis === 'col') {
          // 32x8 UB grid: cols 0..15 = PING (128KB), cols 16..31 = PONG (128KB); BG0..BG7 = 4 cols x 8 rows each
          const colsPerBg = bankGroups ? Math.max(1, Math.floor(cols / bankGroups)) : 4;
          if (bgRange) {
            const c0 = bgRange[0] * colsPerBg;
            const c1 = Math.min(cols - 1, (bgRange[1] + 1) * colsPerBg - 1);
            for (let c = c0; c <= c1; c++) {
              for (let r = 0; r < rows; r++) primary.push(r * cols + c);
            }
          }
          const hStart = isPong ? halfCols : 0;
          const hEnd = isPong ? cols : halfCols;
          for (let c = hStart; c < hEnd; c++) {
            for (let r = 0; r < rows; r++) {
              const idx = r * cols + c;
              if (!primary.includes(idx)) (bgRange ? secondary : primary).push(idx);
            }
          }
          for (let c = 0; c < cols; c++) {
            for (let r = 0; r < rows; r++) {
              const idx = r * cols + c;
              if (!primary.includes(idx) && !secondary.includes(idx)) secondary.push(idx);
            }
          }
        } else if (splitAxis === 'row') {
          // 2D SRAM grid (L1 16x32, L0C 16x16, L0A/B 8x8): top half rows = PING, bottom half = PONG
          const rStart = isPong ? halfRows : 0;
          const rEnd = isPong ? rows : halfRows;
          if (bgRange && bankGroups && cols % bankGroups === 0) {
            const colsPerBg = cols / bankGroups;
            const c0 = bgRange[0] * colsPerBg;
            const c1 = Math.min(cols - 1, (bgRange[1] + 1) * colsPerBg - 1);
            for (let r = rStart; r < rEnd; r++) {
              for (let c = c0; c <= c1; c++) primary.push(r * cols + c);
            }
          }
          for (let r = rStart; r < rEnd; r++) {
            for (let c = 0; c < cols; c++) {
              const idx = r * cols + c;
              if (!primary.includes(idx)) (bgRange && bankGroups ? secondary : primary).push(idx);
            }
          }
          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const idx = r * cols + c;
              if (!primary.includes(idx) && !secondary.includes(idx)) secondary.push(idx);
            }
          }
        } else {
          for (let i = 0; i < totalCells; i++) primary.push(i);
        }

        return primary.concat(secondary);
      };

      for (const item of queue) {
        const ev = item.ev;
        const { bytes, estimated } = resolveAllocBytes(u.id, ev);
        const rawCells = Math.max(1, Math.ceil(bytes / cellBytes));
        if (rawCells > totalCells) overflow = true;
        const need = Math.min(totalCells, rawCells);

        const order = getCandidateIndices(ev.slot, ev.bankGroup);
        const picked = [];
        for (const idx of order) {
          if (picked.length >= need) break;
          if (cells[idx] === null) picked.push(idx);
        }
        if (picked.length < need && item.state !== 'resident') {
          for (const idx of order) {
            if (picked.length >= need) break;
            if (cells[idx] && cells[idx].state === 'resident' && !picked.includes(idx)) {
              picked.push(idx);
            }
          }
        }
        if (picked.length < rawCells && item.state !== 'resident') {
          overflow = true;
        }
        if (!picked.length) continue;

        const alloc = {
          id: `${ev.id}_${item.state}_${allocations.length}`,
          ev,
          tensorName: ev.tensorName || ev.opcode,
          tensorRole: ev.tensorRole || 'intermediate',
          bytes,
          estimated,
          cellsNeeded: rawCells,
          cellsAssigned: picked.length,
          bankGroup: ev.bankGroup || '',
          dtype: ev.dtype || '',
          layout: ev.layout || '',
          slot: ev.slot || 'PING',
          state: item.state,
          progress: item.progress,
          opcode: ev.opcode || '',
          indices: picked
        };
        allocations.push(alloc);

        for (let k = 0; k < picked.length; k++) {
          const idx = picked[k];
          let cellFill = 1;
          if (item.state === 'writing') {
            const pCells = item.progress * picked.length;
            cellFill = Math.max(0.06, Math.min(1, pCells - k));
          }
          cells[idx] = {
            alloc,
            seqIdx: k,
            seqTotal: picked.length,
            cellFill,
            state: item.state
          };
        }
      }

      let usedCells = 0;
      for (let i = 0; i < totalCells; i++) {
        if (cells[i]) usedCells++;
      }
      const capacityKb = u.capacityKb || totalCells * cellKb;
      const usedKb = Math.min(capacityKb, usedCells * cellKb);
      const pct = Math.round((usedCells / totalCells) * 100);

      result.set(u.id, {
        unit: u,
        cols,
        rows,
        totalCells,
        usedCells,
        usedKb,
        capacityKb,
        cellKb,
        pct,
        overflow,
        cells,
        allocations
      });
    }

    return result;
  }

  /**
   * Choose clean 2D block dimensions (cols x rows) inside a 16-column fine GM grid
   * so each Tile occupies an exact rectangular block of 1KB (or gmCellKb) fine cells.
   */
  function pickGmTileBlockShape(tileCells, gridCols) {
    if (tileCells >= 64) return { tw: Math.min(gridCols, 8), th: Math.ceil(tileCells / Math.min(gridCols, 8)) };
    if (tileCells >= 32) return { tw: 8, th: Math.ceil(tileCells / 8) };
    if (tileCells >= 16) return { tw: 4, th: Math.ceil(tileCells / 4) };
    if (tileCells >= 8)  return { tw: 4, th: Math.ceil(tileCells / 4) };
    if (tileCells >= 4)  return { tw: 2, th: Math.ceil(tileCells / 2) };
    if (tileCells >= 2)  return { tw: 2, th: 1 };
    return { tw: 1, th: 1 };
  }

  /**
   * Build single-core GM Uniform Fine-Cell Partition model (`16 x 90` seamless 8x8px cells).
   * Uses `gmCellKb = 1 KB` (exact 1:1 parity with on-chip L1/L0/UB!) whenever single-core
   * GM tiles fit in 1,440 cells, auto-scaling by powers of 2 only for huge traces.
   */
  function buildGmTileModel(ver, snap, gmUnit) {
    const [gx, gy, gw, gh] = gmUnit.rect;
    const gmGrid = gmUnit.gmGrid || { cols: 16, rows: 90, cellSize: 8 };
    const gridCols = gmGrid.cols;
    const gridRows = gmGrid.rows;
    const cs = gmGrid.cellSize || 8;
    const events = ver.events || [];
    const tUs = snap.tUs;
    const roleRank = { input_a: 1, input_b: 2, weight: 2, bias: 3, index: 4, intermediate: 5, output: 9 };

    // Collect GM-side transfers grouped by (dir, role, tensorName)
    const groups = new Map();
    for (const ev of events) {
      const isWrite = ev.dstMem === 'OUT' || ev.pipe === 'MTE3' || ev.pipe === 'FIXP_GM';
      const isRead = !isWrite && (ev.srcMem === 'OUT' || ev.pipe === 'MTE2');
      if (!isRead && !isWrite) continue;
      const dir = isWrite ? 'write' : 'read';
      const role = ev.tensorRole || (isWrite ? 'output' : 'input_a');
      const name = ev.tensorName || (isWrite ? 'Out 输出' : '输入 Tile');
      const key = `${dir}|${role}|${name}`;
      if (!groups.has(key)) {
        groups.set(key, {
          key,
          dir,
          role,
          name,
          rank: roleRank[role] || (isWrite ? 9 : 5),
          events: []
        });
      }
      groups.get(key).events.push(ev);
    }

    const regions = Array.from(groups.values()).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    const eventTileMap = new Map();
    const activeTiles = [];

    for (const reg of regions) {
      const byteSamples = reg.events.map(e => e.bytes || 0).filter(b => b > 0);
      reg.tileBytes = byteSamples.length ? byteSamples[0] : (reg.dir === 'write' ? 16384 : 32768);
      reg.tileCount = reg.events.length;
      reg.totalBytes = reg.events.reduce((s, e) => s + (e.bytes || reg.tileBytes), 0);
    }

    // Pick smallest power-of-2 gmCellKb (starting at 1 KB = 1:1 with on-chip!) so all regions fit in gridRows
    let gmCellKb = 1;
    for (let attempt = 0; attempt < 8; attempt++) {
      let rowsNeeded = 0;
      for (const reg of regions) {
        const tc = Math.max(1, Math.ceil(reg.tileBytes / (gmCellKb * 1024)));
        const { tw, th } = pickGmTileBlockShape(tc, gridCols);
        const perBand = Math.max(1, Math.floor(gridCols / tw));
        rowsNeeded += Math.ceil(reg.tileCount / perBand) * th;
      }
      if (rowsNeeded <= gridRows) break;
      gmCellKb *= 2;
    }

    // Pack regions & tiles cleanly onto exact integer (col, row) grid cells
    let curRow = 0;
    for (const reg of regions) {
      const tileCells = Math.max(1, Math.ceil(reg.tileBytes / (gmCellKb * 1024)));
      const { tw, th } = pickGmTileBlockShape(tileCells, gridCols);
      const perBand = Math.max(1, Math.floor(gridCols / tw));
      const bands = Math.ceil(reg.tileCount / perBand);
      const startRow = curRow;
      const usedRows = Math.min(gridRows - startRow, bands * th);

      reg.tileCells = tileCells;
      reg.startRow = startRow;
      reg.rowSpan = usedRows;
      reg.rect = [gx, gy + startRow * cs, gw, usedRows * cs];
      reg.tiles = [];

      let doneCount = 0;
      let activeCount = 0;
      for (let i = 0; i < reg.events.length; i++) {
        const ev = reg.events[i];
        const band = Math.floor(i / perBand);
        const colInBand = i % perBand;
        const c0 = colInBand * tw;
        const r0 = startRow + band * th;
        if (r0 >= gridRows) break;
        const clampedTh = Math.min(th, gridRows - r0);
        const tx = gx + c0 * cs;
        const ty = gy + r0 * cs;
        const endUs = ev.startUs + ev.durUs;
        let state = 'idle';
        let progress = 0;
        if (tUs >= ev.startUs && tUs <= endUs) {
          state = reg.dir === 'write' ? 'writing' : 'reading';
          progress = ev.durUs > 0 ? Math.max(0, Math.min(1, (tUs - ev.startUs) / ev.durUs)) : 0.5;
          activeCount++;
        } else if (tUs > endUs) {
          state = reg.dir === 'write' ? 'written' : 'read_done';
          progress = 1;
          doneCount++;
        }
        const tile = {
          id: `${reg.key}_${i}`,
          region: reg,
          idx: i,
          label: `T${i}`,
          ev,
          bytes: ev.bytes || reg.tileBytes,
          dir: reg.dir,
          role: reg.role,
          state,
          progress,
          c0,
          r0,
          tw,
          th: clampedTh,
          rect: [tx, ty, tw * cs, clampedTh * cs]
        };
        reg.tiles.push(tile);
        eventTileMap.set(ev.id, tile);
        if (state === 'reading' || state === 'writing') activeTiles.push(tile);
      }
      reg.doneCount = doneCount;
      reg.activeCount = activeCount;
      curRow = Math.min(gridRows, startRow + usedRows);
    }

    return { regions, eventTileMap, activeTiles, gmCellKb, gridCols, gridRows, cs };
  }

  /**
   * Draw a granularity-matched segmented Tile Packet gliding along an active datapath.
   * Larger byte transfers visually appear as larger multi-segment tile blocks (e.g. 64KB > 32KB > 16KB > 4KB).
   */
  function drawTilePacket(ctx, pts, ev, rs, animPhase) {
    const bytes = ev.bytes || 0;
    const prog = Math.max(0.05, Math.min(0.95, ev.progress));
    const pt = samplePolyline(pts, prog);

    // Subtle trailing flow dots behind the main tile packet for direction clarity
    for (let d = 1; d <= 2; d++) {
      const tp = prog - d * 0.14;
      if (tp <= 0.02) continue;
      const tpt = samplePolyline(pts, tp);
      ctx.save();
      ctx.fillStyle = rs.border;
      ctx.globalAlpha = 0.55 - d * 0.18;
      ctx.beginPath();
      ctx.arc(tpt.x, tpt.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Visual packet geometry scales with transfer granularity (bytes)
    let segCols = 1, segRows = 1, segSz = 6;
    if (bytes >= 65536)      { segCols = 4; segRows = 2; segSz = 5.5; }
    else if (bytes >= 32768) { segCols = 4; segRows = 1; segSz = 6.0; }
    else if (bytes >= 16384) { segCols = 2; segRows = 1; segSz = 6.5; }
    else                     { segCols = 1; segRows = 1; segSz = 6.5; }

    const pw = segCols * segSz;
    const ph = segRows * segSz;
    const isVertical = Math.abs(Math.sin(pt.angle)) > 0.7;

    ctx.save();
    ctx.translate(pt.x, pt.y);
    if (isVertical) ctx.rotate(Math.PI / 2);
    ctx.shadowColor = rs.border;
    ctx.shadowBlur = 5 + 2 * Math.sin(animPhase * 6);
    ctx.fillStyle = rs.fill;
    ctx.strokeStyle = rs.border;
    ctx.lineWidth = 1.4;
    drawRoundRect(ctx, -pw / 2, -ph / 2, pw, ph, 2);
    ctx.fill();
    ctx.stroke();

    // Crisp internal segment gridlines so tile granularity is unmistakable in flight
    ctx.shadowBlur = 0;
    ctx.beginPath();
    for (let c = 1; c < segCols; c++) {
      const sx = -pw / 2 + c * segSz;
      ctx.moveTo(sx, -ph / 2);
      ctx.lineTo(sx, ph / 2);
    }
    for (let r = 1; r < segRows; r++) {
      const sy = -ph / 2 + r * segSz;
      ctx.moveTo(-pw / 2, sy);
      ctx.lineTo(pw / 2, sy);
    }
    ctx.strokeStyle = rs.border;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 0.7;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Zero-jitter Core Microarchitecture View with Fine 1KB Seamless Hairline Grids,
   * Single-Core GM Tile Partitioning, Granularity-Matched Transfers, and AIV1-AIC-AIV2 Sandwich Layout.
   */
  function create(host) {
    let unitHitBoxes = [];
    let pathHitBoxes = [];
    let gmTileHitBoxes = [];
    let lastCodeKey = '';
    let lastActiveKey = '';
    let hoverTarget = null; // { unitId, cellIdx, allocId }
    let hoverGmTileId = null;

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
            <span class="i-pipe" style="background:${lane.color}">${fmtSubcore(lane.subcore)}·${lane.short}</span>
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
    // 2. Reference-Style Hardware Unit Drawers (Fine 1KB Seamless Hairline Grids)
    // -----------------------------------------------------------------------
    function drawBufferGridUnit(ctx, u, cellState, gridCfg, isLive, isStalled, animPhase) {
      const [x, y, bw, bh] = u.rect;
      const { cols, rows, splitAxis, bankGroups, badgeColor, compactBadge } = u.grid;
      const cs = gridCfg.cellSize || 8;
      const hoveredHere = hoverTarget && hoverTarget.unitId === u.id;

      // Crisp pure white SRAM canvas background
      ctx.save();
      if (isLive) {
        ctx.shadowColor = cellState.overflow
          ? 'rgba(220,38,38,0.38)'
          : (badgeColor === '#15803d' ? 'rgba(21,128,61,0.24)' : 'rgba(37,99,235,0.24)');
        ctx.shadowBlur = 10;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, bw, bh);
      ctx.restore();

      // Draw occupied 1KB cells cleanly (progressively filled on writes, pulsing on reads)
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const idx = r * cols + c;
          const entry = cellState.cells[idx];
          if (!entry) continue;
          const cx = x + c * cs;
          const cy = y + r * cs;
          const rs = roleStyle(entry.alloc.tensorRole);

          if (entry.state === 'writing') {
            ctx.fillStyle = rs.fill;
            ctx.fillRect(cx, cy, cs, cs);
            const fillH = cs * entry.cellFill;
            ctx.fillStyle = rs.border;
            ctx.globalAlpha = 0.28 + 0.18 * Math.sin(animPhase * 5 + entry.seqIdx * 0.12);
            ctx.fillRect(cx, cy + cs - fillH, cs, fillH);
            ctx.globalAlpha = 1;
          } else if (entry.state === 'reading') {
            ctx.fillStyle = rs.fill;
            ctx.fillRect(cx, cy, cs, cs);
            ctx.fillStyle = rs.border;
            ctx.globalAlpha = 0.16 + 0.14 * Math.sin(animPhase * 5.5);
            ctx.fillRect(cx, cy, cs, cs);
            ctx.globalAlpha = 1;
          } else {
            // Resident occupied cell
            ctx.fillStyle = rs.fill;
            ctx.globalAlpha = 0.92;
            ctx.fillRect(cx, cy, cs, cs);
            ctx.globalAlpha = 1;
          }
        }
      }

      // Batched crisp seamless hairline gridlines (exact reference image aesthetic!)
      ctx.save();
      ctx.beginPath();
      for (let c = 1; c < cols; c++) {
        const gx = x + c * cs + 0.5;
        ctx.moveTo(gx, y);
        ctx.lineTo(gx, y + bh);
      }
      for (let r = 1; r < rows; r++) {
        const gy = y + r * cs + 0.5;
        ctx.moveTo(x, gy);
        ctx.lineTo(x + bw, gy);
      }
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 0.65;
      ctx.stroke();

      // Subtle BankGroup divider lines (every 4 cols on 32x8 UB, every 2 cols on 16x32 L1)
      if (bankGroups && cols >= 16) {
        const colsPerBg = cols / bankGroups;
        ctx.beginPath();
        for (let b = 1; b < bankGroups; b++) {
          if (splitAxis === 'col' && b === bankGroups / 2) continue;
          const gx = x + b * colsPerBg * cs + 0.5;
          ctx.moveTo(gx, y);
          ctx.lineTo(gx, y + bh);
        }
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.35)';
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }
      ctx.restore();

      // Hover highlight for hovered cell and sibling cells of the same tensor block
      if (hoveredHere) {
        ctx.save();
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const idx = r * cols + c;
            const entry = cellState.cells[idx];
            const isSameCell = hoverTarget.cellIdx === idx;
            const isSameAlloc = hoverTarget.allocId && entry && entry.alloc.id === hoverTarget.allocId;
            if (!isSameCell && !isSameAlloc) continue;
            const cx = x + c * cs;
            const cy = y + r * cs;
            ctx.strokeStyle = isSameCell ? '#0f172a' : 'rgba(15, 23, 42, 0.45)';
            ctx.lineWidth = isSameCell ? 1.5 : 0.9;
            ctx.strokeRect(cx + 0.5, cy + 0.5, cs - 1, cs - 1);
          }
        }
        ctx.restore();
      }

      // Ping / Pong dashed partition line
      if (splitAxis === 'row' && rows >= 8) {
        const midY = y + bh / 2;
        ctx.save();
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
        ctx.lineWidth = 1.0;
        ctx.setLineDash([3, 2.5]);
        ctx.beginPath();
        ctx.moveTo(x, midY);
        ctx.lineTo(x + bw, midY);
        ctx.stroke();
        ctx.restore();

        if (rows >= 16) {
          ctx.save();
          ctx.font = '700 7.5px "Cascadia Mono", monospace';
          ctx.fillStyle = 'rgba(37, 99, 235, 0.72)';
          ctx.textAlign = 'right';
          ctx.fillText('P', x - 3, y + bh * 0.25 + 3);
          ctx.fillStyle = 'rgba(5, 150, 105, 0.72)';
          ctx.fillText('Q', x - 3, y + bh * 0.75 + 3);
          ctx.restore();
        }
      } else if (splitAxis === 'col' && cols >= 16) {
        const midX = x + bw / 2;
        ctx.save();
        ctx.strokeStyle = 'rgba(21, 128, 61, 0.65)';
        ctx.lineWidth = 1.15;
        ctx.setLineDash([3, 2.5]);
        ctx.beginPath();
        ctx.moveTo(midX, y);
        ctx.lineTo(midX, y + bh);
        ctx.stroke();
        ctx.restore();

        // BG0..BG7 micro-labels placed on the wire-free side of UB (top for AIV1, bottom for AIV2!)
        const isTopCore = u.parent === 'AIV1';
        const rulerY = isTopCore ? (y - 4) : (y + bh + 10);
        const colsPerBg = cols / (bankGroups || 8);
        ctx.save();
        ctx.font = '600 7.5px "Cascadia Mono", monospace';
        ctx.textAlign = 'center';
        for (let b = 0; b < (bankGroups || 8); b++) {
          const bx = x + (b + 0.5) * colsPerBg * cs;
          ctx.fillStyle = b < 4 ? '#2563eb' : '#059669';
          ctx.fillText(`BG${b}`, bx, rulerY);
        }
        ctx.restore();
      }

      // Outer crisp border
      ctx.save();
      ctx.strokeStyle = isStalled || cellState.overflow
        ? '#dc2626'
        : (isLive ? (badgeColor || '#2563eb') : '#94a3b8');
      ctx.lineWidth = isLive || isStalled || cellState.overflow ? 1.6 : 1.0;
      ctx.strokeRect(x, y, bw, bh);
      ctx.restore();

      // Signature centered floating pill badge (L1 / L0A / L0B / BT / FP / L0C / UB / REG)
      ctx.save();
      const bFont = compactBadge ? '700 8.5px "Segoe UI Variable Text", sans-serif' : '700 10.5px "Segoe UI Variable Text", sans-serif';
      ctx.font = bFont;
      const pillW = Math.min(bw - 4, ctx.measureText(u.label).width + (compactBadge ? 8 : 12));
      const pillH = compactBadge ? 12 : 17;
      const px = x + (bw - pillW) / 2;
      const py = y + (bh - pillH) / 2;
      // Soft halo so badge pops crisply above colored cells
      ctx.shadowColor = 'rgba(255,255,255,0.92)';
      ctx.shadowBlur = 4;
      ctx.fillStyle = badgeColor || '#2563eb';
      drawRoundRect(ctx, px, py, pillW, pillH, 4);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(u.label, x + bw / 2, py + (compactBadge ? 9 : 12.2));
      ctx.restore();

      // Compact external capacity readout (placed on wire-free side)
      ctx.save();
      const capTxt = cellState.usedCells > 0
        ? `${cellState.usedKb}/${cellState.capacityKb}KB`
        : `${cellState.capacityKb}KB`;
      ctx.font = '600 8.5px "Cascadia Mono", monospace';
      ctx.fillStyle = cellState.overflow ? '#dc2626' : (cellState.usedCells > 0 ? '#1e293b' : '#64748b');

      if (u.id === 'AIV1.UB') {
        ctx.textAlign = 'left';
        ctx.fillText(`UB0 · ${capTxt} (${cellState.usedCells}/${cellState.totalCells}格)`, x, y - 14);
      } else if (u.id === 'AIV2.UB') {
        ctx.textAlign = 'left';
        ctx.fillText(`UB1 · ${capTxt} (${cellState.usedCells}/${cellState.totalCells}格)`, x, y + bh + 21);
      } else if (u.grid.labelPos === 'right') {
        ctx.textAlign = 'left';
        ctx.fillText(capTxt, x + bw + 5, y + bh / 2 + 3);
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(capTxt, x, y - 4);
      }
      ctx.restore();

      // Stall / Overflow badge
      if (isStalled || cellState.overflow) {
        ctx.save();
        const tagText = isStalled ? 'WAIT' : '溢出';
        ctx.fillStyle = '#dc2626';
        drawRoundRect(ctx, x + bw - 34, y - 14, 34, 12, 3);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 8px "Segoe UI Variable Text", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(tagText, x + bw - 17, y - 5);
        ctx.restore();
      }
    }

    // Uniform Fine Small-Cell GM Grid (16x90 seamless 8x8px cells, colored by Tensor Zone & Tile)
    function drawExternalGmUnit(ctx, u, gmModel, isLive, animPhase) {
      const [x, y, bw, bh] = u.rect;
      const cols = gmModel ? gmModel.gridCols : 16;
      const rows = gmModel ? gmModel.gridRows : 90;
      const cs = gmModel ? gmModel.cs : 8;
      const gmCellKb = gmModel ? gmModel.gmCellKb : 1;

      // Pure white base grid
      ctx.save();
      if (isLive) { ctx.shadowColor = 'rgba(220, 38, 38, 0.22)'; ctx.shadowBlur = 10; }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, bw, bh);
      ctx.restore();

      // 1. Paint colored Tensor Zones & per-Tile lifecycle fills directly on the fine 8x8px cells
      gmTileHitBoxes = [];
      const regions = gmModel ? gmModel.regions : [];
      for (const reg of regions) {
        const rs = roleStyle(reg.role);
        for (const tile of reg.tiles) {
          const [tx, ty, tw, th] = tile.rect;
          if (tile.state === 'reading') {
            ctx.fillStyle = rs.fill;
            ctx.fillRect(tx, ty, tw, th);
            ctx.fillStyle = rs.border;
            ctx.globalAlpha = 0.26 + 0.16 * Math.sin(animPhase * 6);
            ctx.fillRect(tx, ty, tw * tile.progress, th);
            ctx.globalAlpha = 1;
          } else if (tile.state === 'writing') {
            ctx.fillStyle = rs.fill;
            ctx.globalAlpha = 0.28;
            ctx.fillRect(tx, ty, tw, th);
            ctx.globalAlpha = 1;
            ctx.fillStyle = rs.fill;
            ctx.fillRect(tx, ty, tw * tile.progress, th);
            ctx.fillStyle = rs.border;
            ctx.globalAlpha = 0.28 + 0.16 * Math.sin(animPhase * 6);
            ctx.fillRect(tx, ty, tw * tile.progress, th);
            ctx.globalAlpha = 1;
          } else if (tile.state === 'written') {
            ctx.fillStyle = rs.fill;
            ctx.globalAlpha = 0.96;
            ctx.fillRect(tx, ty, tw, th);
            ctx.globalAlpha = 1;
          } else if (tile.state === 'read_done') {
            ctx.fillStyle = rs.fill;
            ctx.globalAlpha = 0.78;
            ctx.fillRect(tx, ty, tw, th);
            ctx.globalAlpha = 1;
          } else {
            // Idle: soft colored wash for input tensors, very pale green tint for unwritten output slots
            ctx.fillStyle = rs.fill;
            ctx.globalAlpha = reg.dir === 'write' ? 0.26 : 0.48;
            ctx.fillRect(tx, ty, tw, th);
            ctx.globalAlpha = 1;
          }
        }
      }

      // 2. One batched seamless fine hairline grid across ALL 16x90 cells (identical style to L1/UB/L0!)
      ctx.save();
      ctx.beginPath();
      for (let c = 1; c < cols; c++) {
        const gx = x + c * cs + 0.5;
        ctx.moveTo(gx, y);
        ctx.lineTo(gx, y + bh);
      }
      for (let r = 1; r < rows; r++) {
        const gy = y + r * cs + 0.5;
        ctx.moveTo(x, gy);
        ctx.lineTo(x + bw, gy);
      }
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.restore();

      // 3. Crisp Tile boundary outlines + active/hover highlights + centered Tensor Zone pill badges
      for (const reg of regions) {
        const rs = roleStyle(reg.role);
        const [rx, ry, rw, rh] = reg.rect;

        // Subtle per-tile borders so each transfer Tile block (e.g. 32KB = 8x4 cells) is clearly delineated
        for (const tile of reg.tiles) {
          const [tx, ty, tw, th] = tile.rect;
          const isActive = tile.state === 'reading' || tile.state === 'writing';
          const isHovered = hoverGmTileId === tile.id;
          ctx.save();
          if (isHovered) {
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
          } else if (isActive) {
            ctx.strokeStyle = rs.border;
            ctx.lineWidth = 1.65;
            ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
          } else {
            ctx.strokeStyle = rs.border;
            ctx.globalAlpha = tile.state === 'written' ? 0.42 : 0.24;
            ctx.lineWidth = 0.75;
            ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
          }
          ctx.restore();
        }

        // Crisp horizontal separator line between distinct Tensor Zones
        if (reg.startRow > 0) {
          ctx.save();
          ctx.strokeStyle = '#64748b';
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(x, ry + 0.5);
          ctx.lineTo(x + bw, ry + 0.5);
          ctx.stroke();
          ctx.restore();
        }

        // Centered floating pill badge on each colored Tensor Zone (matching L1 / UB / L0C badge style!)
        if (rh >= 14) {
          const shortName = reg.name.replace(/\s*(矩阵|输出|激活块|权重块|输入Tile)$/, '');
          const badgeTxt = rh >= 26
            ? `${shortName} · ${PipelineIR.fmtBytes(reg.tileBytes).replace(' ', '')}×${reg.tileCount}`
            : `${shortName} (${reg.tileCount})`;
          ctx.save();
          ctx.font = '700 8.5px "Segoe UI Variable Text", sans-serif';
          const pw = Math.min(bw - 8, ctx.measureText(badgeTxt).width + 10);
          const ph = 14;
          const px = rx + (rw - pw) / 2;
          const py = ry + (rh - ph) / 2;
          ctx.shadowColor = 'rgba(255,255,255,0.92)';
          ctx.shadowBlur = 4;
          ctx.fillStyle = rs.border;
          drawRoundRect(ctx, px, py, pw, ph, 4);
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.fillText(badgeTxt, rx + rw / 2, py + 10, pw - 4);
          ctx.restore();
        }
      }

      // 4. Outer crisp border of GM grid
      ctx.save();
      ctx.strokeStyle = isLive ? '#dc2626' : '#94a3b8';
      ctx.lineWidth = isLive ? 1.6 : 1.0;
      ctx.strokeRect(x, y, bw, bh);

      // Top external header above GM: red GM pill + exact cell scale
      ctx.fillStyle = '#dc2626';
      drawRoundRect(ctx, x, y - 20, 28, 16, 4);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 9.5px "Segoe UI Variable Text", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('GM', x + 14, y - 8.5);

      ctx.fillStyle = '#334155';
      ctx.font = '600 8.5px "Cascadia Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`单核 · 1格=${gmCellKb}KB`, x + 33, y - 9);

      // Bottom spec footer cleanly below GM
      ctx.fillStyle = '#64748b';
      ctx.font = '600 8px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(u.sublabel || '96GiB · 4TB/s', x + bw / 2, y + bh + 13);
      ctx.restore();
    }

    // Reference-style vertical dot-matrix L2 Cache strip (Ascend 950DT / A5: 128 MB shared L2)
    function drawL2CacheUnit(ctx, u, vy, vh, isLive, activeEv, l2Slices) {
      const [x, y, bw, bh] = u.rect;
      const isBypass = Boolean(activeEv && /bypass/i.test(activeEv.l2Policy || ''));
      ctx.save();
      if (isLive) {
        ctx.shadowColor = isBypass ? 'rgba(245, 158, 11, 0.35)' : 'rgba(220, 38, 38, 0.28)';
        ctx.shadowBlur = 10;
      }
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = isLive ? (isBypass ? '#d97706' : '#dc2626') : '#cbd5e1';
      ctx.lineWidth = isLive ? 1.5 : 1.0;
      drawRoundRect(ctx, x, y, bw, bh, 4);
      ctx.fill();
      ctx.stroke();

      // Fine vertical circular dot lattice (matching reference image L2 strip)
      const step = 7.5;
      const r = 2.6;
      ctx.beginPath();
      for (let gy = y + 6; gy <= y + bh - 18; gy += step) {
        for (let gx = x + 6; gx <= x + bw - 5; gx += step) {
          ctx.moveTo(gx + r, gy);
          ctx.arc(gx, gy, r, 0, Math.PI * 2);
        }
      }
      ctx.strokeStyle = isLive ? 'rgba(148, 163, 184, 0.62)' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 0.65;
      ctx.stroke();

      // Active per-channel L2 cache tile slices aligned with active GM<->Core datapaths
      for (const sl of (l2Slices || [])) {
        const rs = roleStyle(sl.role);
        const sh = Math.max(12, Math.min(34, Math.round((sl.bytes || 16384) / 1400)));
        const sy = Math.max(y + 8, Math.min(y + bh - sh - 18, sl.y - sh / 2));
        ctx.save();
        ctx.fillStyle = rs.fill;
        ctx.globalAlpha = sl.bypass ? 0.45 : 0.88;
        drawRoundRect(ctx, x + 2, sy, bw - 4, sh, 2.5);
        ctx.fill();
        ctx.strokeStyle = sl.bypass ? '#d97706' : rs.border;
        ctx.lineWidth = 1.2;
        if (sl.bypass) ctx.setLineDash([2.5, 2]);
        ctx.stroke();
        ctx.restore();
      }

      // Centered red L2 pill badge
      const cy = Math.max(y + 40, Math.min(y + bh - 50, vy + vh / 2));
      ctx.shadowColor = 'rgba(255,255,255,0.95)';
      ctx.shadowBlur = 5;
      ctx.fillStyle = isBypass ? '#d97706' : '#dc2626';
      drawRoundRect(ctx, x + 2, cy - 10, bw - 4, 20, 5);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 10px "Segoe UI Variable Text", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('L2', x + bw / 2, cy + 3.5);

      if (isBypass) {
        ctx.fillStyle = '#fef3c7';
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 0.9;
        drawRoundRect(ctx, x - 12, cy + 14, bw + 24, 13, 3.5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#92400e';
        ctx.font = '700 7.5px "Cascadia Mono", monospace';
        ctx.fillText('Bypass', x + bw / 2, cy + 23);
      }

      // Subtle 128MB capacity caption at bottom
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.fillRect(x + 1, y + bh - 15, bw - 2, 13);
      ctx.fillStyle = '#64748b';
      ctx.font = '600 7px "Cascadia Mono", monospace';
      ctx.fillText(u.sublabel || '128MB', x + bw / 2, y + bh - 6, bw - 2);
      ctx.restore();
    }

    // Reference-style CUBE, FixPipe, VEC, SFU, Scalar, SSBuf blocks
    function drawNonBufferUnit(ctx, u, isLive, isStalled, activeEv, animPhase) {
      const [x, y, bw, bh] = u.rect;
      const styles = {
        mma:    { fill: '#dbeafe', border: '#2563eb', badge: '#2563eb', text: '#ffffff' },
        fixp:   { fill: '#fef3c7', border: '#f59e0b', badge: '#f59e0b', text: '#ffffff' },
        simd:   { fill: '#dcfce7', border: '#16a34a', badge: '#15803d', text: '#ffffff' },
        sfu:    { fill: '#f3e8fd', border: '#9334e6', badge: '#7c3aed', text: '#ffffff' },
        scalar: { fill: '#e2e8f0', border: '#334155', badge: '#1e293b', text: '#ffffff' },
        sync:   { fill: '#fee2e2', border: '#dc2626', badge: '#b91c1c', text: '#ffffff' }
      };
      const key = u.computeStyle || u.kind;
      const st = styles[key] || styles.scalar;

      ctx.save();
      if (isLive) { ctx.shadowColor = st.border; ctx.shadowBlur = 12; }
      ctx.fillStyle = st.fill;
      ctx.strokeStyle = isStalled ? '#dc2626' : (isLive ? st.border : st.border);
      ctx.lineWidth = isLive || isStalled ? 2.1 : 1.15;
      drawRoundRect(ctx, x, y, bw, bh, 7);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Active outer pulse ring for compute units
      if (isLive && u.kind === 'compute') {
        const pulse = 0.22 + 0.18 * Math.sin(animPhase * 4.2);
        ctx.save();
        ctx.strokeStyle = st.border;
        ctx.globalAlpha = pulse;
        ctx.lineWidth = 3.5;
        drawRoundRect(ctx, x - 3, y - 3, bw + 6, bh + 6, 9);
        ctx.stroke();
        ctx.restore();
      }

      // Reference-style decorative hardware icons inside corners
      ctx.save();
      if (u.computeStyle === 'mma') {
        // Subtle 4x4 systolic array dots at bottom + small cube icon at top-right
        const ix = x + bw - 18, iy = y + 10;
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.1;
        ctx.strokeRect(ix, iy, 9, 9);
        ctx.strokeRect(ix + 3, iy - 3, 9, 9);

        const wave = (animPhase * 4) % 7;
        for (let r = 0; r < 4; r++) {
          for (let c = 0; c < 4; c++) {
            const px = x + (bw - 58) / 2 + c * 15;
            const py = y + bh - 66 + r * 14;
            const lit = isLive && Math.abs((r + c) - wave) < 1.5;
            ctx.fillStyle = lit ? 'rgba(37, 99, 235, 0.42)' : 'rgba(37, 99, 235, 0.10)';
            ctx.strokeStyle = lit ? 'rgba(37, 99, 235, 0.78)' : 'rgba(37, 99, 235, 0.22)';
            ctx.lineWidth = 0.8;
            drawRoundRect(ctx, px, py, 11, 10, 2.5);
            ctx.fill();
            ctx.stroke();
          }
        }
      } else if (u.computeStyle === 'fixp') {
        // "+/-" glyph on right side like reference FixPipe
        ctx.fillStyle = '#d97706';
        ctx.font = '700 12px "Cascadia Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('±', x + bw - 14, y + bh / 2 + 4);
      } else if (u.computeStyle === 'simd') {
        // Small 4-lane SIMD icon in top-right + animated lanes along bottom
        for (let i = 0; i < 6; i++) {
          const lx = x + 12 + i * 15.5;
          const lit = isLive && Math.sin(animPhase * 5 + i * 0.8) > -0.1;
          ctx.fillStyle = lit ? 'rgba(21, 128, 61, 0.58)' : 'rgba(21, 128, 61, 0.18)';
          drawRoundRect(ctx, lx, y + bh - 8, 12, 3.5, 1.5);
          ctx.fill();
        }
      } else if (u.kind === 'scalar') {
        // Tiny 3x3 control grid icon on right side like reference Scalar1/Scalar2
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 3; c++) {
            ctx.strokeStyle = '#475569';
            ctx.lineWidth = 0.8;
            ctx.strokeRect(x + bw - 20 + c * 4.5, y + 9 + r * 4.5, 3.2, 3.2);
          }
        }
      }
      ctx.restore();

      // Centered reference-style pill badge inside the compute/control box
      ctx.save();
      ctx.font = '700 10.5px "Segoe UI Variable Text", sans-serif';
      const labelTxt = u.kind === 'scalar' ? `${u.label} ${u.sublabel || ''}`.trim() : u.label;
      const pillW = Math.min(bw - 12, ctx.measureText(labelTxt).width + 12);
      const pillH = 17;
      const bx = u.kind === 'scalar' ? (x + 8) : (x + (bw - pillW) / 2);
      const by = u.computeStyle === 'mma' ? (y + 30) : (y + (bh - pillH) / 2 - (u.computeStyle === 'simd' || u.computeStyle === 'sfu' ? 4 : 0));
      ctx.fillStyle = st.badge;
      drawRoundRect(ctx, bx, by, pillW, pillH, 4.5);
      ctx.fill();
      ctx.fillStyle = st.text;
      ctx.textAlign = 'center';
      ctx.fillText(labelTxt, bx + pillW / 2, by + 12);

      // Sublabel for CUBE / VEC / SFU active opcode
      if (u.computeStyle === 'mma' || u.computeStyle === 'simd' || u.computeStyle === 'sfu') {
        ctx.font = '600 8.5px "Cascadia Mono", monospace';
        ctx.fillStyle = st.badge;
        ctx.globalAlpha = 0.88;
        const sub = isLive && activeEv && activeEv.opcode
          ? `${activeEv.opcode}`
          : (u.sublabel || '');
        ctx.fillText(sub, x + bw / 2, by + pillH + 11, bw - 12);
      }
      ctx.restore();

      if (isStalled) {
        ctx.save();
        ctx.fillStyle = '#dc2626';
        drawRoundRect(ctx, x + bw - 44, y - 13, 44, 13, 3.5);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 8px "Segoe UI Variable Text", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('WAIT', x + bw - 22, y - 4);
        ctx.restore();
      }
    }

    // -----------------------------------------------------------------------
    // 3. Fast 60fps Path: Microarchitecture Canvas + Memoized Telemetry
    // -----------------------------------------------------------------------
    function renderArchCanvas(snap, cellMap, gmModel) {
      const canvas = document.getElementById('coreArchCanvas');
      if (!canvas) return;
      const { ctx, w, h } = setupCanvas(canvas);
      ctx.clearRect(0, 0, w, h);

      const state = host.state;
      const ds = host.getDS();
      const profile = ArchProfiles.get(ds.arch_id);
      const gridCfg = profile.capacityGrid || { cellKb: 1, cellSize: 8, gap: 0, pad: 0 };
      const visibleSubs = filterSubcores(state.coreViewMode);
      const layers = state.coreLayers;

      let vx = 0, vy = 0, vw = profile.canvas.width, vh = profile.canvas.height;
      if (state.coreViewMode === 'aic') { vy = 186; vh = 404; }

      const sc = Math.min((w - 14) / vw, (h - 14) / vh);
      const offX = (w - vw * sc) / 2 - vx * sc;
      const offY = (h - vh * sc) / 2 - vy * sc;

      ctx.save();
      ctx.translate(offX, offY);
      ctx.scale(sc, sc);

      const activeByPath = new Map();
      const activeByUnit = new Map();
      const aliasMap = new Map();
      for (const u of profile.units) {
        if (u.aliasTo) aliasMap.set(u.id, u.aliasTo);
      }
      const markUnit = (uid, ev) => {
        if (!uid) return;
        activeByUnit.set(aliasMap.get(uid) || uid, ev);
      };
      const markPath = (pid, ev) => {
        if (!pid) return;
        if (!activeByPath.has(pid)) activeByPath.set(pid, []);
        activeByPath.get(pid).push(ev);
      };

      for (const ev of snap.active) {
        markPath(ev.pathId, ev);
        if (ev.pipe === 'MTE2') {
          markPath('path_gm_to_l2', ev);
          markUnit('L2', ev);
          markUnit('OUT', ev);
        } else if (ev.pipe === 'MTE3' || ev.pipe === 'FIXP_GM') {
          markPath('path_l2_to_gm', ev);
          markUnit('L2', ev);
          markUnit('OUT', ev);
        }
        if (ev.pipe === 'CUBE') {
          for (const pid of ['path_l0_to_cube', 'path_l0b_to_cube', 'path_cube_to_l0c']) {
            markPath(pid, ev);
          }
          ['AIC.L0A', 'AIC.L0B', 'AIC.CUBE', 'AIC.L0C'].forEach(u => markUnit(u, ev));
        } else if (ev.pipe === 'FIXP_GM' || ev.pipe === 'FIXP_UB') {
          markPath('path_l0c_to_fixp', ev);
          ['AIC.L0C', 'AIC.FixP'].forEach(u => markUnit(u, ev));
        } else if (ev.pipe === 'VECTOR') {
          const isV1 = ev.subcore === 'AIV2';
          const regId = isV1 ? 'AIV2.REG' : 'AIV1.REG';
          const vecId = isV1 ? 'AIV2.VECTOR' : 'AIV1.VECTOR';
          markPath(isV1 ? 'path_aiv2_vec_wb' : 'path_aiv1_vec_wb', ev);
          markPath(isV1 ? 'path_aiv2_vec_reg' : 'path_aiv1_vec_reg', ev);
          markUnit(regId, ev);
          markUnit(vecId, ev);
        }
        markUnit(ev.srcMem, ev);
        markUnit(ev.dstMem, ev);
      }

      const pinnedPaths = new Set();
      if (state.coreFilterLine > 0) {
        const ver = getActiveVersion();
        for (const ev of ver.events) {
          if (ev.srcLine === state.coreFilterLine && ev.pathId) pinnedPaths.add(ev.pathId);
        }
      }

      // Draw Subcore Containers (clean reference-style rounded grey-bordered frames with top-left title pill)
      for (const scBox of profile.subcores) {
        if (!visibleSubs.has(scBox.id)) continue;
        const [x, y, bw, bh] = scBox.rect;
        ctx.save();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1.25;
        drawRoundRect(ctx, x, y, bw, bh, 10);
        ctx.fill();
        ctx.stroke();

        // Top-left dark pill tag (like "AIC" / "AIV1" / "AIV2" in reference image)
        ctx.font = '700 10.5px "Segoe UI Variable Text", sans-serif';
        const tw = ctx.measureText(scBox.label).width + 14;
        ctx.fillStyle = scBox.accent;
        drawRoundRect(ctx, x + 10, y + 7, tw, 18, 5);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.fillText(scBox.label, x + 17, y + 19.5);
        ctx.restore();
      }

      // Draw Datapaths + Reference-Style Pipe Pills & Granularity-Matched Moving Tile Packets
      pathHitBoxes = [];
      const activePacketLabels = [];
      const l2Slices = [];

      for (const p of profile.paths) {
        if (!layers[p.layer]) continue;
        const fromUnit = profile.units.find(u => u.id === p.from);
        const toUnit = profile.units.find(u => u.id === p.to);
        if (fromUnit?.parent && !visibleSubs.has(fromUnit.parent)) continue;
        if (toUnit?.parent && !visibleSubs.has(toUnit.parent)) continue;

        const liveEvents = activeByPath.get(p.id) || [];
        const isLive = liveEvents.length > 0;
        const isPinned = pinnedPaths.has(p.id);
        if (p.hideIdle && !isLive && !isPinned) continue;

        ctx.save();
        ctx.globalAlpha = isLive ? 0.96 : (isPinned ? 0.78 : 0.45);
        const lw = isLive ? 2.8 : (isPinned ? 2.1 : 1.35);
        if (isLive) { ctx.shadowColor = p.color; ctx.shadowBlur = 7; }
        drawPolylineArrow(ctx, p.points, isLive ? p.color : '#475569', lw, isLive ? 8.2 : 5.5, p.bidirectional, p.dashed);
        ctx.restore();

        const midT = p.id === 'path_l0c_to_fixp' ? 0.65
          : (p.id === 'path_gm_to_l0b' ? 0.12
            : (p.id === 'path_fixp_to_aiv1_ub' ? 0.72 : (p.id === 'path_fixp_to_aiv2_ub' ? 0.52 : 0.5)));
        const mid = samplePolyline(p.points, midT);

        if (isLive) {
          const ev = liveEvents[0];
          const rs = roleStyle(ev.tensorRole);
          const gmTile = gmModel && gmModel.eventTileMap.get(ev.id);

          // Collect L2 cache slice position when data crosses L2 <-> Core
          if ((p.from === 'L2' || p.to === 'L2') && p.id !== 'path_gm_to_l2' && p.id !== 'path_l2_to_gm') {
            const anchorY = p.from === 'L2' ? p.points[0][1] : p.points[p.points.length - 1][1];
            l2Slices.push({
              y: anchorY,
              bytes: ev.bytes || 16384,
              role: ev.tensorRole || 'intermediate',
              bypass: /bypass/i.test(ev.l2Policy || '')
            });
          }

          // Render granularity-matched moving Tile Block along the wire
          drawTilePacket(ctx, p.points, ev, rs, state.animPhase);

          const skipCapsule = (ev.pipe === 'CUBE' && (p.id === 'path_l0_to_cube' || p.id === 'path_l0b_to_cube'))
            || p.id === 'path_gm_to_l2' || p.id === 'path_l2_to_gm'
            || p.id === 'path_aiv1_vec_wb' || p.id === 'path_aiv2_vec_wb'
            || p.id === 'path_aiv1_vec_reg' || p.id === 'path_aiv2_vec_reg';
          if (!skipCapsule) {
            let pathLen = 0;
            for (let i = 0; i < p.points.length - 1; i++) {
              pathLen += Math.hypot(p.points[i + 1][0] - p.points[i][0], p.points[i + 1][1] - p.points[i][1]);
            }
            const sz = PipelineIR.fmtBytes(ev.bytes);
            const cellCnt = ev.bytes > 0 ? `${Math.max(1, Math.ceil(ev.bytes / (gridCfg.cellKb * 1024)))}格` : '';
            const shortSlot = ev.slot === 'PONG' ? 'Q' : 'P';
            const tileTag = gmTile ? `[${gmTile.label}]` : '';
            const isL2Corridor = p.from === 'L2' || p.to === 'L2';
            let text;
            if (pathLen < 110) {
              text = sz ? `${tileTag ? tileTag + ' ' : ''}${sz} [${shortSlot}]` : `${p.label} [${shortSlot}]`;
            } else if (isL2Corridor) {
              // Compact tile-granular badge that fits cleanly inside the 138px L2<->Core corridor
              const shortName = (ev.tensorName || p.label).replace(/\s*(矩阵|输出|激活块|权重块|输入Tile)$/, '');
              text = `${shortName}${tileTag}${sz ? ' · ' + sz.replace(' ', '') : ''} [${shortSlot}]`;
            } else {
              const nameWithTile = `${ev.tensorName || p.label}${tileTag}`;
              const parts = [nameWithTile];
              if (sz) parts.push(cellCnt ? `${sz}(${cellCnt})` : sz);
              if (ev.bankGroup) parts.push(ev.bankGroup);
              text = `${parts.join(' · ')} [${ev.slot}]`;
            }
            const yOffset = p.id === 'path_cube_to_l0c' ? -15 : 0;
            activePacketLabels.push({
              x: mid.x,
              y: mid.y + yOffset,
              text,
              minX: isL2Corridor ? 238 : 174,
              rs
            });
          }
        } else if (p.label && (isPinned || (p.layer !== 'scalar_sync' && p.label !== 'M' && p.label !== 'F'))) {
          drawPipePill(ctx, mid.x, mid.y, p.label, p.pipe);
        }

        pathHitBoxes.push({ path: p, liveEvents, cx: offX + mid.x * sc, cy: offY + mid.y * sc });
      }

      // Draw Hardware Units (GM Single-Core Tile Panel, L2 Cache, Fine 1KB Seamless Hairline Grids, Compute Blocks)
      unitHitBoxes = [];
      for (const u of profile.units) {
        if (u.hidden) continue;
        if (u.parent && !visibleSubs.has(u.parent)) continue;
        const [x, y, bw, bh] = u.rect;
        const activeEv = activeByUnit.get(u.id);
        const residents = snap.bufferResidents.get(u.id) || [];
        const isLive = !!activeEv;
        const isStalled = snap.stalled.some(s => (aliasMap.get(s.srcMem) || s.srcMem) === u.id || (aliasMap.get(s.dstMem) || s.dstMem) === u.id);
        const cellState = cellMap.get(u.id) || null;

        if (u.kind === 'gm') {
          drawExternalGmUnit(ctx, u, gmModel, isLive, state.animPhase);
          // Populate GM tile hitboxes in canvas pixel coordinates
          if (gmModel) {
            for (const reg of gmModel.regions) {
              for (const tile of reg.tiles) {
                const [tx, ty, tw, th] = tile.rect;
                gmTileHitBoxes.push({
                  tile,
                  x: offX + tx * sc,
                  y: offY + ty * sc,
                  w: tw * sc,
                  h: th * sc
                });
              }
            }
          }
        } else if (u.kind === 'l2') {
          drawL2CacheUnit(ctx, u, vy, vh, isLive, activeEv, l2Slices);
        } else if (u.kind === 'buffer' && u.grid && cellState) {
          drawBufferGridUnit(ctx, u, cellState, gridCfg, isLive, isStalled, state.animPhase);
        } else {
          drawNonBufferUnit(ctx, u, isLive, isStalled, activeEv, state.animPhase);
        }

        unitHitBoxes.push({
          unit: u,
          cellState,
          gridCfg,
          occ: cellState ? cellState.pct : snap.buffers[u.id],
          activeEv,
          residents,
          sc,
          offX,
          offY,
          x: offX + x * sc,
          y: offY + y * sc,
          w: bw * sc,
          h: bh * sc
        });
      }

      // Draw subtle lead-in highlight lines from active GM Tiles to the GM->L2 / L2->GM port
      if (gmModel && gmModel.activeTiles.length && layers.gm_io) {
        const gmUnit = profile.units.find(u => u.id === 'OUT');
        if (gmUnit) {
          const gmRight = gmUnit.rect[0] + gmUnit.rect[2];
          for (const tile of gmModel.activeTiles) {
            const [tx, ty, tw, th] = tile.rect;
            const rs = roleStyle(tile.role);
            const portY = tile.dir === 'write' ? 416 : 360;
            const railX = tile.dir === 'write' ? (gmRight + 10) : (gmRight + 6);
            ctx.save();
            ctx.strokeStyle = rs.border;
            ctx.lineWidth = 1.4;
            ctx.globalAlpha = 0.78;
            ctx.setLineDash([3, 2]);
            ctx.beginPath();
            ctx.moveTo(tx + tw, ty + th / 2);
            ctx.lineTo(railX, ty + th / 2);
            ctx.lineTo(railX, portY);
            ctx.lineTo(gmRight + 14, portY);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // On-Canvas 1KB Scale Ruler Pill (bottom-right open corner inside AIC, clear of all wires)
      if (visibleSubs.has('AIC')) {
        ctx.save();
        const rx = 944, ry = 550, rw = 118, rh = 20;
        ctx.fillStyle = '#f8fafc';
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 0.9;
        drawRoundRect(ctx, rx, ry, rw, rh, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#64748b';
        ctx.lineWidth = 0.9;
        ctx.fillRect(rx + 8, ry + 6, gridCfg.cellSize || 8, gridCfg.cellSize || 8);
        ctx.strokeRect(rx + 8, ry + 6, gridCfg.cellSize || 8, gridCfg.cellSize || 8);
        ctx.fillStyle = '#1e293b';
        ctx.font = '700 9.5px "Cascadia Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`1 格 = ${gridCfg.cellKb} KB`, rx + 22, ry + 13.5);
        ctx.restore();
      }

      // Draw Floating Tensor Identity Capsules cleanly on top layer
      for (const lbl of activePacketLabels) {
        ctx.save();
        ctx.font = '700 8.8px "Segoe UI Variable Text", sans-serif';
        const fullText = lbl.text;
        const tw = ctx.measureText(fullText).width + 10;
        const minX = lbl.minX || 8;
        const bx = Math.max(minX, Math.min(profile.canvas.width - tw - 8, lbl.x - tw / 2));
        const by = lbl.y - 8;
        ctx.shadowColor = 'rgba(15,23,42,0.16)';
        ctx.shadowBlur = 5;
        ctx.fillStyle = lbl.rs.fill;
        ctx.strokeStyle = lbl.rs.border;
        ctx.lineWidth = 1.2;
        drawRoundRect(ctx, bx, by, tw, 15.5, 4);
        ctx.fill();
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.fillStyle = lbl.rs.text;
        ctx.textAlign = 'center';
        ctx.fillText(fullText, bx + tw / 2, by + 10.8);
        ctx.restore();
      }

      ctx.restore();
    }

    function updateTelemetryDOM(snap, cellMap) {
      const ds = host.getDS();
      const profile = ArchProfiles.get(ds.arch_id);
      const cellKb = (profile.capacityGrid && profile.capacityGrid.cellKb) || 1;
      const ver = getActiveVersion();
      const state = host.state;
      const cyc = Math.round(state.playhead * (ver.freqGhz || 1.65) * 1000);
      const cycEl = document.getElementById('coreCycleReadout');
      if (cycEl) cycEl.textContent = `${cyc.toLocaleString()} cyc · ${state.playhead.toFixed(2)} μs`;
      const pr = document.getElementById('coreScrubReadout');
      if (pr) pr.textContent = host.fmtTime(state.playhead);

      const cellSig = Array.from(cellMap.values()).map(c => `${c.usedCells}`).join(',');
      const activeKey = snap.active.map(e => e.id).join(',') + '|' + snap.stalled.map(e => e.id).join(',') + '|' + state.coreFilterLine + '|' + cellSig;
      if (activeKey === lastActiveKey) return;
      lastActiveKey = activeKey;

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
        // Scroll ONLY inside the code container (never scrollIntoView, which jerks the outer page window!)
        if (state.playing && firstActiveEl) {
          const elTop = firstActiveEl.offsetTop;
          const elBot = elTop + firstActiveEl.offsetHeight;
          const viewTop = srcScroll.scrollTop;
          const viewBot = viewTop + srcScroll.clientHeight;
          if (elTop < viewTop) {
            srcScroll.scrollTop = Math.max(0, elTop - 8);
          } else if (elBot > viewBot) {
            srcScroll.scrollTop = Math.max(0, elBot - srcScroll.clientHeight + 8);
          }
        }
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

      const activeList = document.getElementById('coreActiveInstList');
      if (activeList) {
        const displayEvents = snap.active.filter(ev => ev.pipe !== 'SCALAR' && ev.pipe !== 'SYNC');
        const listEvents = displayEvents.length ? displayEvents : snap.active;
        if (!listEvents.length) {
          activeList.innerHTML = '<div class="empty-note">当前 Cycle 处于空闲 / 同步间隙</div>';
        } else {
          activeList.innerHTML = listEvents.map(ev => {
            const lane = LANES[ev.laneId];
            const rs = roleStyle(ev.tensorRole);
            const sz = PipelineIR.fmtBytes(ev.bytes);
            const cellsTag = ev.bytes > 0 ? `${Math.max(1, Math.ceil(ev.bytes / (cellKb * 1024)))}格` : '';
            const bwTxt = ev.bwGbs ? `${ev.bwGbs.toFixed(1)} GB/s` : '';
            return `
              <div class="mon-inst">
                <div class="mon-inst-top">
                  <span class="mon-pipe" style="background:${lane.color}">${fmtSubcore(lane.subcore)} · ${lane.short}</span>
                  <span class="mon-slot ${ev.slot.toLowerCase()}">${ev.slot}</span>
                  <span class="mon-ln">${ev.srcLine ? 'L' + ev.srcLine : 'IR'}</span>
                </div>
                <div class="mon-tensor-row">
                  <span class="mon-tensor-pill" style="background:${rs.fill};border-color:${rs.border};color:${rs.text}">${escHtml(ev.tensorName || rs.label)}</span>
                  ${sz ? `<span class="mon-meta-chip">${sz}${cellsTag ? ' · ' + cellsTag : ''}${ev.dtype ? ' · ' + escHtml(ev.dtype) : ''}</span>` : ''}
                  ${ev.bankGroup ? `<span class="mon-meta-chip bg">${escHtml(ev.bankGroup)}</span>` : ''}
                  ${ev.l2Policy ? `<span class="mon-meta-chip l2">${escHtml(ev.l2Policy)}</span>` : ''}
                </div>
                <div class="mon-inst-op mono">${escHtml(ev.opcode)}${ev.layout ? ' · ' + escHtml(ev.layout) : ''}</div>
                <div class="mon-inst-path">${escHtml(fmtMem(ev.srcMem))} → ${escHtml(fmtMem(ev.dstMem))}${bwTxt ? ' · ' + bwTxt : ''}</div>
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
          ['AIV1.UB', 'AIV0 UB0 (256KB)'],
          ['AIV2.UB', 'AIV1 UB1 (256KB)']
        ];
        bufList.innerHTML = items.map(([id, lbl]) => {
          const cs = cellMap.get(id);
          const val = cs ? cs.pct : (snap.buffers[id] || 0);
          const col = (cs && cs.overflow) || val >= 85 ? '#dc2626' : val >= 65 ? '#d97706' : '#0d9488';
          const readout = cs
            ? `${cs.usedKb}KB · ${cs.usedCells}/${cs.totalCells}格`
            : `${val}%`;
          const allocs = cs ? cs.allocations : [];
          const resTxt = allocs.map(a => [
            a.tensorName,
            PipelineIR.fmtBytes(a.bytes),
            a.slot,
            a.bankGroup
          ].filter(Boolean).join(' ')).join(' / ');
          return `
            <div class="buf-row">
              <div class="buf-head"><span>${lbl}</span><b class="mono">${readout}</b></div>
              <div class="buf-res-tags${resTxt ? '' : ' idle'}" title="${escHtml(resTxt || '空闲待命')}">${escHtml(resTxt || '空闲待命')}</div>
              <div class="buf-bar"><i style="width:${Math.min(100, val)}%;background:${col}"></i></div>
            </div>
          `;
        }).join('');
      }

      const stallBox = document.getElementById('coreStallBox');
      if (stallBox) {
        if (snap.stalled.length) {
          stallBox.className = 'stall-box warn';
          stallBox.innerHTML = `<strong>⚠ 检测到流水阻塞 (${snap.stalled.length})</strong>` +
            snap.stalled.map(s => `<div>${escHtml(fmtSubcore(s.subcore))}·${escHtml(s.opcode)} · ${escHtml(s.stallReason || 'WaitFlag')} (${s.stallCycles} cyc)</div>`).join('');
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
      // Fit active version's actual event span edge-to-edge so no dead trailing blank space remains
      const total = getVersionSpan(ver, host.state.totalSpan);
      for (const ev of ver.events) {
        const x = (ev.startUs / total) * w;
        const bw = Math.max(1.5, (ev.durUs / total) * w);
        const y = 3 + (ev.laneId / LANES.length) * (h - 6);
        ctx.fillStyle = ev.stallCycles > 0 ? '#f59e0b' : LANES[ev.laneId].color;
        ctx.globalAlpha = 0.78;
        ctx.fillRect(x, y, bw, Math.max(2, (h - 6) / LANES.length));
      }
      ctx.globalAlpha = 1;

      const px = Math.min(w - 1, (host.state.playhead / total) * w);
      ctx.strokeStyle = '#dc2626';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
    }

    function renderFrame() {
      const ds = host.getDS();
      const profile = ArchProfiles.get(ds.arch_id);
      const ver = getActiveVersion();
      const snap = PipelineIR.sampleAtTime(ver, host.state.playhead);
      const cellMap = buildBufferCellMap(profile, ver, snap);
      const gmUnit = profile.units.find(u => u.kind === 'gm');
      const gmModel = gmUnit ? buildGmTileModel(ver, snap, gmUnit) : null;
      renderArchCanvas(snap, cellMap, gmModel);
      renderScrubber();
      updateTelemetryDOM(snap, cellMap);
    }

    function hitTestBufferCell(uHit, canvasX, canvasY) {
      const cs = uHit.cellState;
      const u = uHit.unit;
      if (!cs || !u.grid) return null;
      const cfg = uHit.gridCfg;
      const vx = (canvasX - uHit.offX) / uHit.sc;
      const vy = (canvasY - uHit.offY) / uHit.sc;
      const localX = vx - u.rect[0] - (cfg.pad || 0);
      const localY = vy - u.rect[1] - (cfg.pad || 0);
      const pitch = (cfg.cellSize || 8) + (cfg.gap || 0);
      const col = Math.floor(localX / pitch);
      const row = Math.floor(localY / pitch);
      if (col < 0 || col >= cs.cols || row < 0 || row >= cs.rows) return null;
      const idx = row * cs.cols + col;
      return { col, row, idx, entry: cs.cells[idx] };
    }

    function bindInteractions() {
      const canvas = document.getElementById('coreArchCanvas');
      if (canvas) {
        canvas.addEventListener('mousemove', (e) => {
          const rect = canvas.getBoundingClientRect();
          const x = e.clientX - rect.left, y = e.clientY - rect.top;

          // 1. Check granular GM Tile hitboxes first!
          const gHit = gmTileHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (gHit) {
            const tile = gHit.tile;
            const ev = tile.ev;
            hoverGmTileId = tile.id;
            hoverTarget = null;
            const stateMap = {
              idle: tile.dir === 'write' ? '等待写回 (空)' : '尚未搬运',
              reading: `正在经 ${ev.pipe} 搬入 ${fmtMem(ev.dstMem)} (${Math.round(tile.progress * 100)}%)`,
              read_done: `已加载至 ${fmtMem(ev.dstMem)}`,
              writing: `正在经 ${ev.pipe} 从 ${fmtMem(ev.srcMem)} 写回 (${Math.round(tile.progress * 100)}%)`,
              written: '已完成写回 GM'
            };
            const cellsEq = Math.max(1, Math.ceil((tile.bytes || 0) / 1024));
            host.showTooltip(e.clientX, e.clientY, `
              <strong>GM · ${escHtml(tile.region.name)} · Tile ${escHtml(tile.label)}</strong>
              <div class="tt-row"><span>切分粒度</span><b>${PipelineIR.fmtBytes(tile.bytes)} (= 片上 ${cellsEq} 格)</b></div>
              <div class="tt-row"><span>状态</span><b>${escHtml(stateMap[tile.state] || tile.state)}</b></div>
              <div class="tt-row"><span>关联指令</span><b>${escHtml(fmtSubcore(ev.subcore))}·${escHtml(ev.opcode)} [${escHtml(ev.slot)}] · ${ev.startCycle}c</b></div>
              ${ev.l2Policy ? `<div class="tt-row"><span>L2 策略</span><b>${escHtml(ev.l2Policy)}</b></div>` : ''}
              <div class="tt-hint">点击跳转到搬运该 Tile 的时钟拍</div>
            `);
            return;
          }
          hoverGmTileId = null;

          const uHit = unitHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (uHit) {
            const u = uHit.unit;
            const cs = uHit.cellState;
            if (cs && u.grid) {
              const cellHit = hitTestBufferCell(uHit, x, y);
              hoverTarget = cellHit
                ? { unitId: u.id, cellIdx: cellHit.idx, allocId: cellHit.entry ? cellHit.entry.alloc.id : null }
                : { unitId: u.id, cellIdx: -1, allocId: null };

              let cellDetailHtml = '';
              if (cellHit) {
                const slotZone = u.grid.splitAxis === 'col'
                  ? (cellHit.col < cs.cols / 2 ? 'PING 半区' : 'PONG 半区')
                  : (u.grid.splitAxis === 'row'
                    ? (cellHit.row < cs.rows / 2 ? 'PING 半区' : 'PONG 半区')
                    : '通用区');
                const bgIdx = u.grid.bankGroups
                  ? Math.floor(cellHit.col / Math.max(1, Math.floor(cs.cols / u.grid.bankGroups)))
                  : null;
                const posLabel = `R${cellHit.row + 1}·C${cellHit.col + 1}`;
                const zoneText = [posLabel, slotZone, bgIdx != null ? `BG${bgIdx}` : '', `${cs.cellKb} KB/格`].filter(Boolean).join(' · ');

                if (cellHit.entry) {
                  const a = cellHit.entry.alloc;
                  const stateTxt = a.state === 'writing'
                    ? `正在写入 (${Math.round(a.progress * 100)}%)`
                    : (a.state === 'reading' ? '正在读取' : '已驻留');
                  cellDetailHtml = `
                    <div class="tt-row"><span>悬停格位</span><b>${escHtml(zoneText)}</b></div>
                    <div class="tt-row"><span>占用张量</span><b>${escHtml(a.tensorName)} · ${PipelineIR.fmtBytes(a.bytes)}${a.estimated ? ' (估)' : ''}</b></div>
                    <div class="tt-row"><span>占格 / 状态</span><b>${a.cellsAssigned} 格 · ${stateTxt}</b></div>
                    ${a.bankGroup ? `<div class="tt-row"><span>BankGroup</span><b>${escHtml(a.bankGroup)}</b></div>` : ''}
                    ${a.opcode ? `<div class="tt-row"><span>关联指令</span><b>${escHtml(a.opcode)} [${escHtml(a.slot)}]</b></div>` : ''}
                  `;
                } else {
                  cellDetailHtml = `
                    <div class="tt-row"><span>悬停格位</span><b>${escHtml(zoneText)}</b></div>
                    <div class="tt-row"><span>状态</span><b>空闲存储格 (${cs.cellKb} KB)</b></div>
                  `;
                }
              }

              host.showTooltip(e.clientX, e.clientY, `
                <strong>${escHtml(u.label)} · ${cs.capacityKb} KB (${cs.totalCells} 格 × ${cs.cellKb} KB)</strong>
                <div class="tt-row"><span>当前占用</span><b>${cs.usedKb} / ${cs.capacityKb} KB (${cs.usedCells}/${cs.totalCells} 格 · ${cs.pct}%)</b></div>
                ${cellDetailHtml}
                <div class="tt-hint">点击跳转到该存储单元关联的活跃指令</div>
              `);
              return;
            }

            hoverTarget = null;
            const resHtml = (uHit.residents || []).map(r => {
              const sz = PipelineIR.fmtBytes(r.bytes);
              return `<div class="tt-row"><span>${r.state === 'writing' ? '正在写入' : '正在读取'}</span><b>${escHtml(r.tensorName)}${sz ? ' · ' + sz : ''}${r.bankGroup ? ' · ' + escHtml(r.bankGroup) : ''}</b></div>`;
            }).join('');
            host.showTooltip(e.clientX, e.clientY, `
              <strong>${escHtml(u.label)} ${u.sublabel ? '· ' + escHtml(u.sublabel) : ''}</strong>
              ${u.capacityLabel ? `<div class="tt-row"><span>规格</span><b>${escHtml(u.capacityLabel)}</b></div>` : ''}
              ${u.peakLabel ? `<div class="tt-row"><span>能力</span><b>${escHtml(u.peakLabel)}</b></div>` : ''}
              ${resHtml || '<div class="tt-row"><span>状态</span><b>空闲待命</b></div>'}
              <div class="tt-hint">点击跳转到该硬件单元关联的活跃指令</div>
            `);
            return;
          }

          hoverTarget = null;
          const pHit = pathHitBoxes.find(b => Math.hypot(x - b.cx, y - b.cy) < 18);
          if (pHit) {
            const p = pHit.path;
            const ev = pHit.liveEvents[0];
            const sz = ev ? PipelineIR.fmtBytes(ev.bytes) : '';
            host.showTooltip(e.clientX, e.clientY, `
              <strong>通路 · ${escHtml(p.label || p.pipe)} (${escHtml(fmtMem(p.from))} → ${escHtml(fmtMem(p.to))})</strong>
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
        canvas.addEventListener('mouseleave', () => {
          hoverTarget = null;
          hoverGmTileId = null;
          host.hideTooltip();
        });
        canvas.addEventListener('click', (e) => {
          const rect = canvas.getBoundingClientRect();
          const x = e.clientX - rect.left, y = e.clientY - rect.top;
          const gHit = gmTileHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (gHit && gHit.tile && gHit.tile.ev) {
            const ev = gHit.tile.ev;
            host.state.playhead = ev.startUs + ev.durUs * 0.35;
            host.state.selectedEvent = { track: host.state.coreVer, ev };
            host.toast(`已定位至 GM ${gHit.tile.region.name} [${gHit.tile.label}] (${PipelineIR.fmtBytes(gHit.tile.bytes)})`);
            lastActiveKey = '';
            renderFrame();
            return;
          }
          const uHit = unitHitBoxes.find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
          if (uHit) {
            const cellHit = hitTestBufferCell(uHit, x, y);
            if (cellHit && cellHit.entry && cellHit.entry.alloc.ev) {
              const ev = cellHit.entry.alloc.ev;
              host.state.playhead = ev.startUs + ev.durUs * 0.35;
              host.state.selectedEvent = { track: host.state.coreVer, ev };
              host.toast(`已定位至 ${uHit.unit.label} 格位: ${ev.tensorName || ev.opcode}`);
              lastActiveKey = '';
              renderFrame();
              return;
            }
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
          const ver = getActiveVersion();
          host.state.playhead = r * getVersionSpan(ver, host.state.totalSpan);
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
