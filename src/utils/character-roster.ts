import type { DdbClient } from "../api/client.js";
import { ENDPOINTS } from "../api/endpoints.js";
import { getUserId } from "../api/auth.js";
import { HttpError } from "../resilience/index.js";
import type { DdbCampaign, DdbCampaignCharacter2, DdbUserCharacterList } from "../types/api.js";
import { levenshteinDistance } from "./fuzzy-match.js";

export interface RosterEntry {
  id: number;
  name: string;
  campaignName: string | null;
  /** Present for the user's own characters, which the user list describes without a sheet fetch. */
  summary?: { level: number; race: string; classes: string };
}

/**
 * Every character the user can see: their own characters, in a campaign or not, plus the
 * other players' characters in their campaigns. Deduplicated by id.
 *
 * Ported from AlbanT/dndbeyond-mcp 0f20eae (Alban Tilanus); the user-list idea and the
 * token-derived user id come from skorokithakis/dndbeyond-mcp 7d1db1f (Stavros Korokithakis).
 */
export async function getCharacterRoster(client: DdbClient): Promise<RosterEntry[]> {
  const byId = new Map<number, RosterEntry>();

  const userId = await getUserId();
  if (userId !== null) {
    try {
      const list = await client.get<DdbUserCharacterList>(
        ENDPOINTS.character.list(userId),
        `characters:user:${userId}`,
        300_000
      );
      for (const c of list?.characters ?? []) {
        byId.set(c.id, {
          id: c.id,
          name: c.name,
          campaignName: c.campaignName ?? null,
          summary: {
            level: c.level,
            race: c.raceName ?? "No race",
            classes: formatClassDescription(c.classDescription, c.level),
          },
        });
      }
    } catch (error) {
      // Fall back to campaign characters only.
      if (!(error instanceof HttpError)) throw error;
    }
  }

  const campaigns = await client.get<DdbCampaign[]>(ENDPOINTS.campaign.list(), "campaigns", 300_000);
  for (const campaign of campaigns ?? []) {
    const characters = await client.get<DdbCampaignCharacter2[]>(
      ENDPOINTS.campaign.characters(campaign.id),
      `campaign:${campaign.id}:characters`,
      300_000
    );
    for (const c of characters ?? []) {
      const own = byId.get(c.id);
      if (own) own.campaignName ??= campaign.name;
      else byId.set(c.id, { id: c.id, name: c.name, campaignName: campaign.name });
    }
  }

  return [...byId.values()];
}

/**
 * "Druid/Circle of the Moon" -> "Druid (Circle of the Moon) 5", matching formatClasses on the
 * sheet. The list gives only the total level, so a multiclass entry gets no per-class levels.
 */
function formatClassDescription(description: string | null, level: number): string {
  const parts = (description ?? "")
    .split(/,\s*/)
    .filter(Boolean)
    .map((part) => part.replace(/^([^/]+)\/(.+)$/, "$1 ($2)"));
  if (parts.length === 0) return "No class";
  if (parts[0] === "No Classes Selected") return parts[0]; // DDB's placeholder for an empty build
  return parts.length === 1 ? `${parts[0]} ${level}` : parts.join(", ");
}

/**
 * Finds a character by name: exact match first, then substring, then fuzzy (typos, single
 * words). Returns the id, or a message when nothing or more than one character matches.
 */
export function matchCharacterByName(roster: RosterEntry[], name: string): number | string {
  const q = name.toLowerCase().trim();

  const exact = roster.filter((c) => c.name.toLowerCase() === q);
  const substring = roster.filter((c) => c.name.toLowerCase().includes(q));
  const fuzzy = roster.filter(
    (c) =>
      levenshteinDistance(q, c.name.toLowerCase()) <= 3 ||
      c.name.split(/\s+/).some((word) => levenshteinDistance(q, word.toLowerCase()) <= 3)
  );

  for (const matches of [exact, substring, fuzzy]) {
    if (matches.length === 1) return matches[0].id;
    if (matches.length > 1) {
      const options = matches
        .map((c) => `  - ${c.name} (ID ${c.id}${c.campaignName ? `, ${c.campaignName}` : ""})`)
        .join("\n");
      return `Multiple characters match "${name}":\n${options}\nUse characterId to pick one.`;
    }
  }

  return `Character "${name}" not found.`;
}
