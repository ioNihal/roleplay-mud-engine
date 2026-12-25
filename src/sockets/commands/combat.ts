import { registerCommand, tell, action, type CommandContext } from "./index.js";
import { players, nearby } from "../state.js";
import { getItem } from "../../data/items.js";
import { mapNodes } from "../../data/map.js";
import { Character } from "../../models/Character.js";
import { hurt, recover } from "../vitals.js";

function prohibited(ctx: CommandContext) {
    const p = ctx.player;
    if (mapNodes[p.location]?.safeZone || (p.immunityUntil ?? 0) > Date.now() || p.job) {
        tell(ctx, "Combat unavailable in safe zones, while working or after surrendering.", "error");
        return true;
    }
    return false;
}

registerCommand("draw", async (ctx, [id]) => {
    if (prohibited(ctx)) return;
    const item = getItem(id ?? "");
    if (!item?.weaponStats || !await Character.exists({ characterId: ctx.player.characterId, "weapons.itemId": item.id }))
        return tell(ctx, "Choose an owned weapon from /inv.", "error");
    ctx.player.weapon = item.id;
    delete ctx.player.aim;
    ctx.socket.emit("combatState", { mode: "armed", weaponName: item.name });
    action(ctx, `${ctx.player.name} draws a ${item.name}.`);
}, "Draw a weapon", "/draw [weapon_id]");

registerCommand("reload", async (ctx, [id = ctx.player.weapon]) => {
    const c = await Character.findOne({ characterId: ctx.player.characterId }).orFail();
    const weapon = c.weapons.find(w => w.itemId === id);
    const size = getItem(id ?? "")?.weaponStats?.ammoPerMag;
    if (!weapon || !size || !Number.isFinite(size) || weapon.ammo >= size || c.cash < 50)
        return tell(ctx, "Select an owned firearm with missing rounds. Reload costs $50.", "error");
    weapon.ammo = size;
    c.cash -= 50;
    await c.save();
    ctx.socket.emit("inventoryUpdate", { inventory: c.inventory, weapons: c.weapons });
    ctx.socket.emit("vitalsUpdate", { cash: c.cash });
    tell(ctx, `Reloaded ${id} for $50.`);
}, "Refill ammunition for $50", "/reload [weapon_id]");

registerCommand("aim", (ctx, [name]) => {
    if (prohibited(ctx)) return;
    const target = nearby(ctx.player, name);
    const item = getItem(ctx.player.weapon ?? "");
    if (!item || !target || target.isDead || (target.immunityUntil ?? 0) > Date.now())
        return tell(ctx, "Draw a weapon and select a nearby, unprotected citizen.", "error");
    ctx.player.aim = target.socketId;
    ctx.socket.emit("combatState", { mode: "aiming", weaponName: item.name, targetName: target.name });
    ctx.io.to(target.socketId).emit("notification", { type: "danger", message: `${ctx.player.name} is aiming at you.` });
    action(ctx, `${ctx.player.name} takes aim at ${target.name}.`);
}, "Aim at a nearby player", "/aim [name]");

for (const verb of ["fire", "rob"]) {
    registerCommand(verb, async (ctx, [name]) => {
        if (prohibited(ctx)) return;
        const p = ctx.player;
        const target = players.get(p.aim ?? "");
        const item = getItem(p.weapon ?? "");
        if (!item?.weaponStats || !target || target.location !== p.location || target.isDead ||
            (target.immunityUntil ?? 0) > Date.now() || (verb === "rob" && target !== nearby(p, name)))
            return tell(ctx, "Aim at a valid nearby target first.", "error");
        const c = await Character.findOne({ characterId: p.characterId }).orFail();
        const w = c.weapons.find(w => w.itemId === item.id);
        const stats = item.weaponStats;
        if (!w || (Number.isFinite(stats.ammoPerMag) && !w.ammo)) return tell(ctx, "Use /reload first.", "error");
        c.wantedLevel = Math.min(5, c.wantedLevel + 1);
        if (verb === "rob") {
            const victim = await Character.findOne({ characterId: target.characterId }).orFail();
            const amount = Math.min(1000, Math.floor(victim.cash / 2));
            if (!amount || (target.robbedUntil ?? 0) > Date.now()) return tell(ctx, "Nothing to take right now.", "error");
            c.cash += amount;
            victim.cash -= amount;
            await Character.db.transaction(async session => {
                await victim.save({ session });
                await c.save({ session });
            });
            target.robbedUntil = Date.now() + 300000;
            ctx.io.to(target.socketId).emit("vitalsUpdate", { cash: victim.cash });
            action(ctx, `${p.name} robs ${target.name} of $${amount}.`);
        } else {
            if (Number.isFinite(stats.ammoPerMag)) w.ammo--;
            await c.save();
            const hit = Math.random() * 100 < stats.accuracy;
            const damage = hit ? stats.minDamage + Math.floor(Math.random() * (stats.maxDamage - stats.minDamage + 1)) : 0;
            action(ctx, `${p.name} attacks ${target.name} with a ${item.name} and ${hit ? `deals ${damage} damage` : "misses"}.`);
            if (hit) await hurt(ctx.io, target, damage, p);
            ctx.socket.emit("inventoryUpdate", { inventory: c.inventory, weapons: c.weapons });
        }
        delete p.aim;
        p.wantedLevel = c.wantedLevel;
        ctx.socket.emit("vitalsUpdate", { cash: c.cash, wantedLevel: c.wantedLevel });
        ctx.socket.emit("combatState", { mode: "armed", weaponName: item.name });
    }, verb === "fire" ? "Attack your target" : "Rob your target", verb === "fire" ? "/fire" : "/rob [name]");
}

for (const verb of ["holster", "surrender"]) {
    registerCommand(verb, ctx => {
        delete ctx.player.aim;
        delete ctx.player.weapon;
        if (verb === "surrender") ctx.player.immunityUntil = Date.now() + 10000;
        ctx.socket.emit("combatState", { mode: "idle" });
        action(ctx, `${ctx.player.name} ${verb === "holster" ? "puts their weapon away" : "raises their hands and surrenders"}.`);
    }, verb === "holster" ? "Put away weapon" : "Surrender for 10 seconds", `/${verb}`);
}

registerCommand("revive", async (ctx, [name]) => {
    const target = nearby(ctx.player, name);
    if (ctx.player.faction !== "medic" || !target?.isDead) return tell(ctx, "Medics can revive a downed citizen nearby.", "error");
    await recover(ctx.io, target, ctx.player);
}, "Treat a downed citizen as a medic", "/revive [name]");

registerCommand("call911", (ctx, words) => {
    const services = [...players.values()].filter(p => p !== ctx.player && !p.isDead && ["police", "medic"].includes(p.faction));
    for (const p of services) ctx.io.to(p.socketId).emit("chat", {
        channel: "faction", name: "911", message: `${ctx.player.name} at ${ctx.player.location}: ${words.join(" ") || "Assistance required"}`
    });
    const message = services.length ? "Emergency services notified." : "No responders available. Hospital recovery is automatic.";
    ctx.socket.emit("notification", { type: "info", message });
    tell(ctx, message);
}, "Request emergency services", "/call911 [details?]");
