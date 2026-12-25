import type { Server } from "socket.io";
import { registerCommand, type CommandHandler } from "./index.js";
import { mapNodes } from "../../data/map.js";
import { Character } from "../../models/Character.js";
import { room, type PlayerState } from "../state.js";
import { getJobsByLocation } from "../../data/jobs.js";

export function describe(io: Server, p: PlayerState) {
    const node = mapNodes[p.location]!;
    const actions = ["/look", "/shop", "/story", ...getJobsByLocation(p.location)
        .filter(job => !job.requiredFaction || job.requiredFaction === p.faction).map(job => `/work ${job.id}`)];
    if (p.location === "city_hall") actions.push("/join medic", "/join mechanic", "/join police");
    if (p.location === "downtown") actions.push("/balance", "/fine");
    if (p.location === "all_saints") actions.push("/rest");
    io.to(p.socketId).emit("enteredCity", { location: p.location, node, actions });
    io.to(p.socketId).emit("chat", { channel: "system", name: "SYSTEM",
        message: `${node.name}${node.safeZone ? " [safe zone]" : ""}\n${node.description}\nExits: ${node.connections.join(", ")}\nHere: ${actions.join(" • ")}` });
}

export async function arrive(io: Server, p: PlayerState, destination: string) {
    const socket = io.sockets.sockets.get(p.socketId);
    const from = p.location;
    await Character.updateOne({ characterId: p.characterId }, { location: destination });
    delete p.travel;
    delete p.weapon;
    delete p.aim;
    p.location = destination;
    socket?.leave(from);
    socket?.join(destination);
    socket?.emit("combatState", { mode: "idle" });
    io.to(from).emit("chat", { channel: "system", name: "SYSTEM", message: `${p.name} left for ${mapNodes[destination]!.name}.` });
    socket?.to(destination).emit("chat", { channel: "system", name: "SYSTEM", message: `${p.name} arrived.` });
    room(io, from);
    room(io, destination);
    describe(io, p);
}

const move: CommandHandler = ({ player, socket }, [id]) => {
    const from = mapNodes[player.location]!;
    const destination = id?.toLowerCase();
    if (!destination || !from.connections.includes(destination) || player.job) {
        socket.emit("chat", { channel: "error", name: "SYSTEM", message: player.job ? "Use /stopwork first." : `Use /goto with one of: ${from.connections.join(", ")}` });
        return;
    }
    const to = mapNodes[destination]!;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const delay = Math.max(1000, Math.min(5000, distance * 10)) * (player.energy < 20 || player.hunger < 20 ? 1.5 : 1);
    player.travel = { destination, arrival: Date.now() + delay };
    socket.emit("chat", { channel: "system", name: "SYSTEM", message: `Traveling to ${to.name} (${Math.ceil(delay / 1000)}s).` });
};
registerCommand("goto", move, "Travel to a connected location", "/goto [location_id]");
registerCommand("move", move, "Travel to a connected location", "/move [location_id]");
