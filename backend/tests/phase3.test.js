import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import authAiUser from "../middleware/authAiUser.js";
import { createAiController, SSE_EVENTS, formatSseEvent } from "../controllers/aiController.js";
import { streamChatReply } from "../services/geminiService.js";
import { parseSseBuffer, consumeSseStream } from "../../frontend/src/services/sseParser.js";

const TEST_SECRET = "phase3-test-secret";

const createMemoryConversationStore = () => {
    const records = new Map();

    return {
        records,
        async listByUser(userId) {
            return Array.from(records.values())
                .filter((doc) => doc.userId === userId)
                .map((doc) => ({
                    _id: doc._id,
                    title: doc.title,
                    messageCount: doc.messages.length,
                }));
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

const createStreamTestServer = (controllerOptions = {}) => {
    const app = express();
    app.use(express.json());
    const controller = createAiController(controllerOptions);

    const router = express.Router();
    router.use(authAiUser);
    router.post("/chat/stream", controller.streamChatWithAi);
    router.get("/conversations/:id", controller.getConversation);
    app.use("/api/ai", router);

    return http.createServer(app);
};

test("Frontend parseSseBuffer and consumeSseStream handle chunked SSE frames", async () => {
    const ssePayload =
        formatSseEvent(SSE_EVENTS.META, { conversationId: null, model: "gemini-2.5-flash" }) +
        formatSseEvent(SSE_EVENTS.TOKEN, { text: "Hello " }) +
        formatSseEvent(SSE_EVENTS.TOKEN, { text: "Prescripto" }) +
        formatSseEvent(SSE_EVENTS.DONE, { conversationId: "conv-1", reply: "Hello Prescripto" });

    // Split payload mid-event across arbitrary byte boundaries
    const encoder = new TextEncoder();
    const bytes = encoder.encode(ssePayload);
    const chunks = [
        bytes.slice(0, 25),
        bytes.slice(25, 70),
        bytes.slice(70, 120),
        bytes.slice(120),
    ];

    const stream = new ReadableStream({
        start(controller) {
            for (const chunk of chunks) {
                controller.enqueue(chunk);
            }
            controller.close();
        },
    });

    const tokens = [];
    let metaEvt = null;
    let doneEvt = null;

    const result = await consumeSseStream(stream, {
        onMeta: (d) => {
            metaEvt = d;
        },
        onToken: (d) => {
            tokens.push(d.text);
        },
        onDone: (d) => {
            doneEvt = d;
        },
    });

    assert.equal(result.completed, true);
    assert.equal(metaEvt.model, "gemini-2.5-flash");
    assert.deepEqual(tokens, ["Hello ", "Prescripto"]);
    assert.equal(doneEvt.conversationId, "conv-1");

    // Verify incomplete buffer remainder behavior
    const partial = parseSseBuffer('event: token\ndata: {"text":"hi"}\n\nevent: tok');
    assert.equal(partial.events.length, 1);
    assert.equal(partial.remainder, "event: tok");
});

test("Frontend consumeSseStream flags incomplete streams missing done/error", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
        start(controller) {
            controller.enqueue(encoder.encode(formatSseEvent(SSE_EVENTS.TOKEN, { text: "Partial" })));
            controller.close();
        },
    });

    let errorEvt = null;
    const result = await consumeSseStream(stream, {
        onError: (err) => {
            errorEvt = err;
        },
    });

    assert.equal(result.completed, false);
    assert.equal(errorEvt.code, "INCOMPLETE_STREAM");
});

test("streamChatReply streams chunks from @google/genai and cleans up on abort", async () => {
    let returnCalled = false;
    const abortController = new AbortController();

    const mockClient = {
        models: {
            generateContentStream: async () => ({
                async *[Symbol.asyncIterator]() {
                    yield { text: "First " };
                    abortController.abort();
                    yield { text: "Second" };
                },
                async return() {
                    returnCalled = true;
                },
            }),
        },
    };

    const received = [];
    await assert.rejects(
        () =>
            streamChatReply({
                message: "Test abort",
                abortSignal: abortController.signal,
                onToken: (t) => received.push(t),
                client: mockClient,
            }),
        (err) => err?.code === "STREAM_ABORTED"
    );

    assert.deepEqual(received, ["First "]);
    assert.equal(returnCalled, true);
});

test("POST /api/ai/chat/stream sets SSE headers, streams tokens, persists once, and prevents duplicates", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const tokenUserA = jwt.sign({ id: "user-A" }, TEST_SECRET);
    const tokenUserB = jwt.sign({ id: "user-B" }, TEST_SECRET);

    const store = createMemoryConversationStore();
    let streamCalls = 0;

    const server = createStreamTestServer({
        conversationStore: store,
        findUserById: async () => ({ _id: "user-A", name: "Asha" }),
        streamReplyGenerator: async ({ message, onToken }) => {
            streamCalls += 1;
            await onToken("Hello ");
            await onToken(`Asha: ${message}`);
            return {
                reply: `Hello Asha: ${message}`,
                model: "gemini-2.5-flash",
            };
        },
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/ai`;

    try {
        // 1. Successful stream with SSE headers
        const res1 = await fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenUserA },
            body: JSON.stringify({
                message: "Find cardiologists",
                clientMessageId: "stream-msg-1",
            }),
        });

        assert.equal(res1.status, 200);
        assert.match(res1.headers.get("content-type"), /text\/event-stream/);
        assert.match(res1.headers.get("cache-control"), /no-cache/);

        const tokens = [];
        let doneData = null;
        await consumeSseStream(res1.body, {
            onToken: (d) => tokens.push(d.text),
            onDone: (d) => {
                doneData = d;
            },
        });

        assert.deepEqual(tokens, ["Hello ", "Asha: Find cardiologists"]);
        assert.equal(doneData.reply, "Hello Asha: Find cardiologists");
        assert.equal(doneData.duplicate, false);
        assert.ok(doneData.conversationId);

        // 2. Duplicate retry with same clientMessageId returns stored reply without re-streaming Gemini
        const retryRes = await fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenUserA },
            body: JSON.stringify({
                conversationId: doneData.conversationId,
                message: "Find cardiologists",
                clientMessageId: "stream-msg-1",
            }),
        });
        let retryDone = null;
        await consumeSseStream(retryRes.body, {
            onDone: (d) => {
                retryDone = d;
            },
        });
        assert.equal(retryDone.duplicate, true);
        assert.equal(streamCalls, 1);

        // 3. Ownership check: User B cannot stream into User A's conversation
        const unauthConvRes = await fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenUserB },
            body: JSON.stringify({
                conversationId: doneData.conversationId,
                message: "Hijack stream",
            }),
        });
        assert.equal(unauthConvRes.status, 404);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});

test("POST /api/ai/chat/stream does not persist incomplete messages on Gemini error or client abort", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "user-A" }, TEST_SECRET);
    const store = createMemoryConversationStore();

    const seed = await store.create({
        userId: "user-A",
        title: "Stream Integrity",
        messages: [],
    });

    let mode = "error";
    const server = createStreamTestServer({
        conversationStore: store,
        findUserById: async () => ({ _id: "user-A", name: "Asha" }),
        streamReplyGenerator: async ({ abortSignal, onToken }) => {
            if (mode === "error") {
                await onToken("Partial before crash");
                throw new Error("Gemini network failure");
            }

            await onToken("Chunk 1 ");
            await new Promise((resolve) => {
                const timer = setTimeout(resolve, 250);
                abortSignal?.addEventListener(
                    "abort",
                    () => {
                        clearTimeout(timer);
                        resolve();
                    },
                    { once: true }
                );
            });

            if (abortSignal?.aborted) {
                const err = new Error("Aborted");
                err.name = "AbortError";
                throw err;
            }
            return { reply: "Chunk 1 Chunk 2", model: "gemini-2.5-flash" };
        },
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/ai`;

    try {
        // 1. Mid-stream Gemini error emits error SSE event and persists nothing
        mode = "error";
        const errRes = await fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                conversationId: seed._id,
                message: "Trigger error",
                clientMessageId: "err-1",
            }),
        });

        let errorEvt = null;
        await consumeSseStream(errRes.body, {
            onError: (e) => {
                errorEvt = e;
            },
        });
        assert.equal(errorEvt.code, "STREAM_ERROR");

        const afterError = await store.findByIdForUser(seed._id, "user-A");
        assert.equal(afterError.messages.length, 0);

        // 2. Client abort mid-stream does not persist incomplete output
        mode = "slow";
        const abortController = new AbortController();
        const abortPromise = fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                conversationId: seed._id,
                message: "Trigger client abort",
                clientMessageId: "abort-1",
            }),
            signal: abortController.signal,
        }).then(async (res) => {
            const reader = res.body.getReader();
            await reader.read(); // Read meta/first chunk
            abortController.abort();
            await reader.cancel().catch(() => {});
        });

        await assert.doesNotReject(() => abortPromise);
        // Allow server close handler to run
        await new Promise((r) => setTimeout(r, 50));

        const afterAbort = await store.findByIdForUser(seed._id, "user-A");
        assert.equal(afterAbort.messages.length, 0);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});
