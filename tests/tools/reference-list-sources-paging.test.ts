import { describe, it, expect, vi } from "vitest";
import { listSources } from "../../src/tools/reference.js";
import { DdbClient } from "../../src/api/client.js";

// Own file: getGameConfig caches its first result module-wide, so one config
// (120 sources, the first two carrying ownership flags) serves every test here.
const sources = Array.from({ length: 120 }, (_, i) => ({
  id: i + 1, name: `S${i}`, description: `Book ${i}`, sourceCategoryId: 1,
  ...(i === 0 ? { isOwned: true } : i === 1 ? { isOwned: false } : {}),
}));
const client = {
  getRaw: vi.fn().mockResolvedValue({
    challengeRatings: [], monsterTypes: [], environments: [], alignments: [],
    damageTypes: [], senses: [], damageAdjustments: [], sources,
  }),
} as unknown as DdbClient;

describe("list_sources paging", () => {
  it("returns the first 50 by default with totals, and later pages on request", async () => {
    const first = JSON.parse((await listSources(client)).content[0].text);
    expect(first).toMatchObject({ total: 120, page: 1, pages: 3, limit: 50 });
    expect(first.sources).toHaveLength(50);

    const third = JSON.parse((await listSources(client, undefined, { page: 3 })).content[0].text);
    expect(third.sources).toHaveLength(20);
    expect(third.sources[0].id).toBe(101);

    const small = JSON.parse((await listSources(client, "book 11", { limit: 5 })).content[0].text);
    expect(small.sources).toHaveLength(5);
    expect(small.total).toBe(11); // "Book 11", "Book 110".."Book 119"
    expect(small.pages).toBe(3);
  });

  it("clamps out-of-range page and limit", async () => {
    const out = JSON.parse((await listSources(client, undefined, { page: 99, limit: 1000 })).content[0].text);
    expect(out.limit).toBe(200);
    expect(out.page).toBe(1);
  });

  it("exposes an owned flag only where the config provides one", async () => {
    const out = JSON.parse((await listSources(client)).content[0].text);
    expect(out.ownershipKnown).toBe(true);
    expect(out.sources[0].owned).toBe(true);
    expect(out.sources[1].owned).toBe(false);
    expect(out.sources[2].owned).toBeUndefined();
  });
});
