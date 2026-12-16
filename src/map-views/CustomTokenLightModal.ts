import { getLanguage, Modal, Notice, Setting, type App } from "obsidian";
import { MAX_TOKEN_LIGHT_RADIUS, type TokenLightSettings } from "../map/tokenLight";

const localized = (english: string, german: string) => getLanguage().startsWith("de") ? german : english;
export const customTokenLightLabel = () => localized("Custom", "Benutzerdefiniert");

export class CustomTokenLightModal extends Modal {
  constructor(app: App, private settings: TokenLightSettings, private save: (settings: TokenLightSettings) => void) {
    super(app);
  }

  onOpen() {
    this.titleEl.setText(localized("Custom token light", "Benutzerdefiniertes Token-Licht"));
    let active = this.settings.active;
    const radiusInput = (name: string, value: number) => {
      const setting = new Setting(this.contentEl).setName(name);
      const input = setting.controlEl.createEl("input", {
        type: "number",
        value: String(value),
        attr: { min: "0", max: String(MAX_TOKEN_LIGHT_RADIUS), step: "any", "aria-label": name },
      });
      return input;
    };
    const bright = radiusInput(localized("Bright light radius (ft)", "Radius helles Licht (ft)"), this.settings.bright);
    const dim = radiusInput(localized("Additional dim light range (ft)", "Zusätzliche Reichweite Dämmerlicht (ft)"), this.settings.dim);
    new Setting(this.contentEl).setName(localized("Light enabled", "Licht eingeschaltet"))
      .addToggle(toggle => toggle.setValue(active).onChange(value => { active = value; }));
    new Setting(this.contentEl).addButton(button => button.setButtonText(localized("Save", "Speichern"))
      .setCta().onClick(() => {
        try {
          this.save({ bright: bright.valueAsNumber, dim: dim.valueAsNumber, active });
          this.close();
        } catch (error) {
          new Notice(error instanceof Error ? error.message : String(error));
        }
      }));
    bright.focus();
  }

  onClose() { this.contentEl.empty(); }
}
