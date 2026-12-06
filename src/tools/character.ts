import type { DdbClient } from "../api/client.js";
import { cleanText } from "../utils/text-clean.js";
import { ENDPOINTS } from "../api/endpoints.js";
import { HttpError } from "../resilience/index.js";
import type {
  DdbCharacter,
  DdbAction,
  DdbModifier,
  DdbSpell,
  DdbFeat,
  DdbClassFeature,
  DdbRacialTrait,
  DdbInventoryItem,
} from "../types/character.js";
import { fuzzyMatch } from "../utils/fuzzy-match.js";
import { getCharacterRoster, matchCharacterByName, type RosterEntry } from "../utils/character-roster.js";
import { ABILITY_NAMES, ABILITY_SUBTYPE_MAP, calculateAbilityModifier, sumModifierBonuses, computeCharacterAbilityScore, computeLevel, calculateMaxHp, calculateCurrentHp, calculateAc, calculateWalkingSpeed, multiclassAwareModifiers } from "../utils/character-calculations.js";
import { collectSpells, getUsableSpells } from "../utils/character-spells.js";
import { computeSpellSlots, isWarlock } from "../utils/character-spell-slots.js";
import { withSubclassSpells } from "../utils/subclass-spells.js";

interface GetCharacterParams {
  characterId?: number;
  characterName?: string;
  detail?: "summary" | "sheet" | "full";
}

interface GetDefinitionParams {
  characterId?: number;
  characterName?: string;
  name: string;
}

type ToolResult = { content: Array<{ type: "text"; text: string }> };

function formatAbilityScores(char: DdbCharacter): string {
  return ABILITY_NAMES.map((name, idx) => {
    const id = idx + 1;
    const score = computeCharacterAbilityScore(char, id);
    const modifier = calculateAbilityModifier(score);
    return `${name}: ${score} (${modifier})`;
  }).join(" | ");
}

function formatClasses(char: DdbCharacter): string {
  const classes = char.classes
    .sort((a, b) => (b.isStartingClass ? 1 : 0) - (a.isStartingClass ? 1 : 0))
    .map((cls) => {
      const subclass = cls.subclassDefinition?.name ? ` (${cls.subclassDefinition.name})` : "";
      return `${cls.definition.name}${subclass} ${cls.level}`;
    });
  return classes.join(" / ");
}

function formatHp(char: DdbCharacter): string {
  const current = calculateCurrentHp(char);
  const max = calculateMaxHp(char);
  const temp = char.temporaryHitPoints;
  return temp > 0 ? `${current}/${max} (+${temp} temp)` : `${current}/${max}`;
}

function formatSpells(char: DdbCharacter): string {
  const prepared = getUsableSpells(char);

  if (prepared.length === 0) return StringUtils.EMPTY;

  const preparedByLevel = prepared.reduce((acc, spell) => {
    const level = spell.definition.level;
    if (!acc[level]) acc[level] = [];
    acc[level].push(spell.definition.name);
    return acc;
  }, {} as Record<number, string[]>);

  const lines = Object.entries(preparedByLevel)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([level, spells]) => {
      const levelLabel = level === "0" ? "Cantrips" : `Level ${level}`;
      return `  ${levelLabel}: ${spells.join(", ")}`;
    });

  return `\nPrepared Spells:\n${lines.join("\n")}`;
}

function formatRaceLine(char: DdbCharacter): string {
  return char.race?.fullName ? `Race: ${char.race.fullName}` : "Species: not set";
}

/** Compact status block for the sheet: inspiration, conditions, death saves, currency. */
function formatStatus(char: DdbCharacter): string {
  const lines: string[] = [];
  lines.push(`Inspiration: ${char.inspiration ? "yes" : "no"}`);

  const conditions = (char.conditions ?? []).map((c) => {
    const name = CONDITION_NAMES[c.id] ?? `Condition ${c.id}`;
    return c.id === EXHAUSTION_CONDITION_ID && c.level ? `${name} ${c.level}` : name;
  });
  lines.push(`Conditions: ${conditions.length > 0 ? conditions.join(", ") : "none"}`);

  const ds = char.deathSaves;
  const successes = ds?.successCount ?? 0;
  const failures = ds?.failCount ?? 0;
  const stable = ds?.isStabilized ? ", stabilized" : "";
  lines.push(`Death Saves: ${successes} success / ${failures} failure${stable}`);

  const cur = char.currencies;
  const coins = (["pp", "gp", "ep", "sp", "cp"] as const)
    .filter((k) => (cur?.[k] ?? 0) !== 0)
    .map((k) => `${cur![k]} ${k.toUpperCase()}`);
  lines.push(`Currency: ${coins.length > 0 ? coins.join(", ") : "none"}`);

  return `\n--- Status ---\n${lines.join("\n")}`;
}

/** All inventory items (equipped or not), compact: "name xqty [equipped]". */
function formatFullInventory(char: DdbCharacter): string {
  const items = char.inventory ?? [];
  if (items.length === 0) return StringUtils.EMPTY;
  const lines = items.map((item) => {
    const qty = item.quantity > 1 ? ` x${item.quantity}` : StringUtils.EMPTY;
    const eq = item.equipped ? " [equipped]" : StringUtils.EMPTY;
    return `  - ${item.definition.name}${qty}${eq}`;
  });
  return `\n--- Inventory ---\n${lines.join("\n")}`;
}

function formatAppearance(char: DdbCharacter): string {
  const fields: Array<[string, unknown]> = [
    ["Gender", char.gender], ["Age", char.age], ["Hair", char.hair], ["Eyes", char.eyes],
    ["Skin", char.skin], ["Height", char.height], ["Weight", char.weight],
  ];
  const parts = fields
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
    .map(([k, v]) => `${k}: ${v}`);
  if (parts.length === 0) return StringUtils.EMPTY;
  return `\n--- Appearance ---\n${parts.join(" | ")}`;
}

function formatInventory(char: DdbCharacter): string {
  const equipped = char.inventory.filter((item) => item.equipped);
  if (equipped.length === 0) return StringUtils.EMPTY;

  const items = equipped.map((item) => {
    const qty = item.quantity > 1 ? ` (x${item.quantity})` : StringUtils.EMPTY;
    return `  - ${item.definition.name}${qty}`;
  });

  return `\nEquipped Items:\n${items.join("\n")}`;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function stripHtml(s: string | null | undefined): string {
  if (!s) return StringUtils.EMPTY;
  return cleanText(s.replace(/<[^>]*>/g, ""))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function resolveCharacterId(
  client: DdbClient,
  params: GetCharacterParams
): Promise<number | string> {
  if (params.characterId) return params.characterId;
  if (params.characterName) {
    return matchCharacterByName(await getCharacterRoster(client), params.characterName);
  }
  return "Either characterId or characterName must be provided.";
}

// Normalizes class/subclass feature access — class features nest under .definition,
// subclass features have flat properties
function featureName(f: DdbClassFeature): string {
  return f.definition?.name ?? f.name ?? "Unknown";
}
function featureLevel(f: DdbClassFeature): number {
  return f.definition?.requiredLevel ?? f.requiredLevel ?? 0;
}
function featureDescription(f: DdbClassFeature): string {
  return f.definition?.description ?? f.description ?? "";
}

function calculateProficiencyBonus(level: number): number {
  return Math.ceil(level / 4) + 1;
}

function getAbilityScoreNumeric(char: DdbCharacter, id: number): number {
  return computeCharacterAbilityScore(char, id);
}

function getAbilityModNumeric(char: DdbCharacter, id: number): number {
  return Math.floor((getAbilityScoreNumeric(char, id) - 10) / 2);
}

// ============================================================================
// CHARACTER SHEET FORMATTING
// ============================================================================

const ABILITY_FULL_NAMES: Record<number, string> = {
  1: "Strength",
  2: "Dexterity",
  3: "Constitution",
  4: "Intelligence",
  5: "Wisdom",
  6: "Charisma",
};

const SAVING_THROW_SUBTYPES: Record<number, string> = {
  1: "strength-saving-throws",
  2: "dexterity-saving-throws",
  3: "constitution-saving-throws",
  4: "intelligence-saving-throws",
  5: "wisdom-saving-throws",
  6: "charisma-saving-throws",
};

const SKILL_DEFINITIONS: Array<{ name: string; abilityId: number; subType: string }> = [
  { name: "Acrobatics", abilityId: 2, subType: "acrobatics" },
  { name: "Animal Handling", abilityId: 5, subType: "animal-handling" },
  { name: "Arcana", abilityId: 4, subType: "arcana" },
  { name: "Athletics", abilityId: 1, subType: "athletics" },
  { name: "Deception", abilityId: 6, subType: "deception" },
  { name: "History", abilityId: 4, subType: "history" },
  { name: "Insight", abilityId: 5, subType: "insight" },
  { name: "Intimidation", abilityId: 6, subType: "intimidation" },
  { name: "Investigation", abilityId: 4, subType: "investigation" },
  { name: "Medicine", abilityId: 5, subType: "medicine" },
  { name: "Nature", abilityId: 4, subType: "nature" },
  { name: "Perception", abilityId: 5, subType: "perception" },
  { name: "Performance", abilityId: 6, subType: "performance" },
  { name: "Persuasion", abilityId: 6, subType: "persuasion" },
  { name: "Religion", abilityId: 4, subType: "religion" },
  { name: "Sleight of Hand", abilityId: 2, subType: "sleight-of-hand" },
  { name: "Stealth", abilityId: 2, subType: "stealth" },
  { name: "Survival", abilityId: 5, subType: "survival" },
];

function hasModifierBySubType(
  modifiers: Record<string, DdbModifier[]>,
  subType: string,
  type: string
): boolean {
  for (const list of Object.values(modifiers)) {
    if (!Array.isArray(list)) continue;
    for (const mod of list) {
      if (mod.subType === subType && mod.type === type) return true;
    }
  }
  return false;
}

function formatSavingThrows(char: DdbCharacter): string {
  const profBonus = calculateProficiencyBonus(computeLevel(char));
  const saves = [];

  for (let id = 1; id <= 6; id++) {
    const mod = getAbilityModNumeric(char, id);
    const proficient = hasModifierBySubType(multiclassAwareModifiers(char), SAVING_THROW_SUBTYPES[id], "proficiency");
    const total = mod + (proficient ? profBonus : 0);
    const sign = total >= 0 ? "+" : "";
    const prof = proficient ? " *" : "";
    saves.push(`${ABILITY_NAMES[id - 1]}: ${sign}${total}${prof}`);
  }

  return saves.join(" | ");
}

function formatSkills(char: DdbCharacter): string {
  const profBonus = calculateProficiencyBonus(computeLevel(char));
  const modifiers = multiclassAwareModifiers(char);

  const lines = SKILL_DEFINITIONS.map((skill) => {
    const abilityMod = getAbilityModNumeric(char, skill.abilityId);
    const proficient = hasModifierBySubType(modifiers, skill.subType, "proficiency");
    const expertise = hasModifierBySubType(modifiers, skill.subType, "expertise");

    let total = abilityMod;
    let marker = "";
    if (expertise) {
      total += profBonus * 2;
      marker = " **";
    } else if (proficient) {
      total += profBonus;
      marker = " *";
    }

    const sign = total >= 0 ? "+" : "";
    return `  ${skill.name}: ${sign}${total}${marker}`;
  });

  return lines.join("\n");
}

// Proficiency subTypes that belong to other sections (saving throws, skills)
const EXCLUDED_PROFICIENCY_SUBTYPES = new Set([
  "strength-saving-throws", "dexterity-saving-throws", "constitution-saving-throws",
  "intelligence-saving-throws", "wisdom-saving-throws", "charisma-saving-throws",
  "acrobatics", "animal-handling", "arcana", "athletics", "deception", "history",
  "insight", "intimidation", "investigation", "medicine", "nature", "perception",
  "performance", "persuasion", "religion", "sleight-of-hand", "stealth", "survival",
]);

const ARMOR_SUBTYPES = new Set(["light-armor", "medium-armor", "heavy-armor", "shields"]);
const WEAPON_GROUPS = new Set(["simple-weapons", "martial-weapons"]);

// Known language subTypes (lowercase, hyphenated)
const LANGUAGE_SUBTYPES = new Set([
  "common", "dwarvish", "elvish", "giant", "gnomish", "goblin", "halfling", "orc",
  "abyssal", "celestial", "draconic", "deep-speech", "infernal", "primordial",
  "sylvan", "undercommon", "thieves-cant", "druidic", "aarakocra", "auran",
  "aquan", "ignan", "terran",
]);

function formatProficiencies(char: DdbCharacter): string {
  const armor: Set<string> = new Set();
  const weapons: Set<string> = new Set();
  const tools: Set<string> = new Set();
  const languages: Set<string> = new Set();

  for (const list of Object.values(multiclassAwareModifiers(char))) {
    if (!Array.isArray(list)) continue;
    for (const mod of list) {
      if (mod.type !== "proficiency") continue;
      if (EXCLUDED_PROFICIENCY_SUBTYPES.has(mod.subType)) continue;

      const displayName = mod.friendlySubtypeName || mod.subType.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());

      if (ARMOR_SUBTYPES.has(mod.subType)) {
        armor.add(displayName);
      } else if (WEAPON_GROUPS.has(mod.subType)) {
        weapons.add(displayName);
      } else if (LANGUAGE_SUBTYPES.has(mod.subType)) {
        languages.add(displayName);
      } else if (mod.subType.endsWith("-tools") || mod.subType.includes("tools") ||
                 mod.subType.includes("kit") || mod.subType.includes("supplies") ||
                 mod.subType.includes("instrument") || mod.subType.includes("set")) {
        tools.add(displayName);
      } else if (mod.friendlySubtypeName && /^[A-Z]/.test(mod.friendlySubtypeName) &&
                 !mod.subType.includes("weapon") && !mod.subType.includes("armor")) {
        // Individual weapon proficiencies (e.g., "battleaxes", "handaxes") go to weapons
        weapons.add(displayName);
      } else {
        weapons.add(displayName); // Default: treat unknown proficiencies as weapon-like
      }
    }
  }

  const lines: string[] = [];
  if (armor.size > 0) lines.push(`Armor: ${[...armor].sort().join(", ")}`);
  if (weapons.size > 0) lines.push(`Weapons: ${[...weapons].sort().join(", ")}`);
  if (tools.size > 0) lines.push(`Tools: ${[...tools].sort().join(", ")}`);
  if (languages.size > 0) lines.push(`Languages: ${[...languages].sort().join(", ")}`);

  if (lines.length === 0) return StringUtils.EMPTY;

  return `\n--- Proficiencies ---\n${lines.join("\n")}`;
}

function formatSpellcasting(char: DdbCharacter): string {
  const allSpells = collectSpells(char);

  const SPELLCASTING_ABILITY: Record<string, number> = {
    "Wizard": 4, "Artificer": 4,  // INT
    "Sorcerer": 6, "Warlock": 6, "Bard": 6, "Paladin": 6,  // CHA
    "Cleric": 5, "Druid": 5, "Ranger": 5,  // WIS
  };
  const SUBCLASS_CASTER_ABILITY: Record<string, number> = {
    "Eldritch Knight": 4, "Arcane Trickster": 4,
  };

  const profBonus = calculateProficiencyBonus(computeLevel(char));
  const casters: Array<{ name: string; abilityId: number }> = [];
  for (const cls of char.classes ?? []) {
    const name = cls.definition?.name;
    const abilityId =
      SPELLCASTING_ABILITY[name]
      ?? (cls.subclassDefinition?.name ? SUBCLASS_CASTER_ABILITY[cls.subclassDefinition.name] : undefined);
    if (abilityId) casters.push({ name, abilityId });
  }

  if (casters.length === 0) {
    if (allSpells.length === 0) return StringUtils.EMPTY;
    // Spells but no recognised spellcasting class (e.g. racial/feat spells): fall back to WIS
    casters.push({ name: "", abilityId: 5 });
  }

  const dcStrings = casters.map(({ name, abilityId }) => {
    const abilityMod = getAbilityModNumeric(char, abilityId);
    const spellSaveDC = 8 + profBonus + abilityMod;
    const spellAttack = profBonus + abilityMod;
    const attackSign = spellAttack >= 0 ? "+" : "";
    const abilityName = ABILITY_NAMES[abilityId - 1] ?? "";

    if (casters.length > 1) {
      return `${name}: DC ${spellSaveDC} (${attackSign}${spellAttack} attack)`;
    }
    return `Spellcasting Ability: ${abilityName} | Spell Save DC: ${spellSaveDC} | Spell Attack: ${attackSign}${spellAttack}`;
  });

  return dcStrings.join(" | ");
}

function formatLimitedUseResources(char: DdbCharacter): string {
  const resources: string[] = [];
  const actions = char.actions ?? {};

  for (const list of Object.values(actions)) {
    if (!Array.isArray(list)) continue;
    for (const action of list) {
      if (action.limitedUse) {
        const used = action.limitedUse.numberUsed;
        const max = action.limitedUse.maxUses;
        const remaining = max - used;
        const reset = action.limitedUse.resetTypeDescription || "unknown";
        resources.push(`  ${action.name}: ${remaining}/${max} (${reset})`);
      }
    }
  }

  return resources.length > 0 ? resources.join("\n") : "  None";
}

function formatFeatNames(char: DdbCharacter): string {
  if (!char.feats || char.feats.length === 0) return "None";
  return char.feats.map((f) => f.definition.name).join(", ");
}

function getActiveClassFeatures(char: DdbCharacter): Array<{ name: string; className: string; level: number }> {
  const seen = new Set<string>();
  const features: Array<{ name: string; className: string; level: number }> = [];

  for (const cls of char.classes) {
    const classFeatures = cls.classFeatures ?? [];
    for (const feature of classFeatures) {
      if (featureLevel(feature) <= cls.level && !seen.has(featureName(feature))) {
        seen.add(featureName(feature));
        features.push({
          name: featureName(feature),
          className: cls.definition.name,
          level: featureLevel(feature),
        });
      }
    }

    if (cls.subclassDefinition?.classFeatures) {
      for (const feature of cls.subclassDefinition.classFeatures) {
        if (featureLevel(feature) <= cls.level && !seen.has(featureName(feature))) {
          seen.add(featureName(feature));
          features.push({
            name: featureName(feature),
            className: `${cls.definition.name} (${cls.subclassDefinition.name})`,
            level: featureLevel(feature),
          });
        }
      }
    }
  }

  return features;
}

function formatClassFeatureNames(char: DdbCharacter): string {
  const features = getActiveClassFeatures(char);
  if (features.length === 0) return "None";
  return features.map((f) => f.name).join(", ");
}

function formatRacialTraitNames(char: DdbCharacter): string {
  const traits = char.race?.racialTraits ?? [];
  if (traits.length === 0) return "None";
  return traits.map((t) => t.definition.name).join(", ");
}

function formatSpeed(char: DdbCharacter): string {
  return `Speed: ${calculateWalkingSpeed(char)} ft`;
}

function formatSpellSlots(char: DdbCharacter): string {
  const { spellSlots, pactMagic } = computeSpellSlots(char);
  const render = (slot: { used: number; available: number }) => {
    const used = Math.min(slot.used, slot.available);
    return `${"\u25CF".repeat(slot.available - used)}${"\u25CB".repeat(used)} (${slot.used}/${slot.available} used)`;
  };

  const lines = spellSlots.map((slot) => `Level ${slot.level}: ${render(slot)}`);
  if (pactMagic) {
    lines.push(`Pact Magic (Level ${pactMagic.level}): ${render(pactMagic)}`);
  }

  if (lines.length === 0) return StringUtils.EMPTY;
  return `\n--- Spell Slots ---\n${lines.join("\n")}`;
}

function formatHitDice(char: DdbCharacter): string {
  const hitDiceByClass: string[] = [];

  // Hit die type mapping
  const HIT_DIE_MAP: Record<string, string> = {
    "Barbarian": "d12",
    "Fighter": "d10",
    "Paladin": "d10",
    "Ranger": "d10",
    "Bard": "d8",
    "Cleric": "d8",
    "Druid": "d8",
    "Monk": "d8",
    "Rogue": "d8",
    "Warlock": "d8",
    "Artificer": "d8",
    "Sorcerer": "d6",
    "Wizard": "d6",
  };

  const hitDiceUsed = char.hitDiceUsed ?? 0;

  for (const cls of char.classes) {
    const hitDie = HIT_DIE_MAP[cls.definition.name] ?? "d8";
    const total = cls.level;
    hitDiceByClass.push(`${cls.definition.name}: ${total}${hitDie}`);
  }

  if (hitDiceByClass.length === 0) return StringUtils.EMPTY;

  return `\n--- Hit Dice ---\n${hitDiceByClass.join("\n")}${hitDiceUsed > 0 ? ` (${hitDiceUsed} used)` : ""}`;
}

function formatTraits(char: DdbCharacter): string {
  const traits = char.traits;
  const lines: string[] = [];

  if (traits.personalityTraits) lines.push(`Personality: ${traits.personalityTraits}`);
  if (traits.ideals) lines.push(`Ideals: ${traits.ideals}`);
  if (traits.bonds) lines.push(`Bonds: ${traits.bonds}`);
  if (traits.flaws) lines.push(`Flaws: ${traits.flaws}`);

  if (lines.length === 0) return StringUtils.EMPTY;

  return `\n--- Traits ---\n${lines.join("\n")}`;
}

function formatNotes(char: DdbCharacter): string {
  const notes = char.notes;
  const lines: string[] = [];

  if (notes.backstory) lines.push(`Backstory: ${notes.backstory}`);
  if (notes.personalPossessions) lines.push(`Personal Possessions: ${notes.personalPossessions}`);
  if (notes.otherNotes) lines.push(`Other Notes: ${notes.otherNotes}`);
  if (notes.allies) lines.push(`Allies: ${notes.allies}`);
  if (notes.organizations) lines.push(`Organizations: ${notes.organizations}`);

  if (lines.length === 0) return StringUtils.EMPTY;

  return `\n--- Notes ---\n${lines.join("\n")}`;
}

/** Parents (feats/boons from campaign quick-builds) whose choices are optional and huge: threads, renown, boons. */
const CAMPAIGN_ONLY_PARENT_PATTERN = /hero'?s journey|dark bargain|\bthreads?\b|runestones?|renown|\bboons?\b|supernatural gift|dark gift/i;

/** Name of the feat / class feature / racial trait / background a choice belongs to, via componentId. */
function choiceParentName(char: DdbCharacter, category: string, componentId: number): string | undefined {
  const c: any = char;
  let name: string | undefined;
  switch (category) {
    case "feat":
      name = (c.feats ?? []).find((f: any) => (f.definition?.id ?? f.id) === componentId)?.definition?.name;
      break;
    case "class":
      for (const cls of c.classes ?? []) {
        const all = [...(cls.classFeatures ?? []), ...(cls.subclassDefinition?.classFeatures ?? [])];
        const hit = all.find((f: any) => (f.definition?.id ?? f.id) === componentId);
        if (hit) { name = hit.definition?.name ?? hit.name; break; }
      }
      break;
    case "race":
      name = (c.race?.racialTraits ?? []).find((t: any) => (t.definition?.id ?? t.id) === componentId)?.definition?.name;
      break;
    case "background":
      name = c.background?.definition?.name;
      break;
  }
  return name ?? c.choices?.definitionKeyNameMap?.[`${category}:${componentId}`];
}

/** Human label for a choice: "<parent> › <own label>", e.g. "Elf › Ability Score Increases". */
function describeChoiceLabel(char: DdbCharacter, category: string, choice: any): string {
  const parent = choiceParentName(char, category, choice.componentId);
  const own = typeof choice.label === "string" && choice.label.trim() ? choice.label.trim() : undefined;
  if (parent && own && own !== parent) return `${parent} \u203a ${own}`;
  return parent ?? own ?? "unlabelled";
}

/** True for optional campaign-only feat choices (Character Threads, Faction Renown, boons, ...). */
function isCampaignOnlyChoice(char: DdbCharacter, category: string, choice: any): boolean {
  if (category !== "feat") return false;
  const parent = choiceParentName(char, category, choice.componentId);
  return parent !== undefined && CAMPAIGN_ONLY_PARENT_PATTERN.test(parent);
}

function optionalCampaignLine(names: Iterable<string>): string {
  return `Optional campaign choices (safe to ignore): ${[...new Set(names)].join(", ")}`;
}

/**
 * Compact "Builder ids" section: every id the builder write tools (set_species, set_background,
 * set_class_level, set_*_choice, set_subclass) need, so no brute-forcing is required.
 */
function formatBuilderIds(char: DdbCharacter): string {
  const lines: string[] = [];
  const race: any = char.race;
  if (race) {
    const raceId = race.entityRaceId ?? race.raceId;
    const typeId = race.entityRaceTypeId ?? race.entityTypeId;
    if (raceId != null) lines.push(`Race: entityRaceId ${raceId}, entityRaceTypeId ${typeId ?? "?"} (set_species)`);
  }
  const bgId = (char.background?.definition as any)?.id ?? (char.background as any)?.definitionId;
  if (bgId != null) lines.push(`Background: backgroundId ${bgId} (set_background)`);

  for (const cls of char.classes ?? []) {
    const sub = cls.subclassDefinition?.name
      ? `, subclass ${cls.subclassDefinition.name}${cls.subclassDefinition.id != null ? ` (id ${cls.subclassDefinition.id})` : ""}`
      : "";
    lines.push(
      `Class: ${cls.definition.name} level ${cls.level}: classId ${cls.definition.id}, classMappingId ${cls.id} (set_class_level / set_class_feature_choice)${sub}`
    );
  }

  const choices: any = (char as any).choices ?? {};
  const defMap = new Map<string, ChoiceOption[]>();
  for (const cd of choices.choiceDefinitions ?? []) {
    if (cd.options?.length) defMap.set(cd.id, cd.options);
  }
  const tools: Record<string, string> = {
    race: "set_race_trait_choice",
    class: "set_class_feature_choice",
    background: "set_background_choice",
    feat: "set_feat_choice",
  };
  const choiceLines: string[] = [];
  const campaignNames: string[] = [];
  for (const category of ["race", "class", "background", "feat"]) {
    const group = choices[category];
    if (!Array.isArray(group)) continue;
    for (const c of group) {
      if (c.optionValue) continue;
      if (isCampaignOnlyChoice(char, category, c)) {
        campaignNames.push(choiceParentName(char, category, c.componentId)!);
        continue;
      }
      const inline: ChoiceOption[] = (c.options ?? []).filter((o: any) => o && o.id != null);
      const byId = new Map<number, ChoiceOption>([...(defMap.get(`${c.componentTypeId}-${c.type}`) ?? []), ...inline].map((o) => [o.id, o]));
      const options: ChoiceOption[] = c.optionIds?.length > 0
        ? c.optionIds.map((id: number) => byId.get(id) ?? { id, label: `option ${id}` })
        : [...byId.values()];
      let target: string;
      switch (category) {
        case "race":
          target = `racialTraitId ${c.componentId}`;
          break;
        case "feat":
          target = `featId ${c.componentId}`;
          break;
        case "class": {
          const owner = findClassOwningFeature(char, c.componentId);
          target = `classFeatureId ${c.componentId}, classId ${owner?.definition.id ?? "?"}, classMappingId ${owner?.id ?? "?"}`;
          if (c.parentChoiceId != null) target += `, parentChoiceId ${c.parentChoiceId}`;
          break;
        }
        default:
          target = "";
      }
      const isSubclass = category === "class" && c.type === 7;
      const opts = isSubclass
        ? "subclass: pick with set_subclass (ids from search_subclasses)"
        : options.length > 0
          ? `options: ${describeOptions(options, 30)}`
          : "options: none listed";
      choiceLines.push(
        `  - ${tools[category]}: ${target ? target + ", " : ""}type ${c.type}, choiceKey "${c.id}" (${describeChoiceLabel(char, category, c)}); ${opts}`
      );
    }
  }
  if (choiceLines.length > 0) lines.push(`Pending choices (choiceValue = option id):`, ...choiceLines);
  if (campaignNames.length > 0) lines.push(optionalCampaignLine(campaignNames));

  if (lines.length === 0) return "";
  return [StringUtils.EMPTY, `--- Builder ids ---`, ...lines].join("\n");
}

/** The character class whose feature list contains the given class feature id (first class otherwise). */
function findClassOwningFeature(char: DdbCharacter, featureId: number): DdbCharacter["classes"][number] | undefined {
  const owner = (char.classes ?? []).find((cls) =>
    (cls.classFeatures ?? []).some((f: any) => (f.definition?.id ?? f.id) === featureId)
  );
  return owner ?? char.classes?.[0];
}

function formatCharacterSheet(char: DdbCharacter): string {
  const sections = [
    `=== ${char.name} ===`,
    formatRaceLine(char),
    `Class: ${formatClasses(char)}`,
    `Level: ${computeLevel(char)} (Proficiency Bonus: +${calculateProficiencyBonus(computeLevel(char))})`,
    `Background: ${char.background?.definition?.name ?? "None"}`,
    `HP: ${formatHp(char)}`,
    `AC: ${calculateAc(char)}`,
    formatSpeed(char),
    StringUtils.EMPTY,
    `--- Ability Scores ---`,
    formatAbilityScores(char),
    StringUtils.EMPTY,
    `--- Saving Throws (* = proficient) ---`,
    formatSavingThrows(char),
    StringUtils.EMPTY,
    `--- Skills (* = proficient, ** = expertise) ---`,
    formatSkills(char),
  ];

  // Add proficiencies display (after skills, before spellcasting)
  const proficiencies = formatProficiencies(char);
  if (proficiencies) sections.push(proficiencies.trim());

  const spellcasting = formatSpellcasting(char);
  if (spellcasting) {
    sections.push(StringUtils.EMPTY, `--- Spellcasting ---`, spellcasting);
    const spells = formatSpells(char);
    if (spells) sections.push(spells.trim());

    // Add spell slots display
    const spellSlots = formatSpellSlots(char);
    if (spellSlots) sections.push(spellSlots.trim());
  }

  // Add hit dice display
  const hitDice = formatHitDice(char);
  if (hitDice) sections.push(hitDice.trim());

  sections.push(
    StringUtils.EMPTY,
    `--- Limited-Use Resources ---`,
    formatLimitedUseResources(char),
    StringUtils.EMPTY,
    `--- Feats ---`,
    formatFeatNames(char),
    StringUtils.EMPTY,
    `--- Class Features ---`,
    formatClassFeatureNames(char),
    StringUtils.EMPTY,
    `--- Racial Traits ---`,
    formatRacialTraitNames(char)
  );

  const builderIds = formatBuilderIds(char);
  if (builderIds) sections.push(builderIds);

  const status = formatStatus(char);
  if (status) sections.push(status);

  const inventory = formatFullInventory(char);
  if (inventory) sections.push(inventory);

  const appearance = formatAppearance(char);
  if (appearance) sections.push(appearance);

  // Add traits display
  const traits = formatTraits(char);
  if (traits) sections.push(traits.trim());

  // Add notes display
  const notes = formatNotes(char);
  if (notes) sections.push(notes.trim());

  if (char.campaign) {
    sections.push(StringUtils.EMPTY, `Campaign: ${char.campaign.name}`);
  }

  return sections.join("\n");
}

// ============================================================================
// DEFINITION LOOKUP
// ============================================================================

interface DefinitionResult {
  type: string;
  name: string;
  source: string;
  text: string;
}

function formatSpellDefinition(spell: DdbSpell): string {
  const d = spell.definition;
  const ACTIVATION_TYPES: Record<number, string> = {
    1: "Action",
    3: "Bonus Action",
    6: "Reaction",
  };
  const components = (d.components ?? [])
    .map((c) => ({ 1: "V", 2: "S", 3: "M" })[c])
    .filter(Boolean)
    .join(", ");
  const materialNote = d.componentsDescription
    ? ` (${d.componentsDescription})`
    : "";

  const levelLabel = d.level === 0 ? "Cantrip" : `Level ${d.level}`;
  const castingTime = d.activation
    ? `${d.activation.activationTime} ${ACTIVATION_TYPES[d.activation.activationType] ?? "Action"}`
    : "1 Action";

  let range = "Self";
  if (d.range) {
    if (d.range.rangeValue && d.range.origin !== "Self") {
      range = `${d.range.rangeValue} ft`;
    } else {
      range = d.range.origin;
    }
    if (d.range.aoeType && d.range.aoeValue) {
      range += ` (${d.range.aoeValue}-ft ${d.range.aoeType})`;
    }
  }

  let duration = "Instantaneous";
  if (d.duration) {
    const interval = d.duration.durationInterval;
    const unit = d.duration.durationUnit;
    const isConcentration = d.duration.durationType === "Concentration";
    if (interval && unit) {
      duration = `${isConcentration ? "Concentration, up to " : ""}${interval} ${unit}${interval > 1 ? "s" : ""}`;
    } else if (isConcentration) {
      duration = "Concentration";
    }
  }

  const lines = [
    `${d.name} (${levelLabel} ${d.school})`,
    `Casting Time: ${castingTime}`,
    `Range: ${range}`,
    `Components: ${components || "None"}${materialNote}`,
    `Duration: ${duration}`,
  ];
  if (d.ritual) lines.push("Ritual: Yes");
  lines.push(StringUtils.EMPTY, stripHtml(d.description));
  return lines.join("\n");
}

function formatFeatDefinition(feat: DdbFeat): string {
  const d = feat.definition;
  const lines = [d.name];
  if (d.prerequisite) lines.push(`Prerequisite: ${d.prerequisite}`);
  lines.push(StringUtils.EMPTY, stripHtml(d.description));
  return lines.join("\n");
}

function formatClassFeatureDefinition(feature: DdbClassFeature, className: string): string {
  const lines = [
    `${featureName(feature)} (${className}, Level ${featureLevel(feature)})`,
    StringUtils.EMPTY,
    stripHtml(featureDescription(feature)),
  ];
  return lines.join("\n");
}

function formatRacialTraitDefinition(trait: DdbRacialTrait, raceName: string): string {
  const d = trait.definition;
  return `${d.name} (${raceName})\n\n${stripHtml(d.description)}`;
}

function formatItemDefinition(item: DdbInventoryItem): string {
  const d = item.definition;
  const lines = [
    `${d.name} (${d.type}, ${d.rarity})`,
    `Weight: ${d.weight} lb`,
  ];
  lines.push(StringUtils.EMPTY, stripHtml(d.description));
  return lines.join("\n");
}

function searchDefinitions(char: DdbCharacter, query: string): DefinitionResult[] {
  const results: DefinitionResult[] = [];
  const q = query.toLowerCase();

  // Search spells
  const allSpells = collectSpells(char);
  for (const spell of allSpells) {
    if (spell.definition.name.toLowerCase().includes(q)) {
      results.push({
        type: "Spell",
        name: spell.definition.name,
        source: `Level ${spell.definition.level} ${spell.definition.school}`,
        text: formatSpellDefinition(spell),
      });
    }
  }

  // Search feats
  for (const feat of char.feats ?? []) {
    if (feat.definition.name.toLowerCase().includes(q)) {
      results.push({
        type: "Feat",
        name: feat.definition.name,
        source: "Feat",
        text: formatFeatDefinition(feat),
      });
    }
  }

  // Search active class features (respecting level filter)
  const seen = new Set<string>();
  for (const cls of char.classes) {
    for (const feature of cls.classFeatures ?? []) {
      if (
        featureLevel(feature) <= cls.level &&
        featureName(feature).toLowerCase().includes(q) &&
        !seen.has(featureName(feature))
      ) {
        seen.add(featureName(feature));
        results.push({
          type: "Class Feature",
          name: featureName(feature),
          source: `${cls.definition.name} (Level ${featureLevel(feature)})`,
          text: formatClassFeatureDefinition(feature, cls.definition.name),
        });
      }
    }

    if (cls.subclassDefinition?.classFeatures) {
      for (const feature of cls.subclassDefinition.classFeatures) {
        if (
          featureLevel(feature) <= cls.level &&
          featureName(feature).toLowerCase().includes(q) &&
          !seen.has(featureName(feature))
        ) {
          seen.add(featureName(feature));
          results.push({
            type: "Subclass Feature",
            name: featureName(feature),
            source: `${cls.definition.name} / ${cls.subclassDefinition.name} (Level ${featureLevel(feature)})`,
            text: formatClassFeatureDefinition(feature, `${cls.definition.name} (${cls.subclassDefinition.name})`),
          });
        }
      }
    }
  }

  // Search racial traits
  for (const trait of char.race?.racialTraits ?? []) {
    if (trait.definition.name.toLowerCase().includes(q)) {
      results.push({
        type: "Racial Trait",
        name: trait.definition.name,
        source: char.race?.fullName ?? "No race",
        text: formatRacialTraitDefinition(trait, char.race?.fullName ?? "No race"),
      });
    }
  }

  // Search background feature
  const bgDef = char.background?.definition;
  if (bgDef?.featureName && bgDef.featureName.toLowerCase().includes(q)) {
    results.push({
      type: "Background Feature",
      name: bgDef.featureName,
      source: bgDef.name,
      text: `${bgDef.featureName} (${bgDef.name})\n\n${stripHtml(bgDef.featureDescription)}`,
    });
  }

  // Search equipped items
  for (const item of char.inventory.filter((i) => i.equipped)) {
    if (item.definition.name.toLowerCase().includes(q)) {
      results.push({
        type: "Item",
        name: item.definition.name,
        source: `${item.definition.type}, ${item.definition.rarity}`,
        text: formatItemDefinition(item),
      });
    }
  }

  return results;
}

// ============================================================================
// FULL CHARACTER SHEET (WITH ALL DEFINITIONS)
// ============================================================================

function formatCharacterFull(char: DdbCharacter): string {
  const sheet = formatCharacterSheet(char);
  const definitionSections: string[] = [];

  // Spells
  const preparedSpells = getUsableSpells(char);
  if (preparedSpells.length > 0) {
    const spellDefs = preparedSpells
      .sort((a, b) => a.definition.level - b.definition.level || a.definition.name.localeCompare(b.definition.name))
      .map((s) => formatSpellDefinition(s));
    definitionSections.push(`\n=== Spell Definitions ===\n\n${spellDefs.join("\n\n---\n\n")}`);
  }

  // Feats
  if (char.feats && char.feats.length > 0) {
    const featDefs = char.feats.map((f) => formatFeatDefinition(f));
    definitionSections.push(`\n=== Feat Definitions ===\n\n${featDefs.join("\n\n---\n\n")}`);
  }

  // Active class features
  const activeFeatures = getActiveClassFeatures(char);
  if (activeFeatures.length > 0) {
    const featureDefs: string[] = [];
    const seen = new Set<string>();

    for (const cls of char.classes) {
      for (const feature of cls.classFeatures ?? []) {
        if (featureLevel(feature) <= cls.level && !seen.has(featureName(feature))) {
          seen.add(featureName(feature));
          featureDefs.push(formatClassFeatureDefinition(feature, cls.definition.name));
        }
      }

      if (cls.subclassDefinition?.classFeatures) {
        for (const feature of cls.subclassDefinition.classFeatures) {
          if (featureLevel(feature) <= cls.level && !seen.has(featureName(feature))) {
            seen.add(featureName(feature));
            featureDefs.push(
              formatClassFeatureDefinition(feature, `${cls.definition.name} (${cls.subclassDefinition.name})`)
            );
          }
        }
      }
    }

    if (featureDefs.length > 0) {
      definitionSections.push(`\n=== Class Feature Definitions ===\n\n${featureDefs.join("\n\n---\n\n")}`);
    }
  }

  // Racial traits
  const traits = char.race?.racialTraits ?? [];
  if (traits.length > 0) {
    const traitDefs = traits.map((t) => formatRacialTraitDefinition(t, char.race?.fullName ?? "No race"));
    definitionSections.push(`\n=== Racial Trait Definitions ===\n\n${traitDefs.join("\n\n---\n\n")}`);
  }

  // Background feature
  const bgDef = char.background?.definition;
  if (bgDef?.featureName) {
    definitionSections.push(
      `\n=== Background Feature ===\n\n${bgDef.featureName} (${bgDef.name})\n\n${stripHtml(bgDef.featureDescription)}`
    );
  }

  // Equipped items with descriptions
  const equippedItems = char.inventory.filter((i) => i.equipped);
  if (equippedItems.length > 0) {
    const itemDefs = equippedItems.map((i) => formatItemDefinition(i));
    definitionSections.push(`\n=== Equipped Item Definitions ===\n\n${itemDefs.join("\n\n---\n\n")}`);
  }

  return sheet + "\n" + definitionSections.join("\n");
}

// ============================================================================
// BASIC CHARACTER FORMAT (original)
// ============================================================================

function formatCharacter(char: DdbCharacter): string {
  const sections = [
    `Name: ${char.name}`,
    formatRaceLine(char),
    `Class: ${formatClasses(char)}`,
    `Level: ${computeLevel(char)}`,
    `HP: ${formatHp(char)}`,
    `AC: ${calculateAc(char)}`,
    `\nAbility Scores:\n${formatAbilityScores(char)}`,
  ];

  if (char.campaign) {
    sections.push(`\nCampaign: ${char.campaign.name}`);
  }

  const spells = formatSpells(char);
  if (spells) sections.push(spells);

  const inventory = formatInventory(char);
  if (inventory) sections.push(inventory);

  return sections.join("\n");
}

export async function getCharacter(
  client: DdbClient,
  params: GetCharacterParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const idOrError = await resolveCharacterId(client, params);
  if (typeof idOrError === "string") {
    return { content: [{ type: "text", text: idOrError }] };
  }

  const character = await withSubclassSpells(
    client,
    await client.get<DdbCharacter>(
      ENDPOINTS.character.get(idOrError),
      `character:${idOrError}`,
      60_000
    )
  );

  const detail = params.detail ?? "sheet";
  let text: string;
  switch (detail) {
    case "summary":
      text = formatCharacter(character);
      break;
    case "full":
      text = formatCharacterFull(character);
      break;
    case "sheet":
    default:
      text = formatCharacterSheet(character);
      break;
  }

  return { content: [{ type: "text", text }] };
}

export async function listCharacters(
  client: DdbClient
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const roster = await getCharacterRoster(client);

  if (roster.length === 0) {
    return { content: [{ type: "text", text: "No characters found." }] };
  }

  const lines = await Promise.all(roster.map((entry) => formatRosterLine(client, entry)));

  return {
    content: [{ type: "text", text: `Characters:\n${lines.join("\n")}` }],
  };
}

/**
 * One list line. The user's own characters come with a summary; others need their sheet,
 * which can be off limits (another player's private character, HTTP 403): such a character
 * keeps its line without details instead of failing the whole list.
 * (elsoybean bbbf6e2 and AlbanT d3e58f4: fault-tolerant listing.)
 */
export async function formatRosterLine(client: DdbClient, entry: RosterEntry): Promise<string> {
  const campaign = entry.campaignName ?? "No campaign";
  let summary = entry.summary;
  if (!summary) {
    let details: DdbCharacter;
    try {
      details = await client.get<DdbCharacter>(
        ENDPOINTS.character.get(entry.id),
        `character:${entry.id}`,
        60_000
      );
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return `ID: ${entry.id} | ${entry.name} - details not accessible (HTTP ${error.statusCode}) - ${campaign}`;
    }
    summary = {
      level: computeLevel(details),
      race: details.race?.fullName ?? "No race",
      classes: formatClasses(details) || "No class",
    };
  }
  return `ID: ${entry.id} | ${entry.name} - ${summary.race} ${summary.classes} (Level ${summary.level}) - ${campaign}`;
}

// ============================================================================
// DEFINITION LOOKUP TOOL
// ============================================================================

export async function getDefinition(
  client: DdbClient,
  params: GetDefinitionParams
): Promise<ToolResult> {
  const idOrError = await resolveCharacterId(client, params);
  if (typeof idOrError === "string") {
    return { content: [{ type: "text", text: idOrError }] };
  }

  const character = await withSubclassSpells(
    client,
    await client.get<DdbCharacter>(
      ENDPOINTS.character.get(idOrError),
      `character:${idOrError}`,
      60_000
    )
  );

  const results = searchDefinitions(character, params.name);

  if (results.length === 0) {
    return {
      content: [
        {
          type: "text",
          text: `No definition found matching "${params.name}" on ${character.name}.`,
        },
      ],
    };
  }

  const formatted = results.map((r) => `[${r.type}] ${r.text}`).join("\n\n===\n\n");
  return { content: [{ type: "text", text: formatted }] };
}


class StringUtils {
  static readonly EMPTY = "";
}

// ============================================================================
// WRITE OPERATIONS
// ============================================================================

interface UpdateHpParams {
  characterId: number;
  hpChange: number;
  tempHp?: number;
}

let freshReadCounter = 0;

/**
 * Reads a character for a read-modify-write tool. The normal 60s cache is bypassed
 * (unique throw-away key, 1 ms TTL) so new values are never computed from data that was
 * changed elsewhere (web app, other player) since it was cached. The write that follows
 * invalidates the shared `character:<id>` entry, so later reads are fresh too.
 */
export async function getFreshCharacter(client: DdbClient, characterId: number): Promise<DdbCharacter> {
  return client.get<DdbCharacter>(
    ENDPOINTS.character.get(characterId),
    `character-fresh:${characterId}:${Date.now()}:${freshReadCounter++}`,
    1
  );
}

export async function updateHp(
  client: DdbClient,
  params: UpdateHpParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const character = await getFreshCharacter(client, params.characterId);

  const maxHp = calculateMaxHp(character);
  const currentBefore = maxHp - character.removedHitPoints;

  // Temporary HP soak damage first (PHB "Temporary Hit Points"); healing never touches
  // them. A tempHp given in the same call is set before the damage is applied.
  const tempBefore = params.tempHp ?? character.temporaryHitPoints ?? 0;
  const damage = params.hpChange < 0 ? -params.hpChange : 0;
  const absorbed = Math.min(tempBefore, damage);
  const newTemp = tempBefore - absorbed;
  const hpDelta = params.hpChange < 0 ? -(damage - absorbed) : params.hpChange;

  const newRemovedHp = Math.max(0, Math.min(maxHp, character.removedHitPoints - hpDelta));

  // DDB rejects the request (400 "Missing required field: temporaryHitPoints") when the
  // field is omitted, so always send it.
  const putBody = {
    characterId: params.characterId,
    removedHitPoints: newRemovedHp,
    temporaryHitPoints: newTemp,
  };

  await client.put(
    ENDPOINTS.character.updateHp(),
    putBody,
    [`character:${params.characterId}`]
  );

  const newCurrent = maxHp - newRemovedHp;
  const changed = Math.abs(newCurrent - currentBefore);
  let text: string;
  if (params.hpChange > 0) {
    text = `Healed ${character.name} for ${changed} HP.`;
  } else if (params.hpChange < 0) {
    text = `${character.name} took ${damage} damage`
      + (absorbed > 0 ? ` (${absorbed} absorbed by temp HP, ${changed} from HP).` : ` (${changed} from HP).`);
  } else {
    text = `HP of ${character.name} unchanged.`;
  }
  text += ` Current HP: ${newCurrent}/${maxHp}`;
  if (newTemp > 0 || params.tempHp !== undefined) {
    text += ` (${newTemp} temp HP)`;
  }

  return {
    content: [
      {
        type: "text",
        text,
      },
    ],
  };
}

interface SetInspirationParams {
  characterId: number;
  inspiration: boolean;
}

export async function setInspiration(
  client: DdbClient,
  params: SetInspirationParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setInspiration(),
    { characterId: params.characterId, inspiration: params.inspiration },
    [`character:${params.characterId}`]
  );
  const state = params.inspiration ? "granted" : "removed";
  return { content: [{ type: "text", text: `Inspiration ${state} for character ${params.characterId}.` }] };
}

interface AddConditionParams {
  characterId: number;
  conditionId: number;
  level?: number | null;
}

/**
 * D&D Beyond condition ids. Alphabetical order, Exhaustion is 4.
 *
 * Two different tables circulate in the forks of this project: the original repo (AlexWorland/dndbeyond-mcp)
 * table (dfc4aa0: 4 = Frightened ... 15 = Exhaustion, copied unchanged by the elsoybean,
 * AlbanT, jbeker and skorokithakis forks) and grahamethompson's corrected table (0b9b9cb:
 * 4 = Exhaustion ... 15 = Unconscious). This code uses the second one: it matches the
 * alphabetical order of the ids in DDB's /api/config/json condition list (his test fixture
 * has Exhaustion as definition id 4) and his docs list it as part of the verified
 * contract. It has NOT been checked against the live API by this fork's maintainers.
 * See docs/CONDITIONS.md.
 */
export const CONDITION_NAMES: Record<number, string> = {
  1: "Blinded", 2: "Charmed", 3: "Deafened", 4: "Exhaustion",
  5: "Frightened", 6: "Grappled", 7: "Incapacitated", 8: "Invisible",
  9: "Paralyzed", 10: "Petrified", 11: "Poisoned", 12: "Prone",
  13: "Restrained", 14: "Stunned", 15: "Unconscious",
};

/** The only condition that takes a level (1-6). */
export const EXHAUSTION_CONDITION_ID = 4;

/** "1=Blinded, 2=Charmed, ..." for tool descriptions, derived from CONDITION_NAMES. */
export function describeConditionIds(): string {
  return Object.entries(CONDITION_NAMES)
    .map(([id, name]) => `${id}=${name}`)
    .join(", ");
}

export async function addCondition(
  client: DdbClient,
  params: AddConditionParams
): Promise<ToolResult> {
  const character = await getFreshCharacter(client, params.characterId);
  const maxHp = calculateMaxHp(character);

  await client.put(
    ENDPOINTS.character.condition(),
    {
      characterId: params.characterId,
      id: params.conditionId,
      level: params.level ?? null,
      totalHp: maxHp,
    },
    [`character:${params.characterId}`]
  );

  const name = CONDITION_NAMES[params.conditionId] ?? `Condition ${params.conditionId}`;
  const levelText = params.level ? ` (level ${params.level})` : "";
  return { content: [{ type: "text", text: `Added ${name}${levelText} to character ${params.characterId}.` }] };
}

interface RemoveConditionParams {
  characterId: number;
  conditionId: number;
}

export async function removeCondition(
  client: DdbClient,
  params: RemoveConditionParams
): Promise<ToolResult> {
  await client.delete(
    ENDPOINTS.character.condition(),
    { characterId: params.characterId, id: params.conditionId },
    [`character:${params.characterId}`]
  );

  const name = CONDITION_NAMES[params.conditionId] ?? `Condition ${params.conditionId}`;
  return { content: [{ type: "text", text: `Removed ${name} from character ${params.characterId}.` }] };
}

/** Message returned when a gameplay write endpoint answers 404. */
function endpointUnavailable(what: string, characterId: number): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: `D&D Beyond returned 404 for the current ${what} endpoint. The API contract may have changed again; no update was applied to character ${characterId}.`,
      },
    ],
  };
}

interface UpdateSpellSlotsParams {
  characterId: number;
  level: number;
  used: number;
}

export async function updateSpellSlots(
  client: DdbClient,
  params: UpdateSpellSlotsParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (params.level < 1 || params.level > 9) {
    return {
      content: [
        {
          type: "text",
          text: "Spell slot level must be between 1 and 9.",
        },
      ],
    };
  }

  if (params.used < 0) {
    return {
      content: [
        {
          type: "text",
          text: "Used spell slots cannot be negative.",
        },
      ],
    };
  }

  try {
    const character = await getFreshCharacter(client, params.characterId);
    const slot = computeSpellSlots(character).spellSlots.find((s) => s.level === params.level);
    if (!slot) {
      return {
        content: [{ type: "text", text: `${character.name} has no level ${params.level} spell slots.` }],
      };
    }
    if (params.used > slot.available) {
      return {
        content: [
          { type: "text", text: `${character.name} only has ${slot.available} level ${params.level} spell slots.` },
        ],
      };
    }

    await client.put(
      ENDPOINTS.character.updateSpellSlots(),
      { characterId: params.characterId, [`level${params.level}`]: params.used },
      [`character:${params.characterId}`]
    );

    return {
      content: [
        {
          type: "text",
          text: `Updated level ${params.level} spell slots to ${params.used}/${slot.available} used.`,
        },
      ],
    };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return endpointUnavailable("spell-slot", params.characterId);
    }
    throw error;
  }
}

interface UpdateDeathSavesParams {
  characterId: number;
  type: "success" | "failure";
  count: number;
}

export async function updateDeathSaves(
  client: DdbClient,
  params: UpdateDeathSavesParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (!["success", "failure"].includes(params.type)) {
    return {
      content: [
        {
          type: "text",
          text: "Death save type must be 'success' or 'failure'.",
        },
      ],
    };
  }

  if (params.count < 0 || params.count > 3) {
    return {
      content: [
        {
          type: "text",
          text: "Death save count must be between 0 and 3.",
        },
      ],
    };
  }

  try {
    const character = await getFreshCharacter(client, params.characterId);

    // DDB requires both counts; keep the one that isn't being changed.
    const body = {
      characterId: params.characterId,
      successCount: params.type === "success" ? params.count : (character.deathSaves?.successCount ?? 0),
      failCount: params.type === "failure" ? params.count : (character.deathSaves?.failCount ?? 0),
    };

    await client.put(ENDPOINTS.character.updateDeathSaves(), body, [`character:${params.characterId}`]);

    return {
      content: [
        {
          type: "text",
          text: `Updated death saves: ${body.successCount} success${body.successCount === 1 ? StringUtils.EMPTY : "es"}, ${body.failCount} failure${body.failCount === 1 ? StringUtils.EMPTY : "s"}.`,
        },
      ],
    };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return endpointUnavailable("death-save", params.characterId);
    }
    throw error;
  }
}

interface UpdateCurrencyParams {
  characterId: number;
  currency: "cp" | "sp" | "ep" | "gp" | "pp";
  amount?: number;
  delta?: number;
}

export async function updateCurrency(
  client: DdbClient,
  params: UpdateCurrencyParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  const validCurrencies = ["cp", "sp", "ep", "gp", "pp"];
  if (!validCurrencies.includes(params.currency)) {
    return {
      content: [
        {
          type: "text",
          text: "Currency must be one of: cp, sp, ep, gp, pp.",
        },
      ],
    };
  }

  if (params.amount === undefined && params.delta === undefined) {
    return {
      content: [{ type: "text", text: "Either amount or delta must be provided." }],
    };
  }

  let finalAmount: number;
  let description: string;

  if (params.delta !== undefined) {
    // Delta mode: fetch current currency and add/subtract
    const character = await getFreshCharacter(client, params.characterId);
    const current = character.currencies?.[params.currency] ?? 0;
    if (current + params.delta < 0) {
      return {
        content: [{
          type: "text",
          text: `Cannot spend ${Math.abs(params.delta)} ${params.currency.toUpperCase()}: character only has ${current} ${params.currency.toUpperCase()}. Nothing changed.`,
        }],
      };
    }
    finalAmount = current + params.delta;

    if (params.delta > 0) {
      description = `Added ${params.delta} ${params.currency.toUpperCase()} (${current} → ${finalAmount})`;
    } else {
      description = `Spent ${Math.abs(params.delta)} ${params.currency.toUpperCase()} (${current} → ${finalAmount})`;
    }
  } else {
    if (params.amount! < 0) {
      return { content: [{ type: "text", text: "Amount cannot be negative." }] };
    }
    finalAmount = params.amount!;
    description = `Set ${params.currency.toUpperCase()} to ${finalAmount}`;
  }

  try {
    await client.put(
      ENDPOINTS.character.inventory.setCurrency(params.currency),
      { characterId: params.characterId, amount: finalAmount },
      [`character:${params.characterId}`]
    );

    return {
      content: [{ type: "text", text: `${description}.` }],
    };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return endpointUnavailable("currency", params.characterId);
    }
    throw error;
  }
}

interface UpdatePactMagicParams {
  characterId: number;
  used: number;
}

interface LongRestParams {
  characterId: number;
}

interface ShortRestParams {
  characterId: number;
}

interface UseAbilityParams {
  characterId: number;
  abilityName: string;
  uses?: number;
}

export async function updatePactMagic(
  client: DdbClient,
  params: UpdatePactMagicParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (params.used < 0) {
    return {
      content: [
        {
          type: "text",
          text: "Used pact magic slots cannot be negative.",
        },
      ],
    };
  }

  try {
    const character = await getFreshCharacter(client, params.characterId);
    const pact = computeSpellSlots(character).pactMagic;
    if (!pact) {
      return {
        content: [{ type: "text", text: `${character.name} has no pact magic slots.` }],
      };
    }
    if (params.used > pact.available) {
      return {
        content: [{ type: "text", text: `${character.name} only has ${pact.available} pact magic slots.` }],
      };
    }

    await client.put(
      ENDPOINTS.character.updatePactMagic(),
      { characterId: params.characterId, [`level${pact.level}`]: params.used },
      [`character:${params.characterId}`]
    );

    return {
      content: [
        {
          type: "text",
          text: `Updated pact magic slots (level ${pact.level}) to ${params.used}/${pact.available} used.`,
        },
      ],
    };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return endpointUnavailable("pact-magic", params.characterId);
    }
    throw error;
  }
}

/** What DDB says a rest would recover; empty when unknown. The GET changes nothing. */
async function restPreview(client: DdbClient, kind: "short" | "long", characterId: number): Promise<string> {
  try {
    const preview = await client.get<unknown>(
      ENDPOINTS.character.rest.preview(kind, characterId),
      `rest-preview:${kind}:${characterId}:${Date.now()}`,
      0,
    );
    return typeof preview === "string" ? preview.trim() : StringUtils.EMPTY;
  } catch {
    return StringUtils.EMPTY;
  }
}

export async function longRest(
  client: DdbClient,
  params: LongRestParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  // Server-side long rest handles all resets atomically:
  // HP, spell slots, pact magic, limited-use abilities, hit dice, death saves
  const preview = await restPreview(client, "long", params.characterId);
  await client.post<unknown>(
    ENDPOINTS.character.rest.long(),
    { characterId: params.characterId },
    [`character:${params.characterId}`]
  );

  const recovered = preview ? ` Recovered: ${preview}.` : " D&D Beyond reported nothing to recover.";
  return {
    content: [
      {
        type: "text",
        text: `Long rest completed for character ${params.characterId}.${recovered}`,
      },
    ],
  };
}

export async function shortRest(
  client: DdbClient,
  params: ShortRestParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  // Server-side short rest handles pact magic and short-rest abilities. No hit dice are
  // spent (classHitDiceUsed is required by DDB; {} means none).
  const preview = await restPreview(client, "short", params.characterId);
  await client.post<unknown>(
    ENDPOINTS.character.rest.short(),
    { characterId: params.characterId, classHitDiceUsed: {} },
    [`character:${params.characterId}`]
  );

  const recovered = preview ? ` Recovered: ${preview}.` : " D&D Beyond reported nothing to recover.";
  return {
    content: [
      {
        type: "text",
        text: `Short rest completed for character ${params.characterId}.${recovered}`,
      },
    ],
  };
}

interface CastSpellParams {
  characterId: number;
  spellName: string;
  level?: number;
}

/** Whether the spell comes from a Warlock's class spell list (those prefer pact slots). */
function isWarlockSpell(char: DdbCharacter, spell: DdbSpell): boolean {
  const name = spell.definition.name;
  return (char.classSpells ?? []).some((group) => {
    const cls = (char.classes ?? []).find((c) => c.id === group.characterClassId);
    return cls !== undefined && isWarlock(cls) && (group.spells ?? []).some((s) => s === spell || s.definition.name === name);
  });
}

export async function castSpell(
  client: DdbClient,
  params: CastSpellParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (!params.spellName || params.spellName.trim() === StringUtils.EMPTY) {
    return {
      content: [{ type: "text", text: "Spell name cannot be empty." }],
    };
  }

  try {
    const character = await withSubclassSpells(
      client,
      await getFreshCharacter(client, params.characterId)
    );

    // Find the spell in character's spell lists — resolve only against spells
    // actually prepared/available today, not the full classSpells pool (a
    // wizard's spellbook can list dozens of known-but-unprepared spells).
    const allSpells = collectSpells(character);
    const preparedSpells = getUsableSpells(character);
    const spellNameLower = params.spellName.toLowerCase();
    const spell = preparedSpells.find(
      (s) => s.definition.name.toLowerCase() === spellNameLower
    );

    if (!spell) {
      // Known but not prepared today — give a precise message instead of a
      // generic "not found" or a self-matching fuzzy suggestion.
      const knownButUnprepared = allSpells.find(
        (s) => s.definition.name.toLowerCase() === spellNameLower
      );
      if (knownButUnprepared) {
        return {
          content: [{
            type: "text",
            text: `"${knownButUnprepared.definition.name}" is known but not currently prepared.`,
          }],
        };
      }

      // Try fuzzy match
      const spellNames = allSpells.map(s => s.definition.name);
      const matches = fuzzyMatch(params.spellName, spellNames, 3);
      if (matches.length > 0) {
        return {
          content: [{
            type: "text",
            text: `Spell "${params.spellName}" not found. Did you mean: ${matches.join(", ")}?`,
          }],
        };
      }
      return {
        content: [{ type: "text", text: `Spell "${params.spellName}" not found on this character.` }],
      };
    }

    const spellLevel = params.level ?? spell.definition.level;

    // Cantrips don't use spell slots
    if (spellLevel === 0) {
      return {
        content: [{ type: "text", text: `Cast ${spell.definition.name} (cantrip) — no spell slot required.` }],
      };
    }

    const slots = computeSpellSlots(character);
    const pact = slots.pactMagic;
    const slotData = slots.spellSlots.find((s) => s.level === spellLevel && s.available > 0);

    // Pact and regular slots are interchangeable (PHB multiclassing, "Pact Magic"), so
    // a Warlock spell prefers a pact slot and any other spell a regular slot, and each
    // falls back to the other kind when its own is used up or does not fit the level.
    const pactUsable = pact !== null && spellLevel <= pact.level && pact.used < pact.available;
    const regularUsable = slotData !== undefined && slotData.used < slotData.available;
    const preferPact = isWarlockSpell(character, spell);
    const usePact = preferPact ? pactUsable : pactUsable && !regularUsable;

    if (usePact && pact) {
      const newUsed = pact.used + 1;
      await client.put(
        ENDPOINTS.character.updatePactMagic(),
        { characterId: params.characterId, [`level${pact.level}`]: newUsed },
        [`character:${params.characterId}`]
      );
      return {
        content: [{
          type: "text",
          text: `Cast ${spell.definition.name} using pact magic (level ${pact.level}). Pact slots: ${newUsed}/${pact.available} used.`,
        }],
      };
    }

    if (regularUsable && slotData) {
      const newUsed = slotData.used + 1;
      await client.put(
        ENDPOINTS.character.updateSpellSlots(),
        { characterId: params.characterId, [`level${spellLevel}`]: newUsed },
        [`character:${params.characterId}`]
      );
      return {
        content: [{
          type: "text",
          text: `Cast ${spell.definition.name} at level ${spellLevel}. Level ${spellLevel} slots: ${newUsed}/${slotData.available} used.`,
        }],
      };
    }

    // Nothing left: say what was checked. Writing a guessed slot count would corrupt the sheet.
    const states: string[] = [];
    if (slotData) states.push(`level ${spellLevel} slots ${slotData.used}/${slotData.available} used`);
    if (pact && spellLevel <= pact.level) states.push(`pact slots ${pact.used}/${pact.available} used`);
    if (states.length === 0) {
      return {
        content: [{
          type: "text",
          text: `${character.name} has no level ${spellLevel} spell slots available to cast ${spell.definition.name}.`,
        }],
      };
    }
    return {
      content: [{
        type: "text",
        text: `No slot left to cast ${spell.definition.name} at level ${spellLevel} (${states.join("; ")}).`,
      }],
    };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 404) {
      return endpointUnavailable("spell-slot", params.characterId);
    }
    throw error;
  }
}

export async function useAbility(
  client: DdbClient,
  params: UseAbilityParams
): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (!params.abilityName || params.abilityName.trim() === StringUtils.EMPTY) {
    return {
      content: [{ type: "text", text: "Ability name cannot be empty." }],
    };
  }

  // Fetch character data to find the action's id and entityTypeId
  const character = await getFreshCharacter(client, params.characterId);

  // Collect all actions into a flat list
  const actions = character.actions ?? {};
  const allActions: DdbAction[] = [];
  for (const list of Object.values(actions)) {
    if (Array.isArray(list)) allActions.push(...list);
  }

  // Exact (case-insensitive) match, then partial (substring) match, then fuzzy match
  const query = params.abilityName.trim().toLowerCase();
  const named = allActions.filter((a) => a.name);
  let foundAction: DdbAction | null = named.find((a) => a.name.toLowerCase() === query) ?? null;

  if (!foundAction) {
    const partial = named.filter((a) => a.name.toLowerCase().includes(query));
    const partialNames = [...new Set(partial.map((a) => a.name))];
    if (partialNames.length === 1) {
      foundAction = partial[0];
    } else if (partialNames.length > 1) {
      return {
        content: [{
          type: "text",
          text: `Ability "${params.abilityName}" is ambiguous. Candidates: ${partialNames.join(", ")}. Use the exact name.`,
        }],
      };
    }
  }

  if (!foundAction) {
    const matches = fuzzyMatch(params.abilityName, named.map((a) => a.name), 3);
    const uniq = [...new Set(matches)];
    if (uniq.length === 1) {
      foundAction = named.find((a) => a.name === uniq[0]) ?? null;
    } else if (uniq.length > 1) {
      return {
        content: [{
          type: "text",
          text: `Ability "${params.abilityName}" not found. Did you mean one of: ${uniq.join(", ")}?`,
        }],
      };
    }
  }

  if (!foundAction) {
    const actionNames = allActions.filter(a => a.name).map(a => a.name);
    const available = actionNames.length > 0 ? `\nAvailable abilities: ${actionNames.join(", ")}` : "";
    return {
      content: [{
        type: "text",
        text: `Ability "${params.abilityName}" not found in character actions.${available}`,
      }],
    };
  }

  if (!foundAction.limitedUse) {
    return {
      content: [
        {
          type: "text",
          text: `"${foundAction.name}" does not have limited uses.`,
        },
      ],
    };
  }

  const currentUsed = foundAction.limitedUse.numberUsed;
  const maxUses = foundAction.limitedUse.maxUses;
  const newUses = params.uses ?? currentUsed + 1;

  if (newUses < 0 || newUses > maxUses) {
    return {
      content: [
        {
          type: "text",
          text: `Uses must be between 0 and ${maxUses}. Currently ${currentUsed}/${maxUses} used.`,
        },
      ],
    };
  }

  // D&D Beyond expects id and entityTypeId as strings, characterId in the body
  await client.put(
    ENDPOINTS.character.updateLimitedUse(),
    {
      characterId: params.characterId,
      id: String(foundAction.id),
      entityTypeId: String(foundAction.entityTypeId),
      uses: newUses,
    },
    [`character:${params.characterId}`]
  );

  return {
    content: [
      {
        type: "text",
        text: `${foundAction.name}: ${newUses}/${maxUses} uses expended.`,
      },
    ],
  };
}

// ============================================================================
// CHARACTER CREATION / BUILDER
// ============================================================================

interface CreateCharacterParams {
  method: "standard" | "quick";
  classId?: number;
  entityRaceId?: number;
  entityRaceTypeId?: number;
}

export async function createCharacter(
  client: DdbClient,
  params: CreateCharacterParams
): Promise<ToolResult> {
  if (params.method === "quick") {
    if (!params.classId || !params.entityRaceId || !params.entityRaceTypeId) {
      return { content: [{ type: "text", text: "Quick build requires classId, entityRaceId, and entityRaceTypeId." }] };
    }
    const characterId = await client.post<number>(
      ENDPOINTS.character.builder.quickBuild(),
      { classId: params.classId, entityRaceId: params.entityRaceId, entityRaceTypeId: params.entityRaceTypeId }
    );
    return { content: [{ type: "text", text: `Created character via quick build. Character ID: ${characterId}` }] };
  }

  const characterId = await client.post<number>(
    ENDPOINTS.character.builder.standardBuild(),
    { showHelpText: false }
  );
  return { content: [{ type: "text", text: `Created character via standard build. Character ID: ${characterId}` }] };
}

interface DeleteCharacterParams {
  characterId: number;
}

export async function deleteCharacter(
  client: DdbClient,
  params: DeleteCharacterParams
): Promise<ToolResult> {
  await client.delete(
    ENDPOINTS.character.delete(),
    { characterId: params.characterId },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Deleted character ${params.characterId}.` }] };
}

interface AddClassParams {
  characterId: number;
  classId: number;
  level: number;
}

export async function addClass(
  client: DdbClient,
  params: AddClassParams
): Promise<ToolResult> {
  await client.post(
    ENDPOINTS.character.addClass(),
    { characterId: params.characterId, classId: params.classId, level: params.level },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Added class ${params.classId} at level ${params.level} to character ${params.characterId}.` }] };
}

interface SetBackgroundParams {
  characterId: number;
  backgroundId: number;
}

export async function setBackground(
  client: DdbClient,
  params: SetBackgroundParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setBackground(),
    { characterId: params.characterId, backgroundId: params.backgroundId },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set background ${params.backgroundId} on character ${params.characterId}.` }] };
}

interface SetBackgroundChoiceParams {
  characterId: number;
  type: number;
  choiceKey: string;
  choiceValue: number;
}

export async function setBackgroundChoice(
  client: DdbClient,
  params: SetBackgroundChoiceParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setBackgroundChoice(),
    { characterId: params.characterId, type: params.type, choiceKey: params.choiceKey, choiceValue: params.choiceValue },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set background choice on character ${params.characterId}.` }] };
}

interface SetSpeciesParams {
  characterId: number;
  entityRaceId: number;
  entityRaceTypeId: number;
}

export async function setSpecies(
  client: DdbClient,
  params: SetSpeciesParams
): Promise<ToolResult> {
  // Validate against the race catalogue first: DDB accepts any id and then serves a broken character.
  const races = await client.get<Array<{ entityRaceId: number; entityRaceTypeId: number; fullName?: string; baseName?: string }>>(
    ENDPOINTS.gameData.races(),
    "game-data:races",
    86_400_000
  );
  const known = (races ?? []).filter((r) => r.entityRaceId === params.entityRaceId);
  const match = known.find((r) => r.entityRaceTypeId === params.entityRaceTypeId);
  if (!match) {
    const hint = known.length > 0
      ? ` Race ${params.entityRaceId} exists with entityRaceTypeId ${known.map((r) => r.entityRaceTypeId).join(", ")}.`
      : "";
    return {
      content: [{
        type: "text",
        text: `Unknown species: entityRaceId ${params.entityRaceId} / entityRaceTypeId ${params.entityRaceTypeId} is not in the D&D Beyond race list.${hint} Nothing changed. Use search_races or get_race to find valid ids.`,
      }],
    };
  }
  await client.put(
    ENDPOINTS.character.setRace(),
    { characterId: params.characterId, entityRaceId: params.entityRaceId, entityRaceTypeId: params.entityRaceTypeId },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set species to ${match.fullName || match.baseName || match.entityRaceId} on character ${params.characterId}.` }] };
}

interface SetAbilityScoreParams {
  characterId: number;
  statId: number;
  type: number;
  value: number;
}

export async function setAbilityScore(
  client: DdbClient,
  params: SetAbilityScoreParams
): Promise<ToolResult> {
  if (params.statId < 1 || params.statId > 6) {
    return { content: [{ type: "text", text: "statId must be between 1 (STR) and 6 (CHA)." }] };
  }
  const abilityName = ["STR", "DEX", "CON", "INT", "WIS", "CHA"][params.statId - 1];
  await client.put(
    ENDPOINTS.character.setAbilityScore(),
    { characterId: params.characterId, statId: params.statId, type: params.type, value: params.value },
    [`character:${params.characterId}`]
  );
  const field = SCORE_FIELD[params.type] ?? `type ${params.type}`;
  return { content: [{ type: "text", text: `Set ${abilityName} ${field} to ${params.value} on character ${params.characterId}.` }] };
}

/** DDB's ability-score `type` selects the field written (verified live 2026-12-06). */
const SCORE_FIELD: Record<number, string> = { 1: "base score", 2: "other bonus", 3: "override score" };

interface UpdateCharacterNameParams {
  characterId: number;
  name: string;
}

export async function updateCharacterName(
  client: DdbClient,
  params: UpdateCharacterNameParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.updateName(),
    { characterId: params.characterId, name: params.name },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Updated character ${params.characterId} name to "${params.name}".` }] };
}

// ============================================================================
// CLASS LEVEL & ABILITY SCORE TYPE
// ============================================================================

interface SetClassLevelParams {
  characterId: number;
  classId: number;
  classMappingId: number;
  level: number;
}

export async function setClassLevel(
  client: DdbClient,
  params: SetClassLevelParams
): Promise<ToolResult> {
  if (params.level < 1 || params.level > 20) {
    return { content: [{ type: "text", text: "Level must be between 1 and 20." }] };
  }
  await client.put(
    ENDPOINTS.character.setClassLevel(),
    { characterId: params.characterId, classId: params.classId, classMappingId: params.classMappingId, level: params.level },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set class level to ${params.level} on character ${params.characterId}.` }] };
}

interface SetAbilityScoreTypeParams {
  characterId: number;
  abilityScoreType: number;
}

export async function setAbilityScoreType(
  client: DdbClient,
  params: SetAbilityScoreTypeParams
): Promise<ToolResult> {
  const typeNames: Record<number, string> = { 1: "Standard Array", 2: "Rolled", 3: "Point Buy" };
  const typeName = typeNames[params.abilityScoreType] ?? `type ${params.abilityScoreType}`;
  await client.put(
    ENDPOINTS.character.setAbilityScoreType(),
    { characterId: params.characterId, abilityScoreType: params.abilityScoreType },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set ability score method to ${typeName} on character ${params.characterId}.` }] };
}

// ============================================================================
// INVENTORY / STARTING EQUIPMENT
// ============================================================================

interface SetStartingEquipmentTypeParams {
  characterId: number;
  startingEquipmentType: number;
}

export async function setStartingEquipmentType(
  client: DdbClient,
  params: SetStartingEquipmentTypeParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.inventory.setStartingType(),
    { characterId: params.characterId, startingEquipmentType: params.startingEquipmentType },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set starting equipment type to ${params.startingEquipmentType} on character ${params.characterId}.` }] };
}

interface AddInventoryItemsParams {
  characterId: number;
  equipment: Array<{
    entityId: number;
    entityTypeId: number;
    quantity: number;
  }>;
}

export async function addInventoryItems(
  client: DdbClient,
  params: AddInventoryItemsParams
): Promise<ToolResult> {
  // A stackable item already held (arrows, ink, rations…) gets its quantity raised, as the
  // DDB web sheet does; anything else is added as its own entry (a second dagger is a second item).
  const raised: string[] = [];
  const toAdd: AddInventoryItemsParams["equipment"] = [];
  let inventory: DdbCharacter["inventory"] = [];
  try {
    inventory = (await getFreshCharacter(client, params.characterId)).inventory ?? [];
  } catch { /* stacking is best-effort; fall back to adding entries */ }
  for (const item of params.equipment) {
    const held = inventory.find((i) => i.definition?.id === item.entityId && i.definition?.stackable);
    if (held) {
      const quantity = held.quantity + item.quantity;
      await client.put(
        ENDPOINTS.character.inventory.setQuantity(),
        { characterId: params.characterId, id: held.id, quantity },
        [`character:${params.characterId}`]
      );
      raised.push(`${held.definition.name} ${held.quantity} → ${quantity}`);
      held.quantity = quantity;
    } else {
      toAdd.push(item);
    }
  }

  if (toAdd.length > 0) {
    const items = toAdd.map(item => ({
      containerEntityId: params.characterId,
      containerEntityTypeId: 1581111423, // Character container type
      entityId: item.entityId,
      entityTypeId: item.entityTypeId,
      quantity: item.quantity,
      originEntityId: null,
      originEntityTypeId: null,
    }));
    await client.post(
      ENDPOINTS.character.inventory.addItems(),
      { characterId: params.characterId, equipment: items },
      [`character:${params.characterId}`]
    );
  }
  const parts: string[] = [];
  if (toAdd.length > 0) parts.push(`Added ${toAdd.length} new item(s) to character ${params.characterId}.`);
  if (raised.length > 0) parts.push(`Raised quantity of items already held: ${raised.join(", ")}.`);
  return { content: [{ type: "text", text: parts.join("\n") }] };
}

interface SetGoldParams {
  characterId: number;
  amount: number;
}

export async function setGold(
  client: DdbClient,
  params: SetGoldParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.inventory.setGold(),
    { characterId: params.characterId, amount: params.amount },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set gold to ${params.amount} on character ${params.characterId}.` }] };
}

// ============================================================================
// DESCRIPTION FIELDS
// ============================================================================

interface UpdateDescriptionParams {
  characterId: number;
  field: string;
  value: string | number;
}

export async function updateDescription(
  client: DdbClient,
  params: UpdateDescriptionParams
): Promise<ToolResult> {
  const FIELD_ENDPOINTS: Record<string, { endpoint: () => string; bodyKey: string }> = {
    alignment: { endpoint: ENDPOINTS.character.updateAlignment, bodyKey: "alignmentId" },
    lifestyle: { endpoint: ENDPOINTS.character.updateLifestyle, bodyKey: "lifestyleId" },
    faith: { endpoint: ENDPOINTS.character.updateFaith, bodyKey: "faith" },
    hair: { endpoint: () => ENDPOINTS.character.updateAppearance("hair"), bodyKey: "hair" },
    skin: { endpoint: () => ENDPOINTS.character.updateAppearance("skin"), bodyKey: "skin" },
    eyes: { endpoint: () => ENDPOINTS.character.updateAppearance("eyes"), bodyKey: "eyes" },
    height: { endpoint: () => ENDPOINTS.character.updateAppearance("height"), bodyKey: "height" },
    weight: { endpoint: () => ENDPOINTS.character.updateAppearance("weight"), bodyKey: "weight" },
    age: { endpoint: () => ENDPOINTS.character.updateAppearance("age"), bodyKey: "age" },
    gender: { endpoint: () => ENDPOINTS.character.updateAppearance("gender"), bodyKey: "gender" },
    personalityTraits: { endpoint: ENDPOINTS.character.updateTraits, bodyKey: "personalityTraits" },
    ideals: { endpoint: ENDPOINTS.character.updateTraits, bodyKey: "ideals" },
    bonds: { endpoint: ENDPOINTS.character.updateTraits, bodyKey: "bonds" },
    flaws: { endpoint: ENDPOINTS.character.updateTraits, bodyKey: "flaws" },
    backstory: { endpoint: ENDPOINTS.character.updateNotes, bodyKey: "backstory" },
    otherNotes: { endpoint: ENDPOINTS.character.updateNotes, bodyKey: "otherNotes" },
    allies: { endpoint: ENDPOINTS.character.updateNotes, bodyKey: "allies" },
    organizations: { endpoint: ENDPOINTS.character.updateNotes, bodyKey: "organizations" },
    enemies: { endpoint: ENDPOINTS.character.updateNotes, bodyKey: "enemies" },
  };

  // Own-property check: inherited keys such as constructor or __proto__ are not fields.
  const config = Object.hasOwn(FIELD_ENDPOINTS, params.field) ? FIELD_ENDPOINTS[params.field] : undefined;
  if (!config) {
    const validFields = Object.keys(FIELD_ENDPOINTS).join(", ");
    return { content: [{ type: "text", text: `Invalid field "${params.field}". Valid fields: ${validFields}` }] };
  }

  await client.put(
    config.endpoint(),
    { characterId: params.characterId, [config.bodyKey]: params.value },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Updated ${params.field} on character ${params.characterId}.` }] };
}

// ============================================================================
// CHOICE RESOLUTION
// ============================================================================

interface SetClassFeatureChoiceParams {
  characterId: number;
  classId: number;
  classFeatureId: number;
  classMappingId: number;
  type: number;
  choiceKey: string;
  choiceValue: number;
  parentChoiceId?: number | null;
}

export async function setClassFeatureChoice(
  client: DdbClient,
  params: SetClassFeatureChoiceParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setClassFeatureChoice(),
    {
      characterId: params.characterId,
      classId: params.classId,
      classFeatureId: params.classFeatureId,
      classMappingId: params.classMappingId,
      type: params.type,
      choiceKey: params.choiceKey,
      choiceValue: params.choiceValue,
      parentChoiceId: params.parentChoiceId ?? null,
    },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set class feature choice on character ${params.characterId}.` }] };
}

interface SetSubclassParams {
  characterId: number;
  subclassId: number;
  /** Character class id (classes[].id, shown under "Builder ids"); optional when the class is unambiguous. */
  classMappingId?: number;
}

/**
 * Sets a class's subclass. D&D Beyond has no separate subclass endpoint: the builder stores it as the
 * class's "subclass" feature choice (type 7, e.g. choiceKey "7-266" for the Paladin's Sacred Oath) on
 * class/feature/choice, with the subclass definition id as choiceValue. Verified live 2026-12-06.
 */
export async function setSubclass(
  client: DdbClient,
  params: SetSubclassParams
): Promise<ToolResult> {
  const char = await getFreshCharacter(client, params.characterId);
  const classChoices: any[] = (char as any).choices?.class ?? [];
  const subclassChoices = classChoices.filter((c) => c.type === 7);

  let cls = params.classMappingId != null ? char.classes?.find((c) => c.id === params.classMappingId) : undefined;
  if (params.classMappingId != null && !cls) {
    return { content: [{ type: "text", text: `Character ${params.characterId} has no class with classMappingId ${params.classMappingId}. Nothing changed. See "Builder ids" in get_character.` }] };
  }
  if (!cls) {
    const candidates = (char.classes ?? []).filter((c) =>
      subclassChoices.some((ch) => findClassOwningFeature(char, ch.componentId) === c)
    );
    if (candidates.length !== 1) {
      const why = candidates.length === 0
        ? "No class on this character offers a subclass choice yet (most classes unlock it at level 3, some at 1 or 2)."
        : `Several classes offer a subclass choice (${candidates.map((c) => `${c.definition.name} classMappingId ${c.id}`).join(", ")}); pass classMappingId.`;
      return { content: [{ type: "text", text: `${why} Nothing changed.` }] };
    }
    cls = candidates[0];
  }

  const choice = subclassChoices.find((ch) => findClassOwningFeature(char, ch.componentId) === cls);
  if (!choice) {
    return { content: [{ type: "text", text: `${cls.definition.name} has no subclass choice at its current level (${cls.level}). Nothing changed.` }] };
  }

  // Validate against the catalogue: DDB accepts any id.
  const subclasses = await client.get<Array<{ id: number; name: string }>>(
    ENDPOINTS.gameData.subclasses(cls.definition.id),
    `game-data:subclasses:${cls.definition.id}`,
    86_400_000
  );
  const match = (subclasses ?? []).find((sc) => sc.id === params.subclassId);
  if (!match) {
    const known = (subclasses ?? []).slice(0, 20).map((sc) => `${sc.id}=${sc.name}`).join(", ");
    return { content: [{ type: "text", text: `Subclass ${params.subclassId} is not a subclass of ${cls.definition.name} (class id ${cls.definition.id}). Nothing changed. Valid: ${known || "none returned"}. Use search_subclasses.` }] };
  }

  await client.put(
    ENDPOINTS.character.setClassFeatureChoice(),
    {
      characterId: params.characterId,
      classId: cls.definition.id,
      classFeatureId: choice.componentId,
      classMappingId: cls.id,
      type: choice.type,
      choiceKey: choice.id,
      choiceValue: params.subclassId,
      parentChoiceId: choice.parentChoiceId ?? null,
    },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set ${cls.definition.name} subclass to ${match.name} on character ${params.characterId}.` }] };
}

interface SetRaceTraitChoiceParams {
  characterId: number;
  racialTraitId: number;
  type: number;
  choiceKey: string;
  choiceValue: number;
}

export async function setRaceTraitChoice(
  client: DdbClient,
  params: SetRaceTraitChoiceParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setRaceTraitChoice(),
    {
      characterId: params.characterId,
      racialTraitId: params.racialTraitId,
      type: params.type,
      choiceKey: params.choiceKey,
      choiceValue: params.choiceValue,
    },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set race trait choice on character ${params.characterId}.` }] };
}

interface SetFeatChoiceParams {
  characterId: number;
  featId: number;
  type: number;
  choiceKey: string;
  choiceValue: number;
}

export async function setFeatChoice(
  client: DdbClient,
  params: SetFeatChoiceParams
): Promise<ToolResult> {
  await client.put(
    ENDPOINTS.character.setFeatChoice(),
    {
      characterId: params.characterId,
      id: params.featId,
      type: params.type,
      choiceKey: params.choiceKey,
      choiceValue: params.choiceValue,
    },
    [`character:${params.characterId}`]
  );
  return { content: [{ type: "text", text: `Set feat choice on character ${params.characterId}.` }] };
}

interface ResolveChoicesParams {
  characterId: number;
}

/** Option categories that are not ordinary character options (DM-granted boons, campaign tokens, ...). */
const JUNK_OPTION_PATTERN = /\b(thread|runestone|renown|dark gift|supernatural gift|boon)s?\b/i;
const JUNK_CHOICE_ASKS_PATTERN = /\b(thread|runestone|renown|gift|boon)s?\b/i;
const ABILITY_LABELS = ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"];
const ABILITY_SCORE_CAP = 20;

interface ChoiceOption { id: number; label: string; description?: string | null }

function maxCastableSpellLevel(char: DdbCharacter): number {
  const computed = computeSpellSlots(char);
  const regular = computed.spellSlots.reduce((m, s) => Math.max(m, s.level), 0);
  return Math.max(regular, computed.pactMagic?.level ?? 0);
}

function describeOptions(options: ChoiceOption[], limit = 12): string {
  const shown = options.slice(0, limit).map((o) => `${o.id}=${o.label}`);
  const more = options.length > limit ? `, ... ${options.length - limit} more` : "";
  return shown.join(", ") + more;
}

/**
 * Decides which option to pick for a choice, or why not. Never guesses on judgment calls
 * (feats, spells, and anything with several plausible options): those stay unresolved.
 */
function pickChoiceOption(
  char: DdbCharacter,
  choice: any,
  options: ChoiceOption[],
  taken: Set<number>
): { pick: ChoiceOption } | { reason: string; candidates: ChoiceOption[] } {
  const label: string = choice.label ?? "";
  if (options.length === 0) {
    // Subclass choices (type 7) carry no options; they are set by subclass id.
    const reason = choice.type === 7
      ? "subclass: pick one with set_subclass (ids from search_subclasses)"
      : "no options available";
    return { reason, candidates: [] };
  }

  // 1. Drop options that are not real character options, unless the choice asks for them.
  let candidates = options;
  if (!JUNK_CHOICE_ASKS_PATTERN.test(label)) {
    candidates = candidates.filter((o) => !JUNK_OPTION_PATTERN.test(o.label));
  }
  if (candidates.length === 0) return { reason: "only non-standard options (boons, threads, ...) offered", candidates: options };

  // 2. Ability score choices: never raise a score past the cap; prefer the highest score that still fits.
  const abilityOf = (o: ChoiceOption) => ABILITY_LABELS.findIndex((a) => o.label.toLowerCase().includes(a)) + 1;
  if (candidates.every((o) => abilityOf(o) > 0)) {
    const amount = Number(/by (\d)/i.exec(label)?.[1] ?? 2);
    const fitting = candidates
      .map((o) => ({ o, score: computeCharacterAbilityScore(char, abilityOf(o)) }))
      .filter(({ score }) => score + amount <= ABILITY_SCORE_CAP)
      .sort((x, y) => y.score - x.score);
    if (fitting.length === 0) return { reason: `every ability score would exceed ${ABILITY_SCORE_CAP}`, candidates };
    return { pick: fitting[0].o };
  }

  // 3. Spells: only options castable at this character's level, and only when unambiguous.
  const isSpellChoice = /spell|cantrip/i.test(label);
  if (isSpellChoice) {
    const maxLevel = maxCastableSpellLevel(char);
    candidates = candidates.filter((o) => {
      const m = /(\d)(?:st|nd|rd|th)[- ]level|level (\d)/i.exec(`${o.label} ${o.description ?? ""}`);
      const lvl = m ? Number(m[1] ?? m[2]) : null;
      return lvl === null || lvl <= maxLevel;
    });
    if (candidates.length === 0) return { reason: `no spell castable at this level (max spell level ${maxLevel})`, candidates: options };
    if (candidates.length > 1) return { reason: "spell choice needs a decision", candidates };
    return { pick: candidates[0] };
  }

  // 4. Feats and other judgment calls: never auto-pick among several.
  if (/feat|boon|subclass|fighting style|invocation|metamagic|maneuver/i.test(label) && candidates.length > 1) {
    return { reason: "needs a decision", candidates };
  }

  // 5. Skill / tool / language / proficiency slots: first option not already used elsewhere.
  if (/skill|language|tool|proficien|instrument/i.test(label)) {
    const free = candidates.filter((o) => !taken.has(o.id));
    if (free.length > 0) return { pick: free[0] };
    return { reason: "all options already taken", candidates };
  }

  // 6. A single candidate, or an explicit default, is safe.
  if (candidates.length === 1) return { pick: candidates[0] };
  const def = choice.defaultSubtypes?.[0];
  if (def) {
    const match = candidates.find((o) => o.label === def);
    if (match) return { pick: match };
  }
  return { reason: "ambiguous: several options and no safe default", candidates };
}

export async function resolveChoices(
  client: DdbClient,
  params: ResolveChoicesParams
): Promise<ToolResult> {
  const MAX_ITERATIONS = 8;
  const resolved: string[] = [];
  const unresolvedItems = new Map<string, string>();
  const attempted = new Set<string>();
  const notes: string[] = [];
  const optionalCampaign = new Set<string>();

  const fetchChar = (tag: string) =>
    client.get<DdbCharacter>(ENDPOINTS.character.get(params.characterId), `${tag}:${params.characterId}:${Date.now()}`, 1);

  // Configuration is only reported, never changed: switching the ability-score method silently
  // rewrites the character's scores.
  const initialChar = await fetchChar("resolve-init");
  const config = (initialChar as any).configuration ?? {};
  if (!config.abilityScoreType) notes.push("abilityScoreType is not set (use set_ability_score_type); left unchanged.");
  if (!config.startingEquipmentType) notes.push("startingEquipmentType is not set (use set_starting_equipment_type); left unchanged.");

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const char = iteration === 0 ? initialChar : await fetchChar("resolve");

    const choiceDefs = (char as any).choices?.choiceDefinitions ?? [];
    const defMap = new Map<string, ChoiceOption[]>();
    for (const cd of choiceDefs) {
      if (cd.options?.length) defMap.set(cd.id, cd.options);
    }

    const choices = (char as any).choices ?? {};
    const pending: Array<{ category: string; choice: any }> = [];
    const takenByDef = new Map<string, Set<number>>();
    for (const [key, val] of Object.entries(choices)) {
      if (key === "choiceDefinitions" || !Array.isArray(val)) continue;
      for (const c of val as any[]) {
        const defKey = `${c.componentTypeId}-${c.type}`;
        if (c.optionValue) {
          if (!takenByDef.has(defKey)) takenByDef.set(defKey, new Set());
          takenByDef.get(defKey)!.add(c.optionValue);
        } else {
          pending.push({ category: key, choice: c });
        }
      }
    }
    if (pending.length === 0) break;

    let progressMade = false;
    const charClass = char.classes?.[0];
    const classId = charClass?.definition?.id;
    const classMappingId = charClass?.id;

    for (const { category, choice } of pending) {
      const itemKey = `${category}:${choice.id}`;
      if (attempted.has(itemKey)) continue;
      if (isCampaignOnlyChoice(char, category, choice)) {
        attempted.add(itemKey);
        optionalCampaign.add(choiceParentName(char, category, choice.componentId)!);
        continue;
      }

      const defKey = `${choice.componentTypeId}-${choice.type}`;
      const defOptions = defMap.get(defKey) ?? [];
      const inline: ChoiceOption[] = (choice.options ?? []).filter((o: any) => o && o.id != null);
      const byId = new Map<number, ChoiceOption>([...defOptions, ...inline].map((o) => [o.id, o]));
      let options: ChoiceOption[];
      if (choice.optionIds?.length > 0) {
        options = choice.optionIds.map((id: number) => byId.get(id) ?? { id, label: `option ${id}` });
      } else {
        options = [...byId.values()];
      }

      const taken = takenByDef.get(defKey) ?? new Set<number>();
      const decision = pickChoiceOption(char, choice, options, taken);
      const title = `${category} ${choice.id} "${describeChoiceLabel(char, category, choice)}"`;

      if (!("pick" in decision)) {
        attempted.add(itemKey);
        unresolvedItems.set(
          itemKey,
          `${title}: ${decision.reason}. Options: ${describeOptions(decision.candidates) || "none"}`
        );
        continue;
      }

      const optionId = decision.pick.id;
      try {
        switch (category) {
          case "background":
            await client.put(ENDPOINTS.character.setBackgroundChoice(), {
              characterId: params.characterId, type: choice.type,
              choiceKey: choice.id, choiceValue: optionId,
            }, [`character:${params.characterId}`]);
            break;
          case "class":
            await client.put(ENDPOINTS.character.setClassFeatureChoice(), {
              characterId: params.characterId, classId, type: choice.type,
              choiceKey: choice.id, choiceValue: optionId,
              classFeatureId: choice.componentId, classMappingId,
            }, [`character:${params.characterId}`]);
            break;
          case "race":
            await client.put(ENDPOINTS.character.setRaceTraitChoice(), {
              characterId: params.characterId, type: choice.type,
              choiceKey: choice.id, choiceValue: optionId,
              racialTraitId: choice.componentId,
            }, [`character:${params.characterId}`]);
            break;
          case "feat":
            await client.put(ENDPOINTS.character.setFeatChoice(), {
              characterId: params.characterId, id: choice.componentId,
              type: choice.type, choiceKey: choice.id, choiceValue: optionId,
            }, [`character:${params.characterId}`]);
            break;
          default:
            attempted.add(itemKey);
            unresolvedItems.set(itemKey, `${title}: category "${category}" has no setter. Options: ${describeOptions(options)}`);
            continue;
        }
        attempted.add(itemKey);
        taken.add(optionId);
        takenByDef.set(defKey, taken);
        resolved.push(`${title} -> ${decision.pick.label} (option ${optionId})`);
        progressMade = true;
      } catch (error) {
        attempted.add(itemKey);
        unresolvedItems.set(
          itemKey,
          `${title}: write failed (${error instanceof Error ? error.message : String(error)}). Options: ${describeOptions(options)}`
        );
      }
    }

    if (!progressMade) break;
  }

  // Final state: whatever is still unset, itemised so the caller can use set_*_choice.
  const finalChar = await fetchChar("resolve-final");
  const finalChoices = (finalChar as any).choices ?? {};
  const remainingKeys: string[] = [];
  for (const [key, val] of Object.entries(finalChoices)) {
    if (key === "choiceDefinitions" || !Array.isArray(val)) continue;
    for (const c of val as any[]) {
      if (c.optionValue) continue;
      if (isCampaignOnlyChoice(finalChar, key, c)) {
        optionalCampaign.add(choiceParentName(finalChar, key, c.componentId)!);
        continue;
      }
      remainingKeys.push(`${key}:${c.id}`);
    }
  }
  const unresolvedLines = remainingKeys.map(
    (k) => unresolvedItems.get(k) ?? `${k}: not attempted (iteration limit reached)`
  );

  const lines = [
    `Auto-resolved ${resolved.length} choice(s) on ${finalChar.name}; ${unresolvedLines.length} left unresolved.`,
    ...notes.map((n) => `Note: ${n}`),
    ...(resolved.length > 0 ? [`Resolved:`, ...resolved.map((r) => `  - ${r}`)] : []),
    ...(unresolvedLines.length > 0
      ? [`Unresolved (set with set_race_trait_choice / set_class_feature_choice / set_background_choice / set_feat_choice; choiceKey is the id shown):`,
         ...unresolvedLines.map((r) => `  - ${r}`)]
      : ["All choices resolved."]),
    ...(optionalCampaign.size > 0 ? [optionalCampaignLine(optionalCampaign)] : []),
  ];

  return { content: [{ type: "text", text: lines.join("\n") }] };
}
