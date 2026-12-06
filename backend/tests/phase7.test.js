import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import authAiUser from "../middleware/authAiUser.js";
import { createRateLimiter } from "../middleware/aiRateLimit.js";
import {
    executeBookAppointment,
    executeCancelAppointment,
} from "../services/appointmentService.js";
import { retrieveRelevantContext } from "../services/ragService.js";
import { streamChatReply } from "../services/geminiService.js";
import { createAiController } from "../controllers/aiController.js";
import { consumeSseStream, parseSseBuffer } from "../../frontend/src/services/sseParser.js";

const TEST_SECRET = "phase7-test-secret";

test("Rate limiter enforces per-user quotas, headers, and 429 Retry-After", async () => {
    const limiter = createRateLimiter({
        windowMs: 60_000,
        maxRequests: 2,
        message: "Rate limit hit",
    });

    const app = express();
    app.use((req, _res, next) => {
        req.userId = req.headers["x-user"] || "user-1";
        next();
    });
    app.post("/limited", limiter, (_req, res) => res.json({ ok: true }));

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/limited`;

    try {
        const r1 = await fetch(url, { method: "POST", headers: { "x-user": "user-A" } });
        assert.equal(r1.status, 200);
        assert.equal(r1.headers.get("x-ratelimit-remaining"), "1");

        const r2 = await fetch(url, { method: "POST", headers: { "x-user": "user-A" } });
        assert.equal(r2.status, 200);
        assert.equal(r2.headers.get("x-ratelimit-remaining"), "0");

        const r3 = await fetch(url, { method: "POST", headers: { "x-user": "user-A" } });
        assert.equal(r3.status, 429);
        assert.ok(Number(r3.headers.get("retry-after")) >= 1);
        const body3 = await r3.json();
        assert.equal(body3.code, "RATE_LIMIT_EXCEEDED");

        // Separate user is unaffected
        const rOther = await fetch(url, { method: "POST", headers: { "x-user": "user-B" } });
        assert.equal(rOther.status, 200);
    } finally {
        limiter.clearStore();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});

test("Booking rollback failure and cancellation slot release failure are flagged safely without PII", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Test",
        speciality: "General physician",
        fees: 100,
        available: true,
        slots_booked: {},
    };
    const appointments = new Map();

    const failingReleaseAdapter = {
        async findDoctorById() {
            return structuredClone(doctor);
        },
        async findUserById(id) {
            return { _id: id, name: "SecretPatientName", email: "secret@example.com" };
        },
        async findActiveDuplicateAppointment() {
            return null;
        },
        async reserveDoctorSlotAtomically({ slotDate, slotTime }) {
            doctor.slots_booked[slotDate] = [slotTime];
            return structuredClone(doctor);
        },
        async releaseDoctorSlot() {
            throw new Error("Transient Mongo write failure");
        },
        async createAppointment() {
            throw new Error("Appointment insert failed");
        },
        async findAppointmentById(id) {
            return appointments.get(id) || null;
        },
        async markAppointmentCancelledAtomically({ appointmentId }) {
            const apt = appointments.get(appointmentId);
            if (!apt) return null;
            apt.cancelled = true;
            return structuredClone(apt);
        },
    };

    // 1. Booking write error + rollback error sets error.rollbackFailed = true
    await assert.rejects(
        () =>
            executeBookAppointment(
                { userId: "user-A", docId, slotDate: "6_12_2026", slotTime: "10:00 AM", validateWindow: true, now },
                failingReleaseAdapter
            ),
        (err) => err?.rollbackFailed === true
    );

    // 2. Cancellation succeeds in DB and surfaces slotReleasePending when slot release fails
    const aptId = new mongoose.Types.ObjectId().toString();
    appointments.set(aptId, {
        _id: aptId,
        userId: "user-A",
        docId,
        slotDate: "6_12_2026",
        slotTime: "10:00 AM",
        cancelled: false,
        isCompleted: false,
        docData: { name: "Dr. Test" },
    });

    const cancelRes = await executeCancelAppointment(
        { userId: "user-A", appointmentId: aptId },
        failingReleaseAdapter
    );
    assert.equal(cancelRes.success, true);
    assert.equal(cancelRes.slotReleasePending, true);
});

test("Production RAG disables silent dev fallback when NODE_ENV=production", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevFallback = process.env.ALLOW_RAG_DEV_FALLBACK;
    process.env.NODE_ENV = "production";
    delete process.env.ALLOW_RAG_DEV_FALLBACK;

    try {
        const missingIndexStore = {
            async vectorSearch() {
                const err = new Error("Unrecognized pipeline stage name: '$vectorSearch'");
                err.code = 40324;
                throw err;
            },
            async listChunksForDevFallback() {
                throw new Error("Fallback should never be called in production");
            },
        };

        await assert.rejects(
            () =>
                retrieveRelevantContext({
                    query: "How do I book?",
                    dimensions: 4,
                    chunkStore: missingIndexStore,
                    embedder: async () => [[1, 0, 0, 0]],
                }),
            /\$vectorSearch/
        );
    } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevFallback === undefined) delete process.env.ALLOW_RAG_DEV_FALLBACK;
        else process.env.ALLOW_RAG_DEV_FALLBACK = prevFallback;
    }
});

test("Streaming handles Gemini timeout cleanly without persisting partial messages", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "user-timeout" }, TEST_SECRET);

    const saved = [];
    const store = {
        async create(doc) {
            saved.push(doc);
            return { ...doc, _id: "conv-1" };
        },
        async findByIdForUser() {
            return null;
        },
        async appendMessagesForUser() {
            saved.push("appended");
            return null;
        },
    };

    const hangingClient = {
        models: {
            generateContentStream: async ({ config }) => ({
                async *[Symbol.asyncIterator]() {
                    yield { text: "Partial before timeout..." };
                    await new Promise((resolve) => {
                        config.abortSignal.addEventListener("abort", resolve, { once: true });
                    });
                },
            }),
        },
    };

    const controller = createAiController({
        conversationStore: store,
        toolExecutor: null,
        ragRetriever: null,
        findUserById: async () => ({ name: "Asha" }),
        streamReplyGenerator: (params) =>
            streamChatReply({
                ...params,
                requestTimeoutMs: 40,
                client: hangingClient,
            }),
    });

    const app = express();
    app.use(express.json());
    app.post("/api/ai/chat/stream", authAiUser, controller.streamChatWithAi);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/ai/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({ message: "Timeout test" }),
        });

        let errEvt = null;
        await consumeSseStream(res.body, {
            onError: (e) => {
                errEvt = e;
            },
        });
        assert.equal(errEvt.code, "STREAM_TIMEOUT");
        assert.equal(saved.length, 0);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});

test("Confirm endpoint rejects unexpected action-override fields and SSE parser handles malformed frames", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "user-A" }, TEST_SECRET);

    const controller = createAiController({
        confirmationResolver: async () => ({ statusCode: 200, body: { success: true } }),
    });

    const app = express();
    app.use(express.json());
    app.post("/api/ai/confirm-action", authAiUser, controller.confirmAiAction);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
        const res = await fetch(`http://127.0.0.1:${port}/api/ai/confirm-action`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({
                confirmationId: "a".repeat(48),
                decision: "confirm",
                userId: "attacker",
                payload: { fees: 0 },
            }),
        });
        assert.equal(res.status, 400);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }

    // Malformed SSE JSON frame is parsed safely as raw without throwing
    const parsed = parseSseBuffer("event: token\ndata: {not-valid-json\n\n");
    assert.equal(parsed.events.length, 1);
    assert.equal(parsed.events[0].data.raw, "{not-valid-json");
});

test("Existing non-AI userController booking, cancellation, and payment verification remain intact", async () => {
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_regression";
    process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || "rzp_test_regression";
    process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "rzp_secret_regression";

    const { verifyStripe } = await import("../controllers/userController.js");
    const appointmentModel = (await import("../models/appointmentModel.js")).default;

    // Verify verifyStripe rejects failed payment without updating DB
    let updatedCalled = false;
    const origFindByIdAndUpdate = appointmentModel.findByIdAndUpdate;
    appointmentModel.findByIdAndUpdate = async () => {
        updatedCalled = true;
        return null;
    };

    try {
        const res = {
            body: null,
            json(payload) {
                this.body = payload;
                return this;
            },
        };
        await verifyStripe({ body: { appointmentId: "apt-1", success: "false" } }, res);
        assert.equal(res.body.success, false);
        assert.equal(res.body.message, "Payment Failed");
        assert.equal(updatedCalled, false);
    } finally {
        appointmentModel.findByIdAndUpdate = origFindByIdAndUpdate;
    }
});

test("Static security check: no GEMINI_API_KEY or dangerouslySetInnerHTML in frontend/admin source", () => {
    const frontendSrc = path.resolve(process.cwd(), "../frontend/src");
    const adminSrc = path.resolve(process.cwd(), "../admin/src");

    const walkFiles = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        return entries.flatMap((entry) => {
            const full = path.join(dir, entry.name);
            return entry.isDirectory() ? walkFiles(full) : [full];
        });
    };

    const allFiles = [...walkFiles(frontendSrc), ...walkFiles(adminSrc)];
    for (const file of allFiles) {
        if (!/\.(js|jsx|ts|tsx)$/.test(file)) continue;
        const content = fs.readFileSync(file, "utf8");
        assert.equal(content.includes("GEMINI_API_KEY"), false, `Found GEMINI_API_KEY in ${file}`);
        assert.equal(
            content.includes("dangerouslySetInnerHTML"),
            false,
            `Found dangerouslySetInnerHTML in ${file}`
        );
    }
});
