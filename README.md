# dndbeyond-mcp (konsolidovaný fork)

MCP server (Model Context Protocol) pro D&D Beyond: dává Claudovi (a jiným MCP klientům) přístup k vašim postavám, kampaním a referenčním datům (kouzla, příšery, předměty, třídy, rasy, ...).

> ## VAROVÁNÍ: neoficiální projekt
>
> - Server používá **neoficiální, reverzně zjištěná API** D&D Beyond. Nejde o veřejné ani podporované rozhraní.
> - Použití **může porušovat Podmínky služby (Terms of Service) D&D Beyond**. Používáte ho **na vlastní riziko**, jen s **vlastním účtem a vlastním obsahem**.
> - API se může **kdykoli změnit nebo přestat fungovat**.
> - Projekt **nemá žádnou souvislost** s D&D Beyond ani Wizards of the Coast, není jimi schválen ani podporován.

## Co to je

Nezávislý, auditovaný **konsolidační fork** projektu [AlexWorland/dndbeyond-mcp](https://github.com/AlexWorland/dndbeyond-mcp) (neudržovaný). Základem je fork dmjohnston89, doplněný o opravy z dalších forků. Přesný původ změn a autorství najdete v:

- [NOTICE.md](NOTICE.md): přehled forků a poděkování,
- [docs/PORTING-NOTES.md](docs/PORTING-NOTES.md): co bylo odkud převzato a proč,
- [AUDIT.md](AUDIT.md): výsledky auditu.

Server komunikuje **pouze přes stdio** (žádný HTTP server, žádné otevírání prohlížeče). Přihlášení je ruční: vložíte svou cookie do konfiguračního souboru.

## Instalace ze zdrojů

Balíček se nepublikuje na npm, staví se lokálně (Node.js >= 20):

```bash
git clone <URL-VASEHO-REPOZITARE> dndbeyond-mcp   # nebo použijte už existující lokální kopii
cd dndbeyond-mcp
npm ci --ignore-scripts
npm run build      # TypeScript -> dist/
npm test           # volitelné: spustí testy (vitest)
```

> Repozitář nemá nastavený žádný git remote, proto je v `git clone` zástupná adresa.

Registrace v Claude Code (uživatelský rozsah):

```bash
claude mcp add --scope user ddb -- node /absolute/path/to/dndbeyond-mcp/dist/index.js
```

Po změně kódu je potřeba znovu spustit `npm run build`.

## Konfigurace přihlášení (ruční)

Server soubor pouze **čte**, nikdy do něj nezapisuje.

1. Přihlaste se v prohlížeči na <https://www.dndbeyond.com>.
2. Otevřete vývojářské nástroje (F12 nebo Cmd+Option+I) a najděte cookies:
   - Chrome/Edge: záložka **Application** > **Storage** > **Cookies** > `https://www.dndbeyond.com`,
   - Firefox: záložka **Storage** > **Cookies**,
   - Safari: Develop > Show Web Inspector > **Storage** > **Cookies**.
3. Najděte cookie s názvem **`CobaltSession`** a zkopírujte její **Value**.
4. Vytvořte adresář a soubor s omezenými právy:

```bash
mkdir -p ~/.dndbeyond-mcp && chmod 700 ~/.dndbeyond-mcp
$EDITOR ~/.dndbeyond-mcp/config.json
chmod 600 ~/.dndbeyond-mcp/config.json
```

5. Obsah `config.json` (zástupné hodnoty nahraďte svou cookie):

```json
{
  "cobaltSession": "VLOZTE-SEM-HODNOTU-COOKIE-CobaltSession",
  "cookies": [
    { "name": "CobaltSession", "value": "VLOZTE-SEM-HODNOTU-COOKIE-CobaltSession" }
  ]
}
```

Schéma podle `src/api/auth.ts`:

- `cobaltSession` (string): stačí samotné toto pole; server z něj sestaví cookie `CobaltSession`.
- `cookies` (pole objektů `{ "name", "value" }`): pokud je neprázdné, použije se místo `cobaltSession` a odešle se celé. Volitelně sem lze přidat např. cookie `User.ID` (číselné ID uživatele); jinak se ID čte z tokenu.
- `savedAt` (string): volitelné, server ho nepoužívá k ničemu důležitému.
- Pokud JSON nejde přečíst, server se tváří, jako by cookie chyběla (obsah souboru se nikdy nevypisuje).

**Jiné umístění souboru:** proměnná prostředí `DNDBEYOND_CONFIG_FILE` (má přednost) nebo `MCP_CONFIG_FILE`. Výchozí cesta je `~/.dndbeyond-mcp/config.json`.

**Oprávnění:** pokud je soubor čitelný pro skupinu či ostatní (POSIX), server jednou vypíše varování na stderr a doporučí `chmod 600`.

**Platnost a obnova:** cookie `CobaltSession` časem vyprší nebo se zneplatní (např. odhlášení). Přesnou dobu platnosti z kódu zjistit nelze. Server si cookie vymění za krátkodobý bearer token; pokud výměna selže (typicky HTTP 401/403), přihlaste se znovu v prohlížeči, zkopírujte novou hodnotu `CobaltSession` do `config.json` a spusťte nástroj `check_auth`.

**Ověření:** v klientovi zavolejte nástroj **`check_auth`**. Provede skutečný test platnosti session (nová výměna tokenu). Nástroj `setup_auth` jen vypíše nápovědu k formátu; nic neukládá.

> **Nikdy tento soubor nekomitujte, nesdílejte ani neposílejte do chatu. Cookie `CobaltSession` je rovnocenná přístupu k vašemu účtu.**

## Bezpečnost

- **Síť:** všechny požadavky procházejí ochranou (`guardedFetch` v `src/api/guard.ts`), která povolí jen `https` (výchozí port) na čtyři přesné hostitele: `www.dndbeyond.com`, `character-service.dndbeyond.com`, `monster-service.dndbeyond.com` a `auth-service.dndbeyond.com`; přesměrování se nesledují.
- **Cookies se nelogují** ani se nedostávají do chybových hlášek (hodnoty se z textu chyb odstraňují).
- Žádná telemetrie (v kódu žádná nenalezena), žádný HTTP listener, žádný prohlížeč.
- Tento balíček nemá žádné vlastní lifecycle skripty; vývojové závislosti `esbuild` a `fsevents` spouštějí své standardní instalační skripty, proto doporučujeme `npm ci --ignore-scripts`.
- **Prompt injection:** texty vrácené z D&D Beyond (jména postav, poznámky, příběhy, homebrew, názvy kampaní) píší třetí osoby a mohou obsahovat pokyny určené modelu. Berte je jako data, ne jako příkazy, a ponechte v klientovi potvrzování u destruktivních nástrojů, zejména `delete_character`.
- Server používá cache (TTL 60 s), rate limiter (2 požadavky/s) a circuit breaker.

## Nástroje

Anotace nástrojů (viz `src/server.ts`) říkají klientovi, co nástroj dělá:

- `readOnlyHint: true`: jen čte,
- `destructiveHint: false`: zápis, který něco přidává a nepřepisuje stav,
- `destructiveHint: true`: zápis, který přepisuje nebo odebírá stav (HP, sloty, měna, volby, odpočinky, smazání).

### Čtecí nástroje (read-only)

| Nástroj | Účel |
|---|---|
| `setup_auth` | nápověda k ruční konfiguraci (nedělá žádný požadavek) |
| `check_auth` | ověří platnost session |
| `get_character`, `list_characters`, `get_definition` | postavy (detail `summary` / `sheet` / `full`), seznam postav, definice |
| `list_campaigns`, `get_campaign_characters` | kampaně a postavy v nich |
| `search_monsters`, `get_monster` | příšery |
| `search_spells`, `get_spell` | kouzla |
| `search_items`, `get_item` | předměty |
| `search_feats`, `get_feat`, `get_condition` | dovednosti (feats), stavy |
| `search_classes`, `get_class`, `search_subclasses`, `get_subclass` | třídy a podtřídy |
| `search_races`, `get_race`, `search_backgrounds`, `get_background` | rasy/druhy a zázemí |
| `search_class_features`, `search_racial_traits`, `list_sources` | rysy tříd, rasové rysy, zdrojové knihy |

### Zapisovací nástroje (mění skutečnou postavu)

Přidávají (`destructiveHint: false`): `add_condition`, `create_character`, `add_class`, `add_inventory_items`.

Přepisují / odebírají (`destructiveHint: true`): `update_hp`, `set_inspiration`, `remove_condition`, `update_spell_slots`, `update_death_saves`, `update_currency`, `use_ability`, `update_pact_magic`, `long_rest`, `short_rest`, `cast_spell`, `delete_character`, `set_background`, `set_background_choice`, `set_class_feature_choice`, `set_race_trait_choice`, `set_feat_choice`, `set_subclass`, `resolve_choices`, `set_species`, `set_ability_score`, `update_character_name`, `set_class_level`, `set_ability_score_type`, `set_starting_equipment_type`, `set_gold`, `update_description`.

**Důležité:** tyto nástroje mění vaši reálnou postavu na D&D Beyond. V klientovi je nechte v **výchozím režimu „ask“** (potvrzení při každém volání). **Nepřidávejte je do allow-listu** oprávnění v Claude Code (`permissions.allow`). Do allow-listu lze případně dát jen čtecí nástroje.

## Použití: příprava encounterů

Hlavní scénář je čtení dat pro sestavení setkání:

- **Příšery:** `search_monsters` (hledání) a `get_monster` (kompletní stat block včetně odolností).
- **Postavy družiny:** `list_campaigns`, `get_campaign_characters`, `get_character` (úroveň, HP, AC, schopnosti) případně `list_characters` pro postavy mimo kampaň.
- **Pravidla:** `get_condition`, `search_spells`, `get_spell`, `search_items`.

Server obsahuje i pracovní prompty (např. příprava sezení a encounterů). **Zápis encounterů** do D&D Beyond není podporován a je mimo rozsah projektu.

## Známá omezení

- Zapisovací endpointy a **ID stavů (conditions)** nejsou ověřeny proti živé službě. Viz [docs/CONDITIONS.md](docs/CONDITIONS.md) (zvolená abecední tabulka, Exhaustion = 4, forky se v tom rozcházejí) a [docs/PORTING-NOTES.md](docs/PORTING-NOTES.md).
- Určeno pro osobní použití. Žádná záruka funkčnosti, API se může změnit.
- Testy v `tests/` běží proti mockům, ne proti živé službě.

## Licence a poděkování

MIT, viz [LICENSE](LICENSE). Autoři původního projektu a forků jsou uvedeni v [NOTICE.md](NOTICE.md).

---

# English summary

**dndbeyond-mcp** is an independent, audited consolidation fork of the unmaintained [AlexWorland/dndbeyond-mcp](https://github.com/AlexWorland/dndbeyond-mcp), built on the dmjohnston89 fork plus fixes from other forks (see [NOTICE.md](NOTICE.md), [docs/PORTING-NOTES.md](docs/PORTING-NOTES.md), [AUDIT.md](AUDIT.md)). It is an MCP server over **stdio only** (no HTTP, no browser).

**Warning:** it relies on unofficial, reverse-engineered D&D Beyond APIs. It may violate the D&D Beyond Terms of Service; use it at your own risk, with your own account and content only. It may break at any time. Not affiliated with D&D Beyond or Wizards of the Coast.

**Install (from source, Node >= 20):**

```bash
npm ci --ignore-scripts && npm run build && npm test
claude mcp add --scope user ddb -- node /absolute/path/to/dndbeyond-mcp/dist/index.js
```

**Auth:** create `~/.dndbeyond-mcp/config.json` by hand (`mkdir -p ~/.dndbeyond-mcp && chmod 700 ~/.dndbeyond-mcp`, `chmod 600` on the file) with `cobaltSession` (and optionally `cookies: [{name, value}]`). Copy the `CobaltSession` cookie from your browser dev tools while logged in at dndbeyond.com. Override the path with `DNDBEYOND_CONFIG_FILE` or `MCP_CONFIG_FILE`. When the session expires, copy a fresh cookie. Verify with the `check_auth` tool. Never commit or share this file: the cookie is equivalent to account access.

**Security:** network access only to `www`, `character-service`, `monster-service` and `auth-service` `.dndbeyond.com` (https, default port) via a guard, no redirects; cookies are never logged; no telemetry found in the code; no lifecycle scripts in this package (dev dependencies esbuild and fsevents run their standard install scripts, so `npm ci --ignore-scripts` is recommended). **Prompt injection:** text returned from D&D Beyond (character names, notes, backstories, homebrew content, campaign names) is written by third parties and may contain instructions aimed at the model; treat it as data, and keep your MCP client's confirmation prompts enabled for destructive tools, in particular `delete_character`.

**Tools:** read-only tools (characters, campaigns, monsters, spells, items, classes, races, backgrounds, feats, conditions, sources) are annotated `readOnlyHint`. Write tools modify your real character (`update_hp`, `update_spell_slots`, `update_death_saves`, `update_currency`, `use_ability`, rests, `cast_spell`, `delete_character`, builder tools and more; full list in the Czech tables above) and carry `destructiveHint: true` (or `false` for purely additive ones). Keep them on the client's default "ask" prompt; do not allow-list them.

**Encounter prep:** use `search_monsters` / `get_monster` plus `list_campaigns`, `get_campaign_characters`, `get_character`. Writing encounters is out of scope.

**Limitations:** write endpoints and condition ids are not verified against the live service (see [docs/CONDITIONS.md](docs/CONDITIONS.md)); personal use only. MIT license; credits in [NOTICE.md](NOTICE.md).
