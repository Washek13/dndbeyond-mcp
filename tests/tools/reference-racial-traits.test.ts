import { describe, it, expect, vi } from "vitest";
import { searchRacialTraits } from "../../src/tools/reference.js";
import type { DdbClient } from "../../src/api/client.js";

function race(fullName: string, isLegacy: boolean, traits: Array<{ name: string; snippet?: string; hidden?: boolean }>) {
  return {
    entityRaceId: 1,
    entityRaceTypeId: 1,
    fullName,
    baseName: fullName,
    baseRaceName: fullName,
    description: "",
    isHomebrew: false,
    isLegacy,
    isSubRace: false,
    size: "Medium",
    sources: [],
    racialTraits: traits.map((t) => ({
      definition: { name: t.name, description: `<p>${t.name} text</p>`, snippet: t.snippet, hideOnDetailsPage: t.hidden },
    })),
  };
}

const RACES = [
  race("Wood Elf", true, [{ name: "Darkvision" }, { name: "Fleet of Foot", snippet: "Speed 35 ft." }, { name: "Age", hidden: true }]),
  race("Hill Dwarf", true, [{ name: "Darkvision" }, { name: "Dwarven Toughness" }]),
  race("Elf", false, [{ name: "Darkvision" }, { name: "Fey Ancestry" }]),
];

function client(): DdbClient {
  return { get: vi.fn().mockResolvedValue(RACES), getRaw: vi.fn() } as unknown as DdbClient;
}

describe("searchRacialTraits (built from the races payload)", () => {
  it("reads the races endpoint, not the empty racial-trait collection", async () => {
    const c = client();
    await searchRacialTraits(c, { name: "Darkvision" });
    expect((c.get as ReturnType<typeof vi.fn>).mock.calls[0][0]).toContain("/game-data/races");
  });

  it("lists a trait once per race that has it", async () => {
    const text = (await searchRacialTraits(client(), { name: "darkvision" })).content[0].text;
    expect(text).toContain("3 found");
    expect(text).toContain("Wood Elf");
    expect(text).toContain("Hill Dwarf");
  });

  it("filters by race and skips traits hidden on the details page", async () => {
    const text = (await searchRacialTraits(client(), { raceName: "wood" })).content[0].text;
    expect(text).toContain("Fleet of Foot");
    expect(text).toContain("Speed 35 ft.");
    expect(text).not.toContain("Age");
    expect(text).not.toContain("Hill Dwarf");
  });

  it("reports no match cleanly", async () => {
    const text = (await searchRacialTraits(client(), { name: "zzqx" })).content[0].text;
    expect(text).toBe("No racial traits found matching the search criteria.");
  });
});
