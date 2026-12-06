# AUDIT

Audit of the consolidated fork `dndbeyond-mcp` 0.9.0-fork.1 (Czech/English notes below the table).
Date: 2026-12-06. Scope: whole tree at the commit that adds this file.

## Method
1. Code was written by Sonnet agents (cleanup, auth port, fork ports, audit fixes). No foreign code was run
   before review; forks were read through `git show`/`git diff` only.
2. An independent **Opus agent that did not write the code** audited the whole tree read-only
   (full report: findings F1-F15, summarised below). Its proposed fixes were then implemented
   and committed (commits "fix(compendium)", "fix(api)", "fix(character)", "fix(guard)", "test", "build", "docs").
3. Only after the code audit: `npm ci --ignore-scripts`, `tsc --noEmit`, `npm test` (42 files, 519 tests, all mocked,
   no network), `npm run build`, a stdio `initialize` + `tools/list` smoke test with a non-existent config file,
   `npm audit`, `npm audit fix` (non-breaking, lockfile only).

## Checked and clean
- No `eval`, `new Function`, `child_process`, `vm`, dynamic imports of computed paths, no telemetry.
- All outbound requests go through `src/api/guard.ts`: https only, exact allowlist
  (`www`, `character-service`, `monster-service`, `auth-service` on `.dndbeyond.com`), default port, redirects disabled.
  No MCP tool accepts a URL or path.
- Cookie/bearer never logged or returned (redaction + tests); config file permissions are checked (warning on group/world access).
- No secrets in tree or git history (115 commits at audit time).
- Lockfile: every `resolved` URL is registry.npmjs.org, integrity present, no suspicious package names.
- No `preinstall/install/postinstall/prepare` scripts in this package.
  Lockfile flags `esbuild` and `fsevents` (dev-only, via vitest/vite) as having install scripts;
  use `npm ci --ignore-scripts` (tests and build work without them).
- Write tools carry `readOnlyHint:false` and `destructiveHint`; a test derives the write tools from the server code.

## Findings and resolution
| ID | Sev | Summary | Status |
|----|-----|---------|--------|
| F1 | high | compendium CLI `--output` could rename+recursively delete any directory | fixed (refuses foreign dirs, no recursive delete, marker file) |
| F2 | med | retry on POST/PUT/DELETE could duplicate creates | fixed (only idempotent requests, 429/500/502/503) |
| F3 | med | write tools computed from 60 s cache | fixed (fresh read before read-modify-write) |
| F4 | med | a test could read the real config.json | fixed (`tests/setup.ts` isolates config path) |
| F5 | low | `update_description` crash on `__proto__`/`constructor` | fixed |
| F6/F7 | low | hand-edited lockfile / zod undeclared | fixed (`npm ci` works; lockfile later normalised by npm) |
| F8 | low | guard allowed any subdomain/port | fixed (exact allowlist) |
| F9 | low | no numeric validation | fixed (zod int/range) |
| F10 | low | bearer not cleared on 401 | fixed |
| F11 | low | annotations (idempotent, add_condition/add_class) | fixed |
| F12 | info | prompt-injection exposure through returned game text | documented in README |
| F13 | info | error/log paths clean | no action |
| F14 | low | licence/notice/readme inaccuracies | fixed; SRD CC-BY attribution left as open item |
| F15 | info | condition ids and `resetType` undecidable from repo | open, see below |

## npm audit
- `npm audit --omit=dev` (runtime dependencies): **0 vulnerabilities** after `npm audit fix`.
- Remaining 3 (dev only): `vitest` (direct, critical) / `tinypool` / `@vitest/mocker`. Fix needs vitest 5 (breaking).
  Not shipped, tests run locally against mocks only. Left unfixed on purpose; revisit when upgrading vitest.
- The MCP SDK pulls express/hono as transitive dependencies; this server never starts them (stdio only).

## NOT verified / open
- **Nothing was tested against the live D&D Beyond service** (no account was touched). All write endpoints and
  request bodies (spell slots, pact magic, per-coin currency, death saves, HP, conditions, rests) are unverified;
  only claims by the source forks. Try on a throwaway character first.
- **Condition ids** (Exhaustion = 4, from grahamethompson, vs 15 in other forks): see `docs/CONDITIONS.md`.
- `DdbLimitedUse.resetType` meaning (1 = long vs short rest) unresolved; no code reads the numeric value.
- Whether embedded SRD text needs CC-BY-4.0 attribution (open item in `docs/PORTING-NOTES.md`).
- The copyright holder of the original repo (AlexWorland/dndbeyond-mcp) MIT licence is unverified (it has no LICENSE file; text copied from a fork).
- Static review cannot prove absence of bugs; the Opus audit was one pass. Dependencies (MCP SDK, zod, vitest, ...) were
  not source-audited, only checked via lockfile and `npm audit`.
- Use may violate the D&D Beyond Terms of Service (unofficial, reverse-engineered APIs).

## Poznámka česky
Audit provedl nezávislý agent (Opus), který kód nepsal; nálezy byly opraveny. Testy běží jen proti mockům.
Nic nebylo ověřeno proti skutečnému účtu ani službě D&D Beyond; zápisové nástroje nechte za potvrzováním.

## Addendum: locked monster formatting
`search_monsters` now prints `locked (content not owned)` instead of `AC 0, 0 HP`, and `get_monster` omits the zeroed AC, HP and
passive Perception for locked records (signal: `accessType === 4`, documented in `docs/api-research.md`; stat-less detail
records only). This is an output-formatting change only: no new network calls, hosts or write paths. Covered by mock tests;
the `accessType` semantics are taken from the existing docs and the existing restricted-content check, not re-verified live.
