# Notice and attribution

This server is a cleaned-up fork of the TypeScript D&D Beyond MCP server. It stands on
the work of the people below. Fixes from other forks were reviewed by reading the code
and re-implemented or ported with the original author and source commit named in the
commit message. Nothing from the forks was executed during the review.

## Licensing

- Original project: AlexWorland/dndbeyond-mcp @ 61d6f3c. The repository has no LICENSE
  file; its README states MIT.
- This repository's LICENSE (MIT, "Copyright (c) 2026 Alex Worland and contributors")
  was copied from the grahamethompson fork, the only fork that ships a LICENSE file.
- All forks below state "MIT" in their README. Only grahamethompson also ships a LICENSE
  file and a package.json license field. For the others, MIT is a README statement, not a
  license text.

## Base

- dmjohnston89/dndbeyond-mcp, branch main, head 4804958 (imported history). Phase 1
  removed Playwright, made the server stdio only, moved the cookie to
  ~/.dndbeyond-mcp/config.json and added the dndbeyond.com host guard.
- Authors of the imported history (git log): dmjohnston89 (48 commits), AlexWorland (24),
  SQLguyJPS / Joshua M. (14 + 1), Alex Worland (10), Claude (3). Washek13 (14 commits)
  authored the commits of this fork.

## Forks reviewed

### elsoybean/dndbeyond-mcp
- Branch main, head 146c2fe. License: README says MIT, no LICENSE file.
- Authors: Drake Olejniczak, wolfofthenightt, Chris Lee (merge commits), webbrain-one.
- Taken: bbbf6e2 (update_hp temporaryHitPoints, fault-tolerant list_characters, Drake
  Olejniczak), a58956b (max HP and AC, with real-payload tests, wolfofthenightt), f51878e
  (v5 classSpells, wolfofthenightt).
- Not taken: e623970 (npm audit lockfile churn), 81f53e9 (Spanish README by webbrain-one,
  out of scope), the "Merge upstream PR" commits (noise).

### grahamethompson/dndbeyond-mcp
- Branch main, head 4bf1b82. License: MIT, "Copyright (c) 2026 Alex Worland and contributors".
- Author: Grahame Thompson.
- Taken: 0b9b9cb (v5 endpoints and bodies for spell slots, pact magic, death saves and
  per-coin currency), 3c8f529 (modifier, stats and spell parsing fixes), and the
  alphabetical condition id table (Exhaustion = 4), see docs/CONDITIONS.md.
- Not taken: release, version and chore commits; npx documentation; AGENTS file; README and
  roadmap rewrites; package rename; Discord links; 720bb81 and 65fdac5 (broad payload
  normalization and the 2024 background ability-score heuristic: heuristic and unverified);
  rests as POST; sharingSetting and campaignId endpoint changes; scripts/ compendium
  extraction.

### AlbanT/dndbeyond-mcp
- Branch local-fixes, head 0e572c9. License: README says MIT, no LICENSE file.
- Author: Alban Tilanus.
- Taken: 0f20eae (list and find characters outside campaigns, plus the roster tests),
  d3e58f4 (fault-tolerant listing), e067d8d (characters without race), 946c470 and 1a905c2
  (known-spells classes, cantrips, feat and subclass spells), 6a45f3e, acd76e4, ed774b9
  (HP, slot, death save, pact and currency writes; the slots level<N> body was verified
  live by the author), b259ffe (HP and AC).
- Not taken: 0e572c9 (npm audit lockfile churn); the all-five-coins currency endpoint
  (grahamethompson's per-coin endpoint matches the existing setGold pattern).

### skorokithakis/dndbeyond-mcp
- Branch main, head 2d7fc70. License: README says MIT, no LICENSE file.
- Author: Stavros Korokithakis.
- Taken: 7d1db1f (user id from the cobalt token claim, list only own characters), and from
  01210cc only the ability-score modifier rules (active-item filter, stacking bonus,
  fixedValue, set floor).
- Not taken: homebrew CRUD, item modifier tools, custom values, ability-score breakdown
  output and fixtures, tarball release, lazy Playwright, dependabot, ticket files.

### jbeker/dndbeyond-mcp
- Branch main, head 48f1756. License: README says MIT, no LICENSE file.
- Author: Jeremy Beker.
- Taken: fed2331 (tool annotations on all tools, with different values, see
  docs/PORTING-NOTES.md). 5e96fc2 (race mocks) was already in the base.
- Not taken: 48f1756 (canonical URLs in responses; not trivial, rejected-optional), 2d14a0b
  (cookie config, superseded by the base).

### zacharyseibert and webbrain-one
- Not taken. zacharyseibert was not reviewed. webbrain-one contributed only a Spanish
  README (inside the elsoybean fork).

## Code audit of the forks
Forks were grepped for child_process, exec, eval, new Function, odd hosts and
environment use. Nothing suspicious was found in src/ or tests/. The scripts/ directory
(shared by all forks, inherited from the original repo AlexWorland/dndbeyond-mcp) fetches from api.github.com,
raw.githubusercontent.com and api.open5e.com for monster data; it is not part of this
repository and was not ported. jbeker reads config paths from environment variables; the
base did not. This fork adds DNDBEYOND_CONFIG_FILE and MCP_CONFIG_FILE (src/api/auth.ts).
