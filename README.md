# LifeX — self-hosted roleplay server

This repository contains the ISC-licensed server. Bring your own web client. Each deployment runs one authoritative Node process, a private MongoDB replica set, a Discord application and its own signing secret. There is no federation or default official database.

## Start an independent world

1. Install Docker with Compose v2. Copy `.env.example` to `.env`.
2. Set `WORLD_ID` to a unique lowercase identifier (letters, digits, underscores, max 40). Generate a fresh `JWT_SECRET` with `node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"`.
3. Create your own application at https://discord.com/developers/applications. Under OAuth2 add exactly `DISCORD_REDIRECT_URI` as a redirect. Set its client ID and secret in `.env`. Set `CLIENT_URL` to the URL to open after login. Local defaults assume a browser client on `http://localhost:3001`.
4. Run `docker compose up -d --build`. Check `docker compose logs game` and `http://localhost:3000/api/world`. Stop with `docker compose down`. The project-scoped volume persists; deleting it removes the world.
5. For production, terminate HTTPS at a reverse proxy on a dedicated hostname, forwarding `/api/` and `/socket.io/` (including WebSocket upgrades) to the loopback game port. Serve the client on that hostname too. Update both URLs and the Discord callback. Use separate hostnames per world; cookies are shared across ports.

Compose creates a private network for the database and publishes only the game port on loopback. To run without Docker use Node 22.16+, `npm ci`, `npm run build`, `npm start` with `MONGO_URI` pointing to a dedicated MongoDB 7+ replica set or Atlas. Standalone MongoDB does not support transactional payments. The server explicitly selects `lifex_<WORLD_ID>` regardless of the URI path. Grant that deployment access only to its database. **Never distribute your `.env`, database volumes, dumps or OAuth credentials.** A world ID is a namespace, not an access credential.

### Existing installations

Changing the ID selects a new database and invalidates prior sessions. Back up existing data before migrating. Restore only the intended world's `users` and `characters` into the new database before starting. Resolve duplicate names ignoring case before creating indexes. Existing characters without a slot count toward the two-character limit. Redis is no longer used; old Redis inboxes are not imported. Live calls, radio tuning, dropped items, travel and incomplete shifts end on disconnect or restart (ground items last until restart). Money, inventory, messages, location, vitals, warrants, ranks and recovery deadlines persist. Run one process per world.

## Client contract v1

- `GET /api/world` returns `{id, protocol, commands, jobs, items}`. Each command includes `name`, `usage`, `description`. `GET /api/map` returns locations with `connections`, coordinates and safe-zone flags. `GET /api/online` returns `{count}`.
- Navigate the browser to `/api/auth/discord`. The callback validates OAuth state, sets a seven-day HttpOnly `session` cookie scoped to the host, and returns to `CLIENT_URL`. Send cookies using `credentials: "include"`. `GET /api/me` returns the profile. `POST /api/auth/logout` clears the cookie; disconnect your socket on logout.
- `GET /api/characters` lists your characters. `POST /api/characters` with JSON `{name, age, backstory}` returns the new character (201). Use `First_Last` (letters, up to 24 characters), integer 18–120, 100+ words and at most 5000 characters. `GET /api/characters/:characterId` is owner-only. Handle 400 invalid input, 401 sign-in needed, 403 denied, 404 missing and 409 conflicts.
- `GET /api/factions/:faction/members` returns `{members}`. `POST /api/factions/:faction/apply` takes `{characterId}` at City Hall. For a founding leader, the operator sets `factionRank: 5` on a verified member in their world database while stopped. Leaders may `PATCH /api/factions/:faction/members/:characterId` with `{leaderCharacterId, action:"promote"|"demote"}` or `DELETE` with `{leaderCharacterId}`.

Example using `socket.io-client` 4 after login:

```js
import { io } from "socket.io-client";
const base = "http://localhost:3000";
const response = await fetch(`${base}/api/characters`, { credentials: "include" });
if (!response.ok) throw new Error("Sign in first");
const [character] = await response.json();
if (!character) throw new Error("Create a character first");
const socket = io(base, { withCredentials: true });
socket.on("connect", () => socket.emit("enterCity", { characterId: character.characterId }));
socket.on("enteredCity", ({ node, actions }) => console.log(node.name, node.connections, actions));
socket.on("chat", ({ channel, name, message }) => console.log(channel, name, message));
socket.on("error", console.error);
socket.on("connect_error", console.error);
socket.once("enteredCity", () => socket.emit("chat", { message: "/guide" }));
```

One active character per account. Re-enter on reconnect. Send `chat {message}` up to 500 characters, at most 20 events per five seconds and eight queued. Render all messages as plain text. Ordinary text is local speech, or private when a call is active. Slash commands are server validated.

Events: `enteredCity {location,node,actions}`, `roomPlayers [{characterId,name,faction,isDead}]`, `chat {channel,name,message}`, `notification {type,message}`, `error` (string), `inventoryUpdate {inventory,weapons}`, `shop` (item array), `jobUpdate {status,jobName,timeLeft,payout}`, `combatState {mode,weaponName?,targetName?}`, `callRing {callerName,callerNumber}`, `callConnected {with}`, `callEnded {}`. Merge partial `vitalsUpdate` objects into the previous state: `health,hunger,thirst,energy,cash,bank,wantedLevel,radioFrequency,experience,level,recoveryAt` (epoch ms, zero when healthy).

Start with `/guide`, `/look`, `/jobs`, `/shop`, `/stats` and `/help`. For a first shift travel `/goto downtown`, then `/goto city_hall`, then `/work sweeper`. Stay connected for the payout. Try `/story accept` at City Hall for a one-time courier assignment with two possible endings. Use `/me`, `/do`, `/w`, `/s` and `/ooc` for roleplay.

`npm test` builds and runs a multiplayer integration test with two disposable worlds. The first run downloads a MongoDB test binary. No live Discord login or configured database is used.
