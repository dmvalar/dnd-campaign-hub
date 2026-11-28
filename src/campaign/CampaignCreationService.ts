import type DndCampaignHubPlugin from "../main";
import { WORLD_TEMPLATE } from "../templates";
import { TEMPLATE_VERSIONS } from "../migration/types";
import { updateYamlFrontmatter } from "../utils/YamlFrontmatter";
import { AuthoringTransaction } from "../automation/AuthoringTransaction";
import type { AuthoringContext, AuthoringResult } from "../automation/types";
import { assertKeys, finiteNumber, object, safeName, string } from "../automation/validation";
import { CAMPAIGN_SYSTEM_DND_5E, CAMPAIGN_SYSTEM_OPTIONS, isHowToBeAHeroSystem } from "./CampaignSystems";

/** Campaigns use the same native destination in the dialog and the authoring API. */
export function campaignPathForName(value: unknown): string {
  const name = safeName(value);
  if (name.startsWith(".")) throw new Error("name must not start with a dot");
  return `ttrpgs/${name}`;
}

/** Build a complete native campaign without writing files or changing plugin state. */
export async function planCampaignCreation(ctx: AuthoringContext, input: unknown): Promise<AuthoringResult> {
  const fields = object(input, "campaign");
  assertKeys(fields, ["name", "system", "role", "world", "dmName", "calendarId", "startDate"], "campaign");
  const campaignPath = campaignPathForName(fields.name);
  const name = campaignPath.slice("ttrpgs/".length);
  if (ctx.campaignPath !== campaignPath) throw new Error("campaignPath must match ttrpgs/<name>");
  const system = string(fields.system, "system", { optional: true }) ?? CAMPAIGN_SYSTEM_DND_5E;
  if (!CAMPAIGN_SYSTEM_OPTIONS.some(option => option.id === system)) throw new Error("system must be a supported campaign system ID");
  const role = string(fields.role, "role", { optional: true }) ?? "GM";
  if (role !== "GM" && role !== "player") throw new Error("role must be GM or player");
  const world = string(fields.world, "world", { optional: true, maxLength: 120 })?.trim() ?? name;
  const dmName = string(fields.dmName, "dmName", { optional: true, maxLength: 120 })?.trim();
  const calendarId = string(fields.calendarId, "calendarId", { optional: true, maxLength: 200 });
  let calendarName = "";
  let date: { year: number | string; month: number | string; day: number | string } = { year: "", month: "", day: "" };
  if (fields.startDate !== undefined && !calendarId) throw new Error("startDate requires calendarId");
  if (calendarId) {
    const calendars = (ctx.app as any).plugins?.plugins?.calendarium?.data?.calendars;
    const calendar = calendars && Object.prototype.hasOwnProperty.call(calendars, calendarId) ? calendars[calendarId] : undefined;
    if (!calendar) throw new Error("calendarId must identify an existing Calendarium calendar");
    calendarName = typeof calendar.name === "string" && calendar.name ? calendar.name : calendarId;
    const supplied = fields.startDate === undefined ? {} : object(fields.startDate, "startDate");
    assertKeys(supplied, ["year", "month", "day"], "startDate");
    const months = calendar.static?.months;
    const year = finiteNumber(supplied.year, "startDate.year", { optional: true, integer: true }) ?? 1;
    const month = finiteNumber(supplied.month, "startDate.month", { optional: true, integer: true, min: 1 }) ?? 1;
    const day = finiteNumber(supplied.day, "startDate.day", { optional: true, integer: true, min: 1 }) ?? 1;
    if (!Array.isArray(months) || month > months.length) throw new Error("startDate.month is outside the selected calendar");
    const daysInMonth = months[month - 1]?.length || 30;
    if (day > daysInMonth) throw new Error("startDate.day is outside the selected calendar month");
    // The dialog historically stores calendar coordinates as strings.
    date = { year: String(year), month: String(month), day: String(day) };
  }

  const manager = ctx.plugin.partyManager;
  const partyName = `${name} Party`;
  if (manager.getParties().some(party => party.name.toLowerCase() === partyName.toLowerCase()
    || party.campaignPath?.toLowerCase() === campaignPath.toLowerCase())) {
    throw new Error(`Campaign party already exists: ${partyName}`);
  }
  const party = { id: manager.generateId(), name: partyName, members: [], createdAt: new Date(ctx.now).toISOString(), campaignPath };
  const folders = [campaignPath, ...["NPCs", "PCs", "Adventures", "Factions", "Items", "Modules", "Plot", "fc-calendar"].map(folder => `${campaignPath}/${folder}`)];
  if (isHowToBeAHeroSystem(system)) folders.push(`${campaignPath}/Evidences`);
  for (const folder of folders) await ctx.stageFolder(folder, folder === campaignPath);

  let worldContent = updateYamlFrontmatter(WORLD_TEMPLATE, fm => ({
    ...fm, world, campaign: name, status: fm.status || "active", role, system,
    type: "world", template_version: TEMPLATE_VERSIONS.world,
    ...(dmName ? { dm_name: dmName } : {}), "fc-calendar": calendarName, "fc-date": date,
  }));
  worldContent = worldContent.replace(/# The World of Your Campaign/g, () => `# The World of ${world}`)
    .replace(/{{CAMPAIGN_NAME}}/g, () => name);
  const worldPath = `${campaignPath}/World.md`;
  await ctx.stageNote(worldPath, worldContent);
  if (role === "GM") {
    const rules = updateYamlFrontmatter(`---\ntype: rules\n---\n\n# House Rules\n\n## Character Creation\n- \n\n## Combat Rules\n- \n\n## Homebrew Content\n- \n\n## Table Etiquette\n- \n`, fm => ({ ...fm, campaign: name }));
    await ctx.stageNote(`${campaignPath}/House Rules.md`, rules);
  }
  ctx.stageEffect({ key: `campaign-party:${campaignPath.toLowerCase()}`, ...manager.prepareCampaignPartyCreate(party) });
  return { notePath: worldPath, worldPath, campaignPath, partyId: party.id };
}

/** Dialog adapter: identical planning, commit and recovery to the agent operation. */
export async function createNativeCampaign(plugin: DndCampaignHubPlugin, input: unknown): Promise<AuthoringResult> {
  const fields = object(input, "campaign");
  const transaction = new AuthoringTransaction(plugin, campaignPathForName(fields.name), `campaign-ui-${crypto.randomUUID()}`);
  const result = await planCampaignCreation(transaction.context("campaign"), fields);
  await transaction.commit();
  return result;
}
