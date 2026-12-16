import { LIGHT_SOURCES, type LightSourceType } from "./LightTypes";

export const MAX_TOKEN_LIGHT_RADIUS = 10_000;

export interface TokenLight {
  type: LightSourceType | "custom";
  bright: number;
  dim: number;
  active?: boolean;
  name?: string;
  customColor?: string;
}

export interface TokenLightTarget {
  id: string;
  markerId?: string;
  layer?: string;
  light?: TokenLight;
  lightBright?: number;
  lightDim?: number;
}

export type TokenLightSettings = { bright: number; dim: number; active: boolean };

export function storedTokenLight(token: TokenLightTarget): TokenLight | undefined {
  if (token.light) return token.light;
  if (token.lightBright === undefined && token.lightDim === undefined) return;
  return { type: "custom", bright: token.lightBright ?? 0, dim: token.lightDim ?? 0 };
}

export function activeTokenLight(token: TokenLightTarget): TokenLight | undefined {
  const light = storedTokenLight(token);
  if (light && light.active !== false && light.bright + light.dim > 0) return light;
}

export function projectedTokenLight(token: TokenLightTarget): TokenLight | undefined {
  return token.layer === "DM" ? undefined : activeTokenLight(token);
}

export function tokenLightRange(token: TokenLightTarget): number {
  const light = projectedTokenLight(token);
  return light ? light.bright + light.dim : 0;
}

export function tokenLightSettings(light: TokenLight | undefined): TokenLightSettings {
  return { bright: light?.bright ?? 0, dim: light?.dim ?? 0, active: !!light && light.active !== false };
}

export function changeTokenLight(current: TokenLight | undefined, changes: Partial<TokenLightSettings>): TokenLight {
  const bright = changes.bright ?? current?.bright ?? 0;
  const dim = changes.dim ?? current?.dim ?? 0;
  if (![bright, dim].every(radius => Number.isFinite(radius) && radius >= 0 && radius <= MAX_TOKEN_LIGHT_RADIUS)) {
    throw new Error(`Each light radius must be between 0 and ${MAX_TOKEN_LIGHT_RADIUS} feet.`);
  }
  if (changes.active !== undefined && typeof changes.active !== "boolean") throw new Error("Light active state must be true or false.");
  const hasRadii = changes.bright !== undefined || changes.dim !== undefined;
  const kind = hasRadii ? "custom" : current?.type ?? "custom";
  return {
    ...current, type: kind, bright, dim, active: changes.active ?? current?.active ?? true,
    name: kind === "custom" ? "Custom light" : current?.name ?? LIGHT_SOURCES[kind].name,
  };
}

export function writeTokenLight(token: TokenLightTarget, light: TokenLight | undefined) {
  delete token.lightBright;
  delete token.lightDim;
  if (light) token.light = { ...light };
  else delete token.light;
}

export function mixProjectedTokenLight(token: TokenLightTarget, mix: (value: string) => void) {
  const light = projectedTokenLight(token);
  if (light) mix(JSON.stringify([light.type, light.bright, light.dim, light.customColor]));
}

export function findTokenInstance(markers: readonly TokenLightTarget[], instanceId: string): TokenLightTarget {
  const matches = markers.filter(marker => marker.id === instanceId);
  if (matches.length !== 1) throw new Error(`Expected one token instance with ID "${instanceId}" on this map, found ${matches.length}.`);
  return matches[0]!;
}
