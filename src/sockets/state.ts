export type PlayerState = {
    userId: string;
    characterId: string;
    name: string;
    location: string;
    faction: string;
    factionRank: number;
    health: number;
    hunger: number;
    thirst: number;
    energy: number;
    isDead: boolean;
    wantedLevel: number;
    radioFrequency: number | null;
    call?: { peer: string; status: "dialing" | "ringing" | "active"; expires: number };
    weapon?: string;
    aim?: string;
    immunityUntil?: number;
    robbedUntil?: number;
    recoveryAt: number;
    travel?: { destination: string; arrival: number };
    lastTick: number;
    job?: { id: string; ends: number };
    phoneNumber: string;
    socketId: string;         // reverse lookup for whispers/calls
    x: number;
    y: number;
};

export const players = new Map<string, PlayerState>();

// One world, one ordered mutation stream. Timers enqueue work rather than sleeping in it.
let tail = Promise.resolve();
export function ordered<T>(task: () => Promise<T>) {
    const result = tail.then(task);
    tail = result.then(() => {}, () => {});
    return result;
}

export function nearby(player: PlayerState, name?: string) {
    return Array.from(players.values()).find(p => p !== player && p.location === player.location &&
        p.name.toLowerCase() === name?.toLowerCase());
}

export function room(io: import("socket.io").Server, location: string) {
    io.to(location).emit("roomPlayers", [...players.values()].filter(p => p.location === location)
        .map(({ characterId, name, faction, isDead }) => ({ characterId, name, faction, isDead })));
}
