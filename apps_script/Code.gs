/**
 * J.N.N Faculty Outreach Tracker - Google Sheet web app (version 2: Google sign-in).
 *
 * Paste into Extensions > Apps Script of the tracker Google Sheet and deploy as a
 * web app (Execute as: Me, Who has access: Anyone). The website on GitHub Pages
 * signs people in with Google and sends their Google ID token with every request;
 * this script checks the token with Google before answering.
 *
 * Sheet tabs (row 1 = headers):
 *   faculty    code, name, dept, email, phone, linkedin, hod_email, institution
 *   users      email, name, role (admin | principal | hod), institution, depts
 *   creatives  creative_id, date, title, asset_url, linkedin_post_url
 *   proofs     timestamp, code, creative_id, type, value, status
 *   clicks     timestamp, code, creative_id, visitor
 *   leave      code, date, reason
 *   status     date, slot, code, creative_id, result, missing, clicks
 *   actions    timestamp, date, by_role, by_name, dept, target, action, note
 *   outbox     run_at, date, slot, mode, to, via, subject, body
 *
 * Who sees what:
 *   admin      everything; adds creatives, confirms proofs, manages people (vc@ and research@ by default)
 *   principal  all faculty and HoDs of their institution, HoD actions there, their own actions
 *   hod        faculty of their own department(s), their own actions
 *   faculty    their own tasks, share link and proofs
 *
 * Script properties:
 *   API_TOKEN         long random string; also GitHub secret SHEET_API_TOKEN (used by the daily checker)
 *   GOOGLE_CLIENT_ID  OAuth web client ID of the website (Google Cloud > APIs & Services > Credentials)
 *   ALLOWED_DOMAINS   e.g. jnn.edu.in,jnncollege.edu.in  (only these Google accounts may sign in)
 *   ADMIN_EMAILS      e.g. vc@jnn.edu.in,research@jnn.edu.in
 *   PROOF_FOLDER_ID   optional Drive folder for Status screenshots (created automatically if empty)
 *   SITE_URL          e.g. https://research274.github.io/jnn-outreach-tracker/
 */
const props = PropertiesService.getScriptProperties();
const TZ = 'Asia/Kolkata';
// Public identifiers, not secrets. A script property with the same name overrides them.
const CLIENT_ID = '543863986880-q787s4e572ppjlk75qqgq2140uhp54aj.apps.googleusercontent.com';
const SITE = 'https://research274.github.io/jnn-outreach-tracker/';
const INSTITUTIONS = {
  JNNIE: 'J.N.N Institute of Engineering',
  JNNCAS: 'J.N.N College of Arts and Science',
  KJNEC: 'K.J.N Educational College'
};
const ROLE_LABEL = { admin: 'Administrator', principal: 'Principal', hod: 'HoD', faculty: 'Faculty' };

/* ------------------------------------------------------------------ entry points */

function doGet(e) {
  const p = e.parameter || {};
  try {
    if (p.action === 'click') return recordClick_(p);
    if (p.action === 'read') { auth_(p.token); return json_({ rows: readTab_(p.tab) }); }
    if (p.action === 'config') return json_({ clientId: props.getProperty('GOOGLE_CLIENT_ID') || CLIENT_ID, institutions: INSTITUTIONS });
    return json_({ error: 'unknown action' });
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.action === 'append') { auth_(body.token); appendRows_(body.tab, body.rows || []); return json_({ ok: true }); }
    const me = signedIn_(body.idToken);
    const op = Object.prototype.hasOwnProperty.call(OPS, body.op) ? OPS[body.op] : null;
    if (!op) throw new Error('unknown request');
    return json_(op(me, body));
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

/* ------------------------------------------------------------------ sign-in */

function auth_(token) {
  if (!token || token !== props.getProperty('API_TOKEN')) throw new Error('not authorised');
}

/** Checks the Google ID token and works out who the person is and what they may do. */
function signedIn_(idToken) {
  if (!idToken) throw new Error('please sign in');
  const cache = CacheService.getScriptCache();
  const key = 'tok_' + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken));
  let info = cache.get(key);
  if (info) info = JSON.parse(info);
  else {
    const r = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('sign-in expired, please sign in again');
    info = JSON.parse(r.getContentText());
    const clientId = props.getProperty('GOOGLE_CLIENT_ID') || CLIENT_ID;
    if (!clientId || info.aud !== clientId) throw new Error('sign-in not accepted');
    if (String(info.email_verified) !== 'true') throw new Error('Google account email not verified');
    const left = Number(info.exp) - Math.floor(Date.now() / 1000);
    if (left < 30) throw new Error('sign-in expired, please sign in again');
    cache.put(key, JSON.stringify({ email: info.email, name: info.name || '', picture: info.picture || '' }), Math.min(left - 10, 3000));
  }
  const email = String(info.email).toLowerCase();
  const domain = email.split('@')[1];
  const allowed = list_(props.getProperty('ALLOWED_DOMAINS') || 'jnn.edu.in');
  if (allowed.indexOf(domain) < 0) throw new Error('Please sign in with your college Google account (' + allowed.join(' or ') + ').');
  return whoIs_(email, info.name, info.picture);
}

function whoIs_(email, gname, picture) {
  const roles = [];
  const admins = list_(props.getProperty('ADMIN_EMAILS') || 'vc@jnn.edu.in,research@jnn.edu.in');
  let name = gname || email;
  if (admins.indexOf(email) >= 0) roles.push({ role: 'admin', institution: 'ALL', depts: ['ALL'] });
  readTab_('users').forEach(u => {
    if (String(u.email).toLowerCase() !== email) return;
    const role = String(u.role).trim().toLowerCase();
    if (!ROLE_LABEL[role] || role === 'faculty') return;
    if (u.name) name = u.name;
    roles.push({ role: role, institution: String(u.institution || '').trim(), depts: list_(u.depts, true) });
  });
  const fac = readTab_('faculty').find(f => String(f.email).toLowerCase() === email);
  if (fac) { roles.push({ role: 'faculty', institution: fac.institution || '', depts: [fac.dept], code: fac.code }); name = fac.name || name; }
  if (!roles.length) throw new Error('Your account (' + email + ') is not registered yet. Please ask the PR desk to add you.');
  return { email: email, name: name, picture: picture || '', roles: roles };
}

/** The role a request acts as: the one asked for, if the person has it. */
function roleOf_(me, wanted) {
  const r = me.roles.find(x => x.role === wanted) || me.roles[0];
  return r;
}

function canSeeFaculty_(r, f) {
  if (r.role === 'admin') return true;
  if (r.role === 'principal') return (f.institution || '') === r.institution;
  if (r.role === 'hod') return r.depts.indexOf(f.dept) >= 0 && (!r.institution || !f.institution || f.institution === r.institution);
  return false;
}

/* ------------------------------------------------------------------ requests */

const OPS = {
  me: (me) => ({ me: me, institutions: INSTITUTIONS }),

  /** Faculty home: recent creatives with this person's progress, share link and proof form. */
  faculty_home: (me) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    const since = Utilities.formatDate(new Date(Date.now() - 13 * 864e5), TZ, 'yyyy-MM-dd');
    const creatives = readTab_('creatives').filter(c => c.date >= since && c.date <= today).sort((a, b) => (a.date < b.date ? 1 : -1));
    const proofs = readTab_('proofs').filter(p => p.code === r.code);
    const clicks = readTab_('clicks').filter(c => c.code === r.code);
    const site = props.getProperty('SITE_URL') || SITE;
    return {
      code: r.code,
      creatives: creatives.map(c => {
        const mine = proofs.filter(p => p.creative_id === c.creative_id);
        const last = t => { const x = mine.filter(p => p.type === t).pop(); return x ? x.status : ''; };
        return {
          id: c.creative_id, date: c.date, title: c.title, asset: c.asset_url, linkedin_post: c.linkedin_post_url,
          share_link: site + 'r/?c=' + encodeURIComponent(c.creative_id) + '&f=' + encodeURIComponent(r.code),
          clicks: clicks.filter(k => k.creative_id === c.creative_id).length,
          linkedin: last('linkedin'), wa_status: last('wa_status')
        };
      })
    };
  },

  /** Faculty sends LinkedIn link and/or WhatsApp Status screenshot for one creative. */
  submit_proof: (me, b) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    const cid = String(b.creative_id || '');
    if (!readTab_('creatives').some(c => c.creative_id === cid)) throw new Error('unknown creative');
    const ts = now_();
    const rows = [];
    if (b.linkedin_url) {
      const url = String(b.linkedin_url).trim();
      const valid = /^https:\/\/(www\.)?linkedin\.com\/(feed\/update|posts|in\/[^/]+\/recent-activity)\//.test(url) || /^https:\/\/(www\.)?linkedin\.com\/feed\/update\//.test(url);
      const reused = readTab_('proofs').some(p => p.value === url);
      rows.push({ timestamp: ts, code: r.code, creative_id: cid, type: 'linkedin', value: url, status: valid && !reused ? 'submitted' : 'rejected' });
    }
    if (b.screenshot && b.screenshot.data) {
      const s = b.screenshot;
      if (!/^image\/(png|jpe?g|webp)$/.test(s.mime || '')) throw new Error('screenshot must be an image');
      const bytes = Utilities.base64Decode(s.data);
      if (bytes.length > 6 * 1024 * 1024) throw new Error('screenshot too large (max 6 MB)');
      const file = proofFolder_().createFile(Utilities.newBlob(bytes, s.mime, r.code + '_' + cid + '_' + ts.slice(0, 16).replace(/[:T]/g, '-') + '.' + s.mime.split('/')[1]));
      rows.push({ timestamp: ts, code: r.code, creative_id: cid, type: 'wa_status', value: file.getUrl(), status: 'submitted' });
    }
    if (!rows.length) throw new Error('add your LinkedIn link or a Status screenshot');
    appendRows_('proofs', rows);
    return { ok: true, statuses: rows.map(x => ({ type: x.type, status: x.status })) };
  },

  /** Dashboard for admin, principal or HoD: latest check, faculty, LinkedIn links, actions. */
  dashboard: (me, b) => {
    const r = roleOf_(me, b.as);
    if (r.role === 'faculty') throw new Error('not allowed');
    const fac = readTab_('faculty').filter(f => canSeeFaculty_(r, f));
    const byCode = {}; fac.forEach(f => byCode[f.code] = f);
    const rows = readTab_('status');
    const dates = [...new Set(rows.map(x => x.date))].sort();
    const date = b.date && dates.indexOf(b.date) >= 0 ? b.date : dates[dates.length - 1];
    const order = { '5pm': 1, '8pm': 2, 'morning': 3 };
    const forDay = rows.filter(x => x.date === date);
    const slot = forDay.reduce((a, x) => (order[x.slot] > (order[a] || 0) ? x.slot : a), '');
    const latest = forDay.filter(x => x.slot === slot && byCode[x.code]);
    // completion trend for the last 14 checked days, in this person's scope
    const trend = dates.slice(-14).map(d => {
      const day = rows.filter(x => x.date === d && byCode[x.code]);
      const s = day.reduce((a, x) => (order[x.slot] > (order[a] || 0) ? x.slot : a), '');
      const last = day.filter(x => x.slot === s && x.result !== 'exempt');
      return { date: d, pct: last.length ? Math.round(100 * last.filter(x => x.result === 'complete').length / last.length) : null };
    });
    const actions = readTab_('actions').filter(a => canSeeAction_(r, me, a)).sort((x, y) => (x.timestamp < y.timestamp ? 1 : -1)).slice(0, 300);
    const out = {
      as: r.role, scope: { institution: r.institution, depts: r.depts }, date: date || '', slot: slot, dates: dates.slice(-30), trend: trend,
      faculty: fac.map(f => ({ code: f.code, name: f.name, dept: f.dept, institution: f.institution, linkedin: f.linkedin, email: f.email })),
      rows: latest.map(x => ({ code: x.code, result: x.result, missing: x.missing, clicks: Number(x.clicks) })),
      actions: actions
    };
    if (r.role === 'admin') {
      out.pending = readTab_('proofs').map(p => Object.assign({ row: p._row }, p)).filter(p => p.status === 'submitted').slice(-200);
      out.creatives = readTab_('creatives').sort((x, y) => (x.date < y.date ? 1 : -1)).slice(0, 30);
      out.users = readTab_('users').map(u => ({ email: u.email, name: u.name, role: u.role, institution: u.institution, depts: u.depts }));
    }
    if (r.role === 'principal') {
      out.hods = readTab_('users').filter(u => String(u.role).toLowerCase() === 'hod' && String(u.institution).trim() === r.institution)
        .map(u => ({ name: u.name, email: u.email, depts: u.depts }));
    }
    return out;
  },

  /** HoD / Principal / admin records a follow-up action. */
  log_action: (me, b) => {
    const r = roleOf_(me, b.as);
    if (r.role === 'faculty') throw new Error('not allowed');
    const dept = String(b.dept || '').trim();
    if (r.role === 'hod' && r.depts.indexOf(dept) < 0) throw new Error('not allowed for this department');
    const act = String(b.act || '').trim().slice(0, 80);
    if (!act) throw new Error('choose an action');
    appendRows_('actions', [{
      timestamp: now_(), date: String(b.date || now_().slice(0, 10)).slice(0, 10), by_role: r.role, by_name: me.name + ' <' + me.email + '>',
      dept: dept, target: String(b.target || '').slice(0, 80), action: act, note: String(b.note || '').slice(0, 500),
      institution: r.role === 'admin' ? String(b.institution || '') : r.institution
    }]);
    return { ok: true };
  },

  /** Admin confirms or rejects a submitted proof. */
  verify_proof: (me, b) => {
    requireAdmin_(me);
    const sh = sheet_('proofs');
    const row = Number(b.row);
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    if (!(row >= 2 && row <= sh.getLastRow())) throw new Error('proof not found');
    const status = String(b.status);
    if (['verified', 'accepted', 'rejected'].indexOf(status) < 0) throw new Error('bad status');
    if (sh.getRange(row, head.indexOf('status') + 1).getDisplayValue() !== 'submitted') throw new Error('already checked by someone else, please refresh');
    sh.getRange(row, head.indexOf('status') + 1).setValue(status);
    return { ok: true };
  },

  /** Admin adds the day's creative. */
  add_creative: (me, b) => {
    requireAdmin_(me);
    const id = String(b.id || '').trim();
    if (!/^[a-z0-9_-]{2,20}$/i.test(id)) throw new Error('creative ID: 2-20 letters, digits, - or _');
    if (readTab_('creatives').some(c => c.creative_id === id)) throw new Error('that creative ID is already used');
    const date = String(b.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date must be YYYY-MM-DD');
    appendRows_('creatives', [{ creative_id: id, date: date, title: String(b.title || '').slice(0, 120), asset_url: String(b.asset || ''), linkedin_post_url: String(b.linkedin || '') }]);
    return { ok: true };
  },

  /** Admin adds or updates a principal / HoD / admin account. */
  save_user: (me, b) => {
    requireAdmin_(me);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('enter a valid email');
    const role = String(b.role || '').toLowerCase();
    if (['admin', 'principal', 'hod'].indexOf(role) < 0) throw new Error('role must be admin, principal or hod');
    const rec = { email: email, name: String(b.name || ''), role: role, institution: String(b.institution || ''), depts: String(b.depts || '') };
    const sh = sheet_('users');
    const rows = readTab_('users');
    const old = rows.find(u => String(u.email).toLowerCase() === email && String(u.role).toLowerCase() === role);
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    if (old) sh.getRange(old._row, 1, 1, head.length).setValues([head.map(h => rec[h] === undefined ? '' : safe_(rec[h]))]);
    else appendRows_('users', [rec]);
    return { ok: true };
  }
};

function requireAdmin_(me) { if (!me.roles.some(r => r.role === 'admin')) throw new Error('administrators only'); }

/** HoD: own actions. Principal: own + HoD actions in their institution. Admin: all. */
function canSeeAction_(r, me, a) {
  if (r.role === 'admin') return true;
  const mine = String(a.by_name).indexOf('<' + me.email + '>') >= 0 && a.by_role === r.role;
  if (r.role === 'hod') return mine;
  if (r.role === 'principal') return mine || (a.by_role === 'hod' && (a.institution || '') === r.institution);
  return false;
}

/* ------------------------------------------------------------------ share-link clicks */

function recordClick_(p) {
  const code = String(p.f || '').toUpperCase();
  const creative = String(p.cr || '');
  if (!/^[A-Z]{2,6}\d{2,5}$/.test(code) || !/^[a-z0-9_-]{1,20}$/i.test(creative)) return json_({ ok: false });
  if (!readTab_('faculty').some(r => r.code === code)) return json_({ ok: false });
  appendRows_('clicks', [{ timestamp: now_(), code: code, creative_id: creative, visitor: String(p.v || '').slice(0, 40) }]);
  const cr = readTab_('creatives').find(r => r.creative_id === creative);
  return json_({ ok: true, target: cr ? cr.asset_url : null });
}

/* ------------------------------------------------------------------ Google Form (kept for faculty who prefer it) */

function onProofSubmit(e) {
  const v = e.namedValues;
  const pick = k => (v[k] && v[k][0]) || '';
  const code = pick('Faculty code').toUpperCase().trim();
  const creative = pick('Creative ID').trim();
  const rows = [];
  if (pick('LinkedIn post or comment link')) {
    const url = pick('LinkedIn post or comment link').trim();
    const valid = /^https:\/\/(www\.)?linkedin\.com\/(feed\/update|posts)\//.test(url);
    const reused = readTab_('proofs').some(r => r.value === url);
    rows.push({ timestamp: now_(), code, creative_id: creative, type: 'linkedin', value: url, status: valid && !reused ? 'submitted' : 'rejected' });
  }
  if (pick('WhatsApp Status screenshot')) {
    rows.push({ timestamp: now_(), code, creative_id: creative, type: 'wa_status', value: pick('WhatsApp Status screenshot'), status: 'submitted' });
  }
  appendRows_('proofs', rows);
}

/* ------------------------------------------------------------------ helpers */

function proofFolder_() {
  const id = props.getProperty('PROOF_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  const f = DriveApp.createFolder('JNN Outreach Tracker - Status screenshots');
  props.setProperty('PROOF_FOLDER_ID', f.getId());
  return f;
}

function sheet_(tab) {
  const sh = SpreadsheetApp.getActive().getSheetByName(tab);
  if (!sh) throw new Error('missing tab: ' + tab);
  return sh;
}

function readTab_(tab) {
  const values = sheet_(tab).getDataRange().getDisplayValues();
  const head = values.shift() || [];
  return values.map((r, n) => {
    const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i]; });
    Object.defineProperty(o, '_row', { value: n + 2, enumerable: false });  // real row in the sheet
    return r.join('') === '' ? null : o;
  }).filter(Boolean);
}

function appendRows_(tab, rows) {
  if (!rows.length) return;
  const sh = sheet_(tab);
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const data = rows.map(o => head.map(h => (o[h] === undefined ? '' : safe_(o[h]))));
  if (sh.getMaxRows() - sh.getLastRow() < data.length) sh.insertRowsAfter(sh.getMaxRows(), data.length + 500);
  sh.getRange(sh.getLastRow() + 1, 1, data.length, head.length).setValues(data);
}

/** Text typed by people must never run as a sheet formula. */
function safe_(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }
function list_(s, keepCase) { return String(s || '').split(',').map(x => keepCase ? x.trim() : x.trim().toLowerCase()).filter(Boolean); }
function hex_(bytes) { return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join(''); }
function now_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss'+05:30'"); }
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

/** Run once from the editor (select setup, click Run) to grant Drive access for screenshots. */
function setup() { proofFolder_(); readTab_('users'); UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true }); }
