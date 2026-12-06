import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import authAiUser from "../middleware/authAiUser.js";
import pendingActionModel from "../models/pendingActionModel.js";
import {
    executeBookAppointment,
    executeCancelAppointment,
} from "../services/appointmentService.js";
import {
    createPendingConfirmation,
    resolvePendingConfirmation,
} from "../services/confirmationService.js";
import { createAgentToolExecutor, TOOL_NAMES } from "../services/agentTools.js";
import { streamChatReply } from "../services/geminiService.js";
import { createAiController } from "../controllers/aiController.js";
import { consumeSseStream } from "../../frontend/src/services/sseParser.js";

const TEST_SECRET = "phase6-test-secret";

const createMemoryPendingStore = () => {
    const items = new Map();
    return {
        items,
        async create(doc) {
            const stored = { ...structuredClone(doc), _id: new mongoose.Types.ObjectId().toString() };
            items.set(stored.confirmationId, stored);
            return structuredClone(stored);
        },
        async findByIdForUser(confirmationId, userId) {
            const found = items.get(confirmationId);
            return found && found.userId === userId ? structuredClone(found) : null;
        },
        async markExpired(confirmationId, userId, now) {
            const found = items.get(confirmationId);
            if (!found || found.userId !== userId || found.status !== "pending") return null;
            found.status = "expired";
            found.resolvedAt = now;
            return structuredClone(found);
        },
        async claimForCancel(confirmationId, userId, now) {
            const found = items.get(confirmationId);
            if (
                !found ||
                found.userId !== userId ||
                found.status !== "pending" ||
                new Date(found.expiresAt) <= now
            ) {
                return null;
            }
            found.status = "cancelled";
            found.resolvedAt = now;
            return structuredClone(found);
        },
        async claimForExecution(confirmationId, userId, now) {
            const found = items.get(confirmationId);
            if (
                !found ||
                found.userId !== userId ||
                found.status !== "pending" ||
                new Date(found.expiresAt) <= now
            ) {
                return null;
            }
            found.status = "processing";
            return structuredClone(found);
        },
        async finalizeExecution(
            confirmationId,
            userId,
            { status, resultMessage, createdAppointmentId = null, resolvedAt }
        ) {
            const found = items.get(confirmationId);
            if (!found || found.userId !== userId) return null;
            found.status = status;
            found.resultMessage = resultMessage;
            found.createdAppointmentId = createdAppointmentId;
            found.resolvedAt = resolvedAt;
            return structuredClone(found);
        },
    };
};

const createMemoryBookingAdapter = ({ doctor, users }) => {
    const appointments = new Map();
    let failOnSave = false;

    return {
        doctor,
        appointments,
        setFailOnSave(val) {
            failOnSave = val;
        },
        async findDoctorById(id) {
            return String(doctor._id) === String(id) ? structuredClone(doctor) : null;
        },
        async findUserById(id) {
            return users[id] ? structuredClone(users[id]) : null;
        },
        async findActiveDuplicateAppointment({ userId, docId, slotDate, slotTimeVariants }) {
            for (const apt of appointments.values()) {
                if (
                    apt.userId === userId &&
                    apt.docId === docId &&
                    apt.slotDate === slotDate &&
                    slotTimeVariants.includes(apt.slotTime) &&
                    !apt.cancelled
                ) {
                    return structuredClone(apt);
                }
            }
            return null;
        },
        async reserveDoctorSlotAtomically({ docId, slotDate, slotTime, slotTimeVariants }) {
            if (String(doctor._id) !== String(docId) || !doctor.available) return null;
            const current = doctor.slots_booked[slotDate] || [];
            if (current.some((t) => slotTimeVariants.includes(t))) {
                return null;
            }
            doctor.slots_booked[slotDate] = [...current, slotTime];
            return structuredClone(doctor);
        },
        async releaseDoctorSlot({ docId, slotDate, slotTimeVariants }) {
            if (String(doctor._id) !== String(docId)) return;
            const current = doctor.slots_booked[slotDate] || [];
            doctor.slots_booked[slotDate] = current.filter(
                (t) => !slotTimeVariants.includes(t)
            );
        },
        async createAppointment(data) {
            if (failOnSave) {
                throw new Error("Simulated Mongo write error");
            }
            const _id = new mongoose.Types.ObjectId().toString();
            const saved = { _id, cancelled: false, isCompleted: false, payment: false, ...data };
            appointments.set(_id, saved);
            return structuredClone(saved);
        },
        async findAppointmentById(id) {
            const apt = appointments.get(String(id));
            return apt ? structuredClone(apt) : null;
        },
        async markAppointmentCancelledAtomically({ appointmentId, userId }) {
            const apt = appointments.get(String(appointmentId));
            if (!apt || apt.userId !== userId || apt.cancelled || apt.isCompleted) {
                return null;
            }
            apt.cancelled = true;
            return structuredClone(apt);
        },
    };
};

test("pendingActionModel validates schema enums and required fields", () => {
    const valid = new pendingActionModel({
        confirmationId: "a".repeat(48),
        userId: "user-1",
        actionType: "booking",
        payload: { docId: "doc-1" },
        expiresAt: new Date(Date.now() + 60000),
    });
    assert.equal(valid.validateSync(), undefined);

    const invalidType = new pendingActionModel({
        confirmationId: "b".repeat(48),
        userId: "user-1",
        actionType: "delete_all",
        payload: {},
        expiresAt: new Date(),
    });
    assert.ok(invalidType.validateSync());
});

test("Booking preparation never writes to DB and rejects unavailable slots", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        degree: "MBBS",
        fees: 50,
        available: true,
        address: { line1: "17th Cross", line2: "London" },
        slots_booked: { "6_12_2026": ["10:00 AM"] },
    };

    const pendingStore = createMemoryPendingStore();
    let writeCount = 0;

    const executor = createAgentToolExecutor({
        nowProvider: () => now,
        findDoctorForBookingFn: async () => doctor,
        findDuplicateAppointmentFn: async () => null,
        createConfirmationFn: (params) =>
            createPendingConfirmation(params, { pendingStore, nowProvider: () => now }),
    });

    // Unavailable slot rejected with genuine availableSlots
    const badSlotRes = await executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        args: { doctorId: docId, date: "2026-12-06", slotTime: "10:00 AM" },
        userId: "user-A",
    });
    assert.equal(badSlotRes.ok, false);
    assert.ok(Array.isArray(badSlotRes.availableSlots));
    assert.equal(pendingStore.items.size, 0);

    // Valid slot creates pending confirmation only (no write to slots_booked)
    const okRes = await executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        args: { doctorId: docId, date: "2026-12-06", slotTime: "10:30 AM" },
        userId: "user-A",
        conversationId: "conv-1",
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.requiresConfirmation, true);
    assert.equal(okRes.pendingConfirmation.actionType, "booking");
    assert.equal(okRes.pendingConfirmation.status, "pending");
    assert.equal(writeCount, 0);
    assert.deepEqual(doctor.slots_booked["6_12_2026"], ["10:00 AM"]);
});

test("Booking confirmation, slot unavailability, concurrent booking, and rollback on DB error", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        fees: 50,
        available: true,
        address: { line1: "17th Cross", line2: "London" },
        slots_booked: {},
    };
    const adapter = createMemoryBookingAdapter({
        doctor,
        users: {
            "user-A": { _id: "user-A", name: "Asha", email: "asha@test.com" },
            "user-B": { _id: "user-B", name: "Rohan", email: "rohan@test.com" },
        },
    });
    const pendingStore = createMemoryPendingStore();

    // 1. Two patients attempt to book the exact same slot concurrently -> only 1 succeeds
    const [raceA, raceB] = await Promise.all([
        executeBookAppointment(
            { userId: "user-A", docId, slotDate: "6_12_2026", slotTime: "10:00 AM", validateWindow: true, now },
            adapter
        ),
        executeBookAppointment(
            { userId: "user-B", docId, slotDate: "6_12_2026", slotTime: "10:00 AM", validateWindow: true, now },
            adapter
        ),
    ]);
    const successes = [raceA, raceB].filter((r) => r.success);
    const failures = [raceA, raceB].filter((r) => !r.success);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].message, "Slot Not Available");
    assert.equal(doctor.slots_booked["6_12_2026"].length, 1);

    // 2. Duplicate booking by same patient for same slot is rejected
    const winnerId = raceA.success ? "user-A" : "user-B";
    const dupRes = await executeBookAppointment(
        { userId: winnerId, docId, slotDate: "6_12_2026", slotTime: "10:00 AM", validateWindow: true, now },
        adapter
    );
    assert.equal(dupRes.success, false);

    // 3. Slot becomes unavailable before confirmation -> 409 SLOT_UNAVAILABLE
    const staleConf = await createPendingConfirmation(
        {
            userId: "user-A",
            actionType: "booking",
            payload: { docId, slotDate: "6_12_2026", slotTime: "10:00 AM" },
        },
        { pendingStore, nowProvider: () => now }
    );
    const staleResolve = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: staleConf.confirmationId, decision: "confirm" },
        {
            pendingStore,
            bookAppointmentFn: (params) => executeBookAppointment(params, adapter),
            nowProvider: () => now,
        }
    );
    assert.equal(staleResolve.statusCode, 409);
    assert.equal(staleResolve.body.code, "SLOT_UNAVAILABLE");

    // 4. Failed appointment write rolls back reserved slot cleanly
    adapter.setFailOnSave(true);
    await assert.rejects(() =>
        executeBookAppointment(
            { userId: "user-A", docId, slotDate: "6_12_2026", slotTime: "11:00 AM", validateWindow: true, now },
            adapter
        )
    );
    assert.ok(!doctor.slots_booked["6_12_2026"].includes("11:00 AM"));
});

test("Confirmation security: missing decision, invalid ID, expiry, cross-user, and replay protection", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Meera",
        speciality: "Dermatologist",
        fees: 600,
        available: true,
        slots_booked: {},
    };
    const adapter = createMemoryBookingAdapter({
        doctor,
        users: {
            "user-A": { _id: "user-A", name: "Asha" },
            "user-B": { _id: "user-B", name: "Rohan" },
        },
    });
    const pendingStore = createMemoryPendingStore();

    const conf = await createPendingConfirmation(
        {
            userId: "user-A",
            actionType: "booking",
            payload: { docId, slotDate: "6_12_2026", slotTime: "02:00 PM" },
        },
        { pendingStore, nowProvider: () => now }
    );

    // Missing / invalid decision & invalid ID
    const missingDecision = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: conf.confirmationId },
        { pendingStore, nowProvider: () => now }
    );
    assert.equal(missingDecision.statusCode, 400);

    const badId = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: "bad", decision: "confirm" },
        { pendingStore, nowProvider: () => now }
    );
    assert.equal(badId.statusCode, 400);

    // Cross-user attempt -> 404
    const crossUser = await resolvePendingConfirmation(
        { userId: "user-B", confirmationId: conf.confirmationId, decision: "confirm" },
        { pendingStore, nowProvider: () => now }
    );
    assert.equal(crossUser.statusCode, 404);

    // Concurrent/replayed confirmation -> only first succeeds, second gets 409
    const [firstExec, replayExec] = await Promise.all([
        resolvePendingConfirmation(
            { userId: "user-A", confirmationId: conf.confirmationId, decision: "confirm" },
            {
                pendingStore,
                bookAppointmentFn: (p) => executeBookAppointment(p, adapter),
                nowProvider: () => now,
            }
        ),
        resolvePendingConfirmation(
            { userId: "user-A", confirmationId: conf.confirmationId, decision: "confirm" },
            {
                pendingStore,
                bookAppointmentFn: (p) => executeBookAppointment(p, adapter),
                nowProvider: () => now,
            }
        ),
    ]);
    const codes = [firstExec.statusCode, replayExec.statusCode].sort();
    assert.deepEqual(codes, [200, 409]);

    // Expired confirmation -> 410
    const expiredConf = await createPendingConfirmation(
        {
            userId: "user-A",
            actionType: "booking",
            payload: { docId, slotDate: "6_12_2026", slotTime: "03:00 PM" },
            ttlMs: 1000,
        },
        { pendingStore, nowProvider: () => now }
    );
    const expiredRes = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: expiredConf.confirmationId, decision: "confirm" },
        { pendingStore, nowProvider: () => new Date(now.getTime() + 5000) }
    );
    assert.equal(expiredRes.statusCode, 410);
    assert.equal(expiredRes.body.code, "CONFIRMATION_EXPIRED");
});

test("Cancellation preparation, ownership validation, abort decision, and confirmed cancellation", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Patel",
        speciality: "Neurologist",
        fees: 800,
        available: true,
        slots_booked: {},
    };
    const adapter = createMemoryBookingAdapter({
        doctor,
        users: {
            "user-A": { _id: "user-A", name: "Asha" },
            "user-B": { _id: "user-B", name: "Rohan" },
        },
    });
    const pendingStore = createMemoryPendingStore();

    const booked = await executeBookAppointment(
        { userId: "user-A", docId, slotDate: "6_12_2026", slotTime: "04:00 PM", validateWindow: true, now },
        adapter
    );
    const aptId = booked.appointment.appointmentId;

    const executor = createAgentToolExecutor({
        findAppointmentByIdFn: (id) => adapter.findAppointmentById(id),
        createConfirmationFn: (params) =>
            createPendingConfirmation(params, { pendingStore, nowProvider: () => now }),
    });

    // User B cannot prepare cancellation of User A's appointment
    const unauthPrep = await executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION,
        args: { appointmentId: aptId },
        userId: "user-B",
    });
    assert.equal(unauthPrep.ok, false);

    // User A prepares cancellation -> appointment remains active until confirmed
    const prepOk = await executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION,
        args: { appointmentId: aptId },
        userId: "user-A",
    });
    assert.equal(prepOk.ok, true);
    assert.equal((await adapter.findAppointmentById(aptId)).cancelled, false);

    // Choosing "cancel" aborts cancellation and keeps appointment active
    const keepRes = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: prepOk.pendingConfirmation.confirmationId, decision: "cancel" },
        {
            pendingStore,
            cancelAppointmentFn: (p) => executeCancelAppointment(p, adapter),
            nowProvider: () => now,
        }
    );
    assert.equal(keepRes.statusCode, 200);
    assert.equal((await adapter.findAppointmentById(aptId)).cancelled, false);

    // Prepare again and explicitly confirm -> cancels appointment and frees slot
    const prepOk2 = await executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION,
        args: { appointmentId: aptId },
        userId: "user-A",
    });
    const confirmCancel = await resolvePendingConfirmation(
        { userId: "user-A", confirmationId: prepOk2.pendingConfirmation.confirmationId, decision: "confirm" },
        {
            pendingStore,
            cancelAppointmentFn: (p) => executeCancelAppointment(p, adapter),
            nowProvider: () => now,
        }
    );
    assert.equal(confirmCancel.statusCode, 200);
    assert.equal((await adapter.findAppointmentById(aptId)).cancelled, true);
    assert.deepEqual(doctor.slots_booked["6_12_2026"], []);
});

test("Streaming confirmation_required event and POST /api/ai/confirm-action HTTP flow", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const tokenA = jwt.sign({ id: "user-A" }, TEST_SECRET);
    const tokenB = jwt.sign({ id: "user-B" }, TEST_SECRET);

    const docId = new mongoose.Types.ObjectId().toString();
    const now = new Date(2026, 11, 5, 11, 0, 0, 0);
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        fees: 50,
        available: true,
        address: { line1: "17th Cross", line2: "London" },
        slots_booked: {},
    };
    const adapter = createMemoryBookingAdapter({
        doctor,
        users: { "user-A": { _id: "user-A", name: "Asha" } },
    });
    const pendingStore = createMemoryPendingStore();

    const records = new Map();
    const conversationStore = {
        async create({ userId, title, messages }) {
            const _id = new mongoose.Types.ObjectId().toString();
            const doc = { _id, userId, title, messages };
            records.set(_id, doc);
            return structuredClone(doc);
        },
        async findByIdForUser(id, userId) {
            const d = records.get(id);
            return d && d.userId === userId ? structuredClone(d) : null;
        },
        async appendMessagesForUser(id, userId, newMessages, nextTitle) {
            const d = records.get(id);
            if (!d || d.userId !== userId) return null;
            d.messages.push(...newMessages);
            if (nextTitle) d.title = nextTitle;
            return structuredClone(d);
        },
        async updatePendingConfirmationStatus({ userId, confirmationId, status, resultMessage }) {
            for (const doc of records.values()) {
                if (doc.userId !== userId) continue;
                for (const m of doc.messages) {
                    if (m.pendingConfirmation?.confirmationId === confirmationId) {
                        m.pendingConfirmation.status = status;
                        m.pendingConfirmation.resultMessage = resultMessage;
                    }
                }
            }
        },
    };

    const toolExecutor = createAgentToolExecutor({
        nowProvider: () => now,
        findDoctorForBookingFn: async () => doctor,
        findDuplicateAppointmentFn: async () => null,
        createConfirmationFn: (params) =>
            createPendingConfirmation(params, { pendingStore, nowProvider: () => now }),
    });

    let streamTurn = 0;
    const mockGeminiStreamClient = {
        models: {
            generateContentStream: async () => {
                streamTurn += 1;
                if (streamTurn === 1) {
                    return {
                        async *[Symbol.asyncIterator]() {
                            yield {
                                functionCalls: [
                                    {
                                        id: "fc-book",
                                        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
                                        args: { doctorId: docId, date: "2026-12-06", slotTime: "10:00 AM" },
                                    },
                                ],
                            };
                        },
                    };
                }
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { text: "Please confirm your booking below." };
                    },
                };
            },
        },
    };

    const controller = createAiController({
        conversationStore,
        toolExecutor,
        ragRetriever: null,
        findUserById: async () => ({ name: "Asha" }),
        streamReplyGenerator: (params) =>
            streamChatReply({ ...params, client: mockGeminiStreamClient }),
        confirmationResolver: ({ userId, confirmationId, decision }) =>
            resolvePendingConfirmation(
                { userId, confirmationId, decision },
                {
                    pendingStore,
                    bookAppointmentFn: (p) => executeBookAppointment(p, adapter),
                    cancelAppointmentFn: (p) => executeCancelAppointment(p, adapter),
                    nowProvider: () => now,
                }
            ),
    });

    const app = express();
    app.use(express.json());
    app.post("/api/ai/chat/stream", authAiUser, controller.streamChatWithAi);
    app.post("/api/ai/confirm-action", authAiUser, controller.confirmAiAction);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/ai`;

    try {
        // 1. Streaming prepares confirmation card WITHOUT writing appointment yet
        const streamRes = await fetch(`${base}/chat/stream`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenA },
            body: JSON.stringify({ message: "Book Dr. Richard James tomorrow 10:00 AM" }),
        });

        let confirmationEvt = null;
        let doneEvt = null;
        await consumeSseStream(streamRes.body, {
            onConfirmationRequired: (c) => {
                confirmationEvt = c;
            },
            onDone: (d) => {
                doneEvt = d;
            },
        });

        assert.ok(confirmationEvt?.confirmationId);
        assert.equal(confirmationEvt.actionType, "booking");
        assert.equal(doneEvt.pendingConfirmation.confirmationId, confirmationEvt.confirmationId);
        assert.equal(adapter.appointments.size, 0);

        // 2. Cross-user confirmation attempt rejected with 404
        const unauthConfirm = await fetch(`${base}/confirm-action`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenB },
            body: JSON.stringify({
                confirmationId: confirmationEvt.confirmationId,
                decision: "confirm",
            }),
        });
        assert.equal(unauthConfirm.status, 404);
        assert.equal(adapter.appointments.size, 0);

        // 3. Explicit User A confirm executes booking and updates conversation card state
        const confirmRes = await fetch(`${base}/confirm-action`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token: tokenA },
            body: JSON.stringify({
                confirmationId: confirmationEvt.confirmationId,
                decision: "confirm",
            }),
        });
        assert.equal(confirmRes.status, 200);
        const confirmBody = await confirmRes.json();
        assert.equal(confirmBody.success, true);
        assert.equal(confirmBody.status, "confirmed");
        assert.equal(adapter.appointments.size, 1);

        const savedConv = await conversationStore.findByIdForUser(
            doneEvt.conversationId,
            "user-A"
        );
        assert.equal(
            savedConv.messages[1].pendingConfirmation.status,
            "confirmed"
        );
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});
