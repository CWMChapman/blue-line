# CLAUDE.md

## Commands

- npm run dev # Vite dev server (proxy mounted as middleware)
- npm test # Vitest
- npm run build # type-check + production build
- npm run proxy # proxy alone
- npm run lint # ESLint + Prettier check
- npm run test:e2e # Playwright in installed Chrome; streams Apple's test streams (needs network)

## Rules

- Plan first. For each milestone, write a short plan (files, functions, tests) and wait for my OK before writing code.
- Tests first. Write a failing test, then the code. Keep steps small; one commit per step with a clear message.
- Balanced, readable history: someone reviewing the repo should be able to follow how it was built. Each commit is one coherent change with a clear message (for example, a test helper; a group of related tests; a feature step and its tests), not a whole feature at once and not a scatter of tiny edits. Each commit builds and passes tests.
- One milestone or feature per branch and pull request, small enough to review in one sitting.
- A bug fix starts with a failing test that reproduces the bug.
- Before calling a step done, run `npm test`, `npm run lint` and `npm run build`, and `npm run test:e2e` when the player, the UI or the proxy changes. Say what was run, and what was checked on a TV and what was not.
- Files marked [MINE] in the plan: explain the approach and review my code, but do not write the core logic unless I ask.
- No new dependencies without asking. Allowed: vite, vitest, typescript, @types/node, jsdom, @types/jsdom, eslint, @eslint/js, typescript-eslint, prettier, @vitejs/plugin-legacy, terser (its minifier), playwright, @playwright/test, mp4box.
- TypeScript strict mode. No `any` without a comment saying why.
- No UI framework. Plain DOM.
- Never commit media files or feed contents. Test fixtures are small hand-written playlists, feeds and synthetic TS packets.
- Repo docs (README, NOTES.md, commit messages) describe the app and its engineering only.
- Code must stay transpilable for old engines: no top-level await in app code.
- Check any new web API against the oldest targets before using it: Chromium 76 (2021 Samsung TVs) and the legacy bundle's `chrome >= 53`.
- Feeds, playlists and media are untrusted input. Their text reaches the page through `textContent` only, never as markup. A change to the proxy's address check needs a test for each address form it refuses.
- Server code runs in Node directly via type stripping: import local files with the `.ts` extension and use only erasable TypeScript syntax (no enums, namespaces or parameter properties).
- When you get something wrong and I correct it, suggest a line to add to this file.
