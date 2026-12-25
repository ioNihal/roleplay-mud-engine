import { Router } from "express";
import { randomInt } from "node:crypto";
import { nanoid } from "nanoid";
import { Character } from "../models/Character.js";
import { authenticate, type AuthRequest } from "../middleware/auth.js";

const router = Router();
router.use(authenticate);

router.post("/", async (req: AuthRequest, res) => {
    const userId = req.user!.userId;
    const { name, age, backstory } = req.body ?? {};
    if (typeof name !== "string" || !/^[A-Za-z]+_[A-Za-z]+$/.test(name) || name.length > 24)
        return res.status(400).json({ message: "Use Firstname_Lastname (letters only, max 24 characters)." });
    if (!Number.isInteger(age) || age < 18 || age > 120)
        return res.status(400).json({ message: "Age must be a whole number from 18 to 120." });
    if (typeof backstory !== "string" || backstory.length > 5000 || backstory.trim().split(/\s+/).length < 100)
        return res.status(400).json({ message: "Write at least 100 words, up to 5000 characters." });
    for (let attempt = 0; attempt < 6; attempt++) {
        const owned = await Character.find({ userId }).select("slot").lean();
        if (owned.length >= 2) return res.status(409).json({ message: "Maximum 2 characters allowed." });
        try {
            const character = await Character.create({
                userId, slot: owned.some(c => c.slot === 0) ? 1 : 0,
                name, age, backstory, characterId: nanoid(12),
                avatar: `/avatar${randomInt(1, 3)}.webp`,
                phoneNumber: String(randomInt(1000, attempt < 3 ? 10000 : 1000000)),
                inventory: [{ itemId: "phone", quantity: 1 }, { itemId: "water_bottle", quantity: 2 }, { itemId: "burger", quantity: 1 }]
            });
            return res.status(201).json(character);
        } catch (error) {
            const duplicate = error as { code?: number; keyPattern?: { name?: number } };
            if (duplicate.code !== 11000) throw error;
            if (duplicate.keyPattern?.name) return res.status(409).json({ message: "Character name already taken." });
        }
    }
    return res.status(503).json({ message: "Please retry registration." });
});
router.get("/", async (req: AuthRequest, res) => {
    res.json(await Character.find({ userId: req.user!.userId }).select("-inbox -backstory -weapons -inventory").lean());
});
router.get("/:characterId", async (req: AuthRequest, res) => {
    const character = await Character.findOne({ characterId: String(req.params.characterId), userId: req.user!.userId }).select("-inbox");
    if (!character) return res.status(404).json({ message: "Character not found" });
    res.json(character);
});
export default router;
