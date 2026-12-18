"""Data access for the tracker.

Two backends share one interface:
  * CsvStore    - reads the CSV files in data/ (used for local testing and the pilot)
  * SheetStore  - reads the Google Sheet through the Apps Script web app in apps_script/Code.gs

Tables: faculty, creatives, proofs, clicks, leave. Each table is a list of dicts.
"""
import csv
import json
import os
import urllib.parse
import urllib.request
from pathlib import Path

TABLES = ("faculty", "creatives", "proofs", "clicks", "leave")


class CsvStore:
    def __init__(self, folder="data"):
        self.folder = Path(folder)

    def read(self, table):
        path = self.folder / f"{table}.csv"
        if not path.exists():
            return []
        with path.open(newline="", encoding="utf-8") as f:
            return list(csv.DictReader(f))

    def append(self, table, rows):
        if not rows:
            return
        path = self.folder / f"{table}.csv"
        new = not path.exists()
        with path.open("a", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            if new:
                w.writeheader()
            w.writerows(rows)


class SheetStore:
    """Talks to the Apps Script web app. URL and token come from GitHub secrets."""

    def __init__(self, url=None, token=None):
        self.url = url or os.environ["SHEET_API_URL"]
        self.token = token or os.environ["SHEET_API_TOKEN"]

    def read(self, table):
        q = urllib.parse.urlencode({"action": "read", "tab": table, "token": self.token})
        with urllib.request.urlopen(f"{self.url}?{q}", timeout=60) as r:
            data = json.loads(r.read().decode())
        if "error" in data:
            raise RuntimeError(f"Sheet API error for {table}: {data['error']}")
        return data["rows"]

    def append(self, table, rows):
        if not rows:
            return
        body = json.dumps({"action": "append", "tab": table, "token": self.token, "rows": rows}).encode()
        req = urllib.request.Request(self.url, data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            r.read()


def get_store():
    """Use the Google Sheet when its secrets are set, otherwise the local CSV files."""
    if os.environ.get("SHEET_API_URL") and os.environ.get("SHEET_API_TOKEN"):
        return SheetStore()
    return CsvStore(os.environ.get("TRACKER_DATA_DIR", "data"))
