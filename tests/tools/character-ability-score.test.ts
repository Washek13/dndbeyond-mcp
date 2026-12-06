import { describe, it, expect, vi } from "vitest";
import { setAbilityScore } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";

describe("setAbilityScore", () => {
  it("passes type through and names the written field (1 = base, 3 = override)", async () => {
    const put = vi.fn().mockResolvedValue({});
    const client = { put } as unknown as DdbClient;

    const base = await setAbilityScore(client, { characterId: 5, statId: 3, type: 1, value: 15 });
    expect(put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/character/ability-score"),
      { characterId: 5, statId: 3, type: 1, value: 15 },
      ["character:5"]
    );
    expect(base.content[0].text).toBe("Set CON base score to 15 on character 5.");

    const override = await setAbilityScore(client, { characterId: 5, statId: 1, type: 3, value: 18 });
    expect(override.content[0].text).toBe("Set STR override score to 18 on character 5.");
  });
});
