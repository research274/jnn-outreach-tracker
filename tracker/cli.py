"""Command line entry point.

  python -m tracker check --slot 5pm            # first check, reminders (dry run)
  python -m tracker check --slot 8pm --send     # final check, really sends, HoDs copied
  python -m tracker check --slot morning --date 2026-12-17 --send   # report on yesterday
  python -m tracker links --creative h26        # personal links for the PR desk
"""
import argparse
import json
import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .checker import TASK_LABELS, check_day, dept_summary
from .links import write_links
from .notify import Outbox, faculty_reminder, hod_note
from .store import CsvStore, get_store


def load_cfg(path="config.json"):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def local_today(cfg):
    tz = timezone(timedelta(minutes=cfg.get("timezone_offset_minutes", 330)))
    return datetime.now(tz).date()


def status_payload(day, creatives, results, summary):
    return {
        "date": day.isoformat(),
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "creatives": [{"id": c["creative_id"], "title": c["title"]} for c in creatives],
        "task_labels": TASK_LABELS,
        "summary": summary,
        "faculty": [{"code": r.code, "name": r.name, "dept": r.dept, "creative": r.creative_id,
                     "tasks": r.tasks, "clicks": r.clicks, "result": r.result, "late": r.late}
                    for r in results],
    }


def cmd_check(args, cfg):
    store = get_store()
    if args.send and isinstance(store, CsvStore):
        # Never send real messages built from the sample data in data/.
        print("Not sending: the Google Sheet is not connected (GitHub secrets SHEET_API_URL and "
              "SHEET_API_TOKEN are needed). Nothing was checked or sent.")
        return
    if args.send and cfg.get("channels", {}).get("email") and not os.environ.get("SMTP_PASS"):
        print("Email sending is not set up yet (GitHub secret SMTP_PASS is missing): "
              "reminders are prepared and copied to the outbox tab, but not emailed.")
        cfg = dict(cfg, channels=dict(cfg.get("channels", {}), email=False))
    day = datetime.strptime(args.date, "%Y-%m-%d").date() if args.date else local_today(cfg)
    if args.slot == "morning" and not args.date:
        # Report on the last day that had a creative (Monday morning reports on Saturday)
        for back in range(1, 4):
            creatives, results = check_day(store, cfg, day - timedelta(days=back))
            if creatives:
                break
        day -= timedelta(days=back)
    else:
        creatives, results = check_day(store, cfg, day)
    if not creatives:
        print(f"No creative scheduled for {day}; nothing to check.")
        return
    summary = dept_summary(results)
    by_cr = {c["creative_id"]: c for c in creatives}
    out = Outbox(cfg, dry_run=not args.send, tag=f"{day}-{args.slot}")

    if args.slot in ("5pm", "8pm"):
        final = args.slot == "8pm"
        for r in results:
            if r.result in ("partial", "nothing_done"):
                subject, body = faculty_reminder(r, by_cr[r.creative_id], cfg, final=final)
                out.send(r.email, r.phone, subject, body)
        if final:
            by_dept = defaultdict(list)
            for r in results:
                by_dept[(r.dept, r.hod_email)].append(r)
            for (dept, hod), rows in by_dept.items():
                subject, body = hod_note(dept, rows, day, cfg)
                out.send(hod, None, subject, body)
    else:  # morning report
        lines = [f"Faculty outreach report for {day:%d %b %Y}", ""]
        lines.append(f"{'Dept':8}{'Fac':>5}{'Done':>6}{'Part':>6}{'None':>6}{'Exempt':>8}{'%':>6}")
        tot = defaultdict(int)
        for d, s in summary.items():
            part = s["partial"] + s["pending_check"]
            lines.append(f"{d:8}{s['faculty']:>5}{s['complete']:>6}{part:>6}{s['nothing_done']:>6}{s['exempt']:>8}{(str(s['completion_pct']) + '%') if s['completion_pct'] is not None else '-':>6}")
            for k in ("faculty", "complete", "partial", "pending_check", "nothing_done", "exempt"):
                tot[k] += s[k]
        counted = tot["faculty"] - tot["exempt"]
        pct = round(100 * tot["complete"] / counted) if counted else 0
        lines.append(f"{'Total':8}{tot['faculty']:>5}{tot['complete']:>6}{tot['partial'] + tot['pending_check']:>6}{tot['nothing_done']:>6}{tot['exempt']:>8}{str(pct) + '%':>6}")
        lines += ["", f"Details: {cfg['dashboard_url']}"]
        for rcpt in cfg.get("report_recipients", []):
            out.send(rcpt, None, f"Outreach report {day:%d %b %Y}: {pct}% complete", "\n".join(lines))
        print("\n".join(lines))

    payload = status_payload(day, creatives, results, summary)
    Path("outbox").mkdir(exist_ok=True)
    Path("outbox/latest.json").write_text(json.dumps(payload, indent=1), encoding="utf-8")
    store.append("status", [{"date": day.isoformat(), "slot": args.slot, "code": r.code,
                             "creative_id": r.creative_id, "result": r.result,
                             "missing": " ".join(r.missing), "clicks": r.clicks} for r in results])
    path = out.save()
    # The repository is public, so messages (names, emails) are kept in the private
    # Google Sheet ("outbox" tab), never in GitHub run logs or artifacts.
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    store.append("outbox", [{"run_at": stamp, "date": day.isoformat(), "slot": args.slot,
                             "mode": "dry run" if not args.send else "sent",
                             "to": m["to"], "via": "+".join(m["via"]) or "none",
                             "subject": m["subject"], "body": m["body"]} for m in out.log])
    counts = defaultdict(int)
    for r in results:
        counts[r.result] += 1
    print(f"{day} {args.slot}: " + ", ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    print(f"{len(out.log)} message(s) {'sent' if args.send else 'prepared (dry run)'}; copies in the outbox tab of the sheet")
    if out.failures:
        print(f"{len(out.failures)} message(s) could not be sent:")
        for f in out.failures[:20]:
            print("  " + f)
        raise SystemExit(1)  # makes GitHub email the owner, after every other message has gone out


def main():
    ap = argparse.ArgumentParser(prog="tracker")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check")
    c.add_argument("--slot", choices=["5pm", "8pm", "morning"], required=True)
    c.add_argument("--date", help="YYYY-MM-DD (default: today in IST; morning = yesterday)")
    c.add_argument("--send", action="store_true", help="really send; without it, dry run")
    c.add_argument("--config", default="config.json")
    l = sub.add_parser("links")
    l.add_argument("--creative", required=True)
    l.add_argument("--config", default="config.json")
    args = ap.parse_args()
    cfg = load_cfg(args.config)
    if args.cmd == "check":
        cmd_check(args, cfg)
    else:
        print(write_links(get_store(), cfg, args.creative))


if __name__ == "__main__":
    main()
