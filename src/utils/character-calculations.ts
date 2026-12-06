/**
 * Shared character calculation utilities used by both tools and resources.
 * These are the canonical implementations for ability scores, AC, HP, and level.
 *
 * Provenance (see NOTICE.md and docs/PORTING-NOTES.md): the max-HP, unarmored-AC and
 * armor-detection fixes consolidate the same bug fixes found independently in the
 * elsoybean (a58956b), AlbanT (b259ffe), grahamethompson (0b9b9cb, 3c8f529) and
 * skorokithakis (01210cc) forks; one implementation is kept here.
 */

import type {
  DdbCharacter,
  DdbAbilityScore,
  DdbInventoryItem,
  DdbModifier,
} from "../types/character.js";

export const ABILITY_NAMES = ["STR", "DEX", "CON", "INT", "WIS", "CHA"];

// Maps stat ID (1-6) to the subType prefix used in D&D Beyond modifiers
export const ABILITY_SUBTYPE_MAP: Record<number, string> = {
  1: "strength-score",
  2: "dexterity-score",
  3: "constitution-score",
  4: "intelligence-score",
  5: "wisdom-score",
  6: "charisma-score",
};

export function calculateAbilityModifier(score: number): string {
  const modifier = Math.floor((score - 10) / 2);
  return modifier >= 0 ? `+${modifier}` : `${modifier}`;
}

function scoreToModifier(score: number): number {
  return Math.floor((score - 10) / 2);
}

/**
 * Item modifiers stay on the character even when the item is not equipped or (when
 * required) not attuned, so only count modifiers granted by active items.
 * Only applied when the caller passes the inventory.
 */
function isActiveItemModifier(mod: DdbModifier, inventory: DdbInventoryItem[]): boolean {
  const item = inventory.find((i) => i.definition.id === mod.componentId);
  if (!item?.equipped) return false;
  if (mod.requiresAttunement && !item.isAttuned) return false;
  return true;
}

function modifierValue(mod: DdbModifier): number | null {
  return mod.value ?? mod.fixedValue ?? null;
}

/** Every modifier of the character that is currently in effect, flattened. */
function activeModifiers(
  modifiers: Record<string, DdbModifier[]> | null | undefined,
  inventory?: DdbInventoryItem[]
): DdbModifier[] {
  const out: DdbModifier[] = [];
  for (const [group, list] of Object.entries(modifiers ?? {})) {
    if (!Array.isArray(list)) continue;
    for (const mod of list) {
      if (group === "item" && inventory && !isActiveItemModifier(mod, inventory)) continue;
      out.push(mod);
    }
  }
  return out;
}

export function sumModifierBonuses(
  modifiers: Record<string, DdbModifier[]>,
  subType: string,
  inventory?: DdbInventoryItem[]
): number {
  let total = 0;
  for (const mod of activeModifiers(modifiers, inventory)) {
    if (mod.subType !== subType) continue;
    if (mod.type !== "bonus" && mod.type !== "stacking-bonus") continue;
    const value = modifierValue(mod);
    if (value != null) total += value;
  }
  return total;
}

const DEFAULT_ABILITY_SCORE_MAXIMUM = 20;

/**
 * The highest value an ability score can reach: 20, raised by "<ability>-score-maximum"
 * modifiers (bonus adds, set replaces; e.g. Primal Champion, epic boons). The subType
 * name follows DDB's "<ability>-score" pattern; not seen in a live payload yet.
 */
function abilityScoreMaximum(
  modifiers: Record<string, DdbModifier[]>,
  subType: string,
  inventory?: DdbInventoryItem[]
): number {
  const maxSubType = `${subType}-maximum`;
  let maximum = DEFAULT_ABILITY_SCORE_MAXIMUM;
  for (const mod of activeModifiers(modifiers, inventory)) {
    if (mod.subType !== maxSubType) continue;
    const value = modifierValue(mod);
    if (value == null) continue;
    if (mod.type === "set") maximum = Math.max(maximum, value);
  }
  return maximum + sumModifierBonuses(modifiers, maxSubType, inventory);
}

export function computeFinalAbilityScore(
  base: DdbAbilityScore[],
  bonus: DdbAbilityScore[],
  override: DdbAbilityScore[],
  modifiers: Record<string, DdbModifier[]>,
  id: number,
  inventory?: DdbInventoryItem[]
): number {
  const overrideValue = override.find((s) => s.id === id)?.value;
  if (overrideValue !== null && overrideValue !== undefined) return overrideValue;

  const baseValue = base.find((s) => s.id === id)?.value ?? 10;
  const bonusValue = bonus.find((s) => s.id === id)?.value ?? 0;
  const subType = ABILITY_SUBTYPE_MAP[id] ?? "";
  const uncapped = baseValue + bonusValue + sumModifierBonuses(modifiers, subType, inventory);
  // Scores stop at 20 unless a feature raises the maximum (DDB web sheet caps Květomil's
  // 18 + 1 + 2 WIS at 20, verified 2026-12-06). Overrides and "set" items are not capped.
  const computed = Math.min(uncapped, abilityScoreMaximum(modifiers, subType, inventory));

  // "set" modifiers (Belt of Giant Strength, Gloves of Dexterity, ...) raise the score to
  // a fixed value but never lower it. Found in both grahamethompson and skorokithakis.
  let highestSet: number | null = null;
  for (const mod of activeModifiers(modifiers, inventory)) {
    if (mod.type !== "set" || mod.subType !== subType) continue;
    const value = modifierValue(mod);
    if (value != null && (highestSet === null || value > highestSet)) highestSet = value;
  }
  return highestSet !== null && highestSet > computed ? highestSet : computed;
}

/** Final ability score (stat id 1-6) of a character, with the inventory-aware modifier rules. */
export function computeCharacterAbilityScore(char: DdbCharacter, id: number): number {
  return computeFinalAbilityScore(
    char.stats ?? [],
    char.bonusStats ?? [],
    char.overrideStats ?? [],
    char.modifiers ?? {},
    id,
    char.inventory
  );
}

/** Final ability modifier (stat id 1-6) as a number. */
export function computeCharacterAbilityModifier(char: DdbCharacter, id: number): number {
  return scoreToModifier(computeCharacterAbilityScore(char, id));
}

export function computeLevel(char: DdbCharacter): number {
  return (char.classes ?? []).reduce((sum, cls) => sum + cls.level, 0);
}

/**
 * Max HP as D&D Beyond's sheet shows it. `baseHitPoints` holds only the hit dice
 * (rolled/fixed) and `bonusHitPoints` flat extras; the CON modifier and per-level
 * bonuses (Tough, Dwarven Toughness) are added once per character level on top.
 * A manual override wins.
 */
export function calculateMaxHp(char: DdbCharacter): number {
  if (char.overrideHitPoints != null) return char.overrideHitPoints;

  const base = char.baseHitPoints ?? 0;
  const bonus = char.bonusHitPoints ?? 0;
  const perLevel =
    computeCharacterAbilityModifier(char, 3) +
    sumModifierBonuses(char.modifiers ?? {}, "hit-points-per-level", char.inventory);

  return base + bonus + perLevel * computeLevel(char);
}

export function calculateCurrentHp(char: DdbCharacter): number {
  const max = calculateMaxHp(char);
  return max - char.removedHitPoints;
}

const ARMOR_TYPE_LIGHT = 1;
const ARMOR_TYPE_MEDIUM = 2;
const ARMOR_TYPE_HEAVY = 3;
const ARMOR_TYPE_SHIELD = 4;

/**
 * Natural armor (Lizardfolk, Tortle, ...) arrives as a `set unarmored-armor-class`
 * modifier whose value is the amount above 10 (Lizardfolk 3 -> AC 13 + DEX). Some
 * payloads store the full value instead, so a value above 10 is taken as absolute.
 */
function naturalArmorBase(value: number): number {
  return value <= 10 ? 10 + value : value;
}

/**
 * AC without body armor: the best of 10 + DEX, Unarmored Defense (a `set` modifier
 * that names its ability via statId, with a class-name fallback for payloads that
 * lack it) and natural armor. An "ignore unarmored-dex-ac-bonus" modifier (Tortle)
 * drops the DEX term from natural armor.
 */
function calculateUnarmoredAc(char: DdbCharacter, dexMod: number): number {
  const mods = activeModifiers(char.modifiers, char.inventory);
  const setMods = mods.filter((m) => m.type === "set" && m.subType === "unarmored-armor-class");
  const ignoreDex = mods.some((m) => m.type === "ignore" && m.subType === "unarmored-dex-ac-bonus");

  const candidates = [10 + dexMod];
  let hasAbilityBased = false;
  for (const mod of setMods) {
    if (mod.value != null) {
      candidates.push(naturalArmorBase(mod.value) + (ignoreDex ? 0 : dexMod));
    } else if (mod.statId) {
      hasAbilityBased = true;
      candidates.push(10 + dexMod + computeCharacterAbilityModifier(char, mod.statId));
    }
  }

  if (!hasAbilityBased) {
    const classes = char.classes ?? [];
    if (classes.some((cls) => cls.definition.name === "Barbarian")) {
      candidates.push(10 + dexMod + computeCharacterAbilityModifier(char, 3));
    }
    if (classes.some((cls) => cls.definition.name === "Monk")) {
      candidates.push(10 + dexMod + computeCharacterAbilityModifier(char, 5));
    }
  }

  return Math.max(...candidates);
}

export function calculateAc(char: DdbCharacter): number {
  const dexMod = computeCharacterAbilityModifier(char, 2);

  // Equipped body armor (the best one wins) and shield.
  let bestArmorAc: number | null = null;
  let shieldBonus = 0;

  for (const item of char.inventory ?? []) {
    if (!item.equipped) continue;

    const def = item.definition;
    const name = def.name?.toLowerCase() || "";
    const itemType = def.type?.toLowerCase() || "";
    const filterType = def.filterType?.toLowerCase() || "";
    const armorTypeId = def.armorTypeId ?? 0;

    // D&D Beyond often leaves `type` empty ("Scale Mail", some shields); armorTypeId
    // and the filterType/name are the reliable signals.
    const isShield =
      armorTypeId === ARMOR_TYPE_SHIELD ||
      itemType.includes("shield") ||
      filterType.includes("shield") ||
      (filterType === "armor" && name.includes("shield"));
    if (isShield) {
      shieldBonus = Math.max(shieldBonus, def.armorClass ?? 2);
      continue;
    }

    const isArmor =
      armorTypeId === ARMOR_TYPE_LIGHT ||
      armorTypeId === ARMOR_TYPE_MEDIUM ||
      armorTypeId === ARMOR_TYPE_HEAVY ||
      itemType.includes("armor") ||
      filterType === "armor";
    if (!isArmor) continue;

    const armorClass = def.armorClass ?? 10;
    let total: number;
    if (armorTypeId === ARMOR_TYPE_HEAVY || filterType.includes("heavy") || itemType.includes("heavy")) {
      total = armorClass; // no DEX bonus
    } else if (armorTypeId === ARMOR_TYPE_MEDIUM || filterType.includes("medium") || itemType.includes("medium")) {
      total = armorClass + Math.min(dexMod, 2);
    } else {
      total = armorClass + dexMod; // light, and the default when the type is unclear
    }
    bestArmorAc = Math.max(bestArmorAc ?? -Infinity, total);
  }

  const wearingArmor = bestArmorAc !== null;
  let finalAc = wearingArmor ? (bestArmorAc as number) : calculateUnarmoredAc(char, dexMod);

  finalAc += shieldBonus;

  // Bonuses from features, spells and active items. Unarmored/armored-only bonuses
  // apply only in the matching state, so they are never double counted.
  const inventory = char.inventory;
  finalAc +=
    sumModifierBonuses(char.modifiers ?? {}, "armor-class", inventory) +
    sumModifierBonuses(
      char.modifiers ?? {},
      wearingArmor ? "armored-armor-class" : "unarmored-armor-class",
      inventory
    );

  return finalAc;
}

const DEFAULT_WALKING_SPEED = 30;

/**
 * Walking speed in feet: the species' base speed (race.weightSpeeds.normal.walk), raised
 * to the highest "set innate-speed-walking" modifier (Wood Elf Fleet of Foot: 35), plus
 * speed bonuses. Matches the DDB web sheet (Wood Elf 35, Hill Dwarf 25; 2026-12-06).
 */
export function calculateWalkingSpeed(char: DdbCharacter): number {
  let base = char.race?.weightSpeeds?.normal?.walk || DEFAULT_WALKING_SPEED;
  for (const mod of activeModifiers(char.modifiers ?? {}, char.inventory)) {
    if (mod.type !== "set" || mod.subType !== "innate-speed-walking") continue;
    const value = modifierValue(mod);
    if (value != null && value > base) base = value;
  }

  const modifiers = char.modifiers ?? {};
  const bonus =
    sumModifierBonuses(modifiers, "speed", char.inventory) +
    sumModifierBonuses(modifiers, "unarmored-movement", char.inventory) +
    sumModifierBonuses(modifiers, "innate-speed-walking", char.inventory);
  return base + bonus;
}

/**
 * The character's modifiers as D&D Beyond applies them to a multiclass character: a class
 * modifier marked `availableToMulticlass: false` (saving throws, armor, weapons, skills)
 * counts only when it comes from a feature of the starting class. The web sheet of a
 * Rogue 3 / Wizard 3 / Cleric 1 / Warlock 1 shows DEX and INT saves only (2026-12-06).
 * A modifier whose feature is not found on any class is kept.
 */
export function multiclassAwareModifiers(char: DdbCharacter): Record<string, DdbModifier[]> {
  const modifiers = char.modifiers ?? {};
  const classes = char.classes ?? [];
  if (classes.length <= 1 || !Array.isArray(modifiers.class)) return modifiers;

  const featureIds = (cls: (typeof classes)[number]) =>
    (cls.classFeatures ?? []).map((f) => f.definition?.id).filter((id): id is number => typeof id === "number");
  const startingIds = new Set(classes.filter((c) => c.isStartingClass).flatMap(featureIds));
  const otherIds = new Set(classes.filter((c) => !c.isStartingClass).flatMap(featureIds));

  const classMods = modifiers.class.filter(
    (mod) =>
      mod.availableToMulticlass !== false ||
      startingIds.has(mod.componentId) ||
      !otherIds.has(mod.componentId)
  );
  return { ...modifiers, class: classMods };
}
