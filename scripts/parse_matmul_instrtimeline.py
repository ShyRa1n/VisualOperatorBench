"""Read one msOpProf hardware trace. X event timestamps and durations are in us."""
from collections import Counter, defaultdict
import gzip
import json
from math import fsum, isfinite
from pathlib import Path
import re

PIPES = ("CUBE", "MTE1", "MTE2", "FIXP", "MTE3", "VECTOR")


def merge(spans):
    result = []
    for start, end in sorted(spans):
        if result and start <= result[-1][1]:
            result[-1] = result[-1][0], max(end, result[-1][1])
        else:
            result.append((start, end))
    return result


def duration(spans):
    return fsum(end-start for start, end in spans)


def overlap(a, b):
    i = j = 0
    total = 0.0
    while i < len(a) and j < len(b):
        total += max(0, min(a[i][1], b[j][1]) - max(a[i][0], b[j][0]))
        if a[i][1] <= b[j][1]:
            i += 1
        else:
            j += 1
    return total


def summarize(trace, kind, log=""):
    events = trace.get("traceEvents") if isinstance(trace, dict) else trace
    if not isinstance(events, list) or kind not in ("PipeTimeline", "InstrTimeline"):
        raise ValueError("expected traceEvents from one PipeTimeline or InstrTimeline capture")
    labels = {}
    for e in events:
        if not isinstance(e, dict):
            raise ValueError("invalid trace row")
        if e.get("ph") == "M" and e.get("name") == "thread_name":
            labels[e["pid"], e["tid"]] = e["args"]["name"]
    channels = defaultdict(lambda: defaultdict(list))
    mmads = defaultdict(list)
    opcodes = Counter()
    pc_ids = defaultdict(set)
    pc_count = code_count = invalid = unknown = instructions = 0
    for e in events:
        if e.get("ph") != "X":
            continue
        core, tid = e.get("pid"), e.get("tid")
        pipe = str(labels.get((core, tid), tid)).strip().upper()
        if pipe not in PIPES and not (pipe == "SCALAR" and kind == "PipeTimeline"):
            unknown += 1
            continue
        ts, dt = e.get("ts"), e.get("dur")
        if (core is None or any(type(x) not in (float, int) or not isfinite(x) for x in (ts, dt))
                or dt <= 0 or not isfinite(ts+dt)):
            invalid += 1
            continue
        name = str(e.get("name", "")).strip()
        args = e.get("args") or {}
        if name.lower().startswith(("region", "markstamp", "trace_")):
            continue
        if not name:
            invalid += 1
            continue
        channels[str(core)][pipe].append((ts, ts+dt))
        if pipe == "CUBE" and name.upper().split(".")[0] in ("MMAD","MAD"):
            mmads[str(core)].append((ts,ts+dt))
        if name.upper() != pipe:
            instructions += 1
            opcodes[pipe, name] += dt
        if args.get("pc_addr") not in (None, ""):
            pc_count += 1
            pc_ids[pipe].add(str(args["pc_addr"]))
        if args.get("code"):
            code_count += 1
    if not channels:
        raise ValueError("no supported hardware X events; check the trace format and selected pipes")
    if kind == "InstrTimeline" and not (instructions or pc_count):
        raise ValueError("no instruction labels or PCs; do not pass a pipe-only trace as instructions")
    if kind == "PipeTimeline" and (pc_count or instructions):
        raise ValueError("PipeTimeline expects pipe state rows, not instruction events")
    warnings = []
    if invalid or unknown:
        warnings.append("unrecognized or invalid events omitted")
    if kind == "InstrTimeline" and not code_count:
        warnings.append("no code mapping; do not attribute a source line")
    if any(len(pcs) >= 1024 for pcs in pc_ids.values()):
        warnings.append("PC limit reached; check collection coverage")
    if log and re.search(r"\b(?:lose|lost|dropped|unpaired|overflow|incomplete biu|miss, core)\b|数据丢失", log, re.I):
        warnings.append("possible loss in capture log; repeat with fewer pipes")
    result = {}
    for core, raw in sorted(channels.items()):
        tracks = {name: merge(s) for name, s in raw.items()}
        cube = tracks.get("CUBE", [])
        gaps = [n[0]-p[1] for p, n in zip(cube, cube[1:])]
        work = merge(mmads[core])
        result[core] = dict(
            sampled_mmad_count=len(mmads[core]) if kind=="InstrTimeline" else None,
            sampled_mmad_us=round(duration(work),6) if work else None,
            sampled_mmad_gaps_us=round(work[-1][1]-work[0][0]-duration(work),6) if work else None,
            observed_span_us=round(max(s[-1][1] for s in tracks.values())-min(s[0][0] for s in tracks.values()), 6),
            active_us={p:round(duration(spans), 6) for p, spans in tracks.items()},
            cube_internal_gaps_us=round(fsum(gaps), 6) if cube else None,
            cube_largest_gap_us=round(max(gaps, default=0), 6) if cube else None,
            overlap_with_cube_us={p:round(overlap(cube, spans), 6)
                                  for p, spans in tracks.items() if cube and p!="CUBE"})
    return dict(kind=kind, scope="sampled_only", timing_eligible=False, cores=result,
                complete_events=sum(len(x) for c in channels.values() for x in c.values()),
                pc_events=pc_count, mapped_events=code_count, unknown=unknown, invalid=invalid,
                log_checked=bool(log), warnings=warnings,
                instruction_duration_sums_us=[dict(pipe=p, opcode=n, sum_us=round(t,6))
                                              for (p,n),t in opcodes.most_common(8)])


def read_trace(path, kind, log=None):
    path = Path(path)
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8-sig") as f:
        trace = json.load(f)
    return summarize(trace, kind, Path(log).read_text(encoding="utf-8", errors="replace") if log else "")
