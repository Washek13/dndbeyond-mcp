import { describe, it, expect, vi, beforeEach } from "vitest";
import type { DdbClient } from "../../src/api/client.js";
import { HttpError } from "../../src/resilience/index.js";
import { getUserId } from "../../src/api/auth.js";
import { getCharacterRoster, matchCharacterByName, type RosterEntry } from "../../src/utils/character-roster.js";
import { listCharacters } from "../../src/tools/character.js";

vi.mock("../../src/api/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/api/auth.js")>()),
  getUserId: vi.fn(),
}));

const userList = {
  characters: [
    { id: 1, name: "Gaelach Starlight", level: 3, raceName: "Wood Elf", classDescription: "Druid", campaignId: null, campaignName: null },
    { id: 2, name: "Jade", level: 2, raceName: "Halfling", classDescription: "Rogue/Thief", campaignId: 10, campaignName: "Kids" },
  ],
};
const campaigns = [{ id: 10, name: "Kids" }];
const campaignCharacters = [
  { id: 2, name: "Jade" },
  { id: 3, name: "Other Player's Hero" },
];

/** Answers client.get by URL, so the tests don't depend on call order. */
function clientWith(routes: { userList?: unknown; userListError?: Error; sheetError?: Error }): DdbClient {
  const get = vi.fn(async (url: string) => {
    if (url.includes("/characters/list")) {
      if (routes.userListError) throw routes.userListError;
      return routes.userList;
    }
    if (url.includes("/campaign/") && url.includes("characters")) return campaignCharacters;
    if (url.includes("campaign")) return campaigns;
    if (url.includes("/character/v5/character/3")) {
      if (routes.sheetError) throw routes.sheetError;
      return { name: "Other Player's Hero", race: { fullName: "Human" }, classes: [{ definition: { name: "Fighter" }, subclassDefinition: null, level: 4, isStartingClass: true }] };
    }
    throw new Error(`unexpected url ${url}`);
  });
  return { get } as unknown as DdbClient;
}

describe("getCharacterRoster", () => {
  beforeEach(() => vi.mocked(getUserId).mockResolvedValue(42));

  it("includes own characters outside campaigns and other players' campaign characters", async () => {
    const roster = await getCharacterRoster(clientWith({ userList }));

    expect(roster.map((c) => [c.id, c.campaignName])).toEqual([
      [1, null],
      [2, "Kids"],
      [3, "Kids"],
    ]);
    expect(roster[0].summary).toEqual({ level: 3, race: "Wood Elf", classes: "Druid 3" });
    expect(roster[2].summary).toBeUndefined();
  });

  it("falls back to campaign characters when the user list fails", async () => {
    const roster = await getCharacterRoster(clientWith({ userListError: new HttpError("Forbidden", 403) }));
    expect(roster.map((c) => c.id)).toEqual([2, 3]);
  });

  it("skips the user list without a user id", async () => {
    vi.mocked(getUserId).mockResolvedValue(null);
    const client = clientWith({ userList });
    const roster = await getCharacterRoster(client);

    expect(roster.map((c) => c.id)).toEqual([2, 3]);
    expect(vi.mocked(client.get).mock.calls.some(([url]) => String(url).includes("/characters/list"))).toBe(false);
  });

  it("lists characters, fetching a sheet only for characters not in the user list", async () => {
    const client = clientWith({ userList });
    const text = (await listCharacters(client)).content[0].text;

    expect(text).toContain("ID: 1 | Gaelach Starlight - Wood Elf Druid 3 (Level 3) - No campaign");
    expect(text).toContain("ID: 2 | Jade - Halfling Rogue (Thief) 2 (Level 2) - Kids");
    expect(text).toContain("ID: 3 | Other Player's Hero - Human Fighter 4 (Level 4) - Kids");
    const sheetFetches = vi.mocked(client.get).mock.calls.filter(([url]) => String(url).includes("/character/v5/character/"));
    expect(sheetFetches).toHaveLength(1);
  });

  it("keeps listing when another player's sheet is off limits", async () => {
    const client = clientWith({ userList, sheetError: new HttpError("Forbidden", 403) });
    const text = (await listCharacters(client)).content[0].text;

    expect(text).toContain("ID: 1 | Gaelach Starlight");
    expect(text).toContain("ID: 3 | Other Player's Hero - details not accessible (HTTP 403) - Kids");
  });
});

describe("matchCharacterByName", () => {
  const roster: RosterEntry[] = [
    { id: 1, name: "Gaelach Starlight", campaignName: null },
    { id: 2, name: "Gaelach Starlight (2024)", campaignName: null },
    { id: 3, name: "Gealach Starlight (sessie Rick)", campaignName: null },
    { id: 4, name: "Jade", campaignName: "Kids" },
  ];

  it("prefers an exact match over substring matches", () => {
    expect(matchCharacterByName(roster, "gaelach starlight")).toBe(1);
  });

  it("returns the single substring match", () => {
    expect(matchCharacterByName(roster, "sessie rick")).toBe(3);
  });

  it("returns the single fuzzy match", () => {
    expect(matchCharacterByName(roster, "Jaed")).toBe(4);
  });

  it("lists the candidates when several characters match", () => {
    const result = matchCharacterByName(roster, "Gaelach");
    expect(result).toContain('Multiple characters match "Gaelach"');
    expect(result).toContain("Gaelach Starlight (ID 1)");
    expect(result).toContain("Gaelach Starlight (2024) (ID 2)");
  });

  it("reports when nothing matches", () => {
    expect(matchCharacterByName(roster, "Thorin")).toBe('Character "Thorin" not found.');
  });
});
