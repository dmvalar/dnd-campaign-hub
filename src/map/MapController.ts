/**
 * MapController — clean API for external systems to query and manipulate
 * the active map instance without reaching into renderMapView's closure.
 *
 * Usage pattern:
 *   1. renderMapView registers a MapHandle when a map opens
 *   2. renderMapView unregisters when the map is torn down
 *   3. External code (CombatTracker, EncounterBuilder, etc.) calls
 *      plugin.mapController.placeToken(...) etc.
 *
 * This keeps the map system self-contained while providing a robust,
 * typed interface for integrations.
 */

import type DndCampaignHubPlugin from "../main";
import type { MarkerDefinition, MarkerReference, CreatureSize, MarkerType } from "../marker/MarkerTypes";
import { CREATURE_SIZE_SQUARES } from "../marker/MarkerTypes";
import { Notice, TFile } from "obsidian";
import { allocateCombatantIdentity, getCombatantBorderColor } from "../combat/combatantColors";
import type { Combatant, CombatState } from "../combat/types";
import { MapInitiativeBridge } from "./MapInitiativeBridge";
import type { DimLightZone } from "./dimLightZones";
import { storedTokenLight, writeTokenLight, type TokenLight, type TokenLightTarget } from "./tokenLight";
import { withoutTokenDragPreview } from "./tokenDragPreview";

/* ── Types exposed to consumers ── */

/** Result of a placeToken call. */
export interface PlaceTokenResult {
	success: boolean;
	/** The placed MarkerReference instance id, if successful. */
	instanceId?: string;
	/** Human-readable reason when success=false. */
	reason?: string;
}

interface ImportTokensResult {
	added: number;
	linked: number;
	unchanged: number;
	failed: number;
	reason?: string;
}

type PlacePosition = (sizeSquares: number) => MarkerReference["position"];
type TokenSource = Pick<Combatant, "name" | "tokenId" | "notePath"> & { player?: boolean; friendly?: boolean };
type MapMarker = MarkerReference & { tokenGroup?: { members?: MarkerReference[] } };
type TokenLayerMarker = Pick<MapMarker, "id" | "layer" | "tokenGroup">;
type TokenLayerSnapshot = Set<string> | "loading" | "unavailable";
export type MapTokenVisibility = "visible" | "dm" | "loading" | "unavailable";

/**
 * Live map registered by renderMapView.
 */
export interface MapHandle {
	mapId: string;
	/** Live reference to the map's config object (markers, gridSize, etc.) */
	config: any;
	/** Re-draw all annotations on the canvas. */
	redrawAnnotations: () => void;
	/** Push current state onto undo stack. */
	saveToHistory: () => void;
	/** Sync the player-view projection (if active). */
	syncPlayerView: () => void;
	/** Persist config to disk (debounced). */
	save: () => void;
	/** The DOM element hosting this map (used by saveMapAnnotations). */
	el: HTMLElement;
	dimLightZonesChanged?: () => void;
	tokenLightChanged?: (instanceId: string, light: TokenLight | undefined) => void;
	quickPlacement?: {
		viewport: HTMLElement;
		loadedRevision: number;
		arm: (markerId: string, layer: "DM" | "Player", claim: () => boolean, finish: () => void) => () => void;
	};
}

export class MapController {
	private plugin: DndCampaignHubPlugin;
	/** Currently registered map handle (only one map active at a time). */
	private handle: MapHandle | null = null;
	private placementMaps = new Set<MapHandle>();
	private mapRevisions = new Map<string, number>();
	private rendererRevisions = new WeakMap<object, number>();
	private mapListeners = new Set<(mapId: string) => void>();
	private tokenLayerSnapshots = new Map<string, TokenLayerSnapshot>();
	private tokenLayerListeners = new Set<(mapId: string) => void>();
	private cancelPlacement?: () => void;
	private placementRequest = 0;
	private initiativeBridge: MapInitiativeBridge;

	constructor(plugin: DndCampaignHubPlugin) {
		this.plugin = plugin;
		this.initiativeBridge = new MapInitiativeBridge(plugin, () => this.handle);
	}

	/** DM placement only. Tracker imports, loading and undo must not call this. */
	notifyTokenPlaced(instanceId: string): void {
		void this.initiativeBridge.tokenPlaced(instanceId).catch(error => {
			console.error('[MapInitiative] Token confirmation failed', error);
			new Notice('Token remains on the map; initiative confirmation could not be completed.');
		});
	}

	/* ═══════════════════════ Registration ═══════════════════════ */

	/**
	 * Called by renderMapView when a map becomes interactive.
	 * Returns an unregister callback for cleanup.
	 */
	register(handle: MapHandle): () => void {
		this.handle = handle;
		if (handle.quickPlacement) {
			this.placementMaps.add(handle);
			if (!this.rendererRevisions.has(handle.config)) {
				this.rendererRevisions.set(handle.config, handle.quickPlacement.loadedRevision);
			}
		}
		if (handle.mapId && Array.isArray(handle.config.markers)
			&& (!handle.quickPlacement || handle.quickPlacement.loadedRevision === this.getMapRevision(handle.mapId))) {
			this.updateTokenLayers(handle.mapId, handle.config.markers);
		}
		return () => {
			if (this.handle === handle) this.handle = null;
			this.placementMaps.delete(handle);
		};
	}

	getMapRevision(mapId: string): number {
		return this.mapRevisions.get(mapId) ?? 0;
	}

	recordMapSave(mapId: string, config: object): void {
		if (!mapId) return;
		const revision = this.getMapRevision(mapId) + 1;
		this.mapRevisions.set(mapId, revision);
		this.rendererRevisions.set(config, revision);
		if ("markers" in config && Array.isArray(config.markers)) this.updateTokenLayers(mapId, config.markers);
		for (const listener of this.mapListeners) listener(mapId);
	}

	onMapChange(listener: (mapId: string) => void): () => void {
		this.mapListeners.add(listener);
		return () => this.mapListeners.delete(listener);
	}

	onTokenVisibilityChange(listener: (mapId: string) => void): () => void {
		this.tokenLayerListeners.add(listener);
		return () => this.tokenLayerListeners.delete(listener);
	}

	getTokenVisibility(mapId: string, instanceId: string): MapTokenVisibility {
		const snapshot = this.tokenLayerSnapshots.get(mapId);
		if (snapshot instanceof Set) return snapshot.has(instanceId) ? "dm" : "visible";
		if (snapshot) return snapshot;
		if (!/^[A-Za-z0-9_-]+$/.test(mapId)) return "unavailable";
		this.tokenLayerSnapshots.set(mapId, "loading");
		void this.loadTokenLayers(mapId);
		return "loading";
	}

	private async loadTokenLayers(mapId: string): Promise<void> {
		try {
			const map = await this.plugin.loadMapAnnotations(mapId);
			// An open renderer may have published fresher layers during this read.
			if (this.tokenLayerSnapshots.get(mapId) !== "loading") return;
			if (Array.isArray(map.markers)) {
				this.updateTokenLayers(mapId, map.markers);
				return;
			}
		} catch (error) {
			console.error("[MapController] Could not read token layers", error);
		}
		if (this.tokenLayerSnapshots.get(mapId) !== "loading") return;
		this.tokenLayerSnapshots.set(mapId, "unavailable");
		this.emitTokenVisibility(mapId);
	}

	private updateTokenLayers(mapId: string, markers: readonly TokenLayerMarker[]): void {
		const hidden = new Set<string>();
		for (const marker of markers) {
			if (marker.layer === "DM") hidden.add(marker.id);
			for (const member of marker.tokenGroup?.members ?? []) {
				if ((marker.layer || member.layer) === "DM") hidden.add(member.id);
			}
		}
		const previous = this.tokenLayerSnapshots.get(mapId);
		if (previous instanceof Set && previous.size === hidden.size && [...hidden].every(id => previous.has(id))) return;
		this.tokenLayerSnapshots.set(mapId, hidden);
		this.emitTokenVisibility(mapId);
	}

	private emitTokenVisibility(mapId: string): void {
		for (const listener of this.tokenLayerListeners) {
			try { listener(mapId); }
			catch (error) { console.error("[MapController] Token visibility listener failed", error); }
		}
	}

	publishDimLightZones(mapId: string, zones: readonly DimLightZone[]) {
		for (const handle of this.placementMaps) {
			if (handle.mapId !== mapId || !handle.el.isConnected) continue;
			handle.config.dimLightZones = structuredClone(zones);
			try { handle.dimLightZonesChanged?.(); }
			catch (error) { console.error("Could not redraw map dim-light zones", error); }
		}
		for (const view of this.plugin._playerMapViews ?? []) {
			if (view.getMapId() !== mapId) continue;
			try { view.updateDimLightZones(zones); }
			catch (error) { console.error("Could not redraw projected dim-light zones", error); }
		}
	}

	publishTokenLight(mapId: string, instanceId: string, light: TokenLight | undefined, previous: TokenLight | undefined) {
		for (const handle of this.placementMaps) {
			if (handle.mapId !== mapId || !handle.el.isConnected) continue;
			const committed = withoutTokenDragPreview(handle.config);
			const before = JSON.stringify(previous);
			for (const markers of new Set([handle.config.markers, committed.markers])) {
				const token: TokenLightTarget | undefined = markers.find((entry: TokenLightTarget) => entry.id === instanceId);
				if (token && JSON.stringify(storedTokenLight(token)) === before) writeTokenLight(token, light);
			}
			try { handle.tokenLightChanged?.(instanceId, light); }
			catch (error) { console.error("Could not redraw token light", error); }
		}
		for (const view of this.plugin._playerMapViews ?? []) {
			if (view.getMapId() !== mapId) continue;
			try { view.updateTokenLight(instanceId, light); }
			catch (error) { console.error("Could not redraw projected token light", error); }
		}
	}

	/** Arm a connected renderer of this exact map only if it has the latest edits. */
	armQuickTokenPlacement(request: number, mapId: string, markerId: string, layer: "DM" | "Player"): boolean {
		if (!this.isQuickPlacementRequestCurrent(request)) return false;
		const current = (handle: MapHandle) => handle.quickPlacement!.viewport.isConnected
			&& this.rendererRevisions.get(handle.config) === this.getMapRevision(mapId);
		const candidates = [...this.placementMaps].reverse().filter(handle => handle.mapId === mapId && current(handle));
		const handle = candidates.find(candidate => candidate.quickPlacement!.viewport.getClientRects().length) ?? candidates[0];
		if (!handle) return false;
		const placement = handle.quickPlacement!;
		this.plugin.app.workspace.iterateAllLeaves(leaf => {
			if (leaf.view.containerEl.contains(placement.viewport)) {
				this.plugin.app.workspace.setActiveLeaf(leaf, { focus: true });
			}
		});
		placement.viewport.ownerDocument.defaultView?.focus();
		placement.viewport.scrollIntoView({ block: "nearest" });
		const cancel = placement.arm(markerId, layer, () => {
			if (!current(handle)) return false;
			this.handle = handle;
			return true;
		}, () => {
			if (this.cancelPlacement === cancel) this.cancelPlacement = undefined;
		});
		this.cancelPlacement = cancel;
		return true;
	}

	startQuickTokenPlacement(): number {
		this.cancelQuickTokenPlacement();
		return this.placementRequest;
	}

	isQuickPlacementRequestCurrent(request: number): boolean {
		return this.placementRequest === request;
	}

	cancelQuickTokenPlacement(): void {
		this.placementRequest++;
		this.cancelPlacement?.();
		this.cancelPlacement = undefined;
	}

	/* ═══════════════════════ Queries ═══════════════════════ */

	/** Is a map currently rendered and interactive? */
	isMapActive(): boolean {
		return this.handle !== null;
	}

	/** The mapId of the currently active map, or null. */
	getMapId(): string | null {
		return this.handle?.mapId ?? null;
	}

	/** Capture this renderer so asynchronous work cannot act on a replacement. */
	captureActiveRenderer(config: MapHandle["config"], el: HTMLElement): (() => boolean) | undefined {
		const handle = this.handle;
		if (!handle || handle.config !== config || handle.el !== el || !this.isCurrentMap(handle)) return undefined;
		return () => this.isCurrentMap(handle);
	}

	/** Grid size in pixels of the active map, or null. */
	getGridSize(): number | null {
		return this.handle?.config?.gridSize ?? null;
	}

	/** Scale of the active map (e.g. { value: 5, unit: "feet" }), or null. */
	getScale(): { value: number; unit: string } | null {
		const s = this.handle?.config?.scale;
		if (!s || typeof s.value !== "number") return null;
		return { value: s.value, unit: s.unit ?? "feet" };
	}

	/** All currently placed marker references on the map. */
	getPlacedMarkers(): readonly MarkerReference[] {
		return this.handle?.config?.markers ?? [];
	}

	/**
	 * Check whether a marker definition is already placed on the map.
	 * Optionally narrow by border colour (for colour-coded duplicates).
	 */
	hasMarkerOnMap(markerId: string, borderColor?: string): boolean {
		const markers: MarkerReference[] = this.handle?.config?.markers ?? [];
		return markers.some((m) => {
			if (m.markerId !== markerId) return false;
			if (borderColor && m.borderColor !== borderColor) return false;
			return true;
		});
	}

	/**
	 * Check whether a combatant already has a matching token placed.
	 * Tracker rows use exact links. The legacy query uses definition and color.
	 */
	isCombatantOnMap(name: string, tokenId?: string, display?: string, link?: { id: string; mapId?: string; mapInstanceId?: string }): boolean {
		if (!this.handle) return false;
		if (link) {
			const state = this.plugin.combatTracker.getState();
			return !!state && !this.combatMapConflict(this.handle, state)
				&& this.exactLinks(this.handle, state).has(link.id);
		}
		const markers: MarkerReference[] = this.handle.config.markers ?? [];
		const library = this.plugin.markerLibrary;
		const expectedColor = getCombatantBorderColor(display ?? "");

		for (const m of markers) {
			const instanceColor = (m.borderColor || "").toLowerCase();

			// Direct tokenId match — still check color to distinguish duplicates
			if (tokenId && m.markerId === tokenId) {
				if (!expectedColor) return true;
				if (instanceColor === expectedColor.toLowerCase()) return true;
				continue;
			}
			// Name-based match through library
			const def = library.getMarker(m.markerId);
			if (def && def.name.toLowerCase() === name.toLowerCase()) {
				if (!expectedColor && !instanceColor) return true;
				if (expectedColor && instanceColor === expectedColor.toLowerCase()) return true;
				if (!expectedColor && instanceColor) continue; // colored instance, but we have no color
			}
		}
		return false;
	}

	/* ═══════════════════════ Mutations ═══════════════════════ */

	/** Place or adopt a token for the requested tracker row. */
	async placeToken(opts: {
		name: string;
		display?: string;
		tokenId?: string;
		notePath?: string;
		player?: boolean;
		friendly?: boolean;
		combatantId?: string;
		mapId?: string;
		mapInstanceId?: string;
		borderColor?: string;
	}): Promise<PlaceTokenResult> {
		const handle = this.handle;
		if (!handle) return { success: false, reason: "No active map" };

		const tracker = this.plugin.combatTracker;
		const initialState = tracker.getState();
		const combatantId = opts.combatantId;
		const source = combatantId ? initialState?.combatants.find(combatant => combatant.id === combatantId) : opts;
		if (!source) return { success: false, reason: "This participant is no longer in the tracker" };
		const conflict = combatantId && initialState && this.combatMapConflict(handle, initialState);
		if (conflict) return { success: false, reason: conflict };
		if (combatantId && initialState && this.exactLinks(handle, initialState).has(combatantId)) {
			return { success: false, reason: "This participant is already on the map" };
		}
		const linkedEncounter = handle.config.linkedEncounter;
		const identity = tracker.getCombatIdentity();

		const markerDef = await this.resolveMarkerDefinition(source, new Map());
		if (!this.isCurrentMap(handle)) return { success: false, reason: "The active map changed during placement" };
		const state = tracker.getState();
		const combatant = combatantId ? state?.combatants.find(row => row.id === combatantId) : undefined;
		if (combatantId && (!state || !combatant || tracker.getCombatIdentity() !== identity
			|| linkedEncounter !== handle.config.linkedEncounter || state.mapId !== initialState?.mapId
			|| this.combatMapConflict(handle, state))) {
			return { success: false, reason: "The active map or encounter changed during placement" };
		}

		const borderColor = combatant ? getCombatantBorderColor(combatant)
			: opts.borderColor ?? getCombatantBorderColor(opts.display ?? "");
		const links = state && combatant ? this.exactLinks(handle, state) : new Map<string, MarkerReference>();
		if (combatant && links.has(combatant.id)) return { success: false, reason: "This participant is already on the map" };
		if (!combatant && this.hasMarkerOnMap(markerDef.id, borderColor)) {
			return { success: false, reason: `"${opts.display ?? opts.name}" is already on the map` };
		}
		const prepared = state && combatant ? this.findPreparedToken(handle, markerDef.id, borderColor, this.claimedMarkerIds(handle, state, links)) : undefined;
		const { config } = handle;
		const marker = prepared ?? this.createMarker(markerDef, source, this.findOpenPosition(config,
			config.gridSizeW || config.gridSize || 70, config.gridSizeH || config.gridSize || 70,
			CREATURE_SIZE_SQUARES[markerDef.creatureSize ?? "medium"]));
		handle.saveToHistory();
		if (state && combatant) {
			if (!this.linkToken(handle, state, combatant, marker, borderColor)) {
				return { success: false, reason: "The participant could not be linked to this map token" };
			}
			this.persistCombatLinks(handle, state);
		} else {
			marker.borderColor = borderColor;
		}
		if (!prepared) (config.markers ??= []).push(marker);
		this.commitMap(handle);
		return { success: true, instanceId: marker.id };
	}

	/** Import into a specific renderer, using its normal grid placement. */
	async importEncounterTokens(el: HTMLElement, createPositioner: () => PlacePosition): Promise<ImportTokensResult> {
		const result: ImportTokensResult = { added: 0, linked: 0, unchanged: 0, failed: 0 };
		const handle = this.handle;
		if (!handle || handle.el !== el || !this.isCurrentMap(handle)) {
			return { ...result, reason: "Open the active battle map before importing encounter tokens." };
		}
		const tracker = this.plugin.combatTracker;
		const initialState = tracker.getState();
		if (!initialState?.combatants.length) return { ...result, reason: "Run an encounter before importing tokens." };
		const conflict = this.combatMapConflict(handle, initialState);
		if (conflict) return { ...result, reason: conflict };
		const identity = tracker.getCombatIdentity();
		const linkedEncounter = handle.config.linkedEncounter;
		const isCurrent = (state: CombatState | null): state is CombatState => this.isCurrentMap(handle)
			&& tracker.getCombatIdentity() === identity && !!state && state.mapId === initialState.mapId
			&& linkedEncounter === handle.config.linkedEncounter;
		const staleResult = { ...result, reason: "The active map or encounter changed during import." };

		// Resolve library writes before modifying the map or linking tracker rows.
		const linksBeforeLoad = this.exactLinks(handle, initialState);
		const definitions = new Map<string, MarkerDefinition>();
		const generated = new Map<string, Promise<MarkerDefinition>>();
		for (const combatant of initialState.combatants) {
			if (linksBeforeLoad.has(combatant.id)) continue;
			try {
				definitions.set(combatant.id, await this.resolveMarkerDefinition(combatant, generated));
			} catch (error) {
				console.error("[MapController] Could not prepare encounter token", combatant.display, error);
			}
			if (!isCurrent(tracker.getState())) return staleResult;
		}

		const state = tracker.getState();
		if (!isCurrent(state)) return staleResult;
		const links = this.exactLinks(handle, state);
		const claimed = this.claimedMarkerIds(handle, state, links);
		const pendingIds = new Set(initialState.combatants.map(combatant => combatant.id));
		const combatants = state.combatants.filter(combatant => pendingIds.has(combatant.id));
		const position = createPositioner();
		let savedHistory = false;
		for (const combatant of combatants) {
			const exact = links.get(combatant.id);
			let border = getCombatantBorderColor(combatant);
			if (!border && !combatant.player && !combatant.trap
				&& state.combatants.some(other => other.id !== combatant.id && this.normalized(other.name) === this.normalized(combatant.name))) {
				const siblings = tracker.getState()!.combatants.filter(other => other.id !== combatant.id);
				border = allocateCombatantIdentity(combatant.name, siblings, true, true).borderColor;
			}
			if (exact && combatant.mapId === handle.mapId && combatant.mapInstanceId === exact.id
				&& exact.combatantId === combatant.id && exact.combatEncounterPath === state.encounterPath
				&& (!border || border === exact.borderColor)) {
				result.unchanged++;
				continue;
			}
			const definition = definitions.get(combatant.id);
			if (!exact && !definition) {
				result.failed++;
				continue;
			}
			const prepared = exact ?? (definition ? this.findPreparedToken(handle, definition.id, border, claimed) : undefined);
			const marker = prepared ?? this.createMarker(definition!, combatant,
				position(CREATURE_SIZE_SQUARES[definition!.creatureSize ?? "medium"]));
			if (!savedHistory) {
				handle.saveToHistory();
				savedHistory = true;
			}
			if (!this.linkToken(handle, state, combatant, marker, border)) {
				result.failed++;
				continue;
			}
			claimed.add(marker.id);
			if (prepared) {
				result.linked++;
			} else {
				(handle.config.markers ??= []).push(marker);
				result.added++;
			}
		}

		if (result.added || result.linked) {
			this.persistCombatLinks(handle, state);
			this.commitMap(handle);
		}
		return result;
	}

	private combatMapConflict(handle: MapHandle, state: CombatState): string | undefined {
		if (handle.config.type && handle.config.type !== "battlemap") return "Place encounter tokens on a battle map.";
		if (state.mapId && state.mapId !== handle.mapId) {
			return "Use Link Encounter → Active combat to move this encounter to this battle map.";
		}
		if (handle.config.linkedEncounter && handle.config.linkedEncounter !== state.encounterPath) {
			return "Load the encounter linked to this map, or change its encounter link.";
		}
		return undefined;
	}

	private isCurrentMap(handle: MapHandle): boolean {
		return this.handle === handle && handle.el.isConnected;
	}

	private markerInstances(handle: MapHandle): MarkerReference[] {
		const markers: MapMarker[] = handle.config.markers ?? [];
		return markers.flatMap(marker => [marker, ...(marker.tokenGroup?.members ?? [])]);
	}

	private exactLinks(handle: MapHandle, state: CombatState): Map<string, MarkerReference> {
		const instances = this.markerInstances(handle);
		const byId = new Map<string, MarkerReference | null>();
		for (const marker of instances) byId.set(marker.id, byId.has(marker.id) ? null : marker);
		const links = new Map<string, MarkerReference>();
		const claimed = new Set<string>();
		const liveIds = new Set(state.combatants.map(combatant => combatant.id));
		for (const combatant of state.combatants) {
			if (combatant.mapId !== handle.mapId || !combatant.mapInstanceId) continue;
			const marker = byId.get(combatant.mapInstanceId);
			if (!marker || claimed.has(marker.id)) continue;
			if (marker.combatEncounterPath && marker.combatEncounterPath !== state.encounterPath) continue;
			if (marker.combatantId && marker.combatantId !== combatant.id && liveIds.has(marker.combatantId)) continue;
			links.set(combatant.id, marker);
			claimed.add(marker.id);
		}
		for (const combatant of state.combatants) {
			if (links.has(combatant.id) || (combatant.mapId && combatant.mapId !== handle.mapId)) continue;
			const matching = instances.filter(instance => byId.get(instance.id) === instance && !claimed.has(instance.id) && instance.combatantId === combatant.id
				&& (!instance.combatEncounterPath || instance.combatEncounterPath === state.encounterPath));
			if (matching.length !== 1) continue;
			const marker = matching[0]!;
			links.set(combatant.id, marker);
			claimed.add(marker.id);
		}
		return links;
	}

	private claimedMarkerIds(handle: MapHandle, state: CombatState, links: ReadonlyMap<string, MarkerReference>): Set<string> {
		const claimed = new Set(Array.from(links.values(), marker => marker.id));
		const liveIds = new Set(state.combatants.map(combatant => combatant.id));
		const instanceIds = new Set<string>();
		for (const marker of this.markerInstances(handle)) {
			if (instanceIds.has(marker.id) || (marker.combatantId && liveIds.has(marker.combatantId)
				&& (!marker.combatEncounterPath || marker.combatEncounterPath === state.encounterPath))) claimed.add(marker.id);
			instanceIds.add(marker.id);
		}
		return claimed;
	}

	private findPreparedToken(handle: MapHandle, markerId: string, border: string | undefined, claimed: Set<string>): MarkerReference | undefined {
		const candidates = this.markerInstances(handle).filter(marker => marker.markerId === markerId && !claimed.has(marker.id));
		return (border ? candidates.find(marker => marker.borderColor?.toLowerCase() === border) : undefined)
			?? candidates.find(marker => !marker.borderColor);
	}

	private normalized(value: string): string {
		return value.trim().toLowerCase();
	}

	private async resolveMarkerDefinition(source: TokenSource, generated: Map<string, Promise<MarkerDefinition>>): Promise<MarkerDefinition> {
		const library = this.plugin.markerLibrary;
		const type: MarkerType = source.player ? "player" : source.friendly ? "npc" : "creature";
		const linked = source.tokenId && library.getMarker(source.tokenId);
		if (linked) return linked;
		const note = source.notePath ? this.plugin.app.vault.getAbstractFileByPath(source.notePath) : null;
		const fields = note instanceof TFile ? this.plugin.app.metadataCache.getFileCache(note)?.frontmatter : undefined;
		const fromNote = typeof fields?.token_id === "string" && library.getMarker(fields.token_id);
		if (fromNote) return fromNote;

		if (source.notePath) {
			const matching = library.getAllMarkers().find(marker => marker.combatNotePath === source.notePath);
			if (matching) return matching;
		} else if (!source.tokenId) {
			const matches = library.findMarkersByName(source.name).filter(marker => marker.type === type && !marker.combatNotePath);
			if (matches.length === 1) return matches[0]!;
		}

		const key = JSON.stringify([source.notePath, source.tokenId, this.normalized(source.name), type]);
		const inProgress = generated.get(key);
		if (inProgress) return inProgress;
		const size: string = typeof fields?.size === "string" ? this.normalized(fields.size) : "medium";
		const creatureSize: CreatureSize = Object.prototype.hasOwnProperty.call(CREATURE_SIZE_SQUARES, size) ? size as CreatureSize : "medium";
		const now = Date.now();
		const definition: MarkerDefinition = {
			id: library.generateId(),
			name: source.name,
			type,
			icon: source.player ? "🛡️" : source.friendly ? "🧑" : "👹",
			backgroundColor: source.player ? "#2563eb" : source.friendly ? "#16a34a" : "#dc2626",
			borderColor: "#ffffff",
			combatNotePath: source.notePath,
			creatureSize,
			createdAt: now,
			updatedAt: now,
		};
		const creating = library.setMarker(definition).then(() => definition);
		generated.set(key, creating);
		return creating;
	}

	private createMarker(definition: MarkerDefinition, source: TokenSource, position: MarkerReference["position"]): MarkerReference {
		const { darkvision, blindsight, tremorsense, truesight } = definition;
		return {
			id: `marker_inst_${crypto.randomUUID()}`,
			markerId: definition.id,
			position,
			placedAt: Date.now(),
			layer: source.player || source.friendly ? "Player" : "DM",
			darkvision, blindsight, tremorsense, truesight,
		};
	}

	private linkToken(handle: MapHandle, state: CombatState, combatant: Combatant, marker: MarkerReference, border?: string): boolean {
		const tracker = this.plugin.combatTracker;
		if (!tracker.linkCombatantToMap(combatant.id, handle.mapId, marker.id, border)) return false;
		const linked = tracker.getState()?.combatants.find(row => row.id === combatant.id);
		marker.combatantId = combatant.id;
		marker.combatEncounterPath = state.encounterPath;
		const assignedColor = linked && getCombatantBorderColor(linked);
		if (assignedColor) marker.borderColor = assignedColor;
		return true;
	}

	private persistCombatLinks(handle: MapHandle, state: CombatState): void {
		if (state.encounterPath) handle.config.linkedEncounter = state.encounterPath;
		void this.plugin.combatTracker.saveCombat().catch(error => {
			console.error("[MapController] Could not save combat token links", error);
			new Notice("Token links are active, but saving combat failed.");
		});
	}

	private commitMap(handle: MapHandle): void {
		handle.redrawAnnotations();
		handle.syncPlayerView();
		handle.save();
	}

	/**
	 * Remove a placed token by its instance id.
	 */
	removeToken(instanceId: string): boolean {
		if (!this.handle) return false;
		const { config, redrawAnnotations, saveToHistory, syncPlayerView, save } = this.handle;
		const markers: MarkerReference[] = config.markers;
		const idx = markers.findIndex((m) => m.id === instanceId);
		if (idx < 0) return false;

		saveToHistory();
		markers.splice(idx, 1);
		redrawAnnotations();
		syncPlayerView();
		save();
		return true;
	}

	/**
	 * Remove all placed tokens whose MarkerDefinition.id matches.
	 */
	removeTokenByMarkerId(markerId: string): number {
		if (!this.handle) return 0;
		const { config, redrawAnnotations, saveToHistory, syncPlayerView, save } = this.handle;
		const markers: MarkerReference[] = config.markers;
		const toRemove = markers.filter((m) => m.markerId === markerId);
		if (toRemove.length === 0) return 0;

		saveToHistory();
		config.markers = markers.filter((m) => m.markerId !== markerId);
		redrawAnnotations();
		syncPlayerView();
		save();
		return toRemove.length;
	}

	/* ═══════════════════════ Helpers ═══════════════════════ */

	/**
	 * Find an open grid position for a new token.
	 * Starts near the map centre and spirals outward.
	 */
	private findOpenPosition(config: any, gridSizeW: number, gridSizeH: number, sizeSquares: number): { x: number; y: number } {
		const ox = config.gridOffsetX || 0;
		const oy = config.gridOffsetY || 0;
		const w = config.dimensions?.width || 2000;
		const h = config.dimensions?.height || 2000;
		const halfTokenW = (sizeSquares * gridSizeW) / 2;
		const halfTokenH = (sizeSquares * gridSizeH) / 2;
		const stepX = sizeSquares < 1 ? gridSizeW * sizeSquares : gridSizeW;
		const stepY = sizeSquares < 1 ? gridSizeH * sizeSquares : gridSizeH;
		const markers: MarkerReference[] = config.markers || [];

		// Centre of map in grid coords
		const centreCol = Math.round((w / 2 - ox - halfTokenW) / stepX);
		const centreRow = Math.round((h / 2 - oy - halfTokenH) / stepY);

		// Check if a grid cell is occupied
		const isOccupied = (col: number, row: number): boolean => {
			const cx = ox + col * stepX + halfTokenW;
			const cy = oy + row * stepY + halfTokenH;
			const threshold = Math.min(gridSizeW, gridSizeH) * 0.4;
			return markers.some((m) => {
				const dx = m.position.x - cx;
				const dy = m.position.y - cy;
				return Math.sqrt(dx * dx + dy * dy) < threshold;
			});
		};

		// Spiral outward from centre
		for (let ring = 0; ring < 30; ring++) {
			for (let dc = -ring; dc <= ring; dc++) {
				for (let dr = -ring; dr <= ring; dr++) {
					if (Math.abs(dc) !== ring && Math.abs(dr) !== ring) continue; // perimeter only
					const col = centreCol + dc;
					const row = centreRow + dr;
					if (!isOccupied(col, row)) {
						return {
							x: ox + col * stepX + halfTokenW,
							y: oy + row * stepY + halfTokenH,
						};
					}
				}
			}
		}

		// Fallback: offset from centre
		return { x: w / 2 + markers.length * gridSizeW, y: h / 2 };
	}
}
