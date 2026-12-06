import { describe, it, expect, vi } from "vitest";
import { getCharacter, setSpecies, resolveChoices, useAbility, addInventoryItems } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";
import type { DdbCharacter } from "../../src/types/character.js";

function makeClient(get: unknown): DdbClient {
  return {
    get: typeof get === "function" ? vi.fn(get as never) : vi.fn().mockResolvedValue(get),
    getRaw: vi.fn(),
    put: vi.fn().mockResolvedValue({}),
    post: vi.fn().mockResolvedValue({}),
    invalidateCache: vi.fn(),
  } as unknown as DdbClient;
}

const base = {
  id: 1,
  readonlyUrl: "",
  name: "Tester",
  race: { fullName: "Human", baseRaceName: "Human", isHomebrew: false, racialTraits: [] },
  classes: [{ id: 9, definition: { id: 5, name: "Wizard" }, subclassDefinition: null, level: 5, isStartingClass: true }],
  background: { definition: null },
  stats: [1, 2, 3, 4, 5, 6].map((id) => ({ id, value: 10 })),
  bonusStats: [], overrideStats: [],
  modifiers: { race: [], class: [], background: [], item: [], feat: [], condition: [] },
  baseHitPoints: 20, bonusHitPoints: 0, overrideHitPoints: null, removedHitPoints: 0, temporaryHitPoints: 0,
  currentXp: 0, alignmentId: 1, lifestyleId: 1,
  currencies: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
  spells: { race: [], class: [], background: [], item: [], feat: [] },
  inventory: [],
  deathSaves: { failCount: 0, successCount: 0, isStabilized: false },
  traits: { personalityTraits: null, ideals: null, bonds: null, flaws: null, appearance: null },
  preferences: {}, configuration: { abilityScoreType: 2, startingEquipmentType: 1 },
  actions: {}, campaign: null, feats: [],
  notes: { personalPossessions: null, backstory: null, otherNotes: null, allies: null, organizations: null },
} as unknown as DdbCharacter;

describe("get_character sheet additions (#12, #6, #9)", () => {
  it("shows spellcasting ability, DC and attack for a caster without any spells", async () => {
    const text = (await getCharacter(makeClient(base), { characterId: 1, detail: "sheet" })).content[0].text;
    // INT 10 (+0), prof +3
    expect(text).toContain("Spellcasting Ability: INT | Spell Save DC: 11 | Spell Attack: +3");
  });

  it("shows no spellcasting for a non-caster without spells", async () => {
    const fighter = { ...base, classes: [{ ...base.classes[0], definition: { id: 2, name: "Fighter" } }] } as DdbCharacter;
    const text = (await getCharacter(makeClient(fighter), { characterId: 1, detail: "sheet" })).content[0].text;
    expect(text).not.toContain("Spell Save DC");
  });

  it("shows inventory (equipped marker), currency, conditions, death saves, inspiration, appearance", async () => {
    const char = {
      ...base,
      inspiration: true,
      conditions: [{ id: 4, level: 2 }, { id: 1 }],
      deathSaves: { failCount: 2, successCount: 1, isStabilized: false },
      currencies: { cp: 0, sp: 3, ep: 0, gp: 25, pp: 0 },
      gender: "Female", age: 30, hair: "Black", eyes: "Green", skin: "Tan", height: "5'6\"", weight: 140,
      inventory: [
        { id: 1, definition: { name: "Dagger", description: "", type: "", rarity: "", weight: 1, cost: 1, isHomebrew: false }, equipped: true, quantity: 1 },
        { id: 2, definition: { name: "Rope", description: "", type: "", rarity: "", weight: 1, cost: 1, isHomebrew: false }, equipped: false, quantity: 2 },
      ],
    } as unknown as DdbCharacter;
    const text = (await getCharacter(makeClient(char), { characterId: 1, detail: "sheet" })).content[0].text;
    expect(text).toContain("Inspiration: yes");
    expect(text).toContain("Conditions: Exhaustion 2, Blinded");
    expect(text).toContain("Death Saves: 1 success / 2 failure");
    expect(text).toContain("Currency: 25 GP, 3 SP");
    expect(text).toContain("- Dagger [equipped]");
    expect(text).toContain("- Rope x2");
    expect(text).toContain("Gender: Female | Age: 30 | Hair: Black | Eyes: Green | Skin: Tan");
    expect(text).toContain("Weight: 140");
  });

  it("renders 'Species: not set' for a null race", async () => {
    const text = (await getCharacter(makeClient({ ...base, race: null }), { characterId: 1, detail: "sheet" })).content[0].text;
    expect(text).toContain("Species: not set");
  });
});

describe("setSpecies (#9)", () => {
  const races = [{ entityRaceId: 10, entityRaceTypeId: 1, fullName: "Human", baseName: "Human" }];

  it("rejects an unknown race id without writing", async () => {
    const client = makeClient(races);
    const result = await setSpecies(client, { characterId: 1, entityRaceId: 999999, entityRaceTypeId: 1 });
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Unknown species");
    expect(result.content[0].text).toContain("search_races");
  });

  it("hints at the right type id when only the type is wrong", async () => {
    const client = makeClient(races);
    const result = await setSpecies(client, { characterId: 1, entityRaceId: 10, entityRaceTypeId: 7 });
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("entityRaceTypeId 1");
  });

  it("writes a valid race", async () => {
    const client = makeClient(races);
    const result = await setSpecies(client, { characterId: 1, entityRaceId: 10, entityRaceTypeId: 1 });
    expect(client.put).toHaveBeenCalledOnce();
    expect(result.content[0].text).toContain("Set species to Human");
  });
});

describe("useAbility fuzzy name (#7b)", () => {
  const withActions = {
    ...base,
    actions: {
      class: [
        { id: 1, entityTypeId: 2, name: "Lay On Hands: Healing Pool", limitedUse: { maxUses: 5, numberUsed: 0, resetType: 2, resetTypeDescription: "Long Rest" } },
        { id: 3, entityTypeId: 2, name: "Channel Divinity: Sacred Weapon", limitedUse: { maxUses: 1, numberUsed: 0, resetType: 1, resetTypeDescription: "Short Rest" } },
        { id: 4, entityTypeId: 2, name: "Channel Divinity: Turn the Unholy", limitedUse: { maxUses: 1, numberUsed: 0, resetType: 1, resetTypeDescription: "Short Rest" } },
      ],
    },
  } as unknown as DdbCharacter;

  it("accepts a case-insensitive partial name", async () => {
    const client = makeClient(withActions);
    const result = await useAbility(client, { characterId: 1, abilityName: "lay on hands" });
    expect(client.put).toHaveBeenCalledOnce();
    expect(result.content[0].text).toContain("Lay On Hands: Healing Pool: 1/5");
  });

  it("lists candidates when the partial name is ambiguous", async () => {
    const client = makeClient(withActions);
    const result = await useAbility(client, { characterId: 1, abilityName: "channel" });
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("ambiguous");
    expect(result.content[0].text).toContain("Sacred Weapon");
    expect(result.content[0].text).toContain("Turn the Unholy");
  });
});

describe("addInventoryItems stacking (#5)", () => {
  const arrows = (stackable: boolean) => ({ ...base, inventory: [{ id: 1, definition: { id: 77, name: "Arrows", description: "", type: "", rarity: "", weight: 0, cost: 0, isHomebrew: false, stackable }, equipped: false, quantity: 20 }] });

  it("raises the quantity of a stackable item already held instead of adding a row", async () => {
    const client = makeClient(arrows(true));
    const result = await addInventoryItems(client, { characterId: 1, equipment: [{ entityId: 77, entityTypeId: 1, quantity: 5 }] });
    expect(client.post).not.toHaveBeenCalled();
    expect(client.put).toHaveBeenCalledWith(expect.stringContaining("/inventory/item/quantity"), { characterId: 1, id: 1, quantity: 25 }, ["character:1"]);
    expect(result.content[0].text).toContain("Arrows 20 → 25");
  });

  it("adds a separate entry for a non-stackable item already held", async () => {
    const client = makeClient(arrows(false));
    const result = await addInventoryItems(client, { characterId: 1, equipment: [{ entityId: 77, entityTypeId: 1, quantity: 1 }] });
    expect(client.post).toHaveBeenCalledOnce();
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Added 1 new item(s)");
  });

  it("adds a new item", async () => {
    const client = makeClient(base);
    const result = await addInventoryItems(client, { characterId: 1, equipment: [{ entityId: 5, entityTypeId: 1, quantity: 1 }] });
    expect(client.post).toHaveBeenCalledOnce();
    expect(result.content[0].text).toContain("Added 1 new item(s)");
  });
});

describe("resolveChoices (#7)", () => {
  const abilityDef = { id: "100-2", options: [5686, 5687, 5688, 5689, 5690, 5691].map((id, i) => ({ id, label: `${["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"][i]} Score` })) };
  const mk = (choices: Record<string, unknown[]>, defs: unknown[], extra: Partial<DdbCharacter> = {}) =>
    ({ ...base, ...extra, choices: { race: [], class: [], background: [], item: [], feat: [], ...choices, choiceDefinitions: defs } }) as unknown as DdbCharacter;
  const choice = (over: Record<string, unknown>) => ({
    componentId: 1, componentTypeId: 100, id: "2-1", type: 2, subType: 1, optionValue: null, label: "Choose", isOptional: false,
    defaultSubtypes: [], options: [], optionIds: [], ...over,
  });

  it("never pushes an ability score past 20 and picks the highest that fits", async () => {
    const char = mk(
      { race: [choice({ id: "a", label: "Choose an Ability Score to increase by 2", optionIds: [5686, 5687, 5688, 5689, 5690, 5691] })] },
      [abilityDef],
      { stats: [{ id: 1, value: 10 }, { id: 2, value: 19 }, { id: 3, value: 18 }, { id: 4, value: 10 }, { id: 5, value: 10 }, { id: 6, value: 10 }] } as never
    );
    const client = makeClient(char);
    const result = await resolveChoices(client, { characterId: 1 });
    // DEX 19 does not fit; CON 18 + 2 = 20 does and is the highest that fits
    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining("race/trait/choice"),
      expect.objectContaining({ choiceKey: "a", choiceValue: 5688 }),
      expect.anything()
    );
    expect(result.content[0].text).toContain("Resolved:");
    expect(result.content[0].text).toContain("Constitution Score (option 5688)");
  });

  it("leaves the choice unresolved when every score would exceed 20", async () => {
    const maxed = { stats: [1, 2, 3, 4, 5, 6].map((id) => ({ id, value: 19 })) } as never;
    const char = mk({ race: [choice({ id: "a", label: "Choose an Ability Score to increase by 2", optionIds: [5686, 5687] })] }, [abilityDef], maxed);
    const client = makeClient(char);
    const result = await resolveChoices(client, { characterId: 1 });
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Unresolved");
    expect(result.content[0].text).toContain("race a");
    expect(result.content[0].text).toContain("5686=Strength Score");
  });

  it("does not change the ability-score method or starting equipment type", async () => {
    const char = mk({}, [], { configuration: {} } as never);
    const client = makeClient(char);
    const result = await resolveChoices(client, { characterId: 1 });
    expect(client.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("abilityScoreType is not set");
  });

  it("filters junk boons/threads and leaves an ambiguous feat choice unresolved with option ids", async () => {
    const defs = [{ id: "100-7", options: [
      { id: 1, label: "Character Threads" }, { id: 2, label: "Runestone of Power" }, { id: 3, label: "Alert" }, { id: 4, label: "Tough" },
    ] }];
    const char = mk({ feat: [choice({ id: "f", type: 7, label: "Choose a Feat", optionIds: [1, 2, 3, 4] })] }, defs);
    const client = makeClient(char);
    const result = await resolveChoices(client, { characterId: 1 });
    expect(client.put).not.toHaveBeenCalled();
    const text = result.content[0].text;
    expect(text).toContain("feat f");
    expect(text).toContain("3=Alert");
    expect(text).not.toContain("2=Runestone");
  });

  it("picks the only non-junk option", async () => {
    const defs = [{ id: "100-7", options: [{ id: 1, label: "Character Threads" }, { id: 3, label: "Alert" }] }];
    const char = mk({ feat: [choice({ id: "f", type: 7, label: "Choose a Feat", optionIds: [1, 3] })] }, defs);
    const client = makeClient(char);
    await resolveChoices(client, { characterId: 1 });
    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining("feat/choice"),
      expect.objectContaining({ choiceValue: 3 }),
      expect.anything()
    );
  });

  it("skips spells above the castable level", async () => {
    const defs = [{ id: "100-2", options: [{ id: 1, label: "Polymorph (4th-level)" }, { id: 2, label: "Fireball (3rd-level)" }] }];
    const slots = Array.from({ length: 21 }, () => [0, 0, 0, 0, 0, 0, 0, 0, 0]);
    slots[5] = [4, 3, 2, 0, 0, 0, 0, 0, 0];
    const wizard = { classes: [{ ...base.classes[0], definition: { ...base.classes[0].definition, canCastSpells: true, spellRules: { levelSpellSlots: slots, multiClassSpellSlotDivisor: 1, multiClassSpellSlotRounding: 1 } } }] } as never;
    const char = mk({ class: [choice({ id: "s", label: "Choose a spell", optionIds: [1, 2] })] }, defs, wizard);
    const client = makeClient(char);
    const result = await resolveChoices(client, { characterId: 1 });
    // Polymorph needs a 4th-level slot; the character tops out at level 3, so only Fireball would be pickable
    // (3rd level is exactly castable, so it is the only candidate and is picked).
    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining("class/feature/choice"),
      expect.objectContaining({ choiceValue: 2 }),
      expect.anything()
    );
    expect(result.content[0].text).not.toContain("Polymorph (4th-level) (option");
  });
});
