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
    canvas: { width: 1000, height: 860 },
    subcores: [
      { id: 'AIC',  label: 'AIC (AI Cube Core)',       rect: [165, 22, 815, 344], accent: '#2563eb' },
      { id: 'AIV1', label: 'AIV1 (AI Vector Core 1)',  rect: [165, 386, 815, 218], accent: '#4f46e5' },
      { id: 'AIV2', label: 'AIV2 (AI Vector Core 2)',  rect: [165, 622, 815, 218], accent: '#7c3aed' }
    ],
    units: [
      // External GM Bus
      { id: 'OUT',          parent: null,   kind: 'gm',      label: 'OUT', sublabel: 'GM / HBM', rect: [18, 22, 74, 818], capacityLabel: 'HBM3E · 1.6 TB/s' },

      // Cross-core Scalar Sync Hub
      { id: 'SSBuf',        parent: null,   kind: 'sync',    label: 'SSBuf', sublabel: '核间同步', rect: [106, 444, 52, 34], capacityLabel: 'Shared Scalar Sync Flag' },

      // AIC internal modules (faithful to reference AICORE topology)
      { id: 'AIC.L1',       parent: 'AIC',  kind: 'buffer',  label: 'L1',     sublabel: '512 KB',   rect: [228, 52, 138, 174], capacityKb: 512 },
      { id: 'AIC.L0A',      parent: 'AIC',  kind: 'buffer',  label: 'L0A',    sublabel: '64 KB',    rect: [442, 54, 82, 34],   capacityKb: 64 },
      { id: 'AIC.L0B',      parent: 'AIC',  kind: 'buffer',  label: 'L0B',    sublabel: '64 KB',    rect: [442, 98, 82, 34],   capacityKb: 64 },
      { id: 'AIC.BT',       parent: 'AIC',  kind: 'buffer',  label: 'BT Buf', sublabel: 'Bias',     rect: [442, 142, 82, 34],  capacityKb: 16 },
      { id: 'AIC.FP',       parent: 'AIC',  kind: 'buffer',  label: 'FP Buf', sublabel: 'Quant',    rect: [442, 188, 82, 34],  capacityKb: 16 },
      { id: 'AIC.CUBE',     parent: 'AIC',  kind: 'compute', label: 'CUBE',   sublabel: 'MMA 16×16',rect: [586, 56, 152, 126], peakLabel: 'BF16 / FP8 Matrix' },
      { id: 'AIC.L0C',      parent: 'AIC',  kind: 'buffer',  label: 'L0C',    sublabel: '256 KB',   rect: [786, 56, 74, 152],  capacityKb: 256 },
      { id: 'AIC.FixP',     parent: 'AIC',  kind: 'compute', label: 'FixP',   sublabel: 'FixPipe 后处理 & 路由', rect: [228, 256, 712, 42], peakLabel: 'L0C → GM / L1 / UB' },
      { id: 'AIC.SCALAR',   parent: 'AIC',  kind: 'scalar',  label: 'SCALAR', sublabel: 'AIC Ctrl', rect: [188, 316, 98, 34],  peakLabel: 'Scalar Issue' },

      // AIV1 internal modules
      { id: 'AIV1.SCALAR',  parent: 'AIV1', kind: 'scalar',  label: 'SCALAR',   sublabel: 'AIV1 Ctrl', rect: [188, 412, 96, 32] },
      { id: 'AIV1.VECTOR',  parent: 'AIV1', kind: 'compute', label: 'VECTOR',   sublabel: 'SIMD 256B', rect: [426, 412, 232, 36] },
      { id: 'AIV1.REG',     parent: 'AIV1', kind: 'buffer',  label: 'Register', sublabel: '32×VR',     rect: [484, 470, 118, 34], capacityKb: 8 },
      { id: 'AIV1.SFU',     parent: 'AIV1', kind: 'compute', label: 'SFU',      sublabel: 'Exp/Rsqrt', rect: [684, 464, 108, 40] },
      { id: 'AIV1.UB',      parent: 'AIV1', kind: 'buffer',  label: 'UB',       sublabel: 'Unified Buffer · 256 KB', rect: [228, 534, 712, 48], capacityKb: 256 },

      // AIV2 internal modules
      { id: 'AIV2.SCALAR',  parent: 'AIV2', kind: 'scalar',  label: 'SCALAR',   sublabel: 'AIV2 Ctrl', rect: [188, 648, 96, 32] },
      { id: 'AIV2.VECTOR',  parent: 'AIV2', kind: 'compute', label: 'VECTOR',   sublabel: 'SIMD 256B', rect: [426, 648, 232, 36] },
      { id: 'AIV2.REG',     parent: 'AIV2', kind: 'buffer',  label: 'Register', sublabel: '32×VR',     rect: [484, 706, 118, 34], capacityKb: 8 },
      { id: 'AIV2.SFU',     parent: 'AIV2', kind: 'compute', label: 'SFU',      sublabel: 'Exp/Rsqrt', rect: [684, 700, 108, 40] },
      { id: 'AIV2.UB',      parent: 'AIV2', kind: 'buffer',  label: 'UB',       sublabel: 'Unified Buffer · 256 KB', rect: [228, 770, 712, 48], capacityKb: 256 }
    ],
    /**
     * Orthogonal corridor-routed datapaths organized into 4 toggleable visual layers:
     * - gm_io:             MTE2, MTE3, FixP->GM (external HBM traffic)
     * - intra_compute:     MTE1, Cube (M), FixP internal (F), Vector/SFU (V)
     * - cross_core_fusion: FixP->AIV1/AIV2 UB, AIV1/AIV2 UB <-> AIC L1
     * - scalar_sync:       Scalar (S) and SSBuf cross-core sync signals
     */
    paths: [
      // Layer 1: GM I/O
      { id: 'path_gm_to_l1',       layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'OUT',       to: 'AIC.L1',   color: '#2563eb', points: [[92, 92], [228, 92]] },
      { id: 'path_gm_to_l0b',      layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'OUT',       to: 'AIC.L0B',  color: '#3b82f6', points: [[92, 128], [214, 128], [214, 115], [442, 115]], dashed: true },
      { id: 'path_fixp_to_gm',     layer: 'gm_io', pipe: 'FIXP_GM', label: 'FixP→GM',   from: 'AIC.FixP',  to: 'OUT',      color: '#e11d48', points: [[228, 277], [92, 277]] },
      { id: 'path_gm_to_aiv1_ub',  layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'OUT',       to: 'AIV1.UB',  color: '#2563eb', points: [[92, 550], [228, 550]] },
      { id: 'path_aiv1_ub_to_gm',  layer: 'gm_io', pipe: 'MTE3',    label: 'MTE3',      from: 'AIV1.UB',   to: 'OUT',      color: '#1d4ed8', points: [[228, 568], [92, 568]] },
      { id: 'path_gm_to_aiv2_ub',  layer: 'gm_io', pipe: 'MTE2',    label: 'MTE2',      from: 'OUT',       to: 'AIV2.UB',  color: '#2563eb', points: [[92, 786], [228, 786]] },
      { id: 'path_aiv2_ub_to_gm',  layer: 'gm_io', pipe: 'MTE3',    label: 'MTE3',      from: 'AIV2.UB',   to: 'OUT',      color: '#1d4ed8', points: [[228, 804], [92, 804]] },

      // Layer 2: Intra-Core Load & Compute
      { id: 'path_l1_to_l0a',      layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',  from: 'AIC.L1',      to: 'AIC.L0A',    color: '#0891b2', points: [[366, 71], [442, 71]] },
      { id: 'path_l1_to_l0b',      layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',  from: 'AIC.L1',      to: 'AIC.L0B',    color: '#0891b2', points: [[366, 115], [442, 115]] },
      { id: 'path_l1_to_bt',       layer: 'intra_compute', pipe: 'MTE1',    label: 'MTE1',  from: 'AIC.L1',      to: 'AIC.BT',     color: '#0891b2', points: [[366, 159], [442, 159]] },
      { id: 'path_l1_to_fp',       layer: 'intra_compute', pipe: 'FIXP_UB', label: 'F',     from: 'AIC.L1',      to: 'AIC.FP',     color: '#e11d48', points: [[366, 205], [442, 205]] },
      { id: 'path_l0_to_cube',     layer: 'intra_compute', pipe: 'CUBE',    label: 'M',     from: 'AIC.L0A',     to: 'AIC.CUBE',   color: '#16a34a', points: [[524, 71], [586, 71]] },
      { id: 'path_l0b_to_cube',    layer: 'intra_compute', pipe: 'CUBE',    label: 'M',     from: 'AIC.L0B',     to: 'AIC.CUBE',   color: '#16a34a', points: [[524, 115], [586, 115]] },
      { id: 'path_bt_to_cube',     layer: 'intra_compute', pipe: 'CUBE',    label: 'M',     from: 'AIC.BT',      to: 'AIC.CUBE',   color: '#16a34a', points: [[524, 159], [586, 159]] },
      { id: 'path_cube_to_l0c',    layer: 'intra_compute', pipe: 'CUBE',    label: 'M',     from: 'AIC.CUBE',    to: 'AIC.L0C',    color: '#16a34a', points: [[738, 120], [786, 120]] },
      { id: 'path_l0c_to_fixp',    layer: 'intra_compute', pipe: 'FIXP_GM', label: 'F',     from: 'AIC.L0C',     to: 'AIC.FixP',   color: '#e11d48', points: [[823, 208], [823, 256]] },
      { id: 'path_fp_to_fixp',     layer: 'intra_compute', pipe: 'FIXP_GM', label: 'F',     from: 'AIC.FP',      to: 'AIC.FixP',   color: '#e11d48', points: [[483, 222], [483, 256]] },
      { id: 'path_fixp_to_l1',     layer: 'intra_compute', pipe: 'FIXP_UB', label: 'F→L1',  from: 'AIC.FixP',    to: 'AIC.L1',     color: '#be123c', points: [[262, 256], [262, 226]] },

      // AIV1 / AIV2 Vector & SFU
      { id: 'path_aiv1_vec',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'V',     from: 'AIV1.UB',     to: 'AIV1.VECTOR',color: '#4f46e5', points: [[543, 534], [543, 504], [543, 470], [543, 448]], bidirectional: true },
      { id: 'path_aiv1_sfu',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'SFU',   from: 'AIV1.UB',     to: 'AIV1.SFU',   color: '#7c3aed', points: [[738, 534], [738, 504]], bidirectional: true },
      { id: 'path_aiv2_vec',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'V',     from: 'AIV2.UB',     to: 'AIV2.VECTOR',color: '#7c3aed', points: [[543, 770], [543, 740], [543, 706], [543, 684]], bidirectional: true },
      { id: 'path_aiv2_sfu',       layer: 'intra_compute', pipe: 'VECTOR',  label: 'SFU',   from: 'AIV2.UB',     to: 'AIV2.SFU',   color: '#7c3aed', points: [[738, 770], [738, 740]], bidirectional: true },

      // Layer 3: Cross-Core On-Chip Fusion Direct Corridors (clean orthogonal bus lanes!)
      // Left Corridor: AIV1/AIV2 UB <-> AIC.L1
      { id: 'path_aiv1_ub_to_l1',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'UB1→L1',    from: 'AIV1.UB',  to: 'AIC.L1',  color: '#991b1b', points: [[312, 534], [312, 226]] },
      { id: 'path_l1_to_aiv1_ub',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'L1→UB1',    from: 'AIC.L1',   to: 'AIV1.UB', color: '#b91c1c', points: [[332, 226], [332, 534]] },
      { id: 'path_aiv2_ub_to_l1',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'UB2→L1',    from: 'AIV2.UB',  to: 'AIC.L1',  color: '#991b1b', points: [[352, 770], [352, 226]] },
      { id: 'path_l1_to_aiv2_ub',  layer: 'cross_core_fusion', pipe: 'UB_L1',   label: 'L1→UB2',    from: 'AIC.L1',   to: 'AIV2.UB', color: '#b91c1c', points: [[372, 226], [372, 770]] },

      // Right Corridor: AIC.FixP -> AIV1.UB / AIV2.UB
      { id: 'path_fixp_to_aiv1_ub',layer: 'cross_core_fusion', pipe: 'FIXP_UB', label: 'FixP→UB1',  from: 'AIC.FixP', to: 'AIV1.UB', color: '#991b1b', points: [[898, 298], [898, 534]] },
      { id: 'path_fixp_to_aiv2_ub',layer: 'cross_core_fusion', pipe: 'FIXP_UB', label: 'FixP→UB2',  from: 'AIC.FixP', to: 'AIV2.UB', color: '#b91c1c', points: [[868, 298], [868, 770]] },

      // Layer 4: Scalar & SSBuf Cross-Core Sync
      { id: 'path_gm_scalar',      layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'OUT',         to: 'AIC.SCALAR',  color: '#64748b', points: [[92, 333], [188, 333]], bidirectional: true },
      { id: 'path_aiv1_scalar_ub', layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'AIV1.SCALAR', to: 'AIV1.UB',     color: '#64748b', points: [[244, 444], [244, 534]], bidirectional: true },
      { id: 'path_aiv2_scalar_ub', layer: 'scalar_sync', pipe: 'SCALAR', label: 'S',     from: 'AIV2.SCALAR', to: 'AIV2.UB',     color: '#64748b', points: [[244, 680], [244, 770]], bidirectional: true },
      { id: 'path_ssbuf_aic',      layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIC.SCALAR',  color: '#991b1b', points: [[132, 444], [132, 344], [188, 344]], bidirectional: true },
      { id: 'path_ssbuf_aiv1',     layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIV1.SCALAR', color: '#991b1b', points: [[158, 461], [174, 461], [174, 428], [188, 428]], bidirectional: true },
      { id: 'path_ssbuf_aiv2',     layer: 'scalar_sync', pipe: 'SYNC',   label: 'Sync',  from: 'SSBuf',       to: 'AIV2.SCALAR', color: '#991b1b', points: [[132, 478], [132, 664], [188, 664]], bidirectional: true }
    ]
  };

  /**
   * Clean PCB-Grade Intra-Core Dataflow Topology for Pipeline View left panel.
   * Dedicated bus corridors (left GM/SSBuf, inner x=203 UB<->L1, right x=514/526 FixP->UB)
   * ensure ZERO line-over-box crossings and ZERO label collisions.
   */
  const SIMPLIFIED_DATAFLOW = {
    width: 540,
    height: 590,
    subcores: [
      { id: 'AIC',  label: 'AIC · Matrix Cube Core', rect: [118, 12, 382, 212], accent: '#1a73e8' },
      { id: 'AIV1', label: 'AIV1 · Vector Core 1',   rect: [118, 276, 382, 146], accent: '#4f46e5' },
      { id: 'AIV2', label: 'AIV2 · Vector Core 2',   rect: [118, 434, 382, 146], accent: '#7c3aed' }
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

      // AIV1 Separated Modules
      { id: 'V1_SCA',   label: 'SCALAR',   sub: 'V1 Ctrl',    kind: 'scalar',  rect: [130, 306, 62, 48], lanes: [9] },
      { id: 'V1_VEC',   label: 'VECTOR',   sub: 'SIMD 256B',  kind: 'vector',  rect: [216, 306, 156, 26],lanes: [7] },
      { id: 'V1_REG',   label: 'Register', sub: '32×VR',      kind: 'buffer',  rect: [238, 338, 112, 18],lanes: [7] },
      { id: 'V1_SFU',   label: 'SFU',      sub: 'Exp/Rsqrt',  kind: 'vector',  rect: [388, 306, 100, 48],lanes: [7] },
      { id: 'V1_UB',    label: 'UB1',      sub: 'AIV1 Unified Buffer · 256 KB', kind: 'buffer', rect: [130, 372, 358, 38], lanes: [4, 6, 7, 8] },

      // AIV2 Separated Modules
      { id: 'V2_SCA',   label: 'SCALAR',   sub: 'V2 Ctrl',    kind: 'scalar',  rect: [130, 464, 62, 48], lanes: [13] },
      { id: 'V2_VEC',   label: 'VECTOR',   sub: 'SIMD 256B',  kind: 'vector',  rect: [216, 464, 156, 26],lanes: [11] },
      { id: 'V2_REG',   label: 'Register', sub: '32×VR',      kind: 'buffer',  rect: [238, 496, 112, 18],lanes: [11] },
      { id: 'V2_SFU',   label: 'SFU',      sub: 'Exp/Rsqrt',  kind: 'vector',  rect: [388, 464, 100, 48],lanes: [11] },
      { id: 'V2_UB',    label: 'UB2',      sub: 'AIV2 Unified Buffer · 256 KB', kind: 'buffer', rect: [130, 530, 358, 38], lanes: [4, 10, 11, 12] }
    ],
    edges: [
      // GM <-> AIC
      { id: 'e_mte2_aic', label: 'MTE2',    labelPos: [88, 62],  group: 'gm',      lanes: [0],   color: '#1a73e8', points: [[56, 74], [130, 74]] },
      { id: 'e_fixp_gm',  label: 'FixP→GM', labelPos: [164, 236],group: 'gm',      lanes: [3],   color: '#d93025', points: [[262, 210], [262, 236], [56, 236]] },
      // AIC Internal
      { id: 'e_mte1_a',   label: 'MTE1',    labelPos: [212, 40], group: 'onchip',  lanes: [1],   color: '#007b83', points: [[198, 57], [226, 57]] },
      { id: 'e_mte1_b',   label: '',                             group: 'onchip',  lanes: [1],   color: '#007b83', points: [[198, 90], [226, 90]] },
      { id: 'e_l0a_cube', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[284, 57], [310, 57]] },
      { id: 'e_l0b_cube', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[284, 90], [310, 90]] },
      { id: 'e_cube_l0c', label: '',                             group: 'compute', lanes: [2],   color: '#1e8e3e', points: [[404, 90], [428, 90]] },
      { id: 'e_l0c_fp',   label: '',                             group: 'onchip',  lanes: [3, 4],color: '#d93025', points: [[458, 136], [458, 164]] },
      // Dedicated Inner Corridor (x=204) UB1/UB2 <-> L1 (never crosses any box!)
      { id: 'e_ub1_l1',   label: 'UB↔L1',   labelPos: [212, 254],group: 'fusion',  lanes: [4, 8], color: '#c5221f', points: [[198, 122], [204, 122], [204, 372]], bidirectional: true },
      { id: 'e_ub2_l1',   label: '',                             group: 'fusion',  lanes: [4, 12],color: '#c5221f', points: [[204, 410], [204, 530]], bidirectional: true },
      // Dedicated Far-Right Corridor (x=514 / x=526) FixP -> UB1 / UB2 (completely outside AIV boxes!)
      { id: 'e_fp_ub1',   label: 'FixP→UB', labelPos: [504, 252],group: 'fusion',  lanes: [4],   color: '#b91c1c', points: [[488, 182], [514, 182], [514, 391], [488, 391]] },
      { id: 'e_fp_ub2',   label: '',                             group: 'fusion',  lanes: [4],   color: '#b91c1c', points: [[488, 194], [526, 194], [526, 549], [488, 549]] },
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
