import { describe, it, expect, vi } from "vitest";
import {
  searchRaces, getRace, searchBackgrounds, getBackground, searchClasses, getClass,
  searchSubclasses, getSubclass, searchFeats, getFeat,
} from "../../src/tools/reference.js";
import { getCharacter, setSubclass, resolveChoices } from "../../src/tools/character.js";
import { ENDPOINTS } from "../../src/api/endpoints.js";
import type { DdbClient } from "../../src/api/client.js";
import type { DdbCharacter } from "../../src/types/character.js";

const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;

// ---- reference tools: ids in list rows and detail headers ----

const CONFIG = { sources: [{ id: 1, name: "PHB", sourceCategoryId: 26 }], challengeRatings: [], monsterTypes: [], environments: [], alignments: [], damageTypes: [], senses: [], damageAdjustments: [] };
const RACES = [{ entityRaceId: 1789134, entityRaceTypeId: 1, fullName: "Dwarf", baseName: "Dwarf", description: "d", isHomebrew: false, sources: [{ sourceId: 1 }], racialTraits: [] }];
const BACKGROUNDS = [{ id: 2190891, name: "Acolyte", description: "d", isHomebrew: false, sources: [{ sourceId: 1 }] }];
const CLASSES = [{ id: 2190881, name: "Paladin", description: "d", hitDice: 10, isHomebrew: false, sources: [{ sourceId: 1 }], classFeatures: [] }];
const SUBCLASSES = [{ id: 21, name: "Oath of Devotion", description: "d", isHomebrew: false, sources: [{ sourceId: 1 }], classFeatures: [] }];
const FEATS = [{ id: 1789001, name: "Alert", description: "d", isHomebrew: false, sources: [{ sourceId: 1 }] }];

function refClient(): DdbClient {
  const get = vi.fn(async (url: string) => {
    if (url === ENDPOINTS.gameData.races()) return RACES;
    if (url === ENDPOINTS.gameData.backgrounds()) return BACKGROUNDS;
    if (url === ENDPOINTS.gameData.classes()) return CLASSES;
    if (url === ENDPOINTS.gameData.feats()) return FEATS;
    if (url.includes("/game-data/subclasses")) return SUBCLASSES;
    if (url.includes("/config/json")) return CONFIG;
    return [];
  });
  return { get, getRaw: get, put: vi.fn(), post: vi.fn(), invalidateCache: vi.fn() } as unknown as DdbClient;
}

describe("builder ids in reference output (#8)", () => {
  it("races show entityRaceId and entityRaceTypeId in list and detail", async () => {
    const c = refClient();
    expect(text(await searchRaces(c, {}))).toContain("(entityRaceId 1789134, entityRaceTypeId 1)");
    expect(text(await getRace(c, { raceName: "Dwarf" }))).toMatch(/^# Dwarf[^\n]*\(entityRaceId 1789134, entityRaceTypeId 1\)/);
  });
  it("backgrounds show id", async () => {
    const c = refClient();
    expect(text(await searchBackgrounds(c, {}))).toContain("(id 2190891)");
    expect(text(await getBackground(c, { backgroundName: "Acolyte" }))).toMatch(/^# Acolyte[^\n]*\(id 2190891\)/);
  });
  it("classes show id", async () => {
    const c = refClient();
    expect(text(await searchClasses(c, {}))).toContain("(id 2190881)");
    expect(text(await getClass(c, { className: "Paladin" }))).toMatch(/^# Paladin[^\n]*\(id 2190881\)/);
  });
  it("subclasses show id (and the parent class id in the detail)", async () => {
    const c = refClient();
    expect(text(await searchSubclasses(c, { className: "Paladin" } as never))).toContain("(id 21)");
    const detail = text(await getSubclass(c, { subclassName: "Oath of Devotion", className: "Paladin" } as never));
    expect(detail).toMatch(/^# Oath of Devotion[^\n]*\(id 21\)/);
    expect(detail).toContain("class id 2190881");
  });
  it("feats show id", async () => {
    const c = refClient();
    expect(text(await searchFeats(c, {}))).toContain("(id 1789001)");
    expect(text(await getFeat(c, { featName: "Alert" }))).toMatch(/^# Alert[^\n]*\(id 1789001\)/);
  });
});

// ---- get_character Builder ids ----

const base = {
  id: 1, readonlyUrl: "", name: "Tester",
  race: { entityRaceId: 1789134, entityRaceTypeId: 1, fullName: "Dwarf", baseRaceName: "Dwarf", isHomebrew: false, racialTraits: [] },
  classes: [{
    id: 243516177, definition: { id: 4, name: "Paladin" }, subclassDefinition: null, level: 3, isStartingClass: true,
    classFeatures: [{ definition: { id: 266, name: "Sacred Oath", requiredLevel: 3 } }, { definition: { id: 465, name: "Skills", requiredLevel: 1 } }],
  }],
  background: { definition: { id: 2190891, name: "Acolyte" } },
  stats: [1, 2, 3, 4, 5, 6].map((id) => ({ id, value: 10 })),
  bonusStats: [], overrideStats: [],
  modifiers: { race: [], class: [], background: [], item: [], feat: [], condition: [] },
  baseHitPoints: 20, bonusHitPoints: 0, overrideHitPoints: null, removedHitPoints: 0, temporaryHitPoints: 0,
  currentXp: 0, alignmentId: 1, lifestyleId: 1,
  currencies: { cp: 0, sp: 0, ep: 0, gp: 0, pp: 0 },
  spells: { race: [], class: [], background: [], item: [], feat: [] },
  inventory: [], deathSaves: { failCount: 0, successCount: 0, isStabilized: false },
  traits: {}, preferences: {}, configuration: { abilityScoreType: 2, startingEquipmentType: 1 },
  actions: {}, campaign: null, feats: [], notes: {},
  choices: {
    race: [{ componentId: 77, componentTypeId: 1, id: "2-9", type: 2, optionValue: null, label: "Choose a Language", optionIds: [11, 12] }],
    class: [
      { componentId: 266, componentTypeId: 12168134, id: "7-266", type: 7, optionValue: null, label: null, optionIds: [], parentChoiceId: null },
      { componentId: 465, componentTypeId: 12168134, id: "2-1546", type: 2, optionValue: null, label: "Choose a Paladin Skill", optionIds: [4123, 4124] },
      { componentId: 465, componentTypeId: 12168134, id: "2-1547", type: 2, optionValue: 4123, label: "Already chosen", optionIds: [4123] },
    ],
    background: [{ componentId: 5, componentTypeId: 2, id: "3-0", type: 3, optionValue: null, label: "Tool", optionIds: [31] }],
    feat: [{ componentId: 1970713, componentTypeId: 1088085227, id: "3-1", type: 3, optionValue: null, label: "Feat pick", optionIds: [900] }],
    choiceDefinitions: [
      { id: "12168134-2", options: [{ id: 4123, label: "Athletics" }, { id: 4124, label: "Insight" }] },
      { id: "1-2", options: [{ id: 11, label: "Dwarvish" }, { id: 12, label: "Elvish" }] },
    ],
  },
} as unknown as DdbCharacter;

function charClient(char: unknown, extra: Record<string, unknown> = {}): DdbClient {
  const get = vi.fn(async (url: string) => {
    if (url.includes("/game-data/subclasses")) return SUBCLASSES;
    if (url.includes("/always-prepared-spells")) return [];
    return char;
  });
  return { get, getRaw: get, put: vi.fn().mockResolvedValue({}), post: vi.fn(), invalidateCache: vi.fn(), ...extra } as unknown as DdbClient;
}

describe("get_character Builder ids (#8)", () => {
  it("lists race, background, class ids and every pending choice with its fields and options", async () => {
    const out = text(await getCharacter(charClient(base), { characterId: 1, detail: "sheet" }));
    expect(out).toContain("--- Builder ids ---");
    expect(out).toContain("entityRaceId 1789134, entityRaceTypeId 1");
    expect(out).toContain("backgroundId 2190891");
    expect(out).toContain("classId 4, classMappingId 243516177");
    expect(out).toContain('set_race_trait_choice: racialTraitId 77, type 2, choiceKey "2-9" (Choose a Language); options: 11=Dwarvish, 12=Elvish');
    expect(out).toContain('set_class_feature_choice: classFeatureId 465, classId 4, classMappingId 243516177, type 2, choiceKey "2-1546" (Skills › Choose a Paladin Skill); options: 4123=Athletics, 4124=Insight');
    expect(out).toContain("type 7, choiceKey \"7-266\"");
    expect(out).toContain("set_subclass");
    expect(out).toContain('set_background_choice: type 3, choiceKey "3-0"');
    expect(out).toContain('set_feat_choice: featId 1970713, type 3, choiceKey "3-1"');
    // already chosen choices are not listed
    expect(out).not.toContain("2-1547");
  });

  it("also appears in the full view and shows the chosen subclass id", async () => {
    const withSub = { ...base, classes: [{ ...base.classes[0], subclassDefinition: { id: 21, name: "Oath of Devotion", classFeatures: [] } }] } as unknown as DdbCharacter;
    const out = text(await getCharacter(charClient(withSub), { characterId: 1, detail: "full" }));
    expect(out).toContain("subclass Oath of Devotion (id 21)");
  });
});

// ---- set_subclass ----

describe("set_subclass (#8)", () => {
  it("sends the type-7 class feature choice with the subclass id", async () => {
    const client = charClient(base);
    const res = text(await setSubclass(client, { characterId: 1, subclassId: 21 }));
    expect(res).toContain("Set Paladin subclass to Oath of Devotion");
    expect(client.put).toHaveBeenCalledWith(
      ENDPOINTS.character.setClassFeatureChoice(),
      { characterId: 1, classId: 4, classFeatureId: 266, classMappingId: 243516177, type: 7, choiceKey: "7-266", choiceValue: 21, parentChoiceId: null },
      ["character:1"]
    );
  });

  it("rejects a subclass id that does not belong to the class, without writing", async () => {
    const client = charClient(base);
    const res = text(await setSubclass(client, { characterId: 1, subclassId: 999 }));
    expect(res).toContain("not a subclass of Paladin");
    expect(res).toContain("21=Oath of Devotion");
    expect(client.put).not.toHaveBeenCalled();
  });

  it("reports when the class has no subclass choice yet", async () => {
    const noChoice = { ...base, choices: { ...(base as any).choices, class: [] } } as unknown as DdbCharacter;
    const client = charClient(noChoice);
    const res = text(await setSubclass(client, { characterId: 1, subclassId: 21 }));
    expect(res).toContain("No class on this character offers a subclass choice");
    expect(client.put).not.toHaveBeenCalled();
  });

  it("rejects an unknown classMappingId", async () => {
    const client = charClient(base);
    const res = text(await setSubclass(client, { characterId: 1, subclassId: 21, classMappingId: 5 }));
    expect(res).toContain("no class with classMappingId 5");
    expect(client.put).not.toHaveBeenCalled();
  });
});

// ---- parent labels and campaign-only choices (get_character + resolve_choices) ----

const campaignChar = {
  ...base,
  race: { ...(base as any).race, racialTraits: [{ definition: { id: 77, name: "Ability Score Increases" } }] },
  feats: [
    { definition: { id: 1970713, name: "Hero's Journey Boon" } },
    { definition: { id: 2048517, name: "Dark Bargain" } },
    { definition: { id: 555, name: "Faction Renown" } },
  ],
  choices: {
    race: [{ componentId: 77, componentTypeId: 1, id: "2-9", type: 2, optionValue: null, label: null, optionIds: [11, 12] }],
    class: [], background: [],
    feat: [
      { componentId: 1970713, componentTypeId: 1088085227, id: "3-0", type: 3, optionValue: null, label: null, optionIds: [900, 901] },
      { componentId: 2048517, componentTypeId: 1088085227, id: "3-1", type: 3, optionValue: null, label: null, optionIds: [900, 901] },
      { componentId: 555, componentTypeId: 1088085227, id: "3-2", type: 3, optionValue: null, label: null, optionIds: [900, 901] },
    ],
    choiceDefinitions: [
      { id: "1-2", options: [{ id: 11, label: "Dwarvish" }, { id: 12, label: "Elvish" }] },
      { id: "1088085227-3", options: [{ id: 900, label: "Acceptance" }, { id: 901, label: "Envy" }] },
    ],
  },
} as unknown as DdbCharacter;

describe("choice labels and campaign-only choices (#8)", () => {
  it("get_character labels a choice by its parent and folds campaign feats into one line", async () => {
    const out = text(await getCharacter(charClient(campaignChar), { characterId: 1, detail: "sheet" }));
    expect(out).toContain('choiceKey "2-9" (Ability Score Increases)');
    expect(out).toContain("Optional campaign choices (safe to ignore): Hero's Journey Boon, Dark Bargain, Faction Renown");
    expect(out).not.toContain('"3-0"');
    expect(out).not.toContain("Acceptance");
  });

  it("resolve_choices names the parent instead of 'unlabelled' and does not itemise campaign choices", async () => {
    const twoLang = { ...campaignChar, choices: { ...(campaignChar as any).choices, race: [
      { componentId: 77, componentTypeId: 1, id: "2-9", type: 2, optionValue: null, label: "Choose", optionIds: [11, 12] },
    ] } } as unknown as DdbCharacter;
    const client = charClient(twoLang);
    const out = text(await resolveChoices(client, { characterId: 1 }));
    expect(out).not.toContain("unlabelled");
    expect(out).toContain("Ability Score Increases \u203a Choose");
    expect(out).toContain("Optional campaign choices (safe to ignore): Hero's Journey Boon, Dark Bargain, Faction Renown");
    expect(out).not.toContain("Acceptance");
    expect(client.put).not.toHaveBeenCalledWith(expect.stringContaining("feat/choice"), expect.anything(), expect.anything());
    expect(out).toContain("1 left unresolved");
  });
});
