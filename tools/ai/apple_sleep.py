"""Turn Apple Watch sleep data (Health app export) into a labels CSV for train.py, plus a per-night summary.

On the iPhone: Health -> profile picture (top right) -> Export All Health Data -> AirDrop export.zip to the Mac.

    python3 tools/ai/apple_sleep.py ~/Downloads/export.zip --from 2026-11-29 --out tools/ai/data/watch_labels.csv
    python3 tools/ai/train.py tools/ai/data/night_*.csv --labels tools/ai/data/watch_labels.csv --labels-priority file ...

Sleep stages -> classes used by the model:
    Awake                                   -> AWAKE_IN_BED
    AsleepCore / AsleepDeep / AsleepREM /
    AsleepUnspecified / Asleep (old iOS)    -> ASLEEP
    InBed                                   -> ignored (iPhone schedule, says nothing about being asleep)
UP is not in Apple's data; it still comes from the button press / ToF on our side.

Only samples recorded by an Apple Watch are used by default (the iPhone writes its own, coarser ones);
use --source to match a different source name.
"""
import argparse, csv, io, os, sys, zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

SLEEP_TYPE = "HKCategoryTypeIdentifierSleepAnalysis"
STAGE = {
    "HKCategoryValueSleepAnalysisAwake": "AWAKE_IN_BED",
    "HKCategoryValueSleepAnalysisAsleepCore": "ASLEEP",
    "HKCategoryValueSleepAnalysisAsleepDeep": "ASLEEP",
    "HKCategoryValueSleepAnalysisAsleepREM": "ASLEEP",
    "HKCategoryValueSleepAnalysisAsleepUnspecified": "ASLEEP",
    "HKCategoryValueSleepAnalysisAsleep": "ASLEEP",
}
TZ = timezone(timedelta(hours=7))          # Asia/Bangkok, same as train.py


def open_export(path):
    """Return a binary stream of the main export XML from export.zip, the unzipped folder, or the XML itself."""
    if zipfile.is_zipfile(path):
        z = zipfile.ZipFile(path)
        xmls = [n for n in z.namelist() if n.lower().endswith(".xml") and "cda" not in os.path.basename(n).lower()]
        if not xmls:
            raise SystemExit(f"{path}: no XML inside the zip")
        name = max(xmls, key=lambda n: z.getinfo(n).file_size)   # the file name is localized on some iPhones
        return z.open(name)
    if os.path.isdir(path):
        xmls = [os.path.join(r, f) for r, _, fs in os.walk(path) for f in fs
                if f.lower().endswith(".xml") and "cda" not in f.lower()]
        if not xmls:
            raise SystemExit(f"{path}: no XML in this folder")
        return open(max(xmls, key=os.path.getsize), "rb")
    return open(path, "rb")


def parse_time(s):
    return datetime.strptime(s, "%Y-%m-%d %H:%M:%S %z").astimezone(TZ)


def read_sleep(stream, source):
    out = []
    for _, el in ET.iterparse(stream, events=("end",)):        # streaming: export.xml can be hundreds of MB
        if el.tag == "Record" and el.get("type") == SLEEP_TYPE:
            label = STAGE.get(el.get("value", ""))
            src = (el.get("sourceName") or "") + " " + (el.get("device") or "")
            if label and source.lower() in src.lower():
                out.append((parse_time(el.get("startDate")), parse_time(el.get("endDate")), label))
        if el.tag in ("Record", "Workout", "ActivitySummary"):
            el.clear()
    return sorted(set(out))


def merge(samples, gap_s=60):
    """Join back-to-back samples of the same class (Apple splits nights into many short ones)."""
    merged = []
    for s, e, lab in samples:
        if merged and merged[-1][2] == lab and (s - merged[-1][1]).total_seconds() <= gap_s:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e, lab])
    return merged


def nights(intervals, split_gap_h=3):
    """Group intervals into nights: a gap longer than split_gap_h hours starts a new night."""
    groups = []
    for iv in intervals:
        if not groups or (iv[0] - groups[-1][-1][1]).total_seconds() > split_gap_h * 3600:
            groups.append([])
        groups[-1].append(iv)
    return groups


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("export", help="export.zip, the unzipped apple_health_export folder, or export.xml")
    ap.add_argument("--out", default="watch_labels.csv")
    ap.add_argument("--from", dest="since", help="first date to keep, YYYY-MM-DD (local)")
    ap.add_argument("--to", dest="until", help="last date to keep, YYYY-MM-DD (local, inclusive)")
    ap.add_argument("--source", default="Watch", help="keep samples whose source/device name contains this")
    a = ap.parse_args()

    samples = read_sleep(open_export(a.export), a.source)
    if a.since:
        lo = datetime.strptime(a.since, "%Y-%m-%d").replace(tzinfo=TZ)
        samples = [x for x in samples if x[1] >= lo]
    if a.until:
        hi = datetime.strptime(a.until, "%Y-%m-%d").replace(tzinfo=TZ) + timedelta(days=1)
        samples = [x for x in samples if x[0] < hi]
    if not samples:
        raise SystemExit(f"no Apple Watch sleep samples found (source filter '{a.source}'); "
                         "check that sleep tracking is on, or try --source ''")

    ivs = merge(samples)
    with open(a.out, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["start", "end", "label"])                  # the format train.py --labels reads
        for s, e, lab in ivs:
            w.writerow([s.strftime("%Y-%m-%d %H:%M:%S"), e.strftime("%Y-%m-%d %H:%M:%S"), lab])
    print(f"{len(samples)} samples -> {len(ivs)} intervals -> {a.out}\n")

    print("night (start)      fell asleep  final wake   asleep h  awake min  wake-ups")
    for g in nights(ivs):
        asleep = [iv for iv in g if iv[2] == "ASLEEP"]
        if not asleep:
            continue
        onset, final = asleep[0][0], asleep[-1][1]
        sleep_h = sum((e - s).total_seconds() for s, e, lab in asleep) / 3600
        awake = [iv for iv in g if iv[2] == "AWAKE_IN_BED" and onset < iv[0] < final]
        awake_min = sum((e - s).total_seconds() for s, e, _ in awake) / 60
        print(f"{g[0][0]:%Y-%m-%d %H:%M}   {onset:%H:%M}        {final:%H:%M}        "
              f"{sleep_h:5.2f}    {awake_min:6.1f}    {len(awake):3d}")


if __name__ == "__main__":
    main()
