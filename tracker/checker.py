"""Works out, for one day, which faculty have done which tasks for each creative."""
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

TASK_LABELS = {
    "linkedin": "LinkedIn repost or comment",
    "wa_share": "WhatsApp share",
    "wa_status": "WhatsApp Status",
}

# Proof status values written by the PR desk in the proofs sheet
DONE = {"verified", "accepted"}
WAITING = {"submitted"}  # proof given, PR desk has not checked it yet
REJECTED = {"rejected"}


@dataclass
class FacultyDay:
    code: str
    name: str
    dept: str
    email: str
    phone: str
    hod_email: str
    creative_id: str
    exempt: bool = False
    tasks: dict = field(default_factory=dict)   # task -> done | waiting | rejected | missing
    clicks: int = 0
    late: bool = False

    @property
    def missing(self):
        if self.exempt:
            return []
        return [t for t, s in self.tasks.items() if s in ("missing", "rejected")]

    @property
    def result(self):
        if self.exempt:
            return "exempt"
        states = list(self.tasks.values())
        if all(s == "done" for s in states):
            return "complete"
        if not self.missing:
            return "pending_check"
        if all(s in ("missing", "rejected") for s in states):
            return "nothing_done"
        return "partial"


def parse_ts(value):
    return datetime.fromisoformat(value.strip())


def proof_counts_for(ts, day, late_hour):
    """A proof counts for `day` if made that day, or next day before `late_hour` (marked late)."""
    d = ts.date()
    if d == day:
        return True, False
    if d == day + timedelta(days=1) and ts.hour < late_hour:
        return True, True
    return False, False


def dedupe_clicks(clicks, minutes):
    """Count clicks per (code, creative). Repeat clicks by the same visitor within `minutes` count once."""
    last_seen = {}
    counts = {}
    for c in sorted(clicks, key=lambda r: r["timestamp"]):
        key = (c["code"], c["creative_id"], c.get("visitor", ""))
        ts = parse_ts(c["timestamp"])
        prev = last_seen.get(key)
        last_seen[key] = ts
        if prev is not None and ts - prev < timedelta(minutes=minutes):
            continue
        k2 = (c["code"], c["creative_id"])
        counts[k2] = counts.get(k2, 0) + 1
    return counts


def check_day(store, cfg, day: date):
    faculty = store.read("faculty")
    pilot = set(cfg.get("pilot_departments") or [])
    if pilot:
        faculty = [f for f in faculty if f["dept"] in pilot]
    creatives = [c for c in store.read("creatives") if c["date"] == day.isoformat()]
    on_leave = {r["code"] for r in store.read("leave") if r["date"] == day.isoformat()}
    late_hour = cfg.get("late_proof_until_hour_next_day", 10)
    tasks = cfg.get("tasks", list(TASK_LABELS))

    # Latest proof per (code, creative, type) wins, so a re-upload replaces a rejected one
    proofs = {}
    for p in sorted(store.read("proofs"), key=lambda r: r["timestamp"]):
        ok, late = proof_counts_for(parse_ts(p["timestamp"]), day, late_hour)
        if ok:
            proofs[(p["code"], p["creative_id"], p["type"])] = (p["status"].strip().lower(), late)

    day_clicks = [c for c in store.read("clicks") if parse_ts(c["timestamp"]).date() == day]
    clicks = dedupe_clicks(day_clicks, cfg.get("click_dedupe_minutes", 10))
    min_clicks = cfg.get("min_clicks_for_share", 1)

    results = []
    for cr in creatives:
        cid = cr["creative_id"]
        for f in faculty:
            fd = FacultyDay(f["code"], f["name"], f["dept"], f.get("email", ""), f.get("phone", ""),
                            f.get("hod_email", ""), cid, exempt=f["code"] in on_leave)
            fd.clicks = clicks.get((f["code"], cid), 0)
            for t in tasks:
                if t == "wa_share":
                    fd.tasks[t] = "done" if fd.clicks >= min_clicks else "missing"
                    continue
                status, late = proofs.get((f["code"], cid, t), (None, False))
                fd.late = fd.late or late
                if status in DONE:
                    fd.tasks[t] = "done"
                elif status in WAITING:
                    fd.tasks[t] = "waiting"
                elif status in REJECTED:
                    fd.tasks[t] = "rejected"
                else:
                    fd.tasks[t] = "missing"
            results.append(fd)
    return creatives, results


def dept_summary(results):
    out = {}
    for r in results:
        d = out.setdefault(r.dept, {"faculty": 0, "complete": 0, "pending_check": 0,
                                    "partial": 0, "nothing_done": 0, "exempt": 0})
        d["faculty"] += 1
        d[r.result] += 1
    for d in out.values():
        counted = d["faculty"] - d["exempt"]
        d["completion_pct"] = round(100 * d["complete"] / counted) if counted else None
    return dict(sorted(out.items()))
