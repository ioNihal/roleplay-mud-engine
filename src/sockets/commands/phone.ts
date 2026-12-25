import type { Server } from "socket.io";
import { Character } from "../../models/Character.js";
import { players, type PlayerState } from "../state.js";
import { registerCommand, tell, type CommandContext } from "./index.js";

export function hangup(io: Server, player: PlayerState) {
    if (!player.call) return;
    const other = players.get(player.call.peer);
    for (const p of [player, other]) {
        if (!p) continue;
        delete p.call;
        io.to(p.socketId).emit("callEnded", {});
        io.to(p.socketId).emit("chat", { channel: "phone", name: "PHONE", message: "Call ended." });
    }
}

async function hasPhone(p: PlayerState) {
    return Character.exists({ characterId: p.characterId, "inventory.itemId": "phone" });
}

registerCommand("call", async (ctx, [name]) => {
    const p = ctx.player;
    const other = [...players.values()].find(t => t.phoneNumber === name || t.name.toLowerCase() === name?.toLowerCase());
    if (!other || other === p || other.isDead || other.call || p.call || !await hasPhone(p) || !await hasPhone(other))
        return tell(ctx, "Line unavailable. Both parties need a phone and a free line.", "error");
    const expires = Date.now() + 60000;
    p.call = { peer: other.socketId, status: "dialing", expires };
    other.call = { peer: p.socketId, status: "ringing", expires };
    ctx.io.to(other.socketId).emit("callRing", { callerName: p.name, callerNumber: p.phoneNumber });
    tell(ctx, `Calling ${other.name}… Use /hangup to cancel.`, "phone");
}, "Call a citizen", "/call [name_or_number]");

registerCommand("answer", ctx => {
    const p = ctx.player;
    const caller = p.call && players.get(p.call.peer);
    if (!caller?.call || p.call?.status !== "ringing") return tell(ctx, "No incoming call.", "error");
    for (const person of [p, caller]) {
        const other = person === p ? caller : p;
        person.call = { status: "active", peer: other.socketId, expires: Infinity };
        ctx.io.to(person.socketId).emit("callConnected", { with: other.name });
        ctx.io.to(person.socketId).emit("chat", { channel: "phone", name: "PHONE", message: `Connected to ${other.name}. Use /hangup to resume local chat.` });
    }
}, "Answer your phone", "/answer");
registerCommand("hangup", ctx => hangup(ctx.io, ctx.player), "End or decline a call", "/hangup");

async function sms(ctx: CommandContext, name: string | undefined, message: string) {
    if (!name || !message || !await hasPhone(ctx.player)) return tell(ctx, "Use /sms [name or number] [message] with a phone.", "error");
    const target = await Character.findOneAndUpdate(
        { $or: [{ name }, { phoneNumber: name }], "inventory.itemId": "phone" },
        { $push: { inbox: { $each: [{ from: ctx.player.name, sentAt: new Date(), message }], $slice: -20 } } },
        { collation: { locale: "en", strength: 2 } }
    );
    if (!target) return tell(ctx, "Number unavailable.", "error");
    tell(ctx, `SMS sent to ${target.name}.`, "phone");
    const online = [...players.values()].find(p => p.characterId === target.characterId);
    if (online) ctx.io.to(online.socketId).emit("chat", { channel: "phone", name: "PHONE", message: `SMS from ${ctx.player.name}: ${message}` });
}
registerCommand("sms", (ctx, [name, ...words]) => sms(ctx, name, words.join(" ")), "Send a text", "/sms [name_or_number] [message]");
for (const verb of ["reply", "inbox"]) {
    registerCommand(verb, async (ctx, words) => {
        const c = await Character.findOne({ characterId: ctx.player.characterId, "inventory.itemId": "phone" });
        if (!c?.inbox.length) return tell(ctx, "No messages available.");
        if (verb === "reply") return sms(ctx, c.inbox.at(-1)?.from ?? undefined, words.join(" "));
        tell(ctx, c.inbox.map(m => `${m.sentAt?.toLocaleTimeString()} • ${m.from}: ${m.message}`).join("\n"), "phone");
    }, verb === "reply" ? "Reply to latest SMS" : "Read recent texts", verb === "reply" ? "/reply [message]" : "/inbox");
}
