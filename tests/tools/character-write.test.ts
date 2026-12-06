import { describe, it, expect, vi, beforeEach } from "vitest";
import { updateHp, updateSpellSlots, updateDeathSaves, updateCurrency, useAbility, getFreshCharacter, updateDescription } from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";
import { HttpError } from "../../src/resilience/index.js";
import type { DdbCharacter } from "../../src/types/character.js";

const mockCharacter: DdbCharacter = {
  id: 123,
  readonlyUrl: "https://example.com",
  name: "Test Character",
  race: { fullName: "Human", baseRaceName: "Human", isHomebrew: false },
  classes: [
    {
      id: 1,
      definition: { name: "Fighter" },
      subclassDefinition: null,
      level: 5,
      isStartingClass: true,
    },
  ],
  level: 5,
  background: { definition: null },
  stats: [
    { id: 1, value: 16 },
    { id: 2, value: 14 },
    { id: 3, value: 15 },
    { id: 4, value: 10 },
    { id: 5, value: 12 },
    { id: 6, value: 8 },
  ],
  bonusStats: [],
  overrideStats: [],
  modifiers: {
    race: [],
    class: [],
    background: [],
    item: [],
    feat: [],
    condition: [],
  },
  // Rolls-only base: CON 15 (+2) adds 10 at level 5 => max 45
  baseHitPoints: 30,
  bonusHitPoints: 5,
  overrideHitPoints: null,
  removedHitPoints: 10,
  temporaryHitPoints: 0,
  currentXp: 6500,
  alignmentId: 1,
  lifestyleId: 1,
  currencies: { cp: 0, sp: 0, ep: 0, gp: 100, pp: 0 },
  spells: {
    race: [],
    class: [],
    background: [],
    item: [],
    feat: [],
  },
  inventory: [],
  deathSaves: { failCount: 0, successCount: 0, isStabilized: false },
  traits: {
    personalityTraits: null,
    ideals: null,
    bonds: null,
    flaws: null,
    appearance: null,
  },
  preferences: {},
  configuration: {},
  campaign: null,
};

// Character with actions for useAbility tests
const mockCharacterWithActions: DdbCharacter = {
  ...mockCharacter,
  actions: {
    class: [
      {
        id: 100,
        entityTypeId: 200,
        name: "Action Surge",
        limitedUse: {
          maxUses: 1,
          numberUsed: 0,
          resetTypeDescription: "Short Rest",
        },
      },
    ],
  },
};

// Full-caster slot table (index = class level) for a mock Wizard
const WIZARD_SLOTS: number[][] = Array.from({ length: 21 }, () => [0, 0, 0, 0, 0, 0, 0, 0, 0]);
WIZARD_SLOTS[5] = [4, 3, 2, 0, 0, 0, 0, 0, 0];

const mockWizard: DdbCharacter = {
  ...mockCharacter,
  name: "Test Wizard",
  classes: [
    {
      id: 1,
      definition: {
        id: 8,
        name: "Wizard",
        canCastSpells: true,
        spellRules: { multiClassSpellSlotDivisor: 1, multiClassSpellSlotRounding: 1, levelSpellSlots: WIZARD_SLOTS },
      },
      subclassDefinition: null,
      level: 5,
      isStartingClass: true,
      classFeatures: [],
    },
  ],
  // DDB reports available: 0; the totals come from the class rules
  spellSlots: [
    { level: 1, used: 1, available: 0 },
    { level: 2, used: 0, available: 0 },
    { level: 3, used: 0, available: 0 },
  ],
} as unknown as DdbCharacter;

describe("updateHp", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockCharacter),
      getRaw: vi.fn(),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should heal character when hpChange is positive", async () => {
    const result = await updateHp(mockClient, {
      characterId: 123,
      hpChange: 10,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/life/hp/damage-taken"),
      { characterId: 123, removedHitPoints: 0, temporaryHitPoints: 0 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Healed Test Character for 10 HP");
  });

  it("should damage character when hpChange is negative", async () => {
    const result = await updateHp(mockClient, {
      characterId: 123,
      hpChange: -5,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/life/hp/damage-taken"),
      { characterId: 123, removedHitPoints: 15, temporaryHitPoints: 0 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Test Character took 5 damage (5 from HP)");
  });

  it("should not allow negative HP", async () => {
    await updateHp(mockClient, {
      characterId: 123,
      hpChange: -100,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 45, temporaryHitPoints: 0 },
      expect.anything()
    );
  });

  it("takes damage from temporary HP first", async () => {
    (mockClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockCharacter, temporaryHitPoints: 5 });
    const result = await updateHp(mockClient, { characterId: 123, hpChange: -8 });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 13, temporaryHitPoints: 0 },
      expect.anything()
    );
    expect(result.content[0].text).toContain("took 8 damage (5 absorbed by temp HP, 3 from HP)");
  });

  it("leaves HP untouched when temporary HP cover the damage", async () => {
    (mockClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockCharacter, temporaryHitPoints: 5 });
    await updateHp(mockClient, { characterId: 123, hpChange: -2 });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 10, temporaryHitPoints: 3 },
      expect.anything()
    );
  });

  it("sets new temporary HP before applying damage in the same call", async () => {
    await updateHp(mockClient, { characterId: 123, hpChange: -3, tempHp: 10 });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 10, temporaryHitPoints: 7 },
      expect.anything()
    );
  });

  it("healing does not touch temporary HP", async () => {
    (mockClient.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockCharacter, temporaryHitPoints: 4 });
    await updateHp(mockClient, { characterId: 123, hpChange: 3 });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 7, temporaryHitPoints: 4 },
      expect.anything()
    );
  });
});

describe("updateSpellSlots", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockWizard),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should update spell slots for valid level", async () => {
    const result = await updateSpellSlots(mockClient, {
      characterId: 123,
      level: 3,
      used: 2,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/spell/slots",
      { characterId: 123, level3: 2 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Updated level 3 spell slots to 2/2 used");
  });

  it("should reject a level the character has no slots for", async () => {
    const result = await updateSpellSlots(mockClient, { characterId: 123, level: 4, used: 1 });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("has no level 4 spell slots");
  });

  it("should reject using more slots than available", async () => {
    const result = await updateSpellSlots(mockClient, { characterId: 123, level: 1, used: 5 });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("only has 4 level 1 spell slots");
  });

  it("should report a 404 from DDB without throwing", async () => {
    vi.mocked(mockClient.put).mockRejectedValue(new HttpError("Not Found", 404));
    const result = await updateSpellSlots(mockClient, { characterId: 123, level: 1, used: 1 });

    expect(result.content[0].text).toContain("returned 404");
    expect(result.content[0].text).toContain("no update was applied");
  });

  it("should reject invalid spell level below 1", async () => {
    const result = await updateSpellSlots(mockClient, {
      characterId: 123,
      level: 0,
      used: 1,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Spell slot level must be between 1 and 9");
  });

  it("should reject invalid spell level above 9", async () => {
    const result = await updateSpellSlots(mockClient, {
      characterId: 123,
      level: 10,
      used: 1,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Spell slot level must be between 1 and 9");
  });

  it("should reject negative used slots", async () => {
    const result = await updateSpellSlots(mockClient, {
      characterId: 123,
      level: 1,
      used: -1,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Used spell slots cannot be negative");
  });
});

describe("updateDeathSaves", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue({
        ...mockCharacter,
        deathSaves: { failCount: 1, successCount: 2, isStabilized: false },
      }),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should update successes and keep current failures", async () => {
    const result = await updateDeathSaves(mockClient, {
      characterId: 123,
      type: "success",
      count: 3,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/life/death-saves",
      { characterId: 123, successCount: 3, failCount: 1 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Updated death saves: 3 successes, 1 failure");
  });

  it("should update failures and keep current successes", async () => {
    const result = await updateDeathSaves(mockClient, {
      characterId: 123,
      type: "failure",
      count: 2,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/life/death-saves",
      { characterId: 123, successCount: 2, failCount: 2 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("2 failures");
  });

  it("should treat null counts from DDB as 0", async () => {
    vi.mocked(mockClient.get).mockResolvedValue({
      ...mockCharacter,
      deathSaves: { failCount: null, successCount: null, isStabilized: false },
    });
    await updateDeathSaves(mockClient, { characterId: 123, type: "success", count: 1 });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, successCount: 1, failCount: 0 },
      ["character:123"]
    );
  });

  it("should reject invalid type", async () => {
    const result = await updateDeathSaves(mockClient, {
      characterId: 123,
      type: "invalid" as "success",
      count: 1,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Death save type must be 'success' or 'failure'");
  });

  it("should reject count below 0", async () => {
    const result = await updateDeathSaves(mockClient, {
      characterId: 123,
      type: "success",
      count: -1,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Death save count must be between 0 and 3");
  });

  it("should reject count above 3", async () => {
    const result = await updateDeathSaves(mockClient, {
      characterId: 123,
      type: "success",
      count: 4,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Death save count must be between 0 and 3");
  });
});

describe("updateCurrency", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockCharacter),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should update gold pieces", async () => {
    const result = await updateCurrency(mockClient, {
      characterId: 123,
      currency: "gp",
      amount: 150,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/inventory/currency/gold",
      { characterId: 123, amount: 150 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Set GP to 150");
  });

  it("should apply a delta to the current amount", async () => {
    vi.mocked(mockClient.get).mockResolvedValue({
      ...mockCharacter,
      currencies: { cp: 1, sp: 2, ep: 3, gp: 100, pp: 5 },
    });
    const result = await updateCurrency(mockClient, { characterId: 123, currency: "sp", delta: -2 });

    expect(mockClient.put).toHaveBeenCalledWith(
      "https://character-service.dndbeyond.com/character/v5/inventory/currency/silver",
      { characterId: 123, amount: 0 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Spent 2 SP (2 → 0)");
  });

  it("rejects overspending instead of clamping to 0", async () => {
    vi.mocked(mockClient.get).mockResolvedValue({
      ...mockCharacter,
      currencies: { cp: 1, sp: 2, ep: 3, gp: 100, pp: 5 },
    });
    const result = await updateCurrency(mockClient, { characterId: 123, currency: "sp", delta: -5 });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("only has 2 SP");
  });

  it("should update all currency types", async () => {
    const currencies = { cp: "copper", sp: "silver", ep: "electrum", gp: "gold", pp: "platinum" } as const;

    for (const [currency, path] of Object.entries(currencies) as Array<[keyof typeof currencies, string]>) {
      await updateCurrency(mockClient, {
        characterId: 123,
        currency,
        amount: 10,
      });

      expect(mockClient.put).toHaveBeenCalledWith(
        `https://character-service.dndbeyond.com/character/v5/inventory/currency/${path}`,
        { characterId: 123, amount: 10 },
        ["character:123"]
      );
    }
  });

  it("should reject invalid currency type", async () => {
    const result = await updateCurrency(mockClient, {
      characterId: 123,
      currency: "invalid" as "gp",
      amount: 100,
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Currency must be one of: cp, sp, ep, gp, pp");
  });
});

describe("useAbility", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockCharacterWithActions),
      getRaw: vi.fn(),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should use a limited ability", async () => {
    const result = await useAbility(mockClient, {
      characterId: 123,
      abilityName: "Action Surge",
    });

    expect(mockClient.get).toHaveBeenCalled();
    expect(mockClient.put).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        characterId: 123,
        id: "100",
        entityTypeId: "200",
        uses: 1,
      }),
      ["character:123"]
    );
    expect(result.content[0].text).toContain("Action Surge");
    expect(result.content[0].text).toContain("1/1 uses expended");
  });

  it("should reject empty ability name", async () => {
    const result = await useAbility(mockClient, {
      characterId: 123,
      abilityName: "",
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Ability name cannot be empty");
  });

  it("should reject whitespace-only ability name", async () => {
    const result = await useAbility(mockClient, {
      characterId: 123,
      abilityName: "   ",
    });

    expect(mockClient.put).not.toHaveBeenCalled();
    expect(result.content[0].text).toContain("Ability name cannot be empty");
  });
});

describe("updateHp with temporary HP", () => {
  let mockClient: DdbClient;

  beforeEach(() => {
    mockClient = {
      get: vi.fn().mockResolvedValue(mockCharacter),
      getRaw: vi.fn(),
      put: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;
  });

  it("should include temporaryHitPoints in PUT body when tempHp is provided", async () => {
    const result = await updateHp(mockClient, {
      characterId: 123,
      hpChange: 5,
      tempHp: 10,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/life/hp/damage-taken"),
      { characterId: 123, removedHitPoints: 5, temporaryHitPoints: 10 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("(10 temp HP)");
  });

  it("should keep the current temporaryHitPoints when tempHp is undefined (DDB requires the field)", async () => {
    await updateHp(mockClient, {
      characterId: 123,
      hpChange: 5,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/life/hp/damage-taken"),
      { characterId: 123, removedHitPoints: 5, temporaryHitPoints: 0 },
      ["character:123"]
    );
  });

  it("should set temporaryHitPoints to 0 when tempHp is 0", async () => {
    const result = await updateHp(mockClient, {
      characterId: 123,
      hpChange: 0,
      tempHp: 0,
    });

    expect(mockClient.put).toHaveBeenCalledWith(
      expect.anything(),
      { characterId: 123, removedHitPoints: 10, temporaryHitPoints: 0 },
      ["character:123"]
    );
    expect(result.content[0].text).toContain("(0 temp HP)");
  });
});

describe("write tools read fresh character data", () => {
  it("getFreshCharacter bypasses the shared character cache entry with a unique short-lived key", async () => {
    const get = vi.fn().mockResolvedValue(mockCharacter);
    const client = { get } as unknown as DdbClient;

    await getFreshCharacter(client, 123);
    await getFreshCharacter(client, 123);

    const keys = get.mock.calls.map((call) => call[1]);
    expect(keys[0]).not.toBe("character:123");
    expect(keys[0]).not.toBe(keys[1]);
    expect(get.mock.calls[0][2]).toBe(1);
  });

  it("updateHp and delta currency never read the 60s character:<id> cache entry", async () => {
    const get = vi.fn().mockResolvedValue(mockCharacter);
    const put = vi.fn().mockResolvedValue({});
    const client = { get, put } as unknown as DdbClient;

    await updateHp(client, { characterId: 123, hpChange: -3 });
    await updateCurrency(client, { characterId: 123, currency: "gp", delta: 10 });

    expect(get).toHaveBeenCalledTimes(2);
    for (const call of get.mock.calls) {
      expect(call[1]).not.toBe("character:123");
    }
    // the write itself still invalidates the shared entry
    expect(put.mock.calls[0][2]).toEqual(["character:123"]);
  });
});

describe("updateDescription field lookup", () => {
  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("rejects inherited key %s", async (field) => {
    const put = vi.fn();
    const result = await updateDescription({ put } as unknown as DdbClient, { characterId: 123, field, value: "x" });
    expect(result.content[0].text).toContain("Invalid field");
    expect(put).not.toHaveBeenCalled();
  });

  it("accepts a real field", async () => {
    const put = vi.fn().mockResolvedValue({});
    await updateDescription({ put } as unknown as DdbClient, { characterId: 123, field: "hair", value: "red" });
    expect(put).toHaveBeenCalledTimes(1);
  });
});
