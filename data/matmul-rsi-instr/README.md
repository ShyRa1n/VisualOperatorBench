# MatMulV3 instruction evidence

`rev-228/` contains the real diagnostic capture associated with RSI round 12. Each sample keeps the parsed `PipeTimeline.json`, parsed `InstrTimeline.json`, the compressed raw timeline objects, and the capture plan. `manifest.json` records the profiler and CANN versions, event counts, CRC status, and SHA-256 values.

Rounds 1 through 11 are marked `unmeasured` because no retained PipeTimeline or InstrTimeline capture exists for those rounds. The absence is explicit so the workbench cannot imply that instruction data was collected for every round.

These traces are diagnostic evidence. They have no source-line mapping and are not formal timing qualification. Formal performance remains the paired full-device timing protocol in the RSI task.
