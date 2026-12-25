import "dotenv/config";
import mongoose from "mongoose";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { createServer } from "node:http";
import { Server } from "socket.io";
import auth from "./routes/auth.js";
import user from "./routes/user.js";
import characters from "./routes/character.js";
import factions from "./routes/faction.js";
import { Character } from "./models/Character.js";
import { User } from "./models/User.js";
import { mapNodes } from "./data/map.js";
import { jobs } from "./data/jobs.js";
import { items } from "./data/items.js";
import { players } from "./sockets/state.js";
import { initSockets } from "./sockets/index.js";
import { getAllCommands } from "./sockets/commands/index.js";

const env = process.env;
for (const key of ["MONGO_URI", "WORLD_ID", "JWT_SECRET", "CLIENT_URL", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_REDIRECT_URI"]) {
    if (!env[key]?.trim()) throw new Error(`Missing ${key}. See .env.example`);
}
if (!/^[a-z0-9_]{1,40}$/.test(env.WORLD_ID!) || env.JWT_SECRET!.length < 32)
    throw new Error("Set a lowercase WORLD_ID and a unique JWT_SECRET of at least 32 characters.");
const dbPrefix = env.DB_PREFIX?.trim() || "mud";
if (!/^[a-z][a-z0-9_]{0,19}$/.test(dbPrefix))
    throw new Error("Set DB_PREFIX to a lowercase database prefix starting with a letter (max 20 characters).");
const origin = new URL(env.CLIENT_URL!).origin;
await mongoose.connect(env.MONGO_URI!, { dbName: `${dbPrefix}_${env.WORLD_ID}` });
const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
if (!hello.setName && hello.msg !== "isdbgrid") throw new Error("MongoDB replica set required for money transfers. See compose.yaml.");
await Promise.all([Character.init(), User.init()]);

const app = express();
const server = createServer(app);
const options = { origin, credentials: true };
const io = new Server(server, {
    cors: options, maxHttpBufferSize: 8192,
    allowRequest: (req, done) => done(null, !req.headers.origin || req.headers.origin === origin)
});
app.use(cors(options));
app.use((req, res, next) => {
    if (req.method !== "GET" && req.headers.origin && req.headers.origin !== origin)
        return res.sendStatus(403);
    res.set("Cache-Control", "no-store");
    next();
});
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());
app.use("/api/auth", auth);
app.use("/api/me", user);
app.use("/api/characters", characters);
app.use("/api/factions", factions(io));
app.get("/api/map", (_, res) => res.json(Object.values(mapNodes)));
app.get("/api/online", (_, res) => res.json({ count: players.size }));
app.get("/api/world", (_, res) => res.json({
    id: env.WORLD_ID, protocol: 1, commands: getAllCommands(), jobs: Object.values(jobs), items: Object.values(items)
}));
initSockets(io);
server.listen(Number(env.PORT || 3000), () => console.log(`Roleplay MUD Engine (${env.WORLD_ID}) listening on ${env.PORT || 3000}`));
