import { describe, it, expect, vi } from "vitest";
import { castSpell } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";
import type { DdbCharacter } from "../../src/types/character.js";

const baseCharacter: DdbCharacter = {
  id: 123,
  readonlyUrl: "https://example.com",
  name: "Test Wizard",
  race: { fullName: "Human", baseRaceName: "Human", isHomebrew: false, racialTraits: [] },
  classes: [
    {
      id: 1,
      definition: { name: "Wizard" },
      subclassDefinition: null,
      level: 5,
      isStartingClass: true,
      classFeatures: [],
    },
  ],
  level: 5,
  background: { definition: null },
  stats: [
    { id: 1, value: 10 },
    { id: 2, value: 14 },
    { id: 3, value: 15 },
    { id: 4, value: 16 },
    { id: 5, value: 12 },
    { id: 6, value: 8 },
  ],
  bonusStats: [],
  overrideStats: [],
  modifiers: { race: [], class: [], background: [], item: [], feat: [], condition: [] },
  baseHitPoints: 40,
  bonusHitPoints: null,
  overrideHitPoints: null,
  removedHitPoints: 0,
  temporaryHitPoints: 0,
  currentXp: 6500,
  alignmentId: 1,
  lifestyleId: 1,
  currencies: { cp: 0, sp: 0, ep: 0, gp: 100, pp: 0 },
  spells: { race: [], class: [], background: [], item: [], feat: [] },
  inventory: [],
  deathSaves: { failCount: 0, successCount: 0, isStabilized: false },
  traits: { personalityTraits: null, ideals: null, bonds: null, flaws: null, appearance: null },
  preferences: {},
  configuration: {},
  actions: {},
  feats: [],
  notes: { personalPossessions: null, backstory: null, otherNotes: null, allies: null, organizations: null },
  campaign: null,
} as unknown as DdbCharacter;

function fireballEntry(prepared: boolean) {
  return {
    id: 1,
    definition: {
      name: "Fireball",
      level: 3,
      school: "Evocation",
      description: "Boom",
      range: null,
      duration: null,
      activation: null,
      components: null,
      componentsDescription: null,
      concentration: false,
      ritual: false,
    },
    prepared,
    alwaysPrepared: false,
    usesSpellSlot: true,
  };
}

describe("castSpell — classSpells prepared filtering", () => {
  it("refuses to cast a classSpells-only spell that isn't prepared, and does not write", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classSpells: [{ characterClassId: 1, spells: [fireballEntry(false)] }],
      spellSlots: [{ level: 3, used: 0, available: 2 }],
    };

    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn(),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fireball" });
    const text = result.content[0].text;

    expect(text).toContain("known but not currently prepared");
    expect(client.put).not.toHaveBeenCalled();
  });

  it("still casts a classSpells-only spell that IS prepared, and writes the slot update", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classSpells: [{ characterClassId: 1, spells: [fireballEntry(true)] }],
      spellSlots: [{ level: 3, used: 0, available: 2 }],
    };

    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn().mockResolvedValue(undefined),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fireball" });
    const text = result.content[0].text;

    expect(text).toContain("Cast Fireball at level 3");
    expect(client.put).toHaveBeenCalledTimes(1);
    expect(client.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/spell/slots",
      { characterId: 123, level3: 1 },
      ["character:123"]
    );
  });

  it("refuses to cast at a level the character has no slots for, and does not write", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classSpells: [{ characterClassId: 1, spells: [fireballEntry(true)] }],
      spellSlots: [{ level: 1, used: 0, available: 4 }],
    };
    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn(),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fireball" });

    expect(result.content[0].text).toContain("has no level 3 spell slots");
    expect(client.put).not.toHaveBeenCalled();
  });

  it("casts with a pact slot and writes the level<N> body", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classes: [
        {
          id: 1,
          definition: { id: 9, name: "Warlock", spellPrepareType: null },
          subclassDefinition: null,
          level: 5,
          isStartingClass: true,
          classFeatures: [],
        },
      ] as unknown as DdbCharacter["classes"],
      classSpells: [{ characterClassId: 1, spells: [fireballEntry(false)] }],
      pactMagic: { level: 3, used: 0, available: 2 },
    };
    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn().mockResolvedValue(undefined),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fireball" });

    expect(result.content[0].text).toContain("using pact magic (level 3). Pact slots: 1/2 used");
    expect(client.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/spell/pact-magic",
      { characterId: 123, level3: 1 },
      ["character:123"]
    );
  });
});

describe("castSpell — cantrips and known-spells classes", () => {
  function entry(name: string, level: number, flags: Record<string, unknown> = {}) {
    return { ...fireballEntry(false), definition: { ...fireballEntry(false).definition, name, level }, ...flags };
  }

  it("casts an unflagged cantrip without touching spell slots (DDB never flags cantrips as prepared)", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classSpells: [{ characterClassId: 1, spells: [entry("Fire Bolt", 0)] }],
    };
    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn(),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fire Bolt" });

    expect(result.content[0].text).toContain("Cast Fire Bolt (cantrip)");
    expect(client.put).not.toHaveBeenCalled();
  });

  it("casts a spell of a known-spells class even though DDB leaves it unflagged", async () => {
    const character: DdbCharacter = {
      ...baseCharacter,
      classes: [
        {
          id: 7,
          definition: { id: 1, name: "Sorcerer", spellPrepareType: null },
          subclassDefinition: null,
          level: 5,
          isStartingClass: true,
          classFeatures: [],
        },
      ] as unknown as DdbCharacter["classes"],
      classSpells: [{ characterClassId: 7, spells: [entry("Fireball", 3)] }],
      spellSlots: [{ level: 3, used: 0, available: 2 }],
    };
    const client = {
      get: vi.fn().mockResolvedValue(character),
      put: vi.fn().mockResolvedValue(undefined),
    } as unknown as DdbClient;

    const result = await castSpell(client, { characterId: 123, spellName: "Fireball" });

    expect(result.content[0].text).toContain("Cast Fireball at level 3");
    expect(client.put).toHaveBeenCalledTimes(1);
  });
});

describe("castSpell — Paladin/Warlock multiclass slot choice", () => {
  function spellEntry(name: string, level: number) {
    return { ...fireballEntry(true), definition: { ...fireballEntry(true).definition, name, level } };
  }
  function multiclass(pactUsed: number, slotUsed: number): DdbCharacter {
    return {
      ...baseCharacter,
      classes: [
        { id: 1, definition: { id: 4, name: "Paladin", spellPrepareType: 1 }, subclassDefinition: null, level: 2, isStartingClass: true, classFeatures: [] },
        { id: 2, definition: { id: 7, name: "Warlock", spellPrepareType: null }, subclassDefinition: null, level: 2, isStartingClass: false, classFeatures: [] },
      ] as unknown as DdbCharacter["classes"],
      classSpells: [
        { characterClassId: 1, spells: [spellEntry("Heroism", 1)] },
        { characterClassId: 2, spells: [spellEntry("Hex", 1)] },
      ],
      spellSlots: [{ level: 1, used: slotUsed, available: 2 }],
      pactMagic: { level: 1, used: pactUsed, available: 2 },
    } as unknown as DdbCharacter;
  }
  function client(character: DdbCharacter): DdbClient {
    return { get: vi.fn().mockResolvedValue(character), put: vi.fn().mockResolvedValue(undefined) } as unknown as DdbClient;
  }
  const SLOTS = "https://character-service.dndbeyond.com/character/v5/spell/slots";
  const PACT = "https://character-service.dndbeyond.com/character/v5/spell/pact-magic";

  it("casts a Paladin spell with a regular slot, not a pact slot", async () => {
    const c = client(multiclass(0, 0));
    const result = await castSpell(c, { characterId: 123, spellName: "Heroism" });
    expect(result.content[0].text).toContain("Cast Heroism at level 1");
    expect(c.put).toHaveBeenCalledWith(SLOTS, { characterId: 123, level1: 1 }, ["character:123"]);
  });

  it("casts a Warlock spell with a pact slot", async () => {
    const c = client(multiclass(0, 0));
    await castSpell(c, { characterId: 123, spellName: "Hex" });
    expect(c.put).toHaveBeenCalledWith(PACT, { characterId: 123, level1: 1 }, ["character:123"]);
  });

  it("falls back to a regular slot when the pact slots are used up", async () => {
    const c = client(multiclass(2, 0));
    const result = await castSpell(c, { characterId: 123, spellName: "Hex" });
    expect(result.content[0].text).toContain("Cast Hex at level 1");
    expect(c.put).toHaveBeenCalledWith(SLOTS, { characterId: 123, level1: 1 }, ["character:123"]);
  });

  it("falls back to a pact slot when the regular slots are used up", async () => {
    const c = client(multiclass(0, 2));
    const result = await castSpell(c, { characterId: 123, spellName: "Heroism" });
    expect(result.content[0].text).toContain("using pact magic");
    expect(c.put).toHaveBeenCalledWith(PACT, { characterId: 123, level1: 1 }, ["character:123"]);
  });

  it("refuses without writing when both kinds are used up", async () => {
    const c = client(multiclass(2, 2));
    const result = await castSpell(c, { characterId: 123, spellName: "Heroism" });
    expect(result.content[0].text).toBe("No slot left to cast Heroism at level 1 (level 1 slots 2/2 used; pact slots 2/2 used).");
    expect(c.put).not.toHaveBeenCalled();
  });
});
