# Condition ids used by add_condition / remove_condition

`add_condition` and `remove_condition` take D&D Beyond's numeric condition id. The id table
lives in one place, `CONDITION_NAMES` in `src/tools/character.ts`; the tool descriptions
are generated from it, and `tests/tools/conditions-ids.test.ts` pins it.

## Chosen mapping (alphabetical)

| id | condition | id | condition |
|---:|---|---:|---|
| 1 | Blinded | 9 | Paralyzed |
| 2 | Charmed | 10 | Petrified |
| 3 | Deafened | 11 | Poisoned |
| 4 | **Exhaustion** (takes a level 1-6) | 12 | Prone |
| 5 | Frightened | 13 | Restrained |
| 6 | Grappled | 14 | Stunned |
| 7 | Incapacitated | 15 | Unconscious |
| 8 | Invisible | | |

## What each fork does

| Fork | Mapping | Notes |
|---|---|---|
| original repo AlexWorland/dndbeyond-mcp (dfc4aa0, 61d6f3c) | 4 = Frightened ... 14 = Unconscious, **15 = Exhaustion** | Commit message is about the new endpoints; it does not say the ids were checked. |
| dmjohnston89 (the base before this change), elsoybean, AlbanT, jbeker, skorokithakis | same as the original repo | Plain inheritance of the original repo table, not independent confirmation. |
| grahamethompson (0b9b9cb, 2026-08-08) | **4 = Exhaustion**, 5 = Frightened ... 15 = Unconscious | Deliberate correction in the commit "align D&D Beyond integration with current API"; listed under "Current condition IDs" in his `docs/api-research.md`, a document he describes as the current verified contract. |

## Evidence and decision

* Five forks agreeing is not five votes: they all copied one table from the original repo.
* grahamethompson's table is the alphabetical order of the 15 standard conditions, which is
  how D&D Beyond orders them in `/api/config/json` (`conditions[].definition.id`); the test
  fixture he added for `get_condition` uses `definition.id: 4` for Exhaustion.
* The original repo table is neither alphabetical nor documented anywhere with evidence.
* No live API access was available while porting, so **neither table was verified against
  the live API by this fork's maintainers**. The grahamethompson table was chosen because it
  is the only one with a stated source and it is internally consistent with the config
  ordering. Calling `add_condition` with the wrong id would apply a different condition than
  intended, so check once against a throwaway character: add id 4 and confirm that the sheet
  shows Exhaustion. If it shows Frightened, revert `CONDITION_NAMES` to the original repo table
  (Exhaustion = 15) and update `tests/tools/conditions-ids.test.ts`.
