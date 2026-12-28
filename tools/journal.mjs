// The project journal (journal/): one place where every Claude session, test run, commit, push
// and CI result can be read back. See journal/README.md.
//
//   node tools/journal.mjs test     runs the unit tests (npm test) and records the result
//   node tools/journal.mjs session  Claude Stop hook: rewrites this session's summary
//   node tools/journal.mjs smoke    Claude PostToolUse hook: records a *.smoke.mjs run
//   node tools/journal.mjs state    Claude SessionStart hook: writes STATE.md and prints it
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const J = join(ROOT, 'journal');
const TESTS = join(J, 'tests.jsonl');
const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s).replace(/\s+/g, ' ').trim();
const git = (...a) => { try { return execFileSync('git', a, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
const version = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const who = () => (process.env.CI ? 'ci' : process.env.CLAUDECODE ? 'claude' : 'you');
const record = e => { mkdirSync(J, { recursive: true }); appendFileSync(TESTS, JSON.stringify(e) + '\n'); };
const stdinJson = () => new Promise(r => { let s = ''; process.stdin.on('data', d => (s += d)).on('end', () => r(JSON.parse(s || '{}'))); });

// Reads the summary and the failing test names out of a TAP report.
export function parseTap(tap) {
  const n = k => Number(tap.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? 0);
  const failed = [...tap.matchAll(/^\s*not ok \d+ - (.+)$/gm)].map(m => m[1].trim());
  return { total: n('tests'), pass: n('pass'), fail: n('fail'), failed };
}

const cmd = {
  test() {
    const tap = join(tmpdir(), `dng-tap-${process.pid}.txt`);
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--test',
      '--test-reporter=spec', '--test-reporter-destination=stdout',
      '--test-reporter=tap', `--test-reporter-destination=${tap}`,
      ...(process.argv.slice(3).length ? process.argv.slice(3) : ['tests/*.test.mjs'])],
      { cwd: ROOT, stdio: 'inherit' });
    const res = existsSync(tap) ? parseTap(readFileSync(tap, 'utf8')) : { total: 0, pass: 0, fail: 0, failed: [] };
    rmSync(tap, { force: true });
    record({ time: new Date().toISOString(), kind: 'unit', by: who(), version: version(),
      commit: git('rev-parse', '--short', 'HEAD'), uncommitted: git('status', '--porcelain').split('\n').filter(Boolean).length,
      exit: r.status, ms: Date.now() - t0, ...res, failed: res.failed.slice(0, 30) });
    process.exit(r.status ?? 1);
  },

  async smoke() {
    const h = await stdinJson();
    const c = h.tool_input?.command || '';
    if (!/\.smoke\.mjs/.test(c)) return;
    const out = typeof h.tool_response === 'string' ? h.tool_response
      : [h.tool_response?.stdout, h.tool_response?.stderr, h.tool_response?.output].filter(Boolean).join('\n') || JSON.stringify(h.tool_response ?? '');
    record({ time: new Date().toISOString(), kind: 'smoke', by: 'claude', session: h.session_id,
      version: version(), commit: git('rev-parse', '--short', 'HEAD'), command: cut(c, 300),
      failed: /\b(fail|error|not ok)\b/i.test(out) ? ['see output'] : [], output: out.slice(-1500) });
  },

  async session() {
    const h = await stdinJson();
    const lines = readFileSync(h.transcript_path, 'utf8').trim().split('\n')
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const stamped = lines.filter(e => e.timestamp);
    if (!stamped.length) return;
    const start = stamped[0].timestamp, last = stamped.at(-1).timestamp;
    const asks = [], recaps = [], files = new Set();
    for (const e of lines) {
      const c = e.message?.content;
      if (e.type === 'user' && typeof c === 'string' && !c.startsWith('<')) asks.push(cut(c, 600));
      if (e.type === 'assistant' && Array.isArray(c)) for (const b of c) {
        if (b.type !== 'tool_use') continue;
        if (b.name?.endsWith('wrap_up') && b.input?.recap) recaps.push(b.input.recap);
        const f = b.input?.file_path || b.input?.notebook_path;
        if (f && /^(Edit|Write|NotebookEdit)$/.test(b.name)) files.add(f);
      }
    }
    const until = new Date(Date.parse(last) + 60e3).toISOString();
    const commits = git('log', `--since=${start}`, `--until=${until}`, '--format=- %h %s');
    const tests = existsSync(TESTS) ? readFileSync(TESTS, 'utf8').trim().split('\n').map(l => JSON.parse(l))
      .filter(t => t.time >= start && t.time <= until)
      .map(t => `- ${t.time} ${t.kind} by ${t.by}: ${t.kind === 'unit' ? `${t.pass}/${t.total} passed` : t.command}${t.failed?.length ? ` — FAILED: ${t.failed.join('; ')}` : ''}`) : [];
    const list = (a, none) => (a.length ? a.map(x => (x.startsWith('- ') ? x : `- ${x}`)).join('\n') : none);
    mkdirSync(join(J, 'sessions'), { recursive: true });
    writeFileSync(join(J, 'sessions', `${start.slice(0, 10)}-${h.session_id.slice(0, 8)}.md`), `# Session ${h.session_id}

Started ${start} · last turn ${last}

## Asked
${list(asks, '- (no typed prompts)')}

## Outcome (wrap-up recap per turn)
${list(recaps, '- (no wrap-up yet)')}

## Files edited by Claude
${list([...files], '- none')}

## Test runs during the session
${list(tests, '- none')}

## Commits during the session (may include other sessions' commits)
${commits || '- none'}
`);
  },

  async state() {
    const sessions = existsSync(join(J, 'sessions')) ? readdirSync(join(J, 'sessions'))
      .sort().reverse().slice(0, 5)
      .map(f => {
        const s = readFileSync(join(J, 'sessions', f), 'utf8');
        const ask = s.match(/## Asked\n- (.*)/)?.[1] ?? '';
        const out = [...s.matchAll(/## Outcome[^\n]*\n((?:- .*\n?)*)/g)][0]?.[1].trim().split('\n').at(-1) ?? '';
        return `- **${f}** — asked: ${cut(ask, 160)}\n  - last outcome: ${cut(out.replace(/^- /, ''), 300)}`;
      }) : [];
    const runs = existsSync(TESTS) ? readFileSync(TESTS, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
    const lastUnit = runs.filter(r => r.kind === 'unit' && r.by !== 'ci').at(-1);
    const smokes = runs.filter(r => r.kind === 'smoke').slice(-3);
    let ci = '- unavailable (offline?)';
    try {
      const repo = git('remote', 'get-url', 'origin').replace(/.*github\.com[:/]/, '').replace(/\.git$/, '');
      const res = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=5`,
        { signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'dng-journal' } });
      if (res.ok) ci = (await res.json()).workflow_runs.map(r =>
        `- ${r.created_at} ${r.name} on ${r.head_sha.slice(0, 7)}: ${r.conclusion ?? r.status}`).join('\n') || '- no runs';
    } catch {}
    const backlog = existsSync(join(J, 'backlog.md'))
      ? readFileSync(join(J, 'backlog.md'), 'utf8').split('\n').filter(l => l.startsWith('- [ ]')).slice(0, 10) : [];
    const testerDir = join(J, 'testers');
    const testers = existsSync(testerDir) ? readdirSync(testerDir, { recursive: true }).filter(f => /\.jsonl$/.test(f)).slice(-5) : [];
    const pushes = git('reflog', 'show', '--date=iso', '--format=%gd|%gs', '@{u}').split('\n')
      .filter(l => l.endsWith('update by push')).slice(0, 5).map(l => `- ${l.match(/\{(.+)\}/)?.[1]}`).join('\n');
    const md = `# Project state (generated ${new Date().toISOString()} by tools/journal.mjs — do not edit)

Version ${version()} · branch ${git('branch', '--show-current')} · HEAD ${git('log', '-1', '--format=%h %s')}
Uncommitted files: ${git('status', '--porcelain').split('\n').filter(Boolean).length}

## Last 5 sessions (journal/sessions/)
${sessions.join('\n') || '- none'}

## Tests (journal/tests.jsonl)
${lastUnit ? `- last unit run ${lastUnit.time} by ${lastUnit.by} on ${lastUnit.commit}: ${lastUnit.pass}/${lastUnit.total} passed${lastUnit.failed.length ? ` — FAILING: ${lastUnit.failed.join('; ')}` : ''}` : '- no unit runs recorded yet'}
${smokes.map(s => `- smoke ${s.time}: ${s.command}${s.failed.length ? ' — check output' : ''}`).join('\n')}

## Commits not pushed yet
${git('log', '@{u}..HEAD', '--format=- %h %s') || '- none'}

## On GitHub but not pulled here (as of the last fetch)
${git('log', 'HEAD..@{u}', '--format=- %h %s') || '- none'}

## Last pushes to GitHub
${pushes || '- none recorded'}

## CI (GitHub Actions)
${ci}

## Open backlog (journal/backlog.md)
${backlog.join('\n') || '- empty'}

## Tester activity logs (journal/testers/, never committed)
${testers.map(f => `- ${f}`).join('\n') || '- none received yet'}
`;
    mkdirSync(J, { recursive: true });
    writeFileSync(join(J, 'STATE.md'), md);
    process.stdout.write(md);
  },
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const c = cmd[process.argv[2]];
  if (!c) { console.error('usage: node tools/journal.mjs test|session|smoke|state'); process.exit(2); }
  await c();
}
