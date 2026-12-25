import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { MongoMemoryReplSet } from "mongodb-memory-server-core";
import { io } from "socket.io-client";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

const secret = randomBytes(32).toString("hex");
const user = () => new mongoose.Types.ObjectId().toString();
const session = (issuer, userId) => `session=${jwt.sign({ userId, discordId: userId }, secret, { issuer, expiresIn: "1h" })}`;

async function start(t, mongo, id) {
    const listener = createServer().listen(0, "127.0.0.1");
    await once(listener, "listening");
    const port = listener.address().port;
    await new Promise(resolve => listener.close(resolve));
    const server = spawn(process.execPath, ["dist/index.js"], {
        env: { ...process.env, PORT: String(port), MONGO_URI: mongo.getUri(), WORLD_ID: id, DB_PREFIX: "mud",
            JWT_SECRET: secret, CLIENT_URL: "http://localhost:3001", DISCORD_CLIENT_ID: "test",
            DISCORD_CLIENT_SECRET: "test", DISCORD_REDIRECT_URI: "http://localhost/test" },
        stdio: ["ignore", "pipe", "inherit"]
    });
    t.after(() => server.kill());
    await new Promise((resolve, reject) => {
        server.stdout.on("data", line => { if (line.toString().includes("listening on")) resolve(); });
        server.once("exit", code => reject(new Error(`Server exited: ${code}`)));
    });
    return `http://127.0.0.1:${port}`;
}

function api(url, cookie, path = "", name) {
    return fetch(`${url}/api/characters${path}`, {
        method: name ? "POST" : "GET", headers: { cookie, "Content-Type": "application/json" },
        body: name ? JSON.stringify({ name, age: 25, backstory: "story ".repeat(100) }) : undefined
    });
}
function wait(socket, event, check = () => true, ms = 6000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out: ${event} ${check}`)), ms);
        function received(data) {
            if (!check(data)) return;
            socket.off(event, received);
            clearTimeout(timer);
            resolve(data);
        }
        socket.on(event, received);
    });
}
function send(socket, message) { socket.emit("chat", { message }); }

test("isolated worlds and multiplayer lifecycle", { timeout: 120000 }, async t => {
    const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const cleanup = [];
    t.after(async () => {
        for (const socket of cleanup) socket.disconnect();
        await mongoose.disconnect();
        await mongo.stop();
    });
    const [a, b] = await Promise.all([start(t, mongo, "alpha"), start(t, mongo, "beta")]);
    await mongoose.connect(mongo.getUri(), { dbName: "mud_alpha" });
    const characters = mongoose.connection.collection("characters");
    const owner = user(), alice = session("alpha", owner), bob = session("alpha", user());
    const create = await api(a, alice, "", "Alice_Lane");
    assert.equal(create.status, 201);
    const first = await create.json();
    assert.equal((await api(a, bob, `/${first.characterId}`)).status, 404);
    assert.equal((await api(a, bob, "", "alice_lane")).status, 409);
    assert.equal((await api(b, alice)).status, 401);
    assert.deepEqual(await (await api(b, session("beta", owner))).json(), []);
    assert.equal((await api(b, session("beta", owner), "", "Alice_Lane")).status, 201);
    const second = await (await api(a, bob, "", "Bob_River")).json();
    const connect = (url, cookie) => {
        const s = io(url, { extraHeaders: { cookie }, reconnection: false, forceNew: true });
        cleanup.push(s);
        return s;
    };
    await wait(connect(b, alice), "connect_error");
    const one = connect(a, alice), two = connect(a, bob);
    one.emit("enterCity", first);
    two.emit("enterCity", second);
    await wait(one, "roomPlayers", list => list.length === 2);
    send(one, "/pay Bob_River 250");
    await wait(two, "vitalsUpdate", v => v.cash === 5250);
    send(one, "/buy water_bottle 2");
    await wait(one, "vitalsUpdate", v => v.cash === 4720);
    send(one, "/drop water_bottle 2");
    await wait(one, "chat", v => v.message.includes("drops"));
    send(two, "/pickup water_bottle 2");
    await wait(two, "inventoryUpdate", v => v.inventory.some(i => i.itemId === "water_bottle" && i.quantity === 4));
    send(one, `/call ${second.phoneNumber}`);
    await wait(two, "callRing");
    send(two, "/answer");
    await wait(one, "callConnected");
    send(one, "hello");
    await wait(two, "chat", m => m.channel === "phone" && m.message.includes("hello"));
    two.disconnect();
    await wait(one, "callEnded");
    send(one, "/goto downtown");
    await wait(one, "enteredCity", v => v.location === "downtown");
    send(one, "/deposit 200");
    await wait(one, "vitalsUpdate", v => v.bank === 200 && v.cash === 4520);
    send(one, "/goto city_hall");
    await wait(one, "enteredCity", v => v.location === "city_hall");
    send(one, "/join medic");
    await wait(one, "notification", v => v.message.includes("medic"));
    send(one, "/work sweeper");
    await wait(one, "jobUpdate", j => j.status === "working");
    send(one, "/goto downtown");
    await wait(one, "chat", m => m.message.includes("/stopwork"));
    await wait(one, "vitalsUpdate", v => v.cash === 4670 && v.experience === 25, 35000);
    assert.equal((await characters.findOne({ characterId: first.characterId })).energy, 90);
    send(one, "/story accept");
    await wait(one, "chat", m => m.message.includes("Double pay"));
    send(one, "/goto downtown");
    await wait(one, "enteredCity", v => v.location === "downtown");
    send(one, "/goto harbor");
    await wait(one, "enteredCity", v => v.location === "harbor");
    send(one, "/story deliver");
    await wait(one, "vitalsUpdate", v => v.cash === 5120 && v.level === 2);
    send(one, "/story deliver");
    await wait(one, "chat", m => m.message.includes("audit is complete"));
    assert.equal((await characters.findOne({ characterId: first.characterId })).cash, 5120);
    send(one, "/goto warehouse_district");
    await wait(one, "enteredCity", v => v.location === "warehouse_district");
    send(one, "/buy pistol");
    await wait(one, "inventoryUpdate", v => v.weapons[0]?.ammo === 12);
    send(one, "/draw pistol");
    await wait(one, "combatState", v => v.mode === "armed");
    await characters.updateOne({ characterId: second.characterId }, { $set: {
        isDead: true, health: 0, deathCooldown: new Date(Date.now() + 3000), location: "downtown"
    } });
    const back = connect(a, bob);
    back.emit("enterCity", second);
    await wait(back, "vitalsUpdate", v => v.health === 0);
    send(back, "/withdraw all");
    await wait(back, "chat", m => m.message.includes("downed"));
    await wait(back, "enteredCity", v => v.location === "all_saints");
    assert.equal((await characters.findOne({ characterId: second.characterId })).health, 50);
    send(back, "/goto grove_street");
    await wait(back, "enteredCity", v => v.location === "grove_street");
    send(back, "/goto warehouse_district");
    await wait(back, "enteredCity", v => v.location === "warehouse_district");
    send(one, "/aim Bob_River");
    await wait(one, "combatState", v => v.mode === "aiming");
    send(one, "/fire");
    await wait(one, "inventoryUpdate", v => v.weapons[0]?.ammo === 11);
    send(one, "/reload pistol");
    await wait(one, "inventoryUpdate", v => v.weapons[0]?.ammo === 12);
});
