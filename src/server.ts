import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { TtlCache } from "./cache/lru.js";
import { CircuitBreaker, RateLimiter } from "./resilience/index.js";
import { DdbClient } from "./api/client.js";
import { registerAllPrompts } from "./prompts/index.js";
import { registerCharacterResources } from "./resources/character.js";
import { registerCampaignResources } from "./resources/campaign.js";
import { setupAuth, checkAuth } from "./tools/auth.js";
import {
  getCharacter,
  getDefinition,
  listCharacters,
  updateHp,
  updateSpellSlots,
  updateDeathSaves,
  updateCurrency,
  updatePactMagic,
  longRest,
  shortRest,
  castSpell,
  useAbility,
  createCharacter,
  deleteCharacter,
  addClass,
  setBackground,
  setBackgroundChoice,
  setClassFeatureChoice,
  setSubclass,
  setRaceTraitChoice,
  setFeatChoice,
  resolveChoices,
  setInspiration,
  addCondition,
  describeConditionIds,
  EXHAUSTION_CONDITION_ID,
  removeCondition,
  setSpecies,
  setAbilityScore,
  updateCharacterName,
  setClassLevel,
  setAbilityScoreType,
  setStartingEquipmentType,
  addInventoryItems,
  setGold,
  updateDescription,
} from "./tools/character.js";
import { listCampaigns, getCampaignCharacters } from "./tools/campaign.js";
import {
  searchSpells,
  getSpell,
  searchMonsters,
  getMonster,
  searchItems,
  getItem,
  listSources,
  searchFeats,
  getFeat,
  getCondition,
  searchClasses,
  getClass,
  searchSubclasses,
  getSubclass,
  searchRaces,
  getRace,
  searchBackgrounds,
  getBackground,
  searchClassFeatures,
  searchRacialTraits,
} from "./tools/reference.js";

/*
 * MCP tool annotations (idea and READ_ONLY/MUTATING split from jbeker/dndbeyond-mcp fed2331,
 * Jeremy Beker; the destructive/open-world values differ, see docs/PORTING-NOTES.md).
 *
 * - READ_ONLY: reads from D&D Beyond; it talks to an external service, so openWorldHint
 *   is true. READ_ONLY_LOCAL is the same without any request (setup_auth only prints help).
 * - WRITE_ADDITIVE: creates or adds something without overwriting existing state.
 * - WRITE_OVERWRITE: replaces or removes existing state (HP, slots, currency, choices,
 *   rests, removals, deletion), so destructiveHint is true.
 * - WRITE_IDEMPOTENT: WRITE_OVERWRITE for absolute setters that give the same result when
 *   repeated. add_condition (re-adding Exhaustion at another level overwrites the level) and
 *   add_class (changes level, HP, features; not repeatable) are marked destructive.
 * tests/integration/tool-annotations.test.ts keeps every registered tool annotated and
 * checks that tools reaching a write endpoint are never marked read-only.
 */
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const READ_ONLY_LOCAL: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE_ADDITIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };
const WRITE_OVERWRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
/** Absolute setters: repeating the same call leaves the sheet in the same state. */
const WRITE_IDEMPOTENT: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

/** Build a D&D Beyond API client with its own cache/circuit-breaker/rate-limiter. */
export function createDdbClient(): DdbClient {
  const cache = new TtlCache<unknown>(60_000); // 60s TTL
  const circuitBreaker = new CircuitBreaker(5, 30_000); // 5 failures, 30s cooldown
  const rateLimiter = new RateLimiter(2, 1000); // 2 req/sec
  return new DdbClient(cache, circuitBreaker, rateLimiter);
}

export interface BuildServerOptions {
  /** Reuse an existing client instead of building a fresh one. */
  client?: DdbClient;
}

/**
 * Build and fully register an MCP server (tools, resources, prompts) without
 * connecting it to any transport. `startServer` below connects it over stdio.
 */
export async function buildServer(
  opts: BuildServerOptions = {}
): Promise<{ server: McpServer; client: DdbClient }> {
  const client = opts.client ?? createDdbClient();

  // Create MCP server
  const server = new McpServer({
    name: "dndbeyond-mcp",
    version: "0.9.0-fork.1",
  });

  // Register all prompts
  registerAllPrompts(server);

  // Register all resources
  registerCharacterResources(server, client);
  registerCampaignResources(server, client);

  // Register auth tools
  server.tool(
    "setup_auth",
    "Shows how to configure your D&D Beyond CobaltSession cookie manually (no browser is opened and nothing is saved)",
    {},
    READ_ONLY_LOCAL,
    async () => setupAuth()
  );

  server.tool(
    "check_auth",
    "Check authentication status and verify if your D&D Beyond session is valid",
    {},
    READ_ONLY,
    async () => checkAuth(client)
  );

  // Register character read tools
  server.tool(
    "get_character",
    "Get character details by ID or name. Use 'detail' to control output: 'summary' (basic stats), 'sheet' (comprehensive with saves/skills/features, default), or 'full' (sheet + all definitions expanded, ~15-30KB).",
    {
      characterId: z.coerce.number().int().positive().optional().describe("The character ID"),
      characterName: z
        .string()
        .optional()
        .describe("The character name (case-insensitive search)"),
      detail: z
        .enum(["summary", "sheet", "full"])
        .optional()
        .describe("Detail level: 'summary', 'sheet' (default), or 'full'"),
    },
    READ_ONLY,
    async (params) =>
      getCharacter(client, {
        characterId: params.characterId,
        characterName: params.characterName,
        detail: params.detail,
      })
  );

  server.tool(
    "list_characters",
    "List all characters across all campaigns",
    {},
    READ_ONLY,
    async () => listCharacters(client)
  );

  server.tool(
    "get_definition",
    "Look up a specific feat, spell, class feature, racial trait, or item by name (partial match) *as granted to one character* — requires characterId or characterName, and only finds things that character actually has. For a character-independent compendium lookup (works without any character existing), use get_spell, get_feat, get_item, get_background, get_race, get_class, or get_subclass instead.",
    {
      characterId: z.coerce.number().int().positive().optional().describe("The character ID"),
      characterName: z
        .string()
        .optional()
        .describe("The character name (case-insensitive search)"),
      name: z
        .string()
        .describe(
          "Name to search for (case-insensitive partial match, e.g. 'hunter' finds Hunter's Mark)"
        ),
    },
    READ_ONLY,
    async (params) =>
      getDefinition(client, {
        characterId: params.characterId,
        characterName: params.characterName,
        name: params.name,
      })
  );

  // Register character write tools
  server.tool(
    "update_hp",
    "Update a character's hit points (positive = heal, negative = damage). Damage is taken from temporary HP first. Optionally set temporary HP (applied before the damage).",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      hpChange: z
        .coerce.number()
        .int()
        .describe("HP change (positive for healing, negative for damage)"),
      tempHp: z
        .coerce.number()
        .int()
        .min(0)
        .optional()
        .describe("Set temporary hit points to this value"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      updateHp(client, {
        characterId: params.characterId,
        hpChange: params.hpChange,
        tempHp: params.tempHp,
      })
  );

  server.tool(
    "set_inspiration",
    "Grant or remove inspiration on a character",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      inspiration: z.boolean().describe("true to grant inspiration, false to remove it"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setInspiration(client, {
        characterId: params.characterId,
        inspiration: params.inspiration,
      })
  );

  server.tool(
    "add_condition",
    `Apply a condition to a character. Condition IDs: ${describeConditionIds()} (Exhaustion takes a level 1-6)`,
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      conditionId: z.coerce.number().int().min(1).max(15).describe("Condition ID (1-15)"),
      level: z.coerce.number().int().min(1).max(6).optional().describe("Exhaustion level (1-6). Only used for Exhaustion (conditionId=" + EXHAUSTION_CONDITION_ID + ")."),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      addCondition(client, {
        characterId: params.characterId,
        conditionId: params.conditionId,
        level: params.level,
      })
  );

  server.tool(
    "remove_condition",
    `Remove a condition from a character. Condition IDs: ${describeConditionIds()}`,
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      conditionId: z.coerce.number().int().min(1).max(15).describe("Condition ID (1-15)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      removeCondition(client, {
        characterId: params.characterId,
        conditionId: params.conditionId,
      })
  );

  server.tool(
    "update_spell_slots",
    "Update used spell slots for a specific spell level",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      level: z.coerce.number().int().min(1).max(9).describe("Spell slot level (1-9)"),
      used: z.coerce.number().int().min(0).max(99).describe("Number of slots used at this level"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      updateSpellSlots(client, {
        characterId: params.characterId,
        level: params.level,
        used: params.used,
      })
  );

  server.tool(
    "update_death_saves",
    "Update death saving throw successes or failures",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      type: z
        .enum(["success", "failure"])
        .describe("Type of death save: 'success' or 'failure'"),
      count: z.coerce.number().int().min(0).max(3).describe("Number of successes or failures (0-3)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      updateDeathSaves(client, {
        characterId: params.characterId,
        type: params.type,
        count: params.count,
      })
  );

  server.tool(
    "update_currency",
    "Update a character's currency. Use 'delta' to add/spend (e.g., delta: 50 to add, delta: -10 to spend) or 'amount' to set an absolute value.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      currency: z
        .enum(["cp", "sp", "ep", "gp", "pp"])
        .describe("Currency type: cp, sp, ep, gp, or pp"),
      amount: z.coerce.number().int().min(0).max(1_000_000_000).optional().describe("Set currency to this exact amount"),
      delta: z.coerce.number().int().min(-1_000_000_000).max(1_000_000_000).optional().describe("Add (positive) or spend (negative) this many coins"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      updateCurrency(client, {
        characterId: params.characterId,
        currency: params.currency,
        amount: params.amount,
        delta: params.delta,
      })
  );

  server.tool(
    "use_ability",
    "Update uses of a limited-use ability (e.g., Favored Enemy, Dreadful Strike, Ki Points). Increments by 1 if 'uses' is not specified, or set exact count with 'uses'. Set uses to 0 to reset.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      abilityName: z
        .string()
        .describe(
          "Name of the ability (e.g., 'Hunter's Mark', 'Dreadful Strike')"
        ),
      uses: z
        .coerce.number()
        .optional()
        .describe(
          "Set exact number of uses expended. If omitted, increments current uses by 1."
        ),
    },
    WRITE_OVERWRITE,
    async (params) =>
      useAbility(client, {
        characterId: params.characterId,
        abilityName: params.abilityName,
        uses: params.uses,
      })
  );

  server.tool(
    "update_pact_magic",
    "Update used pact magic slots for a Warlock",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      used: z.coerce.number().int().min(0).max(99).describe("Number of pact magic slots used"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      updatePactMagic(client, {
        characterId: params.characterId,
        used: params.used,
      })
  );

  server.tool(
    "long_rest",
    "Perform a long rest: restores HP, spell slots, pact magic, limited-use abilities, hit dice, and death saves (server-side)",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      longRest(client, {
        characterId: params.characterId,
      })
  );

  server.tool(
    "short_rest",
    "Perform a short rest: resets pact magic and short-rest abilities (server-side). Spends no hit dice.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      shortRest(client, {
        characterId: params.characterId,
      })
  );

  server.tool(
    "cast_spell",
    "Cast a spell and automatically decrement the appropriate spell slot or pact magic slot. Supports upcasting.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      spellName: z.string().describe("Name of the spell to cast"),
      level: z
        .coerce.number()
        .optional()
        .describe("Cast at this level (for upcasting). Defaults to spell's base level."),
    },
    WRITE_OVERWRITE,
    async (params) =>
      castSpell(client, {
        characterId: params.characterId,
        spellName: params.spellName,
        level: params.level,
      })
  );

  // Register character creation/builder tools
  server.tool(
    "create_character",
    "Create a new D&D Beyond character. Standard build creates a blank character. Quick build creates one with a class and species pre-selected.",
    {
      method: z.enum(["standard", "quick"]).describe("Build method: 'standard' (blank) or 'quick' (pre-configured)"),
      classId: z.coerce.number().int().positive().optional().describe("Class ID for quick build. Use search_classes to find IDs. 2024 PHB: 2190875=Barbarian, 2190876=Bard, 2190877=Cleric, 2190878=Druid, 2190879=Fighter, 2190880=Monk, 2190881=Paladin, 2190882=Ranger, 2190883=Rogue, 2190884=Sorcerer, 2190885=Warlock, 2190886=Wizard"),
      entityRaceId: z.coerce.number().int().positive().optional().describe("Race entity ID for quick build"),
      entityRaceTypeId: z.coerce.number().int().positive().optional().describe("Race entity type ID for quick build"),
    },
    WRITE_ADDITIVE,
    async (params) =>
      createCharacter(client, {
        method: params.method,
        classId: params.classId,
        entityRaceId: params.entityRaceId,
        entityRaceTypeId: params.entityRaceTypeId,
      })
  );

  server.tool(
    "delete_character",
    "Permanently delete a character from D&D Beyond",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID to delete"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      deleteCharacter(client, {
        characterId: params.characterId,
      })
  );

  server.tool(
    "add_class",
    "Add a class to a character at a specified level. classId (the class definition id) is shown as (id N) in search_classes / get_class.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      classId: z.coerce.number().int().positive().describe("Class definition ID, shown as (id N) in search_classes / get_class. 2024 PHB: 2190875=Barbarian, 2190876=Bard, 2190877=Cleric, 2190878=Druid, 2190879=Fighter, 2190880=Monk, 2190881=Paladin, 2190882=Ranger, 2190883=Rogue, 2190884=Sorcerer, 2190885=Warlock, 2190886=Wizard"),
      level: z.coerce.number().int().min(1).max(20).describe("Class level to set"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      addClass(client, {
        characterId: params.characterId,
        classId: params.classId,
        level: params.level,
      })
  );

  server.tool(
    "set_background",
    "Set a character's background. backgroundId is shown as (id N) in search_backgrounds / get_background.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      backgroundId: z.coerce.number().int().positive().describe("Background ID, shown as (id N) in search_backgrounds / get_background"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setBackground(client, {
        characterId: params.characterId,
        backgroundId: params.backgroundId,
      })
  );

  server.tool(
    "set_background_choice",
    "Configure a background proficiency or equipment choice. type, choiceKey and the option ids (choiceValue) are listed under 'Builder ids', Pending choices, in get_character (also reported by resolve_choices).",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      type: z.coerce.number().int().describe("Choice type"),
      choiceKey: z.string().describe("Choice key identifier"),
      choiceValue: z.coerce.number().int().describe("Selected choice value"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setBackgroundChoice(client, {
        characterId: params.characterId,
        type: params.type,
        choiceKey: params.choiceKey,
        choiceValue: params.choiceValue,
      })
  );

  server.tool(
    "set_class_feature_choice",
    "Resolve a class feature choice (e.g., warlock invocation, fighting style). Every pending choice with classId, classFeatureId, classMappingId, type, choiceKey and option ids is listed under 'Builder ids' in get_character. For the subclass (type 7) use set_subclass.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      classId: z.coerce.number().int().positive().describe("The class definition ID"),
      classFeatureId: z.coerce.number().int().positive().describe("The class feature component ID"),
      classMappingId: z.coerce.number().int().positive().describe("The character's class mapping ID"),
      type: z.coerce.number().int().describe("Choice type from the choice object"),
      choiceKey: z.string().describe("Choice key identifier from the choice object"),
      choiceValue: z.coerce.number().int().describe("Selected option ID"),
      parentChoiceId: z.coerce.number().int().positive().optional().describe("Parent choice ID (for nested choices)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setClassFeatureChoice(client, {
        characterId: params.characterId,
        classId: params.classId,
        classFeatureId: params.classFeatureId,
        classMappingId: params.classMappingId,
        type: params.type,
        choiceKey: params.choiceKey,
        choiceValue: params.choiceValue,
        parentChoiceId: params.parentChoiceId,
      })
  );

  server.tool(
    "set_subclass",
    "Choose a class's subclass (e.g. Oath of Devotion). subclassId is shown as (id N) in search_subclasses / get_subclass. D&D Beyond stores this as the class's subclass feature choice, so the class must have reached its subclass level (see get_character Pending choices). Validates the id against the class's subclass list first.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      subclassId: z.coerce.number().int().positive().describe("Subclass definition ID, shown as (id N) in search_subclasses / get_subclass"),
      classMappingId: z.coerce.number().int().positive().optional().describe("The character's class mapping ID (Builder ids in get_character); only needed when several classes offer a subclass"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setSubclass(client, {
        characterId: params.characterId,
        subclassId: params.subclassId,
        classMappingId: params.classMappingId,
      })
  );

  server.tool(
    "set_race_trait_choice",
    "Resolve a race/species trait choice (e.g., giant ancestry, ability score increase, language). Every pending choice with racialTraitId, type, choiceKey and option ids is listed under 'Builder ids' in get_character.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      racialTraitId: z.coerce.number().int().positive().describe("The racial trait component ID"),
      type: z.coerce.number().int().describe("Choice type from the choice object"),
      choiceKey: z.string().describe("Choice key identifier from the choice object"),
      choiceValue: z.coerce.number().int().describe("Selected option ID"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setRaceTraitChoice(client, {
        characterId: params.characterId,
        racialTraitId: params.racialTraitId,
        type: params.type,
        choiceKey: params.choiceKey,
        choiceValue: params.choiceValue,
      })
  );

  server.tool(
    "set_feat_choice",
    "Resolve a feat choice (e.g., ability score increase option on an origin feat). Every pending choice with featId, type, choiceKey and option ids is listed under 'Builder ids' in get_character.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      featId: z.coerce.number().int().positive().describe("The feat component ID"),
      type: z.coerce.number().int().describe("Choice type from the choice object"),
      choiceKey: z.string().describe("Choice key identifier from the choice object"),
      choiceValue: z.coerce.number().int().describe("Selected option ID"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setFeatChoice(client, {
        characterId: params.characterId,
        featId: params.featId,
        type: params.type,
        choiceKey: params.choiceKey,
        choiceValue: params.choiceValue,
      })
  );

  server.tool(
    "resolve_choices",
    "Auto-resolve only the unambiguous builder choices (single valid option, ability score increases that stay at or under 20, skill/tool/language slots); skips boons/threads/runestones, feats, and spells above the castable level. Never changes the ability-score method. Returns an itemised list of what was picked and what is left unresolved (choice key + option ids) for set_*_choice.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
    },
    WRITE_OVERWRITE,
    async (params) =>
      resolveChoices(client, {
        characterId: params.characterId,
      })
  );

  server.tool(
    "set_species",
    "Set a character's species (race). entityRaceId and entityRaceTypeId are shown in search_races / get_race.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      entityRaceId: z.coerce.number().int().positive().describe("entityRaceId, shown in search_races / get_race"),
      entityRaceTypeId: z.coerce.number().int().positive().describe("entityRaceTypeId, shown in search_races / get_race"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setSpecies(client, {
        characterId: params.characterId,
        entityRaceId: params.entityRaceId,
        entityRaceTypeId: params.entityRaceTypeId,
      })
  );

  server.tool(
    "set_ability_score",
    "Set an ability score value for a character. statId: 1=STR, 2=DEX, 3=CON, 4=INT, 5=WIS, 6=CHA. type chooses which value is written: 1=base score (default; species/background bonuses are added on top), 2=other bonus, 3=override (replaces the final score and hides all bonuses). The generation method (standard array / rolled / point buy) is set with set_ability_score_type, not here.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      statId: z.coerce.number().int().min(1).max(6).describe("Ability stat ID (1=STR, 2=DEX, 3=CON, 4=INT, 5=WIS, 6=CHA)"),
      type: z.coerce.number().int().min(1).max(3).default(1).describe("Which value to write: 1=base score (default), 2=other bonus, 3=override score"),
      value: z.coerce.number().int().min(1).max(30).describe("The ability score value"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setAbilityScore(client, {
        characterId: params.characterId,
        statId: params.statId,
        type: params.type,
        value: params.value,
      })
  );

  server.tool(
    "update_character_name",
    "Set or change a character's name",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      name: z.string().describe("The new character name"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      updateCharacterName(client, {
        characterId: params.characterId,
        name: params.name,
      })
  );

  server.tool(
    "set_class_level",
    "Set a character's class level. Requires classId (class definition id, see search_classes) and classMappingId (the character's own class id): both are listed under 'Builder ids' in get_character.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      classId: z.coerce.number().int().positive().describe("The class definition ID (Builder ids in get_character, or search_classes)"),
      classMappingId: z.coerce.number().int().positive().describe("The character's class mapping ID (classMappingId under Builder ids in get_character)"),
      level: z.coerce.number().int().min(1).max(20).describe("The level to set (1-20)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setClassLevel(client, {
        characterId: params.characterId,
        classId: params.classId,
        classMappingId: params.classMappingId,
        level: params.level,
      })
  );

  server.tool(
    "set_ability_score_type",
    "Set the ability score generation method for a character. Must be set before assigning ability scores on standard-build characters.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      abilityScoreType: z.coerce.number().int().min(1).max(3).describe("1 = Standard Array, 2 = Rolled, 3 = Point Buy"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setAbilityScoreType(client, {
        characterId: params.characterId,
        abilityScoreType: params.abilityScoreType,
      })
  );

  server.tool(
    "set_starting_equipment_type",
    "Set the starting equipment type for a character during creation",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      startingEquipmentType: z.coerce.number().int().min(1).max(3).describe("Starting equipment type (1 = Normal, 3 = Equipment)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setStartingEquipmentType(client, {
        characterId: params.characterId,
        startingEquipmentType: params.startingEquipmentType,
      })
  );

  server.tool(
    "add_inventory_items",
    "Add items to a character's inventory. Item entity types: 1782728300 = weapon, 2103445194 = gear/equipment.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      equipment: z.array(z.object({
        entityId: z.coerce.number().int().positive().describe("Item entity ID"),
        entityTypeId: z.coerce.number().int().positive().describe("Item entity type ID (1782728300=weapon, 2103445194=gear)"),
        quantity: z.coerce.number().int().min(1).max(10_000).describe("Quantity to add"),
      })).describe("Array of items to add"),
    },
    WRITE_ADDITIVE,
    async (params) =>
      addInventoryItems(client, {
        characterId: params.characterId,
        equipment: params.equipment,
      })
  );

  server.tool(
    "set_gold",
    "Set the gold amount on a character (used during character creation for starting gold)",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      amount: z.coerce.number().int().min(0).max(1_000_000_000).describe("Gold amount to set"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      setGold(client, {
        characterId: params.characterId,
        amount: params.amount,
      })
  );

  server.tool(
    "update_description",
    "Update a character description field. Fields: alignment (alignmentId number), lifestyle (lifestyleId number), faith, hair, skin, eyes, height, weight, age, gender, personalityTraits, ideals, bonds, flaws, backstory, otherNotes, allies, organizations, enemies.",
    {
      characterId: z.coerce.number().int().positive().describe("The character ID"),
      field: z.string().describe("Description field name (e.g., 'alignment', 'backstory', 'hair')"),
      value: z.union([z.string(), z.coerce.number()]).describe("Value to set (string for text fields, number for alignment/lifestyle IDs)"),
    },
    WRITE_IDEMPOTENT,
    async (params) =>
      updateDescription(client, {
        characterId: params.characterId,
        field: params.field,
        value: params.value,
      })
  );

  // Register campaign tools
  server.tool(
    "list_campaigns",
    "List all active campaigns with DM and player count",
    {},
    READ_ONLY,
    async () => listCampaigns(client)
  );

  server.tool(
    "get_campaign_characters",
    "Get the party roster for a specific campaign",
    {
      campaignId: z.coerce.number().int().positive().describe("The campaign ID"),
    },
    READ_ONLY,
    async (params) =>
      getCampaignCharacters(client, {
        campaignId: params.campaignId,
      })
  );

  // A rules edition selector shared by every entity that can have both a 2014
  // ("legacy") and 2024 ("current") variant.
  const editionParam = z
    .enum(["2014", "2024"])
    .optional()
    .describe("Rules edition to prefer: 2024 (current) or 2014 (legacy). Collapses cross-edition duplicates / selects the matching variant when both exist.");

  // Unlocks content a campaign's DM shared with this account but the account
  // doesn't own outright (e.g. a subclass from a sourcebook only the DM
  // owns) — distinct from the account's normal owned-content view. Shared by
  // every reference tool whose underlying endpoint supports it. Use
  // list_campaigns to find valid IDs.
  const campaignIdParam = z.coerce
    .number()
    .optional()
    .describe("Campaign ID to also include content shared with that campaign but not owned by this account (e.g. a subclass from a sourcebook only the DM owns). Use list_campaigns to find IDs.");

  // Register reference tools - spells
  server.tool(
    "search_spells",
    "Search the full spell compendium by name, level, school, concentration, or ritual",
    {
      name: z.string().optional().describe("Spell name (partial match)"),
      level: z.coerce.number().int().min(0).max(9).optional().describe("Spell level (0-9, 0=cantrip)"),
      school: z
        .string()
        .optional()
        .describe("School of magic (e.g., evocation, abjuration)"),
      concentration: z.boolean().optional().describe("Requires concentration"),
      ritual: z.boolean().optional().describe("Can be cast as ritual"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchSpells(client, {
        name: params.name,
        level: params.level,
        school: params.school,
        concentration: params.concentration,
        ritual: params.ritual,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_spell",
    "Get full details for a specific spell by name from the compendium",
    {
      spellName: z.string().describe("The spell name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getSpell(client, { spellName: params.spellName, edition: params.edition, campaignId: params.campaignId })
  );

  // Register reference tools - monsters
  server.tool(
    "search_monsters",
    "Search for monsters by name, CR, type, or size. Supports pagination and homebrew. CR/type/size filters scan the whole monster index (can take a few seconds); at most 50 rows are shown with a note on how many more match, so narrow the filter if needed.",
    {
      name: z.string().optional().describe("Monster name (partial match)"),
      cr: z.coerce.number().min(0).max(30).optional().describe("Challenge Rating"),
      type: z
        .string()
        .optional()
        .describe("Monster type (e.g., dragon, undead, humanoid)"),
      size: z
        .string()
        .optional()
        .describe("Size (tiny, small, medium, large, huge, gargantuan)"),
      page: z.coerce.number().int().min(1).max(10_000).optional().describe("Page number (default: 1, 20 results per page)"),
      showHomebrew: z.boolean().optional().describe("Include homebrew monsters"),
      source: z
        .string()
        .optional()
        .describe("Source book name (e.g., 'Monster Manual', 'Volo's Guide')"),
      edition: z
        .enum(["2014", "2024"])
        .optional()
        .describe("Rules edition to prefer: 2024 (current) or 2014 (legacy). Collapses cross-edition duplicates."),
    },
    READ_ONLY,
    async (params) =>
      searchMonsters(client, {
        name: params.name,
        cr: params.cr,
        type: params.type,
        size: params.size,
        page: params.page,
        showHomebrew: params.showHomebrew,
        source: params.source,
        edition: params.edition,
      })
  );

  server.tool(
    "get_monster",
    "Get full stat block for a specific monster by name",
    {
      monsterName: z.string().describe("The monster name"),
      edition: z
        .enum(["2014", "2024"])
        .optional()
        .describe("Rules edition to prefer: 2024 (current) or 2014 (legacy). Selects the matching variant when both exist."),
    },
    READ_ONLY,
    async (params) =>
      getMonster(client, {
        monsterName: params.monsterName,
        edition: params.edition,
      })
  );

  // Register reference tools - items
  server.tool(
    "search_items",
    "Search for magic items by name, rarity, or type",
    {
      name: z.string().optional().describe("Item name (partial match)"),
      rarity: z
        .string()
        .optional()
        .describe(
          "Rarity (common, uncommon, rare, very rare, legendary, artifact)"
        ),
      type: z
        .string()
        .optional()
        .describe("Item type (weapon, armor, potion, ring, etc.)"),
      source: z.string().optional().describe("Source book name (e.g., 'Dungeon Master\\'s Guide')"),
      page: z.coerce.number().int().min(1).max(10_000).optional().describe("Page number (default: 1, 30 results per page)"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchItems(client, {
        name: params.name,
        rarity: params.rarity,
        type: params.type,
        source: params.source,
        page: params.page,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_item",
    "Get full details for a specific magic item by name",
    {
      itemName: z.string().describe("The item name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getItem(client, {
        itemName: params.itemName,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "list_sources",
    "List source books (id, short name, full title, category) as paged JSON {total, page, pages, limit, ownershipKnown, sources}. Each source has an `owned` flag only when D&D Beyond's config provides ownership data.",
    {
      nameFilter: z.string().optional().describe("Filter to source names containing this text (partial match, case-insensitive) — the full unfiltered list can be very large."),
      page: z.coerce.number().int().min(1).optional().describe("Page number (default 1)."),
      limit: z.coerce.number().int().min(1).max(200).optional().describe("Sources per page (default 50, max 200)."),
    },
    READ_ONLY,
    async (params) => listSources(client, params.nameFilter, { page: params.page, limit: params.limit }),
  );

  // Register reference tools - feats
  server.tool(
    "search_feats",
    "Search for feats by name",
    {
      name: z.string().optional().describe("Feat name (partial match)"),
      prerequisite: z.string().optional().describe("Prerequisite text to filter by (e.g., 'Strength 13')"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchFeats(client, {
        name: params.name,
        prerequisite: params.prerequisite,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_feat",
    "Get full details for a specific feat by name",
    {
      featName: z.string().describe("The feat name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getFeat(client, {
        featName: params.featName,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - conditions
  server.tool(
    "get_condition",
    "Get rules text for a specific condition",
    {
      conditionName: z
        .string()
        .describe("The condition name (e.g., blinded, charmed, frightened)"),
      edition: z
        .enum(["2014", "2024"])
        .optional()
        .describe("Rules edition: 2024 (current) or 2014 (legacy). Defaults to 2024 (current)."),
    },
    READ_ONLY,
    async (params) =>
      getCondition(client, {
        conditionName: params.conditionName,
        edition: params.edition,
      })
  );

  // Register reference tools - classes
  server.tool(
    "search_classes",
    "Search for base character classes by name (e.g. 'Paladin', 'Wizard'). For subclasses (e.g. 'Oath of Glory'), use search_subclasses or get_subclass instead.",
    {
      className: z.string().optional().describe("Class name (partial match)"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchClasses(client, {
        className: params.className,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_class",
    "Get full details for a specific class, including its level-by-level class features. Useful for comparing how a class changed between the 2014 and 2024 rules.",
    {
      className: z.string().describe("The class name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getClass(client, {
        className: params.className,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - subclasses. Character-independent: works
  // without any character on the roster having the subclass, and always
  // returns the full level progression regardless of any character's level.
  server.tool(
    "search_subclasses",
    "Search for subclasses by name and/or parent class (e.g. className: 'Paladin' lists every Paladin oath; name: 'Glory' finds Oath of Glory without knowing its class). If a subclass isn't found and the account doesn't own its sourcebook, pass campaignId when it's shared via a campaign.",
    {
      name: z.string().optional().describe("Subclass name (partial match)"),
      className: z.string().optional().describe("Parent class name to filter by (e.g., 'Paladin'). Omitting this searches every class and is slower on a cold cache."),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchSubclasses(client, {
        name: params.name,
        className: params.className,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_subclass",
    "Get full details for a specific subclass — its own level-by-level features (e.g. all of a Paladin oath's features from level 3 through 20), independent of any character. Works even if no character on the roster has this subclass, and isn't capped by any character's current level. Useful for comparing how a subclass changed between the 2014 and 2024 rules. If the subclass's sourcebook isn't owned by the account but was shared via a campaign, pass campaignId.",
    {
      subclassName: z.string().describe("The subclass name (e.g. 'Oath of Glory')"),
      className: z.string().optional().describe("Parent class name to disambiguate (e.g., 'Paladin'). Recommended for speed — omitting it searches every class."),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getSubclass(client, {
        subclassName: params.subclassName,
        className: params.className,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - races
  server.tool(
    "search_races",
    "Search for character races by name (called 'species' in the 2024 rules)",
    {
      name: z.string().optional().describe("Race/species name (partial match)"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchRaces(client, {
        name: params.name,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_race",
    "Get full details for a specific race/species by name, including its racial traits",
    {
      raceName: z.string().describe("The race/species name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getRace(client, {
        raceName: params.raceName,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - backgrounds
  server.tool(
    "search_backgrounds",
    "Search for character backgrounds by name",
    {
      name: z.string().optional().describe("Background name (partial match)"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchBackgrounds(client, {
        name: params.name,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  server.tool(
    "get_background",
    "Get full details for a specific background by name, including ability score choices, proficiencies, and its granted feature",
    {
      backgroundName: z.string().describe("The background name"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      getBackground(client, {
        backgroundName: params.backgroundName,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - class features
  server.tool(
    "search_class_features",
    "Search for class features by name, class, or level",
    {
      name: z.string().optional().describe("Feature name (partial match)"),
      className: z.string().optional().describe("Class name to filter by (e.g., 'Fighter', 'Wizard'). Omitting this searches every class and is slower on a cold cache."),
      level: z.coerce.number().int().min(1).max(20).optional().describe("Class level requirement"),
      edition: editionParam,
      campaignId: campaignIdParam,
    },
    READ_ONLY,
    async (params) =>
      searchClassFeatures(client, {
        name: params.name,
        className: params.className,
        level: params.level,
        edition: params.edition,
        campaignId: params.campaignId,
      })
  );

  // Register reference tools - racial traits
  server.tool(
    "search_racial_traits",
    "Search for racial traits by name or race",
    {
      name: z.string().optional().describe("Trait name (partial match)"),
      raceName: z.string().optional().describe("Race name to filter by (e.g., 'Elf', 'Dwarf')"),
      edition: editionParam,
    },
    READ_ONLY,
    async (params) =>
      searchRacialTraits(client, {
        name: params.name,
        raceName: params.raceName,
        edition: params.edition,
      })
  );

  return { server, client };
}

/** Connect the full (read+write) server to stdio -- what dndtools, and any other
 *  local MCP client, spawns today. Unchanged from before `buildServer` was extracted. */
export async function startServer(): Promise<void> {
  const { server } = await buildServer();

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Handle graceful shutdown
  const shutdown = async () => {
    console.error("dndbeyond-mcp: shutting down...");
    await server.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.error("dndbeyond-mcp: server running");
}
