# Live verification against a real D&D Beyond account

Date: 2026-12-06. Build: `dist/` at commit 83546db. Account: the maintainer's own (3 existing characters, 1 campaign).

## Method
- **Wave 1 (read-only, Haiku agents ×3):** compendium A (spells, monsters, items, conditions, sources),
  compendium B (classes, subclasses, races, backgrounds, feats, class features, racial traits, definitions),
  account (auth, characters, campaigns).
- **Wave 2 (writes, Sonnet agents ×2):** character building on `MCP-TEST-Builder` (id 174381690),
  gameplay state on `MCP-TEST-Play` (id 174381715, Paladin 2 / Warlock 2). Every write was followed by a re-read;
  where `get_character` does not show the field, the raw character JSON was read with the repo's own `DdbClient`.
- **Cleanup (Haiku):** `delete_character` on `MCP-TEST-Play`.
- Resources were read directly by the orchestrator (Opus); prompts are static templates.
- Findings marked **✔ verified** were reproduced by the orchestrator (tool call, raw JSON or source). Others are agent reports.

## Status of fixes
Findings 1-6 below are **fixed** (same date) and re-checked live on the test character 174381690:
cantrips (Eldritch Blast, Fire Bolt, Guidance) found; `search_racial_traits` returns traits; 8 damage with
5 temp HP removed 3 HP and the temp HP; long rest cleared damage and used slots; short rest restored a used pact slot (Warlock 1 added to the test character);
`set_ability_score type=1` writes the base score. The `cast_spell` slot choice (#6) is covered by unit
tests only: no live character had a castable levelled spell with a free slot. Known limitation: Warlock
patron spells come in through `subclassSpells` without their class, so a multiclass Warlock spends a regular
slot on them first (it still falls back to the pact slot).
Findings 10, 11 and 13 are fixed too; after the fix `get_character` matches the DDB web sheet of Květomil
(WIS 20, speed 35) and of 174381690 (speed 25, saves DEX/INT only, every skill bonus). The other findings are open.

## Findings, most severe first

### Broken (feature does not do what it says)
| # | Tool | Problem | Evidence / cause |
|---|---|---|---|
| 1 | `long_rest`, `short_rest` | **Fixed.** Reported success, changed nothing. | ✔ Only a GET to `/rest/long|short` is sent; DDB returns a *preview* ("5 Hit Points, Up to 2 Hit Dice, 1 Spell Slot…"). Applying needs a second call. `src/tools/character.ts:1471` |
| 2 | spell compendium (`get_spell`, `search_spells`) | **Fixed.** No cantrips at all (Eldritch Blast, Fire Bolt, Guidance, Minor Illusion not found). | ✔ `alwaysKnownSpells(classId, 1)` returns level-1 spells, not cantrips. `src/tools/reference.ts:175` |
| 3 | `search_racial_traits` | **Fixed.** Crashed on every input: `items.map is not a function`. | ✔ Endpoint returns `{definitionData: [], accessTypes: {}}` (object, and the list is empty). Traits must come from race data instead. `src/tools/reference.ts:2673` |
| 4 | `set_ability_score` | **Fixed** (description, default type 1). `type` was documented as 1=standard array / 2=rolled / 3=point buy; it actually selects the target field: 1 = base `stats`, 2 = `bonusStats`, 3 = `overrideStats`. Using 3 as documented writes overrides that hide racial bonuses. | ✔ raw JSON after writes: `stats [8,…,12]`, `override [8,14,15,15,10,8]` |
| 5 | `update_hp` | **Fixed.** Damage ignored temp HP (8 dmg with 5 temp: HP −8, temp stays 5). | ✔ `removedHitPoints - hpChange`, temp untouched. `src/tools/character.ts:1057` |
| 6 | `cast_spell` | **Fixed** (Warlock spells prefer pact, others regular, each falls back). Always spent a pact slot when the spell level fits, even for Paladin spells; with pact slots used up it refuses instead of using free regular slots. | ✔ `src/tools/character.ts:1590` |
| 7 | `resolve_choices` | Picks the first option for everything: junk feats/boons (Character Threads, Runestones, Renown…), a level-4 Polymorph at level 7, ability scores up to 26, silently switches ability-score method. Unresolved remainder not itemised. | agents S1 + S2 |
| 8 | character builder tools | Ids needed by `set_species`, `set_background`, `add_class`, `set_class_level`, `set_class_feature_choice`, `set_*_choice` are not exposed by any read tool (no race/background/class ids in search output, no `classMappingId` / choice keys in `get_character`). Subclass cannot be chosen. | agent S1 (ids found by brute force) |
| 9 | `set_species` | Accepts a nonexistent race id, reports success, then `get_character` fails with `Cannot read properties of null (reading 'level')` until a valid species is set. | agent S1 |

### Wrong values
| # | Where | Problem | Evidence |
|---|---|---|---|
| 10 | `get_character` speed | **Fixed.** Wood Elf showed 30 ft, the web sheet 35; Hill Dwarf shows 30, the web sheet 25. The race base speed (`race.weightSpeeds.normal.walk`, 25 for the dwarf) and `set` modifiers (`innate-speed-walking 35`) are ignored; 30 is hard-coded. | ✔ web sheet + raw JSON; `src/tools/character.ts:424` |
| 11 | ability scores | **Fixed** (cap 20, raised by `<ability>-score-maximum` modifiers; that subType is assumed, not seen live). No cap at 20: Květomil shows WIS 21 (18 + 1 + 2), the web sheet 20. | ✔ web sheet + raw JSON |
| 12 | `get_character` spellcasting | Caster with no spells chosen shows no save DC / attack at all. | ✔ `formatSpellcasting` returns empty when no spells. `src/tools/character.ts:317` |
| 13 | multiclass saves | **Fixed** (also skills and armor/weapon proficiencies). Save proficiencies of every class were shown (Rogue/Wizard/Cleric/Warlock: DEX, INT, WIS, CHA); the web sheet shows only the starting class's (DEX, INT). All class save modifiers carry `availableToMulticlass: false`; DDB applies those only for the starting class's features. | ✔ web sheet + raw modifiers |
| 14 | `edition` | Ignored by `get_race`, `get_background`, `get_feat`, `get_monster`: asking for 2014 silently returns 2024. | agents H1, H2 |

### Usability / output quality
- `search_monsters` with filters only (type + CR) returns nothing: filters apply to the first 200 monsters alphabetically (`src/tools/reference.ts:690`).
- `list_sources` unfiltered is ~59 kB (over the client output limit), no paging, no owned/not-owned flag.
- HTML entities (`&mdash;`, `&ndash;`…) and template placeholders (`{{proficiency#signed}}`) leak into output; duplicated headings ("Level 8: 8: …").
- Edition labels inconsistent: "(Legacy)", "[2014]", "★", or none.
- Not-found messages do not say whether content is missing or unowned (Great Weapon Master, Lucky, War Caster, Sentinel, Artificer, most 2014 Wizard schools).
- Raw upstream errors: `403 Forbidden` for a nonexistent character (also from `delete_character(1)`), `404 Not Found` for a deleted one, bare `400`/`500` for bad ids, duplicate/absent conditions, fractional HP.
- `get_spell` has no fuzzy fallback / "did you mean"; `use_ability` needs the exact name ("Lay On Hands: Healing Pool").
- `update_currency` overspend silently clamps to 0; `add_inventory_items` duplicates a held item instead of raising quantity.
- `get_character` does not show inventory (non-equipped), currency, conditions, death saves, inspiration, appearance — writes to those cannot be checked through the MCP.
- `formatClasses` in `src/resources/character.ts` sorts `char.classes` in place (mutates cached data).

## What works
Auth and token refresh; character/campaign listing; name lookup; resources (characters, character sheet, spells,
inventory, campaigns, party); AC, save DC, spell attack, skills, saves, proficiency bonus for single-class characters;
multiclass HP, proficiency and spell-slot table (Rogue 3 / Wizard 3 / Cleric 1 matched by hand); locked monsters
marked as locked; spell and condition edition switch; HP floor/cap; death saves; conditions incl. exhaustion level;
spell-slot and pact-slot updates with over-use rejection; `use_ability` counters; currency, gold, inspiration;
adding inventory items; rename and backstory; `delete_character` (deleted exactly the test character, others intact).

Full agent tables: kept outside the repo (session scratchpad), not committed.
