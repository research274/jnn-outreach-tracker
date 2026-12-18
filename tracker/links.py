"""Personal share links: one per faculty member per creative, e.g. https://go.jnn.ac.in/r/?c=h26&f=FAC023"""
import csv
from pathlib import Path


def personal_link(cfg, creative_id, code):
    return f"{cfg['link_base']}?c={creative_id}&f={code}"


def write_links(store, cfg, creative_id, out_dir="outbox"):
    """Writes a CSV of every faculty member's link for one creative, for the PR desk to send out."""
    faculty = store.read("faculty")
    Path(out_dir).mkdir(exist_ok=True)
    path = Path(out_dir) / f"links-{creative_id}.csv"
    with path.open("w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["code", "name", "dept", "phone", "link"])
        for fac in faculty:
            w.writerow([fac["code"], fac["name"], fac["dept"], fac.get("phone", ""),
                        personal_link(cfg, creative_id, fac["code"])])
    return path
