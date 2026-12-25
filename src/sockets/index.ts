import type { Server, Socket } from "socket.io";
import { parse } from "cookie";
import { verifySession } from "../middleware/auth.js";
import { Character } from "../models/Character.js";
import { ordered, players, room, type PlayerState } from "./state.js";
import { dispatchCommand } from "./commands/index.js";
import { arrive, describe } from "./commands/navigation.js";
import { hangup } from "./commands/phone.js";
import { finishJob } from "./jobs.js";
import { tick, recover } from "./vitals.js";
import "./commands/chat.js";
import "./commands/inventory.js";
import "./commands/economy.js";
import "./commands/combat.js";
import "./commands/radio.js";
import "./commands/city.js";

async function enter(io: Server, socket: Socket, characterId: string) {
    const userId = socket.data.user.userId;
    if (players.has(socket.id) || [...players.values()].some(p => p.userId === userId))
        return socket.emit("error", "Already playing. Leave the other session first.");
    const c = await Character.findOneAndUpdate({ userId, characterId }, { lastPlayed: new Date() }, { returnDocument: "after" });
    if (!c) return socket.emit("error", "Character not found");
    if (!socket.connected) return;
    const player: PlayerState = {
        userId, characterId, name: c.name, location: c.location, socketId: socket.id,
        health: c.health, hunger: c.hunger, thirst: c.thirst, energy: c.energy,
        faction: c.faction, factionRank: c.factionRank, wantedLevel: c.wantedLevel,
        isDead: c.isDead, recoveryAt: c.deathCooldown?.getTime() ?? 0,
        phoneNumber: c.phoneNumber ?? "", radioFrequency: null, lastTick: Date.now(), x: 0, y: 0
    };
    players.set(socket.id, player);
    socket.join(player.location);
    socket.emit("vitalsUpdate", {
        health: c.health, hunger: c.hunger, thirst: c.thirst, energy: c.energy,
        cash: c.cash, bank: c.bankBalance, wantedLevel: c.wantedLevel, radioFrequency: null,
        level: c.level, experience: c.experience, recoveryAt: player.recoveryAt
    });
    socket.emit("inventoryUpdate", { inventory: c.inventory, weapons: c.weapons });
    socket.emit("chat", { channel: "system", name: "SYSTEM",
        message: `Welcome, ${player.name}. Phone: ${player.phoneNumber}. Try /guide, /look or /help.` });
    if (player.isDead && player.recoveryAt <= Date.now()) return recover(io, player);
    describe(io, player);
    socket.to(player.location).emit("chat", { channel: "system", name: "SYSTEM", message: `${player.name} has arrived.` });
    room(io, player.location);
}

async function chat(io: Server, socket: Socket, message: string) {
    const player = players.get(socket.id);
    if (!player || !message) return;
    const cmd = message.split(/\s+/)[0]!.toLowerCase();
    const reject = (text: string) => socket.emit("chat", { channel: "error", name: "SYSTEM", message: text });
    if (player.isDead && !["/call911", "/ooc", "/g", "/help", "/commands", "/stats"].includes(cmd))
        return reject("You are downed. Use /call911 or wait for recovery.");
    if (player.travel && message.startsWith("/") && !["/ooc", "/g", "/help", "/look", "/me", "/do", "/call911", "/hangup"].includes(cmd))
        return reject("Wait until you arrive.");
    if (await dispatchCommand({ io, socket, player }, message)) return;
    if (player.call?.status === "active") {
        io.to([socket.id, player.call.peer]).emit("chat", { channel: "phone", name: player.name, message: `[CALL] ${message}` });
        return;
    }
    io.to(player.location).emit("chat", { channel: "proximity", name: player.name, message });
}

async function update(io: Server, p: PlayerState) {
    const now = Date.now();
    if (p.call && p.call.expires <= now) hangup(io, p);
    if (p.isDead) {
        if (p.recoveryAt <= now) await recover(io, p);
        return;
    }
    if (p.travel && p.travel.arrival <= now) await arrive(io, p, p.travel.destination);
    if (p.job && p.job.ends <= now) await finishJob(io, p);
    if (now - p.lastTick >= 60000) await tick(io, p);
}

export function initSockets(io: Server) {
    io.use((socket, next) => {
        try {
            socket.data.user = verifySession(parse(socket.handshake.headers.cookie ?? "").session ?? "");
            next();
        } catch { next(new Error("Sign in to this world first.")); }
    });
    io.on("connection", socket => {
        const expiry = setTimeout(() => socket.disconnect(true), socket.data.user.exp * 1000 - Date.now());
        let windowStart = 0, count = 0, pending = 0;
        function submit(task: () => Promise<unknown>) {
            if (Date.now() - windowStart > 5000) { windowStart = Date.now(); count = 0; }
            if (++count > 20 || pending >= 8) return socket.emit("error", "Slow down.");
            pending++;
            ordered(async () => { if (socket.connected) await task(); }).catch(error => {
                console.error(error);
                socket.emit("error", "World update failed.");
            }).finally(() => pending--);
        }
        socket.on("enterCity", data => {
            if (typeof data?.characterId === "string") submit(() => enter(io, socket, data.characterId));
        });
        socket.on("chat", data => {
            if (typeof data?.message === "string" && data.message.length <= 500)
                submit(() => chat(io, socket, data.message.trim()));
        });
        socket.on("disconnect", () => {
            clearTimeout(expiry);
            ordered(async () => {
                const p = players.get(socket.id);
                if (!p) return;
                hangup(io, p);
                players.delete(socket.id);
                room(io, p.location);
                io.to(p.location).emit("chat", { channel: "system", name: "SYSTEM", message: `${p.name} disconnected.` });
            }).catch(console.error);
        });
    });
    let updating = false;
    setInterval(() => {
        if (updating || !players.size) return;
        updating = true;
        ordered(async () => {
            for (const p of players.values()) await update(io, p).catch(console.error);
        }).finally(() => { updating = false; });
    }, 500).unref();
}
