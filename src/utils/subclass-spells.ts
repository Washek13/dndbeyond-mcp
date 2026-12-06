import type { DdbClient } from "../api/client.js";
import { ENDPOINTS } from "../api/endpoints.js";
import type { DdbCharacter, DdbSpell } from "../types/character.js";

/**
 * Returns a copy of the character with `subclassSpells` filled in.
 *
 * DDB leaves subclass spell lists (Circle of the Moon Spells, Domain Spells, Oath Spells,
 * ...) out of the character payload; they come from the always-prepared endpoint, queried
 * with the subclass id and the class level so only unlocked spells come back. A failed
 * lookup is skipped, so a character still loads without them.
 *
 * Ported from AlbanT/dndbeyond-mcp 1a905c2 (Alban Tilanus).
 */
export async function withSubclassSpells(
  client: DdbClient,
  char: DdbCharacter
): Promise<DdbCharacter> {
  const lookups = (char.classes ?? [])
    .filter((cls) => cls.subclassDefinition?.id)
    .map(async (cls) => {
      const subclassId = cls.subclassDefinition!.id!;
      try {
        const spells = await client.get<DdbSpell[]>(
          ENDPOINTS.gameData.alwaysPreparedSpells(subclassId, cls.level),
          `always-prepared:${subclassId}:${cls.level}`,
          86_400_000
        );
        return (spells ?? []).map((s) => ({ ...s, alwaysPrepared: true }));
      } catch {
        return [];
      }
    });

  if (lookups.length === 0) return char;
  const subclassSpells = (await Promise.all(lookups)).flat();
  return { ...char, subclassSpells };
}
