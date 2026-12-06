import { describe, it, expect, vi } from "vitest";
import {
  getRace, getBackground, getFeat, getMonster, getSpell, getItem, getClass, getCondition,
  searchMonsters,
} from "../../src/tools/reference.js";
import { DdbClient } from "../../src/api/client.js";

// Fixes for the open findings in docs/VERIFICATION.md (#14 edition passthrough,
// monster filter scan, did-you-mean, not-found wording, list_sources paging,
// edition label normalisation). getGameConfig caches module-wide, so every
// mock client below serves the same config shape.

const CONFIG = {
  challengeRatings: [
    { id: 5, value: 1, xp: 200, proficiencyBonus: 2 },
    { id: 14, value: 10, xp: 5900, proficiencyBonus: 4 },
  ],
  monsterTypes: [{ id: 6, name: "Dragon" }, { id: 11, name: "Humanoid" }],
  environments: [], alignments: [{ id: 9, name: "Chaotic Evil" }], damageTypes: [], senses: [], damageAdjustments: [],
  sources: [
    { id: 1, name: "PHB", description: "Player's Handbook", sourceCategoryId: 26 },
    { id: 145, name: "PHB24", description: "Player's Handbook (2024)", sourceCategoryId: 24 },
    { id: 2, name: "TCoE", description: "Tasha's Cauldron of Everything", sourceCategoryId: 1 },
  ],
};

function gameDataClient(data: unknown[]): DdbClient {
  return {
    get: vi.fn().mockResolvedValue(data),
    getRaw: vi.fn(async (url: string) => {
      if (url.includes("config/json")) return CONFIG;
      throw new Error(`unexpected ${url}`);
    }),
  } as unknown as DdbClient;
}

describe("#14 edition passthrough + fallback note", () => {
  const raceOld = { entityRaceId: 1, fullName: "Tiefling", baseName: "Tiefling", description: "Old tiefling.", isLegacy: true, isHomebrew: false, isSubRace: false, size: "Medium", sources: [{ sourceId: 1 }] };
  const raceNew = { ...raceOld, entityRaceId: 2, description: "New tiefling.", isLegacy: false, sources: [{ sourceId: 145 }] };

  it("get_race returns the 2014 variant when asked, the 2024 one otherwise", async () => {
    const c = gameDataClient([raceNew, raceOld]);
    expect((await getRace(c, { raceName: "Tiefling", edition: "2014" })).content[0].text).toContain("Old tiefling");
    expect((await getRace(c, { raceName: "Tiefling", edition: "2024" })).content[0].text).toContain("New tiefling");
  });

  it("get_race says so when the requested edition does not exist, and lists same-named entries of that edition", async () => {
    const elf24 = { ...raceNew, fullName: "Elf", baseName: "Elf", description: "New elf." };
    const highElf14 = { ...raceOld, fullName: "High Elf", baseName: "High Elf", description: "Old high elf." };
    const text = (await getRace(gameDataClient([elf24, highElf14]), { raceName: "Elf", edition: "2014" })).content[0].text;
    expect(text).toContain("New elf");
    expect(text).toContain('no 2014 version of "Elf" is available');
    expect(text).toContain("High Elf");
  });

  it("get_background / get_feat honour edition and note a missing edition", async () => {
    const bg14 = { id: 1, name: "Sage", description: "Old sage.", isHomebrew: false, sources: [{ sourceId: 1 }] };
    const bg24 = { id: 2, name: "Sage", description: "New sage.", isHomebrew: false, sources: [{ sourceId: 145 }] };
    expect((await getBackground(gameDataClient([bg24, bg14]), { backgroundName: "Sage", edition: "2014" })).content[0].text).toContain("Old sage");
    const only24 = (await getBackground(gameDataClient([bg24]), { backgroundName: "Sage", edition: "2014" })).content[0].text;
    expect(only24).toContain("New sage");
    expect(only24).toContain("no 2014 version");

    const f14 = { id: 1, name: "Lucky", description: "Old lucky.", snippet: "", isHomebrew: false, sources: [{ sourceId: 1 }] };
    const f24 = { id: 2, name: "Lucky", description: "New lucky.", snippet: "", isHomebrew: false, sources: [{ sourceId: 145 }] };
    expect((await getFeat(gameDataClient([f24, f14]), { featName: "Lucky", edition: "2014" })).content[0].text).toContain("Old lucky");
    expect((await getFeat(gameDataClient([f14]), { featName: "Lucky", edition: "2024" })).content[0].text).toContain("no 2024 version");
  });

  it("no note is added when the requested edition exists or none was requested", async () => {
    const c = gameDataClient([raceNew, raceOld]);
    expect((await getRace(c, { raceName: "Tiefling", edition: "2014" })).content[0].text).not.toContain("Note:");
    expect((await getRace(gameDataClient([raceOld]), { raceName: "Tiefling" })).content[0].text).not.toContain("no 2024 version");
  });

  describe("get_monster", () => {
    const mon = (id: number, isLegacy: boolean) => ({
      id, name: "Goblin", alignmentId: 9, sizeId: 3, typeId: 11, armorClass: 15, armorClassDescription: "", averageHitPoints: 7,
      hitPointDice: { diceString: "2d6" }, passivePerception: 9, challengeRatingId: 5, isHomebrew: false, isLegendary: false,
      isLegacy, stats: [{ statId: 1, value: 8 }], movements: [], senses: [], savingThrows: [], damageAdjustments: [],
    });
    const monClient = (variants: ReturnType<typeof mon>[]) => ({
      get: vi.fn(),
      getRaw: vi.fn(async (url: string) => {
        if (url.includes("config/json")) return CONFIG;
        const m = url.match(/Monster\/(\d+)$/);
        if (m) return { accessType: 1, data: variants.find((v) => v.id === Number(m[1])) };
        return { accessType: {}, pagination: { total: variants.length }, data: variants };
      }),
    }) as unknown as DdbClient;

    it("fetches the requested edition's detail", async () => {
      const text = (await getMonster(monClient([mon(1, false), mon(2, true)]), { monsterName: "Goblin", edition: "2014" })).content[0].text;
      expect(text).toContain("*(2014)*");
      expect(text).not.toContain("Note:");
    });
    it("notes when the requested edition is unavailable", async () => {
      const text = (await getMonster(monClient([mon(1, false)]), { monsterName: "Goblin", edition: "2014" })).content[0].text;
      expect(text).toContain("*(2024)*");
      expect(text).toContain("no 2014 version");
    });
  });
});

describe("search_monsters filters scan the whole index (finding: filters-only returned nothing)", () => {
  const mk = (id: number, name: string, typeId: number, crId: number) => ({
    id, name, sizeId: 6, typeId, armorClass: 18, averageHitPoints: 100, challengeratingId: crId, challengeRatingId: crId,
    isHomebrew: false, isLegendary: false, isLegacy: false,
  });
  function pagedClient(all: ReturnType<typeof mk>[]) {
    const getRaw = vi.fn(async (url: string) => {
      if (url.includes("config/json")) return CONFIG;
      const skip = Number(/skip=(\d+)/.exec(url)![1]);
      const take = Number(/take=(\d+)/.exec(url)![1]);
      return { accessType: {}, pagination: { total: all.length, skip, take }, data: all.slice(skip, skip + take) };
    });
    return { client: { get: vi.fn(), getRaw } as unknown as DdbClient, getRaw };
  }

  it("finds matches beyond the first 200 monsters", async () => {
    const filler = Array.from({ length: 450 }, (_, i) => mk(i + 1, `Aaa ${i}`, 11, 5));
    const dragon = mk(9999, "Zzz Wyrm", 6, 14);
    const { client, getRaw } = pagedClient([...filler, dragon]);
    const text = (await searchMonsters(client, { type: "dragon", cr: 10 })).content[0].text;
    expect(text).toContain("Zzz Wyrm");
    expect(text).toContain("(1 matches");
    expect(getRaw.mock.calls.filter((c) => !String(c[0]).includes("config")).length).toBe(5); // really paged through
  });

  it("caps output rows and says how many more matched", async () => {
    const many = Array.from({ length: 120 }, (_, i) => mk(i + 1, `Drake ${String(i).padStart(3, "0")}`, 6, 14));
    const { client } = pagedClient(many);
    const text = (await searchMonsters(client, { type: "dragon" })).content[0].text;
    expect(text).toContain("(120 matches");
    expect(text.match(/^- \*\*/gm)).toHaveLength(50);
    expect(text).toContain("70 more matches not shown — narrow your filter");
  });

  it("an unknown CR value matches nothing instead of dropping the filter", async () => {
    const { client } = pagedClient([mk(1, "Drake", 6, 14)]);
    expect((await searchMonsters(client, { cr: 77 })).content[0].text).toContain("No monsters found");
  });
});

describe("did-you-mean and not-found wording", () => {
  it("get_spell offers close names for a typo", async () => {
    const spell = (name: string, level = 3) => ({
      id: 1, definition: { name, level, school: "Evocation", description: "d", components: [1], isLegacy: false },
      prepared: true, alwaysPrepared: false, usesSpellSlot: true,
    });
    const client = {
      get: vi.fn().mockResolvedValue([spell("Fireball"), spell("Fire Bolt", 0), spell("Shield", 1)]),
      getRaw: vi.fn(),
    } as unknown as DdbClient;
    const text = (await getSpell(client, { spellName: "Fierball" })).content[0].text;
    expect(text).toContain("not found");
    expect(text).toContain("Did you mean: Fireball");
    expect(text).not.toContain("Shield");
  });

  it("get_feat/background/race/class/item: unowned-or-nonexistent wording, suggestion, and campaignId hint", async () => {
    const feat = { id: 1, name: "Great Weapon Master", description: "d", snippet: "", isHomebrew: false, sources: [{ sourceId: 1 }] };
    const text = (await getFeat(gameDataClient([feat]), { featName: "Great Weapon Mastr" })).content[0].text;
    expect(text).toContain("Did you mean: Great Weapon Master");
    expect(text).toContain("unowned sourcebook?");
    expect(text).toContain("campaignId");

    const withCampaign = (await getFeat(gameDataClient([feat]), { featName: "Lucky", campaignId: 5 })).content[0].text;
    expect(withCampaign).toContain("not found");
    expect(withCampaign).toContain("unowned sourcebook?");
    expect(withCampaign).not.toContain("retry with campaignId");

    expect((await getBackground(gameDataClient([]), { backgroundName: "X" })).content[0].text).toContain("unowned sourcebook?");
    expect((await getRace(gameDataClient([]), { raceName: "X" })).content[0].text).toContain("unowned sourcebook?");
    expect((await getClass(gameDataClient([]), { className: "Artificer" })).content[0].text).toContain("unowned sourcebook?");
    expect((await getItem(gameDataClient([]), { itemName: "X" })).content[0].text).toContain("unowned sourcebook?");
  });
});

describe("edition labels use the shared helpers", () => {
  it("condition header uses editionHeaderLabel and legendary uses a bracket tag, not a star", async () => {
    expect((await getCondition(undefined as unknown as DdbClient, { conditionName: "blinded", edition: "2014" })).content[0].text).toContain("# Blinded *(2014)*");
    const legendary = {
      id: 1, name: "Wyrm", sizeId: 6, typeId: 6, armorClass: 18, averageHitPoints: 100, challengeRatingId: 14,
      isHomebrew: false, isLegendary: true, isLegacy: false,
    };
    const client = { get: vi.fn(), getRaw: vi.fn(async (u: string) => u.includes("config/json") ? CONFIG : { accessType: {}, pagination: { total: 1 }, data: [legendary] }) } as unknown as DdbClient;
    const text = (await searchMonsters(client, { name: "wyrm" })).content[0].text;
    expect(text).toContain("[Legendary]");
    expect(text).not.toContain("★");
  });
});
