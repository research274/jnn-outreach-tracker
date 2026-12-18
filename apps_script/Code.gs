/**
 * J.N.N Faculty Outreach Tracker - Google Sheet web app.
 *
 * Paste into Extensions > Apps Script of the tracker Google Sheet, then
 * Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 *
 * Sheet tabs (row 1 = headers, same columns as the CSV files in data/):
 *   faculty, creatives, proofs, clicks, leave, status
 *
 * Script properties (Project Settings > Script properties):
 *   API_TOKEN       long random string; also saved as GitHub secret SHEET_API_TOKEN
 *   DASHBOARD_KEY   passcode that HoDs/Principals/VC type into the dashboard
 *
 * Endpoints
 *   GET  ?action=click&cr=h26&f=FAC023&v=<visitor>  (not "c": Google reserves it)   public, called by docs/r/ redirect page
 *   GET  ?action=read&tab=faculty&token=...         checker (GitHub Actions)
 *   GET  ?action=dashboard&key=...&date=YYYY-MM-DD  dashboard page
 *   POST {action:"append", tab, token, rows:[{...}]} checker writes the status tab
 */
const props = PropertiesService.getScriptProperties();

function doGet(e) {
  const p = e.parameter || {};
  try {
    if (p.action === 'click') return recordClick_(p);
    if (p.action === 'read') { auth_(p.token); return json_({ rows: readTab_(p.tab) }); }
    if (p.action === 'dashboard') return dashboard_(p);
    return json_({ error: 'unknown action' });
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    auth_(body.token);
    if (body.action !== 'append') return json_({ error: 'unknown action' });
    appendRows_(body.tab, body.rows || []);
    return json_({ ok: true, added: (body.rows || []).length });
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function auth_(token) {
  if (!token || token !== props.getProperty('API_TOKEN')) throw new Error('not authorised');
}

function recordClick_(p) {
  const code = String(p.f || '').toUpperCase();
  const creative = String(p.cr || '');
  // Only accept codes and creatives that exist, so random hits do not pollute the counts
  if (!/^[A-Z]{2,5}\d{2,5}$/.test(code) || !/^[a-z0-9_-]{1,20}$/i.test(creative)) return json_({ ok: false });
  const known = readTab_('faculty').some(r => r.code === code);
  if (!known) return json_({ ok: false });
  const ts = Utilities.formatDate(new Date(), 'Asia/Kolkata', "yyyy-MM-dd'T'HH:mm:ss'+05:30'");
  appendRows_('clicks', [{ timestamp: ts, code: code, creative_id: creative, visitor: String(p.v || '').slice(0, 40) }]);
  const cr = readTab_('creatives').find(r => r.creative_id === creative);
  return json_({ ok: true, target: cr ? cr.asset_url : null });
}

function dashboard_(p) {
  if (!p.key || p.key !== props.getProperty('DASHBOARD_KEY')) throw new Error('wrong passcode');
  const rows = readTab_('status');
  const dates = [...new Set(rows.map(r => r.date))].sort();
  const date = p.date || dates[dates.length - 1];
  // latest slot for that date
  const forDay = rows.filter(r => r.date === date);
  const order = { '5pm': 1, '8pm': 2, 'morning': 3 };
  const slot = forDay.reduce((a, r) => (order[r.slot] > (order[a] || 0) ? r.slot : a), '');
  const latest = forDay.filter(r => r.slot === slot);
  const fac = {};
  readTab_('faculty').forEach(f => fac[f.code] = { name: f.name, dept: f.dept });
  return json_({
    date: date, slot: slot, dates: dates.slice(-30),
    rows: latest.map(r => ({ code: r.code, name: (fac[r.code] || {}).name, dept: (fac[r.code] || {}).dept,
      creative: r.creative_id, result: r.result, missing: r.missing, clicks: Number(r.clicks) }))
  });
}

function sheet_(tab) {
  const sh = SpreadsheetApp.getActive().getSheetByName(tab);
  if (!sh) throw new Error('missing tab: ' + tab);
  return sh;
}

function readTab_(tab) {
  const values = sheet_(tab).getDataRange().getDisplayValues();
  const head = values.shift() || [];
  return values.filter(r => r.join('') !== '').map(r => {
    const o = {}; head.forEach((h, i) => o[h] = r[i]); return o;
  });
}

function appendRows_(tab, rows) {
  if (!rows.length) return;
  const sh = sheet_(tab);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const data = rows.map(o => head.map(h => (o[h] === undefined ? '' : o[h])));
  // Grow the tab when it is nearly full; new rows copy the plain-text format of the last row
  const free = sh.getMaxRows() - sh.getLastRow();
  if (free < data.length) sh.insertRowsAfter(sh.getMaxRows(), data.length + 500);
  sh.getRange(sh.getLastRow() + 1, 1, data.length, head.length).setValues(data);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * Proof form handler. Link the Google Form (code, creative id, type, LinkedIn URL,
 * screenshot upload) to this sheet, then add an installable trigger:
 * Triggers > Add trigger > onProofSubmit > From spreadsheet > On form submit.
 * It copies each answer into the proofs tab with status "submitted"; the PR desk
 * changes it to verified / accepted / rejected after checking.
 */
function onProofSubmit(e) {
  const v = e.namedValues;
  const pick = k => (v[k] && v[k][0]) || '';
  const ts = Utilities.formatDate(new Date(), 'Asia/Kolkata', "yyyy-MM-dd'T'HH:mm:ss'+05:30'");
  const code = pick('Faculty code').toUpperCase().trim();
  const creative = pick('Creative ID').trim();
  const rows = [];
  if (pick('LinkedIn post or comment link')) {
    const url = pick('LinkedIn post or comment link').trim();
    const valid = /^https:\/\/(www\.)?linkedin\.com\/(feed\/update|posts)\//.test(url);
    const reused = readTab_('proofs').some(r => r.value === url);
    rows.push({ timestamp: ts, code, creative_id: creative, type: 'linkedin', value: url,
      status: valid && !reused ? 'submitted' : 'rejected' });
  }
  if (pick('WhatsApp Status screenshot')) {
    rows.push({ timestamp: ts, code, creative_id: creative, type: 'wa_status',
      value: pick('WhatsApp Status screenshot'), status: 'submitted' });
  }
  appendRows_('proofs', rows);
}
