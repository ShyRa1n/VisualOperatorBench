# MatMulV3 retained-round performance data

This directory contains the paired performance CSVs for the best retained implementation after each completed RSI round. The manifest maps reused rounds to the same retained dataset and records the exact files included.

- `round-01-05/` contains the 01.06 retained-version dataset.
- `round-06-07/` contains the 06.06 main, L1, and L2 datasets.
- `round-08-09/` contains the 08.03 main, L1, and L2 datasets.
- `round-10-11/` contains the 10.01 main, L1, and L2 datasets.

The CSVs retain the measured shape IDs, M/K/N, dtype, layout, kernel path, control and candidate timings, saved time, gain, CRC, and trial metadata emitted by the RSI performance workflow. They are paired comparison data for the retained version. Rejected candidate measurements remain in the operator RSI repository and are outside this workbench export.

Round 12 remains in progress, so it has no completed best-performance CSV in this directory.
