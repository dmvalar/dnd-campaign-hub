import { planAdventure } from "./adventureAuthoring";
import { planScene } from "./sceneAuthoring";
import { planNpc } from "./npcAuthoring";
import { planMonster } from "./monsterAuthoring";
import { planEncounter } from "./encounterAuthoring";
import { planMap } from "./mapAuthoring";
import { planSession } from "./sessionAuthoring";
import { planCampaign } from "./campaignAuthoring";
import { quickAddTokenPlanner } from "./quickAddTokenAuthoring";
import { dimLightZonePlanner } from "./dimLightZoneAuthoring";
import { listTokenLights, setTokenLight } from "./tokenLightAuthoring";
import type { AuthoringOperationType, AuthoringPlanner } from "./types";

export const AUTHORING_PLANNERS: Record<AuthoringOperationType, AuthoringPlanner> = {
  create_adventure: planAdventure, create_scene: planScene, create_npc: planNpc,
  create_monster: planMonster, create_encounter: planEncounter, create_map: planMap, create_session: planSession,
  create_campaign: planCampaign,
  list_quick_add_token_widgets: quickAddTokenPlanner("list"),
  create_quick_add_token_widget: quickAddTokenPlanner("create"),
  add_quick_add_tokens: quickAddTokenPlanner("add"),
  remove_quick_add_tokens: quickAddTokenPlanner("remove"),
  reorder_quick_add_tokens: quickAddTokenPlanner("reorder"),
  list_dim_light_zones: dimLightZonePlanner("list"),
  create_dim_light_zone: dimLightZonePlanner("create"),
  edit_dim_light_zone: dimLightZonePlanner("edit"),
  remove_dim_light_zone: dimLightZonePlanner("remove"),
  list_token_lights: listTokenLights,
  set_token_light: setTokenLight,
};
