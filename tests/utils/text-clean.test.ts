import { describe, it, expect } from "vitest";
import {
  cleanText,
  dedupeLevelPrefix,
  decodeHtmlEntities,
  replaceTemplatePlaceholders,
} from "../../src/utils/text-clean.js";

describe("decodeHtmlEntities", () => {
  it.each([
    ["&mdash;", "—"],
    ["&ndash;", "–"],
    ["&nbsp;", " "],
    ["&rsquo;", "’"],
    ["&lsquo;", "‘"],
    ["&ldquo;", "“"],
    ["&rdquo;", "”"],
    ["&hellip;", "…"],
    ["&amp;", "&"],
    ["&lt;", "<"],
    ["&gt;", ">"],
    ["&quot;", '"'],
    ["&apos;", "'"],
    ["&times;", "×"],
    ["&minus;", "−"],
  ])("decodes named entity %s", (input, expected) => {
    expect(decodeHtmlEntities(input)).toBe(expected);
  });

  it("decodes decimal numeric references", () => {
    expect(decodeHtmlEntities("it&#39;s")).toBe("it's");
    expect(decodeHtmlEntities("&#123;x&#125;")).toBe("{x}");
    expect(decodeHtmlEntities("&#8212;")).toBe("—");
  });

  it("decodes hex numeric references, in either case of the x marker", () => {
    expect(decodeHtmlEntities("&#x1F;")).toBe("\u001f");
    expect(decodeHtmlEntities("&#x1F409;")).toBe("\u{1F409}");
    expect(decodeHtmlEntities("&#X41;")).toBe("A");
  });

  it("decodes in a single pass so double-encoded entities stay readable", () => {
    expect(decodeHtmlEntities("&amp;lt;")).toBe("&lt;");
    expect(decodeHtmlEntities("&amp;amp;")).toBe("&amp;");
  });

  it("leaves unknown named entities untouched", () => {
    expect(decodeHtmlEntities("&notarealentity;")).toBe("&notarealentity;");
  });

  it("leaves out-of-range and surrogate numeric references untouched", () => {
    expect(decodeHtmlEntities("&#x110000;")).toBe("&#x110000;");
    expect(decodeHtmlEntities("&#xD800;")).toBe("&#xD800;");
  });

  it("leaves text without entities unchanged", () => {
    expect(decodeHtmlEntities("Plain text & more")).toBe("Plain text & more");
  });
});

describe("replaceTemplatePlaceholders", () => {
  it("replaces proficiency placeholders with a readable phrase", () => {
    expect(replaceTemplatePlaceholders("Add {{proficiency#signed}} to attacks")).toBe(
      "Add your proficiency bonus to attacks",
    );
    expect(replaceTemplatePlaceholders("{{proficiency}}")).toBe("your proficiency bonus");
  });

  it("replaces scale-value and class-level placeholders with a bracketed hint", () => {
    expect(replaceTemplatePlaceholders("Deals {{scalevalue}} damage")).toBe(
      "Deals [scales with level] damage",
    );
    expect(replaceTemplatePlaceholders("Heals {{(classlevel/2)@rounddown#unsigned}} HP")).toBe(
      "Heals [scales with level] HP",
    );
  });

  it("replaces every placeholder in the string", () => {
    expect(
      replaceTemplatePlaceholders("{{proficiency#signed}} and {{scalevalue}} and {{proficiency#unsigned}}"),
    ).toBe("your proficiency bonus and [scales with level] and your proficiency bonus");
  });

  it("treats placeholder names case-insensitively", () => {
    expect(replaceTemplatePlaceholders("{{Proficiency#signed}}")).toBe("your proficiency bonus");
  });

  it("leaves unmatched braces alone", () => {
    expect(replaceTemplatePlaceholders("a {{ unclosed")).toBe("a {{ unclosed");
    expect(replaceTemplatePlaceholders("single {brace}")).toBe("single {brace}");
  });
});

describe("cleanText", () => {
  it("returns an empty string for null and undefined", () => {
    expect(cleanText(null)).toBe("");
    expect(cleanText(undefined)).toBe("");
  });

  it("returns an empty string unchanged", () => {
    expect(cleanText("")).toBe("");
  });

  it("returns plain text unchanged", () => {
    expect(cleanText("A simple sentence.")).toBe("A simple sentence.");
  });

  it("replaces placeholders and decodes entities together", () => {
    expect(
      cleanText("Fire &mdash; deals {{scalevalue}} damage; add {{proficiency#signed}}&hellip;"),
    ).toBe("Fire — deals [scales with level] damage; add your proficiency bonus…");
  });

  it("does not turn decoded entities into placeholders", () => {
    expect(cleanText("&#123;&#123;proficiency&#125;&#125;")).toBe("{{proficiency}}");
  });

  it("decodes a realistic D&D Beyond description", () => {
    const input =
      "You gain a +{{proficiency#signed}} bonus&nbsp;to Wisdom (Perception)&nbsp;checks. It&rsquo;s &ldquo;sharp&rdquo;.";
    expect(cleanText(input)).toBe(
      "You gain a +your proficiency bonus bonus to Wisdom (Perception) checks. It’s “sharp”.",
    );
  });
});

describe("dedupeLevelPrefix", () => {
  it("collapses a repeated level prefix", () => {
    expect(dedupeLevelPrefix("Level 8: 8: Ability Score Improvement")).toBe(
      "Level 8: Ability Score Improvement",
    );
  });

  it("collapses several repeated prefixes", () => {
    expect(dedupeLevelPrefix("Level 3: 3: 3: Extra Attack")).toBe("Level 3: Extra Attack");
  });

  it("leaves a single level prefix unchanged", () => {
    expect(dedupeLevelPrefix("Level 8: Ability Score Improvement")).toBe(
      "Level 8: Ability Score Improvement",
    );
  });

  it("does not touch a different level number in the repeated position", () => {
    expect(dedupeLevelPrefix("Level 1: 10: Something")).toBe("Level 1: 10: Something");
  });

  it("leaves headings without a level prefix unchanged", () => {
    expect(dedupeLevelPrefix("Ability Score Improvement")).toBe("Ability Score Improvement");
    expect(dedupeLevelPrefix("8: 8: Ability")).toBe("8: 8: Ability");
  });

  it("only collapses a prefix at the start of the heading", () => {
    expect(dedupeLevelPrefix("Choose: Level 8: 8: Thing")).toBe("Choose: Level 8: 8: Thing");
  });

  it("handles an empty string", () => {
    expect(dedupeLevelPrefix("")).toBe("");
  });
});

describe("dedupeLevelPrefix with markdown heading", () => {
  it("dedupes after a ### prefix", () => {
    expect(dedupeLevelPrefix("### Level 8: 8: Ability Score Improvement")).toBe("### Level 8: Ability Score Improvement");
  });
});
