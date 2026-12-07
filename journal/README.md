# Project journal

The running record of what has happened in this project, kept so that you and Claude can pick up where the last session left off.

| File | Written by | What it holds |
|---|---|---|
| `STATE.md` | `node tools/journal.mjs state`, run when every Claude session starts (not committed) | One page with the last 5 sessions, the latest test results, commits not yet pushed, recent pushes, CI results, the open backlog and tester logs. Claude reads it when a session starts. |
| `sessions/<date>-<id>.md` | Claude's Stop hook, after every turn (kept on this PC, never committed: the repo is public) | What was asked, the outcome of each turn, the files Claude edited, the tests run and the commits made |
| `tests.jsonl` | `npm test` (by anyone: you, Claude or CI) and Claude's smoke runs | One line per run: when, who ran it, version, commit, pass/fail counts and the names of failed tests |
| `decisions.md` | You and Claude, by hand | Why something was chosen over the alternatives, so it isn't argued again |
| `backlog.md` | You and Claude, by hand | Open bugs and ideas. `- [ ]` is open, `- [x]` is done; STATE.md lists the open ones |
| `testers/<name>/` | You, from what testers send in (never committed) | Testers' activity logs from the app: Help → Open activity log folder… |

Commits and pushes are not copied here, because git already stores them. STATE.md reads them from `git log` and from the push reflog.

**The GitHub repository is public:** everything in this folder except `STATE.md`, `sessions/` and `testers/` is published when you push.
