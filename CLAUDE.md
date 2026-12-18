# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev          # start the Astro dev server (localhost:4321)
npm run build         # production build to ./dist/
npm run preview       # preview the production build locally
npm run astro -- --help   # Astro CLI help (e.g. `npm run astro check`)
npm run resume        # regenerate public/resume*.docx and .pdf from resume.json (PDFs need LibreOffice)
```

When driving the dev server from an agent session, run it in the background so it doesn't block the terminal:

```bash
astro dev --background
astro dev stop
astro dev status
astro dev logs
```

There is no test suite, linter, or type-check script configured in this project.

## Architecture

This is a single-page Astro site (no framework islands, no client-side JS beyond what Astro emits by default). Everything renders from one page.

- **[src/pages/index.astro](src/pages/index.astro)** is the only route and contains the entire page's markup/layout, section by section (hero, tools strip, LaraKube deep-dive, skills, experience, contact, footer).
- **[resume.json](resume.json)** ([JSON Resume](https://jsonresume.org/schema) format) is the single source of truth for work history, education and resume skills. `src/data/site.ts` builds the site's Experience timeline from its `work` entries (an entry with no `summary` folds into the previous role at the same employer), and `scripts/resume/build.mjs` (dependency-free) writes two resumes from it: the designed `public/resume.docx/.pdf` and the plain single-column `public/resume-ats.docx/.pdf` for job-site autofill, where each role repeats its company on its own line. Edit resume.json, then run `npm run resume` and commit the regenerated files.
- **[src/data/site.ts](src/data/site.ts)** holds the rest of the copy and content as typed exports (`person`, `hero`, `tools`, `larakube`, `skills`, `experience`, `contact`, `footer`, etc.). Content edits belong here, not in the template — `index.astro` only maps this data into markup.
- **[src/components/](src/components/)**:
  - `Icon.astro` renders a [simple-icons](https://simpleicons.org) brand logo as inline SVG at build time from a slug (e.g. `"laravel"`). It auto-corrects near-white *and* near-black brand colors to the theme-adaptive `--ink` token, so logos stay visible on both the light paper and the dark panel (the toggle below). Brands simple-icons doesn't carry (AWS, LinkedIn) fall back to the Iconify `logos` collection instead, rendered on a fixed light chip since those ship baked-in official colors that assume a light surface.
  - `Chip.astro` wraps `Icon` into a tech pill; used for tool/skill lists.
  - `Lucide.astro` hand-inlines a small fixed set of Lucide icon paths (no icon package dependency) — extend its `paths` map and `Props['name']` union to add more.
- **[src/styles/global.css](src/styles/global.css)** is the single stylesheet for the whole site (not component-scoped `<style>` blocks), imported once from `index.astro`. Theming is via CSS custom properties defined on `:root` (`--ink`, `--accent`, `--paper`, `--muted`, etc.).

## Local dev environment

This project is run locally through LaraKube (see `.larakube.json`): the dev server executes inside a k3s pod behind Traefik at `https://portfolio.test`, not directly on the host. `astro.config.mjs` configures Vite's `server.allowedHosts`/HMR accordingly (Vite 6+ otherwise rejects the Traefik-proxied `Host` header), and `watch.usePolling` because inotify doesn't reliably cross the hostPath/VirtioFS boundary on macOS.

Production is a static-assets-only Cloudflare Worker (`portfolio`, Workers Builds connected to `github.com/luchtech/portfolio`: `npm run build` then `wrangler deploy`). The root `wrangler.jsonc` serves `dist/` with no SSR adapter; don't remove it, or Workers Builds auto-runs `astro add cloudflare` and the build breaks. Response headers (security headers, immutable caching for `/_astro/*`) live in `public/_headers`; `not_found_handling: "404-page"` serves `dist/404.html` (from `src/pages/404.astro`). The nightly rebuild (to refresh the build-time YouTube playlist fetch) is a Cloudflare Worker cron in `workers/playlist-refresh/` that POSTs to the site Worker's build deploy hook; it's deployed by hand with wrangler, not by CI. LaraKube is used for local dev only; the earlier self-hosted deploy to the `luchtech-vps` k3s box was removed.
