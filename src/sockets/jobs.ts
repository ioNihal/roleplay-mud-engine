import type { Server } from "socket.io";
import { getJob } from "../data/jobs.js";
import { Character } from "../models/Character.js";
import { players, type PlayerState } from "./state.js";

export const idle = { status: "idle", jobName: null, timeLeft: 0, payout: 0 };

export function startJob(socketId: string, jobId: string) {
    const p = players.get(socketId);
    const job = getJob(jobId);
    if (!p || !job || p.isDead || p.job || p.travel) return { success: false, message: "You cannot start another shift now." };
    if (p.location !== job.locationId) return { success: false, message: `Go to ${job.locationId} for this job.` };
    if (job.requiredFaction && job.requiredFaction !== p.faction)
        return { success: false, message: `Requires ${job.requiredFaction} membership.` };
    if (p.energy < 10) return { success: false, message: "Rest at all_saints or buy coffee first." };
    p.job = { id: job.id, ends: Date.now() + job.duration * 1000 };
    return { success: true, message: job.name };
}

export function stopJob(socketId: string) {
    const player = players.get(socketId);
    if (!player?.job) return false;
    delete player.job;
    return true;
}

export function getJobStatus(socketId: string) {
    const shift = players.get(socketId)?.job;
    if (!shift) return null;
    const job = getJob(shift.id)!;
    return { jobName: job.name, payout: job.payout, timeLeft: Math.max(0, Math.ceil((shift.ends - Date.now()) / 1000)) };
}

export async function finishJob(io: Server, p: PlayerState) {
    if (!p.job || p.job.ends > Date.now()) return;
    const job = getJob(p.job.id)!;
    delete p.job;
    io.to(p.socketId).emit("jobUpdate", idle);
    if (p.isDead || p.location !== job.locationId || (job.requiredFaction && p.faction !== job.requiredFaction)) return;
    const c = await Character.findOne({ characterId: p.characterId }).orFail();
    c.experience += 25;
    c.level = 1 + Math.floor(c.experience / 100);
    c.energy = Math.max(0, p.energy - 10);
    c.cash += job.payout;
    c.wantedLevel = Math.min(5, c.wantedLevel + (job.wantedIncrease ?? 0));
    await c.save();
    p.energy = c.energy;
    p.wantedLevel = c.wantedLevel;
    io.to(p.socketId).emit("vitalsUpdate", { energy: c.energy, cash: c.cash, wantedLevel: c.wantedLevel, level: c.level, experience: c.experience });
    io.to(p.socketId).emit("chat", { channel: "system", name: "SYSTEM",
        message: `${job.name} complete: +$${job.payout}, +25 XP. Level ${c.level}. Wanted: ${c.wantedLevel}/5.` });
    io.to(p.socketId).emit("notification", { type: "success", message: `Earned $${job.payout}` });
}
