(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.ArchProfiles = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  /**
   * Declarative Chip Architecture Registry.
   * Adding a new NPU generation or core topology only requires registering
   * a new profile object here without changing Pipeline or Core renderers.
   */
  const SEMANTIC_COLORS = {
    gm: '#14b8a6',
    gmFill: '#99f6e4',
    gmBorder: '#0d9488',
    buffer: '#f59e0b',
    bufferFill: '#fde68a',
    bufferBorder: '#d97706',
    compute: '#f43f5e',
    computeFill: '#fecdd3',
    computeBorder: '#e11d48',
    mte2: '#2563eb',
    mte1: '#0891b2',
    mte3: '#1d4ed8',
    cube: '#16a34a',
    fixpGm: '#e11d48',
    fixpUb: '#991b1b',
    ubL1: '#b91c1c',
    vector: '#4f46e5',
    sfu: '#7c3aed',
    scalar: '#64748b',
    sync: '#991b1b',
    ping: '#2563eb',
    pong: '#059669'
  };

  /**
   * Canonical 14-lane hardware pipeline specification.
   * Explicitly separates GM-side transfers (MTE2, MTE3, FixP->GM)
   * from On-chip transfers (MTE1, FixP->UB) and Compute (Cube, Vector).
   */
  const CANONICAL_LANES = [
    { id: 0,  subcore: 'AIC',  short: 'MTE2',      full: 'AIC · MTE2 (GM→L1)',     pipe: 'MTE2',       category: 'transfer_gm',     color: '#2563eb', pathId: 'path_gm_to_l1' },
    { id: 1,  subcore: 'AIC',  short: 'MTE1',      full: 'AIC · MTE1 (L1→L0)',     pipe: 'MTE1',       category: 'transfer_onchip', color: '#0891b2', pathId: 'path_l1_to_l0a' },
    { id: 2,  subcore: 'AIC',  short: 'Cube',      full: 'AIC · Cube (MMA)',       pipe: 'CUBE',       category: 'compute_cube',    color: '#16a34a', pathId: 'path_l0_to_cube' },
    { id: 3,  subcore: 'AIC',  short: 'FixP→GM',   full: 'AIC · FixPipe → GM',     pipe: 'FIXP_GM',    category: 'transfer_gm',     color: '#e11d48', pathId: 'path_fixp_to_gm' },
    { id: 4,  subcore: 'AIC',  short: 'FixP→UB',   full: 'AIC · FixPipe → UB/L1',  pipe: 'FIXP_UB',    category: 'transfer_onchip', color: '#991b1b', pathId: 'path_fixp_to_aiv1_ub' },
    { id: 5,  subcore: 'AIC',  short: 'Scalar',    full: 'AIC · Scalar / Sync',    pipe: 'SCALAR',     category: 'control',         color: '#64748b', pathId: 'path_ssbuf_aic' },
    { id: 6,  subcore: 'AIV1', short: 'MTE2',      full: 'AIV1 · MTE2 (GM→UB)',    pipe: 'MTE2',       category: 'transfer_gm',     color: '#3b82f6', pathId: 'path_gm_to_aiv1_ub' },
    { id: 7,  subcore: 'AIV1', short: 'Vector',    full: 'AIV1 · Vector / SFU',    pipe: 'VECTOR',     category: 'compute_vector',  color: '#4f46e5', pathId: 'path_aiv1_vec' },
    { id: 8,  subcore: 'AIV1', short: 'MTE3',      full: 'AIV1 · MTE3 (UB→GM)',    pipe: 'MTE3',       category: 'transfer_gm',     color: '#1d4ed8', pathId: 'path_aiv1_ub_to_gm' },
    { id: 9,  subcore: 'AIV1', short: 'Scalar',    full: 'AIV1 · Scalar / Sync',   pipe: 'SCALAR',     category: 'control',         color: '#64748b', pathId: 'path_ssbuf_aiv1' },
    { id: 10, subcore: 'AIV2', short: 'MTE2',      full: 'AIV2 · MTE2 (GM→UB)',    pipe: 'MTE2',       category: 'transfer_gm',     color: '#3b82f6', pathId: 'path_gm_to_aiv2_ub' },
    { id: 11, subcore: 'AIV2', short: 'Vector',    full: 'AIV2 · Vector / SFU',    pipe: 'VECTOR',     category: 'compute_vector',  color: '#7c3aed', pathId: 'path_aiv2_vec' },
    { id: 12, subcore: 'AIV2', short: 'MTE3',      full: 'AIV2 · MTE3 (UB→GM)',    pipe: 'MTE3',       category: 'transfer_gm',     color: '#1d4ed8', pathId: 'path_aiv2_ub_to_gm' },
    { id: 13, subcore: 'AIV2', short: 'Scalar',    full: 'AIV2 · Scalar / Sync',   pipe: 'SCALAR',     category: 'control',         color: '#64748b', pathId: 'path_ssbuf_aiv2' }
  ];

  /**
   * Ascend AICORE (1 AIC + 2 AIV) Microarchitecture Profile.
   * Coordinates are expressed in a normalized 1000 x 860 virtual coordinate space
   * for crisp responsive SVG/Canvas rendering without line tangles.
   */
  const ASCEND_AIC_2AIV_V2 = {
    id: 'ascend_aic_2aiv_v2',
    name: 'AICORE · 1 AIC + 2 AIV 融合直通架构',
    shortName: 'Ascend 950DT / A5 (1 AIC : 2 AIV)',
    freqGhz: 1.65,
    canvas: { width: 1100, height: 776 },
    capacityGrid: { cellKb: 1, cellSize: 8, gap: 0, pad: 0 },
    subcores: [
      { id: 'AIV1', label: 'AIV0 (AI Vector Core 0)',  rect: [294, 14, 790, 144], accent: '#15803d' },
      { id: 'AIC',  label: 'AIC (AI Cube Core)',       rect: [294, 196, 790, 384], accent: '#2563eb' },
      { id: 'AIV2', label: 'AIV1 (AI Vector Core 1)',  rect: [294, 618, 790, 144], accent: '#047857' }
    ],
    units: [
      // External GM / HBM (uniform 16x90 fine 8x8px grid = 1440 cells, colored by tensor/tile) & Shared L2 Cache (128 MB)
      { id: 'OUT',          parent: null,   kind: 'gm',      label: 'GM', sublabel: '96GiB · 4TB/s', rect: [22, 26, 128, 720], gmGrid: { cols: 16, rows: 90, cellSize: 8 }, capacityLabel: 'HBM3E · 96 GiB · 4.0 TB/s (单核 Tile 细格切分)' },
      { id: 'L2',           parent: null,   kind: 'l2',      label: 'L2', sublabel: '128MB',         rect: [204, 46, 30, 684], capacityLabel: '共享 L2 Cache · 128 MB (非等比)' },

      // Hidden compatibility anchor for legacy sync tests (not drawn on canvas)
      { id: 'SSBuf',        parent: null,   kind: 'sync',    label: 'SSBuf', sublabel: '同步', rect: [1046, 370, 44, 36], hidden: true, capacityLabel: 'Shared Scalar Sync Flag' },

      // AIV0 internal modules (TOP — internal id AIV1 kept for IR/test compatibility; displayed as AIV0)
      { id: 'AIV1.UB',      parent: 'AIV1', kind: 'buffer',  label: 'UB0',    sublabel: '256 KB',       rect: [372, 62, 256, 64],  capacityKb: 256, grid: { cols: 32, rows: 8, splitAxis: 'col', bankGroups: 8, badgeColor: '#15803d', labelPos: 'top' } },
      { id: 'AIV1.REG',     parent: 'AIV1', kind: 'buffer',  label: 'REG0',   sublabel: '8 KB',         rect: [798, 130, 32, 16],  capacityKb: 8,   grid: { cols: 4,  rows: 2, splitAxis: 'none', badgeColor: '#047857', labelPos: 'right', compactBadge: true } },
      { id: 'AIV1.VECTOR',  parent: 'AIV1', kind: 'compute', label: 'VEC0',   sublabel: 'SIMD / 非线性', rect: [740, 56, 148, 52],  computeStyle: 'simd' },
      { id: 'AIV1.SFU',     parent: 'AIV1', kind: 'compute', label: 'VEC0',   sublabel: 'Exp/Rsqrt',    rect: [740, 56, 148, 52],  hidden: true, aliasTo: 'AIV1.VECTOR' },
      { id: 'AIV1.SCALAR',  parent: 'AIV1', kind: 'scalar',  label: 'Scalar', sublabel: 'AIV0',         rect: [956, 66, 102, 32] },

      // AIC internal modules (CENTER — ALL SRAM strictly 1 cell = 1 KB, 8x8px seamless hairline grid)
      { id: 'AIC.L1',       parent: 'AIC',  kind: 'buffer',  label: 'L1',     sublabel: '512 KB',   rect: [372, 260, 128, 256], capacityKb: 512, grid: { cols: 16, rows: 32, splitAxis: 'row', bankGroups: 8, badgeColor: '#2563eb', labelPos: 'top' } },
      { id: 'AIC.L0A',      parent: 'AIC',  kind: 'buffer',  label: 'L0A',    sublabel: '64 KB',    rect: [594, 252, 64, 64],   capacityKb: 64,  grid: { cols: 8,  rows: 8,  splitAxis: 'row', badgeColor: '#2563eb', labelPos: 'top' } },
      { id: 'AIC.L0B',      parent: 'AIC',  kind: 'buffer',  label: 'L0B',    sublabel: '64 KB',    rect: [594, 336, 64, 64],   capacityKb: 64,  grid: { cols: 8,  rows: 8,  splitAxis: 'row', badgeColor: '#2563eb', labelPos: 'top' } },
      { id: 'AIC.BT',       parent: 'AIC',  kind: 'buffer',  label: 'BT',     sublabel: '16 KB',    rect: [594, 424, 64, 16],   capacityKb: 16,  grid: { cols: 8,  rows: 2,  splitAxis: 'none', badgeColor: '#2563eb', labelPos: 'top', compactBadge: true } },
      { id: 'AIC.FP',       parent: 'AIC',  kind: 'buffer',  label: 'FP',     sublabel: '16 KB',    rect: [594, 476, 64, 16],   capacityKb: 16,  grid: { cols: 8,  rows: 2,  splitAxis: 'none', badgeColor: '#2563eb', labelPos: 'top', compactBadge: true } },
      { id: 'AIC.SCALAR',   parent: 'AIC',  kind: 'scalar',  label: 'Scalar', sublabel: 'AIC',      rect: [736, 210, 118, 32],  peakLabel: 'Scalar Issue' },
      { id: 'AIC.CUBE',     parent: 'AIC',  kind: 'compute', label: 'CUBE',   sublabel: 'MMA 16×16',rect: [736, 260, 118, 180], peakLabel: 'BF16 / FP8 / FP4 Matrix', computeStyle: 'mma' },
      { id: 'AIC.FixP',     parent: 'AIC',  kind: 'compute', label: 'FixPipe',sublabel: '后处理路由',rect: [736, 464, 118, 42],  peakLabel: 'L0C → GM / L1 / UB', computeStyle: 'fixp' },
      { id: 'AIC.L0C',      parent: 'AIC',  kind: 'buffer',  label: 'L0C',    sublabel: '256 KB',   rect: [932, 286, 128, 128], capacityKb: 256, grid: { cols: 16, rows: 16, splitAxis: 'row', bankGroups: 4, badgeColor: '#2563eb', labelPos: 'top' } },

      // AIV1 internal modules (BOTTOM — internal id AIV2 kept for IR/test compatibility; displayed as AIV1)
      { id: 'AIV2.UB',      parent: 'AIV2', kind: 'buffer',  label: 'UB1',    sublabel: '256 KB',       rect: [372, 646, 256, 64], capacityKb: 256, grid: { cols: 32, rows: 8, splitAxis: 'col', bankGroups: 8, badgeColor: '#15803d', labelPos: 'top' } },
      { id: 'AIV2.REG',     parent: 'AIV2', kind: 'buffer',  label: 'REG1',   sublabel: '8 KB',         rect: [798, 728, 32, 16],  capacityKb: 8,   grid: { cols: 4,  rows: 2, splitAxis: 'none', badgeColor: '#047857', labelPos: 'right', compactBadge: true } },
      { id: 'AIV2.VECTOR',  parent: 'AIV2', kind: 'compute', label: 'VEC1',   sublabel: 'SIMD / 非线性', rect: [740, 652, 148, 52],  computeStyle: 'simd' },
      { id: 'AIV2.SFU',     parent: 'AIV2', kind: 'compute', label: 'VEC1',   sublabel: 'Exp/Rsqrt',    rect: [740, 652, 148, 52],  hidden: true, aliasTo: 'AIV2.VECTOR' },
      { id: 'AIV2.SCALAR',  parent: 'AIV2', kind: 'scalar',  label: 'Scalar', sublabel: 'AIV1',         rect: [956, 662, 102, 32] }
    ],
    /**
     * Orthogonal corridor-routed datapaths organized into visual layers.
     * Sandwich topology (AIV1 top / AIC center / AIV2 bottom) with GM Tile Panel <-> L2 <-> Core fabric.
     */
    paths: [
      // Layer 1: GM <-> L2 <-> Core I/O (strict Ascend A5 hardware datapaths)
      { id: 'path_gm_to_l2',       layer: 'gm_io', pipe: 'MTE2',    label: '',          from: 'OUT',       to: 'L2',       color: '#2563eb', points: [[150, 360], [204, 360]] },
      { id: 'path_l2_to_gm',       layer: 'gm_io', pipe: 'MTE3',    label: '',          from: 'L2',        to: 'OUT',      color: '#1d4ed8', points: [[204, 416], [150, 416]] },
      { id: 'path_gm_to_l1',       layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'L2',        to: 'AIC.L1',   color: '#2563eb', points: [[234, 340], [372, 340]] },
      { id: 'path_l1_to_gm',       layer: 'gm_io', pipe: 'MTE3',    label: 'MTE3',      from: 'AIC.L1',    to: 'L2',       color: '#1d4ed8', points: [[372, 382], [234, 382]] },
      { id: 'path_gm_to_l0b',      layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'L2',        to: 'AIC.L0B',  color: '#3b82f6', points: [[234, 384], [342, 384], [342, 240], [580, 240], [580, 368], [594, 368]], dashed: true, hideIdle: true },
      { id: 'path_fixp_to_gm',     layer: 'gm_io', pipe: 'FIXP_GM', label: 'FixP→L2',   from: 'AIC.FixP',  to: 'L2',       color: '#e11d48', points: [[736, 496], [522, 496], [522, 548], [234, 548]] },
      { id: 'path_gm_to_aiv1_ub',  layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'L2',        to: 'AIV1.UB',  color: '#2563eb', points: [[234, 80], [372, 80]] },
      { id: 'path_aiv1_ub_to_gm',  layer: 'gm_io', pipe: 'MTE3',    label: 'MTE3',      from: 'AIV1.UB',   to: 'L2',       color: '#1d4ed8', points: [[372, 108], [234, 108]] },
      { id: 'path_gm_to_aiv2_ub',  layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'L2',        to: 'AIV2.UB',  color: '#2563eb', points: [[234, 664], [372, 664]] },
      { id: 'path_aiv2_ub_to_gm',  layer: 'gm_io', pipe: 'MTE3',    label: 'MTE3',      from: 'AIV2.UB',   to: 'L2',       color: '#1d4ed8', points: [[372, 692], [234, 692]] },

      // Layer 2: Intra-Core Load & Compute
      { id: 'path_l1_to_l0a',      layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',    from: 'AIC.L1',      to: 'AIC.L0A',    color: '#0891b2', points: [[500, 284], [594, 284]] },
      { id: 'path_l1_to_l0b',      layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',    from: 'AIC.L1',      to: 'AIC.L0B',    color: '#0891b2', points: [[500, 368], [594, 368]] },
      { id: 'path_l1_to_bt',       layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',    from: 'AIC.L1',      to: 'AIC.BT',     color: '#0891b2', points: [[500, 432], [594, 432]] },
      { id: 'path_l1_to_fp',       layer: 'intra_compute', pipe: 'FIXP_UB', label: 'FixPipe', from: 'AIC.L1',      to: 'AIC.FP',     color: '#d97706', points: [[500, 484], [594, 484]] },
      { id: 'path_l0_to_cube',     layer: 'intra_compute', pipe: 'CUBE',    label: 'M',       from: 'AIC.L0A',     to: 'AIC.CUBE',   color: '#16a34a', points: [[658, 284], [736, 284]] },
      { id: 'path_l0b_to_cube',    layer: 'intra_compute', pipe: 'CUBE',    label: 'M',       from: 'AIC.L0B',     to: 'AIC.CUBE',   color: '#16a34a', points: [[658, 368], [736, 368]] },
      { id: 'path_bt_to_cube',     layer: 'intra_compute', pipe: 'CUBE',    label: 'M',       from: 'AIC.BT',      to: 'AIC.CUBE',   color: '#16a34a', points: [[658, 432], [736, 432]] },
      { id: 'path_cube_to_l0c',    layer: 'intra_compute', pipe: 'CUBE',    label: 'M',       from: 'AIC.CUBE',    to: 'AIC.L0C',    color: '#16a34a', points: [[854, 350], [932, 350]] },
      { id: 'path_l0c_to_fixp',    layer: 'intra_compute', pipe: 'FIXP_GM', label: 'FixPipe', from: 'AIC.L0C',     to: 'AIC.FixP',   color: '#d97706', points: [[996, 414], [996, 485], [854, 485]] },
      { id: 'path_fp_to_fixp',     layer: 'intra_compute', pipe: 'FIXP_GM', label: 'F',       from: 'AIC.FP',      to: 'AIC.FixP',   color: '#d97706', points: [[658, 484], [736, 484]] },
      { id: 'path_fixp_to_l1',     layer: 'intra_compute', pipe: 'FIXP_UB', label: 'F→L1',    from: 'AIC.FixP',    to: 'AIC.L1',     color: '#be123c', points: [[736, 502], [532, 502], [532, 534], [480, 534], [480, 516]] },

      // AIV0 / AIV1 Vector (dual directional UB <-> VEC + VEC <-> REG links matching A5 hardware)
      { id: 'path_aiv1_vec',       layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV1.UB',     to: 'AIV1.VECTOR', color: '#15803d', points: [[628, 72], [740, 72]] },
      { id: 'path_aiv1_vec_wb',    layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV1.VECTOR', to: 'AIV1.UB',     color: '#15803d', points: [[740, 94], [628, 94]] },
      { id: 'path_aiv1_vec_reg',   layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV1.VECTOR', to: 'AIV1.REG',    color: '#047857', points: [[814, 108], [814, 130]], bidirectional: true },
      { id: 'path_aiv1_sfu',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'VEC0',    from: 'AIV1.UB',     to: 'AIV1.VECTOR', color: '#15803d', points: [[628, 72], [740, 72]], hideIdle: true },
      { id: 'path_aiv2_vec',       layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV2.UB',     to: 'AIV2.VECTOR', color: '#047857', points: [[628, 668], [740, 668]] },
      { id: 'path_aiv2_vec_wb',    layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV2.VECTOR', to: 'AIV2.UB',     color: '#047857', points: [[740, 690], [628, 690]] },
      { id: 'path_aiv2_vec_reg',   layer: 'intra_compute', pipe: 'VECTOR',  label: '',        from: 'AIV2.VECTOR', to: 'AIV2.REG',    color: '#047857', points: [[814, 704], [814, 728]], bidirectional: true },
      { id: 'path_aiv2_sfu',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'VEC1',    from: 'AIV2.UB',     to: 'AIV2.VECTOR', color: '#047857', points: [[628, 668], [740, 668]], hideIdle: true },

      // Layer 3: Cross-Core On-Chip Fusion (AIV0 top <-> AIC center <-> AIV1 bottom, ZERO subcore crossings!)
      { id: 'path_aiv1_ub_to_l1',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'UB0→L1',   from: 'AIV1.UB',  to: 'AIC.L1',  color: '#0f766e', points: [[406, 126], [406, 260]] },
      { id: 'path_l1_to_aiv1_ub',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'L1→UB0',   from: 'AIC.L1',   to: 'AIV1.UB', color: '#2563eb', points: [[456, 260], [456, 126]] },
      { id: 'path_aiv2_ub_to_l1',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'UB1→L1',   from: 'AIV2.UB',  to: 'AIC.L1',  color: '#0f766e', points: [[406, 646], [406, 516]] },
      { id: 'path_l1_to_aiv2_ub',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'L1→UB1',   from: 'AIC.L1',   to: 'AIV2.UB', color: '#2563eb', points: [[456, 516], [456, 646]] },

      { id: 'path_fixp_to_aiv1_ub',layer: 'cross_core_fusion', pipe: 'FIXP_UB', label: 'FixP→UB0', from: 'AIC.FixP', to: 'AIV1.UB', color: '#b45309', points: [[832, 506], [832, 534], [1072, 534], [1072, 175], [596, 175], [596, 126]] },
      { id: 'path_fixp_to_aiv2_ub',layer: 'cross_core_fusion', pipe: 'FIXP_UB', label: 'FixP→UB1', from: 'AIC.FixP', to: 'AIV2.UB', color: '#b45309', points: [[798, 506], [798, 599], [596, 599], [596, 646]] },

      // Layer 4: Scalar & Sync (kept for schema/test compatibility, hidden by default)
      { id: 'path_gm_scalar',      layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'L2',          to: 'AIC.SCALAR',  color: '#64748b', points: [[234, 226], [736, 226]], bidirectional: true },
      { id: 'path_aiv1_scalar_ub', layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'AIV1.SCALAR', to: 'AIV1.UB',     color: '#64748b', points: [[1010, 98], [1010, 140], [614, 140], [614, 126]], bidirectional: true },
      { id: 'path_aiv2_scalar_ub', layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'AIV2.SCALAR', to: 'AIV2.UB',     color: '#64748b', points: [[1010, 698], [1010, 750], [614, 750], [614, 714]], bidirectional: true },
      { id: 'path_ssbuf_aic',      layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIC.SCALAR',  color: '#991b1b', points: [[1076, 370], [1076, 226], [854, 226]], bidirectional: true },
      { id: 'path_ssbuf_aiv1',     layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIV1.SCALAR', color: '#991b1b', points: [[1076, 370], [1076, 82], [1060, 82]], bidirectional: true },
      { id: 'path_ssbuf_aiv2',     layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIV2.SCALAR', color: '#991b1b', points: [[1076, 406], [1076, 682], [1060, 682]], bidirectional: true }
    ]
  };

  /**
   * Clean PCB-Grade Intra-Core Dataflow Topology for Pipeline View left panel.
   * Dedicated bus corridors (left GM/SSBuf, inner x=203 UB<->L1, right x=514/526 FixP->UB)
   * ensure ZERO line-over-box crossings and ZERO label collisions.
   */
  const SIMPLIFIED_DATAFLOW = {
    width: 554,
    height: 590,
    subcores: [
      { id: 'AIC',  label: 'AIC · Matrix Cube Core', rect: [118, 12, 382, 212], accent: '#1a73e8' },
      { id: 'AIV1', label: 'AIV0 · Vector Core 0',   rect: [118, 276, 382, 146], accent: '#4f46e5' },
      { id: 'AIV2', label: 'AIV1 · Vector Core 1',   rect: [118, 434, 382, 146], accent: '#7c3aed' }
    ],
    nodes: [
      // External GM + Cross-Core Sync
      { id: 'GM',       label: 'OUT',      sub: 'GM / HBM',   kind: 'gm',      rect: [10, 12, 46, 568],  lanes: [0, 3, 6, 8, 10, 12] },
      { id: 'SSBUF',    label: 'SSBuf',    sub: '同步',       kind: 'sync',    rect: [64, 248, 42, 26],  lanes: [5, 9, 13] },

      // AIC Detailed Modules
      { id: 'L1',       label: 'L1',       sub: '512 KB',     kind: 'buffer',  rect: [130, 44, 68, 92],  lanes: [0, 1] },
      { id: 'L0A',      label: 'L0A',      sub: '64 KB',      kind: 'buffer',  rect: [226, 44, 58, 26],  lanes: [1] },
      { id: 'L0B',      label: 'L0B',      sub: '64 KB',      kind: 'buffer',  rect: [226, 77, 58, 26],  lanes: [1] },
      { id: 'BTFP',     label: 'BT/FP',    sub: 'Bias/Quant', kind: 'buffer',  rect: [226, 110, 58, 26], lanes: [1, 3, 4] },
      { id: 'CUBE',     label: 'CUBE',     sub: 'MMA 16×16',  kind: 'compute', rect: [310, 44, 94, 92],  lanes: [2] },
      { id: 'L0C',      label: 'L0C',      sub: '256 KB',     kind: 'buffer',  rect: [428, 44, 60, 92],  lanes: [2, 3, 4] },
      { id: 'AIC_SCA',  label: 'SCALAR',   sub: 'AIC Ctrl',   kind: 'scalar',  rect: [130, 164, 68, 46], lanes: [5] },
      { id: 'FIXP',     label: 'FixP',     sub: 'FixPipe 后处理 & 路由', kind: 'fixp', rect: [226, 164, 262, 46], lanes: [3, 4] },

      // AIV0 Separated Modules (internal id AIV1/V1_* kept for IR/test compatibility)
      { id: 'V1_SCA',   label: 'SCALAR',   sub: 'V0 Ctrl',    kind: 'scalar',  rect: [130, 306, 62, 48], lanes: [9] },
      { id: 'V1_VEC',   label: 'VECTOR',   sub: 'SIMD 256B',  kind: 'vector',  rect: [216, 306, 156, 26],lanes: [7] },
      { id: 'V1_REG',   label: 'Register', sub: '32×VR',      kind: 'buffer',  rect: [238, 338, 112, 18],lanes: [7] },
      { id: 'V1_SFU',   label: 'SFU',      sub: 'Exp/Rsqrt',  kind: 'vector',  rect: [388, 306, 100, 48],lanes: [7] },
      { id: 'V1_UB',    label: 'UB0',      sub: 'AIV0 Unified Buffer · 256 KB', kind: 'buffer', rect: [130, 372, 358, 38], lanes: [4, 6, 7, 8] },

      // AIV1 Separated Modules (internal id AIV2/V2_* kept for IR/test compatibility)
      { id: 'V2_SCA',   label: 'SCALAR',   sub: 'V1 Ctrl',    kind: 'scalar',  rect: [130, 464, 62, 48], lanes: [13] },
      { id: 'V2_VEC',   label: 'VECTOR',   sub: 'SIMD 256B',  kind: 'vector',  rect: [216, 464, 156, 26],lanes: [11] },
      { id: 'V2_REG',   label: 'Register', sub: '32×VR',      kind: 'buffer',  rect: [238, 496, 112, 18],lanes: [11] },
      { id: 'V2_SFU',   label: 'SFU',      sub: 'Exp/Rsqrt',  kind: 'vector',  rect: [388, 464, 100, 48],lanes: [11] },
      { id: 'V2_UB',    label: 'UB1',      sub: 'AIV1 Unified Buffer · 256 KB', kind: 'buffer', rect: [130, 530, 358, 38], lanes: [4, 10, 11, 12] }
    ],
    edges: [
      // GM <-> AIC
      { id: 'e_mte2_aic', label: 'MTE2',    labelPos: [88, 62],  group: 'gm',      lanes: [0],   color: '#1a73e8', points: [[56, 74], [130, 74]] },
      { id: 'e_fixp_gm',  label: 'FixP→GM', labelPos: [152, 234],group: 'gm',      lanes: [3],   color: '#d93025', points: [[262, 210], [262, 234], [56, 234]] },
      // AIC Internal
      { id: 'e_mte1_a',   label: 'MTE1',    labelPos: [212, 40], group: 'onchip',  lanes: [1],   color: '#007b83', points: [[198, 57], [226, 57]] },
      { id: 'e_mte1_b',   label: '',                             group: 'onchip',  lanes: [1],   color: '#007b83', points: [[198, 90], [226, 90]] },
      { id: 'e_l0a_cube', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[284, 57], [310, 57]] },
      { id: 'e_l0b_cube', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[284, 90], [310, 90]] },
      { id: 'e_cube_l0c', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[404, 90], [428, 90]] },
      { id: 'e_l0c_fp',   label: '',                             group: 'onchip',  lanes: [3, 4],color: '#d93025', points: [[458, 136], [458, 164]] },
      // Independent UB0 <-> L1 (inner x=204) and UB1 <-> L1 (corridor y=264 -> right x=512); NO direct UB0 <-> UB1 path
      { id: 'e_ub1_l1',   label: 'UB0↔L1',  labelPos: [178, 254],group: 'fusion',  lanes: [4, 8], color: '#c5221f', points: [[198, 118], [204, 118], [204, 372]], bidirectional: true },
      { id: 'e_ub2_l1',   label: 'UB1↔L1',  labelPos: [362, 264],group: 'fusion',  lanes: [4, 12],color: '#c5221f', points: [[198, 128], [213, 128], [213, 264], [512, 264], [512, 540], [488, 540]], bidirectional: true },
      // Dedicated Far-Right Corridor (x=526 / x=540) FixP -> UB0 / UB1 (completely outside AIV boxes!)
      { id: 'e_fp_ub1',   label: 'FixP→UB', labelPos: [524, 240],group: 'fusion',  lanes: [4],   color: '#b91c1c', points: [[488, 182], [526, 182], [526, 391], [488, 391]] },
      { id: 'e_fp_ub2',   label: '',                             group: 'fusion',  lanes: [4],   color: '#b91c1c', points: [[488, 194], [540, 194], [540, 558], [488, 558]] },
      // GM <-> AIV1 & AIV1 Internal
      { id: 'e_mte2_v1',  label: 'MTE2',    labelPos: [98, 372], group: 'gm',      lanes: [6],   color: '#1a73e8', points: [[56, 384], [130, 384]] },
      { id: 'e_mte3_v1',  label: 'MTE3',    labelPos: [98, 413], group: 'gm',      lanes: [8],   color: '#174ea6', points: [[130, 400], [56, 400]] },
      { id: 'e_vec_v1',   label: '',                             group: 'compute', lanes: [7],   color: '#4f46e5', points: [[294, 372], [294, 356]], bidirectional: true },
      { id: 'e_vreg_v1',  label: '',                             group: 'compute', lanes: [7],   color: '#4f46e5', points: [[294, 338], [294, 332]], bidirectional: true },
      { id: 'e_sfu_v1',   label: '',                             group: 'compute', lanes: [7],   color: '#6d28d9', points: [[438, 372], [438, 354]], bidirectional: true },
      // GM <-> AIV2 & AIV2 Internal
      { id: 'e_mte2_v2',  label: 'MTE2',    labelPos: [98, 530], group: 'gm',      lanes: [10],  color: '#1a73e8', points: [[56, 542], [130, 542]] },
      { id: 'e_mte3_v2',  label: 'MTE3',    labelPos: [98, 571], group: 'gm',      lanes: [12],  color: '#174ea6', points: [[130, 558], [56, 558]] },
      { id: 'e_vec_v2',   label: '',                             group: 'compute', lanes: [11],  color: '#7c3aed', points: [[294, 530], [294, 514]], bidirectional: true },
      { id: 'e_vreg_v2',  label: '',                             group: 'compute', lanes: [11],  color: '#7c3aed', points: [[294, 496], [294, 490]], bidirectional: true },
      { id: 'e_sfu_v2',   label: '',                             group: 'compute', lanes: [11],  color: '#9333ea', points: [[438, 530], [438, 512]], bidirectional: true },
      // SSBuf Sync Bus (clean spine at x=85, taps cleanly into SCALAR boxes)
      { id: 'e_ss_aic',   label: '',                             group: 'sync',    lanes: [5],   color: '#b91c1c', points: [[85, 248], [85, 187], [130, 187]], bidirectional: true },
      { id: 'e_ss_v1',    label: '',                             group: 'sync',    lanes: [9],   color: '#b91c1c', points: [[85, 274], [85, 330], [130, 330]], bidirectional: true },
      { id: 'e_ss_v2',    label: '',                             group: 'sync',    lanes: [13],  color: '#b91c1c', points: [[74, 274], [74, 488], [130, 488]], bidirectional: true }
    ]
  };

  const registry = new Map();
  registry.set(ASCEND_AIC_2AIV_V2.id, ASCEND_AIC_2AIV_V2);

  return {
    SEMANTIC_COLORS,
    CANONICAL_LANES,
    SIMPLIFIED_DATAFLOW,
    DEFAULT_ARCH_ID: ASCEND_AIC_2AIV_V2.id,
    register(profile) {
      if (!profile || !profile.id) throw new Error('Arch profile requires an id');
      registry.set(profile.id, profile);
      return profile;
    },
    get(id) {
      return registry.get(id) || ASCEND_AIC_2AIV_V2;
    },
    list() {
      return Array.from(registry.values());
    }
  };
});
