/**
 * Spell slot and pact magic totals.
 *
 * D&D Beyond's character payload returns `spellSlots`/`pactMagic` with `used` counts but
 * often `available: 0`; the web app derives the real totals from the class `spellRules`.
 * `pactMagic` is a single object in older payloads and one row per slot level in v5.
 *
 * Totals are derived from the class rules (AlbanT/dndbeyond-mcp acd76e4, Alban Tilanus),
 * falling back to the Warlock level table (grahamethompson/dndbeyond-mcp 65fdac5, Grahame
 * Thompson) and always trusting an `available` value the API does report.
 */

import type { DdbCharacter } from "../types/character.js";

export interface SlotState {
  level: number;
  used: number;
  available: number;
}

export interface ComputedSpellSlots {
  /** Regular spell slots with available > 0, ascending by level. */
  spellSlots: SlotState[];
  /** Warlock pact slots, or null when the character has none. */
  pactMagic: SlotState | null;
}

/** PHB multiclass spellcaster table, indexed by caster level (0-20). */
const MULTICLASS_SPELL_SLOTS: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 0, 0, 0, 0, 0, 0],
  [3, 0, 0, 0, 0, 0, 0, 0, 0],
  [4, 2, 0, 0, 0, 0, 0, 0, 0],
  [4, 3, 0, 0, 0, 0, 0, 0, 0],
  [4, 3, 2, 0, 0, 0, 0, 0, 0],
  [4, 3, 3, 0, 0, 0, 0, 0, 0],
  [4, 3, 3, 1, 0, 0, 0, 0, 0],
  [4, 3, 3, 2, 0, 0, 0, 0, 0],
  [4, 3, 3, 3, 1, 0, 0, 0, 0],
  [4, 3, 3, 3, 2, 0, 0, 0, 0],
  [4, 3, 3, 3, 2, 1, 0, 0, 0],
  [4, 3, 3, 3, 2, 1, 0, 0, 0],
  [4, 3, 3, 3, 2, 1, 1, 0, 0],
  [4, 3, 3, 3, 2, 1, 1, 0, 0],
  [4, 3, 3, 3, 2, 1, 1, 1, 0],
  [4, 3, 3, 3, 2, 1, 1, 1, 0],
  [4, 3, 3, 3, 2, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1],
];

type ClassEntry = DdbCharacter["classes"][number];

export function isWarlock(cls: ClassEntry): boolean {
  return cls.definition.name.toLowerCase() === "warlock";
}

function isCaster(cls: ClassEntry): boolean {
  return Boolean(cls.definition.canCastSpells || cls.subclassDefinition?.canCastSpells);
}

/** Pact slot count by Warlock level (PHB), used when the class rules are not in the payload. */
function warlockPactSlotCount(level: number): number {
  if (level < 1) return 0;
  if (level === 1) return 1;
  if (level < 11) return 2;
  if (level < 17) return 3;
  return 4;
}

/**
 * Pact magic state, normalizing both payload shapes. Returns null when the character has
 * no pact slots.
 */
export function getPactMagicState(char: DdbCharacter): SlotState | null {
  const pactMagic = char.pactMagic;

  // Older payloads and test fixtures: one object, `available` meaningful.
  if (pactMagic && !Array.isArray(pactMagic)) {
    return pactMagic.available > 0 ? pactMagic : null;
  }

  const warlocks = (char.classes ?? []).filter(isWarlock);
  const warlockLevel = warlocks.reduce((total, cls) => total + cls.level, 0);
  if (warlockLevel === 0) return null;

  // Prefer the class rules: the row for the Warlock's level has exactly one non-zero entry.
  let level = Math.min(Math.ceil(warlockLevel / 2), 5);
  let available = warlockPactSlotCount(warlockLevel);
  const rules = warlocks[0].definition.spellRules;
  const row = rules?.levelSpellSlots?.[warlocks[0].level] ?? [];
  const idx = row.findIndex((n) => n > 0);
  if (idx >= 0) {
    level = idx + 1;
    available = row[idx];
  }

  const apiRow = Array.isArray(pactMagic) ? pactMagic.find((slot) => slot.level === level) : undefined;
  if (apiRow && apiRow.available > 0) available = apiRow.available;
  return { level, used: apiRow?.used ?? 0, available };
}

export function computeSpellSlots(char: DdbCharacter): ComputedSpellSlots {
  const classes = char.classes ?? [];
  const casters = classes.filter((c) => isCaster(c) && c.definition.spellRules);
  const regular = casters.filter((c) => !isWarlock(c));

  let table: number[] = [];
  if (regular.length === 1) {
    const cls = regular[0];
    table = cls.definition.spellRules!.levelSpellSlots[cls.level] ?? [];
  } else if (regular.length > 1) {
    const casterLevel = regular.reduce((sum, cls) => {
      const rules = cls.definition.spellRules!;
      const divisor = rules.multiClassSpellSlotDivisor || 1;
      const round = rules.multiClassSpellSlotRounding === 2 ? Math.ceil : Math.floor;
      return sum + round(cls.level / divisor);
    }, 0);
    table = MULTICLASS_SPELL_SLOTS[Math.min(casterLevel, 20)];
  }

  // Slot totals per level: derived from the rules, overridden by what the API reports.
  const available = new Map<number, number>();
  table.forEach((count, i) => {
    if (count > 0) available.set(i + 1, count);
  });
  for (const row of char.spellSlots ?? []) {
    if (row.available > 0) available.set(row.level, row.available);
  }

  const spellSlots: SlotState[] = [...available.entries()]
    .sort(([a], [b]) => a - b)
    .map(([level, count]) => ({
      level,
      used: char.spellSlots?.find((s) => s.level === level)?.used ?? 0,
      available: count,
    }));

  return { spellSlots, pactMagic: getPactMagicState(char) };
}
