import type { Server } from "socket.io";
import { Character } from "../models/Character.js";
import { room, type PlayerState } from "./state.js";
import { arrive } from "./commands/navigation.js";
import { idle } from "./jobs.js";
import { hangup } from "./commands/phone.js";

export function vitals(p: PlayerState) {
    return { health: p.health, energy: p.energy, hunger: p.hunger, thirst: p.thirst, recoveryAt: p.recoveryAt };
}

export async function tick(io: Server, p: PlayerState) {
    const minutes = Math.floor((Date.now() - p.lastTick) / 60000);
    p.lastTick += minutes * 60000;
    p.hunger = Math.max(0, p.hunger - minutes);
    p.thirst = Math.max(0, p.thirst - minutes * 1.5);
    p.energy = Math.max(0, p.energy - minutes);
    const damage = (p.hunger ? 0 : 5) + (p.thirst ? 0 : 10);
    await hurt(io, p, damage * minutes);
}

export async function hurt(io: Server, p: PlayerState, damage: number, attacker?: PlayerState) {
    const health = Math.max(0, p.health - damage);
    const recoveryAt = health ? 0 : Date.now() + 300000;
    await Character.updateOne({ characterId: p.characterId }, {
        health, hunger: p.hunger, thirst: p.thirst, energy: p.energy, isDead: !health,
        deathCooldown: health ? null : new Date(recoveryAt), $inc: { deathCount: health ? 0 : 1 }
    });
    Object.assign(p, { health, recoveryAt, isDead: !health });
    io.to(p.socketId).emit("vitalsUpdate", vitals(p));
    if (health) return;
    delete p.job;
    delete p.travel;
    delete p.weapon;
    delete p.aim;
    hangup(io, p);
    io.to(p.socketId).emit("jobUpdate", idle);
    io.to(p.socketId).emit("combatState", { mode: "idle" });
    io.to(p.location).emit("chat", { channel: "action", name: "SYSTEM", message: `${p.name} collapsed. Call /call911 for medical help.` });
    room(io, p.location);
    if (attacker) await Character.updateOne({ characterId: attacker.characterId }, { $inc: { killCount: 1 } });
}

export async function recover(io: Server, p: PlayerState, medic?: PlayerState) {
    const restored = { health: 50, hunger: Math.max(35, p.hunger), thirst: Math.max(35, p.thirst),
        energy: Math.max(35, p.energy), isDead: false };
    await Character.updateOne({ characterId: p.characterId }, {
        ...restored, deathCooldown: null, location: medic ? p.location : "all_saints"
    });
    Object.assign(p, restored, { recoveryAt: 0, lastTick: Date.now() });
    if (!medic) await arrive(io, p, "all_saints");
    room(io, p.location);
    io.to(p.socketId).emit("vitalsUpdate", vitals(p));
    io.to(p.location).emit("chat", { channel: "action", name: "SYSTEM",
        message: `${medic?.name ?? "The hospital staff"} treated ${p.name}. They are back on their feet.` });
}
