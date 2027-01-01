# WebRanking — The Ranking Overtime

A tournament management and esports ranking platform for the Overtime community. WebRanking brings tournament registration, match results, player and team rankings, community activities, and Discord integration into one application.

**Live website:** [therankingovertime.com](https://therankingovertime.com)

## Contents

- [Quick start](#quick-start)
- [Development login](#development-login)
- [Features](#features)
- [Project structure](#project-structure)
- [Discord integration](#discord-integration)
- [Configuration](#configuration)
- [REST API](#rest-api)
- [Development and testing](#development-and-testing)
- [Production deployment](#production-deployment)
- [Security and data management](#security-and-data-management)
- [Further documentation](#further-documentation)

## Quick start

### Prerequisites

- Node.js 22 or later
- npm
- A Discord application and bot token **only** if you intend to use real Discord integration

Run the following commands from the repository root:

```bash
npm install
npm run setup
npm run dev
```

For a local solo tournament, register the first N development clients (the
players must already be linked to the tournament's game and have a valid
position and rank):

```powershell
$env:NODE_ENV = 'development'
$env:TEST_LOGIN_ENABLED = '1'
npm run register:dev-clients -- <tournament-id> <number-of-clients>
```

The script uses the configured local SQLite database, skips clients already
registered, and reports individual failures. Registration must be open.

The setup command initializes the local SQLite database, generates server-side API keys and admin credentials, and seeds sample data. It also creates the local environment configuration files. To initialize an empty database without sample data, use `npm run setup -- --no-demo` instead.

| Service           | Technology                            | Local address                                     |
| ----------------- | ------------------------------------- | ------------------------------------------------- |
| Web               | Next.js 16, React 19, TypeScript      | [localhost:3000](http://localhost:3000)           |
| API               | Express 5, TypeScript, Prisma, SQLite | [localhost:4000](http://localhost:4000)           |
| API documentation | OpenAPI 3, Swagger UI                 | [localhost:4000/docs](http://localhost:4000/docs) |
| Discord bot       | discord.js 14                         | Optional; runs in Discord                         |

The bot remains inactive until `DISCORD_TOKEN` is configured. The website and API can be used without it. On Windows, you can also launch the project using `start-webranking.bat`.

### Admin access

Setup prints the generated administrator password and private login URL. Both values are stored in `apps/web/.env.local` as `ADMIN_PASSWORD` and `ADMIN_PATH`. Keep them private.

- If `ADMIN_PATH` is configured, visit `http://localhost:3000/<ADMIN_PATH>`.
- If it is empty, use [localhost:3000/admin/login](http://localhost:3000/admin/login).
- The admin dashboard is available at `/admin` after authentication.

The private login path is an additional visibility measure, not a replacement for proper authentication.

#### ไอดีผู้ช่วย (helper logins)

- เจ้าของเว็บสร้างไอดีให้ลูกน้องที่ `/admin/staff` (เมนู "ไอดีผู้ช่วย") ระบบสุ่มไอดีและรหัสผ่านให้ รหัสแสดงครั้งเดียว
- ผู้ช่วยเข้าที่หน้าล็อกอินเดียวกัน ใส่ไอดี + รหัสผ่าน (เจ้าของเว็บเว้นช่องไอดีว่าง ใส่รหัสเดิม)
- ผู้ช่วยจัดทัวร์ โพสต์ทัวร์ เช็คสาย ลงผล และตัดสินเรื่องการแข่งได้ทั้งหมด แต่เข้าโฆษณา API key ตั้งค่าเว็บ เกม ถังขยะ และหน้าไอดีผู้ช่วยไม่ได้ (API กันซ้ำอีกชั้น)
- ทุกการแก้ไขของผู้ช่วยถูกบันทึกในหัวข้อ "ใครทำอะไร" ปิดไอดีหรือสุ่มรหัสใหม่ = ผู้ช่วยหลุดจากระบบทันที
- ใส่ Discord ID ของผู้ช่วย บอทจะให้ใช้ปุ่มและคำสั่งผู้จัดได้ (ยกเว้น `/trash`)

## Development login

Test member features locally without connecting to Discord.

Add the following to `apps/web/.env.local`:

```dotenv
TEST_LOGIN_ENABLED=1
```

Seed the 24 development player accounts using PowerShell:

```powershell
$env:NODE_ENV = 'development'
$env:TEST_LOGIN_ENABLED = '1'
npm run seed:dev-accounts
npm run dev
```

Open [localhost:3000/login?test=client](http://localhost:3000/login?test=client) and select **Client 01–24**. Use separate browser profiles or private windows to test multiple users simultaneously. Test login clears any admin session in the same browser.

The seed creates player profiles and reserve signups with balanced ranks and positions for Kuroko's Basketball: Street Rivals. It is repeatable and preserves existing match history and MMR. Test players are not automatically registered in a tournament or enrolled in a season.

Development login requires an explicit opt-in and is restricted to localhost in development mode. It is not available in production.

See [DEV-TEST-ACCOUNTS.md](DEV-TEST-ACCOUNTS.md) for fixture details.

## Features

### Rankings and match statistics

- Game-specific player and team rankings, MMR, recent form, and leaderboard movement.
- Player MMR starts at 1,000 and uses Elo-style updates, with higher weighting for the first three placement matches. MVP and SVP bonuses apply per game.
- Seven player tiers: Bronze, Silver, Gold, Platinum, Diamond, Master, and Legend.
- Match series and individual game scoreboards, including points, rebounds, blocks, steals, assists, loose-ball recoveries, ratings, MVP, and SVP.
- Player identity is linked to the in-game UID and server, preserving statistics when names change.
- Search across players, teams, and tournaments; merge duplicate player records through the admin dashboard.
- Live draft statistics from vMix, including pick rates, ban rates, win rates, and individual game drafts.
- Character statistics per character (forms such as SP and Last Game merged) or per form, with how many of the games played they cover. Picks read from an earlier tournament's result pictures live in `apps/api/prisma/data/*-drafts.json` and are added once by setup. Discord: `/tour picks`.

### Tournament management

Supports single elimination, double elimination, and round robin tournaments, with configurable series lengths, registration modes, schedules, team sizes, and late-arrival allowances.

**Team registration:** Captains register rosters, manage team members, and withdraw until the registration rules lock their roster. Organizers can edit registrations, seed brackets, schedule matches, manage disputes, and record results.

**Solo registration:** Solo tournaments use the same tournament model with `entryMode: SOLO`, rather than a separate competition type.

1. Create a tournament and enable solo registration.
2. Players select their character, in-game rank, and position (Guard, Forward, Center, or All Around), and attach a screenshot of their rank. The rank is picked again on every sign-up (the website shows the previous one only as a hint), because ranks change between tournaments. Changing a sign-up needs a new screenshot only when the rank changes. In Discord the 🙋 form has a picture field; a new member's form is full, so the bot asks for the picture in a second step (📷 แนบรูปแรงค์). Organizers open each picture with "📷 ดูรูปแรงค์" in the tournament's draw tab. Older sign-ups and players the organizer types in may have no picture. `SoloSignup.rankProofUrl` is new (additive; `npm run setup -- --no-demo` adds it).
3. Generate a team allocation that balances ranks and positions. Extra players become reserves. Organizers can preview and regenerate the allocation.
4. Confirm the allocation to close registration and lock the roster. If eligible players or their draw data changed after the preview, generate a fresh allocation before confirming.
   Each drawn team's captain (👑, the first drawn player with Discord) can name the team until the first match starts (the roster lock): on the website in the team card on "ของฉัน", or in Discord with ✏️ ตั้งชื่อทีม under the drawn-teams post and in the team room. Names are 1–30 characters, not used by another team, and not looking like another team of the tournament; Discord rooms and roles follow the new name. Organizers can still rename any team in the admin.
5. Seed the bracket and run the tournament normally. Players retain their permanent team affiliations.

**Feedback after a tournament:** once a tournament is completed (or its bracket is done), a feedback form opens by itself at `/tournaments/<id>/feedback`, linked from the tournament page. Players and viewers answer separately: overall stars, 1–5 scores per topic (players: sign-up, team draw, schedule, Discord rooms, results, rules, staff; viewers: stream, commentary, following on the website, predictions, schedule), whether they come back next season, where viewers watched, and three comments. No login is needed (5 answers per address per day); a Discord login keeps one answer per member that can be changed later. Organizers see averages, every answer, a CSV download (opens in Excel) and an open/close switch in the tournament's **ฟีดแบ็ก** admin tab. In Discord, `/tour feedback` posts a panel whose 📝 button opens a short form (who you are, stars, next season, two comments) next to a link to the full form; `/tour feedback action:summary` shows the organizer the totals, and `close` / `open` switch the form. `Tournament.feedbackClosed` and `TournamentFeedback` are new (additive; `npm run setup -- --no-demo` adds them).

**Production checklist (posts, artworks, scenes):** the back office menu **เทมเพลตงานผลิต** (`/admin/production`) keeps the standard list of what one tournament needs, split into five stages (prep, sign-up, bracket, match day/live, results) and four kinds (post 📣, artwork 🎨, vMix scene 🎬, other). The first visit fills it with a suggested list (about 21 items) to edit freely. Each tournament's **เช็กลิสต์งาน** admin tab copies that list, shows progress per stage, and lets organizers tick items, add or reorder items for that event only, and paste a Google Drive link per item plus one for the event's folder. Only the links are stored (Google Drive / Docs over https only), so the files never load the website, and nothing of it is public. "เพิ่มงานที่ยังขาดจากเทมเพลต" pulls in new template items without touching ticks or links. In Discord, organizers use `/tour checklist` (optionally `stage:`) to see the same list with its Drive links and tick items from a menu; who ticked it is kept. Tables `ProductionTemplateItem`, `ProductionPlan` and `ProductionItem` are new (additive); the trash keeps a deleted event's checklist.

Deleted tournaments can be restored from the trash within 30 days, including available rosters, matches, statistics, drafts, feedback, and associated records. Rankings are recalculated after deletion or restoration. Prediction coins are refunded when a tournament is deleted; its prediction history is not restored.

### Organizer dashboard

- View tournament activity, pending results and disputes, registration status, and incomplete player records.
- Create, edit, filter, and search tournaments, matches, players, teams, games, and guilds.
- Enter individual game scoreboards manually or prepare result drafts with local OCR or optional AI-assisted extraction.
- Upload images by selecting a file, dragging and dropping, or pasting from the clipboard.
- Manage seasons, ranks, predictions, advertisements, API keys, and recoverable deleted tournaments.

### Player accounts, teams, and guilds

Members authenticate with Discord. A character is optional: members can predict tournament results, earn daily coins, and use notifications without registering for a tournament or sharing a game UID. Competitors can link one character per game to the same account and add characters for other games.

- New UIDs can be linked immediately; claims for existing players may require organizer approval.
- Members can edit their profiles and manage permanent teams independently of tournament rosters.
- Team captains can invite, remove, or transfer leadership to members. Teams support up to 15 players of the same game.
- Guilds support invitation-based membership and up to 200 members. Guild rankings are based on the average MMR of the five highest-ranked eligible members.
- Member operations are available both on the website and through the Discord bot.

#### Configuring games

Open `/admin/games`, add or select a game, then open its settings. Organizers can manage the game's name, logo, character linking, teams, guilds, reserve registration, and solo registration; set its ranks from lowest to highest (with optional icons); and configure its own positions or leave the position list empty. Rank changes use stable configuration IDs and can be archived without deleting past tournament signups. Each game has separate profiles, ranks, teams, and standings. The `/me` page displays competition details and registered events only for the selected game. No additional database migration is required for these settings.

A notification bell next to the profile icon opens the dedicated `/notifications` page, including the daily coin claim and alerts about the member's own matches: a new or cleared match time, a reminder 10 minutes before a live match, the solo team draw (team or reserve) and the Discord match room being ready (with its link). Alerts reach accounts that are linked to a team in the tournament through Discord; they appear on the website only (no phone push). The bell counts the unclaimed daily coins and unread alerts. Read alerts are removed after 7 days.

In `/me`, confirmed solo competitions expand to show the player's assigned teammates, their signup rank and position, and Discord contact links. The draw preview is private; unassigned signups are shown as waiting or reserves. A team announcement is committed with the confirmed draw and its link selects the correct game and opens the relevant competition card. A replacement draw supersedes old team announcements. Existing active confirmed solo tournaments receive a one-time alert backfill at startup; completed tournaments remain visible on profiles without generating historical alerts. Private phone and Facebook reserve details are not exposed.

**Teammate contacts (Facebook).** In `/me` → "ช่องทางติดต่อ", an athlete saves a Facebook profile link (only facebook.com, fb.com, fb.me or m.me links) and can hide it from teammates. Teammates in the same tournament team (solo or team events) see a Facebook button next to each other on their competition card; organizers see every team's links, hidden ones included, under the tournament's "ช่องทางติดต่อ" admin tab. A Facebook given in a substitute sign-up is filled in for the athlete, but teammates see it only after the athlete saves it. Links never appear on public pages or public API routes. New sign-ups must give the athlete's own Facebook link and a phone number (the phone is asked once: a saved one is used, and only the member and organizers ever see it): the website's Join form asks for it (filled with any saved link), and in Discord pressing 📝 สมัครทีม, 🙋 ลงชื่อเดี่ยว or `/register` opens a one-box Facebook form first when there is none, then offers to carry on (editing an existing solo sign-up is not asked again). In Discord, `/facebook team|set|hide` does the same, and each team room has "ใส่ Facebook ของฉัน" (paste your own link without the website) and "Facebook เพื่อนร่วมทีม" buttons (rooms made before this get one message of the bot's, which later changes edit in place); it answers with one Facebook link button per teammate. Discord has no built-in Facebook emoji, so the bot uploads the Facebook logo as its own application emoji when it starts (once; later starts reuse it) and the buttons show it in every server; if the upload fails they show 📘. `FACEBOOK_EMOJI` in `apps/bot/.env` (`<:name:ID>` or just the ID) picks another emoji. On the website bell (`/notifications`), every athlete in a tournament that is not over and has no link of their own is asked once to add it (the alert stays until they save a link, and is never sent twice; the API checks every 5 minutes), and when someone adds a visible link their teammates get one alert that opens the team card with the Facebook buttons (hiding the link takes it back). **Required contact (off by default).** Admin → ตั้งค่าเว็บ has "บังคับให้คนที่ล็อกอินใส่ลิงก์ Facebook หรือเบอร์โทร": when on, a logged-in member with neither their own Facebook link nor a phone number gets a box in front of every public page until they save one (either is enough; visitors who are not logged in and admin pages are not affected). A phone number (Thai format, stored as digits) can also be saved on `/me`; only the member and organizers see it (admin ช่องทางติดต่อ tab), never teammates. Once a member is confirmed reachable, a signed cookie skips the check for a week, so page reads never write. `MemberContact.phone` is new (additive). Facebook itself cannot be messaged automatically: Meta only lets a Page message people who wrote to it in the last 24 hours. The `MemberContact` table is new (additive; `npm run setup -- --no-demo` adds it).

### Special competitions and seasons

The special competition system maintains a separate MMR ladder and statistics from regular tournaments.

- Reserve registration is scoped to the relevant game and season.
- Organizers can open or close registration for each season and draw players by rank and position.
- Season-linked tournaments only accept eligible players enrolled in that season.
- Organizers can select reserve players manually or use randomized team allocation.
- Season and tournament story pages support ordered Facebook post links.
- Private reserve contact information is visible only to authorized organizers.

### Predictions

The prediction system uses free virtual coins that cannot be purchased, sold, or exchanged for money.

- Daily coin rewards, login streak bonuses, and rewards for watching live competitions.
- Predictions for match winners, individual games, tournament champions, and custom pairs. Organizers open each one (website ทายผล tab or `/predict match` / `/predict pair` in Discord); nothing opens by itself, so Discord only gets the cards organizers asked for.
- Automatic settlement, refunds, and corrections when match results change.
- Tournament, season, and overall leaderboards.
- Live-stream prediction overlay: `/overlay/predict`, designed for OBS and vMix.

Coin rules are defined in `apps/api/src/lib/predict.ts`. Individual predictions are private.

### Community tools

- Blacklist records for missed matches, including the default 20 MMR penalty, reversal when the result changes, and organizer overrides.
- Scheduled advertisements in the header, homepage, and dismissible popup, with click tracking.
- Live updates for supported public pages without a manual refresh.

Follow applicable promotional and giveaway requirements when organizing prize campaigns, especially those with weighted entries.

### Main website routes

| Route                        | Purpose                                            |
| ---------------------------- | -------------------------------------------------- |
| `/`                          | Homepage and tournament discovery                  |
| `/rankings`                  | Ranking overview                                   |
| `/rankings/players`          | Player MMR leaderboard                             |
| `/rankings/stats`            | Player statistics                                  |
| `/tournaments`               | Tournament listings and registration               |
| `/teams`, `/guilds`          | Team and guild directories                         |
| `/special`, `/special/story` | Special competition rankings, seasons, and stories |
| `/predict`                   | Predictions, coin wallet, and leaderboards         |
| `/blacklist`                 | Active blacklist entries                           |
| `/me`                        | Member profiles, teams, and guilds                 |
| `/notifications`             | Match alerts and daily coin claim                  |
| `/admin`                     | Organizer dashboard and data management            |

## Project structure

WebRanking is an npm workspace monorepo.

```text
WebRanking/
├── apps/
│   ├── api/             Express REST API, Prisma schema, domain logic, tests
│   ├── web/             Next.js pages, components, styles, server actions
│   └── bot/             Discord commands and tournament automation
├── deploy/              Packaging, health checks, deployment, rollback
├── docs/                Architecture and feature documentation
├── e2e/                 Playwright browser tests
├── scripts/             Development setup utilities
├── .github/workflows/   CI and deployment workflows
├── DEV-TEST-ACCOUNTS.md
├── package.json
└── README.md
```

The API is the shared source of tournament and ranking data for the web application, Discord bot, and external integrations.

## Discord integration

### Member authentication (OAuth2)

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and select your application.
2. Under **OAuth2**, obtain the Client ID and Client Secret.
3. Add the appropriate redirect URI:
   - Local: `http://localhost:3000/api/auth/discord/callback`
   - Production: `https://therankingovertime.com/api/auth/discord/callback`
4. Set the following in `apps/web/.env.local` and restart the web application:

```dotenv
DISCORD_CLIENT_ID=
DISCORD_CLIENT_SECRET=
PUBLIC_SITE_URL=http://localhost:3000
```

To require membership in a Discord server, also configure `DISCORD_REQUIRED_GUILD_ID` and `DISCORD_MEMBERSHIP_BOT_TOKEN`. The membership bot must belong to that server. Store all tokens and secrets server-side.

### Bot setup

1. In the Developer Portal, create or configure the bot and enable **Message Content Intent**.
2. Invite the bot using the `bot` and `applications.commands` scopes. Grant the permissions required for messages, embeds, reactions, history, and (for tournament rooms) channel/role management and voice access.
3. Set `DISCORD_TOKEN` in `apps/bot/.env`.
4. Start the bot using `npm run dev:bot` (with the API running), or use `npm run dev`.
5. Run `/setup` in Discord to configure the results channel, organizer role, and optional announcement channel.

The bot reads result posts and scoreboard screenshots, prepares a draft, and requires organizer confirmation before saving. Local OCR works without an AI API key; configuring `ANTHROPIC_API_KEY` enables AI-assisted screenshot extraction.

### Discord command reference

| Command                                                 | Purpose                                                                          |
| ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `/setup`, `/setup-off`                                  | Configure or disable results and announcements                                   |
| `/rank`, `/players`, `/mmr`                             | Team rankings, player statistics, MMR                                            |
| `/search`, `/team`, `/player`, `/matches`               | Discover records and recent results                                              |
| `/me`, `/link`, `/position`                             | Manage member profile, character identity, and position                          |
| `/myteam`, `/guild`                                     | Team and guild membership management                                             |
| `/facebook team`, `/facebook set`, `/facebook hide`     | Teammates' Facebook links, and the caller's own (only the caller sees the answer) |
| `/linkreq`                                              | Organizers review pending profile claims                                         |
| `/tour create`, `/tour link`                            | Create a tournament or connect an existing web tournament                        |
| `/tour registration`, `/register`, `/roster`            | Manage registration and rosters                                                  |
| `/tour seed`, `/tour swap`, `/tour bracket`             | Generate and manage brackets                                                     |
| `/tour schedule`, `/tour winner`, `/tour reopen`        | Schedule matches and manage results                                              |
| `/tour end`, `/tour cleanup`                            | Complete tournaments and remove match rooms                                      |
| `/tour feedback`                                        | Post the feedback form, see its summary, close or open it                        |
| `/tour checklist`                                       | Organizers see the production checklist (posts, artworks, scenes) and tick items |
| `/pool setup`, `/pool list`, `/pool draw`, `/pool rank` | Manage special competition reserve pools                                         |
| `/season story`, `/tour addteam`                        | Season stories and team selection                                                |
| `/blacklist`, `/trash`                                  | Manage penalties and restore tournaments                                         |
| `/coins`, `/predict`                                    | Daily coins, predictions, and leaderboards                                       |
| `/manage`                                               | Organizer actions for matches, tournaments, seasons, players, and teams          |

Tournament rooms support check-in, result submission, organizer disputes, and automatic bracket progression. Web and bot operations use the same data, so registrations and match results remain synchronized.

## Configuration

The setup command generates local configuration from the included example files. Do not commit actual environment files or credentials.

### API — `apps/api/.env`

| Variable                               | Purpose                                               |
| -------------------------------------- | ----------------------------------------------------- |
| `DATABASE_URL`                         | Database connection; default: `file:./dev.db`         |
| `PORT`                                 | API port; default: `4000`                             |
| `HOST`                                 | Bind address; default: `127.0.0.1`                    |
| `CORS_ORIGINS`                         | Comma-separated allowed browser origins               |
| `UPLOAD_DIR`                           | Uploaded image storage directory                      |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Optional AI-assisted scoreboard extraction            |

### Web — `apps/web/.env.local`

| Variable                                                    | Purpose                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| `API_URL`                                                   | Internal API base URL                                         |
| `API_KEY`                                                   | Server-side admin API key                                     |
| `ADMIN_PASSWORD`                                            | Administrator password                                        |
| `ADMIN_PATH`                                                | Private admin login path                                      |
| `SESSION_SECRET`                                            | Cookie signing secret                                         |
| `PUBLIC_API_URL`                                            | Public API documentation link                                 |
| `PUBLIC_SITE_URL`                                           | Website origin used for redirects                             |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`                | Optional member OAuth2 credentials                            |
| `DISCORD_REQUIRED_GUILD_ID`, `DISCORD_MEMBERSHIP_BOT_TOKEN` | Optional Discord membership verification                      |
| `TEST_LOGIN_ENABLED`                                        | Explicit development-only test login opt-in                   |
| `COOKIE_SECURE`                                             | Secure cookie override; keep enabled in production over HTTPS |
| `WEB_WORKERS`                                               | Number of web rendering workers used by the production runner |

### Bot — `apps/bot/.env`

| Variable             | Purpose                                               |
| -------------------- | ----------------------------------------------------- |
| `DISCORD_TOKEN`      | Bot authentication token                              |
| `API_URL`, `API_KEY` | API connection and bot credentials                    |
| `SITE_URL`           | Public website URL used in Discord messages           |
| `DISCORD_GUILD_IDS`  | Explicit comma-separated allowlist of Discord servers |
| `FACEBOOK_EMOJI`     | Optional: another emoji for the Facebook buttons (default: the logo the bot uploads itself) |

## REST API

The API is versioned under `/api/v1`. Explore all endpoints in [Swagger UI](http://localhost:4000/docs) or the [OpenAPI specification](apps/api/openapi.yaml).

Create a read-only API key at `/admin/keys` or with:

```bash
npm run key:create -w apps/api -- "External website" read
```

Example request:

```bash
curl -H "X-API-Key: YOUR_API_KEY" http://localhost:4000/api/v1/rankings/teams
```

| Endpoint                                   | Purpose                                     |
| ------------------------------------------ | ------------------------------------------- |
| `GET /games`                               | Available games                             |
| `GET /rankings/mmr`                        | Player MMR leaderboard; supports `?gameId=` |
| `GET /rankings/teams`                      | Team rankings                               |
| `GET /rankings/players`                    | Player rankings and statistics              |
| `GET /players/uid/{uid}`                   | Player lookup by UID                        |
| `GET /teams`, `GET /players`               | Team and player records                     |
| `GET /tournaments`, `GET /matches`         | Tournament and match records                |
| `GET /stats/overview`, `GET /stats/search` | Statistics and search                       |
| `GET /tournaments/{id}/drafts`             | Draft history                               |
| `PUT /tournaments/{id}/drafts/{ref}`       | Create or update a draft                    |

All paths in the table are relative to `/api/v1`.

API keys use scoped permissions. Read-only keys cannot modify records, while the draft integration scope only permits draft writes. Keep API keys on the server, never in public client-side JavaScript. Configure CORS explicitly when an integration must make browser requests.

## Development and testing

| Command                         | Description                                               |
| ------------------------------- | --------------------------------------------------------- |
| `npm run setup`                 | Initialize local database, configuration, and sample data |
| `npm run dev`                   | Start API, web app, and bot                               |
| `npm run dev:api`               | Start the API only                                        |
| `npm run dev:web`               | Start the web app only                                    |
| `npm run dev:bot`               | Start the Discord bot only                                |
| `npm run seed:dev-accounts`     | Seed local development member fixtures                    |
| `npm run typecheck`             | Type-check all workspaces                                 |
| `npm test`                      | Run API, bot, web, and deployment tests                   |
| `npm run test:e2e`              | Run browser end-to-end tests                              |
| `npm run test:e2e:registration` | Run registration-focused browser tests                    |
| `npm run build`                 | Build all workspaces                                      |
| `npm start`                     | Start the production builds                               |

Before running browser tests for the first time:

```bash
npx playwright install chromium
```

Start the development services in a separate terminal before running the end-to-end suite. CI runs verification and browser tests on Linux and Windows.

### Common development issues

- **API configuration error:** run `npm run setup` to create the environment files and local database.
- **Port 3000 or 4000 is already in use:** stop the previous development server before restarting.
- **Discord token missing:** expected when developing without the bot. Use the local test login for member features.
- **Hydration warning with an unexpected `fdprocessedid` attribute:** test in a browser profile without extensions before changing React components.

## Production deployment

Build and start the project:

```bash
npm run build
npm start
```

Use production-specific environment settings, a strong admin password, a random session secret, HTTPS, and secure API keys. Back up the SQLite database and uploaded images. SQLite is suitable for a single-server installation; moving to another database requires a deliberate schema and data migration.

### Automated deployment (Windows server)

The repository uses GitHub Actions and a server-side pull deployment process.

1. `.github/workflows/ci.yml` runs type checks, tests, builds, and browser verification.
2. `.github/workflows/deploy.yml` packages the latest successfully verified main-branch commit into the `live-build` release using `deploy/pack.mjs`.
3. `deploy/auto-deploy.mjs` checks for releases every five minutes, validates the artifact, and backs up the current installation.
4. It replaces code while preserving environment files, SQLite data, uploads, and bot data. Dependencies and database schema are updated only when necessary.
5. The new version starts with writes temporarily disabled. Health checks verify the API readiness endpoint (`/health/ready`), website, and bot.
6. Successful checks re-enable writes; failures trigger rollback, including restoration of the previous database if a schema update occurred.

The deployment process retains five recent backups, deploys at any hour (an optional `quietHours` window, e.g. `[18, 24]` Thai time, can be set in the server's `config.json`), and supports optional Discord webhook notifications. Interrupted deployments are recovered on a subsequent run.

Server commands (Windows Command Prompt):

```bat
node C:\theranking\deploy\auto-deploy.mjs --check
node C:\theranking\deploy\auto-deploy.mjs --now
echo.> C:\theranking-deploy\PAUSE
```

Remove the `PAUSE` file to resume automatic deployment. `--now` forces an update, including during quiet hours; use it with care.

| Server location                    | Purpose                                                    |
| ---------------------------------- | ---------------------------------------------------------- |
| `C:\theranking\logs`               | Application logs                                           |
| `C:\theranking-backup`             | Deployment and database backups                            |
| `C:\theranking-deploy\deploy.log`  | Deployment history                                         |
| `C:\theranking-deploy\config.json` | Private deployment settings, quiet hours, optional webhook |

For a first-time Windows server installation, configure scheduled tasks from an elevated Command Prompt after installing the application at `C:\theranking`. Adjust paths if the installation directory or Node.js location differs.

```bat
schtasks /Create /F /TN TheRanking-api /SC ONSTART /RU SYSTEM /TR "C:\PROGRA~1\nodejs\node.exe C:\theranking\deploy\run.mjs api"
schtasks /Create /F /TN TheRanking-web /SC ONSTART /RU SYSTEM /TR "C:\PROGRA~1\nodejs\node.exe C:\theranking\deploy\run.mjs web"
schtasks /Create /F /TN TheRanking-bot /SC ONSTART /RU SYSTEM /TR "C:\PROGRA~1\nodejs\node.exe C:\theranking\deploy\run.mjs bot"
schtasks /Create /F /TN TheRanking-deploy /SC MINUTE /MO 5 /RU SYSTEM /TR "C:\PROGRA~1\nodejs\node.exe C:\theranking\deploy\auto-deploy.mjs"
```

Stop any legacy runners before activating the new tasks. Use `schtasks /Run /TN <task-name>` to start a registered task immediately.

## Security and data management

- Member and administrator authentication use separate sessions. Session cookies are signed, HTTP-only, and use SameSite protection.
- Admin pages verify access, and API operations enforce scoped keys.
- Authentication and external API requests have rate limits; the API binds to loopback by default.
- Browser security headers, image validation, and upload limits help protect the application.
- The Discord bot is limited to trusted servers; configure the server allowlist when adding new servers.
- Prediction balances use a transaction ledger and server-side settlement rules.
- Never commit environment files, bot tokens, session secrets, API keys, or database files.
- Back up the database configured by `DATABASE_URL` and `apps/api/uploads`. When copying a live SQLite database in WAL mode, use a consistent backup procedure that accounts for its WAL and SHM files.
- Back up `apps/bot/data` if the bot is enabled.

## Further documentation

| Document                                               | Focus                               |
| ------------------------------------------------------ | ----------------------------------- |
| [Architecture](docs/architecture.md)                   | API architecture and modular design |
| [Public registration](docs/public-registration.md)     | Public registration and homepage    |
| [Public UI](docs/public-ui-implementation.md)          | Frontend implementation             |
| [Route coverage](docs/route-coverage.md)               | Application routes and coverage     |
| [Tournament management](docs/tournament-management.md) | Admin tournament management         |
| [Tournament workflow](docs/tournament-ui-workflow.md)  | Navigation and tournament workflows |
| [Development test accounts](DEV-TEST-ACCOUNTS.md)      | Local test identities and fixtures  |
