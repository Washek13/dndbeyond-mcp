export interface DdbCharacter {
  id: number;
  readonlyUrl: string;
  name: string;
  race: DdbRace | null;
  classes: DdbClass[];
  background: DdbBackground;
  stats: DdbAbilityScore[];
  bonusStats: DdbAbilityScore[];
  overrideStats: DdbAbilityScore[];
  baseHitPoints: number;
  bonusHitPoints: number | null;
  overrideHitPoints: number | null;
  removedHitPoints: number;
  temporaryHitPoints: number;
  currentXp: number;
  alignmentId: number;
  lifestyleId: number;
  currencies: DdbCurrencies;
  spells: DdbSpellsContainer;
  inventory: DdbInventoryItem[];
  deathSaves: DdbDeathSaves;
  traits: DdbTraits;
  preferences: Record<string, unknown>;
  configuration: Record<string, unknown>;
  actions: Record<string, DdbAction[]>;
  modifiers: Record<string, DdbModifier[]>;
  campaign: { id: number; name: string } | null;
  feats: DdbFeat[];
  notes: DdbNotes;
  level?: number;
  inspiration?: boolean;
  /** Active conditions; `level` only matters for Exhaustion. */
  conditions?: Array<{ id: number; level?: number | null }> | null;
  gender?: string | null;
  age?: number | string | null;
  hair?: string | null;
  eyes?: string | null;
  skin?: string | null;
  height?: string | null;
  weight?: number | string | null;
  /**
   * Older payloads: one object. character-service v5: one row per pact slot level, with
   * `available` often 0 (see utils/character-spell-slots.ts).
   */
  pactMagic?:
    | { level: number; used: number; available: number }
    | Array<{ level: number; used: number; available: number }>
    | null;
  spellSlots?: Array<{
    level: number;
    used: number;
    available: number;
  }>;
  hitDiceUsed?: number;
  classSpells?: DdbClassSpellGroup[];
  /**
   * Subclass spells (Circle of the Moon Spells, Domain Spells, ...). Not part of the DDB
   * payload: filled in by withSubclassSpells() from the always-prepared endpoint.
   */
  subclassSpells?: DdbSpell[];
}

export interface DdbRace {
  fullName: string;
  baseRaceName: string;
  isHomebrew: boolean;
  racialTraits: DdbRacialTrait[];
  /** Base speeds of the species; `normal.walk` is 25 for a Hill Dwarf, 30 for most. */
  weightSpeeds?: { normal?: { walk?: number; fly?: number; burrow?: number; swim?: number; climb?: number } } | null;
}

export interface DdbClass {
  id: number;
  definition: {
    id: number;
    name: string;
    canCastSpells?: boolean;
    spellRules?: DdbSpellRules | null;
    /** 1 = prepares spells (Druid, Cleric, Wizard); null = knows a fixed list (Warlock, Bard). */
    spellPrepareType?: number | null;
  };
  subclassDefinition: {
    id?: number;
    name: string;
    canCastSpells?: boolean;
    classFeatures: DdbClassFeature[];
  } | null;
  level: number;
  isStartingClass: boolean;
  classFeatures: DdbClassFeature[];
}

export interface DdbSpellRules {
  multiClassSpellSlotDivisor: number;
  /** 1 = round down, 2 = round up */
  multiClassSpellSlotRounding: number;
  /** Indexed by class level; each entry lists slot counts for spell levels 1-9. */
  levelSpellSlots: number[][];
}

export interface DdbBackground {
  definition: {
    name: string;
    description: string;
    featureName: string | null;
    featureDescription: string | null;
    snippet: string | null;
    skillProficienciesDescription: string | null;
    toolProficienciesDescription: string | null;
    equipmentDescription: string | null;
  } | null;
}

export interface DdbAbilityScore {
  id: number; // 1=STR, 2=DEX, 3=CON, 4=INT, 5=WIS, 6=CHA
  value: number | null;
}

export interface DdbCurrencies {
  cp: number;
  sp: number;
  ep: number;
  gp: number;
  pp: number;
}

export interface DdbSpellsContainer {
  race: DdbSpell[] | null;
  class: DdbSpell[] | null;
  background: DdbSpell[] | null;
  item: DdbSpell[] | null;
  feat: DdbSpell[] | null;
}

export interface DdbClassSpellGroup {
  characterClassId: number;
  spells: DdbSpell[] | null;
}

export interface DdbSpell {
  id: number;
  definition: {
    name: string;
    level: number;
    school: string;
    description: string;
    range: {
      origin: string;
      rangeValue: number | null;
      aoeType: string | null;
      aoeValue: number | null;
    } | null;
    duration: {
      durationInterval: number | null;
      durationUnit: string | null; // "Hour", "Minute", etc.
      durationType: string; // "Concentration" or "Time"
    } | null;
    activation: {
      activationTime: number;
      activationType: number; // 1=Action, 3=Bonus Action, 6=Reaction
    } | null;
    components: number[] | null; // 1=V, 2=S, 3=M
    componentsDescription: string | null;
    concentration: boolean;
    ritual: boolean;
    isLegacy?: boolean; // true = 2014 (legacy) content; false = 2024
    sourceId?: number;
  };
  prepared: boolean;
  alwaysPrepared: boolean;
  /** True for spells on the character's known list (DDB's `classSpells`). */
  countsAsKnownSpell?: boolean;
  usesSpellSlot: boolean;
}

export interface DdbInventoryItem {
  id: number;
  definition: {
    /** Item definition id; item modifiers reference it through their componentId. */
    id?: number;
    name: string;
    description: string;
    type: string;
    rarity: string;
    weight: number;
    cost: number | null;
    isHomebrew: boolean;
    armorClass?: number | null;
    /** 1 = light, 2 = medium, 3 = heavy, 4 = shield. More reliable than `type`, which DDB often leaves empty. */
    armorTypeId?: number | null;
    filterType?: string;
    stackable?: boolean;
  };
  equipped: boolean;
  isAttuned?: boolean;
  quantity: number;
}

export interface DdbDeathSaves {
  failCount: number | null;
  successCount: number | null;
  isStabilized: boolean;
}

export interface DdbTraits {
  personalityTraits: string | null;
  ideals: string | null;
  bonds: string | null;
  flaws: string | null;
  appearance: string | null;
}

export interface DdbLimitedUse {
  maxUses: number;
  numberUsed: number;
  resetType: number; // 1 = Short Rest, 2 = Long Rest (verified live 2026-12-06: Arcane Recovery is 2)
  resetTypeDescription: string;
}

export interface DdbAction {
  id: number;
  entityTypeId: number;
  name: string;
  componentId: number;
  componentTypeId: number;
  limitedUse: DdbLimitedUse | null;
}

export interface DdbModifier {
  id: string | number;
  type: string;
  subType: string;
  value: number | null;
  fixedValue?: number | null;
  requiresAttunement?: boolean;
  /** Ability (1-6) whose modifier is the value, e.g. CON for Barbarian Unarmored Defense. */
  statId?: number | null;
  friendlyTypeName: string;
  friendlySubtypeName: string;
  componentId: number;
  componentTypeId: number;
  /** false: granted only when the feature belongs to the starting class (class saves, most proficiencies). */
  availableToMulticlass?: boolean | null;
}

export interface DdbFeat {
  definition: {
    name: string;
    description: string;
    snippet: string | null;
    prerequisite: string | null;
  };
  componentId: number;
  componentTypeId: number;
}

export interface DdbClassFeature {
  // Class features nest under .definition; subclass features are flat
  definition?: {
    /** Matches DdbModifier.componentId of the modifiers this feature grants. */
    id?: number;
    name: string;
    requiredLevel: number;
    description: string;
    snippet: string | null;
  };
  // Flat fields (subclass features)
  name?: string;
  requiredLevel?: number;
  description?: string;
}

export interface DdbRacialTrait {
  definition: {
    name: string;
    description: string;
    snippet: string | null;
  };
}

export interface DdbNotes {
  personalPossessions: string | null;
  backstory: string | null;
  otherNotes: string | null;
  allies: string | null;
  organizations: string | null;
}

export interface CharacterSummary {
  id: number;
  name: string;
  race: string;
  classes: string;
  level: number;
  hp: { current: number; max: number; temp: number };
  ac: number;
  campaignName: string | null;
}
