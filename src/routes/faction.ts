import { Router } from "express";
import type { Server } from "socket.io";
import { Character } from "../models/Character.js";
import { authenticate, type AuthRequest } from "../middleware/auth.js";
import { ordered, players, room } from "../sockets/state.js";

const factions = ["police", "medic", "mechanic"] as const;
export function validFaction(name: unknown): name is typeof factions[number] {
    return factions.some(f => f === name);
}

function sync(io: Server, characterId: string, faction: string, rank: number) {
    const p = [...players.values()].find(p => p.characterId === characterId);
    if (!p) return;
    p.faction = faction;
    p.factionRank = rank;
    io.to(p.socketId).emit("notification", { type: "info", message: `Faction: ${faction} • Rank ${rank}` });
    room(io, p.location);
}

export async function enlist(io: Server, userId: string, characterId: string, faction: string) {
    const p = [...players.values()].find(p => p.characterId === characterId);
    if (p?.job || p?.travel || !validFaction(faction)) return false;
    const c = await Character.findOneAndUpdate({
        userId, characterId, faction: "none", location: "city_hall", wantedLevel: 0, isDead: false
    }, { faction, factionRank: 1 });
    if (!c) return false;
    sync(io, characterId, faction, 1);
    return true;
}

export default function routes(io: Server) {
    const router = Router();
    router.use(authenticate);
    router.get("/:factionName/members", async (req, res) => {
        const faction = req.params.factionName;
        if (!validFaction(faction)) return res.sendStatus(400);
        const members = await Character.find({ faction }).select("-_id characterId name level factionRank avatar").lean();
        res.json({ members });
    });
    router.post("/:factionName/apply", async (req: AuthRequest, res) => {
        const id = req.body?.characterId;
        if (typeof id !== "string") return res.sendStatus(400);
        const ok = await ordered(() => enlist(io, req.user!.userId, id, String(req.params.factionName)));
        res.status(ok ? 200 : 403).json({ ok });
    });
    router.all("/:factionName/members/:characterId", async (req: AuthRequest, res) => {
        const { factionName: faction, characterId } = req.params;
        const { leaderCharacterId, action } = req.body ?? {};
        const kick = req.method === "DELETE";
        if (!validFaction(faction) || typeof characterId !== "string" || typeof leaderCharacterId !== "string" ||
            (!kick && (req.method !== "PATCH" || !["promote", "demote"].includes(action)))) return res.sendStatus(400);
        await ordered(async () => {
            const leader = await Character.exists({ userId: req.user!.userId, characterId: leaderCharacterId, faction, factionRank: 5 });
            const member = await Character.findOne({ characterId, faction });
            if (!leader || !member || leaderCharacterId === characterId) return res.sendStatus(403);
            if (kick) member.faction = "none";
            member.factionRank = kick ? 0 : Math.max(1, Math.min(5, member.factionRank + (action === "promote" ? 1 : -1)));
            await member.save();
            sync(io, characterId, member.faction, member.factionRank);
            return res.json({ characterId, faction: member.faction, factionRank: member.factionRank });
        });
    });
    return router;
}
