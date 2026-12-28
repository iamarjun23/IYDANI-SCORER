// Sends the activity log files to the owner (tools/access.gs), a piece at a time.
// It remembers how much of each day's file has arrived, so what was logged
// offline or just before a crash goes out later. No Electron here, so it tests under Node.
const fs = require('fs');
const path = require('path');

const CHUNK = 2e6;

// The next whole lines after byte `at`, or null when there are none yet.
// shortcut: a single line over CHUNK (a very large file opened in the app) is
// passed over and stays only on this computer; split lines if those are ever needed.
function nextPart(file, at) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    if (size <= at) return null;
    const buf = Buffer.alloc(CHUNK);
    for (let from = at; from < size;) {
      const got = fs.readSync(fd, buf, 0, CHUNK, from);
      const cut = (from === at ? buf.subarray(0, got).lastIndexOf(10) : buf.subarray(0, got).indexOf(10)) + 1;
      if (cut) return { end: from + cut, text: from === at ? buf.toString('utf8', 0, cut) : '' };
      from += got;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// `send({ day, at, end, text })` resolves to how far the owner's copy now
// reaches, or undefined when it did not arrive.
function createUploader({ dir, send }) {
  const file = path.join(dir, 'sent.json');
  let sent = {};
  try { sent = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* nothing sent yet */ }
  let busy = false;
  return async function upload(allowed = () => true) {
    if (busy) return;
    busy = true;
    try {
      const names = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
      for (const name of names) {
        const day = name.slice(0, 10);
        for (;;) {
          const at = sent[day] || 0;
          const part = nextPart(path.join(dir, name), at);
          if (!part) break;
          if (!allowed()) return;
          const end = part.text ? await send({ day, at, ...part }) : part.end;
          if (!(end > at)) return;   // offline: try again later
          sent[day] = end;
          fs.writeFileSync(file, JSON.stringify(sent));
        }
      }
    } catch { /* unreadable or disk full: try again later */ } finally {
      busy = false;
    }
  };
}

module.exports = { createUploader };
