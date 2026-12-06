import { describe, it, expect, vi } from "vitest";
import {
  addCondition,
  removeCondition,
  CONDITION_NAMES,
  EXHAUSTION_CONDITION_ID,
  describeConditionIds,
} from "../../src/tools/character.js";
import type { DdbClient } from "../../src/api/client.js";

// The id table is documented in docs/CONDITIONS.md. These tests pin it so that a change
// (for example after a live check) has to be made deliberately in one place.
describe("condition ids", () => {
  it("lists the 15 conditions alphabetically with Exhaustion at 4", () => {
    expect(Object.keys(CONDITION_NAMES)).toHaveLength(15);
    expect(CONDITION_NAMES[1]).toBe("Blinded");
    expect(CONDITION_NAMES[4]).toBe("Exhaustion");
    expect(CONDITION_NAMES[5]).toBe("Frightened");
    expect(CONDITION_NAMES[15]).toBe("Unconscious");
    expect(EXHAUSTION_CONDITION_ID).toBe(4);
    const names = Object.values(CONDITION_NAMES);
    expect(names).toEqual([...names].sort());
  });

  it("derives the tool description from the same table", () => {
    expect(describeConditionIds()).toContain("4=Exhaustion");
    expect(describeConditionIds()).toContain("15=Unconscious");
    expect(describeConditionIds()).not.toContain("15=Exhaustion");
  });

  it("reports the chosen name when adding and removing a condition, sending the id as given", async () => {
    const client = {
      get: vi.fn().mockResolvedValue({ baseHitPoints: 10, bonusHitPoints: null, overrideHitPoints: null, classes: [] }),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    } as unknown as DdbClient;

    const added = await addCondition(client, { characterId: 1, conditionId: 4, level: 2 });
    expect(added.content[0].text).toBe("Added Exhaustion (level 2) to character 1.");
    expect(client.put).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/condition"),
      expect.objectContaining({ characterId: 1, id: 4, level: 2 }),
      ["character:1"]
    );

    const removed = await removeCondition(client, { characterId: 1, conditionId: 5 });
    expect(removed.content[0].text).toBe("Removed Frightened from character 1.");
    expect(client.delete).toHaveBeenCalledWith(
      expect.stringContaining("/character/v5/condition"),
      { characterId: 1, id: 5 },
      ["character:1"]
    );
  });
});
