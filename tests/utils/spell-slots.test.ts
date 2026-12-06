import { describe, it, expect } from "vitest";
import { computeSpellSlots, getPactMagicState } from "../../src/utils/character-spell-slots.js";
import type { DdbCharacter } from "../../src/types/character.js";

// Slot tables as DDB reports them in definition.spellRules.levelSpellSlots
// (only the rows these tests need; index = class level).
function table(rows: Record<number, number[]>): number[][] {
  const t = Array.from({ length: 21 }, () => [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  for (const [lvl, row] of Object.entries(rows)) t[Number(lvl)] = row;
  return t;
}

function cls(
  name: string,
  level: number,
  opts: {
    canCast?: boolean;
    subCanCast?: boolean;
    divisor?: number;
    rounding?: number;
    slots?: Record<number, number[]>;
    noRules?: boolean;
  }
) {
  return {
    id: 1,
    definition: {
      id: 1,
      name,
      canCastSpells: opts.canCast ?? false,
      spellRules: opts.noRules
        ? null
        : {
            multiClassSpellSlotDivisor: opts.divisor ?? 1,
            multiClassSpellSlotRounding: opts.rounding ?? 1,
            levelSpellSlots: table(opts.slots ?? {}),
          },
    },
    subclassDefinition:
      opts.subCanCast === undefined ? null : { name: "Sub", canCastSpells: opts.subCanCast, classFeatures: [] },
    level,
    isStartingClass: true,
    classFeatures: [],
  };
}

function char(classes: unknown[], extra: Partial<DdbCharacter> = {}): DdbCharacter {
  return { name: "T", classes, spellSlots: [], pactMagic: [], ...extra } as unknown as DdbCharacter;
}

describe("computeSpellSlots", () => {
  it("uses a single caster's own table and keeps DDB's used counts", () => {
    const wizard = cls("Wizard", 6, { canCast: true, slots: { 6: [4, 3, 3, 0, 0, 0, 0, 0, 0] } });
    const result = computeSpellSlots(char([wizard], { spellSlots: [{ level: 2, used: 1, available: 0 }] }));

    expect(result.spellSlots).toEqual([
      { level: 1, used: 0, available: 4 },
      { level: 2, used: 1, available: 3 },
      { level: 3, used: 0, available: 3 },
    ]);
    expect(result.pactMagic).toBeNull();
  });

  it("counts subclass casters (Arcane Trickster) but ignores non-caster tables", () => {
    const trickster = cls("Rogue", 11, { canCast: false, subCanCast: true, divisor: 3, slots: { 11: [4, 3, 0, 0, 0, 0, 0, 0, 0] } });
    const fighter = cls("Fighter", 2, { canCast: false, divisor: 3 });
    const barbarian = cls("Barbarian", 3, { canCast: false, slots: { 3: [2, 0, 0, 0, 0, 0, 0, 0, 0] } });

    expect(computeSpellSlots(char([trickster, fighter])).spellSlots.map((s) => s.available)).toEqual([4, 3]);
    expect(computeSpellSlots(char([barbarian])).spellSlots).toEqual([]);
  });

  it("uses the multiclass table for two or more casters, rounding per class", () => {
    // Wizard 3 (3) + Paladin 5 (floor 5/2 = 2) + Artificer 3 (ceil 3/2 = 2) = caster level 7
    const wizard = cls("Wizard", 3, { canCast: true });
    const paladin = cls("Paladin", 5, { canCast: true, divisor: 2, rounding: 1 });
    const artificer = cls("Artificer", 3, { canCast: true, divisor: 2, rounding: 2 });

    const result = computeSpellSlots(char([wizard, paladin, artificer]));
    expect(result.spellSlots.map((s) => [s.level, s.available])).toEqual([[1, 4], [2, 3], [3, 3], [4, 1]]);
  });

  it("trusts the totals the API reports when the class rules are not in the payload", () => {
    const wizard = cls("Wizard", 5, { canCast: true, noRules: true });
    const result = computeSpellSlots(
      char([wizard], { spellSlots: [{ level: 1, used: 1, available: 4 }, { level: 2, used: 0, available: 0 }] })
    );
    expect(result.spellSlots).toEqual([{ level: 1, used: 1, available: 4 }]);
  });

  it("returns warlock pact slots separately at the pact level", () => {
    const warlock = cls("Warlock", 13, { canCast: true, slots: { 13: [0, 0, 0, 0, 3, 0, 0, 0, 0] } });
    const result = computeSpellSlots(char([warlock], { pactMagic: [{ level: 5, used: 2, available: 0 }] }));

    expect(result.pactMagic).toEqual({ level: 5, used: 2, available: 3 });
    expect(result.spellSlots).toEqual([]);
  });

  it("handles a warlock multiclass with both slot kinds", () => {
    const warlock = cls("Warlock", 2, { canCast: true, slots: { 2: [2, 0, 0, 0, 0, 0, 0, 0, 0] } });
    const sorcerer = cls("Sorcerer", 3, { canCast: true, slots: { 3: [4, 2, 0, 0, 0, 0, 0, 0, 0] } });
    const result = computeSpellSlots(char([warlock, sorcerer]));

    expect(result.pactMagic).toEqual({ level: 1, used: 0, available: 2 });
    expect(result.spellSlots.map((s) => s.available)).toEqual([4, 2]);
  });
});

describe("getPactMagicState", () => {
  it("accepts the older single-object shape", () => {
    const c = char([cls("Warlock", 5, { canCast: true, noRules: true })], {
      pactMagic: { level: 3, used: 1, available: 2 },
    });
    expect(getPactMagicState(c)).toEqual({ level: 3, used: 1, available: 2 });
  });

  it("derives the slot level and count from the Warlock level when the rules are missing", () => {
    const warlock = cls("Warlock", 10, { canCast: true, noRules: true });
    const c = char([warlock], {
      pactMagic: [1, 2, 3, 4, 5].map((level) => ({ level, used: level === 5 ? 1 : 0, available: 0 })),
    });
    expect(getPactMagicState(c)).toEqual({ level: 5, used: 1, available: 2 });
  });

  it("returns null for a character that is not a Warlock", () => {
    expect(getPactMagicState(char([cls("Wizard", 5, { canCast: true })]))).toBeNull();
  });
});
