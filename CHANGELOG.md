# Changelog

## 0.4.0

### Added

- `<cad-viewer>` web component (`cad-blueprint/element`, also registered by the IIFE build): `src`, nested JSON or the `data` property,
  empty and error states, DOM events.
- Full toolbar (`toolbar: 'full'` or a list of tools): sheets, layers, ruler, dark screen.
- `zoomTo(id)` and `highlight(id)`, including block inserts and entities inside viewports.
- Ruler with snapping to endpoints, midpoints, centers and quadrants; real units inside scaled viewports. `collectSnapPoints` in the core.
- Dark screen in the style of AutoCAD (`theme`, `setTheme`, `createDarkInk`).
- Plot styles: presets, rules by color index and AutoCAD `.ctb` files (`plotStyle`, `parseCtb`, `renderSvg(doc, { ink })`).
- English and Russian tooltips, custom `messages`.
- `llms.txt`.

### Changed

- Toolbar tooltips follow the page language and are English by default. They used to be always Russian.
- Drawings with more than 1000 SVG elements move as a ready picture during zoom and pan and are redrawn sharply after a short pause.

### Fixed

- Clicks select entities when the viewer is inside a shadow root.
- `setDocument` no longer fails when the new document has no current sheet.
- A damaged drawing leaves no empty shell in the container.

## 0.3.2

- Export of very large drawings to DXF, `maxEntities` limit on import, a warning about skipped hatches.
- Smooth trackpad zoom, click tolerance, layer visibility kept with `keepView`.

## 0.3.1

- A click on a filled shape reports its entity id.
