/**
 * J.N.N Faculty Outreach Tracker - Google Sheet web app.
 *
 * Paste into Extensions > Apps Script of the tracker Google Sheet, then
 * Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 *
 * Sheet tabs (row 1 = headers, same columns as the CSV files in data/):
 *   faculty, creatives, proofs, clicks, leave, status, outbox
 *   users    name, role (hod | principal | vc), depts (e.g. "MBA" or "MBA,CSE" or "ALL"), email, passcode_hash
 *   actions  timestamp, date, by_role, by_name, dept, target, action, note
 *
 * Who sees what on the dashboard (each person has their own passcode):
 *   hod        faculty of their own department(s) + their own actions
 *   principal  faculty of their departments + actions of those HoDs + their own actions
 *   vc         everything, including all Principals' actions
 * Passcodes are stored only as SHA-256 hashes. Set one with the sheet menu
 * "Outreach tracker > Set passcode for the selected user row".
 *
 * Script properties (Project Settings > Script properties):
 *   API_TOKEN       long random string; also saved as GitHub secret SHEET_API_TOKEN
 *   DASHBOARD_KEY   optional master passcode (acts as Vice Chairman); delete it once users have passcodes
 *
 * Endpoints
 *   GET  ?action=click&cr=h26&f=FAC023&v=<visitor>  (not "c": Google reserves it)   public, called by docs/r/ redirect page
 *   GET  ?action=read&tab=faculty&token=...         checker (GitHub Actions)
 *   GET  ?action=dashboard&key=...&date=YYYY-MM-DD  dashboard page
 *   POST {action:"append", tab, token, rows:[{...}]} checker writes the status tab
 *   POST {action:"log", key, dept, target, act, note}  HoD / Principal / VC records a follow-up action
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
    if (body.action === 'log') return logAction_(body);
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

const ROLE_LABEL = { hod: 'HoD', principal: 'Principal', vc: 'Vice Chairman' };

function hash_(passcode) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    'jnn-outreach:' + String(passcode).trim(), Utilities.Charset.UTF_8);
  return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/** Finds the person a passcode belongs to, with the departments they may see. */
function userForKey_(key) {
  if (!key) throw new Error('wrong passcode');
  const master = props.getProperty('DASHBOARD_KEY');
  if (master && key === master) return { name: 'Administrator', role: 'vc', all: true, depts: [] };
  const h = hash_(key);
  const u = readTab_('users').find(r => r.passcode_hash && r.passcode_hash === h);
  if (!u) throw new Error('wrong passcode');
  const role = String(u.role).trim().toLowerCase();
  if (!ROLE_LABEL[role]) throw new Error('unknown role for ' + u.name);
  const depts = String(u.depts || '').split(',').map(d => d.trim()).filter(Boolean);
  return { name: u.name, role: role, all: role === 'vc' || depts.indexOf('ALL') >= 0, depts: depts };
}

function inScope_(user, dept) { return user.all || user.depts.indexOf(dept) >= 0; }

/** Which recorded actions a person may see. */
function canSeeAction_(user, a) {
  if (user.role === 'vc') return true;
  const mine = a.by_name === user.name && a.by_role === user.role;
  if (user.role === 'hod') return mine;
  if (user.role === 'principal') return mine || (a.by_role === 'hod' && inScope_(user, a.dept));
  return false;
}

function dashboard_(p) {
  const user = userForKey_(p.key);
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
  const visible = latest
    .map(r => ({ code: r.code, name: (fac[r.code] || {}).name, dept: (fac[r.code] || {}).dept,
      creative: r.creative_id, result: r.result, missing: r.missing, clicks: Number(r.clicks) }))
    .filter(r => inScope_(user, r.dept));
  const actions = readTab_('actions').filter(a => canSeeAction_(user, a))
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1)).slice(0, 200);
  return json_({
    user: { name: user.name, role: user.role, label: ROLE_LABEL[user.role], depts: user.all ? ['ALL'] : user.depts },
    date: date, slot: slot, dates: dates.slice(-30), rows: visible, actions: actions
  });
}

function logAction_(b) {
  const user = userForKey_(b.key);
  const dept = String(b.dept || '').trim();
  if (!dept || !inScope_(user, dept)) throw new Error('not allowed for this department');
  const act = String(b.act || '').trim().slice(0, 80);
  if (!act) throw new Error('choose an action');
  const now = new Date();
  appendRows_('actions', [{
    timestamp: Utilities.formatDate(now, 'Asia/Kolkata', "yyyy-MM-dd'T'HH:mm:ss'+05:30'"),
    date: String(b.date || Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd')).slice(0, 10),
    by_role: user.role, by_name: user.name, dept: dept,
    target: String(b.target || '').slice(0, 60), action: act, note: String(b.note || '').slice(0, 500)
  }]);
  return json_({ ok: true });
}

/** Sheet menu for the PR desk: set a person's passcode without storing it in plain text. */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Outreach tracker')
    .addItem('Set passcode for the selected user row', 'setPasscode')
    .addToUi();
}

function setPasscode() {
  const ui = SpreadsheetApp.getUi();
  const sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== 'users') { ui.alert('Open the users tab and click a cell in the person\'s row first.'); return; }
  const row = sh.getActiveCell().getRow();
  if (row < 2) { ui.alert('Click a cell in the person\'s row (not the header).'); return; }
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const name = sh.getRange(row, head.indexOf('name') + 1).getValue();
  const r = ui.prompt('Passcode for ' + name, 'At least 8 characters. Tell it to ' + name + ' privately.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  const code = r.getResponseText().trim();
  if (code.length < 8) { ui.alert('Too short: use at least 8 characters.'); return; }
  sh.getRange(row, head.indexOf('passcode_hash') + 1).setValue(hash_(code));
  ui.alert('Passcode set for ' + name + '.');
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
