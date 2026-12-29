# MatMulV3 RSI source snapshots

This directory contains the best retained Ascend C source after each completed RSI round. The round manifest maps rounds to snapshots and records the RSI receipt and SHA-256 for every copied file.

The snapshots are intentionally limited to files changed by the retained candidate. The unchanged official P253 source remains the baseline described by the operator RSI repository. A `reused` round points to the same complete changed-file snapshot as the previous retained round, so the workbench does not create a synthetic per-shape or per-round implementation.

The source tree is organized by RSI round and candidate name.

- `round-01-05/01.06.b_panel_l2_bypass/` is reused by rounds 1 through 5.
- `round-06-07/06.06.dense_overlap/` is retained by round 6 and reused by round 7.
- `round-08-09/08.03.nz_stream_order/` is retained by round 8 and reused by round 9.
- `round-10-11/10.01.tail_stream/` is retained by round 10 and reused by round 11.

Round 12 is still in progress and therefore has no retained source snapshot in this directory.
