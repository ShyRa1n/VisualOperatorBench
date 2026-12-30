#!/usr/bin/env python3
"""Build manifests for the RSI MatMulV3 source and instruction artifacts."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def files_for(directory: Path) -> list[dict[str, object]]:
    files = []
    for path in sorted(directory.rglob("*")):
        if not path.is_file():
            continue
        files.append({
            "path": path.relative_to(ROOT).as_posix(),
            "sha256": sha256(path),
            "bytes": path.stat().st_size,
        })
    return files


def main() -> None:
    source_root = ROOT / "data" / "matmul-rsi-source"
    groups = {
        "round-01-05/01.06.b_panel_l2_bypass": [1, 2, 3, 4, 5],
        "round-06-07/06.06.dense_overlap": [6, 7],
        "round-08-09/08.03.nz_stream_order": [8, 9],
        "round-10-11/10.01.tail_stream": [10, 11],
    }
    origins = {
        "01.06.b_panel_l2_bypass": "dist/mat_mul_v3/01.06.b_panel_l2_bypass",
        "06.06.dense_overlap": "dist/mat_mul_v3/06.06.dense_overlap",
        "08.03.nz_stream_order": "dist/mat_mul_v3/08.03.nz_stream_order",
        "10.01.tail_stream": "dist/mat_mul_v3/10.01.tail_stream",
    }
    receipts = {
        1: "00000051", 2: "00000051", 3: "00000051", 4: "00000051", 5: "00000051",
        6: "00000128", 7: "00000226", 8: "00000181", 9: "00000226",
        10: "00000206", 11: "00000226",
    }
    source_rounds = []
    for key, round_numbers in groups.items():
        directory = source_root / key
        version = directory.name
        manifest_files = files_for(directory)
        for round_number in round_numbers:
            source_rounds.append({
                "round": round_number,
                "status": "retained" if round_number in {1, 6, 8, 10} else "reused",
                "version": version,
                "path": directory.relative_to(ROOT).as_posix() + "/",
                "origin": origins[version],
                "rsi_receipt": f"tasks/a5-linear-78703/history/{receipts[round_number]}.json",
                "files": manifest_files,
            })
    source_manifest = {
        "schema_version": 1,
        "description": "Best retained MatMulV3 source after each completed RSI round.",
        "baseline": "P253 official MatMulV3 source is kept in the RSI repository baseline.",
        "copy_policy": "Each snapshot contains the complete changed files for that retained version. Unchanged official files are referenced by the baseline contract.",
        "rounds": sorted(source_rounds, key=lambda item: item["round"]),
    }
    (source_root / "manifest.json").write_text(
        json.dumps(source_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    instr_root = ROOT / "data" / "matmul-rsi-instr"
    sample_ids = ["s39427", "s39050", "s06011"]
    sample_stats = {"s39427": {"instr_events": 948, "pipe_events": 339},
                    "s39050": {"instr_events": 2039, "pipe_events": 717},
                    "s06011": {"instr_events": 32, "pipe_events": 15}}
    samples = []
    for sample_id in sample_ids:
        sample_dir = instr_root / "rev-228" / sample_id
        samples.append({
            "id": sample_id,
            "path": sample_dir.relative_to(ROOT).as_posix() + "/",
            "pipe_events": sample_stats[sample_id]["pipe_events"],
            "instr_events": sample_stats[sample_id]["instr_events"],
            "pc_events": sample_stats[sample_id]["instr_events"],
            "crc_status": "paired CRC matched",
            "files": files_for(sample_dir),
        })
    instr_rounds = [
        {"round": number, "status": "unmeasured", "path": None,
         "note": "No InstrTimeline/PipeTimeline capture retained for this round."}
        for number in range(1, 12)
    ]
    instr_rounds.append({
        "round": 12,
        "status": "measured",
        "path": "data/matmul-rsi-instr/rev-228/",
        "revision": 228,
        "profiler": "msopprof 26.3.0",
        "cann": "9.3.0.P253",
        "samples": samples,
        "note": "Diagnostic capture only. No source-line mapping and not a formal timing qualification.",
    })
    instr_manifest = {
        "schema_version": 1,
        "description": "msprof PipeTimeline and InstrTimeline artifacts associated with RSI rounds.",
        "commands": {
            "pipe": "msprof op --aic-metrics=PipeTimeline --kernel-name=\"MatMulV3*\" --launch-count=1 --output=./artifacts/pipe ./regress diagcase.csv --device 0",
            "instruction": "msprof op --aic-metrics=InstrTimeline --instr-timeline-pipe=\"mte2|mte1|cube|fixp\" --kernel-name=\"MatMulV3*\" --launch-count=1 --output=./artifacts/instr ./regress diagcase.csv --device 0",
        },
        "rounds": instr_rounds,
    }
    (instr_root / "manifest.json").write_text(
        json.dumps(instr_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    performance_root = ROOT / "data" / "matmul-rsi-performance"
    performance_groups = {
        "round-01-05": {"version": "01.06.b_panel_l2_bypass", "rounds": [1, 2, 3, 4, 5],
                        "files": ["01.06.b_panel_l2_bypass.csv"]},
        "round-06-07": {"version": "06.06.dense_overlap", "rounds": [6, 7],
                        "files": ["06.06.dense_overlap.csv", "06.06.dense_overlap.l1.csv", "06.06.dense_overlap.l2.csv"]},
        "round-08-09": {"version": "08.03.nz_stream_order", "rounds": [8, 9],
                        "files": ["08.03.nz_stream_order.csv", "08.03.nz_stream_order.l1.csv", "08.03.nz_stream_order.l2.csv"]},
        "round-10-11": {"version": "10.01.tail_stream", "rounds": [10, 11],
                        "files": ["10.01.tail_stream.csv", "10.01.tail_stream.l1.csv", "10.01.tail_stream.l2.csv"]},
    }
    performance_rounds = []
    for group_name, group in performance_groups.items():
        directory = performance_root / group_name
        group_files = files_for(directory)
        for round_number in group["rounds"]:
            performance_rounds.append({
                "round": round_number,
                "status": "retained" if round_number in {1, 6, 8, 10} else "reused",
                "version": group["version"],
                "path": directory.relative_to(ROOT).as_posix() + "/",
                "files": group_files,
                "timing_scope": "paired performance CSV from the retained candidate comparison",
            })
    performance_manifest = {
        "schema_version": 1,
        "description": "Complete retained-version performance CSVs for each completed RSI round.",
        "rounds": sorted(performance_rounds, key=lambda item: item["round"]),
        "scope": "These are the best retained implementation datasets. Rejected candidate CSVs are outside this manifest.",
    }
    (performance_root / "manifest.json").write_text(
        json.dumps(performance_manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
