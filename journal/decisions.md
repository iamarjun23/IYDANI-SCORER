# Decisions

Newest first. Each entry: the date, what was decided, why, and what was rejected.

## 2026-12-07 — The project journal lives in the repo
- **Decided:** keep the track of sessions, tests, commits and CI in `journal/`, committed to git, rather than only in Claude's memory folder on one PC.
- **Why:** it gets a history, can be edited from anywhere, and is not lost if this machine is.
- **Rejected:** the memory folder alone (one machine, no backup); copying diffs or commits into the journal (git already stores them).

## 2026-12-07 — Testers' activity is recorded in full, with consent
- **Decided:** with only two testers, the app records everything they type, click, open and save. It asks first and can be switched off in the Help menu.
- **Why:** to see exactly which errors they hit and what they were doing at the time.
- **Not yet:** automatic upload. There is no server until accounts return, so logs are sent in by hand for now.
