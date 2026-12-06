import { describe, it, expect } from "vitest";
import {
  calculateAc,
  calculateCurrentHp,
  calculateMaxHp,
  computeFinalAbilityScore,
  sumModifierBonuses,
} from "../../src/utils/character-calculations.js";
import type { DdbCharacter, DdbInventoryItem, DdbModifier } from "../../src/types/character.js";

// Regression tests for the max-HP / AC fixes. Payload shapes follow real DDB characters
// (see the fork commits credited in docs/PORTING-NOTES.md).

type ModifierGroups = Record<string, DdbModifier[]>;

function modifiers(groups: Partial<ModifierGroups> = {}): ModifierGroups {
  return { race: [], class: [], background: [], item: [], feat: [], condition: [], ...groups };
}

function character(opts: {
  stats: number[]; // STR..CHA
  classes?: Array<[string, number]>;
  modifiers?: ModifierGroups;
  items?: Array<Record<string, unknown>>;
  baseHitPoints?: number;
  bonusHitPoints?: number | null;
}): DdbCharacter {
  return {
    stats: opts.stats.map((value, i) => ({ id: i + 1, value })),
    bonusStats: [],
    overrideStats: [],
    classes: (opts.classes ?? [["Fighter", 1]]).map(([name, level], i) => ({
      id: i + 1,
      definition: { id: i + 1, name },
      subclassDefinition: null,
      level,
      isStartingClass: i === 0,
      classFeatures: [],
    })),
    modifiers: opts.modifiers ?? modifiers(),
    inventory: (opts.items ?? []).map((definition, i) => ({ id: i, equipped: true, quantity: 1, definition })),
    baseHitPoints: opts.baseHitPoints ?? 10,
    bonusHitPoints: opts.bonusHitPoints ?? null,
    overrideHitPoints: null,
    removedHitPoints: 0,
  } as unknown as DdbCharacter;
}

const setUnarmored = (value: number | null, statId: number | null = null) =>
  ({ type: "set", subType: "unarmored-armor-class", value, statId }) as unknown as DdbModifier;

describe("calculateMaxHp", () => {
  it("adds the CON modifier once per level on top of the hit dice rolls", () => {
    // Druid 5, CON 12 (+1): rolls 8 + 4 x 5 = 28, plus 5 x +1
    const char = character({ stats: [14, 13, 12, 11, 18, 10], classes: [["Druid", 5]], baseHitPoints: 28 });
    expect(calculateMaxHp(char)).toBe(33);
  });

  it("matches the sheet for a real Lizardfolk bard payload (DDB shows 31)", () => {
    // Character with rolls 14, bonus 11, CON 14 (+2), level 3: base + bonus alone is 25.
    const char = character({
      stats: [8, 14, 14, 8, 13, 17],
      classes: [["Bard", 3]],
      baseHitPoints: 14,
      bonusHitPoints: 11,
    });
    expect(calculateMaxHp(char)).toBe(31);
    expect(calculateCurrentHp(char)).toBe(31);
  });

  it("adds hit-points-per-level bonuses (Dwarven Toughness, Tough)", () => {
    // Barbarian 3, CON 15 (+2), +1 per level
    const char = character({
      stats: [15, 13, 15, 8, 12, 8],
      classes: [["Barbarian", 3]],
      baseHitPoints: 26,
      modifiers: modifiers({ race: [{ type: "bonus", subType: "hit-points-per-level", value: 1 } as DdbModifier] }),
    });
    expect(calculateMaxHp(char)).toBe(26 + 3 * 3);
  });

  it("uses the manual override as is", () => {
    const char = { ...character({ stats: [10, 10, 16, 10, 10, 10] }), overrideHitPoints: 50 } as DdbCharacter;
    expect(calculateMaxHp(char)).toBe(50);
  });

  it("tolerates a character without a classes array", () => {
    const char = { baseHitPoints: 12, bonusHitPoints: null, overrideHitPoints: null } as unknown as DdbCharacter;
    expect(calculateMaxHp(char)).toBe(12);
  });
});

describe("calculateAc", () => {
  it("recognises medium armor and a shield whose type DDB left empty", () => {
    // Scale Mail { type: "", armorTypeId: 2 } + Shield, DEX 14 (+2 cap)
    const char = character({
      stats: [10, 14, 10, 10, 10, 10],
      items: [
        { name: "Scale Mail", type: "", filterType: "Armor", armorTypeId: 2, armorClass: 14 },
        { name: "Shield", type: "", filterType: "Armor", armorTypeId: 4, armorClass: 2 },
      ],
    });
    expect(calculateAc(char)).toBe(18);
  });

  it("detects a shield by name and filterType when type and armorTypeId are missing", () => {
    const char = character({
      stats: [10, 14, 10, 10, 10, 10],
      items: [{ name: "Shield", type: "", filterType: "Armor", armorClass: 2 }],
    });
    expect(calculateAc(char)).toBe(14); // 10 + 2 DEX + 2 shield
  });

  it("applies natural armor that adds DEX (Lizardfolk 13 + DEX)", () => {
    const char = character({
      stats: [10, 14, 10, 10, 10, 10],
      modifiers: modifiers({ race: [setUnarmored(3)] }),
    });
    expect(calculateAc(char)).toBe(15);
  });

  it("combines natural armor and a shield (real payload => 17)", () => {
    const char = character({
      stats: [10, 14, 10, 10, 10, 10],
      modifiers: modifiers({ race: [setUnarmored(3)] }),
      items: [
        { name: "Shield", type: "", filterType: "Armor", armorClass: 2 },
        { name: "Rapier", type: "Rapier", filterType: "Weapon", armorClass: null },
      ],
    });
    expect(calculateAc(char)).toBe(17);
  });

  it("applies natural armor that ignores DEX (Tortle 17 + shield)", () => {
    const char = character({
      stats: [14, 12, 13, 10, 15, 8],
      modifiers: modifiers({
        race: [setUnarmored(7), { type: "ignore", subType: "unarmored-dex-ac-bonus", value: null } as DdbModifier],
      }),
      items: [{ name: "Shield", type: "Shield", filterType: "Armor", armorTypeId: 4, armorClass: 2 }],
    });
    expect(calculateAc(char)).toBe(19);
  });

  it("reads Unarmored Defense from the modifier's stat (Barbarian CON, Monk WIS)", () => {
    const barbarian = character({
      stats: [15, 14, 16, 8, 10, 14],
      classes: [["Barbarian", 2]],
      modifiers: modifiers({ class: [setUnarmored(null, 3)] }),
    });
    const monk = character({
      stats: [12, 14, 8, 13, 16, 15],
      classes: [["Monk", 2]],
      modifiers: modifiers({ class: [setUnarmored(null, 5)] }),
    });
    expect(calculateAc(barbarian)).toBe(10 + 2 + 3);
    expect(calculateAc(monk)).toBe(10 + 2 + 3);
  });

  it("falls back to the class name for Unarmored Defense when the payload has no modifier", () => {
    const barbarian = character({ stats: [15, 14, 16, 8, 10, 14], classes: [["Barbarian", 2]] });
    expect(calculateAc(barbarian)).toBe(10 + 2 + 3);
  });

  it("takes the best unarmored formula instead of stacking them", () => {
    // Lizardfolk Barbarian: natural armor 13 + DEX (+2) = 15, Unarmored Defense with CON +4
    // = 16. The better formula wins; they never add up.
    const char = character({
      stats: [15, 14, 18, 8, 10, 14],
      classes: [["Barbarian", 2]],
      modifiers: modifiers({ race: [setUnarmored(3)], class: [setUnarmored(null, 3)] }),
    });
    expect(calculateAc(char)).toBe(10 + 2 + 4);
  });

  it("ignores unarmored modifiers while wearing armor", () => {
    const char = character({
      stats: [10, 14, 16, 10, 10, 10],
      modifiers: modifiers({ class: [setUnarmored(null, 3)] }),
      items: [{ name: "Leather", type: "Light Armor", filterType: "Armor", armorTypeId: 1, armorClass: 11 }],
    });
    expect(calculateAc(char)).toBe(13);
  });

  it("picks the best of several equipped armors", () => {
    const char = character({
      stats: [10, 10, 10, 10, 10, 10],
      items: [
        { name: "Leather", type: "Light Armor", filterType: "Armor", armorTypeId: 1, armorClass: 11 },
        { name: "Plate", type: "Heavy Armor", filterType: "Armor", armorTypeId: 3, armorClass: 18 },
      ],
    });
    expect(calculateAc(char)).toBe(18);
  });
});

describe("item modifiers only count while the item is active", () => {
  const ring = (equipped: boolean, isAttuned: boolean): DdbInventoryItem =>
    ({ id: 1, equipped, isAttuned, quantity: 1, definition: { id: 77, name: "Ring of Protection" } }) as unknown as DdbInventoryItem;
  const ringBonus = {
    type: "bonus",
    subType: "armor-class",
    value: 1,
    componentId: 77,
    requiresAttunement: true,
  } as DdbModifier;

  it("counts an equipped, attuned item", () => {
    expect(sumModifierBonuses(modifiers({ item: [ringBonus] }), "armor-class", [ring(true, true)])).toBe(1);
  });

  it("ignores an unequipped item and an unattuned item that requires attunement", () => {
    expect(sumModifierBonuses(modifiers({ item: [ringBonus] }), "armor-class", [ring(false, true)])).toBe(0);
    expect(sumModifierBonuses(modifiers({ item: [ringBonus] }), "armor-class", [ring(true, false)])).toBe(0);
  });

  it("does not filter when no inventory is supplied (legacy callers)", () => {
    expect(sumModifierBonuses(modifiers({ item: [ringBonus] }), "armor-class")).toBe(1);
  });

  it("counts stacking-bonus modifiers and falls back to fixedValue", () => {
    const mods = modifiers({
      feat: [
        { type: "stacking-bonus", subType: "armor-class", value: 1 } as DdbModifier,
        { type: "bonus", subType: "armor-class", value: null, fixedValue: 2 } as DdbModifier,
      ],
    });
    expect(sumModifierBonuses(mods, "armor-class")).toBe(3);
  });

  it("feeds calculateAc: an unattuned Ring of Protection adds nothing", () => {
    const base = {
      stats: [10, 10, 10, 10, 10, 10],
      modifiers: modifiers({ item: [ringBonus] }),
    };
    const attuned = character(base);
    attuned.inventory = [ring(true, true)];
    const unattuned = character(base);
    unattuned.inventory = [ring(true, false)];
    expect(calculateAc(attuned)).toBe(11);
    expect(calculateAc(unattuned)).toBe(10);
  });
});

describe("computeFinalAbilityScore set modifiers", () => {
  const base = [{ id: 1, value: 12 }];

  it("raises a score to a set value (Belt of Giant Strength) but never lowers it", () => {
    const belt = modifiers({ item: [{ type: "set", subType: "strength-score", value: 21 } as DdbModifier] });
    expect(computeFinalAbilityScore(base, [], [], belt, 1)).toBe(21);

    const weakBelt = modifiers({ item: [{ type: "set", subType: "strength-score", value: 19 } as DdbModifier] });
    expect(computeFinalAbilityScore([{ id: 1, value: 20 }], [], [], weakBelt, 1)).toBe(20);
  });

  it("lets a manual override win over everything", () => {
    const belt = modifiers({ item: [{ type: "set", subType: "strength-score", value: 21 } as DdbModifier] });
    expect(computeFinalAbilityScore(base, [], [{ id: 1, value: 8 }], belt, 1)).toBe(8);
  });
});
