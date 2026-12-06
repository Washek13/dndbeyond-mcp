import { describe, it, expect, vi, beforeEach } from "vitest";
import { longRest, shortRest } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";

function makeClient(preview: unknown): DdbClient {
  return {
    get: vi.fn().mockResolvedValue(preview),
    getRaw: vi.fn(),
    put: vi.fn(),
    post: vi.fn().mockResolvedValue({}),
    invalidateCache: vi.fn(),
  } as unknown as DdbClient;
}

describe("longRest", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = makeClient("20 Hit Points, Up to 3 Hit Dice, 2 Spell Slots");
  });

  it("applies the rest with a POST (the GET is only a preview) and invalidates the character", async () => {
    const result = await longRest(mockClient, { characterId: 123 });

    expect(mockClient.post).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/character/rest/long",
      { characterId: 123 },
      ["character:123"]
    );
    expect(mockClient.get).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/character/rest/long?characterId=123"),
      expect.any(String),
      0
    );
    expect(result.content[0].text).toBe(
      "Long rest completed for character 123. Recovered: 20 Hit Points, Up to 3 Hit Dice, 2 Spell Slots."
    );
  });

  it("still rests when the preview fails", async () => {
    (mockClient.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
    const result = await longRest(mockClient, { characterId: 123 });
    expect(mockClient.post).toHaveBeenCalledTimes(1);
    expect(result.content[0].text).toBe("Long rest completed for character 123. D&D Beyond reported nothing to recover.");
  });

  it("does not report success when the POST fails", async () => {
    (mockClient.post as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("D&D Beyond API error: 500"));
    await expect(longRest(mockClient, { characterId: 123 })).rejects.toThrow("500");
  });
});

describe("shortRest", () => {
  it("POSTs with classHitDiceUsed {} (DDB answers 500 without it)", async () => {
    const mockClient = makeClient("");
    const result = await shortRest(mockClient, { characterId: 123 });

    expect(mockClient.post).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/character/rest/short",
      { characterId: 123, classHitDiceUsed: {} },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Short rest completed for character 123.");
    expect(result.content[0].text).toContain("D&D Beyond reported nothing to recover.");
  });
});
