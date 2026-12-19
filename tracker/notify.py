"""Reminder messages and the channels that send them.

Every send goes through `Outbox`. In dry-run mode (the default) nothing leaves the
machine: messages are written to outbox/<date>-<slot>.txt for checking.
"""
import json
import os
import smtplib
import urllib.request
from email.message import EmailMessage
from pathlib import Path

from .checker import TASK_LABELS
from .links import personal_link


def faculty_reminder(fd, creative, cfg, final=False):
    pending = [TASK_LABELS[t] for t in fd.missing]
    numbered = ", ".join(f"({i}) {p}" for i, p in enumerate(pending, 1))
    rejected = [TASK_LABELS[t] for t, s in fd.tasks.items() if s == "rejected"]
    lines = [
        f"Dear {fd.name},",
        f"Today's creative ({creative['title']}) is still pending on: {numbered}.",
    ]
    if rejected:
        lines.append(f"Your proof for {', '.join(rejected)} could not be accepted; please upload it again.")
    if "wa_share" in fd.missing:
        lines.append(f"Your share link: {personal_link(cfg, creative['creative_id'], fd.code)}")
    if any(t in fd.missing for t in ("linkedin", "wa_status")):
        lines.append(f"Upload your LinkedIn link or Status screenshot here: {cfg['proof_form_url']}")
    if final:
        lines.append("This is the final reminder for today.")
    lines.append(f"Thank you. PR Desk, {cfg['institution']}")
    subject = f"{'Final reminder' if final else 'Reminder'}: {creative['title']}"
    return subject, "\n".join(lines)


def hod_note(dept, rows, day, cfg):
    counted = [r for r in rows if r.result != "exempt"]
    done = [r for r in counted if r.result == "complete"]
    pending = [r for r in counted if r.result in ("partial", "nothing_done")]
    lines = [f"{dept}, {day:%d %b %Y}: {len(done)} of {len(counted)} faculty complete."]
    for r in pending:
        lines.append(f"  - {r.name} ({r.code}): {', '.join(TASK_LABELS[t] for t in r.missing)}")
    lines.append(f"Dashboard: {cfg['dashboard_url']}")
    return f"{dept} outreach status, {day:%d %b}", "\n".join(lines)


class Outbox:
    def __init__(self, cfg, dry_run=True, tag="run"):
        self.cfg = cfg
        self.dry_run = dry_run
        self.log = []
        self.failures = []
        self.path = Path("outbox") / f"{tag}.txt"

    def send(self, to_email, to_phone, subject, body):
        ch = self.cfg.get("channels", {})
        sent = []
        if ch.get("email") and to_email:
            sent.append(self._try("email", lambda: send_email(to_email, subject, body)))
        if ch.get("whatsapp") and to_phone:
            sent.append(self._try("whatsapp", lambda: send_whatsapp(to_phone, body)))
        self.log.append({"to": to_email or to_phone, "via": sent, "subject": subject, "body": body})

    def _try(self, channel, fn):
        """Sends one message; a failure is recorded and the run carries on with the others."""
        if self.dry_run:
            return channel
        try:
            fn()
            return channel
        except Exception as e:  # noqa: BLE001 - report every failure, never stop the run
            self.failures.append(f"{channel}: {type(e).__name__}: {e}")
            return channel + " FAILED"

    def save(self):
        self.path.parent.mkdir(exist_ok=True)
        with self.path.open("w", encoding="utf-8") as f:
            for m in self.log:
                mode = "DRY RUN" if self.dry_run else "SENT"
                f.write(f"[{mode} via {'+'.join(m['via']) or 'none'}] To: {m['to']}\nSubject: {m['subject']}\n{m['body']}\n\n")
        return self.path


def send_email(to, subject, body):
    """SMTP, e.g. a Google Workspace account with an app password. Settings come from GitHub secrets."""
    msg = EmailMessage()
    msg["From"] = os.environ["SMTP_USER"]
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    with smtplib.SMTP(os.environ.get("SMTP_HOST", "smtp.gmail.com"), int(os.environ.get("SMTP_PORT", 587))) as s:
        s.starttls()
        s.login(os.environ["SMTP_USER"], os.environ["SMTP_PASS"])
        s.send_message(msg)


def send_whatsapp(phone, body):
    """WhatsApp Business Platform (Cloud API). Outside a 24-hour chat window Meta only allows
    approved templates, so this sends the template named in WA_TEMPLATE with the reminder text
    as its single body parameter. Template wording must be approved in Meta Business Manager first."""
    url = f"https://graph.facebook.com/v21.0/{os.environ['WA_PHONE_ID']}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "to": phone,
        "type": "template",
        "template": {
            "name": os.environ.get("WA_TEMPLATE", "faculty_reminder"),
            "language": {"code": "en"},
            "components": [{"type": "body", "parameters": [{"type": "text", "text": body.replace("\n", " ")[:1000]}]}],
        },
    }
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"Authorization": f"Bearer {os.environ['WA_TOKEN']}",
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        r.read()
