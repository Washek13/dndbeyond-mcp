/**
 * Spell collection for a character sheet.
 *
 * D&D Beyond v5 moved class spells out of `spells.class` into `classSpells` (grouped by
 * class), flags neither cantrips nor feat spells as prepared, and leaves the spells of
 * "known spells" classes (Warlock, Bard, Sorcerer) unflagged too. Subclass spell lists
 * are not in the character payload at all (see ./subclass-spells.ts).
 *
 * Consolidated from elsoybean f51878e (classSpells, countsAsKnownSpell) and AlbanT
 * 1a905c2/946c470 (cantrips, feat spells, known-spells classes, subclass spells); one
 * implementation is kept, see docs/PORTING-NOTES.md.
 */

import type { DdbCharacter, DdbClassSpellGroup, DdbSpell } from "../types/character.js";

/** Every spell attached to the character, in no particular state and not de-duplicated. */
export function collectSpells(char: DdbCharacter): DdbSpell[] {
  return [
    ...(char.spells?.class ?? []),
    ...(char.spells?.race ?? []),
    ...(char.spells?.background ?? []),
    ...(char.spells?.item ?? []),
    ...(char.spells?.feat ?? []),
    ...(char.classSpells ?? []).flatMap((group) => group.spells ?? []),
    ...(char.subclassSpells ?? []),
  ];
}

/**
 * Whether the class behind a classSpells group prepares its spells (Wizard, Cleric,
 * Druid: spellPrepareType 1), knows a fixed list (Warlock, Bard, Sorcerer: null or
 * another value) or is unknown (payload without the class definition fields).
 */
function groupSpellMode(char: DdbCharacter, group: DdbClassSpellGroup): "prepares" | "knows" | "unknown" {
  const cls = (char.classes ?? []).find((c) => c.id === group.characterClassId);
  const prepareType = cls?.definition.spellPrepareType;
  if (prepareType === undefined) return "unknown";
  return prepareType === 1 ? "prepares" : "knows";
}

/**
 * Spells the character can cast today, de-duplicated by name (the first copy that
 * qualifies wins):
 *  - cantrips (never flagged as prepared),
 *  - prepared and always-prepared spells,
 *  - every spell of a known-spells class,
 *  - spells flagged `countsAsKnownSpell` unless their class is known to prepare,
 *  - feat spells (Magic Initiate and similar, never flagged).
 * A prepared caster's unprepared spellbook entries stay out on purpose.
 */
export function getUsableSpells(char: DdbCharacter): DdbSpell[] {
  const knownList = new Set<DdbSpell>();
  const preparedClassSpells = new Set<DdbSpell>();
  for (const group of char.classSpells ?? []) {
    const mode = groupSpellMode(char, group);
    for (const spell of group.spells ?? []) {
      if (mode === "knows") knownList.add(spell);
      if (mode === "prepares") preparedClassSpells.add(spell);
    }
  }
  const featSpells = new Set<DdbSpell>(char.spells?.feat ?? []);

  const byName = new Map<string, DdbSpell>();
  for (const spell of collectSpells(char)) {
    const usable =
      spell.definition.level === 0 ||
      spell.prepared ||
      spell.alwaysPrepared ||
      featSpells.has(spell) ||
      knownList.has(spell) ||
      (Boolean(spell.countsAsKnownSpell) && !preparedClassSpells.has(spell));
    if (usable && !byName.has(spell.definition.name)) byName.set(spell.definition.name, spell);
  }
  return [...byName.values()];
}
