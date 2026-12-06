import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import authAiUser from "../middleware/authAiUser.js";
import { createChatController } from "../controllers/aiController.js";
import { generateChatReply, PRESCRIPTO_SYSTEM_INSTRUCTION } from "../services/geminiService.js";

const TEST_SECRET = "phase1-test-secret";

const createMockRes = () => {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
};

test("authAiUser rejects missing token with 401", () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const req = { headers: {} };
    const res = createMockRes();
    let nextCalled = false;

    authAiUser(req, res, () => {
        nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.success, false);
});

test("authAiUser rejects invalid token with 401", () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const req = { headers: { token: "invalid.jwt.token" } };
    const res = createMockRes();
    let nextCalled = false;

    authAiUser(req, res, () => {
        nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
});

test("authAiUser attaches req.userId without requiring req.body", () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "user-123" }, TEST_SECRET);
    const req = { headers: { token } }; // No req.body at all
    const res = createMockRes();
    let nextCalled = false;

    authAiUser(req, res, () => {
        nextCalled = true;
    });

    assert.equal(nextCalled, true);
    assert.equal(req.userId, "user-123");
    assert.equal(req.body, undefined);
});

test("generateChatReply invokes @google/genai client with system instruction", async () => {
    let capturedParams = null;
    const mockClient = {
        models: {
            generateContent: async (params) => {
                capturedParams = params;
                return { text: "You can browse doctors on the All Doctors page." };
            },
        },
    };

    const result = await generateChatReply({
        message: "How do I find a dermatologist?",
        userName: "Asha",
        model: "gemini-2.5-flash",
        client: mockClient,
    });

    assert.equal(result.reply, "You can browse doctors on the All Doctors page.");
    assert.equal(result.model, "gemini-2.5-flash");
    assert.equal(capturedParams.model, "gemini-2.5-flash");
    assert.equal(capturedParams.config.systemInstruction, PRESCRIPTO_SYSTEM_INSTRUCTION);
    assert.match(capturedParams.contents, /Authenticated patient name: Asha/);
});

test("generateChatReply throws GEMINI_NOT_CONFIGURED when GEMINI_API_KEY is missing", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;

    await assert.rejects(
        () => generateChatReply({ message: "Hello" }),
        (err) => err?.code === "GEMINI_NOT_CONFIGURED"
    );

    if (prevKey !== undefined) {
        process.env.GEMINI_API_KEY = prevKey;
    }
});

test("POST /api/ai/chat enforces auth, validates input, and returns reply", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "patient-42" }, TEST_SECRET);

    const inMemoryConversations = new Map();
    const mockConversationStore = {
        async create({ userId, title, messages }) {
            const id = "507f1f77bcf86cd799439011";
            const doc = { _id: id, userId, title, messages };
            inMemoryConversations.set(id, doc);
            return doc;
        },
        async findByIdForUser(id, userId) {
            const doc = inMemoryConversations.get(id);
            return doc && doc.userId === userId ? doc : null;
        },
        async appendMessagesForUser(id, userId, newMessages, nextTitle) {
            const doc = inMemoryConversations.get(id);
            if (!doc || doc.userId !== userId) return null;
            doc.messages.push(...newMessages);
            if (nextTitle) doc.title = nextTitle;
            return doc;
        },
    };

    const app = express();
    app.use(express.json());
    app.post(
        "/api/ai/chat",
        authAiUser,
        createChatController({
            findUserById: async (id) => ({ _id: id, name: "Rohan" }),
            conversationStore: mockConversationStore,
            replyGenerator: async ({ message, userName }) => ({
                reply: `Hi ${userName}, here is help for: ${message}`,
                model: "gemini-2.5-flash",
            }),
        })
    );

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        // 1. Unauthenticated request -> 401
        const unauthRes = await fetch(`${baseUrl}/api/ai/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message: "Hi" }),
        });
        assert.equal(unauthRes.status, 401);

        // 2. Empty message -> 400
        const emptyRes = await fetch(`${baseUrl}/api/ai/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({ message: "   " }),
        });
        assert.equal(emptyRes.status, 400);

        // 3. Valid authenticated chat (even with spoofed body.userId)
        const okRes = await fetch(`${baseUrl}/api/ai/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({ userId: "spoofed-id", message: "How do I book?" }),
        });
        assert.equal(okRes.status, 200);
        const okJson = await okRes.json();
        assert.equal(okJson.success, true);
        assert.equal(okJson.reply, "Hi Rohan, here is help for: How do I book?");
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
