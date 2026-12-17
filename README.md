# AJM Christmas Memories — Phases 1 to 3

A cinematic scroll-story website for Agni Jwala Ministries' Christmas celebration, built the same way as the Rovix AI portfolio: one rounded frame per chapter, scenes layered inside it and moved by scroll.

Phase 2 adds face search: a guest takes a selfie and gets back the event photos they appear in. The technical details (architecture, schema, API, model licences, privacy) are in [docs/PHASE2.md](docs/PHASE2.md).

## Stack
- Next.js 16 / React 19 / TypeScript
- GSAP + ScrollTrigger
- Lucide React icons
- Fonts: Cormorant Garamond (headings) and Plus Jakarta Sans (text), from Google Fonts
- Phase 2: PostgreSQL (PGlite embedded locally, any PostgreSQL 14+ in production, optional pgvector), ONNX Runtime with the YuNet face detector and SFace face recogniser, sharp, Vitest

## Run locally

Requires Node.js 20.9 or newer.

```bash
npm install
npm run setup     # downloads and checks the two face models, copies browser assets, creates .env.local secrets
npm run dev
```

Open http://localhost:3000. The first API request creates the local database in `.data/` and indexes the demo photos (about 20 seconds once).
Without `.env.local`, development secrets are generated in `.data/dev-secrets.json`; the admin password is printed in the dev server log.

- `npm test` runs all automated tests (unit, API, face evaluation, performance, Google Drive integration, restart recovery, Drive performance). `npm run test:drive` runs only the Drive integration tests.
- For a production build: `npm run build`, then `npm start`. Production refuses to start face search without `BIOMETRIC_KEY`, `SESSION_SECRET` and `ADMIN_PASSWORD`, and must be served over HTTPS (cookies are Secure).

## Pages
- `/` — the story website
- `/find`: face search. Consent, camera with live guidance (or choose a photo), matching, a personal gallery with downloads and ZIP, and deleting your search. Public albums can be browsed without face search.
- `/admin`: team dashboard behind the team password, on live data: Overview, Event folders (Google Drive folder → album mapping), Photos (search, filter, publish, archive, re-index, delete), Sync monitor, AI indexing (Phase 2 face search controls), and **Integrations**: Google Drive, API credentials, Connection logs, Sync settings. Guest requests and Gallery settings are labelled Phase 4 previews with sample rows.

## Google Drive (Phase 3)

Set up a Google Cloud OAuth client (Web application, scope `drive.readonly`), then in Admin → Integrations → API credentials paste the Client ID and Secret, and connect on Google Drive. New photos in mapped Drive folders are imported automatically, the originals kept unchanged, indexed for face search and published. Full setup, API, database changes, test results and limitations: [docs/PHASE3.md](docs/PHASE3.md).

## The story, chapter by chapter
1. **The Beginning** (`CinematicHero`): snowy peaks at blue hour, a glowing star. Scrolling pushes the camera into the star until its light fills the frame.
2. **The Christmas Story**: out of the light comes an old town at night; rounded photo panels float past at their own depths.
3. **The Nativity**: the star brightens and the nativity scene opens out of it through a circular mask, with a slow controlled zoom.
4. **The Celebration** (`StoryChapter`): a photo collage gathers, then its centre photo opens to fill the frame and the night's moments float in.
5. **Your Memories** (`CelebrationGallery`): a pinned sideways gallery. Each photo is unmasked as it arrives and drifts inside its frame. On phones it becomes a vertical list.
6. **Find Your Photos** (`MemoryDiscovery`): a drawn instant camera. Its aperture closes as you scroll, it flashes, and prints fan out. Consent promises sit beside the call to action.

Then About (a statement that lights up word by word), contact, and the footer.

## Components
| File | What it is |
| --- | --- |
| `components/Experience.tsx` | The page: section order, scroll spy, progress bar |
| `components/FloatingNavbar.tsx` | Brand, floating pill links, Find Photos button, full-screen menu on small screens |
| `components/FloatingSideNavigation.tsx` | Icon rail on the left, one button per chapter |
| `components/CinematicHero.tsx` | Chapters 01–03 in one pinned frame |
| `components/FeaturedMemoryCard.tsx` | Hero card that steps through featured memories |
| `components/ExperienceCards.tsx` | The other hero cards, including Find Your Photos |
| `components/StoryChapter.tsx` | Chapter 04, the celebration |
| `components/CelebrationGallery.tsx` | Chapter 05, the sideways memories gallery |
| `components/MemoryDiscovery.tsx` | Chapter 06, the camera and consent |
| `components/About.tsx` | About section |
| `components/PremiumFooter.tsx` | Contact card and footer |
| `components/FloatingCTA.tsx` | Floating Find My Photos button |
| `components/ParallaxImage.tsx` | Reusable masked photo that drifts in its frame (used in About). The pinned chapters do the same inside their own timelines. |
| `components/Star.tsx`, `Snow.tsx`, `Cursor.tsx` | The star, falling snow and the mouse ring |
| `components/Words.tsx` | Splits headings into masked words for the rise animation |
| `components/Photo.tsx` | Responsive `<img>` for the 900 / 1920 px photo pair |
| `components/data.ts` | Navigation and the memories list |
| `components/FindPhotos.tsx`, `AdminDashboard.tsx` | The `/find` and `/admin` pages |
| `components/find/*` | Camera capture, match results, gallery, photo grid and lightbox (Phase 2) |
| `components/admin/FaceSearchAdmin.tsx` | Live face search admin (Phase 2) |
| `lib/face/*` | Face detection decoding, alignment, maths, quality checks and camera helpers (shared by browser and server) |
| `lib/server/*` | Backend: database, encrypted face index, indexing and search jobs, auth, retention, API handlers |

## Photos
All photos live in `public/scenes/` as `<name>-900.webp` and `<name>-1920.webp`. They are free-licence photos (CC0, CC BY, CC BY-SA) from Wikimedia Commons, rawpixel and StockSnap, listed with their authors in `public/scenes/CREDITS.md`. CC BY and CC BY-SA photos need that credit kept somewhere on the site, or replace them with your own.

To replace a photo with your own event photos, either:
- save two WebP files with the same name (900 and 1920 px wide), or
- edit `scripts/images.json` (each entry is a name and a source URL) and run `npm run images`.

## Accessibility and performance
- Reduced motion: scenes cross-fade instead of zooming, the gallery scrolls natively, snow is off.
- Only transforms, opacity and clip-path are animated. Every GSAP set-up is reverted when its component unmounts.
- Photos below the hero load lazily and are decoded while the page is idle.
- Keyboard: skip link, visible focus, Escape closes the menu and the lightbox, arrow keys move through the lightbox.

## Before publishing
1. Replace the sample photos with approved AJM event photos.
2. Check all copy with the ministry team, especially About and the event names on `/find`.
3. Connect the contact form (it confirms on screen only).
4. Turn off the demo data (`AJM_DEMO_SEED=0`, off by default in production) and upload real event photos only under the ministry's photo and consent policy.
5. Have the privacy notice on `/find` reviewed for your jurisdiction (biometric data is special-category data in many places).
6. Phase 3: Google Drive import. Phase 4: the full CRM.
