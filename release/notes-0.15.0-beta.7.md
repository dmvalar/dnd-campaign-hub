# D&D Campaign Hub 0.15.0-beta.7

**Beta / unstable release from `dev`.** Fixes image projection from token notes opened in separate Obsidian windows. Includes all beta.6 initiative, token-linking and note-menu improvements. Physical monitor and desktop acceptance testing remains pending.

## Fixed since beta.6

- Image projection actions now work in existing and newly opened popout windows, including notes opened from a battlemap token's **Open Note in New Window** action.
- Right-click image projection covers reading view, Live Preview, native image views and room-note popovers. Live Preview no longer replaces the image action with a competing note menu.
- Exact resource and source-note link resolution chooses the correct vault image even when filenames repeat or include spaces, hashes and encoded characters.
- Monitor enumeration uses the window where the projection action was requested, preserving screen-access activation from popouts.
- Window listeners are detached when windows close or the plugin unloads.

## Choose any monitor

Right-click an image and choose **Project to monitor…**, then select the desired display. You can use a monitor that is not already showing a battlemap and do not need to start a projection session first.

Existing managed and direct projection monitors also have shortcuts. The monitor picker offers **Stop handout on …** for standalone images; stopping an overlay restores the previous map or primary content.

Rendered web images, embedded image data and blob images use the same projection workflow as vault files. AVIF, APNG and ICO files are recognized alongside PNG, JPEG, GIF, WebP, SVG and BMP. Images remain subject to their source availability and Obsidian's rendering support.

## Install or update

Download `main.js`, `manifest.json` and `styles.css` into your test vault's `.obsidian/plugins/dnd-campaign-hub/` directory, then reload Obsidian. The attached `dnd-campaign-hub-0.15.0-beta.7.zip` contains those same three files at its root. Minimum Obsidian version: 1.5.0.

BRAT users can select `v0.15.0-beta.7` explicitly for `dmvalar/dnd-campaign-hub`.

## Validation and acceptance

- TypeScript check, all **573 tests across 47 files**, and production build passed.
- **47 additional tests** cover popout registration/cleanup, native and Live Preview menus, source-aware image paths, rendered image sources, selection of unused monitors, origin-window screen enumeration, and managed/direct handout restoration.
- Before stable release, manually open a token note in a popout, right-click its image and select each intended physical monitor. Also check Live Preview and stopping an image over an active battlemap. These desktop display checks remain pending.

Report issues at [GitHub Issues](https://github.com/dmvalar/dnd-campaign-hub/issues) with version `0.15.0-beta.7`, the image source type, reproduction steps and relevant console errors.

See the [changelog](https://github.com/dmvalar/dnd-campaign-hub/blob/v0.15.0-beta.7/CHANGELOG.md) and [changes since beta.6](https://github.com/dmvalar/dnd-campaign-hub/compare/v0.15.0-beta.6...v0.15.0-beta.7).
