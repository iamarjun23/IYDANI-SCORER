// Who may open the app. The first run asks for name, email and phone; the
// owner's Google Sheet (tools/access.gs) lists every computer that signed in and
// can block any of them. No Electron here, so it tests under Node.
// shortcut: this deters, it does not secure: the source is public and the state
// is a plain file. Real accounts on a server if that is ever too little.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The web app address of tools/access.gs. Empty = no sign-in; `npm run release` refuses that.
const ACCESS_URL = 'https://script.google.com/macros/s/AKfycbwQFl261CIRA60nLVtR_e8gGYbCIubHl5Ici8EeB-OLdcDvoAS87sLODLY0s0ne45VR/exec';
const OFFLINE_MS = 7 * 24 * 60 * 60 * 1000;

function installId(dir) {
  const file = path.join(dir, 'install-id');
  try {
    const id = fs.readFileSync(file, 'utf8').trim();
    if (id) return id;
  } catch { /* first launch */ }
  const id = crypto.randomUUID();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, id);
  } catch { /* read-only: counts as a new computer next time */ }
  return id;
}

function createAccess({ dir, url, version, platform, computer, fetch, now = Date.now }) {
  const file = path.join(dir, 'access.json');
  let saved = null;   // { status: 'allowed' | 'blocked', at: when the Sheet last said so }
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not signed in */ }
  let counted = false;   // this launch is in the Sheet's Opens column

  function view() {
    if (saved?.status === 'blocked') return 'blocked';
    if (saved?.status !== 'allowed') return 'signin';
    const age = now() - saved.at;
    return age >= 0 && age < OFFLINE_MS ? 'open' : 'connect';
  }

  async function post(body, timeout) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ ...body, id: installId(dir) }),
        signal: AbortSignal.timeout(timeout),
      });
      return (await res.json()) || {};
    } catch { return {}; }   // offline
  }

  // Only a proper answer changes anything: no network, or a wifi login page
  // answering in Google's place, leaves the last known state.
  async function ask(details) {
    const { status } = await post({ ...details, version, platform, computer, open: !counted }, 20000);
    if (!['allowed', 'blocked', 'unknown'].includes(status)) return { view: view(), offline: true };
    if (status === 'allowed') counted = true;
    saved = status === 'unknown' ? null : { status, at: now() };
    try { fs.writeFileSync(file, JSON.stringify(saved)); } catch { /* holds for this run */ }
    return { view: view(), offline: false };
  }

  return {
    view,
    // Nothing is sent before the person has signed in.
    check: async () => (view() === 'signin' ? { view: 'signin', offline: false } : ask({})),
    request: ({ name, email, phone } = {}) => ask({ name: String(name), email: String(email), phone: String(phone) }),
    // One piece of the activity log (log-upload.js): resolves to how far the owner's copy reaches.
    sendLog: async (log) => (view() === 'open' ? (await post({ log }, 60000)).end : undefined),
  };
}

module.exports = { ACCESS_URL, createAccess };
