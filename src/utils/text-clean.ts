/**
 * Helpers for cleaning D&D Beyond text fields before they are shown to the user:
 * HTML entities left in descriptions, template placeholders such as
 * `{{proficiency#signed}}`, and duplicated "Level N:" prefixes in headings.
 */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  minus: "−",
  times: "×",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

// Matches named entities (&mdash;), decimal (&#123;) and hex (&#x1F;) references.
const ENTITY_PATTERN = /&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]*));/g;

// Matches D&D Beyond template placeholders such as {{proficiency#signed}}.
const PLACEHOLDER_PATTERN = /\{\{[^{}]*\}\}/g;

// Matches a repeated "Level N:" prefix, e.g. "Level 8: 8: Ability Score Improvement".
const DUPLICATE_LEVEL_PREFIX = /^((?:#+\s*)?Level\s+(\d+):)(?:\s*\2:)+\s*/i;

function decodeEntity(match: string, hex: string | undefined, dec: string | undefined, name: string | undefined): string {
  if (name !== undefined) {
    const decoded = NAMED_ENTITIES[name];
    return decoded ?? match;
  }
  const codePoint = hex !== undefined ? parseInt(hex, 16) : parseInt(dec as string, 10);
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return match;
  // Surrogate code points cannot stand alone in a JS string.
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return match;
  return String.fromCodePoint(codePoint);
}

/** Decodes HTML entities in a single pass, so "&amp;lt;" becomes "&lt;" rather than "<". */
export function decodeHtmlEntities(s: string): string {
  return s.replace(ENTITY_PATTERN, (match, hex, dec, name) => decodeEntity(match, hex, dec, name));
}

/**
 * Replaces each `{{...}}` template placeholder with readable text. Proficiency
 * placeholders read as "your proficiency bonus"; anything else (scaling values,
 * class-level formulas) becomes a short "[scales with level]" hint.
 */
export function replaceTemplatePlaceholders(s: string): string {
  return s.replace(PLACEHOLDER_PATTERN, (placeholder) => {
    const inner = placeholder.slice(2, -2).toLowerCase();
    if (inner.includes("proficiency")) return "your proficiency bonus";
    return "[scales with level]";
  });
}

/**
 * Cleans a D&D Beyond text field for display: replaces template placeholders and
 * decodes HTML entities. Null and undefined become an empty string.
 */
export function cleanText(s: string | null | undefined): string {
  if (s === null || s === undefined) return "";
  // Placeholders first: their output contains no entities, and decoding first could
  // turn a literal "&#123;&#123;" into a placeholder the caller never intended.
  return decodeHtmlEntities(replaceTemplatePlaceholders(s));
}

/**
 * Collapses a repeated "Level N:" prefix so "Level 8: 8: Ability Score Improvement"
 * becomes "Level 8: Ability Score Improvement". Other headings are returned unchanged.
 */
export function dedupeLevelPrefix(heading: string): string {
  return heading.replace(DUPLICATE_LEVEL_PREFIX, "$1 ");
}
