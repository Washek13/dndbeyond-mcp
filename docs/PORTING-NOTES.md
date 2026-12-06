# Porting notes

Status of every reviewed item. Nothing was compiled or run (code was reviewed by reading
only). All write endpoints and the condition ids are unverified against the live service.
Sources and licenses: see NOTICE.md.

| Item | Source | Status | Notes |
|---|---|---|---|
| Max HP (CON x level, per-level bonuses) | elsoybean a58956b, AlbanT b259ffe, grahamethompson, skorokithakis 01210cc | Ported (one implementation) | tests/utils/hp-ac.test.ts uses real payload values |
| AC (armorTypeId, shields, natural armor, Unarmored Defense) | same | Ported | best formula wins, no stacking |
| Item modifiers only when equipped/attuned, stacking-bonus, fixedValue, set floor | skorokithakis 01210cc, grahamethompson | Ported | breakdown output rejected |
| update_hp always sends temporaryHitPoints | elsoybean bbbf6e2, AlbanT 6a45f3e | Ported | |
| classSpells v5, cantrips, feat, known-spells, subclass spells | elsoybean f51878e, AlbanT 1a905c2/946c470 | Ported | no guess that unflagged groups are known |
| v5 endpoints: slots, pact magic, death saves, currency | grahamethompson 0b9b9cb, AlbanT acd76e4/ed774b9 | Ported | per-coin currency chosen; unverified live except slots body |
| Condition id table (Exhaustion = 4) | grahamethompson | Ported, unverified | see docs/CONDITIONS.md; other forks use 15 |
| List/find characters outside campaigns, fault-tolerant listing, no-race | AlbanT 0f20eae/d3e58f4/e067d8d, elsoybean bbbf6e2 | Ported | |
| User id from cobalt token | skorokithakis 7d1db1f | Ported | |
| Tool annotations on all tools + test | jbeker fed2331 | Ported with changed values | reads openWorld true, overwrite writes destructive true |
| Race mocks use fullName | jbeker 5e96fc2 | Already in base | |
| v5 gameplay endpoints for HP, limited use, inspiration, conditions, rests | several | Already in base | |
| Rests as POST with body | grahamethompson | Rejected | unverified; base GET kept |
| sharingSetting / campaignId query changes | grahamethompson | Rejected | base value documented as live-verified |
| 2024 background ASI heuristic, broad payload normalization | grahamethompson | Rejected | heuristic, unverified |
| All-coins currency endpoint | AlbanT | Rejected | per-coin chosen |
| Canonical URLs in responses | jbeker 48f1756 | Rejected (optional) | not trivial |
| Homebrew CRUD, item modifier tools, custom values, tarball, lazy Playwright, dependabot | skorokithakis | Rejected | out of scope |
| npm audit commits, Spanish README, release/chore/AGENTS/rename/Discord | various | Rejected | out of scope |

## Open points
- DdbLimitedUse.resetType: the base comment says 1 = Long Rest, 2 = Short Rest;
  grahamethompson says 1 = Short, 2 = Long. Left unchanged, unverified.
- Annotations deviate from jbeker (he used openWorldHint false and destructiveHint false
  for most writes).
  No code reads the numeric value (only resetTypeDescription), so this has no runtime
  effect; treat the numeric mapping as unverified.

## AUDIT-open-items
- SRD attribution (open question): src/tools/reference.ts embeds condition rules text
  that appears to come from SRD 5.1 (2014) and SRD 5.2 (2024), published under CC-BY-4.0.
  Whether the text is verbatim could not be settled here. If it is, add the attribution
  statement published by Wizards of the Coast, copied from the SRD itself, to NOTICE.md.
- Condition ids (Exhaustion = 4) and the per-coin currency / rest endpoints are unverified
  against the live API (see docs/CONDITIONS.md).
