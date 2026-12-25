import { Character } from "../../models/Character.js";
import { getItem, items, type Item } from "../../data/items.js";
import { registerCommand, tell, action, type CommandHandler } from "./index.js";
import { vitals } from "../vitals.js";

function soldHere(item: Item, location: string) {
    if (item.category === "weapon") return location === "warehouse_district";
    if (item.category === "medical") return location === "all_saints";
    if (item.category === "misc") return location === "downtown" && item.id !== "lockpick";
    return true;
}

registerCommand("shop", ctx => {
    const stock = Object.values(items).filter(item => soldHere(item, ctx.player.location));
    ctx.socket.emit("shop", stock);
    tell(ctx, `Local counter • /buy [item_id]\n${stock.map(i => `${i.id} • $${i.price} — ${i.name}`).join("\n")}\nMedical: all_saints • Electronics: downtown • Weapons: warehouse_district`);
}, "Browse local goods", "/shop");

registerCommand("buy", async (ctx, [id, raw = "1"]) => {
    const item = getItem(id ?? "");
    const quantity = Number(raw);
    if (!item || !soldHere(item, ctx.player.location)) return tell(ctx, "See /shop for local items.", "error");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50 || (item.weaponStats && quantity !== 1))
        return tell(ctx, "Buy 1–50 items or one weapon.", "error");
    const c = await Character.findOne({ characterId: ctx.player.characterId }).orFail();
    const cost = item.price * quantity;
    if (c.cash < cost) return tell(ctx, "Not enough cash.", "error");
    if (item.weaponStats) {
        if (c.weapons.some(w => w.itemId === id)) return tell(ctx, "Already owned. Use /reload [weapon_id].", "error");
        const ammo = item.weaponStats.ammoPerMag;
        c.weapons.push({ itemId: item.id, ammo: Number.isFinite(ammo) ? ammo : 0 });
    } else {
        const existing = c.inventory.find(i => i.itemId === id);
        if (existing) existing.quantity += quantity;
        else c.inventory.push({ itemId: item.id, quantity });
    }
    c.cash -= cost;
    await c.save();
    ctx.socket.emit("inventoryUpdate", { inventory: c.inventory, weapons: c.weapons });
    ctx.socket.emit("vitalsUpdate", { cash: c.cash });
    tell(ctx, `Bought ${quantity} × ${item.name} for $${cost}.`);
}, "Buy supplies or equipment", "/buy [item_id] [quantity?]");

const inventory: CommandHandler = async ctx => {
    const c = await Character.findOne({ characterId: ctx.player.characterId }).orFail();
    const lines = c.inventory.map(i => `${i.itemId} × ${i.quantity}`);
    for (const w of c.weapons) lines.push(`${w.itemId} • ${w.ammo} rounds`);
    tell(ctx, lines.join("\n") || "Inventory empty.");
};
registerCommand("inv", inventory, "Show items and weapons", "/inv");
registerCommand("inventory", inventory, "Show items and weapons", "/inventory");

const ground = new Map<string, Map<string, number>>();
for (const verb of ["eat", "drink", "use", "drop", "pickup"]) {
    registerCommand(verb, async (ctx, [id, raw = "1"]) => {
        const p = ctx.player;
        const pile = ground.get(p.location) ?? new Map<string, number>();
        if (verb === "pickup" && !id)
            return tell(ctx, [...pile].map(([key, n]) => `${key} × ${n}`).join("\n") || "Nothing on the ground.");
        const item = getItem(id ?? "");
        if (!item || !id) return tell(ctx, `Use /${verb} [item_id]. Check /inv.`, "error");
        const c = await Character.findOne({ characterId: p.characterId }).orFail();
        const entry = c.inventory.find(i => i.itemId === id);
        const moving = verb === "pickup" || verb === "drop";
        const n = moving ? Number(raw) : 1;
        if (!Number.isSafeInteger(n) || n < 1) return tell(ctx, "Invalid quantity.", "error");
        const available = pile.get(id) ?? 0;
        if (verb === "pickup") {
            if (available < n) return tell(ctx, "Not enough on the ground.", "error");
            if (entry) entry.quantity += n;
            else c.inventory.push({ itemId: id, quantity: n });
        } else {
            if (!entry || entry.quantity < n) return tell(ctx, "Not enough in inventory.", "error");
            if (verb === "drop" && ((id === "phone" && p.call) || (id === "radio_device" && p.radioFrequency)))
                return tell(ctx, "End the call or turn off your radio before dropping it.", "error");
            if (!moving) {
                if (!["food", "drink", "medical"].includes(item.category) ||
                    (verb === "eat" && item.category !== "food") || (verb === "drink" && item.category !== "drink"))
                    return tell(ctx, "This item cannot be used that way.", "error");
                for (const key of ["health", "energy", "hunger", "thirst"] as const)
                    c[key] = Math.min(100, p[key] + (item.effects[key] ?? 0));
            }
            if (entry.quantity === n) c.inventory.splice(c.inventory.indexOf(entry), 1);
            else entry.quantity -= n;
        }
        await c.save();
        if (moving) {
            const remaining = available + (verb === "drop" ? n : -n);
            if (remaining) pile.set(id, remaining);
            else pile.delete(id);
            ground.set(p.location, pile);
        } else {
            Object.assign(p, { health: c.health, hunger: c.hunger, thirst: c.thirst, energy: c.energy });
            ctx.socket.emit("vitalsUpdate", vitals(p));
        }
        ctx.socket.emit("inventoryUpdate", { inventory: c.inventory, weapons: c.weapons });
        action(ctx, `${p.name} ${verb === "pickup" ? "picks up" : verb + "s"} ${n} × ${item.name}.`);
    }, `${verb} an item`, `/${verb} [item_id]${["drop","pickup"].includes(verb) ? " [quantity?]" : ""}`);
}

registerCommand("stats", async ctx => {
    const c = await Character.findOne({ characterId: ctx.player.characterId }).orFail();
    tell(ctx, `${c.name} • Age ${c.age} • Level ${c.level} • ${c.experience} XP
${c.faction} (rank ${c.factionRank}) • ${c.location} • Phone ${c.phoneNumber} • Radio ${ctx.player.radioFrequency ?? "off"}
Health ${c.health} • Hunger ${c.hunger} • Thirst ${c.thirst} • Energy ${c.energy}
Cash $${c.cash} • Bank $${c.bankBalance} • Wanted ${c.wantedLevel}/5 • Kills ${c.killCount} • Deaths ${c.deathCount}`);
}, "See your character sheet", "/stats");
