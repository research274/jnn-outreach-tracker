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
 *   creatives  creative_id, date, title, asset_url, linkedin_post_url, institution, platform, added, about  (one row = one task)
 *   proofs     timestamp, code, creative_id, type, value, status
 *   clicks     timestamp, code, creative_id, visitor
 *   shares     timestamp, code, creative_id  (the person confirmed sending the link on WhatsApp)
 *   media      timestamp, media_id, creative_id, kind (photo | video | strip), part, parts, file_id, name, mime, size, words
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
 *   ALLOWED_DOMAINS   default jnn.edu.in,jnncollege.edu.in,kjnec.in  (only these Google accounts may sign in)
 *   EMAILS_ON         yes / no: task emails and reminders to faculty (Emails tab)
 *   REPORTS_ON        yes / no: evening result to Principals and administrators (Emails tab). HoDs get the 5 pm report whenever EMAILS_ON is yes
 *   IG_TOKEN_JNNIE, IG_TOKEN_JNNCAS   optional: official Instagram access tokens; new Instagram posts then become tasks by themselves
 *   ADMIN_EMAILS      e.g. vc@jnn.edu.in,research@jnn.edu.in
 *   PROOF_FOLDER_ID   optional Drive folder for Status screenshots (created automatically if empty)
 *   SITE_URL          e.g. https://research274.github.io/jnn-outreach-tracker/
 */
const props = PropertiesService.getScriptProperties();
const TZ = 'Asia/Kolkata';
// Public identifiers, not secrets. A script property with the same name overrides them.
const CLIENT_ID = '543863986880-q787s4e572ppjlk75qqgq2140uhp54aj.apps.googleusercontent.com';
const SITE = 'https://research274.github.io/jnn-outreach-tracker/';
const DOMAINS = 'jnn.edu.in,jnncollege.edu.in,kjnec.in';
/** Official college pages (from the two college websites). Arts and Science LinkedIn: add the link here once known, or in the PAGES_JNNCAS_LINKEDIN property. */
const PAGES = [
  { institution: 'JNNIE', instagram: 'https://www.instagram.com/jnninstitute/', linkedin: 'https://www.linkedin.com/school/jnninstitute/', x: 'https://x.com/jnninstitute', youtube: 'UCbzxebRE40qBNxoy9Z7e97Q' },
  { institution: 'JNNCAS', instagram: 'https://www.instagram.com/jnncollege/', linkedin: '', x: 'https://x.com/jnncollege', youtube: 'UCg3Rt7HFXITERPCKBhEDeyA' }
];
const DEADLINE = '19:30';            // proofs and clicks after this do not count for the day's result
const TASK_LABEL = { linkedin: 'LinkedIn repost or comment', wa_share: 'WhatsApp share', wa_status: 'WhatsApp Status' };
/** Tabs the script makes by itself when first needed. */
const NEW_TABS = {
  shares: ['timestamp', 'code', 'creative_id'],
  media: ['timestamp', 'media_id', 'creative_id', 'kind', 'part', 'parts', 'file_id', 'name', 'mime', 'size', 'words'],
  registrations: ['timestamp', 'email', 'name', 'role', 'institution', 'dept', 'phone', 'linkedin', 'status', 'decided_by'],
  posts: ['timestamp', 'date', 'institution', 'platform', 'url', 'caption', 'by'],
  li_checks: ['timestamp', 'date', 'code', 'creative_id', 'kind', 'count', 'by']
};
const INSTITUTIONS = {
  JNNIE: 'J.N.N Institute of Engineering',
  JNNCAS: 'J.N.N College of Arts and Science',
  KJNEC: 'K.J.N Educational College'
};
/** Departments offered at registration, with the letters used in faculty codes. No commas inside a name. */
const DEPTS = {
  JNNIE: { 'Artificial Intelligence and Data Science': 'ADS', 'Agricultural Engineering': 'AGR', 'Biomedical Engineering': 'BME', 'Computer Science and Engineering': 'CSE', 'CSE (Cybersecurity)': 'CYS', 'Electronics and Communication Engineering': 'ECE', 'Electronics (VLSI Design and Technology)': 'VLSI', 'Robotics and Automation': 'RA', 'MBA': 'MBA', 'Science and Humanities': 'SH' },
  JNNCAS: { 'BCom General': 'BCG', 'BCom Accounts and Finance': 'BCAF', 'BCom Professional Accounting': 'BCPA', 'BSc Computer Science': 'CS', 'BSc Computer Science with AI': 'CSAI', 'BSc Computer Science with Data Science': 'CSDS', 'BSc Psychology': 'PSY', 'BBA': 'BBA', 'BCA': 'BCA' },
  KJNEC: { 'Education': 'EDU' }
};
const ROLE_LABEL = { admin: 'Administrator', principal: 'Principal', hod: 'HoD', faculty: 'Faculty' };

/* ------------------------------------------------------------------ entry points */

function doGet(e) {
  FAST = false; STORE = null; RAW = {};
  const p = e.parameter || {};
  try {
    if (p.action === 'click') return recordClick_(p);
    if (p.action === 'read') { auth_(p.token); return json_({ rows: readTab_(p.tab) }); }
    if (p.action === 'feed') FAST = true;
    if (p.action === 'feed') return json_({ pages: pages_(), items: feed_() });   // public: only the colleges' own public posts
    if (p.action === 'config') return json_({ clientId: props.getProperty('GOOGLE_CLIENT_ID') || CLIENT_ID, institutions: INSTITUTIONS });
    return json_({ error: 'unknown action' });
  } catch (err) {
    return json_({ error: String(err.message || err) });
  }
}

function doPost(e) {
  FAST = false; STORE = null; RAW = {};
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.action === 'append') { auth_(body.token); appendRows_(body.tab, body.rows || []); return json_({ ok: true }); }
    if (/^code_/.test(body.op || '')) return json_(mailSignIn_(body));
    const id = identity_(body.idToken);
    FAST = QUICK_OPS.indexOf(body.op) >= 0;
    if (body.op === 'me' || body.op === 'open' || body.op === 'register') {
      const known = whoIs_(id, true);
      if (body.op === 'register') { if (known) throw new Error('You are already registered.'); return json_(register_(id, body)); }
      if (!known) return json_({ me: null, institutions: INSTITUTIONS, email: id.email, name: id.name, registration: lastRegistration_(id.email), depts: deptList_() });
    }
    const quick = FAST; FAST = body.op !== 'register';                 // who the person is may come from the fast memory
    const me = whoIs_(id); FAST = quick;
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
/* ------------------------------------------------------------------ old and repeated proofs */

function nice_(d) { return Utilities.formatDate(new Date(String(d).slice(0, 10) + 'T12:00:00+05:30'), TZ, 'd MMM yyyy'); }
/** How many of the 256 "look" bits differ between two pictures (0 = the same picture). */
function lookGap_(a, b) {
  if (!/^[0-9a-f]{64}$/.test(a || '') || !/^[0-9a-f]{64}$/.test(b || '')) return 256;
  let n = 0; for (let i = 0; i < 64; i++) { let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { n += x & 1; x >>= 1; } }
  return n;
}
/**
 * WhatsApp Status screenshot. Flagged at once when it is
 *  - the same file, or the same picture, this person already sent for another task (repeated)
 *  - the same file another person already sent
 *  - taken before the day of the task (old)
 * s.sha = fingerprint of the original file, s.look = fingerprint of the picture, s.taken / s.how = date read from the photo.
 */
function checkPhoto_(code, cr, s, bytes, all) {
  const hex = b => b.map(x => ('0' + (x & 255).toString(16)).slice(-2)).join('');
  const hash = /^[0-9a-f]{64}$/.test(s.sha || '') ? s.sha : hex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes));
  const look = /^[0-9a-f]{64}$/.test(s.look || '') ? s.look : '', on = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(s.taken || '') ? s.taken : '';
  const out = (bad, text) => ({ bad: bad, text: text, hash: hash, look: look, on: on });
  const before = all.filter(p => p.type === 'wa_status'), mine = before.filter(p => p.code === code), others = before.filter(p => p.code !== code);
  const titles = {}; readTab_('creatives').forEach(c => titles[c.creative_id] = c.title);
  if (mine.some(p => p.file_hash === hash && p.status === 'rejected')) return out(true, 'Not accepted before. The PR desk already rejected this photo.');
  const again = mine.find(p => p.file_hash === hash);
  if (again && again.creative_id === cr.creative_id && again.status !== 'rejected' && again.status !== 'flagged') throw new Error('You already sent this screenshot for this task.');
  if (again) return out(true, 'Repeated photo. You already sent this same photo on ' + nice_(again.timestamp) + ' for "' + (titles[again.creative_id] || again.creative_id) + '".');
  if (others.some(p => p.file_hash === hash)) return out(true, 'Repeated photo. The same photo was already sent from another account on ' + nice_(others.find(p => p.file_hash === hash).timestamp) + '.');
  const alike = mine.find(p => p.creative_id !== cr.creative_id && lookGap_(p.look, look) <= 8);
  if (alike) return out(true, 'Repeated photo. It looks the same as the photo you sent on ' + nice_(alike.timestamp) + ' for "' + (titles[alike.creative_id] || alike.creative_id) + '".');
  const from = cr.added || cr.date;
  if (on && on.slice(0, 10) < from) return out(true, 'Old photo. It is dated ' + nice_(on) + ', but this task is of ' + nice_(from) + '.');
  if (on && on.slice(0, 10) > day_(1)) return out(false, 'Please check: the photo carries a future date (' + nice_(on) + ').');
  if (!on || s.how === 'file') return out(false, 'Please check the date: the photo does not carry the date it was taken.');
  return out(false, '');
}
/** LinkedIn numbers its posts by time, so the day a post was made can be read from its link. */
function linkDay_(url) { const m = String(url).match(/(?:activity|share|ugcPost)(?::|-|%3A)(\d{18,20})/i); return m ? Utilities.formatDate(new Date(Math.floor(Number(m[1]) / 4194304)), TZ, 'yyyy-MM-dd') : ''; }
function checkLink_(code, cr, url, all) {
  const on = linkDay_(url), key = postKey_(url), out = (bad, text) => ({ bad: bad, text: text, on: on });
  if (cr.platform === 'linkedin' && key === postKey_(cr.asset_url)) return out(true, 'This is the link of the college post itself. Press Repost, choose "Repost with your thoughts", post it, then copy the link of your own repost.');
  if (cr.linkedin_post_url && key === postKey_(cr.linkedin_post_url)) return out(false, 'Please check: this is the college\'s own post, so look for the comment.');
  if (all.some(p => p.type === 'linkedin' && p.code === code && p.status === 'rejected' && postKey_(p.value) === key)) return out(true, 'Not accepted before. The PR desk already rejected this LinkedIn post.');
  const used = all.find(p => p.type === 'linkedin' && p.status !== 'rejected' && /^https:/.test(p.value) && postKey_(p.value) === key && !(p.code === code && p.creative_id === cr.creative_id && p.status === 'flagged'));
  if (used && used.code === code && used.creative_id === cr.creative_id) throw new Error('You already sent this link for this task.');
  if (used) return out(true, 'Repeated link. This LinkedIn post was already sent on ' + nice_(used.timestamp) + (used.code === code ? '.' : ' from another account.'));
  const dayBefore = Utilities.formatDate(new Date(new Date((cr.added || cr.date) + 'T12:00:00+05:30').getTime() - 864e5), TZ, 'yyyy-MM-dd');
  if (on && on < dayBefore) return out(true, 'Old post. This LinkedIn post was made on ' + nice_(on) + ', but this task is of ' + nice_(cr.added || cr.date) + '.');
  return out(false, on ? '' : 'Please check the date: the link does not show when the post was made.');
}

/* ---- sign-in with a code by email, for browsers in which Google's own window does not open ---- */
function secret_() {
  let k = props.getProperty('SESSION_KEY');
  if (!k) k = locked_(() => { let x = props.getProperty('SESSION_KEY'); if (!x) { x = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('SESSION_KEY', x); } return x; });
  return k;
}
function web64_(x) { return Utilities.base64EncodeWebSafe(x).replace(/=+$/, ''); }
function sign_(text) { return web64_(Utilities.computeHmacSha256Signature(text, secret_())); }
/** kind 's' = signed in for an hour, 'd' = this device needs no code for 30 days. */
function ticket_(kind, email, seconds) { const p = web64_(JSON.stringify({ k: kind, email: email, exp: Math.floor(Date.now() / 1000) + seconds })); return 'c.' + p + '.' + sign_(p); }
function readTicket_(kind, t) {
  const x = String(t || '').split('.');
  if (x.length !== 3 || x[0] !== 'c' || sign_(x[1]) !== x[2]) return null;
  const d = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(x[1] + '==='.slice((x[1].length + 3) % 4))).getDataAsString());
  return d.k === kind && d.exp > Date.now() / 1000 + 5 ? d : null;
}
function collegeEmail_(e) {
  const email = String(e || '').trim().toLowerCase(), allowed = list_(props.getProperty('ALLOWED_DOMAINS') || DOMAINS);
  if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]+$/.test(email) || allowed.indexOf(email.split('@')[1]) < 0) throw new Error('Please use your college email address (@' + allowed.join(', @') + ').');
  return email;
}
function mailSignIn_(b) {
  const cache = CacheService.getScriptCache();
  if (b.op === 'code_device') {
    const d = readTicket_('d', b.device);
    if (!d) throw new Error('Please sign in with a code again.');
    return { token: ticket_('s', d.email, 3600) };
  }
  const email = collegeEmail_(b.email), key = 'code_' + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, email)), hash = c => sign_('code|' + email + '|' + c);
  if (b.op === 'code_send') {
    const code = locked_(() => {
      const n = Number(cache.get(key + '_n') || 0), all = Number(cache.get('code_all') || 0);
      if (cache.get(key + '_w')) throw new Error('A code was sent just now. Please wait one minute before you ask for another.');
      if (n >= 12 || all >= 600) throw new Error('Too many codes were asked for. Please try again after a few hours, or use the Google button.');
      const h = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid()).map(x => x & 255);
      const c = ('00000' + ((h[0] * 16777216 + h[1] * 65536 + h[2] * 256 + h[3]) % 1000000)).slice(-6);
      cache.put(key, JSON.stringify({ h: hash(c), n: 0, till: Date.now() + 6e5 }), 600); cache.put(key + '_w', '1', 50); cache.put(key + '_n', String(n + 1), 21600); cache.put('code_all', String(all + 1), 21600);
      return c;
    });
    if (mailsLeft_() < 1) throw new Error('No more emails can be sent today. Please use the Google button.');
    gmailSend_(email, 'Your sign-in code for J.N.N Outreach', '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1E2430"><p>Your sign-in code is</p><p style="font-size:30px;font-weight:bold;letter-spacing:6px;color:#9E1B32;margin:8px 0">' + code + '</p><p>It works for 10 minutes. Do not give it to anyone. If you did not ask for it, you can ignore this email.</p></div>');
    return { ok: true };
  }
  if (b.op === 'code_check') {
    locked_(() => {
      const x = JSON.parse(cache.get(key) || 'null');
      if (!x || x.till < Date.now()) throw new Error('This code is over. Please ask for a new one.');
      if (x.n >= 4) throw new Error('Too many wrong tries. Please ask for a new code.');
      if (hash(String(b.code || '')) !== x.h) { x.n++; cache.put(key, JSON.stringify(x), Math.max(1, Math.ceil((x.till - Date.now()) / 1000))); throw new Error('This code is not right. Please check the newest email.'); }
      cache.remove(key);
    });
    const who = whoIs_({ email: email, name: '', picture: '' }, true), boss = who && who.roles.some(r => r.role === 'admin');   // administrators type a code every time
    return { token: ticket_('s', email, 3600), device: b.keep && !boss ? ticket_('d', email, 30 * 86400) : '' };
  }
  throw new Error('unknown request');
}

function identity_(idToken) {
  if (!idToken) throw new Error('please sign in');
  if (String(idToken).slice(0, 2) === 'c.') {
    const d = readTicket_('s', idToken);
    if (!d) throw new Error('sign-in expired, please sign in again');
    return { email: collegeEmail_(d.email), name: '', picture: '' };
  }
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
  const allowed = list_(props.getProperty('ALLOWED_DOMAINS') || DOMAINS);
  if (allowed.indexOf(domain) < 0) throw new Error('Please sign in with your college Google account (' + allowed.join(' or ') + ').');
  return { email: email, name: info.name, picture: info.picture };
}

function whoIs_(id, quiet) {
  const email = id.email, gname = id.name, picture = id.picture;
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
  if (!roles.length) { if (quiet) return null; throw new Error('Your account (' + email + ') is not registered yet.'); }
  return { email: email, name: name, picture: picture || '', roles: roles };
}

/** The role a request acts as: the one asked for, if the person has it. */
function roleOf_(me, wanted) {
  const r = me.roles.find(x => x.role === wanted) || me.roles[0];
  return r;
}

/** Several tasks a day, one line per person: complete only when every task is complete. */
function perPerson_(rows) {
  const by = {};
  rows.forEach(x => (by[x.code] = by[x.code] || []).push(x));
  return Object.keys(by).map(k => {
    const a = by[k], n = v => a.filter(x => x.result === v).length, miss = {};
    a.forEach(x => String(x.missing).split(' ').filter(Boolean).forEach(m => miss[m] = 1));
    return { code: k, tasks: a.length, done: n('complete'), clicks: a.reduce((t, x) => t + Number(x.clicks), 0), missing: Object.keys(miss).join(' '),
      result: n('exempt') === a.length ? 'exempt' : n('complete') === a.length ? 'complete' : n('nothing_done') === a.length ? 'nothing_done' : Object.keys(miss).length ? 'partial' : 'pending_check' };
  });
}
function canSeeFaculty_(r, f) {
  if (r.role === 'admin') return true;
  if (r.role === 'principal') return (f.institution || '') === r.institution;
  if (r.role === 'hod') return r.depts.some(d => same_(d, f.dept)) && (!r.institution || !f.institution || f.institution === r.institution);
  return false;
}

/* ------------------------------------------------------------------ registration */

function lastRegistration_(email) {
  const x = readTab_('registrations').filter(q => String(q.email).toLowerCase() === email).pop();
  return x ? { status: x.status, role: x.role, dept: x.dept, institution: x.institution } : null;
}
/** Departments per college: the list above plus any others already in use. */
function deptList_() {
  const out = {};
  Object.keys(INSTITUTIONS).forEach(k => out[k] = Object.keys(DEPTS[k] || {}));
  const add = (inst, d) => { d = String(d || '').trim(); if (d && out[inst] && !out[inst].some(x => same_(x, d))) out[inst].push(d); };
  readTab_('faculty').forEach(f => add(f.institution, f.dept));
  readTab_('users').forEach(u => { if (String(u.role).toLowerCase() === 'hod') list_(u.depts, true).forEach(d => add(u.institution, d)); });
  return out;
}
/** "M.B.A", "mba" and "MBA" are the same department. */
function same_(a, b) { const n = x => String(x).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, ''); return n(a) === n(b); }
function dept_(inst, d) { d = String(d || '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60); return (deptList_()[inst] || []).find(x => same_(x, d) || same_((DEPTS[inst] || {})[x] || '-', d)) || d; }
function phone_(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length < 10 || d.length > 13) throw new Error('enter a mobile number with 10 digits');
  return d.length === 10 ? '91' + d : d;
}
/** A LinkedIn profile can belong to one person only. */
function freeProfile_(link, email) {
  const same = x => String(x.email).toLowerCase() !== String(email).toLowerCase() && String(x.linkedin).toLowerCase() === link.toLowerCase();
  if (readTab_('faculty').some(same) || readTab_('registrations').some(x => x.status === 'pending' && same(x))) throw new Error('This LinkedIn profile is already registered for another person. Please give your own profile link');
  return link;
}
function profile_(v) {
  let u = String(v || '').trim();
  if (/^(www\.|[a-z]{2}\.)?linkedin\.com\//i.test(u)) u = 'https://' + u;
  const m = u.match(/^https?:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/([^\/?#\s]+)/i);
  if (!m) throw new Error('LinkedIn link must look like https://www.linkedin.com/in/your-name');
  return 'https://www.linkedin.com/in/' + m[2] + '/';
}

/** A signed-in college account that is not in the sheet asks to be added. An administrator approves it. */
function register_(id, b) {
  const own = { 'jnncollege.edu.in': 'JNNCAS', 'kjnec.in': 'KJNEC' }[id.email.split('@')[1]];
  if (own) b.institution = own;                                   // these addresses belong to one college only
  if (b.institution === 'KJNEC' && b.role !== 'principal') b.dept = 'Education';
  const name = String(b.name || '').trim().slice(0, 80), dept = String(b.dept || '').trim(), role = String(b.role || '');
  if (name.length < 3) throw new Error('enter your full name');
  if (['faculty', 'hod', 'principal'].indexOf(role) < 0) throw new Error('choose your role');
  if (!Object.prototype.hasOwnProperty.call(INSTITUTIONS, String(b.institution))) throw new Error('choose your college');
  if (role !== 'principal' && dept.replace(/[^a-z]/gi, '').length < 2) throw new Error('choose your department or branch');
  return locked_(() => {
    const last = lastRegistration_(id.email);
    if (last && last.status === 'pending') throw new Error('Your registration is already waiting for approval.');
    appendRows_('registrations', [{ timestamp: now_(), email: id.email, name: name, role: role, institution: b.institution, dept: role === 'principal' ? '' : role === 'hod' ? list_(dept, true).map(d => dept_(b.institution, d)).join(',') : dept_(b.institution, dept),
      phone: phone_(b.phone), linkedin: freeProfile_(profile_(b.linkedin), id.email), status: 'pending', decided_by: '' }]);
    return { ok: true };
  });
}

/** Next free faculty code for a department: MBA05, CSE01 ... (checked against every existing code) */
function newCode_(dept, used, inst) {
  let p = (DEPTS[inst] || {})[dept] || String(dept).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6);
  if (p.length < 2) p = 'FAC';
  let n = 1, code;
  do { code = p + ('0' + n++).slice(n > 100 ? -3 : -2); } while (used[code]);
  used[code] = 1;
  return code;
}
function setCells_(tab, row, values) {
  const sh = sheet_(tab), head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  Object.keys(values).forEach(k => { const c = head.indexOf(k); if (c >= 0) sh.getRange(row, c + 1).setValue(safe_(values[k])); });
  touched_(tab);
}
let LOCKED = false;
function locked_(fn) {
  if (LOCKED) return fn();                                        // this request already holds the lock
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('busy, please try again in a moment');
  LOCKED = true;
  try { return fn(); } finally { SpreadsheetApp.flush(); LOCKED = false; const t = Object.keys(TOUCHED); TOUCHED = {}; t.forEach(touched_); lock.releaseLock(); }
}

/* ------------------------------------------------------------------ college pages feed */

/** Latest videos of both YouTube channels (public feed, no key needed) plus the posts added by the PR desk. */
function feed_() {
  const cache = CacheService.getScriptCache();
  let videos = cache.get('yt');
  if (videos) videos = JSON.parse(videos);
  else {
    videos = [];
    PAGES.forEach(p => {
      try {
        const r = UrlFetchApp.fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + p.youtube, { muteHttpExceptions: true });
        if (r.getResponseCode() !== 200) return;
        (r.getContentText().match(/<entry>[\s\S]*?<\/entry>/g) || []).slice(0, 6).forEach(e => {
          const g = t => ((e.match(new RegExp('<' + t + '>([\\s\\S]*?)</' + t + '>')) || [])[1] || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
          const id = g('yt:videoId');
          if (/^[\w-]{6,20}$/.test(id)) videos.push({ institution: p.institution, platform: 'youtube', url: 'https://www.youtube.com/watch?v=' + id, caption: g('title').slice(0, 160), about: g('media:description').slice(0, 400), date: Utilities.formatDate(new Date(g('published')), TZ, 'yyyy-MM-dd') });
        });
      } catch (err) { /* the feed still shows everything else */ }
    });
    if (videos.length) { cache.put('yt', JSON.stringify(videos), 1800); props.setProperty('YT_LAST', JSON.stringify(videos.map(v => Object.assign({}, v, { about: '' })))); }
    else { videos = JSON.parse(props.getProperty('YT_LAST') || '[]'); cache.put('yt', JSON.stringify(videos), 900); }   // YouTube's feed is down: keep the last list, ask again in 15 minutes
  }
  const since = day_(-30);
  const added = readTab_('posts').filter(x => x.date >= since).map(x => ({ institution: x.institution, platform: x.platform, url: x.url, caption: x.caption, date: x.date }));
  return added.concat(videos).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 60);
}
/** The same post must become a task only once, however its link is written. */
function postKey_(u) {
  u = String(u);
  const m = u.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|tv)\/([\w-]+)/i) || u.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{6,20})/) || u.match(/(?:activity|share|ugcPost)[:-](\d{15,20})/) || u.match(/\/status\/(\d+)/);
  return m ? m[1] : u.replace(/[?#].*$/, '').replace(/\/$/, '').toLowerCase();
}
/** Which tasks a faculty member gets. K.J.N staff share both the Engineering and the Arts and Science posts. */
function taskFor_(c, inst) { return c.institution !== 'REMOVED' && (!c.institution || c.institution === 'ALL' || c.institution === inst || inst === 'KJNEC'); }

/** What a task asks for. A college LinkedIn post is only reposted and shared. Everything else: LinkedIn post, WhatsApp share, WhatsApp Status. */
function needs_(c) { return c.platform === 'linkedin' ? ['linkedin', 'wa_share'] : ['linkedin', 'wa_share', 'wa_status']; }
/** A photo or video task has no link, so its WhatsApp share is counted when the person sends the file from the website. A link counts when it was sent from the website, or when somebody opened it. */
function byFile_(c) { return c.platform === 'photo'; }
/** A task stays open for 2 days after its date. Then it is closed: whoever has not done it gets "Not completed". */
const OPEN_DAYS = 2;
function closed_(c) { return c.date < day_(-OPEN_DAYS); }

/** Posts that come after 5 pm, or on a Sunday, are due on the next working day. */
function taskDay_() {
  const hour = Number(Utilities.formatDate(new Date(), TZ, 'H')), dow = Utilities.formatDate(new Date(), TZ, 'u');
  if (dow !== '7' && hour < 17) return day_(0);
  return day_(dow === '6' ? 2 : 1);
}
/** Turns college posts into tasks. Returns the new ones. */
/** What the post says, apart from its title line. Used for the ready LinkedIn text. */
function about_(x) { return String(x.about || String(x.caption || '').split('\n').slice(1).join('\n')).trim().slice(0, 1500); }
function makeTasks_(items) {
  if (!items.length) return [];
  const have = readTab_('creatives'), keys = {}, ids = {}, day = taskDay_(), out = [];
  have.forEach(c => { keys[postKey_(c.asset_url)] = 1; ids[c.creative_id] = 1; });
  items.forEach(x => {
    const k = x.platform === 'photo' ? 'photo' + out.length : postKey_(x.url);
    if (keys[k]) return;
    keys[k] = 1;
    const p = { instagram: 'ig', youtube: 'yt', linkedin: 'li', x: 'x', facebook: 'fb', photo: 'ph' }[x.platform] || 'post';
    let n = 1, id; do { id = p + day.slice(5).replace('-', '') + '-' + n++; } while (ids[id]);
    ids[id] = 1;
    const emb = String(x.url).match(/linkedin\.com\/embed\/feed\/update\/(urn:li:\w+:\d+)/), url = emb ? 'https://www.linkedin.com/feed/update/' + emb[1] + '/' : x.url;
    const label = { instagram: 'Instagram', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X', facebook: 'Facebook', photo: 'photo' }[x.platform];
    out.push({ creative_id: id, date: day, title: String(x.caption || '').split('\n')[0].trim().slice(0, 120) || 'New ' + label + ' post', asset_url: url, linkedin_post_url: x.platform === 'linkedin' ? url : '', institution: x.institution, platform: x.platform, added: day_(0), about: about_(x) });
  });
  appendRows_('creatives', out);
  return out;
}

/* ---- reading a college post from its link: the public views that Instagram, YouTube, X and LinkedIn offer for showing a post on other websites ---- */
function plain_(h) { return String(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&#x([0-9a-f]+);/gi, (m, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (m, x) => String.fromCodePoint(Number(x))).replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&mdash;/g, '-').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim(); }
function page_(u) { try { const x = UrlFetchApp.fetch(u, { muteHttpExceptions: true, followRedirects: true }); return x.getResponseCode() === 200 ? x.getContentText() : ''; } catch (e) { console.error(e.message); return ''; } }
function ours_(name) { const n = String(name).toLowerCase().replace(/[^a-z0-9]/g, ''); return /jnn|kjn|jisic/.test(n); }
/** Gives { from, ours, caption, files: [{ url, kind }] }. Photos and videos are only taken from the colleges' own pages. */
function readPost_(url) {
  const out = { from: '', ours: false, caption: '', files: [] }, pf = platform_(url);
  if (pf === 'instagram') {
    const m = url.match(/instagram\.com\/(?:[\w.]+\/)?(p|reel|reels|tv)\/([\w-]+)/i); if (!m) return out;
    const h = page_('https://www.instagram.com/' + (m[1] === 'p' ? 'p' : 'reel') + '/' + m[2] + '/embed/captioned/'); if (!h) return out;
    out.from = plain_((h.match(/class="UsernameText"[^>]*>([^<]*)/) || [])[1] || ''); out.ours = ours_(out.from);
    out.caption = plain_(((h.match(/class="Caption"[^>]*>([\s\S]*?)<div class="(?:CaptionComments|Footer|SocialProof)/) || [])[1] || '').replace(/<a class="CaptionUsername"[\s\S]*?<\/a>/, '')).replace(/^\s*[\w.]+\s*\n/, '').trim();
    const t = h.replace(/\\+\//g, '/').replace(/\\+"/g, '"').replace(/\\+u00([0-9a-f]{2})/gi, (m, x) => String.fromCharCode(parseInt(x, 16))), at = t.indexOf('"edge_sidecar_to_children"'), re = /"(display_url|video_url)":"(https:[^"]+)"/g;
    if (at > 0) { const part = t.slice(at); let x; while ((x = re.exec(part)) && out.files.length < 7) { if (x[1] === 'display_url') out.files.push({ url: x[2], kind: 'photo' }); else if (out.files.length) out.files[out.files.length - 1] = { url: x[2], kind: 'video' }; } out.files = out.files.slice(0, 6); }
    else {
      const v = t.match(/"video_url":"(https:[^"]+)"/), img = (h.match(/class="EmbeddedMediaImage"[\s\S]*?>/) || [''])[0], set = (img.match(/https:[^,\s"]+\s+1080w/) || [''])[0].replace(/\s+1080w/, ''), one = plain_(set || (img.match(/src="([^"]+)"/) || [])[1] || '');
      if (v) { out.files.push({ url: v[1], kind: 'video' }); out.front = one; } else if (one) out.files.push({ url: one, kind: 'photo' });
      if (!v && /GraphVideo/.test(t)) out.cover = true;
    }
  } else if (pf === 'youtube') {
    const id = (url.match(/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/)([\w-]{11})/) || [])[1]; if (!id) return out;
    try { const d = JSON.parse(page_('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id))); out.from = d.author_name; out.ours = ours_(d.author_name); out.caption = d.title; } catch (e) { return out; }
    for (const q of ['maxresdefault', 'hqdefault']) { const u = 'https://i.ytimg.com/vi/' + id + '/' + q + '.jpg', x = UrlFetchApp.fetch(u, { muteHttpExceptions: true }); if (x.getResponseCode() === 200) { out.files.push({ url: u, kind: 'photo' }); break; } }
    out.cover = true;
  } else if (pf === 'x') {
    try { const d = JSON.parse(page_('https://publish.twitter.com/oembed?omit_script=1&url=' + encodeURIComponent(url.replace('//x.com', '//twitter.com')))); out.from = d.author_name; out.ours = ours_(d.author_name + d.author_url); out.caption = plain_((d.html.match(/<p[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '').replace(/pic\.twitter\.com\/\w+|https:\/\/t\.co\/\w+/g, '').trim(); } catch (e) { return out; }
  } else if (pf === 'linkedin') {
    const t = liPage_(url); if (t) { out.from = t.from; out.ours = ours_(t.from); out.caption = t.words || t.title; }
  }
  if (!out.ours) out.files = [];
  return out;
}
/** The public view of one LinkedIn post: its author, its title line and its words. */
function liPage_(url) {
  const m = String(url).match(/(activity|share|ugcPost)(?::|-|%3A)(\d{15,20})/i); if (!m) return null;
  const h = page_('https://www.linkedin.com/embed/feed/update/urn:li:' + (/^ugc/i.test(m[1]) ? 'ugcPost' : m[1].toLowerCase()) + ':' + m[2]); if (!h) return null;
  const t = plain_((h.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ''), cut = t.lastIndexOf(' | ');
  return { words: plain_((h.match(/property="og:description" content="([^"]*)"/) || [])[1] || ''), title: cut > 0 ? t.slice(0, cut).trim() : '', from: cut > 0 ? t.slice(cut + 3).trim() : t, text: plain_(h.replace(/<head[\s\S]*?<\/head>|<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<\//g, ' </')).replace(/\s+/g, ' ') };
}
/** Is the college post inside this repost? true, false, or null when LinkedIn did not show one of them. */
function isRepost_(url, original) {
  const a = liPage_(original), b = liPage_(url); if (!a || !b || !b.text) return null;
  const w = t => String(t).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(x => x.length > 3), have = {}; w(b.text).forEach(x => have[x] = 1);
  const want = [...new Set(w(a.text).filter(x => !/^(like|comment|share|this|post|with|from|linkedin|followers|report|copy|view|more)$/.test(x)))].slice(0, 30);
  return want.length < 4 ? null : want.filter(x => have[x]).length / want.length >= 0.6;
}
/** Run this from the editor to see whether the college posts can be read. It changes nothing. */
function checkPostReading() {
  ['https://www.instagram.com/p/DhWxd1kOFfV/', 'https://www.instagram.com/reel/DhVR0j8ubYs/', 'https://www.instagram.com/p/DhKrKeFgBrA/', 'https://www.youtube.com/watch?v=R6mTWrPBKyc', 'https://www.linkedin.com/posts/dr-j-n-swaminathan-120b1847_jnn-christmas-share-7542490491116998656-FVpe/'].forEach(u => { const x = readPost_(u); console.log(u + ' | from ' + x.from + ' | ours ' + x.ours + ' | files ' + x.files.map(f => f.kind + ':' + UrlFetchApp.fetch(f.url, { muteHttpExceptions: true, headers: { Range: 'bytes=0-99' } }).getResponseCode()).join(',') + ' | ' + x.caption.slice(0, 80).replace(/\n/g, ' ')); });
}

/** The newest posts on the colleges' public Instagram pages. Only whole posts: the single photos inside a post have numbers of their own and are left out. The post's own number tells when it was made. A post shown on both pages is for all colleges. */
function newInstagram_(since) {
  const by = {}; let seen = 0;
  PAGES.forEach(p => {
    const t = page_(p.instagram + 'embed/').replace(/\\+"/g, '"');
    [...new Set([...t.matchAll(/"shortcode_media":\{[^{}]*?"shortcode":"([\w-]{8,20})"/g)].map(m => m[1]))].forEach(c => {
      seen++;
      let n = BigInt(0); for (const ch of c.slice(0, 11)) n = n * BigInt(64) + BigInt('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'.indexOf(ch));
      const ms = Number(n >> BigInt(23)) + 1314220021721, date = Utilities.formatDate(new Date(ms), TZ, 'yyyy-MM-dd');
      if (date < since || ms > Date.now() + 36e5) return;
      if (by[c]) by[c].institution = 'ALL'; else by[c] = { institution: p.institution, platform: 'instagram', url: 'https://www.instagram.com/p/' + c + '/', date: date, ms: ms };
    });
  });
  if (seen) props.setProperty('IG_READ', now_());
  return Object.keys(by).map(c => by[c]).sort((a, b) => a.ms - b.ms);
}
/** A short, clean title from the first line of a caption. */
function title_(caption) {
  const first = (String(caption).split('\n').map(x => x.replace(/[\u2600-\u27BF\u2B00-\u2BFF\uFE0F\u200D]|[\uD83C-\uD83E][\uDC00-\uDFFF]/g, '').replace(/https?:\S+|#\S+/g, '').replace(/\s+/g, ' ').trim()).find(x => /[A-Za-z0-9]{2}/.test(x)) || '');
  let t = first.length <= 95 ? first : (first.match(/^.{12,95}?[.!?](?=\s)/) || first.slice(0, 95).match(/^.{25,}(?=[,:;]\s)/) || [first.slice(0, 90).replace(/\s+\S*$/, '')])[0];
  return t.replace(/[\s.,:;]+$/, '').slice(0, 120);
}
/** Saves the photos and the video of a post with its task, in pieces, as the PR desk's browser does. */
function keepFiles_(task, files) {
  const size = 3 * 1024 * 1024;
  files.slice(0, 6).forEach((f, k) => { try {
    const id = Utilities.getUuid().replace(/-/g, '').slice(0, 12), rows = []; let parts = 1, total = 0, mime = f.kind === 'video' ? 'video/mp4' : 'image/jpeg';
    for (let i = 0; i < parts; i++) {
      const x = UrlFetchApp.fetch(f.url, { muteHttpExceptions: true, headers: { Range: 'bytes=' + i * size + '-' + ((i + 1) * size - 1) } }), code = x.getResponseCode();
      if (code !== 200 && code !== 206) throw new Error('file ' + code);
      const H = x.getHeaders(), all = x.getContent();
      if (!i) { total = code === 206 ? Number((String(H['Content-Range'] || H['content-range'] || '').match(/\/(\d+)/) || [])[1]) || all.length : all.length; parts = Math.ceil(total / size); if (total > 45 * 1024 * 1024) throw new Error('too large'); }
      const g = mediaFolder_().createFile(Utilities.newBlob(code === 206 ? all : all.slice(i * size, (i + 1) * size), mime, task.creative_id + '_' + id + '_' + (i + 1)));
      rows.push({ timestamp: now_(), media_id: id, creative_id: task.creative_id, kind: f.kind, part: i + 1, parts: parts, file_id: g.getId(), name: 'post-' + (k + 1) + (f.kind === 'video' ? '.mp4' : '.jpg'), mime: mime, size: total, words: '' });
    }
    appendRows_('media', rows);
  } catch (e) { console.error(task.creative_id + ': ' + e.message); } });
}
/** Every 15 minutes: a new post on the colleges' Instagram pages, or a LinkedIn post noted in the posts tab, becomes a task by itself. YouTube and X posts are released by the PR desk. */
function jobSync() {
  const since = day_(-2), have = {}, titles = {};
  readTab_('creatives').forEach(c => { have[postKey_(c.asset_url)] = 1; if (c.platform === 'linkedin' && c.date >= day_(-10)) titles[String(c.title).toLowerCase().slice(0, 50)] = 1; });
  const found = newInstagram_(since).concat(readTab_('posts').filter(x => x.platform === 'linkedin' && x.date >= since)).filter(x => !have[postKey_(x.url)]).slice(0, 6), items = [], files = {};
  found.forEach(x => {
    const p = readPost_(x.url), cap = p.caption || (x.platform === 'linkedin' ? x.caption || '' : '');
    if (!cap && !p.files.length) return;                          // could not be read now: the next run tries again
    if (x.platform === 'linkedin' && p.from && !p.ours) return;                                // not from a college page
    const title = title_(cap);
    if (x.platform === 'linkedin') { if (titles[title.toLowerCase().slice(0, 50)]) return; titles[title.toLowerCase().slice(0, 50)] = 1; }
    files[postKey_(x.url)] = p.ours && p.front ? p.files.concat({ url: p.front, kind: 'photo' }) : p.files; items.push({ institution: x.institution || 'ALL', platform: x.platform, url: x.url, caption: title, about: cap });
  });
  const made = locked_(() => makeTasks_(items));
  made.forEach(c => { if (c.platform !== 'linkedin') keepFiles_(c, files[postKey_(c.asset_url)] || []); });
  tellNew_(made);
  warm_();
}
/** Run this from the editor to see what the automatic check finds. It makes no task and sends nothing. */
function checkNewPosts() {
  const have = {}; readTab_('creatives').forEach(c => have[postKey_(c.asset_url)] = 1);
  newInstagram_(day_(-15)).forEach(x => console.log(x.date + ' | ' + x.institution + ' | ' + x.url + ' | ' + (have[postKey_(x.url)] ? 'already a task' : x.date >= day_(-2) ? 'WILL BECOME A TASK' : 'older')));
  console.log(title_(readPost_('https://www.instagram.com/p/DhKrKeFgBrA/').caption));
}

function tellNew_(tasks) {
  if (!tasks.length || !emailsOn_() || props.getProperty('DIGEST_DAY') !== day_(0)) return 0;
  const hour = Number(Utilities.formatDate(new Date(), TZ, 'H'));
  if (hour < 8 || hour >= 21) return 0;                          // no mail at night: the 10 am email carries these tasks
  if (mailsLeft_() < 3.5 * people_().length) return 0;     // keep enough emails for the reminders, HoDs and Principals of today
  let n = 0;
  people_().filter(p => p.code).forEach(p => { const mine = tasks.filter(c => taskFor_(c, p.institution)); if (mine.length) { const m = digest_(p, [], mine); send_(p.email, 'New task: ' + mine[0].title.slice(0, 80), m.html); n++; } });
  return n;
}

function pages_() {
  return PAGES.map(p => ({ institution: p.institution, instagram: p.instagram, linkedin: p.linkedin || props.getProperty('PAGES_' + p.institution + '_LINKEDIN') || '', x: p.x, youtube: 'https://www.youtube.com/channel/' + p.youtube }));
}
/** Short links from the phone app (lnkd.in) are opened to get the full LinkedIn address; tracking codes are removed. */
function fullLink_(text) {
  let u = (String(text || '').match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.|m\.)?(?:lnkd\.in|linkedin\.com)\/\S+/i) || [String(text || '')])[0].trim();
  if (/^(?:https?:\/\/)?(?:[a-z]{2,3}\.|m\.)?(?:lnkd\.in|linkedin\.com)\//i.test(u)) u = 'https://' + u.replace(/^https?:\/\//i, '');
  for (let i = 0; i < 4 && /^https:\/\/(www\.)?lnkd\.in\/[\w\-\/?=&.%]+$/i.test(u); i++) {
    let to = '';
    try {
      const h = UrlFetchApp.fetch(u, { followRedirects: false, muteHttpExceptions: true }).getHeaders();
      to = String(h.Location || h.location || '');
    } catch (e) { console.error('short link: ' + e.message); }
    if (!to) throw new Error('LinkedIn did not open this short link. Please try again in a minute');
    u = to;
  }
  return /^https:\/\/([a-z]{2,3}\.|m\.)?linkedin\.com\/(posts|feed\/update)\//i.test(u) && !/[?&]commentUrn=/i.test(u) ? u.replace(/[?#].*$/, '') : u;
}
function platform_(url) {
  const m = String(url).match(/^https:\/\/(?:[a-z]{2,3}\.|www\.|m\.)?(instagram\.com|linkedin\.com|x\.com|twitter\.com|facebook\.com|youtube\.com|youtu\.be)\/\S+$/i);
  return m ? { 'instagram.com': 'instagram', 'linkedin.com': 'linkedin', 'x.com': 'x', 'twitter.com': 'x', 'facebook.com': 'facebook', 'youtube.com': 'youtube', 'youtu.be': 'youtube' }[m[1].toLowerCase()] : '';
}
function day_(offset) { return Utilities.formatDate(new Date(Date.now() + (offset || 0) * 864e5), TZ, 'yyyy-MM-dd'); }

/* ------------------------------------------------------------------ requests */

const OPS = {
  /** Faculty member updates own mobile number and LinkedIn profile link. */
  save_profile: (me, b) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    const f = readTab_('faculty').find(x => x.code === r.code);
    setCells_('faculty', f._row, { phone: phone_(b.phone), linkedin: freeProfile_(profile_(b.linkedin), f.email) });
    return { ok: true };
  },

  /** College pages: shown to everyone who is registered. */
  feed: () => ({ pages: pages_(), items: feed_() }),

  /** After the photos of a new task are saved: send the email about it. */
  tell_posts: (me, b) => {
    requireAdmin_(me);
    const ids = (b.ids || []).map(String);
    return { mailed: tellNew_(readTab_('creatives').filter(c => ids.indexOf(c.creative_id) >= 0)) };
  },

  /** PR desk: one piece of a photo or video that faculty can put on WhatsApp. Big videos come in several pieces. */
  add_media: (me, b) => {
    requireAdmin_(me);
    const cid = String(b.creative_id || ''), part = Number(b.part), parts = Number(b.parts);
    if (!readTab_('creatives').some(c => c.creative_id === cid)) throw new Error('unknown task');
    if (['photo', 'video', 'strip'].indexOf(b.kind) < 0 || !/^(image\/(jpeg|png|webp)|video\/(mp4|webm|quicktime|3gpp))$/.test(b.mime || '')) throw new Error('only photos (JPG, PNG) and videos (MP4) can be added');
    if (!/^[a-z0-9]{6,20}$/.test(b.media_id || '') || !(part >= 1 && part <= parts && parts <= 16)) throw new Error('bad piece');
    const bytes = Utilities.base64Decode(String(b.data || ''));
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw new Error('this piece is too large');
    const f = mediaFolder_().createFile(Utilities.newBlob(bytes, parts > 1 ? 'application/octet-stream' : b.mime, cid + '_' + b.media_id + '_' + part));
    locked_(() => appendRows_('media', [{ timestamp: now_(), media_id: b.media_id, creative_id: cid, kind: b.kind, part: part, parts: parts, file_id: f.getId(), name: String(b.name || '').replace(/[^\w .()-]/g, '').slice(0, 80), mime: b.mime, size: Number(b.size) || 0, words: String(b.words || '').slice(0, 1500) }]));
    return { ok: true };
  },

  /** PR desk takes a photo or video away from a task. The file itself stays in Drive. */
  drop_media: (me, b) => {
    requireAdmin_(me);
    readTab_('media').filter(x => x.media_id === String(b.media_id)).forEach(x => setCells_('media', x._row, { creative_id: 'removed' }));
    return { ok: true };
  },

  /** One piece of a photo or video, for any registered person. */
  media: (me, b) => {
    const x = readTab_('media').find(m => m.media_id === String(b.media_id) && Number(m.part) === Number(b.part) && m.creative_id !== 'removed');
    if (!x) throw new Error('this file is no longer available');
    return { data: Utilities.base64Encode(DriveApp.getFileById(x.file_id).getBlob().getBytes()) };
  },

  add_posts: (me, b) => {
    requireAdmin_(me);
    if (b.institution !== 'ALL' && !Object.prototype.hasOwnProperty.call(INSTITUTIONS, String(b.institution))) throw new Error('choose the college');
    const have = {}; readTab_('posts').forEach(x => have[x.url] = 1);
    const rows = [], bad = [];
    (String(b.links || '').replace(/&amp;/g, '&').match(/https?:\/\/[^\s"'<>]+/g) || []).slice(0, 30).forEach(u => {
      if (/lnkd\.in\//i.test(u)) try { u = fullLink_(u); } catch (e) { console.error(e.message); }
      const pf = platform_(u);
      if (!pf) bad.push(u); else if (!have[u]) { have[u] = 1; rows.push({ timestamp: now_(), date: day_(0), institution: b.institution, platform: pf, url: u, caption: String(b.caption || '').split('\n')[0].trim().slice(0, 160), about: String(b.about || '').slice(0, 600), by: me.email }); }
    });
    if (!rows.length && !bad.length && b.with_photos) {          // photos or a video only, no link
      const cap = String(b.caption || '').trim();
      if (cap.length < 4) throw new Error('type a short title for the photo or video');
      const page = SITE;
      const made = locked_(() => makeTasks_([{ institution: b.institution, platform: 'photo', url: page, caption: cap.slice(0, 160), about: String(b.about || '').slice(0, 600) }]));
      return { ok: true, added: 1, skipped: 0, tasks: made.length, ids: made.map(x => x.creative_id), mailed: 0 };
    }
    if (!rows.length) throw new Error(bad.length ? 'these are not links from the college pages: ' + bad.slice(0, 2).join(' ') : 'nothing new to add');
    appendRows_('posts', rows);
    const tasks = locked_(() => makeTasks_(rows));
    return { ok: true, added: rows.length, skipped: bad.length, tasks: tasks.length, ids: tasks.map(x => x.creative_id), mailed: b.with_photos ? 0 : tellNew_(tasks) };
  },

  /** Admin approves or declines registrations. */
  decide_registrations: (me, b) => {
    requireAdmin_(me);
    const want = {}; (b.rows || []).forEach(x => want[Number(x)] = 1);
    const yes = b.decision === 'approve';
    return locked_(() => {
      const fac = readTab_('faculty'), used = {}, mails = {}; fac.forEach(f => { used[f.code] = 1; mails[String(f.email).toLowerCase()] = 1; });
      const done = [];
      readTab_('registrations').filter(x => want[x._row] && x.status === 'pending').forEach(x => {
        const email = String(x.email).toLowerCase();
        if (yes && x.role === 'faculty') {
          if (!mails[email]) { const hod = readTab_('users').find(u => String(u.role).toLowerCase() === 'hod' && u.institution === x.institution && list_(u.depts, true).some(d => same_(d, x.dept)));
            appendRows_('faculty', [{ code: newCode_(x.dept, used, x.institution), name: x.name, dept: x.dept, email: email, phone: x.phone, linkedin: x.linkedin, hod_email: hod ? hod.email : '', institution: x.institution }]); mails[email] = 1; }
        } else if (yes && !readTab_('users').some(u => String(u.email).toLowerCase() === email && u.role === x.role)) appendRows_('users', [{ email: email, name: x.name, role: x.role, institution: x.institution, depts: x.dept }]);
        setCells_('registrations', x._row, { status: yes ? 'approved' : 'declined', decided_by: me.email });
        done.push(x._row);
      });
      return { ok: true, count: done.length };
    });
  },

  /** WhatsApp and LinkedIn activity of the faculty this person may see, last 7 and 30 days. */
  activity: (me, b) => {
    const r = roleOf_(me, b.as);
    if (r.role === 'faculty') throw new Error('not allowed');
    const fac = readTab_('faculty').filter(f => canSeeFaculty_(r, f)), d7 = day_(-6), d30 = day_(-29), out = {};
    fac.forEach(f => out[f.code] = { code: f.code, clicks7: 0, clicks30: 0, shares7: 0, status7: 0, status30: 0, li7: 0, li30: 0, react30: 0, seen: '', shots: [] });
    const day = v => String(v).slice(0, 10);
    const seenClick = {};
    readTab_('shares').forEach(x => { if (out[x.code] && day(x.timestamp) >= d7) out[x.code].shares7++; });
    readTab_('clicks').sort((x, y) => (x.timestamp < y.timestamp ? -1 : 1)).forEach(c => {
      const o = out[c.code], d = day(c.timestamp); if (!o || d < d30) return;
      const k = c.code + '|' + c.creative_id + '|' + c.visitor, t = new Date(c.timestamp).getTime(), last = seenClick[k]; seenClick[k] = t;
      if (last && t - last < 6e5) return;               // same person clicking again within 10 minutes counts once
      o.clicks30++; if (d >= d7) o.clicks7++;
    });
    readTab_('proofs').forEach(p => {
      const o = out[p.code], d = day(p.timestamp); if (!o || d < d30) return;
      const good = p.status === 'accepted' || p.status === 'verified';
      if (p.type === 'wa_status') { if (good) { o.status30++; if (d >= d7) o.status7++; } o.shots.push({ date: d, creative_id: p.creative_id, url: p.value, status: p.status }); }
      if (p.type === 'linkedin' && good) { o.li30++; if (d >= d7) o.li7++; }
    });
    readTab_('li_checks').forEach(x => {
      const o = out[x.code]; if (!o || x.date < d30) return;
      if (x.kind === 'reaction') o.react30++;
      if (x.kind === 'profile' && x.date >= o.seen) { o.seen = x.date; o.count = x.count; }
    });
    Object.keys(out).forEach(k => out[k].shots = out[k].shots.slice(-5).reverse());
    return { rows: Object.keys(out).map(k => out[k]) };
  },

  /** A person looked at a profile and records how many posts, comments and reposts they saw. */
  li_profile: (me, b) => {
    const r = roleOf_(me, b.as);
    if (r.role === 'faculty') throw new Error('not allowed');
    const f = readTab_('faculty').find(x => x.code === b.code);
    if (!f || !canSeeFaculty_(r, f)) throw new Error('not allowed for this faculty member');
    const n = Number(b.count);
    if (!(n >= 0 && n <= 500 && Math.floor(n) === n)) throw new Error('enter a number');
    appendRows_('li_checks', [{ timestamp: now_(), date: day_(0), code: f.code, creative_id: '', kind: 'profile', count: n, by: me.email }]);
    return { ok: true };
  },

  /** Admin saves which faculty reacted to, commented on or reposted the college post of a creative. */
  li_match: (me, b) => {
    requireAdmin_(me);
    const kind = String(b.kind);
    if (['reaction', 'comment', 'repost'].indexOf(kind) < 0) throw new Error('choose reactions, comments or reposts');
    const cid = String(b.creative_id || '');
    if (!readTab_('creatives').some(c => c.creative_id === cid)) throw new Error('choose the creative');
    const known = {}; readTab_('faculty').forEach(f => known[f.code] = 1);
    const have = {}; readTab_('li_checks').forEach(x => have[x.code + '|' + x.creative_id + '|' + x.kind] = 1);
    const done = {}; readTab_('proofs').forEach(p => { if (p.type === 'linkedin' && p.status === 'verified') done[p.code + '|' + p.creative_id] = 1; });
    const codes = [...new Set(b.codes || [])].filter(c => known[c]);
    const ts = now_();
    appendRows_('li_checks', codes.filter(c => !have[c + '|' + cid + '|' + kind]).map(c => ({ timestamp: ts, date: day_(0), code: c, creative_id: cid, kind: kind, count: 1, by: me.email })));
    // a comment or repost completes the LinkedIn task; a like alone does not
    if (kind !== 'reaction') appendRows_('proofs', codes.filter(c => !done[c + '|' + cid]).map(c => ({ timestamp: ts, code: c, creative_id: cid, type: 'linkedin', value: 'Seen on the college post (' + kind + ')', status: 'verified' })));
    return { ok: true, count: codes.length };
  },

  /** Emails: settings, a test to yourself, and the on/off switch. */
  email_info: (me) => { requireAdmin_(me); return { on: emailsOn_(), reports: props.getProperty('REPORTS_ON') === 'yes', recipients: people_().filter(p => p.code).length, left: mailsLeft_(), timers: ScriptApp.getProjectTriggers().filter(t => /^job/.test(t.getHandlerFunction())).length }; },
  email_switch: (me, b) => { requireAdmin_(me); props.setProperty(b.what === 'reports' ? 'REPORTS_ON' : 'EMAILS_ON', b.on === true ? 'yes' : 'no'); return { ok: true, on: b.on === true }; },
  email_test: (me) => { requireAdmin_(me); const m = digest_({ name: me.name, email: me.email, code: '' }, feedNew_(), todays_()); send_(me.email, '[TEST] ' + m.subject, m.html); return { ok: true }; },

  me: (me) => ({ me: me, institutions: INSTITUTIONS }),
  /** Sign-in in one step: who the person is, together with the first screen. */
  open: (me) => {
    const as = ['admin', 'principal', 'hod', 'faculty'].find(k => me.roles.some(r => r.role === k));
    return { me: me, institutions: INSTITUTIONS, as: as, view: as === 'faculty' ? OPS.faculty_home(me) : OPS.dashboard(me, { as: as }) };
  },

  /** Faculty home: recent creatives with this person's progress, share link and proof form. */
  faculty_home: (me) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    const today = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
    const joined = String((readTab_('registrations').find(x => String(x.email).toLowerCase() === String(me.email).toLowerCase()) || {}).timestamp || '').slice(0, 10);
    const mineRow = readTab_('faculty').find(f => f.code === r.code) || {};
    const proofs = readTab_('proofs').filter(p => p.code === r.code), sent = {}, old = day_(-60);
    proofs.forEach(p => sent[p.creative_id] = 1);
    const creatives = readTab_('creatives').filter(c => c.date >= old && (c.date >= joined || sent[c.creative_id]) && (c.added || c.date) <= today && taskFor_(c, mineRow.institution)).sort((a, b) => (a.date < b.date ? 1 : -1));
    const clicks = readTab_('clicks').filter(c => c.code === r.code), shares = readTab_('shares').filter(c => c.code === r.code), media = media_();
    const site = props.getProperty('SITE_URL') || SITE;
    return {
      code: r.code, seat: Math.max(0, (mineRow._row || 2) - 2), today: today, profile: { phone: mineRow.phone || '', linkedin: mineRow.linkedin || '', dept: mineRow.dept || '', institution: mineRow.institution || '' },
      deadline: '7:30 pm',
      creatives: creatives.map(c => {
        const mine = proofs.filter(p => p.creative_id === c.creative_id);
        const row = t => mine.filter(p => p.type === t).pop() || {};
        const last = t => row(t).status || '', info = t => ({ sent: String(row(t).timestamp || '').slice(0, 16).replace('T', ' '), taken: row(t).taken_on || '', late: String(row(t).timestamp || '').slice(0, 16) > c.date + 'T' + DEADLINE, flag: row(t).status === 'flagged' || row(t).status === 'rejected' ? row(t).flag || '' : '' });
        return {
          id: c.creative_id, date: c.date, title: c.title, asset: c.asset_url, linkedin_post: c.linkedin_post_url,
          share_link: site + 'r/?c=' + encodeURIComponent(c.creative_id) + '&f=' + encodeURIComponent(r.code),
          clicks: clicks.filter(k => k.creative_id === c.creative_id).length, shares: shares.filter(k => k.creative_id === c.creative_id).length,
          platform: c.platform || '', needs: needs_(c), closed: closed_(c), last_day: day_(OPEN_DAYS - Math.round((new Date(today) - new Date(c.date)) / 864e5)), institution: c.institution || 'ALL', about: c.about || '', media: (media[c.creative_id] || []).map(x => ({ id: x.id, kind: x.kind, parts: x.parts, name: x.name, mime: x.mime, size: x.size, words: x.kind === 'photo' ? x.words : '' })), linkedin: last('linkedin'), wa_status: last('wa_status'), li_info: info('linkedin'), st_info: info('wa_status')
        };
      })
    };
  },

  /** Counts of the person's own share links. With creative_id: first records "I sent it on WhatsApp". */
  share_counts: (me, b) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    if (b.creative_id) {
      const cid = String(b.creative_id);
      if (!readTab_('creatives').some(c => c.creative_id === cid)) throw new Error('unknown task');
      if (readTab_('shares').filter(x => x.code === r.code && x.creative_id === cid).length < 50) appendRows_('shares', [{ timestamp: now_(), code: r.code, creative_id: cid }]);
    }
    const out = {}, add = (tab, k) => readTab_(tab).filter(x => x.code === r.code).forEach(x => { const o = out[x.creative_id] = out[x.creative_id] || { shares: 0, clicks: 0 }; o[k]++; });
    add('shares', 'shares'); add('clicks', 'clicks');
    return { counts: out };
  },

  /** Faculty sends LinkedIn link and/or WhatsApp Status screenshot for one creative. */
  submit_proof: (me, b) => {
    const r = me.roles.find(x => x.role === 'faculty');
    if (!r) throw new Error('not registered as faculty');
    const cid = String(b.creative_id || '');
    const cr = readTab_('creatives').find(c => c.creative_id === cid && c.institution !== 'REMOVED');
    if (!cr) throw new Error('unknown task');
    const mine = readTab_('faculty').find(f => f.code === r.code) || {};
    if (!taskFor_(cr, mine.institution)) throw new Error('this task is not for your college');
    if (closed_(cr)) throw new Error('This task is closed. It was open for ' + OPEN_DAYS + ' days after ' + nice_(cr.date) + ' and is now marked Not completed.');
    if (b.screenshot && needs_(cr).indexOf('wa_status') < 0) throw new Error('This task needs no Status screenshot. Send only the link of your repost.');
    const ts = now_(), rows = [], all = readTab_('proofs'), done = t => all.some(p => p.code === r.code && p.creative_id === cid && p.type === t && (p.status === 'accepted' || p.status === 'verified'));
    if (b.linkedin_url && done('linkedin')) { if (!b.screenshot) throw new Error('Your LinkedIn proof is already accepted.'); b.linkedin_url = ''; }
    if (b.screenshot && done('wa_status')) { if (!b.linkedin_url) throw new Error('Your Status proof is already accepted.'); b.screenshot = null; }
    if (b.linkedin_url) {
      const url = fullLink_(b.linkedin_url);
      if (!/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/(feed\/update|posts|in\/[^/]+\/recent-activity)\/\S+/i.test(url)) throw new Error('that is not a link to a LinkedIn post. Open your post, click the three dots, then Copy link to post');
      const c = checkLink_(r.code, cr, url, all);
      const w = c.bad ? null : whosePost_(url, r.code, mine.linkedin, cr, /lnkd\.in\/p\//i.test(String(b.linkedin_url)));
      if (w && w.bad) { c.bad = true; c.text = w.text; }
      else if (w && cr.platform === 'linkedin') {                // the college post itself must be inside the repost
        const same = isRepost_(url, cr.asset_url), who = /profile|whose post/.test(w.text) ? w.text : '';
        c.text = [c.text, who, same === true ? '' : same === false ? 'Please check: the college post was not found inside this repost.' : 'Please check the repost: LinkedIn did not show it to the website.'].filter(Boolean).join(' ');
      }
      else if (w && w.text) c.text = [c.text, w.text].filter(Boolean).join(' ');
      const sure = !c.bad && !c.text;
      rows.push({ timestamp: ts, code: r.code, creative_id: cid, type: 'linkedin', value: url, status: c.bad ? 'flagged' : sure ? 'verified' : 'submitted', taken_on: c.on, flag: c.text, checked_by: sure ? 'website' : '' });
    }
    if (b.screenshot && (b.screenshot.data || b.dry)) {             // dry = only tell the person what the check finds, save nothing
      const s = b.screenshot;
      if (!/^image\/(png|jpe?g|webp)$/.test(s.mime || '')) throw new Error('screenshot must be an image');
      const bytes = b.dry ? [] : Utilities.base64Decode(s.data);
      if (bytes.length > 6 * 1024 * 1024) throw new Error('screenshot too large (max 6 MB)');
      const c = checkPhoto_(r.code, cr, s, bytes, all);
      let sure = false;
      if (!c.bad) {                                      // is it today's Status of this very post?
        const words = typeof s.words === 'string' ? s.words.slice(0, 4000) : null;      // read on the person's own device; the words are not stored
        const w = checkWords_(words, cr, media_()[cid], s.match), posted = statusTime_(words || '', c.on), old = oldStatus_(posted, c.on, cr), lent = borrowed_(words || '', r.code, cid, posted, c, s.how, all);
        c.posted = posted;
        if (old) { c.bad = true; c.text = old; }
        else if (lent.bad) { c.bad = true; c.text = lent.text; }
        else if (w.bad) { c.bad = true; c.text = w.text; }
        else {
          if (posted && w.post && /^Please check the date/.test(c.text)) c.text = '';    // WhatsApp's own time answers it
          c.text = [c.text, w.text, lent.text].filter(Boolean).join(' ');
          if (!posted && !c.text) c.text = 'Please check: the time of the Status could not be read.';
          sure = !c.text && w.college && w.post && w.screen;
        }
      }
      if (b.dry) return { ok: true, statuses: [{ type: 'wa_status', status: c.bad ? 'flagged' : sure ? 'accepted' : 'submitted', flag: c.text }] };
      const file = proofFolder_().createFile(Utilities.newBlob(bytes, s.mime, r.code + '_' + cid + '_' + ts.slice(0, 16).replace(/[:T]/g, '-') + '.' + s.mime.split('/')[1]));
      rows.push({ timestamp: ts, code: r.code, creative_id: cid, type: 'wa_status', value: file.getUrl(), status: c.bad ? 'flagged' : sure ? 'accepted' : 'submitted', file_hash: c.hash, look: c.look, taken_on: c.on, flag: c.text, checked_by: sure ? 'website' : '', posted_on: c.posted || '' });
    }
    if (!rows.length) throw new Error('add your LinkedIn link or a Status screenshot');
    locked_(() => {                                               // two people sending the same thing at the same moment: only the first counts
      const now = readTab_('proofs').filter(p => p.status !== 'rejected' && p.status !== 'flagged');
      rows.filter(x => x.status !== 'flagged').forEach(x => { if (now.some(p => p.type === x.type && (x.type === 'linkedin' ? postKey_(p.value) === postKey_(x.value) : p.file_hash === x.file_hash))) throw new Error('This proof was already sent.'); });
      addRows_('proofs', rows);
    });
    return { ok: true, statuses: rows.map(x => ({ type: x.type, status: x.status, flag: x.status === 'flagged' ? x.flag : '' })) };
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
    const order = { '5pm': 1, '7pm': 2, '8pm': 2, 'final': 3, 'morning': 3 };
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
      faculty: fac.map(f => ({ code: f.code, name: f.name, dept: f.dept, institution: f.institution, linkedin: f.linkedin, email: f.email, phone: r.role === 'admin' || r.role === 'hod' ? f.phone : '' })),
      rows: perPerson_(latest),
      actions: actions
    };
    if (r.role === 'admin') {
      out.pending = readTab_('proofs').map(p => Object.assign({ row: p._row }, p)).filter(p => p.status === 'submitted' || p.status === 'flagged').slice(-300);
      out.sure = readTab_('proofs').map(p => Object.assign({ row: p._row }, p)).filter(p => p.checked_by === 'website' && (p.status === 'accepted' || p.status === 'verified') && String(p.timestamp).slice(0, 10) >= day_(-1)).slice(-200).reverse();
      out.creatives = readTab_('creatives').filter(c => c.institution !== 'REMOVED').sort((x, y) => (x.date < y.date ? 1 : -1)).slice(0, 60);
      progress_(out.creatives, fac); out.today = day_(0); out.next_day = taskDay_(); out.ig_read = props.getProperty('IG_READ') || '';
      const md = media_(); out.creatives.forEach(c => c.media = (md[c.creative_id] || []).filter(x => x.kind !== 'strip').map(x => ({ id: x.id, kind: x.kind, name: x.name })));
      out.users = readTab_('users').map(u => ({ email: u.email, name: u.name, role: u.role, institution: u.institution, depts: u.depts }));
    }
    if (r.role === 'admin') out.registrations = readTab_('registrations').filter(x => x.status === 'pending').map(x => Object.assign({ row: x._row }, x));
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
    if (r.role === 'hod' && !r.depts.some(d => same_(d, dept))) throw new Error('not allowed for this department');
    const act = String(b.act || '').trim().slice(0, 80);
    if (!act) throw new Error('choose an action');
    appendRows_('actions', [{
      timestamp: now_(), date: String(b.date || now_().slice(0, 10)).slice(0, 10), by_role: r.role, by_name: me.name + ' <' + me.email + '>',
      dept: dept, target: String(b.target || '').slice(0, 80), action: act, note: String(b.note || '').slice(0, 500),
      institution: r.role === 'admin' ? String(b.institution || '') : r.institution
    }]);
    if (r.role === 'hod' && /on leave/i.test(act)) {               // excused from today's result
      const f = readTab_('faculty').find(x => x.code === String(b.target));
      if (f && canSeeFaculty_(r, f) && !readTab_('leave').some(x => x.code === f.code && x.date === day_(0))) appendRows_('leave', [{ code: f.code, date: day_(0), reason: String(b.note || act).slice(0, 120) }]);
    }
    return { ok: true };
  },

  /** One Status screenshot, so that the administrator sees it on the website without opening Google Drive. */
  proof_photo: (me, b) => {
    requireAdmin_(me);
    const p = readTab_('proofs').find(x => x._row === Number(b.row) && String(x.timestamp) === String(b.ts)), id = p && p.type === 'wa_status' && (String(p.value).match(/\/d\/([\w-]{20,})/) || [])[1];
    if (!id) throw new Error('this photo is not available');
    const f = DriveApp.getFileById(id).getBlob();
    return { mime: /^image\/(png|jpeg|webp)$/.test(f.getContentType()) ? f.getContentType() : 'image/jpeg', data: Utilities.base64Encode(f.getBytes()) };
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
    const p = readTab_('proofs').find(x => x._row === row);
    if (!p || (b.ts && String(p.timestamp) !== String(b.ts))) throw new Error('the list has changed, please refresh');
    const undo = status === 'rejected' && p.checked_by === 'website' && (p.status === 'accepted' || p.status === 'verified');
    if (['submitted', 'flagged'].indexOf(p.status) < 0 && !undo) throw new Error('already checked by someone else, please refresh');
    sh.getRange(row, head.indexOf('status') + 1).setValue(status);
    if (head.indexOf('checked_by') >= 0) sh.getRange(row, head.indexOf('checked_by') + 1).setValue(me.email);
    touched_('proofs');
    return { ok: true };
  },

  /** Admin adds the day's creative. */
  /** PR desk pasted a link: what is in this post? */
  peek_post: (me, b) => {
    requireAdmin_(me);
    let u = (String(b.link || '').replace(/&amp;/g, '&').match(/https:\/\/[^\s"'<>]+/) || [''])[0];
    if (/lnkd\.in\//i.test(u)) u = fullLink_(u);
    return readPost_(u);
  },
  /** One piece of a photo or video of a college post, so that the PR desk's browser can save it with the task. */
  post_file: (me, b) => {
    requireAdmin_(me);
    if (!/^https:\/\/([\w-]+\.)*(cdninstagram\.com|fbcdn\.net|ytimg\.com)\//i.test(b.url || '')) throw new Error('this file cannot be fetched');
    const size = 3 * 1024 * 1024, from = Math.max(0, Number(b.part) || 0) * size, x = UrlFetchApp.fetch(b.url, { muteHttpExceptions: true, headers: { Range: 'bytes=' + from + '-' + (from + size - 1) } }), code = x.getResponseCode();
    if (code !== 200 && code !== 206) throw new Error('the photo or video could not be fetched');
    const H = x.getHeaders(), all = x.getContent(), total = Number((String(H['Content-Range'] || H['content-range'] || '').match(/\/(\d+)/) || [])[1]) || all.length;
    if (total > 45 * 1024 * 1024) throw new Error('the video is larger than 45 MB');
    return { data: Utilities.base64Encode(code === 206 ? all : all.slice(from, from + size)), size: total, parts: Math.ceil(total / size), mime: String(H['Content-Type'] || H['content-type'] || '').split(';')[0] };
  },
  release: (me, b) => {
    requireAdmin_(me);
    const kind = String(b.kind || ''), today = day_(0), date = String(b.date || taskDay_()), inst = String(b.institution || 'ALL'), title = String(b.title || '').split('\n')[0].trim().slice(0, 120), about = String(b.about || '').trim().slice(0, 1500);
    if (['instagram', 'linkedin', 'youtube', 'x', 'photo', 'video', 'other'].indexOf(kind) < 0) throw new Error('choose what you want to give');
    if (inst !== 'ALL' && !Object.prototype.hasOwnProperty.call(INSTITUTIONS, inst)) throw new Error('choose the college');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('choose the date');
    if (date < today) throw new Error('This date is over. Please choose today or a later date.');
    let url = '', platform = 'photo', post = null;
    if (kind === 'photo' || kind === 'video') {
      if (!b.with_files) throw new Error('choose the ' + kind + ' first');
      if (title.length < 4) throw new Error('type a short title');
      url = SITE;
    } else {
      url = (String(b.link || '').replace(/&amp;/g, '&').match(/https?:\/\/[^\s"'<>]+/) || [''])[0];
      if (!url) throw new Error('paste the link of the post');
      if (/lnkd\.in\//i.test(url)) url = fullLink_(url);
      platform = platform_(url) || '';
      if (kind === 'instagram' && !/instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv|share)\/[\w-]+/i.test(url)) throw new Error('This is not the link of an Instagram post. Open the post in Instagram, tap Share, then Copy link.');
      if (!/^https:/i.test(url)) throw new Error('the link must start with https://');
      if (kind === 'linkedin' && !/linkedin\.com\/(posts|feed\/update|embed\/feed\/update|pulse|events)\//i.test(url)) throw new Error('This is not the link of a LinkedIn post. Open the post, click the three dots, then Copy link to post.');
      if (kind === 'youtube' && !/(?:[?&]v=|youtu\.be\/|\/shorts\/|\/live\/)[\w-]{11}/.test(url)) throw new Error('This is not the link of a YouTube video. Open the video, press Share, then Copy link.');
      if (kind === 'x' && !/\/status\/\d+/.test(url)) throw new Error('This is not the link of a post on X. Open the post, press Share, then Copy link.');
      if (platform) post = { timestamp: now_(), date: today, institution: inst, platform: platform, url: url, caption: title, about: about, by: me.email };
      const emb = url.match(/linkedin\.com\/embed\/feed\/update\/(urn:li:\w+:\d+)/);
      if (emb) url = 'https://www.linkedin.com/feed/update/' + emb[1] + '/';
    }
    const made = locked_(() => {
      const have = readTab_('creatives'), ids = {}; have.forEach(c => ids[String(c.creative_id).toLowerCase()] = 1);
      const twin = platform === 'photo' ? null : have.find(c => c.institution !== 'REMOVED' && postKey_(c.asset_url) === postKey_(url));
      if (twin) throw new Error('This post is already a task: "' + twin.title + '", ' + nice_(twin.date) + '.');
      let id = String(b.id || '').trim();
      if (id && !b.auto) { if (!/^[a-z0-9_-]{2,20}$/i.test(id)) throw new Error('short ID: 2 to 20 letters or digits, without spaces'); if (ids[id.toLowerCase()]) throw new Error('that short ID is already used'); }
      else { const pre = { instagram: 'ig', linkedin: 'li', youtube: 'yt', x: 'x', photo: 'ph', video: 'vd' }[kind] || 'ln'; let n = 1; do { id = pre + date.slice(5).replace('-', '') + '-' + n++; } while (ids[id]); }
      const label = { instagram: 'Instagram', youtube: 'YouTube', linkedin: 'LinkedIn', x: 'X', facebook: 'Facebook' }[platform] || 'college';
      const row = { creative_id: id, date: date, title: title || 'New ' + label + ' post', asset_url: url, linkedin_post_url: platform === 'linkedin' ? url : '', institution: inst, platform: platform, added: today, about: about };
      appendRows_('creatives', [row]);
      if (post) appendRows_('posts', [post]);
      return row;
    });
    return { ok: true, id: made.creative_id, title: made.title, mailed: b.with_files ? 0 : tellNew_([made]) };
  },

  /** PR desk takes back a task that was released by mistake. The row stays in the sheet, but nobody sees it and it is not counted. */
  remove_task: (me, b) => {
    requireAdmin_(me);
    const c = readTab_('creatives').find(x => x.creative_id === String(b.id) && x.institution !== 'REMOVED');
    if (!c) throw new Error('this task was already removed');
    setCells_('creatives', c._row, { date: '', institution: 'REMOVED' });
    return { ok: true };
  },

  add_creative: (me, b) => {
    requireAdmin_(me);
    const id = String(b.id || '').trim();
    if (!/^[a-z0-9_-]{2,20}$/i.test(id)) throw new Error('creative ID: 2-20 letters, digits, - or _');
    if (readTab_('creatives').some(c => c.creative_id === id)) throw new Error('that creative ID is already used');
    const date = String(b.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date must be YYYY-MM-DD');
    appendRows_('creatives', [{ creative_id: id, date: date, title: String(b.title || '').slice(0, 120), asset_url: String(b.asset || ''), linkedin_post_url: b.linkedin ? fullLink_(b.linkedin) : '', institution: String(b.institution || 'ALL'), platform: '', added: date < day_(0) ? date : day_(0) }]);
    return { ok: true, mailed: date === day_(0) ? tellNew_(todays_().filter(c => c.creative_id === id)) : 0 };
  },

  /** Admin adds or updates a principal / HoD / admin account. */
  save_user: (me, b) => {
    requireAdmin_(me);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error('enter a valid email');
    const role = String(b.role || '').toLowerCase();
    if (['admin', 'principal', 'hod'].indexOf(role) < 0) throw new Error('role must be admin, principal or hod');
    const rec = { email: email, name: String(b.name || ''), role: role, institution: String(b.institution || ''), depts: list_(b.depts, true).map(d => dept_(b.institution, d)).join(',') };
    const sh = sheet_('users');
    const rows = readTab_('users');
    const old = rows.find(u => String(u.email).toLowerCase() === email && String(u.role).toLowerCase() === role);
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    if (old) { sh.getRange(old._row, 1, 1, head.length).setValues([head.map(h => rec[h] === undefined ? '' : safe_(rec[h]))]); touched_('users'); }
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
  if (!readTab_('creatives').some(r => r.creative_id === creative)) return json_({ ok: false });
  appendRows_('clicks', [{ timestamp: now_(), code: code, creative_id: creative, visitor: String(p.v || '').slice(0, 40) }]);
  const cr = readTab_('creatives').find(r => r.creative_id === creative);
  return json_({ ok: true, target: !cr ? null : byFile_(cr) ? SITE : cr.asset_url });
}

/* ------------------------------------------------------------------ Google Form (kept for faculty who prefer it) */

function onProofSubmit(e) {
  const v = e.namedValues;
  const pick = k => (v[k] && v[k][0]) || '';
  const code = pick('Faculty code').toUpperCase().trim();
  const creative = pick('Creative ID').trim();
  const rows = [];
  if (pick('LinkedIn post or comment link')) {
    let url = pick('LinkedIn post or comment link').trim(); try { url = fullLink_(url); } catch (e) { console.error(e.message); }
    const valid = /^https:\/\/(www\.)?linkedin\.com\/(feed\/update|posts)\//.test(url);
    const reused = readTab_('proofs').some(r => r.value === url);
    rows.push({ timestamp: now_(), code, creative_id: creative, type: 'linkedin', value: url, status: valid && !reused ? 'submitted' : 'rejected' });
  }
  if (pick('WhatsApp Status screenshot')) {
    rows.push({ timestamp: now_(), code, creative_id: creative, type: 'wa_status', value: pick('WhatsApp Status screenshot'), status: 'flagged', flag: 'Sent through the old Google Form, so the photo was not checked for date or repeats.' });
  }
  appendRows_('proofs', rows);
}

/* ------------------------------------------------------------------ helpers */

/** Is this the college post of this task, on a WhatsApp Status? Uses the words found in the picture, the title, the share link, and the photos of the task. */
function checkWords_(text, cr, media, match) {
  const pics = (media || []).filter(m => m.kind === 'photo'), at = m => Number((match || {})[m.id]) || 0, strips = (media || []).filter(m => m.kind === 'strip');
  const film = (media || []).some(m => m.kind === 'video') && !(strips.length && strips.every(m => (match || {})[m.id] != null));   // a video that could not be compared
  const read = text !== null, flat = String(text || '').toLowerCase().replace(/[^a-z0-9]/g, ''), words = String(text || '').toLowerCase().split(/[^a-z0-9]+/);
  const has = w => words.indexOf(w) >= 0 || (w.length > 5 && flat.indexOf(w) >= 0), part = list => (list.length ? list.filter(has).length / list.length : 0);
  const list = m => { const l = titleWords_(m.words).filter(w => !/^(engineering|autonomous|affiliated|approved|university|arts|science|kannigaipair|chennai)$/.test(w)); return l.length >= 3 ? l : []; };
  const want = titleWords_(cr.title), poster = Math.max(0, ...pics.map(m => part(list(m))));
  // Posters of one college often share a design. So if a photo of the task has words, some of them must be in the screenshot too.
  const plain = words.filter(w => /^[a-z]{5,}$/.test(w) && !/^(status|today|yesterday|institute|engineering|college|arts|science|research274|github|outreach|tracker)$/.test(w)).length < 3;   // hardly any words could be read
  const same = strips.some(m => at(m) >= 0.9) || pics.some(m => at(m) >= 0.97 || (at(m) >= 0.92 && plain) || (at(m) >= 0.8 && (!list(m).length || part(list(m)) >= 0.4 || part(want) >= 0.5)));
  const college = same || poster >= 0.6 || /jnn|kjn/.test(flat) || flat.indexOf('research274') >= 0;
  const post = same || poster >= 0.5 || flat.indexOf(String(cr.creative_id).toLowerCase().replace(/[^a-z0-9]/g, '')) >= 0 || (want.length > 0 && part(want) >= 0.5);
  // The owner sees "You" or "My status" above the time. A Status of somebody else shows that person's name there.
  const time = '(?:today|yesterday|just now|\\d{1,2}\\s*(?:m|min|mins|minutes?|h|hours?)\\s*ago|\\d{1,2}[:.]\\d{2})', screen = new RegExp('\\b(?:my status|you)\\b[\\s\\S]{0,30}?\\b' + time, 'i').test(text || ''), any = new RegExp('\\b' + time, 'i').test(text || '');
  const out = (bad, t) => ({ bad: bad, text: t, college: college, post: post, screen: screen });
  if (!read && !same) return out(false, 'Please check the picture: its words could not be read automatically.');
  if (!college) return out(true, 'Not a college post. The name J.N.N was not found in the screenshot.');
  if (!post && (want.length || pics.length) && !film) return out(true, 'Not this post. The title "' + cr.title + '"' + (pics.length ? ' or its photo' : '') + ' was not found. This may be another or an older college post. If it is the right post, add its title as the caption of your Status.');
  if (!post) return out(false, 'Please check: J.N.N is in the picture, but the website could not tell which post it is.');
  if (!screen) return out(false, any ? 'Please check: "You" or "My status" is not at the top, so this may be the Status of another person.' : 'Please check: the name and time that WhatsApp shows at the top of a Status were not found.');
  return out(false, '');
}
function mediaFolder_() {
  const id = props.getProperty('MEDIA_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  const f = DriveApp.createFolder('JNN Outreach Tracker - Photos and videos to share');
  props.setProperty('MEDIA_FOLDER_ID', f.getId());
  return f;
}
/** Complete photos and videos of each task: { creative_id: [{ id, kind, parts, name, mime, size, words }] } */
function media_() {
  const by = {}, out = {};
  readTab_('media').forEach(x => { if (x.creative_id === 'removed') return; const m = by[x.media_id] = by[x.media_id] || { id: x.media_id, cid: x.creative_id, kind: x.kind, parts: Number(x.parts), name: x.name, mime: x.mime, size: Number(x.size), words: x.words, got: {} }; m.got[x.part] = 1; });
  Object.keys(by).forEach(k => { const m = by[k]; if (Object.keys(m.got).length === m.parts) (out[m.cid] = out[m.cid] || []).push(m); });
  return out;
}
/** When WhatsApp says the Status was put up ("Today at 13:19", "Yesterday, 6:05 pm"), as yyyy-MM-dd HH:mm. */
function statusTime_(text, on) {
  const ago = String(text).match(/\b(just now|(\d{1,2})\s*(m|min|mins|minutes?|h|hours?)\s*ago)\b/i);
  if (ago && on && on.length > 10) return Utilities.formatDate(new Date(new Date(on.replace(' ', 'T') + ':00+05:30').getTime() - Number(ago[2] || 0) * (/^h/i.test(ago[3] || '') ? 36e5 : 6e4)), TZ, "yyyy-MM-dd'T'HH:mm:ssXXX").slice(0, 16).replace('T', ' ');
  // Small letters are sometimes read a little wrong ("Vesteday 0915"). Any sign of "yesterday" counts first.
  const y = String(text).match(/\b([yv]es\w{0,3}day)\b[\s,.]*(?:a[tlr])?\s*o?(\d{1,2})\s*[:.]?\s*(\d{2})\s*([ap])?\.?\s*m?/i);
  const m = y || String(text).match(/\b(today)\b[\s,.]*(?:at)?\s*(\d{1,2})\s*[:.]?\s*(\d{2})\b\s*([ap])?\.?\s*m?/i);
  if (!m || Number(m[2]) > 23 || Number(m[3]) > 59) return '';
  let h = Number(m[2]) % (m[4] ? 12 : 24); if (/p/i.test(m[4] || '')) h += 12;
  const base = new Date((on ? on.slice(0, 10) : day_(0)) + 'T12:00:00+05:30').getTime() - (y ? 864e5 : 0);
  return Utilities.formatDate(new Date(base), TZ, 'yyyy-MM-dd') + ' ' + ('0' + h).slice(-2) + ':' + m[3];
}
/** Is it the screenshot of a colleague? Looks at the personal code in the link, and at the same picture with the same Status time. */
function borrowed_(text, code, cid, posted, c, how, all) {
  const m = String(text).toLowerCase().replace(/\s/g, '').match(/[?&]f=([a-z]{2,6}\d{2,5})(?!\d)/), ms = v => new Date(v.replace(' ', 'T') + ':00+05:30').getTime();
  if (m && m[1].toUpperCase() !== code && readTab_('faculty').some(f => f.code === m[1].toUpperCase())) return { bad: true, text: 'Not your Status. The link in this picture belongs to another person.' };
  const twin = all.find(p => p.type === 'wa_status' && p.code !== code && p.creative_id === cid && p.status !== 'rejected' && lookGap_(p.look, c.look) <= 10 && (!posted || !p.posted_on || Math.abs(ms(p.posted_on) - ms(posted)) <= 6e4));
  if (!twin) return { bad: false, text: '' };
  if (posted && twin.posted_on && how === 'file') return { bad: true, text: 'Repeated photo. It is the same as the screenshot that ' + twin.code + ' sent.' };
  return { bad: false, text: 'Please check: it looks the same as the screenshot sent by ' + twin.code + '.' };
}
/** Compares WhatsApp's own time with the date of the photo and with the clock. Returns a reason if the photo is old. */
function oldStatus_(posted, on, cr) {
  if (!posted) return '';
  const ms = v => new Date(v.replace(' ', 'T') + ':00+05:30').getTime(), t = posted.slice(11), from = cr.added || cr.date;
  if (posted.slice(0, 10) < from) return 'Old photo. This Status was put up on ' + nice_(posted) + ', but this task is of ' + nice_(from) + '.';
  if (ms(posted) > Date.now() + 18e4) return 'Old photo. WhatsApp shows ' + t + ' in the picture, but that time has not come yet today.';
  if (on.length > 10 && ms(posted) > ms(on) + 18e4) return 'Old photo. WhatsApp shows ' + t + ' in the picture, but the photo was made at ' + on.slice(11) + '.';
  return '';
}
/** Whose LinkedIn post is it, and is it about the college? No text = the website accepts it. made = the link came from LinkedIn's own Copy link button, so the post exists. */
function whosePost_(url, code, profile, cr, made) {
  const low = v => { try { return decodeURIComponent(String(v || '')).toLowerCase(); } catch (e) { return String(v || '').toLowerCase(); } };
  const slug = v => (low(v).match(/linkedin\.com\/in\/([^\/?#]+)/) || [])[1] || '', m = low(url).match(/linkedin\.com\/posts\/([^_\/?#]+)_([^\/?#]*)/);
  if (!m) return { bad: false, text: 'Please check: this link does not show whose post it is.' };
  if (m[1] !== slug(profile)) {
    const f = readTab_('faculty').find(x => x.code !== code && slug(x.linkedin) === m[1]);
    return f ? { bad: true, text: 'Not your post. This LinkedIn post belongs to ' + f.name + '.' } : { bad: false, text: 'Please check: the post is from the LinkedIn profile "' + m[1] + '", which is not the profile saved for this person.' };
  }
  const about = m[2].replace(/-(activity|share|ugcpost)-\d.*$/, '');
  if (!/jnn|kjn|j-n-n|k-j-n/.test(about) && !titleWords_(cr.title).some(w => about.split('-').indexOf(w) >= 0)) return { bad: false, text: 'Please check: the link does not show that the post is about the college.' };
  return { bad: false, text: made ? '' : 'Please open the link once. It was not made with the Copy link button of LinkedIn.' };
}
function titleWords_(t) { return [...new Set(String(t).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3 && !/^(from|with|this|that|your|post|video|photo|college|institute|share|newest|page|instagram|linkedin|facebook|youtube)$/.test(w)))]; }
function proofFolder_() {
  const id = props.getProperty('PROOF_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  const f = DriveApp.createFolder('JNN Outreach Tracker - Status screenshots');
  props.setProperty('PROOF_FOLDER_ID', f.getId());
  return f;
}

function sheet_(tab) {
  const book = SpreadsheetApp.getActive();
  let sh = book.getSheetByName(tab);
  if (!sh && NEW_TABS[tab]) {
    sh = book.insertSheet(tab, book.getSheets().length);
    sh.getRange(1, 1, 1, NEW_TABS[tab].length).setValues([NEW_TABS[tab]]);
    sh.getRange(1, 1, sh.getMaxRows(), NEW_TABS[tab].length).setNumberFormat('@');   // plain text: dates and phone numbers stay as typed
  }
  if (!sh) throw new Error('missing tab: ' + tab);
  return sh;
}

/* Quick reading. Opening the sheet takes 0.2 to 0.5 seconds for every tab, so its tabs are also kept in Google's fast memory.
   Only requests that just show something read from there (FAST). Everything that writes, and every timer, reads the sheet itself.
   Each tab has a version mark that changes with every write, so an old copy is never shown after a change by the website.
   Changes typed into the sheet are noticed by onEdit; other outside changes within 15 minutes, when jobSync fills the memory again. */
const QUICK_TABS = ['users', 'faculty', 'creatives', 'proofs', 'clicks', 'shares', 'leave', 'status', 'actions', 'media', 'registrations', 'posts', 'li_checks'];
const QUICK_OPS = ['me', 'open', 'faculty_home', 'dashboard', 'activity', 'feed', 'media', 'share_counts', 'submit_proof', 'proof_photo'];
let FAST = false, STORE = null, RAW = {};
function newMark_() { return Utilities.getUuid().slice(0, 8); }
function touched_(tab) { delete RAW[tab]; if (STORE) delete STORE['T_' + tab]; if (LOCKED) { TOUCHED[tab] = 1; return; } SpreadsheetApp.flush(); CacheService.getScriptCache().put('V_' + tab, newMark_(), 21600); STORE = null; }
let TOUCHED = {};
function keep_(tab, mark, values) {
  let t = JSON.stringify(values);
  if (t.length > 30000) t = 'z' + Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(t)).getBytes());
  if (t.length < 95000) CacheService.getScriptCache().put('T_' + tab, mark + '|' + t, 1800);      // a very long tab is simply read from the sheet
}
function values_(tab) {
  if (!FAST || LOCKED) return sheet_(tab).getDataRange().getDisplayValues();
  if (RAW[tab]) return RAW[tab].slice();
  let mark = '';
  try {
    if (!STORE) STORE = CacheService.getScriptCache().getAll(QUICK_TABS.reduce((a, t) => a.concat('T_' + t, 'V_' + t), []));
    mark = STORE['V_' + tab] || ''; const t = STORE['T_' + tab] || '';
    if (mark && t.slice(0, 9) === mark + '|') { const x = t.slice(9); RAW[tab] = JSON.parse(x[0] === 'z' ? Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(x.slice(1)), 'application/x-gzip')).getDataAsString() : x); return RAW[tab].slice(); }
    if (!mark && QUICK_TABS.indexOf(tab) >= 0) { mark = newMark_(); CacheService.getScriptCache().put('V_' + tab, mark, 21600); STORE['V_' + tab] = mark; }
  } catch (e) { mark = ''; }
  const v = sheet_(tab).getDataRange().getDisplayValues();
  RAW[tab] = v; if (mark) try { keep_(tab, mark, v); } catch (e) { /* only slower */ }
  return v.slice();
}
/** Reads all tabs once and keeps them ready, so that the first person after a quiet time does not wait. */
function warm_() {
  const c = CacheService.getScriptCache();
  QUICK_TABS.forEach(t => { try { const m = newMark_(); c.put('V_' + t, m, 21600); keep_(t, m, sheet_(t).getDataRange().getDisplayValues()); } catch (e) { /* only slower */ } });
}
/** Google calls this when somebody types into the sheet by hand. */
function onEdit(e) { try { CacheService.getScriptCache().put('V_' + e.range.getSheet().getName(), newMark_(), 21600); } catch (x) { /* noticed later */ } }
function readTab_(tab) {
  const values = values_(tab);
  const head = values.shift() || [];
  return values.map((r, n) => {
    const o = {}; head.forEach((h, i) => { if (h) o[h] = r[i]; });
    Object.defineProperty(o, '_row', { value: n + 2, enumerable: false });  // real row in the sheet
    return r.join('') === '' ? null : o;
  }).filter(Boolean);
}

const EXTRA = { creatives: ['institution', 'platform', 'added', 'about'], proofs: ['file_hash', 'look', 'taken_on', 'flag', 'checked_by', 'posted_on'] };
/** Adds rows. One request at a time, so that two people who send at the same moment never overwrite each other. */
function appendRows_(tab, rows) { if (rows.length) locked_(() => addRows_(tab, rows)); }
function addRows_(tab, rows) {
  const sh = sheet_(tab);
  if (EXTRA[tab]) {
    const h0 = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], add = EXTRA[tab].filter(c => h0.indexOf(c) < 0);
    if (add.length) sh.getRange(1, h0.length + 1, 1, add.length).setValues([add]);
  }
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const data = rows.map(o => head.map(h => (o[h] === undefined ? '' : safe_(o[h]))));
  if (sh.getMaxRows() - sh.getLastRow() < data.length) sh.insertRowsAfter(sh.getMaxRows(), data.length + 500);
  sh.getRange(sh.getLastRow() + 1, 1, data.length, head.length).setValues(data);
  touched_(tab);
}

/** Text typed by people must never run as a sheet formula. */
function safe_(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }
function list_(s, keepCase) { return String(s || '').split(',').map(x => keepCase ? x.trim() : x.trim().toLowerCase()).filter(Boolean); }
function hex_(bytes) { return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join(''); }
function now_() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss'+05:30'"); }
function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }

/* ------------------------------------------------------------------ daily checks and emails */

/** Timers call these. They always save the results; emails go out only while EMAILS_ON is yes. */
function jobFeed() {
  if (!working_()) return;
  const day = day_(0);
  if (props.getProperty('DIGEST_DAY') === day) return;            // never twice a day
  jobSync();                                                       // a task only for a real new post: on a day without one there is no task and no email
  props.setProperty('DIGEST_DAY', day);
  if (!emailsOn_()) return;
  const c = todays_();
  people_().filter(p => p.code).forEach(p => { const mine = c.filter(x => taskFor_(x, p.institution)); if (mine.length) { const m = digest_(p, [], mine); send_(p.email, m.subject, m.html); } });
}
function job5pm() { if (working_()) runCheck_('5pm', day_(0)); }
function job7pm() { if (working_()) runCheck_('7pm', day_(0)); }
function jobFinal() { if (working_()) runCheck_('final', day_(0)); }
function emailsOn_() { return props.getProperty('EMAILS_ON') === 'yes'; }
function working_() { return Utilities.formatDate(new Date(), TZ, 'u') !== '7'; }                       // not on Sunday
function real_(email) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && !/@example\.(org|com)$/i.test(email); }

function people_() {
  const seen = {}, out = [];
  readTab_('faculty').forEach(f => { const e = String(f.email).toLowerCase(); if (real_(e) && !seen[e]) { seen[e] = 1; out.push({ email: e, name: f.name, code: f.code, institution: f.institution }); } });
  readTab_('users').map(u => ({ email: String(u.email).toLowerCase(), name: u.name, code: '' })).concat(list_(props.getProperty('ADMIN_EMAILS') || 'vc@jnn.edu.in,research@jnn.edu.in').map(e => ({ email: e, name: '', code: '' })))
    .forEach(p => { if (real_(p.email) && !seen[p.email]) { seen[p.email] = 1; out.push(p); } });
  return out;
}
function todays_() { const d = day_(0); return readTab_('creatives').filter(c => c.date === d); }
function feedNew_() { const since = day_(Utilities.formatDate(new Date(), TZ, 'u') === '1' ? -2 : -1); return feed_().filter(x => x.date >= since); }
function h_(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
/** What to do for one task, in a line. */
function todo_(c) {
  return byFile_(c) ? 'Open the website, share the photo or video on WhatsApp, put it on your Status, and create a LinkedIn post with it.' : c.platform === 'linkedin' ? 'Repost it on LinkedIn with your thoughts, and share the link on WhatsApp.' : 'Share the link on WhatsApp, put the post on your Status, and create a LinkedIn post.';
}
function link_(cid, code) { return (props.getProperty('SITE_URL') || SITE) + 'r/?c=' + encodeURIComponent(cid) + '&f=' + encodeURIComponent(code); }
function mail_(name, inner) {
  return '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1E2430;max-width:600px;margin:auto"><div style="background:#9E1B32;color:#fff;padding:16px 20px;font-size:18px;font-weight:bold">J.N.N Outreach</div>' +
    '<div style="padding:20px;border:1px solid #E4E1DA;border-top:0"><p>Dear ' + h_(name || 'colleague') + ',</p>' + inner +
    '<p><a href="' + SITE + '" style="background:#9E1B32;color:#fff;padding:10px 16px;text-decoration:none;border-radius:6px;display:inline-block">Open J.N.N Outreach</a></p><p style="color:#5D6675">PR Desk, J.N.N Group of Institutions</p></div></div>';
}
function digest_(p, items, creatives) {
  const label = { instagram: 'Instagram', linkedin: 'LinkedIn', x: 'X', youtube: 'YouTube', facebook: 'Facebook' };
  let s = '';
  if (creatives.length) s += '<p>Please finish these tasks <b>before 7:30 pm</b>. The website has the ready text, the photos and your share links. Send your proof there too. Old or repeated photos are flagged.</p><h3>Your tasks</h3><ul>' + creatives.map(c => '<li><b>' + h_(c.title) + '</b><br>' + todo_(c) + (p.code && !byFile_(c) ? '<br>Your share link: <a href="' + link_(c.creative_id, p.code) + '">' + link_(c.creative_id, p.code) + '</a>' : '') + '<br>Finish by 7:30 pm, ' + nice_(c.date) + (c.linkedin_post_url && c.platform !== 'linkedin' ? '<br><a href="' + h_(c.linkedin_post_url) + '">College LinkedIn post</a>' : '') + '</li>').join('') + '</ul>';
  PAGES.filter(pg => !p.code || taskFor_(pg, p.institution)).forEach(pg => {
    const mine = items.filter(x => x.institution === pg.institution).slice(0, 8), full = pages_().find(x => x.institution === pg.institution);
    s += '<h3>' + h_(INSTITUTIONS[pg.institution]) + '</h3>' + (mine.length ? '<ul>' + mine.map(x => '<li>' + label[x.platform] + ': <a href="' + h_(x.url) + '">' + h_(x.caption || 'New post') + '</a></li>').join('') + '</ul>' : '') +
      '<p>See today\'s posts: ' + ['instagram', 'linkedin', 'x', 'youtube'].filter(k => full[k]).map(k => '<a href="' + full[k] + '">' + label[k] + '</a>').join(' &middot; ') + '</p>';
  });
  return { subject: 'Today\'s tasks: ' + creatives.length + (creatives.length === 1 ? ' post' : ' posts') + ' to share, ' + Utilities.formatDate(new Date(), TZ, 'd MMM yyyy'), html: mail_(p.name, s) };
}
const MAIL_FROM = 'research@jnn.edu.in', MAILS_A_DAY = 1500;
/** How many emails the website may still send today. Kept below Gmail's own limit so that the account stays usable by hand. */
function mailsLeft_() { const x = JSON.parse(props.getProperty('MAILS') || '{}'); return MAILS_A_DAY - (x.day === day_(0) ? x.n : 0); }
/** One email from the Gmail of research@jnn.edu.in. The colleges' domains refuse mail that Apps Script sends by its own route (MailApp). */
function gmailSend_(to, subject, html) {
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+$/.test(String(to))) throw new Error('not one email address: ' + to);
  const b64 = x => Utilities.base64Encode(x, Utilities.Charset.UTF_8);
  const raw = ['From: "J.N.N Outreach" <' + MAIL_FROM + '>', 'To: ' + to, 'Subject: =?UTF-8?B?' + b64(String(subject).replace(/\s+/g, ' ')) + '?=', 'MIME-Version: 1.0', 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html).replace(/(.{76})/g, '$1\r\n')].join('\r\n');
  Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(raw) }, 'me');
  props.setProperty('MAILS', JSON.stringify({ day: day_(0), n: MAILS_A_DAY - mailsLeft_() + 1 }));
}
function send_(to, subject, html) {
  let via = 'email';
  try { if (mailsLeft_() < 1) throw new Error('daily email limit reached'); gmailSend_(to, subject, html); }
  catch (e) { via = 'failed: ' + e.message; }
  try { appendRows_('outbox', [{ run_at: now_(), date: day_(0), slot: '', mode: 'apps-script', to: to, via: via, subject: subject, body: '' }]); } catch (e) { /* log only */ }
  if (via !== 'email' && /^\[TEST\]/.test(subject)) throw new Error(via);
}

/** For every task: who finished all three parts, and how many are waiting for the PR desk. */
function progress_(list, fac) {
  const st = {}, clicked = {}, sent = {}, away = {};
  readTab_('leave').forEach(x => away[x.code + '|' + x.date] = 1);
  readTab_('proofs').forEach(p => { const k = p.code + '|' + p.creative_id + '|' + p.type; if (st[k] !== 'accepted' && st[k] !== 'verified') st[k] = String(p.status).trim().toLowerCase(); });
  readTab_('clicks').forEach(c => clicked[c.code + '|' + c.creative_id] = 1);
  readTab_('shares').forEach(c => sent[c.code + '|' + c.creative_id] = 1);
  list.forEach(c => {
    c.done = []; c.missed = []; c.waiting = 0; c.total = 0; c.closed = closed_(c);
    fac.forEach(f => {
      if (!taskFor_(c, f.institution)) return;
      c.total++;
      const k = f.code + '|' + c.creative_id, two = needs_(c).filter(t => t !== 'wa_share').map(t => st[k + '|' + t]), sure = x => x === 'accepted' || x === 'verified';
      const shared = sent[k] || (!byFile_(c) && clicked[k]);
      if (shared && two.every(sure)) c.done.push(f.name || f.code);
      else if (shared && two.every(x => sure(x) || x === 'submitted')) c.waiting++;
      else if (c.closed && !away[f.code + '|' + c.date]) c.missed.push(f.name || f.code);
    });
  });
}

/** Works out each person's result for one day (the same rules as tracker/checker.py). */
function evaluate_(day) {
  const until = day + 'T' + DEADLINE;
  const creatives = readTab_('creatives').filter(c => c.date === day), leave = {}, proof = {}, clicks = {}, last = {}, sent = {}, out = [];
  readTab_('shares').forEach(x => { if (String(x.timestamp).slice(0, 16) <= until) sent[x.code + '|' + x.creative_id] = 1; });
  readTab_('leave').forEach(x => { if (x.date === day) leave[x.code] = 1; });
  readTab_('proofs').sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1)).forEach(p => {
    const k = p.code + '|' + p.creative_id + '|' + p.type;
    if (String(p.timestamp).slice(0, 16) <= until && proof[k] !== 'accepted' && proof[k] !== 'verified') proof[k] = String(p.status).trim().toLowerCase();
  });
  readTab_('clicks').filter(c => String(c.timestamp).slice(0, 16) <= until).sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1)).forEach(c => {
    const k = c.code + '|' + c.creative_id, v = k + '|' + c.visitor, t = new Date(c.timestamp).getTime(), prev = last[v]; last[v] = t;
    if (!(prev && t - prev < 6e5)) clicks[k] = (clicks[k] || 0) + 1;
  });
  const fac = readTab_('faculty');
  creatives.forEach(c => fac.forEach(f => {
    if (!taskFor_(c, f.institution)) return;
    const k = f.code + '|' + c.creative_id, n = clicks[k] || 0;
    const st = { linkedin: proof[k + '|linkedin'], wa_share: (sent[k] || (!byFile_(c) && n)) ? 'verified' : '', wa_status: proof[k + '|wa_status'] }, t = needs_(c);
    const ok = x => x === 'verified' || x === 'accepted', missing = t.filter(x => !ok(st[x]) && st[x] !== 'submitted');
    const result = leave[f.code] ? 'exempt' : t.every(x => ok(st[x])) ? 'complete' : !missing.length ? 'pending_check' : missing.length === t.length ? 'nothing_done' : 'partial';
    out.push({ f: f, c: c, clicks: n, missing: result === 'exempt' ? [] : missing, result: result });
  }));
  return out;
}

function runCheck_(slot, day) {
  if (readTab_('status').some(x => x.date === day && x.slot === slot)) return 0;   // never twice
  const res = evaluate_(day);
  if (!res.length) return 0;
  appendRows_('status', res.map(x => ({ date: day, slot: slot, code: x.f.code, creative_id: x.c.creative_id, result: x.result, missing: x.missing.join(' '), clicks: x.clicks })));
  if (slot === 'final') { if (props.getProperty('REPORTS_ON') === 'yes') reports_('final', day, res); return res.length; }
  if (!emailsOn_()) return res.length;
  const by = {}; res.filter(x => x.missing.length && real_(x.f.email)).forEach(x => (by[x.f.code] = by[x.f.code] || []).push(x));
  Object.keys(by).forEach(k => { const f = by[k][0].f;
    send_(f.email, (slot === '7pm' ? 'Last reminder' : 'Reminder') + ': please finish your outreach tasks by 7:30 pm', mail_(f.name, '<p>These tasks are still open. Please finish them <b>before 7:30 pm today</b>. After that the result goes to your Principal and the management.</p>' + by[k].map(x => '<p><b>' + h_(x.c.title) + '</b><br>Still pending: ' + x.missing.map(m => TASK_LABEL[m]).join(', ') + '.' + (byFile_(x.c) ? '' : '<br>Your share link: <a href="' + link_(x.c.creative_id, f.code) + '">' + link_(x.c.creative_id, f.code) + '</a>') + '</p>').join(''))); });
  if (slot === '5pm') reports_('5pm', day, res);
  return res.length;
}

const CELL_ = 'style="border:1px solid #E4E1DA;padding:7px 9px;text-align:left;vertical-align:top"';
function table_(head, rows) { return '<table style="border-collapse:collapse;width:100%;font-size:14px;margin:10px 0"><tr>' + head.map(x => '<th ' + CELL_.replace('style="', 'style="background:#F6F1E6;') + '>' + h_(x) + '</th>').join('') + '</tr>' + rows.map(r => '<tr>' + r.map(x => '<td ' + CELL_ + '>' + h_(x) + '</td>').join('') + '</tr>').join('') + '</table>'; }
function steps_(title, list) { return '<h3>' + title + '</h3><ol>' + list.map(x => '<li style="margin-bottom:6px">' + x + '</li>').join('') + '</ol>'; }

/** 5 pm: each HoD gets the open names of the department. After 7:30 pm: Principals and administrators get the day's result. */
function reports_(slot, day, res) {
  const fac = {}; res.forEach(x => fac[x.f.code] = x.f);
  const people = perPerson_(res.map(x => ({ code: x.f.code, result: x.result, missing: x.missing.join(' '), clicks: x.clicks }))).map(x => Object.assign({ f: fac[x.code] }, x)).filter(x => x.result !== 'exempt');
  const acts = readTab_('actions').filter(a => a.date === day && a.by_role === 'hod');
  const sum = l => ({ all: l.length, done: l.filter(x => x.result === 'complete').length, wait: l.filter(x => x.result === 'pending_check').length, open: l.filter(x => x.result === 'partial' || x.result === 'nothing_done') });
  const need = x => x.missing.split(' ').filter(Boolean).map(m => TASK_LABEL[m]).join(', ');
  const users = readTab_('users').map(u => ({ email: String(u.email).toLowerCase(), role: String(u.role).toLowerCase(), name: u.name, institution: String(u.institution).trim(), depts: list_(u.depts, true) }));
  const line = (t, when) => '<p>' + when + ', <b>' + t.done + ' of ' + t.all + '</b> faculty have finished. ' + (t.wait ? t.wait + ' have sent everything and wait for the PR desk. ' : '') + '<b>' + t.open.length + '</b> ' + (t.open.length === 1 ? 'is' : 'are') + ' still open.</p>';
  if (slot === '5pm') {
    users.filter(u => u.role === 'hod' && real_(u.email)).forEach(u => {
      const t = sum(people.filter(x => canSeeFaculty_(u, x.f))); if (!t.all) return;
      send_(u.email, 'Your department at 5 pm: ' + t.open.length + ' to follow up', mail_(u.name, line(t, 'At 5 pm') + (t.open.length ? table_(['Faculty', 'Still pending', 'Mobile'], t.open.slice(0, 80).map(x => [x.f.name, need(x), x.f.phone])) +
        steps_('What to do before 7:30 pm', ['Call or message each person in the table.', 'If someone is on leave or on duty, choose "Marked as on leave / on duty" on the website. That person is then left out of today\'s result.', 'Open the website, go to <b>Overview</b>, click <b>Record</b> beside the name and note what you did. Your Principal can see it.']) : '<p>Everyone in your department has sent today\'s tasks. Thank you.</p>')));
    });
    return;
  }
  const group = (l, key) => { const g = {}; l.forEach(x => (g[key(x)] = g[key(x)] || []).push(x)); return Object.keys(g).sort().map(k => [k, sum(g[k]), g[k]]); };
  const followed = (inst, dept) => acts.filter(a => (!inst || a.institution === inst) && (!dept || same_(a.dept, dept))).length;
  users.filter(u => u.role === 'principal' && real_(u.email)).forEach(u => {
    const mine = people.filter(x => canSeeFaculty_(u, x.f)), t = sum(mine); if (!t.all) return;
    send_(u.email, 'Outreach result, ' + nice_(day) + ': ' + t.done + ' of ' + t.all + ' finished', mail_(u.name, line(t, 'By 7:30 pm') +
      table_(['Department', 'Finished', 'Waiting for PR desk', 'Not finished', 'HoD follow-ups'], group(mine, x => x.f.dept).map(g => [g[0], g[1].done + ' of ' + g[1].all, g[1].wait, g[1].open.map(x => x.f.name).join(', ') || 'None', followed(u.institution, g[0])])) +
      steps_('What to do', ['Look for departments with names under "Not finished" and no HoD follow-up.', 'Speak to those HoDs first, not to each faculty member.', 'Open the website, go to <b>HoDs</b>, click <b>Record</b> and note what was agreed. The Vice Chairman can see it.'])));
  });
  const T = sum(people);
  if (T.all) list_(props.getProperty('ADMIN_EMAILS') || 'vc@jnn.edu.in,research@jnn.edu.in').filter(real_).forEach(e =>
    send_(e, 'Outreach result, ' + nice_(day) + ': ' + T.done + ' of ' + T.all + ' finished', mail_('', line(T, 'By 7:30 pm') +
      group(people, x => x.f.institution).map(g => '<h3>' + h_(INSTITUTIONS[g[0]] || g[0]) + ': ' + g[1].done + ' of ' + g[1].all + '</h3>' + table_(['Department', 'Finished', 'Waiting for PR desk', 'Not finished', 'HoD follow-ups'], group(g[2], x => x.f.dept).map(q => [q[0], q[1].done + ' of ' + q[1].all, q[1].wait, q[1].open.length, followed(g[0], q[0])]))).join('') +
      steps_('What to do', ['Compare the three colleges and see which departments are behind.', 'Speak to the Principal of that college.', 'Open the website, go to <b>Overview</b>, click <b>Record</b> and choose "Spoke to the Principal" or "Instruction given".', 'If many are "Waiting for PR desk", ask the PR desk to clear <b>Check proofs</b>.']))));
}

/** Run once from the editor (choose setup, click Run): asks for permission and sets the daily timers. Sends nothing. */
function setup() {
  proofFolder_(); mediaFolder_(); readTab_('users'); Object.keys(NEW_TABS).forEach(sheet_); mailsLeft_();
  UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=x', { muteHttpExceptions: true });
  ScriptApp.getProjectTriggers().forEach(t => { if (/^job/.test(t.getHandlerFunction())) ScriptApp.deleteTrigger(t); });
  [['jobFeed', 10, 5], ['job5pm', 17, 5], ['job7pm', 19, 0], ['jobFinal', 19, 50]].forEach(j => ScriptApp.newTrigger(j[0]).timeBased().inTimezone(TZ).everyDays(1).atHour(j[1]).nearMinute(j[2]).create());
  ScriptApp.newTrigger('jobSync').timeBased().everyMinutes(15).create();
  if (props.getProperty('EMAILS_ON') === null) props.setProperty('EMAILS_ON', 'yes');   // task emails to faculty; switch off in the Emails tab
}
