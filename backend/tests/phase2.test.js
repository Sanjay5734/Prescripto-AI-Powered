import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import authAiUser from "../middleware/authAiUser.js";
import conversationModel from "../models/conversationModel.js";
import { buildConversationTitle, createAiController } from "../controllers/aiController.js";
import { buildGeminiContents, MAX_HISTORY_MESSAGES } from "../services/geminiService.js";

const TEST_SECRET = "phase2-test-secret";

const createMemoryConversationStore = () => {
    const records = new Map();

    return {
        records,
        async listByUser(userId) {
            return Array.from(records.values())
                .filter((doc) => doc.userId === userId)
                .sort((a, b) => b.updatedAt - a.updatedAt)
                .map((doc) => {
                    const last = doc.messages[doc.messages.length - 1];
                    return {
                        _id: doc._id,
                        title: doc.title,
                        createdAt: doc.createdAt,
                        updatedAt: doc.updatedAt,
                        messageCount: doc.messages.length,
                        lastMessagePreview: last ? last.content.slice(0, 80) : "",
                    };
                });
        },
        async create({ userId, title = "New Chat", messages = [] }) {
            const _id = new mongoose.Types.ObjectId().toString();
            const now = new Date();
            const doc = {
                _id,
                userId,
                title,
                messages: messages.map((m) => ({
                    _id: new mongoose.Types.ObjectId().toString(),
                    ...m,
                })),
                createdAt: now,
                updatedAt: now,
            };
            records.set(_id, doc);
            return structuredClone(doc);
        },
        async findByIdForUser(id, userId) {
            const doc = records.get(id);
            if (!doc || doc.userId !== userId) return null;
            return structuredClone(doc);
        },
        async renameForUser(id, userId, title) {
            const doc = records.get(id);
            if (!doc || doc.userId !== userId) return null;
            doc.title = title;
            doc.updatedAt = new Date();
            return {
                _id: doc._id,
                title: doc.title,
                createdAt: doc.createdAt,
                updatedAt: doc.updatedAt,
            };
        },
        async deleteForUser(id, userId) {
            const doc = records.get(id);
            if (!doc || doc.userId !== userId) return null;
            records.delete(id);
            return doc;
        },
        async appendMessagesForUser(id, userId, newMessages, nextTitle = null) {
            const doc = records.get(id);
            if (!doc || doc.userId !== userId) return null;
            for (const m of newMessages) {
                doc.messages.push({
                    _id: new mongoose.Types.ObjectId().toString(),
                    ...m,
                });
            }
            if (nextTitle) doc.title = nextTitle;
            doc.updatedAt = new Date();
            return structuredClone(doc);
        },
    };
};

const createTestServer = (controllerOptions = {}) => {
    const app = express();
    app.use(express.json());
    const controller = createAiController(controllerOptions);

    const router = express.Router();
    router.use(authAiUser);
    router.post("/chat", controller.chatWithAi);
    router.get("/conversations", controller.listConversations);
    router.post("/conversations", controller.createConversation);
    router.get("/conversations/:id", controller.getConversation);
    router.patch("/conversations/:id", controller.renameConversation);
    router.delete("/conversations/:id", controller.deleteConversation);

    app.use("/api/ai", router);

    const server = http.createServer(app);
    return server;
};

test("conversationModel validates required fields and role enum", () => {
    const valid = new conversationModel({
        userId: "user-1",
        title: "Skin Care Query",
        messages: [
            { role: "user", content: "Hello" },
            { role: "assistant", content: "Hi there" },
        ],
    });
    assert.equal(valid.validateSync(), undefined);

    const invalidRole = new conversationModel({
        userId: "user-1",
        messages: [{ role: "system", content: "Not allowed" }],
    });
    assert.ok(invalidRole.validateSync());
});

test("buildConversationTitle generates concise titles and truncates cleanly", () => {
    assert.equal(buildConversationTitle("   "), "New Chat");
    assert.equal(buildConversationTitle("How do I book?"), "How do I book?");
    const longTitle = buildConversationTitle(
        "I would like to know which dermatologists are available in Bangalore next week"
    );
    assert.ok(longTitle.length <= 51);
    assert.ok(longTitle.endsWith("..."));
});

test("buildGeminiContents bounds history to MAX_HISTORY_MESSAGES", () => {
    const longHistory = Array.from({ length: 20 }, (_, idx) => ({
        role: idx % 2 === 0 ? "user" : "assistant",
        content: `message-${idx}`,
    }));

    const contents = buildGeminiContents({
        history: longHistory,
        message: "latest-question",
    });

    // Bounded history (12) + 1 current user turn = 13 entries
    assert.equal(contents.length, MAX_HISTORY_MESSAGES + 1);
    assert.equal(contents[0].parts[0].text, "message-8");
    assert.equal(contents[contents.length - 1].parts[0].text, "latest-question");
});

test("Conversation CRUD, ownership isolation, and validation", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const tokenUserA = jwt.sign({ id: "user-A" }, TEST_SECRET);
    const tokenUserB = jwt.sign({ id: "user-B" }, TEST_SECRET);

    const store = createMemoryConversationStore();
    const server = createTestServer({
        conversationStore: store,
        findUserById: async (id) => ({ _id: id, name: id }),
        replyGenerator: async ({ message }) => ({ reply: `Echo: ${message}`, model: "gemini-2.5-flash" }),
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/ai`;

    try {
        // User A creates a conversation
        const createRes = await fetch(`${base}/conversations`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenUserA },
            body: JSON.stringify({ title: "My First Chat" }),
        });
        assert.equal(createRes.status, 201);
        const created = await createRes.json();
        const convId = created.conversation._id;

        // User B cannot list User A's conversation
        const listBRes = await fetch(`${base}/conversations`, {
            headers: { token: tokenUserB },
        });
        assert.equal(listBRes.status, 200);
        const listB = await listBRes.json();
        assert.equal(listB.conversations.length, 0);

        // User B cannot GET, PATCH, DELETE, or chat in User A's conversation
        const getBRes = await fetch(`${base}/conversations/${convId}`, {
            headers: { token: tokenUserB },
        });
        assert.equal(getBRes.status, 404);

        const patchBRes = await fetch(`${base}/conversations/${convId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", token: tokenUserB },
            body: JSON.stringify({ title: "Hijacked" }),
        });
        assert.equal(patchBRes.status, 404);

        const delBRes = await fetch(`${base}/conversations/${convId}`, {
            method: "DELETE",
            headers: { token: tokenUserB },
        });
        assert.equal(delBRes.status, 404);

        const chatBRes = await fetch(`${base}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenUserB },
            body: JSON.stringify({ conversationId: convId, message: "Sneaky" }),
        });
        assert.equal(chatBRes.status, 404);

        // Invalid ObjectId returns 400
        const invalidRes = await fetch(`${base}/conversations/not-an-object-id`, {
            headers: { token: tokenUserA },
        });
        assert.equal(invalidRes.status, 400);

        // User A renames & deletes
        const renameRes = await fetch(`${base}/conversations/${convId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", token: tokenUserA },
            body: JSON.stringify({ title: "Updated Title" }),
        });
        assert.equal(renameRes.status, 200);
        const renamed = await renameRes.json();
        assert.equal(renamed.conversation.title, "Updated Title");

        const delARes = await fetch(`${base}/conversations/${convId}`, {
            method: "DELETE",
            headers: { token: tokenUserA },
        });
        assert.equal(delARes.status, 200);

        const getDeletedRes = await fetch(`${base}/conversations/${convId}`, {
            headers: { token: tokenUserA },
        });
        assert.equal(getDeletedRes.status, 404);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("Chat persists turns, prevents duplicates on retry, and does not save on Gemini failure", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "user-A" }, TEST_SECRET);
    const store = createMemoryConversationStore();

    let shouldFail = false;
    let generatorCallCount = 0;

    const server = createTestServer({
        conversationStore: store,
        findUserById: async () => ({ _id: "user-A", name: "Asha" }),
        replyGenerator: async ({ message, history }) => {
            generatorCallCount += 1;
            if (shouldFail) {
                throw new Error("Upstream Gemini timeout");
            }
            return {
                reply: `Reply(${history.length}): ${message}`,
                model: "gemini-2.5-flash",
            };
        },
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/ai`;

    try {
        // 1. First message creates conversation with auto-title
        const res1 = await fetch(`${base}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                message: "How do I book an appointment?",
                clientMessageId: "msg-1",
            }),
        });
        assert.equal(res1.status, 200);
        const data1 = await res1.json();
        assert.ok(data1.conversationId);
        assert.equal(data1.title, "How do I book an appointment?");
        assert.equal(data1.reply, "Reply(0): How do I book an appointment?");

        // 2. Retry with same clientMessageId returns existing reply without calling Gemini again
        const retryRes = await fetch(`${base}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                conversationId: data1.conversationId,
                message: "How do I book an appointment?",
                clientMessageId: "msg-1",
            }),
        });
        assert.equal(retryRes.status, 200);
        const retryData = await retryRes.json();
        assert.equal(retryData.duplicate, true);
        assert.equal(generatorCallCount, 1);

        // 3. Failed Gemini call does NOT persist partial user message
        shouldFail = true;
        const failRes = await fetch(`${base}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                conversationId: data1.conversationId,
                message: "Will this fail?",
                clientMessageId: "msg-2",
            }),
        });
        assert.equal(failRes.status, 500);

        const convAfterFail = await (
            await fetch(`${base}/conversations/${data1.conversationId}`, {
                headers: { token },
            })
        ).json();
        assert.equal(convAfterFail.conversation.messages.length, 2);

        // 4. Subsequent retry succeeds cleanly and passes prior 2 messages as history
        shouldFail = false;
        const res2 = await fetch(`${base}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                conversationId: data1.conversationId,
                message: "Will this fail?",
                clientMessageId: "msg-2",
            }),
        });
        assert.equal(res2.status, 200);
        const data2 = await res2.json();
        assert.equal(data2.reply, "Reply(2): Will this fail?");

        const convAfterSuccess = await (
            await fetch(`${base}/conversations/${data1.conversationId}`, {
                headers: { token },
            })
        ).json();
        assert.equal(convAfterSuccess.conversation.messages.length, 4);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
