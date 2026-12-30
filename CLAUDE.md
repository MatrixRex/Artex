# Artex

## UI work

Before building or changing any UI in `apps/web`:

1. Read `docs/design-system.md` (Apple HIG dark mode: tokens, type, 4 px grid, controls, states).
2. Find the matching pattern in the catalogue, `apps/web/src/design/main.tsx` (served at `/design.html` in dev), and copy
   its markup and classes. Use the shared classes and `components/ui` components; never restyle them in place.
3. If no pattern fits, add one to the catalogue first, then use it in the app. When you change a pattern in the app, change
   its catalogue entry in the same commit.
4. Run `pnpm --filter @studio/web lint:ui` (`scripts/check-ui.mjs`; it also runs in the web build). It fails on raw colours,
   stock text sizes, radii and shadows, off-grid spacing and hex colours in components.
