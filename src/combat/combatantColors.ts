/** Shared tracker/map palette. Never recycle a color for another instance of the same creature. */
export const COMBATANT_COLORS = [
  { name: "Red", hex: "#ff0000" }, { name: "Blue", hex: "#3399ff" },
  { name: "Green", hex: "#00cc44" }, { name: "Yellow", hex: "#ffcc00" },
  { name: "Purple", hex: "#9933ff" }, { name: "Orange", hex: "#ff6600" },
  { name: "Pink", hex: "#ff66cc" }, { name: "Brown", hex: "#8b4513" },
  { name: "Black", hex: "#333333" }, { name: "White", hex: "#ffffff" },
  { name: "Gray", hex: "#808080" }, { name: "Cyan", hex: "#00cccc" },
  { name: "Magenta", hex: "#ff00ff" }, { name: "Lime", hex: "#88ff00" },
  { name: "Teal", hex: "#009999" }, { name: "Indigo", hex: "#4b0082" },
  { name: "Violet", hex: "#ee82ee" }, { name: "Gold", hex: "#ffd700" },
  { name: "Silver", hex: "#c0c0c0" }, { name: "Bronze", hex: "#cd7f32" },
  { name: "Crimson", hex: "#dc143c" }, { name: "Coral", hex: "#ff7f50" },
  { name: "Maroon", hex: "#800000" },
] as const;

interface Identity { name: string; display?: string; colorName?: string; borderColor?: string }
export interface CombatantIdentity { display: string; colorName?: string; borderColor?: string }

const normalized = (value: string) => value.trim().toLowerCase();
const hexColor = (value?: string) => value && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : undefined;

/** Recognize persisted colors and legacy "Goblin (Blue)" / "Goblin Blue" labels. */
export function getCombatantBorderColor(value: string | { display?: string; colorName?: string; borderColor?: string }): string | undefined {
  const identity = typeof value === "string" ? { display: value } : value;
  const explicit = hexColor(identity.borderColor);
  if (explicit) return explicit;
  const suffix = identity.colorName ?? identity.display?.match(/(?:\(([^()]+)\)|\s([\w]+))\s*$/)?.slice(1).find(Boolean);
  if (!suffix) return undefined;
  if (normalized(suffix) === "grey") return "#808080";
  return hexColor(suffix) ?? COMBATANT_COLORS.find(color => normalized(color.name) === normalized(suffix))?.hex;
}

/** Preserve current labels, allocating only the newly added instance's identity. */
export function allocateCombatantIdentity(name: string, existing: readonly Identity[], useColorNames: boolean, forceLabel = false, preferredColorName?: string): CombatantIdentity {
  const siblings = existing.filter(entry => normalized(entry.name) === normalized(name));
  const usedDisplays = new Set(existing.map(entry => normalized(entry.display ?? entry.name)));
  const usedColors = new Set(siblings.map(getCombatantBorderColor).filter(Boolean));
  const preferredColor = preferredColorName ? getCombatantBorderColor({ colorName: preferredColorName }) : undefined;
  const colors = useColorNames || usedColors.size > 0 || !!preferredColor;
  if (preferredColor && !usedColors.has(preferredColor)) {
    const colorName = COMBATANT_COLORS.find(color => color.hex === preferredColor)?.name ?? preferredColor;
    const display = `${name} (${colorName})`;
    if (!usedDisplays.has(normalized(display))) return { display, colorName, borderColor: preferredColor };
  }
  if (!forceLabel && !preferredColor && siblings.length === 0 && !usedDisplays.has(normalized(name))) return { display: name };
  if (colors) {
    for (const color of COMBATANT_COLORS) {
      const display = `${name} (${color.name})`;
      if (!usedColors.has(color.hex) && !usedDisplays.has(normalized(display))) {
        return { display, colorName: color.name, borderColor: color.hex };
      }
    }
    // More instances than named colors: keep a unique, usable border instead of cycling.
    for (let index = 0; index < 0xffffff; index++) {
      const color = `#${((0x4f8ec9 + index * 0x9e3779) % 0x1000000).toString(16).padStart(6, "0")}`;
      const display = `${name} (${color})`;
      if (!usedColors.has(color) && !usedDisplays.has(normalized(display))) return { display, colorName: color, borderColor: color };
    }
    throw new Error("No unused combatant colors remain");
  }
  for (let index = 1; ; index++) {
    const display = `${name} ${index}`;
    if (!usedDisplays.has(normalized(display))) return { display };
  }
}
