import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildServer } from "../../src/server.js";
import type { DdbClient } from "../../src/api/client.js";

// Every registered tool must carry MCP annotations, and a tool that reaches a write
// endpoint must never be advertised as read-only. The set of writers is derived from the
// source (which handler each tool calls, and which handlers call client.put/post/delete),
// then cross-checked against an explicit list so a new tool cannot slip through unreviewed.

const SRC = resolve(process.cwd(), "src");

/** The tools that change D&D Beyond state. Keep in sync with src/server.ts. */
const WRITE_TOOLS = new Set([
  "update_hp", "set_inspiration", "add_condition", "remove_condition", "update_spell_slots",
  "update_death_saves", "update_currency", "use_ability", "update_pact_magic", "long_rest",
  "short_rest", "cast_spell", "create_character", "delete_character", "add_class",
  "set_background", "set_background_choice", "set_class_feature_choice", "set_race_trait_choice",
  "set_feat_choice", "resolve_choices", "set_species", "set_ability_score", "update_character_name",
  "set_class_level", "set_ability_score_type", "set_starting_equipment_type", "add_inventory_items",
  "set_gold", "update_description", "set_subclass",
]);

/** tool name -> name of the handler function it calls, read from src/server.ts. */
function toolHandlers(): Map<string, string> {
  const source = readFileSync(join(SRC, "server.ts"), "utf-8");
  const starts = [...source.matchAll(/ {2}server\.tool\(\n {4}"([a-z_]+)",\n/g)];
  const handlers = new Map<string, string>();
  starts.forEach((m, i) => {
    const block = source.slice(m.index!, starts[i + 1]?.index ?? source.length);
    const handler = block.slice(block.indexOf("\n    async (")).match(/^\n {4}async \([^)]*\) =>\s*(\w+)\(/);
    if (handler) handlers.set(m[1], handler[1]);
  });
  return handlers;
}

/** Names of the functions in src/tools/*.ts that (transitively) write to D&D Beyond. */
function writingFunctions(): Set<string> {
  const bodies = new Map<string, string>();
  for (const file of readdirSync(join(SRC, "tools")).filter((f) => f.endsWith(".ts"))) {
    const source = readFileSync(join(SRC, "tools", file), "utf-8");
    const decls = [...source.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)];
    decls.forEach((m, i) => {
      bodies.set(m[1], source.slice(m.index!, decls[i + 1]?.index ?? source.length));
    });
  }
  // Direct writers: put/post/delete, or the GET-based rest endpoints (which change state).
  const writers = new Set<string>();
  for (const [name, body] of bodies) {
    if (/client\.(put|post|delete)\(/.test(body) || /ENDPOINTS\.character\.rest\./.test(body)) writers.add(name);
  }
  // Callers of writers are writers (a few passes reach the fixed point).
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of bodies) {
      if (writers.has(name)) continue;
      for (const writer of writers) {
        if (new RegExp(`\\b${writer}\\(`).test(body)) {
          writers.add(name);
          changed = true;
          break;
        }
      }
    }
  }
  return writers;
}

describe("MCP tool annotations", () => {
  let mcpClient: Client;
  let tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
  const originalFetch = global.fetch;

  beforeAll(async () => {
    // Listing tools must never touch the network; fail loudly if anything tries.
    global.fetch = vi.fn().mockRejectedValue(new Error("network access in test")) as unknown as typeof fetch;

    const fakeClient = {
      get: vi.fn(),
      getRaw: vi.fn(),
      put: vi.fn(),
      post: vi.fn(),
      delete: vi.fn(),
      invalidateCache: vi.fn(),
    } as unknown as DdbClient;

    const { server } = await buildServer({ client: fakeClient });
    const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    mcpClient = new Client({ name: "annotations-test", version: "1.0.0" }, { capabilities: {} });
    await mcpClient.connect(clientTransport);
    tools = (await mcpClient.listTools()).tools;
  });

  afterAll(async () => {
    global.fetch = originalFetch;
    await mcpClient.close();
  });

  it("registers tools, and each one has complete annotations", () => {
    expect(tools.length).toBeGreaterThan(50);
    for (const tool of tools) {
      const a = tool.annotations;
      expect(a, `${tool.name} has no annotations`).toBeDefined();
      expect(typeof a?.readOnlyHint, `${tool.name} readOnlyHint`).toBe("boolean");
      expect(typeof a?.openWorldHint, `${tool.name} openWorldHint`).toBe("boolean");
      if (a?.readOnlyHint === false) {
        expect(typeof a.destructiveHint, `${tool.name} destructiveHint`).toBe("boolean");
      }
    }
  });

  it("marks every read tool read-only and every write tool non-read-only", () => {
    const readOnlyNames = tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name);
    const writableNames = tools.filter((t) => t.annotations?.readOnlyHint === false).map((t) => t.name);

    expect(new Set(writableNames)).toEqual(WRITE_TOOLS);
    for (const name of readOnlyNames) expect(WRITE_TOOLS.has(name), name).toBe(false);
  });

  it("never marks a tool that reaches a write endpoint as read-only (derived from the source)", () => {
    const handlers = toolHandlers();
    const writers = writingFunctions();

    // Every registered tool was matched to its handler, so the derivation covers all of them.
    for (const tool of tools) expect(handlers.has(tool.name), `handler of ${tool.name}`).toBe(true);

    const derivedWriteTools = tools.filter((t) => writers.has(handlers.get(t.name)!)).map((t) => t.name);
    expect(derivedWriteTools.length).toBeGreaterThan(20);
    for (const name of derivedWriteTools) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations?.readOnlyHint, `${name} writes but is marked read-only`).toBe(false);
    }
    // The derivation can only miss writers hidden behind a helper it cannot see; it must not
    // find writers outside the reviewed list either.
    for (const name of derivedWriteTools) expect(WRITE_TOOLS.has(name), name).toBe(true);
  });

  it("flags removals, overwrites and rests as destructive and plain additions as not", () => {
    const byName = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const name of ["update_hp", "remove_condition", "delete_character", "long_rest", "set_gold", "update_currency"]) {
      expect(byName.get(name)?.destructiveHint, name).toBe(true);
    }
    for (const name of ["add_inventory_items", "create_character"]) {
      expect(byName.get(name)?.destructiveHint, name).toBe(false);
    }
    // add_condition can overwrite an Exhaustion level, add_class changes level/HP/features.
    for (const name of ["add_condition", "add_class"]) {
      expect(byName.get(name)?.destructiveHint, name).toBe(true);
    }
  });

  it("marks absolute setters idempotent and relative or additive writes not idempotent", () => {
    const byName = new Map(tools.map((t) => [t.name, t.annotations]));
    for (const name of ["set_gold", "set_inspiration", "update_spell_slots", "update_description", "add_condition", "remove_condition"]) {
      expect(byName.get(name)?.idempotentHint, name).toBe(true);
    }
    for (const name of ["update_hp", "update_currency", "use_ability", "cast_spell", "add_class", "add_inventory_items", "create_character"]) {
      expect(byName.get(name)?.idempotentHint, name).not.toBe(true);
    }
  });

  it("describes the condition ids from the single id table", () => {
    const add = tools.find((t) => t.name === "add_condition")!;
    expect(add.description).toContain("4=Exhaustion");
    expect(add.description).not.toContain("15=Exhaustion");
  });
});
