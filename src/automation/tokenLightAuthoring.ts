import { tokenLightSettings, storedTokenLight, type TokenLightSettings } from "../map/tokenLight";
import { resolveLinkedMap } from "./linkedMap";
import type { AuthoringPlanner } from "./types";
import { assertKeys, boolean, finiteNumber, identifier, object } from "./validation";

export const listTokenLights: AuthoringPlanner = async (ctx, input) => {
  const fields = object(input, "token light");
  assertKeys(fields, ["mapPath", "mapId", "instanceId"], "token light");
  const { notePath, mapId } = await resolveLinkedMap(ctx, fields);
  const instanceId = fields.instanceId === undefined ? undefined : identifier(fields.instanceId, "instanceId");
  const tokens = await ctx.tokenLights(mapId, instanceId);
  return {
    notePath, mapId,
    tokens: tokens.map(token => {
      const light = storedTokenLight(token);
      return { instanceId: token.id, markerId: token.markerId, layer: token.layer ?? "Player",
        name: token.markerId ? ctx.plugin.markerLibrary.getMarker(token.markerId)?.name : undefined,
        light: { ...tokenLightSettings(light), type: light?.type ?? null } };
    }),
  };
};

export const setTokenLight: AuthoringPlanner = async (ctx, input) => {
  const fields = object(input, "token light");
  assertKeys(fields, ["mapPath", "mapId", "instanceId", "bright", "dim", "active"], "token light");
  const { notePath, mapId } = await resolveLinkedMap(ctx, fields);
  const instanceId = identifier(fields.instanceId, "instanceId");
  const changes: Partial<TokenLightSettings> = {};
  if (fields.bright !== undefined) changes.bright = finiteNumber(fields.bright, "bright");
  if (fields.dim !== undefined) changes.dim = finiteNumber(fields.dim, "dim");
  if (fields.active !== undefined) changes.active = boolean(fields.active, "active", true);
  if (!Object.keys(changes).length) throw new Error("Provide bright, dim or active to change the token light.");
  const [token] = await ctx.tokenLights(mapId, instanceId, changes);
  const light = storedTokenLight(token!);
  return { notePath, mapId, instanceId, light: { ...tokenLightSettings(light), type: light?.type ?? null } };
};
