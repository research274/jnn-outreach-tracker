import json
import tempfile
import unittest
from datetime import date
from pathlib import Path

from tracker.checker import check_day, dedupe_clicks, dept_summary
from tracker.notify import faculty_reminder
from tracker.store import CsvStore

ROOT = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT / "config.json").read_text())
CFG["pilot_departments"] = []  # tests use all sample faculty, whatever the pilot setting
DAY = date(2026, 12, 17)


class SampleDay(unittest.TestCase):
    """The sample data reproduces the worked example in the PDF (section 4.1)."""

    @classmethod
    def setUpClass(cls):
        cls.creatives, results = check_day(CsvStore(ROOT / "data"), CFG, DAY)
        cls.by_code = {r.code: r for r in results}

    def test_results_match_example(self):
        expected = {
            "FAC001": "complete", "FAC004": "complete", "FAC042": "complete",
            "FAC011": "pending_check", "FAC017": "partial", "FAC023": "partial",
            "FAC031": "nothing_done", "FAC058": "partial", "FAC066": "exempt", "FAC090": "partial",
        }
        self.assertEqual({k: v.result for k, v in self.by_code.items()}, expected)

    def test_missing_tasks(self):
        self.assertEqual(self.by_code["FAC023"].missing, ["wa_share", "wa_status"])
        self.assertEqual(self.by_code["FAC090"].missing, ["wa_status"])  # rejected screenshot

    def test_reminder_lists_only_pending(self):
        _, body = faculty_reminder(self.by_code["FAC017"], self.creatives[0], CFG)
        self.assertIn("LinkedIn", body)
        self.assertNotIn("WhatsApp share", body)

    def test_summary_excludes_exempt(self):
        s = dept_summary(self.by_code.values())
        self.assertIsNone(s["CIVIL"]["completion_pct"])
        self.assertEqual(s["CSE"]["completion_pct"], 50)


class Rules(unittest.TestCase):
    def test_click_dedupe(self):
        clicks = [
            {"timestamp": "2026-12-17T10:00:00+05:30", "code": "F1", "creative_id": "x", "visitor": "a"},
            {"timestamp": "2026-12-17T10:05:00+05:30", "code": "F1", "creative_id": "x", "visitor": "a"},
            {"timestamp": "2026-12-17T10:20:00+05:30", "code": "F1", "creative_id": "x", "visitor": "a"},
            {"timestamp": "2026-12-17T10:01:00+05:30", "code": "F1", "creative_id": "x", "visitor": "b"},
        ]
        self.assertEqual(dedupe_clicks(clicks, 10)[("F1", "x")], 3)

    def test_late_proof_and_reupload(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "faculty.csv").write_text("code,name,dept,email,phone,linkedin,hod_email\nF1,A,CSE,a@x,1,,h@x\n")
            (p / "creatives.csv").write_text("creative_id,date,title,asset_url,linkedin_post_url\nx,2026-12-17,T,u,u\n")
            (p / "proofs.csv").write_text(
                "timestamp,code,creative_id,type,value,status\n"
                "2026-12-17T12:00:00+05:30,F1,x,wa_status,old.jpg,rejected\n"
                "2026-12-17T18:00:00+05:30,F1,x,wa_status,new.jpg,accepted\n"
                "2026-12-18T09:30:00+05:30,F1,x,linkedin,https://www.linkedin.com/feed/update/1/,verified\n"
                "2026-12-18T11:00:00+05:30,F1,x,linkedin,https://www.linkedin.com/feed/update/2/,verified\n")
            cfg = dict(CFG, min_clicks_for_share=0, pilot_departments=[])
            _, res = check_day(CsvStore(p), cfg, DAY)
            r = res[0]
            self.assertEqual(r.tasks["wa_status"], "done")   # re-upload replaced the rejected one
            self.assertEqual(r.tasks["linkedin"], "done")    # 9:30 next day is within the late window
            self.assertTrue(r.late)
            self.assertEqual(r.result, "complete")


if __name__ == "__main__":
    unittest.main()


class Sending(unittest.TestCase):
    def test_no_sending_from_sample_data(self):
        import io, contextlib, argparse
        from tracker.cli import cmd_check
        buf = io.StringIO()
        args = argparse.Namespace(slot="morning", date="2026-12-17", send=True, config="config.json")
        with contextlib.redirect_stdout(buf):
            cmd_check(args, CFG)
        self.assertIn("Not sending", buf.getvalue())

    def test_failed_send_does_not_stop_others(self):
        from tracker.notify import Outbox
        cfg = dict(CFG, channels={"email": True, "whatsapp": False})
        out = Outbox(cfg, dry_run=False)
        import tracker.notify as n
        orig = n.send_email
        n.send_email = lambda *a: (_ for _ in ()).throw(OSError("no server"))
        try:
            out.send("a@x", None, "s", "b"); out.send("b@x", None, "s", "b")
        finally:
            n.send_email = orig
        self.assertEqual(len(out.log), 2)
        self.assertEqual(len(out.failures), 2)
