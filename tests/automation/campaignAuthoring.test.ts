import { TFile, TFolder } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { AgentContentApi, AGENT_DIRECTORY } from "../../src/automation/AgentContentApi";
import { TEMPLATE_VERSIONS } from "../../src/migration/types";
import type { PartyManagerData } from "../../src/party/PartyTypes";
import { parseYamlFrontmatter } from "../../src/utils/YamlFrontmatter";
import { authoringFixture } from "./fixture";

const name = "Lantern Coast";
const campaignPath = `ttrpgs/${name}`;
const worldPath = `${campaignPath}/World.md`;
const rulesPath = `${campaignPath}/House Rules.md`;
const partiesPath = ".obsidian/plugins/dnd-campaign-hub/parties.json";
const campaignFolders = ["Adventures", "Factions", "Items", "Modules", "NPCs", "PCs", "Plot", "fc-calendar"];

function request(input: Record<string, unknown> = { name }, requestId = "new-campaign") {
  return { schemaVersion: 1, requestId, operations: [{ id: "campaign", type: "create_campaign", input }] };
}

function content(f: Awaited<ReturnType<typeof authoringFixture>>, path: string) {
  const file = f.entries.get(path);
  if (!(file instanceof TFile)) throw new Error(`Expected an indexed note at ${path}`);
  return f.read(file);
}

function campaignEntries(f: Awaited<ReturnType<typeof authoringFixture>>) {
  return [...f.entries.keys()].filter(path => path === campaignPath || path.startsWith(`${campaignPath}/`)).sort();
}

function storedParties(f: Awaited<ReturnType<typeof authoringFixture>>): PartyManagerData {
  return JSON.parse(f.storage.get(partiesPath)!);
}

function fixtureCalendar(f: Awaited<ReturnType<typeof authoringFixture>>) {
  const calendars = {
    harbor: { name: "Harbor Reckoning", static: { months: [{ name: "Springtide", length: 30 }] } },
  };
  Object.assign(f.app, { plugins: { plugins: { calendarium: { data: { calendars } } } } });
}

describe("create_campaign", () => {
  it("bootstraps a fresh vault and exposes the campaign and party to subsequent authoring", async () => {
    const f = await authoringFixture();
    f.entries.delete("ttrpgs");
    f.entries.delete(f.campaignPath);
    f.entries.delete(`${f.campaignPath}/World.md`);
    const response = await f.api.execute(request({ name: `  ${name}  ` }));
    expect(response.status, response.error).toBe("completed");
    const { partyId } = response.results.campaign!;
    expect(response.results.campaign).toEqual({ notePath: worldPath, worldPath, campaignPath, partyId: expect.any(String) });
    expect(response.files).toEqual(expect.arrayContaining([
      { path: worldPath, action: "create" }, { path: rulesPath, action: "create" },
    ]));
    expect(response.files).toHaveLength(2);
    expect(f.entries.get("ttrpgs")).toBeInstanceOf(TFolder);
    expect(f.entries.get(campaignPath)).toBeInstanceOf(TFolder);
    for (const folder of campaignFolders) expect(f.entries.get(`${campaignPath}/${folder}`)).toBeInstanceOf(TFolder);
    expect(f.entries.has(`${campaignPath}/Evidences`)).toBe(false);
    const world = content(f, worldPath);
    expect(parseYamlFrontmatter(world).frontmatter).toMatchObject({
      type: "world", world: name, campaign: name, status: "active", system: "dnd-5e", role: "GM",
      template_version: TEMPLATE_VERSIONS.world,
      dnd_hub_authoring: { request_id: "new-campaign", operation_id: "campaign" },
    });
    expect(world).toContain(`# The World of ${name}`);
    expect(world).toContain(`source: ${campaignPath}/Adventures`);
    expect(parseYamlFrontmatter(content(f, rulesPath)).frontmatter).toMatchObject({ type: "rules", campaign: name });
    const party = { id: partyId, name: `${name} Party` };
    expect(f.plugin.partyManager.getParties()).toMatchObject([{ ...party, campaignPath, members: [] }]);
    expect(JSON.parse(f.storage.get(partiesPath)!)).toMatchObject({ defaultPartyId: partyId, parties: [{ ...party, campaignPath }] });
    expect(await f.api.listCampaigns()).toMatchObject([{
      campaignPath, world: name, campaign: name, role: "GM", system: "dnd-5e", parties: [{ ...party, memberCount: 0 }],
    }]);
    expect(f.openFile).not.toHaveBeenCalled();

    const followUp = await f.api.execute({ schemaVersion: 1, requestId: "first-session", campaignPath: response.results.campaign!.campaignPath,
      operations: [{ id: "session", type: "create_session", input: { date: "2026-11-28", partyId } }],
    });
    expect(followUp.status, followUp.error).toBe("completed");
    expect(parseYamlFrontmatter(content(f, followUp.results.session!.notePath)).frontmatter).toMatchObject({
      type: "session", status: "planned", campaign: name, campaign_path: campaignPath, party_id: partyId,
    });
  });

  it("uses the player layout, How to be a Hero evidence folder, and selected calendar", async () => {
    const f = await authoringFixture();
    fixtureCalendar(f);
    const worldName = "Rivers: The Flooded Realm";
    const dmName = 'Elizabeth "Liz" Hale';
    const response = await f.api.execute({ ...request({
      name, world: worldName, system: "how-to-be-a-hero", role: "player", dmName,
      calendarId: "harbor", startDate: { year: 721, month: 1, day: 14 },
    }), campaignPath });
    expect(response.status, response.error).toBe("completed");
    expect(response.files).toEqual([{ path: worldPath, action: "create" }]);
    const world = content(f, worldPath);
    expect(parseYamlFrontmatter(world).frontmatter).toMatchObject({
      campaign: name, world: worldName, role: "player", system: "how-to-be-a-hero", dm_name: dmName,
      "fc-calendar": "Harbor Reckoning", "fc-date": { year: "721", month: "1", day: "14" },
    });
    expect(world).toContain(`# The World of ${worldName}`);
    expect(world).toContain(`source: ${campaignPath}/PCs`);
    expect(f.entries.get(`${campaignPath}/Evidences`)).toBeInstanceOf(TFolder);
    expect(f.entries.has(rulesPath)).toBe(false);
    expect(f.plugin.partyManager.getPartiesForCampaign(campaignPath)).toMatchObject([{ id: response.results.campaign!.partyId }]);
  });

  it("previews the campaign without modifying the vault or party state", async () => {
    const f = await authoringFixture();
    await f.plugin.partyManager.createParty("Keepers", f.campaignPath);
    f.writeStorage.mockClear();
    const parties = structuredClone(f.plugin.partyManager.getParties());
    const stored = [...f.storage];
    const entries = [...f.entries];
    const directories = [...f.folders];
    const existingWorld = content(f, `${f.campaignPath}/World.md`);
    const response = await f.api.execute({ ...request(), dryRun: true });
    expect(response.status, response.error).toBe("preview");
    expect(response.results.campaign).toEqual({ notePath: worldPath, worldPath, campaignPath, partyId: expect.any(String) });
    expect(response.files.map(file => file.path).sort()).toEqual([rulesPath, worldPath]);
    expect([...f.entries]).toEqual(entries);
    expect([...f.folders]).toEqual(directories);
    expect([...f.storage]).toEqual(stored);
    expect(f.plugin.partyManager.getParties()).toEqual(parties);
    expect(content(f, `${f.campaignPath}/World.md`)).toBe(existingWorld);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.createFolder).not.toHaveBeenCalled();
    expect(f.writeStorage).not.toHaveBeenCalled();
  });

  it.each([
    [{ name, system: "D&D" }, "system"],
    [{ name, role: "DM" }, "role"],
    [{ name, unexpected: true }, "unknown field"],
    [{ name, calendarId: "missing" }, "calendarId"],
    [{ name, startDate: { year: 1, month: 1, day: 1 } }, "calendarId"],
    [{ name, calendarId: "harbor", startDate: { year: 1, month: 1, day: 31 } }, "startDate.day"],
  ])("rejects invalid input %j before writing", async (input, message) => {
    const f = await authoringFixture();
    fixtureCalendar(f);
    expect(await f.api.execute(request(input))).toMatchObject({ status: "failed", error: expect.stringContaining(message) });
    expect(f.createFolder).not.toHaveBeenCalled();
    expect(f.writeStorage).not.toHaveBeenCalled();
  });

  it("rejects unsafe names and noncanonical paths, and preserves the existing-campaign requirement", async () => {
    const f = await authoringFixture();
    for (const input of [{}, { name: "../Escape" }, { name: ".hidden" }, { name: "CON" }]) {
      await expect(f.api.execute(request(input))).rejects.toThrow("name");
    }
    for (const path of ["ttrpgs/../Escape", campaignPath.toLowerCase(), f.campaignPath]) {
      await expect(f.api.execute({ ...request(), campaignPath: path })).rejects.toThrow("campaignPath");
    }
    const adventure = { id: "adventure", type: "create_adventure", input: { name: "At the Pier" } };
    const campaign = request().operations[0]!;
    for (const operation of [adventure, { ...campaign, id: "another-campaign", input: { name: "Elsewhere" } }]) {
      await expect(f.api.execute({ ...request(), operations: [campaign, operation] })).rejects.toThrow("sole operation");
    }
    const adventureRequest = { ...request(), operations: [adventure] };
    await expect(f.api.execute(adventureRequest)).rejects.toThrow("campaignPath");
    await expect(f.api.execute({ ...adventureRequest, campaignPath })).rejects.toThrow("existing, indexed campaign folder");
    f.addFolder(campaignPath);
    await expect(f.api.execute({ ...adventureRequest, campaignPath })).rejects.toThrow("indexed World.md");
    expect(f.create).not.toHaveBeenCalled();
    expect(f.writeStorage).not.toHaveBeenCalled();
  });

  it.each([
    { indexed: true, existingPath: campaignPath },
    { indexed: false, existingPath: campaignPath },
    { indexed: false, existingPath: campaignPath.toLowerCase() },
  ])("preserves an occupied campaign root at $existingPath (indexed=$indexed)", async ({ indexed, existingPath }) => {
    const f = await authoringFixture();
    if (indexed) f.addFolder(existingPath);
    else f.folders.add(existingPath);
    const ownNotes = `${existingPath}/Private.md`;
    f.storage.set(ownNotes, "Existing campaign notes");
    const response = await f.api.execute(request());
    expect(response.status, response.error).toBe("failed");
    expect(f.storage.get(ownNotes)).toBe("Existing campaign notes");
    expect(await f.app.vault.adapter.exists(existingPath)).toBe(true);
    expect(f.createFolder).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.writeStorage).not.toHaveBeenCalled();
  });

  it("replays completed requests across concurrent calls and new API instances", async () => {
    const f = await authoringFixture();
    const creation = request();
    const [first, duplicate] = await Promise.all([f.api.execute(creation), f.api.execute(creation)]);
    expect(first.status, first.error).toBe("completed");
    expect(duplicate).toEqual(first);
    const reconnected = new AgentContentApi(f.plugin);
    expect(await reconnected.execute(creation)).toEqual(first);
    await expect(reconnected.execute(request({ name: "Sunset Coast" }))).rejects.toThrow("different content");
    expect((await reconnected.execute(request({ name }, "new-id"))).status).toBe("failed");
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.plugin.partyManager.getParties()).toHaveLength(1);
  });

  it.each([false, true])("rolls back folders, notes and party after a storage error (after write=%s)", async (afterWrite) => {
    const f = await authoringFixture();
    const before = storedParties(f);
    const write = f.writeStorage.getMockImplementation()!;
    let injected = false;
    f.writeStorage.mockImplementation(async (path, data) => {
      if (!injected && path === partiesPath && data.includes(`${name} Party`)) {
        injected = true;
        if (afterWrite) await write(path, data);
        throw new Error("Party write failed");
      }
      return write(path, data);
    });
    const response = await f.api.execute(request());
    expect(response).toMatchObject({ status: "failed", error: "Party write failed", recoveryErrors: [] });
    expect(campaignEntries(f)).toEqual([]);
    expect(f.entries.get("ttrpgs")).toBeInstanceOf(TFolder);
    expect(f.plugin.partyManager.getParties()).toEqual([]);
    expect(storedParties(f)).toEqual(before);
    expect((await f.api.listCampaigns()).map(campaign => campaign.campaignPath)).toEqual([f.campaignPath]);
  });

  it.each([false, true])("preserves concurrent edits to unrelated party storage (rollback=%s)", async (failAfterWrite) => {
    const f = await authoringFixture();
    const keepers = await f.plugin.partyManager.createParty("Keepers", f.campaignPath);
    const member = { name: "Isabel", notePath: `${f.campaignPath}/PCs/Isabel.md` };
    const process = f.adapterProcess.getMockImplementation()!;
    let first = true;
    f.adapterProcess.mockImplementation(async (path, update) => {
      if (path !== partiesPath || !first) return process(path, update);
      first = false;
      const before = storedParties(f);
      before.parties[0]!.members.push(member);
      f.storage.set(path, JSON.stringify(before));
      const result = await process(path, update);
      if (failAfterWrite) {
        const after = storedParties(f);
        after.rollPlayerInitiatives = 2;
        f.storage.set(path, JSON.stringify(after));
        throw new Error("Party write failed");
      }
      return result;
    });
    const response = await f.api.execute(request());
    const stored = storedParties(f);
    expect(stored.defaultPartyId).toBe(keepers.id);
    expect(stored.parties[0]).toEqual({ ...keepers, members: [member] });
    if (failAfterWrite) {
      expect(response).toMatchObject({ status: "failed", error: "Party write failed", recoveryErrors: [] });
      expect(stored.rollPlayerInitiatives).toBe(2);
      expect(stored.parties).toHaveLength(1);
      expect(campaignEntries(f)).toEqual([]);
    } else {
      expect(response.status, response.error).toBe("completed");
      expect(stored.parties[1]).toMatchObject({ id: response.results.campaign!.partyId, campaignPath });
    }
  });

  it("preserves the new party if it was edited on disk before rollback", async () => {
    const f = await authoringFixture();
    const member = { name: "Brooke", notePath: `${campaignPath}/PCs/Brooke.md` };
    const write = f.writeStorage.getMockImplementation()!;
    let injected = false;
    f.writeStorage.mockImplementation(async (path, data) => {
      await write(path, data);
      if (path === partiesPath && !injected && data.includes(`${name} Party`)) {
        injected = true;
        const stored = storedParties(f);
        stored.parties[0]!.members.push(member);
        f.storage.set(path, JSON.stringify(stored));
        throw new Error("Party write failed");
      }
    });
    const response = await f.api.execute(request());
    expect(response).toMatchObject({
      status: "failed", error: "Party write failed",
      recoveryErrors: expect.arrayContaining([expect.stringContaining("Campaign party changed on disk")]),
    });
    expect(storedParties(f).parties).toMatchObject([{ id: response.plannedResults?.campaign?.partyId, campaignPath, members: [member] }]);
    expect(campaignEntries(f)).toEqual([]);
  });

  it("cleans up the campaign root when its initial stat fails just after creation", async () => {
    const f = await authoringFixture();
    const stat = vi.mocked(f.app.vault.adapter.stat);
    const readStat = stat.getMockImplementation()!;
    let injected = false;
    stat.mockImplementation(async path => {
      if (path === campaignPath && f.entries.has(path) && !injected) {
        injected = true;
        throw new Error("Folder stat failed");
      }
      return readStat(path);
    });
    const response = await f.api.execute(request());
    expect(response).toMatchObject({ status: "failed", error: "Folder stat failed", recoveryErrors: [] });
    expect(campaignEntries(f)).toEqual([]);
    expect(f.entries.get("ttrpgs")).toBeInstanceOf(TFolder);
    expect(f.create).not.toHaveBeenCalled();
  });

  it("preserves a campaign root created by someone else between planning and commit", async () => {
    const f = await authoringFixture();
    const foreignContent = "Concurrent campaign notes";
    const write = f.writeStorage.getMockImplementation()!;
    f.writeStorage.mockImplementation(async (path, data) => {
      const receipt = `${AGENT_DIRECTORY}/receipts/new-campaign.json`;
      if (path === receipt && JSON.parse(data).running) {
        f.folders.add(campaignPath);
        f.storage.set(worldPath, foreignContent);
      }
      return write(path, data);
    });
    const response = await f.api.execute(request());
    expect(response.status, response.error).toBe("failed");
    expect(f.folders.has(campaignPath)).toBe(true);
    expect(f.storage.get(worldPath)).toBe(foreignContent);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.plugin.partyManager.getParties()).toEqual([]);
  });

  it("rejects a campaign root that appears during the exclusive folder creation call", async () => {
    const f = await authoringFixture();
    const createFolder = f.createFolder.getMockImplementation()!;
    const foreignPath = `${campaignPath}/Private.md`;
    const foreignContent = "Concurrent campaign notes";
    f.createFolder.mockImplementation(async path => {
      if (path === campaignPath) {
        f.addFolder(campaignPath);
        f.storage.set(foreignPath, foreignContent);
      }
      return createFolder(path);
    });
    const response = await f.api.execute(request());
    expect(response.status, response.error).toBe("failed");
    expect(campaignEntries(f)).toEqual([campaignPath]);
    expect(f.storage.get(foreignPath)).toBe(foreignContent);
    expect(f.create).not.toHaveBeenCalled();
    expect(f.plugin.partyManager.getParties()).toEqual([]);
  });

  it("preserves concurrent note edits and newly added folder contents on rollback", async () => {
    const f = await authoringFixture();
    const foreignPath = `${campaignPath}/Plot/Private.md`;
    const foreignContent = "Concurrent plot notes";
    const userEdit = "Concurrent World edit";
    const create = f.create.getMockImplementation()!;
    f.create.mockImplementation(async (path, data) => {
      if (path === rulesPath) {
        const world = f.entries.get(worldPath) as TFile;
        f.write(world, f.read(world) + userEdit);
        f.storage.set(foreignPath, foreignContent);
        throw new Error("House Rules write failed");
      }
      return create(path, data);
    });
    const response = await f.api.execute(request());
    expect(response).toMatchObject({ status: "failed", error: "House Rules write failed", recoveryErrors: expect.arrayContaining([expect.stringContaining(worldPath)]) });
    expect(response.plannedResults?.campaign?.campaignPath).toBe(campaignPath);
    expect(campaignEntries(f)).toEqual([campaignPath, `${campaignPath}/Plot`, worldPath]);
    expect(content(f, worldPath)).toContain(userEdit);
    expect(f.storage.get(foreignPath)).toBe(foreignContent);
    expect(f.plugin.partyManager.getParties()).toEqual([]);
  });

  it("preserves an empty folder that replaced a transaction-owned folder before rollback", async () => {
    const f = await authoringFixture();
    const replacedPath = `${campaignPath}/Plot`;
    const create = f.create.getMockImplementation()!;
    let replacement: TFolder | undefined;
    f.create.mockImplementation(async (path, data) => {
      if (path === rulesPath) {
        f.entries.delete(replacedPath);
        f.addFolder(replacedPath);
        replacement = f.entries.get(replacedPath) as TFolder;
        throw new Error("House Rules write failed");
      }
      return create(path, data);
    });
    const response = await f.api.execute(request());
    expect(response).toMatchObject({
      status: "failed", error: "House Rules write failed",
      recoveryErrors: expect.arrayContaining([expect.stringContaining(`${replacedPath}: Error: Folder was replaced`)]),
    });
    expect(campaignEntries(f)).toEqual([campaignPath, replacedPath]);
    expect(replacement).toBeInstanceOf(TFolder);
    expect(f.entries.get(replacedPath)).toBe(replacement);
  });
});
