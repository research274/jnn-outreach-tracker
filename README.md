# J.N.N Faculty Outreach Tracker

Job order JNN/PR/TECH/2026/001, from Mr. Naveen Jayachandran, Vice Chairman.

The tracker checks every day whether each faculty member has done three things for the day's creative: a LinkedIn repost or comment, a WhatsApp share, and a WhatsApp Status. It reminds those who have not, at 5 pm and 8 pm, copies the HoD on the second reminder, and sends a summary to management at 8 am.

It never logs in to a faculty member's LinkedIn or WhatsApp account. The evidence it uses:

| Task | Evidence | Who confirms |
| --- | --- | --- |
| LinkedIn | Post or comment link submitted in the proof form | PR desk, using the reposts and comments list on the official J.N.N LinkedIn Page |
| WhatsApp share | Clicks on the faculty member's personal link (`/r/?c=<creative>&f=<code>`) | Automatic |
| WhatsApp Status | Screenshot uploaded in the proof form | PR desk, 10 % random audit |

## Layout

```
config.json              times, rules, channels, pilot departments
data/*.csv               sample data (same columns as the Google Sheet tabs)
tracker/checker.py       works out each faculty member's status for a day
tracker/notify.py        reminder text, email and WhatsApp senders
tracker/links.py         personal share links
tracker/store.py         reads CSV files locally, or the Google Sheet in production
tracker/cli.py           python -m tracker ...
apps_script/Code.gs      Google Sheet web app: click logging, data API, proof-form handler
docs/index.html          dashboard (GitHub Pages), passcode protected
docs/r/index.html        personal-link redirect page (GitHub Pages)
.github/workflows/       daily checks (scheduled) and tests (on every push)
tests/                   unit tests; the sample data reproduces the PDF example
```

## Try it locally (VS Code terminal)

Python 3.10 or later; no extra packages.

```bash
python -m unittest discover -s tests -v
python -m tracker check --slot 5pm --date 2026-12-17      # reminders written to outbox/, nothing sent
python -m tracker check --slot 8pm --date 2026-12-17      # final reminders + HoD notes
python -m tracker check --slot morning --date 2026-12-17  # management summary
python -m tracker links --creative h26                    # outbox/links-h26.csv for the PR desk
```

To see the dashboard with sample data: `cd docs && python -m http.server`, then open `http://localhost:8000/?demo=1`.

Without `--send`, every command is a dry run.

## Going live

1. **Google Sheet.** Create a sheet with tabs `faculty`, `creatives`, `proofs`, `clicks`, `leave`, `status`, each with the headers from the matching CSV in `data/` (`status`: `date,slot,code,creative_id,result,missing,clicks`). Paste the real faculty list into `faculty`.
2. **Apps Script.** In the sheet: Extensions > Apps Script, paste `apps_script/Code.gs`. Under Project Settings > Script properties, add `API_TOKEN` (a long random string) and `DASHBOARD_KEY` (the passcode for HoDs). Deploy as a web app (execute as you, access: anyone) and copy the URL.
3. **Proof form.** A Google Form with the questions *Faculty code*, *Creative ID*, *LinkedIn post or comment link*, *WhatsApp Status screenshot* (file upload). Link it to the sheet and add the `onProofSubmit` trigger (From spreadsheet > On form submit). Put the form link in `config.json` as `proof_form_url`.
4. **Web pages.** Replace `REPLACE_WITH_DEPLOYMENT_ID` in `docs/index.html` and `docs/r/index.html` with the Apps Script URL. In the GitHub repository, Settings > Pages > deploy from branch, folder `/docs`. To use `go.jnn.ac.in`, add a CNAME record at the college's DNS and set it as the custom domain in Pages.
5. **Secrets.** Settings > Secrets and variables > Actions:
   `SHEET_API_URL`, `SHEET_API_TOKEN`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` (an app password for the college mail account).
   For WhatsApp later: `WA_TOKEN`, `WA_PHONE_ID`, `WA_TEMPLATE`, then set `"whatsapp": true` in `config.json`.
6. **First run.** Actions > Daily outreach check > Run workflow, slot `5pm`, send `false`. Download the outbox artifact and read the messages. When they look right, the scheduled runs send for real.

## Daily work for the PR desk

- Morning: add the creative to the `creatives` tab, run `python -m tracker links --creative <id>` (or a sheet formula) and send each faculty member their link with the creative.
- During the day: in the `proofs` tab, change `submitted` to `verified` (LinkedIn), `accepted` (Status) or `rejected`. About 20 minutes for 150 faculty.
- Leave and on-duty days go in the `leave` tab.

## Privacy

- The repository can be public, so it contains no real names or numbers: real data lives only in the Google Sheet.
- The dashboard page is public but shows nothing without the passcode; the data comes from the Sheet.
- Run logs with names are kept as private 30-day workflow artifacts, never committed.
- Clicks store a random visitor ID, not the identity of whoever clicked.
- Faculty should be told in a circular what is collected and why before rollout.

## Known limits

- A faculty member can click their own link. Raise `min_clicks_for_share` to 2 or 3 if this becomes a problem.
- WhatsApp Status proof is a screenshot, so it depends on the PR desk audit.
- WhatsApp reminders use Meta's WhatsApp Business Platform: a verified business number, an approved template, and per-message charges from Meta.
- GitHub can start scheduled jobs a few minutes late at busy times; the jobs are set for 4:55 pm, 7:55 pm and 7:55 am IST to allow for this.
