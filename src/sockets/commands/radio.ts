import { registerCommand, tell } from "./index.js";
import { Character } from "../../models/Character.js";
import { players } from "../state.js";

registerCommand("setfreq", async (ctx, [raw]) => {
    const freq = Number(raw);
    if (!Number.isFinite(freq) || freq < 1 || freq > 999) return tell(ctx, "Choose a frequency from 1 to 999.", "error");
    if (!await Character.exists({ characterId: ctx.player.characterId, "inventory.itemId": "radio_device" }))
        return tell(ctx, "Buy a radio_device downtown.", "error");
    ctx.player.radioFrequency = freq;
    ctx.socket.emit("vitalsUpdate", { radioFrequency: freq });
    tell(ctx, `Tuned to ${freq}. Use /radio [message].`);
}, "Tune your radio", "/setfreq [frequency]");
registerCommand("radio", (ctx, words) => {
    const freq = ctx.player.radioFrequency;
    if (!freq || !words.length) return tell(ctx, "Use /setfreq first, then /radio [message].", "error");
    for (const p of players.values()) if (p.radioFrequency === freq)
        ctx.io.to(p.socketId).emit("chat", { channel: "radio", name: ctx.player.name, message: `[${freq}] ${words.join(" ")}` });
}, "Transmit to your frequency", "/radio [message]");
registerCommand("radiooff", ctx => {
    ctx.player.radioFrequency = null;
    ctx.socket.emit("vitalsUpdate", { radioFrequency: null });
    tell(ctx, "Radio off.");
}, "Turn off your radio", "/radiooff");
