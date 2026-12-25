import { registerCommand, tell, action } from "./index.js";
import { Character } from "../../models/Character.js";
import { enlist } from "../../routes/faction.js";
import { nearby, room } from "../state.js";
import { jobs } from "../../data/jobs.js";

registerCommand("guide", ctx => tell(ctx, `First shift
1. From all_saints, /goto downtown. Wait for arrival, then /goto city_hall.
2. /work sweeper earns $150 and 25 XP. Four shifts earn a level.
3. /shop, /buy burger and /eat burger. /rest at all_saints restores energy.
4. Introduce yourself with /me waves. Describe the scene with /do, whisper with /w or text with /sms.
5. Enlist at City Hall with /join medic, /join police or /join mechanic.
Try /story for a courier assignment. Use /look for exits, /jobs for careers and /help for all commands.`), "Getting started", "/guide");
registerCommand("jobs", ctx => tell(ctx, Object.values(jobs).map(j =>
    `${j.locationId} • /work ${j.id} • $${j.payout} • ${j.duration}s${j.requiredFaction ? ` • ${j.requiredFaction}` : ""}${j.wantedIncrease ? ` • wanted +${j.wantedIncrease}` : ""}`
).join("\n")), "Browse all shifts", "/jobs");
registerCommand("join", async (ctx, [faction]) => {
    const p = ctx.player;
    if (!await enlist(ctx.io, p.userId, p.characterId, faction ?? ""))
        return tell(ctx, "Join police, medic or mechanic at city_hall while off work, unaffiliated and not wanted.", "error");
    action(ctx, `${p.name} joins the ${faction} service. Use /jobs for shifts and /f to contact colleagues.`);
}, "Enlist at City Hall", "/join [medic|police|mechanic]");
registerCommand("resign", async ctx => {
    const p = ctx.player;
    if (p.job || p.faction === "none" || p.location !== "city_hall") return tell(ctx, "Resign at City Hall while off work.", "error");
    await Character.updateOne({ characterId: p.characterId }, { faction: "none", factionRank: 0 });
    p.faction = "none";
    p.factionRank = 0;
    room(ctx.io, p.location);
    action(ctx, `${p.name} resigns from public service.`);
}, "Leave your faction", "/resign");
registerCommand("rest", async ctx => {
    if (ctx.player.location !== "all_saints" || ctx.player.job) return tell(ctx, "Rest off duty at all_saints.", "error");
    await Character.updateOne({ characterId: ctx.player.characterId }, { energy: 100 });
    ctx.player.energy = 100;
    ctx.socket.emit("vitalsUpdate", { energy: 100 });
    action(ctx, `${ctx.player.name} takes a break and feels refreshed.`);
}, "Recover energy at the hospital", "/rest");

registerCommand("story", async (ctx, [choice]) => {
    const p = ctx.player;
    const c = await Character.findOne({ characterId: p.characterId }).orFail();
    if (c.dispatch === "delivered") return tell(ctx, "Night manifest • The port audit is complete. Mara left your name on the list of trusted couriers.");
    if (c.dispatch === "diverted") return tell(ctx, "Night manifest • The audit fell through. A detective still asks about the courier at the warehouse.");
    if (c.dispatch === "available") {
        if (choice !== "accept" || p.location !== "city_hall")
            return tell(ctx, `Night manifest • City Hall\nMara, a records clerk, needs a courier before the docks close. “I have a shipment list the port inspector needs to see. Can I trust you?”\nAt city_hall, use /story accept.`);
        c.dispatch = "carrying";
        await c.save();
        action(ctx, `Mara passes ${p.name} a sealed envelope.`);
    }
    const deliver = choice === "deliver" && p.location === "harbor";
    const divert = choice === "divert" && p.location === "warehouse_district";
    if (!deliver && !divert)
        return tell(ctx, `Night manifest • A message arrives: “Forget the inspector. Bring that envelope to the warehouse. Double pay.”\nFrom city_hall go through downtown to harbor. Choose one:\n/story deliver at harbor — $450 and 100 XP.\n/story divert at warehouse_district — $900, 50 XP and two wanted stars.`);
    c.dispatch = deliver ? "delivered" : "diverted";
    c.cash += deliver ? 450 : 900;
    c.experience += deliver ? 100 : 50;
    c.level = 1 + Math.floor(c.experience / 100);
    if (divert) c.wantedLevel = Math.min(5, c.wantedLevel + 2);
    await c.save();
    p.wantedLevel = c.wantedLevel;
    ctx.socket.emit("vitalsUpdate", { cash: c.cash, level: c.level, experience: c.experience, wantedLevel: c.wantedLevel });
    action(ctx, `${p.name} hands over a sealed envelope.`);
    tell(ctx, deliver ? "The inspector breaks the seal. “That’s the missing page. Tell Mara the crew gets paid tonight.” +$450, +100 XP."
        : "A stranger feeds the manifest into a shredder. Outside, a patrol car slows down. +$900, +50 XP, wanted +2.");
}, "Follow the Night manifest courier story", "/story [accept|deliver|divert]");
for (const verb of ["fine", "arrest"]) {
    registerCommand(verb, async (ctx, [name]) => {
        const p = ctx.player;
        const target = verb === "fine" ? p : nearby(p, name);
        if (verb === "fine" ? p.location !== "downtown" : p.faction !== "police" || !target || (target.immunityUntil ?? 0) <= Date.now())
            return tell(ctx, "Pay fines downtown. Officers can arrest nearby suspects after /surrender.", "error");
        if (!target?.wantedLevel) return tell(ctx, "No outstanding warrant.", "error");
        const c = await Character.findOne({ characterId: target.characterId }).orFail();
        const fee = c.wantedLevel * 400;
        if (verb === "fine" && c.cash < fee) return tell(ctx, `You need $${fee} cash.`, "error");
        const paid = Math.min(c.cash, fee);
        c.cash -= paid;
        c.wantedLevel = 0;
        await c.save();
        target.wantedLevel = 0;
        ctx.io.to(target.socketId).emit("vitalsUpdate", { cash: c.cash, wantedLevel: 0 });
        action(ctx, `${target.name} pays $${paid} and clears their warrants.`);
    }, verb === "fine" ? "Clear warrants downtown ($400 per star)" : "Process a surrendered suspect", verb === "fine" ? "/fine" : "/arrest [name]");
}
