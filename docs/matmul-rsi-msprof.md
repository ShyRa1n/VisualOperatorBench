# MatMulV3 source and msprof collection

This PR includes the VisualOperatorBench workbench integration source and the reproducible profiling command templates used by the RSI MatMulV3 study.

## Integrated source

| Purpose | File |
|---|---|
| Workbench data loader and RSI MatMulV3 drawer rows | `src/pages/npu-workbench.js` |
| Workbench drawer entry point | `npu-workbench.html` |
| VisualOperatorBench occurrence mapper | `scripts/build_matmul_rsi_mapping.py` |
| Mapping and round data | `data/matmul-rsi.json` |
| Per-round retained source snapshots | `data/matmul-rsi-source/manifest.json` |
| Per-round retained performance CSVs | `data/matmul-rsi-performance/manifest.json` |
| PipeTimeline and InstrTimeline artifacts | `data/matmul-rsi-instr/manifest.json` |
| Source and attribution rules | `docs/rsi-shape-provenance.md`, `docs/rsi-shape-mapping.md` |
| InstrTimeline trace parser | `scripts/parse_matmul_instrtimeline.py` |

The unchanged official Ascend C MatMulV3 baseline remains in the operator RSI repository. This PR now copies the complete changed-file set for each retained RSI implementation under `data/matmul-rsi-source/`. The current accepted source is `10.01.tail_stream`, and its per-round identity is recorded with SHA-256 values in the source manifest.

## msprof collection

Run these commands inside the target CANN container after verifying the device, image, operator object, and input manifest. Use a new output directory for every capture.

```bash
# Pipeline-level view
msprof op \
  --aic-metrics=PipeTimeline \
  --kernel-name="MatMulV3*" \
  --launch-count=1 \
  --output=./artifacts/pipe \
  ./regress diagcase.csv --device 0

# Instruction-level view
msprof op \
  --aic-metrics=InstrTimeline \
  --instr-timeline-pipe="mte2|mte1|cube|fixp" \
  --kernel-name="MatMulV3*" \
  --launch-count=1 \
  --output=./artifacts/instr \
  ./regress diagcase.csv --device 0
```

`PipeTimeline` and `InstrTimeline` are collected in separate runs. The supported instruction pipes on Ascend 950 include `Cube`, `fixp`, `Vector`, `MTE1`, `MTE2`, and `MTE3`. Each pipe has a PC sampling limit. If the profiler reports dropped or unpaired events, narrow `--instr-timeline-pipe` and repeat the capture.

Compile the same operator object with debug information when source-line or call-stack attribution is required. Keep the object hash, input manifest hash, device mapping, kernel name, tiling key, output CRC, profiler version, and raw `trace.json` together.

## Offline parsing

The parser reads the `trace.json` emitted by one capture and emits a JSON summary. It never turns trace intervals into formal timing scores.

```bash
python3 scripts/parse_matmul_instrtimeline.py \
  ./artifacts/instr/**/trace.json \
  InstrTimeline \
  --log ./artifacts/instr.log
```

The parser reports per-core Pipe activity, Cube internal gaps, overlap with MTE1/MTE2/FIXP, instruction counts, PC counts, code mapping counts, and capture warnings. The report remains diagnostic evidence. Formal performance still uses the paired full-device timing protocol.

## Current sample evidence

The RSI study captured three training representatives with `msopprof 26.3.0` on CANN `9.3.0.P253`.

| Sample | InstrTimeline events | PC events | CRC status |
|---|---:|---:|---|
| `s39427` | 948 | 948 | paired CRC matched |
| `s39050` | 2,039 | 2,039 | paired CRC matched |
| `s06011` | 32 | 32 | paired CRC matched |

The samples are diagnostic representatives. They do not qualify a candidate for an L2 timing decision by themselves.

The raw and parsed artifacts are committed under [`data/matmul-rsi-instr/rev-228/`](../data/matmul-rsi-instr/rev-228/). [`data/matmul-rsi-instr/manifest.json`](../data/matmul-rsi-instr/manifest.json) records the round status, profiler identity, event counts, CRC result, and SHA-256 for every retained file. Rounds 1–11 are explicitly `unmeasured`. Round 12 is the only round with a retained PipeTimeline and InstrTimeline capture in this PR.

The retained source snapshots are indexed by [`data/matmul-rsi-source/manifest.json`](../data/matmul-rsi-source/manifest.json). The manifest maps rounds 1–5 to `01.06.b_panel_l2_bypass`, rounds 6–7 to `06.06.dense_overlap`, rounds 8–9 to `08.03.nz_stream_order`, and rounds 10–11 to `10.01.tail_stream`. A reused round points at the same complete changed-file snapshot as its retained predecessor. Round 12 is still in progress and has no retained source snapshot.

The workbench keeps the two kinds of evidence separate. A source link identifies the exact copied Ascend C files for the retained round. An instruction link opens the diagnostic trace directory when a capture exists. No end-to-end VisualOperatorBench scenario time is substituted for isolated MatMulV3 timing.

## References

- [msOpProf instruction timeline guide](https://github.com/Ascend/msopprof/blob/0d7c84805fbab058e986013e03dad9c50a582f95/docs/zh/user_guide/msopprof_user_guide.md#L652-L667)
- [msOpProf argument validation](https://github.com/Ascend/msopprof/blob/0d7c84805fbab058e986013e03dad9c50a582f95/csrc/op_profiling/argparser/arg_checker.cpp#L643-L665)
- [MatMulV3 RSI source and evidence](https://github.com/ShyRa1n/VisualOperatorBench/pull/3)
