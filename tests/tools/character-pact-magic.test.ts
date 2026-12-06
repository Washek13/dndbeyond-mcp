import { describe, it, expect, vi, beforeEach } from "vitest";
import { updatePactMagic } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";

// Warlock 5: two pact slots at level 3 (as DDB's levelSpellSlots reports it)
const WARLOCK_SLOTS: number[][] = Array.from({ length: 21 }, () => [0, 0, 0, 0, 0, 0, 0, 0, 0]);
WARLOCK_SLOTS[5] = [0, 0, 2, 0, 0, 0, 0, 0, 0];

const mockWarlock = {
  id: 123,
  name: "Test Warlock",
  classes: [
    {
      id: 1,
      definition: {
        id: 9,
        name: "Warlock",
        canCastSpells: true,
        spellRules: { multiClassSpellSlotDivisor: 1, multiClassSpellSlotRounding: 1, levelSpellSlots: WARLOCK_SLOTS },
      },
      subclassDefinition: null,
      level: 5,
    },
  ],
  // character-service v5: one row per slot level, `available` left at 0
  pactMagic: [
    { level: 1, used: 0, available: 0 },
    { level: 3, used: 1, available: 0 },
  ],
};

const mockFighter = {
  id: 123,
  name: "Test Fighter",
  classes: [{ id: 1, definition: { id: 1, name: "Fighter", canCastSpells: false }, subclassDefinition: null, level: 5 }],
  pactMagic: [],
};

describe("updatePactMagic", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockWarlock),
      getRaw: vi.fn(),
      put: vi.fn(),
    } as unknown as DdbClient;
  });

  it("should update pact magic slots at the warlock's pact level", async () => {
    const result = await updatePactMagic(mockClient, {
      characterId: 123,
      used: 2,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/spell/pact-magic",
      { characterId: 123, level3: 2 },
      ["character:123"]
    );

    expect(result.content[0].text).toBe("Updated pact magic slots (level 3) to 2/2 used.");
  });

  it("should reject negative used slots", async () => {
    const result = await updatePactMagic(mockClient, {
      characterId: 123,
      used: -1,
    });

    expect(result.content[0].text).toBe("Used pact magic slots cannot be negative.");
    expect(mockClient.put).not.toHaveBeenCalled();
  });

  it("should reject using more slots than available", async () => {
    const result = await updatePactMagic(mockClient, { characterId: 123, used: 3 });

    expect(result.content[0].text).toBe("Test Warlock only has 2 pact magic slots.");
    expect(mockClient.put).not.toHaveBeenCalled();
  });

  it("should reject characters without pact magic", async () => {
    vi.mocked(mockClient.get).mockResolvedValue(mockFighter as never);
    const result = await updatePactMagic(mockClient, { characterId: 123, used: 1 });

    expect(result.content[0].text).toBe("Test Fighter has no pact magic slots.");
    expect(mockClient.put).not.toHaveBeenCalled();
  });

  it("should allow resetting to 0", async () => {
    await updatePactMagic(mockClient, {
      characterId: 123,
      used: 0,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/spell/pact-magic",
      { characterId: 123, level3: 0 },
      ["character:123"]
    );
  });
});
