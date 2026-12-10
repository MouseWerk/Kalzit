# Kalzit UI

The web interface of Kalzit: React 19 with the React Compiler, TypeScript, Vite, TanStack Router
and TanStack Query. No CSS framework, no component library, no web fonts. The production build in
`dist/` is embedded in the server binary and served from the same origin as the API.

## Scripts

| Command                 | What it does                                                                                                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`           | Dev server with hot reload; proxies `/api`, `/healthz` and `/readyz` to the server on `http://127.0.0.1:3000`                                                                                                                                  |
| `npm run build`         | Typecheck, then production build to `dist/`                                                                                                                                                                                                    |
| `npm run typecheck`     | TypeScript, strict                                                                                                                                                                                                                             |
| `npm run lint`          | Biome lint, warnings fail                                                                                                                                                                                                                      |
| `npm run format`        | Biome format, writes changes                                                                                                                                                                                                                   |
| `npm run format:check`  | Biome format, checks only                                                                                                                                                                                                                      |
| `npm run check`         | Biome lint, format and import order together                                                                                                                                                                                                   |
| `npm test`              | Vitest: unit, component and guard tests                                                                                                                                                                                                        |
| `npm run e2e`           | Playwright against the release binary; see "Testing contracts" in `docs/ARCHITECTURE.md`                                                                                                                                                       |
| `npm run e2e:sweep`     | The UI sweep, on demand: every page per theme, language and width; see `docs/quality/ui-pass-2026-11.md`                                                                                                                                       |
| `npm run screenshots`   | Regenerates the README images in `docs/screenshots/`; rerun it when a change is visible in the UI                                                                                                                                              |
| `npm run visual`        | Visual comparison against the baselines in `MouseWerk/kalzit-visual` (commit in `e2e/visual/baselines.lock`): every screen, light and dark, at 360, 1280, 2560, 3440 px, 30 of them also at 1280 px 2x. Linux only: elsewhere every test skips |
| `npm run visual:update` | Writes the baselines of the screens that changed into a checkout of `kalzit-visual` (`KALZIT_VISUAL_BASELINES`), for a pull request there and a lock bump here; see "Visual comparison" in `docs/process.md`                                   |

Node 26 or newer. Start the server first (it listens on port 3000), then `npm run dev`. On a fresh data folder the UI
opens the setup page; the setup code is in `setup-token.txt` in the server's data folder.

## Structure

```
index.html            No inline script or style (CSP script-src 'self'; style-src 'self')
public/theme-boot.js  Applies the stored theme before the first paint
src/
  main.tsx            Entry
  app/                Query client, router, base routes and the sign-in guard (_app)
  api/client.ts       The only HTTP client; maps every failure to ApiError with a code
  api/auth.ts         Setup, sign in, sign out, current user; response shape checks
  api/orgs.ts         The current organization with its permissions
  auth/               Setup and sign-in pages, validation, safe redirect after sign in
  features/<area>/    One folder per area: routes.tsx, nav.ts (its navigation entry), pages
  features/nav.ts     The navigation entries of all areas, in display order
  org/                Current organization and useOrgPermissions() for hiding actions
  shell/              App shell: sidebar, account menu, theme and language choice
  pages/              Home, not found, error page
  components/         Small shared pieces: text field, form alert, empty state, icons
  i18n/               <lang>/start/<area>.json: the texts the first page load uses, combined per
                      language in en.ts and de.ts, a chunk each, loaded when shown (i18n.ts);
                      <lang>/<area>.json: every other text, one chunk per area and language,
                      loaded with a lazy module that uses it (deferred.ts, gates.json).
                      Add a text to its area's file and run `npm run i18n:split`, which moves
                      keys between the two by where they are used (scripts/i18n-split.mjs)
  theme/              Theme store: system, light, dark, high contrast
  lib/                Escape layer stack, preference storage, document title
  styles/             tokens.css (all colors, weights, radii, layers), layered stylesheets
  test/               Test helpers: fake server, console guard, CSS reader, contrast math
```

## Rules the tests enforce

- Each area's catalog holds only keys starting with `<area>.`, no key sits in two files, and
  German and English files match key for key.
- The start catalog holds exactly the keys the modules of the first page load name, and every
  `import()` of a module that names an area's other keys loads that area with it (`npm run
  i18n:split` brings both up to date; the build checks). Such a module looks no text up while it
  loads, only when it renders or runs. A key no catalog has shows as itself and logs a console
  error, as does `hasMessage` on a key of an area not loaded yet; either fails any unit or e2e
  test.
- Every page except setup and sign-in hangs under the `_app` sign-in guard route.
- Both catalogs have the same keys and placeholders, no emoji, no space before an ellipsis, no
  leftovers of the other language; German uses „du“ and „…“ quotes; words listed under „Nicht
  verwenden / Avoid“ in `docs/glossary.md` appear nowhere.
- The design rules below cover every stylesheet under `src`, area styles included (in the
  components layer).
- Literal colors, font weights, z-index layers and radii only in `tokens.css`; spacing and font
  sizes from tokens; no accent or status colored frames on hover, focus, selected or current
  states; no colored bars on the left; focus ring only from `--focus-outline` on `:focus-visible`;
  AA contrast for every token pair in every theme.
- Network access only through `src/api/client.ts`; no inline script, style or handlers in
  `index.html`.
- Any console warning or error during a test fails it, unless the test declares it as expected.
- Every e2e test runs the glitch sentinels (layout shifts, long frames, lost focus, scroll jumps,
  error toasts, duplicate saves), and the layout relation rules run on the main pages; both
  ratchet against what main shows. See `e2e/README.md`.

## Expected browser console entry

Signed out, the sign-in page asks `GET /api/me` whether a session exists. The server answers 401
`unauthenticated`, and browsers log that as "Failed to load resource" however the app handles it.
This one request is expected; end-to-end tests allow-list exactly it. While setup is still
needed, the UI asks only `GET /api/setup` and never calls `/api/me`, so the setup page loads
without that entry.
