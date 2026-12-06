import { describe, it, expect, vi } from "vitest";
import { collectSpells, getUsableSpells } from "../../src/utils/character-spells.js";
import { withSubclassSpells } from "../../src/utils/subclass-spells.js";
import type { DdbClient } from "../../src/api/client.js";
import type { DdbCharacter, DdbSpell } from "../../src/types/character.js";

function spell(name: string, level: number, flags: Partial<DdbSpell> = {}): DdbSpell {
  return {
    id: 1,
    definition: {
      name,
      level,
      school: "Evocation",
      description: "",
      range: null,
      duration: null,
      activation: null,
      components: null,
      componentsDescription: null,
      concentration: false,
      ritual: false,
    },
    prepared: false,
    alwaysPrepared: false,
    usesSpellSlot: level > 0,
    ...flags,
  } as DdbSpell;
}

function character(overrides: Partial<DdbCharacter>): DdbCharacter {
  return {
    classes: [],
    spells: { race: [], class: [], background: [], item: [], feat: [] },
    classSpells: [],
    ...overrides,
  } as unknown as DdbCharacter;
}

const names = (spells: DdbSpell[]) => spells.map((s) => s.definition.name).sort();

describe("collectSpells", () => {
  it("merges v5 classSpells with the legacy spells.* lists and subclass spells", () => {
    const c = character({
      classSpells: [
        { characterClassId: 1, spells: [spell("Entangle", 1), spell("Goodberry", 1)] },
        { characterClassId: 2, spells: null },
      ],
      spells: { class: [spell("Charm Person", 1)], race: [spell("Misty Step", 2)], background: null, item: [], feat: [] },
      subclassSpells: [spell("Moonbeam", 2)],
    });
    expect(names(collectSpells(c))).toEqual(["Charm Person", "Entangle", "Goodberry", "Misty Step", "Moonbeam"]);
  });

  it("tolerates a missing classSpells field", () => {
    const c = character({
      classSpells: undefined,
      spells: { class: [spell("Charm Person", 1)], race: null, background: null, item: null, feat: null },
    });
    expect(names(collectSpells(c))).toEqual(["Charm Person"]);
  });
});

describe("getUsableSpells", () => {
  it("includes cantrips, which DDB never flags as prepared", () => {
    const char = character({
      classSpells: [{ characterClassId: 1, spells: [spell("Guidance", 0), spell("Thorn Whip", 0)] }],
    });
    expect(names(getUsableSpells(char))).toEqual(["Guidance", "Thorn Whip"]);
  });

  it("includes feat spells even when DDB leaves them unflagged", () => {
    const char = character({
      spells: { race: [], class: [], background: [], item: [], feat: [spell("Shillelagh", 0), spell("Healing Word", 1)] },
    });
    expect(names(getUsableSpells(char))).toEqual(["Healing Word", "Shillelagh"]);
  });

  it("keeps unprepared class spells out", () => {
    const char = character({
      classSpells: [{ characterClassId: 1, spells: [spell("Faerie Fire", 1, { prepared: true }), spell("Entangle", 1)] }],
    });
    expect(names(getUsableSpells(char))).toEqual(["Faerie Fire"]);
  });

  it("shows every spell of a known-spells class, which DDB leaves unflagged", () => {
    const char = character({
      classes: [{ id: 7, definition: { id: 1, name: "Warlock", spellPrepareType: null } }] as any,
      classSpells: [{ characterClassId: 7, spells: [spell("Toll the Dead", 0), spell("Hex", 1), spell("False Life", 1)] }],
    });
    expect(names(getUsableSpells(char))).toEqual(["False Life", "Hex", "Toll the Dead"]);
  });

  it("shows only prepared spells of a preparing class, even when countsAsKnownSpell is set", () => {
    const char = character({
      classes: [{ id: 7, definition: { id: 1, name: "Wizard", spellPrepareType: 1 } }] as any,
      classSpells: [
        {
          characterClassId: 7,
          spells: [
            spell("Shield", 1, { countsAsKnownSpell: true }),
            spell("Sleep", 1, { countsAsKnownSpell: true }),
            spell("Mage Armor", 1, { prepared: true }),
          ],
        },
      ],
    });
    expect(names(getUsableSpells(char))).toEqual(["Mage Armor"]);
  });

  it("does not guess a class is a known-spells class when its type is missing and nothing is flagged", () => {
    const char = character({
      classSpells: [{ characterClassId: 9, spells: [spell("Fireball", 3)] }],
    });
    expect(getUsableSpells(char)).toEqual([]);
  });

  it("honours countsAsKnownSpell for casters whose class type is not in the payload (bard/sorcerer)", () => {
    const char = character({
      classSpells: [
        { characterClassId: 3, spells: [spell("Cure Wounds", 1, { countsAsKnownSpell: true }), spell("Thunderwave", 1)] },
      ],
    });
    expect(names(getUsableSpells(char))).toEqual(["Cure Wounds"]);
  });

  it("keeps the prepared copy when a spell appears twice, and lists it once", () => {
    const char = character({
      classSpells: [{ characterClassId: 1, spells: [spell("Cure Wounds", 1)] }],
      spells: { race: [], class: [spell("Cure Wounds", 1, { alwaysPrepared: true })], background: [], item: [], feat: [] },
      subclassSpells: [spell("Cure Wounds", 1, { alwaysPrepared: true })],
    });
    const usable = getUsableSpells(char);
    expect(usable).toHaveLength(1);
    expect(usable[0].alwaysPrepared).toBe(true);
  });
});

describe("withSubclassSpells", () => {
  const druid = {
    id: 1,
    definition: { id: 2190878, name: "Druid" },
    subclassDefinition: { id: 2190917, name: "Circle of the Moon", classFeatures: [] },
    level: 5,
    isStartingClass: true,
    classFeatures: [],
  };

  it("fetches always-prepared spells for the subclass at the class level", async () => {
    const client = { get: vi.fn().mockResolvedValue([spell("Moonbeam", 2)]) } as unknown as DdbClient;
    const result = await withSubclassSpells(client, character({ classes: [druid] as any }));

    expect(vi.mocked(client.get).mock.calls[0][0]).toContain("classId=2190917&classLevel=5");
    expect(names(result.subclassSpells!)).toEqual(["Moonbeam"]);
    expect(result.subclassSpells![0].alwaysPrepared).toBe(true);
    expect(names(getUsableSpells(result))).toEqual(["Moonbeam"]);
  });

  it("makes no request for a class without a subclass id", async () => {
    const client = { get: vi.fn() } as unknown as DdbClient;
    const char = character({ classes: [{ ...druid, subclassDefinition: null }] as any });
    expect(await withSubclassSpells(client, char)).toBe(char);
    expect(client.get).not.toHaveBeenCalled();
  });

  it("still returns the character when the lookup fails", async () => {
    const client = { get: vi.fn().mockRejectedValue(new Error("boom")) } as unknown as DdbClient;
    const result = await withSubclassSpells(client, character({ classes: [druid] as any }));
    expect(result.subclassSpells).toEqual([]);
  });
});
