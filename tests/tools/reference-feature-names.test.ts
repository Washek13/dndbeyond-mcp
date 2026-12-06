import { describe, it, expect, vi } from "vitest";
import { searchClassFeatures } from "../../src/tools/reference.js";
import { DdbClient } from "../../src/api/client.js";

const MOCK_CONFIG = { challengeRatings: [], monsterTypes: [], environments: [], alignments: [], damageTypes: [], senses: [], damageAdjustments: [], sources: [] };

describe("searchClassFeatures feature names", () => {
  it("drops a leading level number that repeats the feature's level", async () => {
    const fighter = {
      id: 1, name: "Fighter", sources: [],
      classFeatures: [
        { id: 10, name: "8: Ability Score Improvement", requiredLevel: 8, description: "" },
        { id: 11, name: "3: Odd Name", requiredLevel: 5, description: "" },
      ],
    };
    const client = {
      get: vi.fn().mockImplementation(async (url: string) => (url.includes("/classes") ? [fighter] : [])),
      getRaw: vi.fn().mockResolvedValue(MOCK_CONFIG),
    } as unknown as DdbClient;
    const text = (await searchClassFeatures(client, { className: "Fighter" })).content[0].text;
    expect(text).toContain("**Ability Score Improvement**");
    expect(text).not.toContain("8: Ability");
    expect(text).toContain("**3: Odd Name**");
  });
});
