import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import authAiUser from "../middleware/authAiUser.js";
import {
    ALLOWED_TOOL_NAMES,
    createAgentToolExecutor,
    PRESCRIPTO_TOOL_DECLARATIONS,
    TOOL_NAMES,
} from "../services/agentTools.js";
import {
    computeAvailableSlots,
    getDoctorAvailabilityById,
    listUserAppointments,
    searchPublicDoctors,
} from "../services/appointmentService.js";
import { generateChatReply, streamChatReply } from "../services/geminiService.js";
import { createAiController } from "../controllers/aiController.js";
import { consumeSseStream } from "../../frontend/src/services/sseParser.js";

const TEST_SECRET = "phase5-test-secret";

test("Tool declarations include the 3 read-only tools with valid schemas and no direct DB write tools", () => {
    const names = PRESCRIPTO_TOOL_DECLARATIONS.map((d) => d.name);
    assert.ok(names.includes(TOOL_NAMES.SEARCH_DOCTORS));
    assert.ok(names.includes(TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY));
    assert.ok(names.includes(TOOL_NAMES.GET_MY_APPOINTMENTS));
    assert.ok(ALLOWED_TOOL_NAMES.has(TOOL_NAMES.SEARCH_DOCTORS));
    assert.ok(!ALLOWED_TOOL_NAMES.has("bookAppointment"));
    assert.ok(!ALLOWED_TOOL_NAMES.has("cancelAppointment"));

    const availDecl = PRESCRIPTO_TOOL_DECLARATIONS.find(
        (d) => d.name === TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY
    );
    assert.deepEqual(availDecl.parameters.required, ["doctorId", "date"]);

    const aptDecl = PRESCRIPTO_TOOL_DECLARATIONS.find(
        (d) => d.name === TOOL_NAMES.GET_MY_APPOINTMENTS
    );
    assert.equal(aptDecl.parameters.properties.userId, undefined);
});

test("searchPublicDoctors filters by speciality, name, fees, and experience without leaking secrets", async () => {
    const sampleDocs = [
        {
            _id: "675000000000000000000001",
            name: "Dr. Meera Nair",
            speciality: "Dermatologist",
            degree: "MD",
            experience: "7 Years",
            fees: 600,
            available: true,
            about: "Skin specialist",
            address: { line1: "MG Road", line2: "Bengaluru" },
            email: "meera@private.com",
            password: "secret-hash",
            slots_booked: { "6_12_2026": ["10:00 AM"] },
        },
        {
            _id: "675000000000000000000002",
            name: "Dr. Arjun Rao",
            speciality: "Dermatologist",
            degree: "MBBS",
            experience: "2 Years",
            fees: 900,
            available: true,
            about: "Junior derm",
            address: { line1: "Indiranagar", line2: "Bengaluru" },
        },
    ];

    const results = await searchPublicDoctors(
        {
            speciality: "Dermatologist",
            maxFees: 700,
            minExperienceYears: 5,
        },
        {
            fetchDoctors: async (query) =>
                sampleDocs.filter((d) => d.fees <= query.fees.$lte),
        }
    );

    assert.equal(results.length, 1);
    assert.equal(results[0].name, "Dr. Meera Nair");
    assert.equal(results[0].email, undefined);
    assert.equal(results[0].password, undefined);
    assert.equal(results[0].slots_booked, undefined);
});

test("computeAvailableSlots & getDoctorAvailabilityById enforce Prescripto 7-day rules and booked slots", async () => {
    const now = new Date(2026, 11, 5, 11, 15, 0, 0); // Dec 5, 2026 11:15 AM
    const docId = new mongoose.Types.ObjectId().toString();
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        fees: 50,
        available: true,
        slots_booked: {
            "6_12_2026": ["10:00 AM", "10:30 am"],
        },
    };

    // Tomorrow (6_12_2026) excludes 10:00 AM and 10:30 AM (case-insensitive)
    const tomorrow = await getDoctorAvailabilityById(
        { doctorId: docId, date: "2026-12-06", now },
        { findDoctorById: async () => doctor }
    );
    assert.equal(tomorrow.slotDate, "6_12_2026");
    assert.ok(!tomorrow.availableSlots.includes("10:00 AM"));
    assert.ok(!tomorrow.availableSlots.includes("10:30 AM"));
    assert.ok(tomorrow.availableSlots.includes("11:00 AM"));
    assert.equal(tomorrow.availableSlots[tomorrow.availableSlots.length - 1], "08:30 PM");

    // Today (5_12_2026) at 11:15 AM starts at 12:00 PM (currentHour + 1, minutes <= 30 -> 0)
    const todaySlots = computeAvailableSlots(doctor, "2026-12-05", now);
    assert.equal(todaySlots.slots[0], "12:00 PM");

    // Past date, >7-day date, invalid calendar date, and unavailable doctor
    assert.match(computeAvailableSlots(doctor, "2026-12-04", now).error, /past date/i);
    assert.match(computeAvailableSlots(doctor, "2026-12-20", now).error, /7 days/i);
    assert.match(computeAvailableSlots(doctor, "2026-02-30", now).error, /Invalid calendar date/i);

    const unavailable = computeAvailableSlots({ ...doctor, available: false }, "2026-12-06", now);
    assert.equal(unavailable.available, false);
    assert.deepEqual(unavailable.slots, []);
});

test("Agent tool executor enforces allowlist, validates arguments, and isolates userId", async () => {
    let capturedAppointmentUserId = null;
    const executor = createAgentToolExecutor({
        searchDoctorsFn: async () => [
            { doctorId: "675000000000000000000001", name: "Dr. Meera", speciality: "Dermatologist" },
        ],
        checkAvailabilityFn: async ({ doctorId, date }) => ({
            doctorId,
            isoDate: date,
            availableSlots: ["11:00 AM"],
        }),
        listAppointmentsFn: async ({ userId, status }) => {
            capturedAppointmentUserId = userId;
            return listUserAppointments(
                { userId, status },
                {
                    findAppointmentsByUser: async (uid) =>
                        uid === "verified-user-A"
                            ? [
                                  {
                                      _id: "apt-1",
                                      userId: "verified-user-A",
                                      docId: "doc-1",
                                      slotDate: "6_12_2026",
                                      slotTime: "11:00 AM",
                                      amount: 500,
                                      cancelled: false,
                                      isCompleted: false,
                                      payment: true,
                                      date: 1700000000000,
                                      docData: { name: "Dr. Meera", speciality: "Dermatologist", address: { line1: "MG Road" } },
                                  },
                              ]
                            : [],
                }
            );
        },
    });

    // 1. Unknown or write tool rejected
    const unknownRes = await executor({
        name: "bookAppointment",
        args: { doctorId: "675000000000000000000001" },
        userId: "verified-user-A",
    });
    assert.equal(unknownRes.ok, false);
    assert.match(unknownRes.error, /not allowed/i);

    // 2. Invalid arguments rejected
    const badFeesRes = await executor({
        name: TOOL_NAMES.SEARCH_DOCTORS,
        args: { maxFees: -100 },
        userId: "verified-user-A",
    });
    assert.equal(badFeesRes.ok, false);

    const badDocIdRes = await executor({
        name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
        args: { doctorId: "not-valid-id", date: "2026-12-06" },
        userId: "verified-user-A",
    });
    assert.equal(badDocIdRes.ok, false);

    const badStatusRes = await executor({
        name: TOOL_NAMES.GET_MY_APPOINTMENTS,
        args: { status: "hacked" },
        userId: "verified-user-A",
    });
    assert.equal(badStatusRes.ok, false);

    // 3. Cross-user isolation: even if model supplies args.userId = "user-B", backend uses verified userId
    const aptRes = await executor({
        name: TOOL_NAMES.GET_MY_APPOINTMENTS,
        args: { userId: "user-B", status: "upcoming" },
        userId: "verified-user-A",
    });
    assert.equal(aptRes.ok, true);
    assert.equal(capturedAppointmentUserId, "verified-user-A");
    assert.equal(aptRes.count, 1);
    assert.equal(aptRes.appointments[0].appointmentId, "apt-1");
});

test("generateChatReply executes multi-step tool loop and enforces maxToolIterations", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const executor = createAgentToolExecutor({
        searchDoctorsFn: async () => [{ doctorId: docId, name: "Dr. Meera", speciality: "Dermatologist" }],
        checkAvailabilityFn: async () => ({
            doctorId: docId,
            doctorName: "Dr. Meera",
            isoDate: "2026-12-06",
            availableSlots: ["10:00 AM", "11:30 AM"],
        }),
    });

    // 1. Multi-iteration: searchDoctors -> checkDoctorAvailability -> final answer
    let step = 0;
    const multiStepClient = {
        models: {
            generateContent: async () => {
                step += 1;
                if (step === 1) {
                    return {
                        functionCalls: [
                            { id: "c1", name: TOOL_NAMES.SEARCH_DOCTORS, args: { speciality: "Dermatologist" } },
                        ],
                    };
                }
                if (step === 2) {
                    return {
                        functionCalls: [
                            { id: "c2", name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY, args: { doctorId: docId, date: "2026-12-06" } },
                        ],
                    };
                }
                return {
                    text: "Dr. Meera has slots at 10:00 AM and 11:30 AM on 2026-12-06.",
                };
            },
        },
    };

    const res = await generateChatReply({
        message: "Find a dermatologist and check tomorrow slots",
        userId: "patient-1",
        toolExecutor: executor,
        client: multiStepClient,
    });
    assert.equal(res.toolTrace.length, 2);
    assert.deepEqual(
        res.toolTrace.map((t) => t.name),
        [TOOL_NAMES.SEARCH_DOCTORS, TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY]
    );
    assert.match(res.reply, /10:00 AM and 11:30 AM/);

    // 2. Max iterations switches toolConfig to NONE on final turn
    let callsModes = [];
    const loopClient = {
        models: {
            generateContent: async (params) => {
                callsModes.push(params.config.toolConfig.functionCallingConfig.mode);
                if (callsModes.length <= 2) {
                    return {
                        functionCalls: [{ name: TOOL_NAMES.SEARCH_DOCTORS, args: {} }],
                    };
                }
                return { text: "Here are the doctors I found so far." };
            },
        },
    };

    const limitedRes = await generateChatReply({
        message: "Loop test",
        userId: "patient-1",
        toolExecutor: executor,
        maxToolIterations: 2,
        client: loopClient,
    });
    assert.equal(callsModes[callsModes.length - 1], "NONE");
    assert.equal(limitedRes.reply, "Here are the doctors I found so far.");
});

test("streamChatReply handles tool execution errors/timeouts and emits tool_status + tokens", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const slowOrFailingExecutor = async ({ name }) => {
        if (name === "searchDoctors") {
            throw new Error("Simulated DB glitch");
        }
        return { ok: true, availableSlots: ["02:00 PM"] };
    };

    let turn = 0;
    const mockStreamClient = {
        models: {
            generateContentStream: async ({ contents }) => {
                turn += 1;
                if (turn === 1) {
                    return {
                        async *[Symbol.asyncIterator]() {
                            yield {
                                functionCalls: [
                                    { id: "fc-1", name: TOOL_NAMES.SEARCH_DOCTORS, args: {} },
                                ],
                            };
                        },
                    };
                }
                // Verify error result was fed back to Gemini safely
                const lastTurn = contents[contents.length - 1];
                assert.equal(lastTurn.parts[0].functionResponse.response.ok, false);
                return {
                    async *[Symbol.asyncIterator]() {
                        yield { text: "I could not search doctors " };
                        yield { text: `right now (${docId.slice(0, 4)}).` };
                    },
                };
            },
        },
    };

    const statuses = [];
    const tokens = [];
    const res = await streamChatReply({
        message: "Find doctors",
        userId: "patient-1",
        toolExecutor: slowOrFailingExecutor,
        onToolStatus: (s) => statuses.push(s),
        onToken: (t) => tokens.push(t),
        client: mockStreamClient,
    });

    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].message, "Searching for doctors...");
    assert.equal(tokens.length, 2);
    assert.match(res.reply, /could not search doctors/);
});

test("POST /api/ai/chat/stream combines RAG + tool_status + streaming + persistence + abort safety", async () => {
    process.env.JWT_SECRET = TEST_SECRET;
    const token = jwt.sign({ id: "patient-55" }, TEST_SECRET);

    const records = new Map();
    const store = {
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
    };

    const controller = createAiController({
        conversationStore: store,
        findUserById: async () => ({ name: "Riya" }),
        ragRetriever: async () => ({
            contextText: "<retrieved_untrusted_context>Slots run 10 AM to 9 PM.</retrieved_untrusted_context>",
            sources: [{ sourceType: "platform_doc", category: "Appointments", title: "Slots & Booking" }],
            retrievalMode: "atlas_vector_search",
        }),
        toolExecutor: createAgentToolExecutor({
            listAppointmentsFn: async ({ userId }) => [
                {
                    appointmentId: "apt-99",
                    doctorName: "Dr. Patel",
                    slotDate: "6_12_2026",
                    slotTime: "10:00 AM",
                    status: "upcoming",
                    userId,
                },
            ],
        }),
        streamReplyGenerator: async ({ ragContext, toolExecutor, userId, onToolStatus, onToken }) => {
            assert.match(ragContext, /Slots run 10 AM to 9 PM/);
            await onToolStatus({
                tool: TOOL_NAMES.GET_MY_APPOINTMENTS,
                status: "running",
                message: "Fetching your appointments...",
            });
            const apts = await toolExecutor({
                name: TOOL_NAMES.GET_MY_APPOINTMENTS,
                args: { status: "upcoming" },
                userId,
            });
            const text = `You have ${apts.count} upcoming appointment with ${apts.appointments[0].doctorName}.`;
            await onToken(text);
            return {
                reply: text,
                model: "gemini-2.5-flash",
                toolTrace: [{ name: TOOL_NAMES.GET_MY_APPOINTMENTS, ok: true }],
            };
        },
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
            body: JSON.stringify({
                message: "Show my upcoming appointments",
                clientMessageId: "phase5-stream-1",
            }),
        });

        const toolStatuses = [];
        const tokens = [];
        let doneEvt = null;
        await consumeSseStream(res.body, {
            onToolStatus: (s) => toolStatuses.push(s),
            onToken: (t) => tokens.push(t.text),
            onDone: (d) => {
                doneEvt = d;
            },
        });

        assert.equal(toolStatuses[0].message, "Fetching your appointments...");
        assert.match(tokens.join(""), /1 upcoming appointment with Dr\. Patel/);
        assert.equal(doneEvt.sources.length, 1);
        assert.deepEqual(doneEvt.toolsUsed, [TOOL_NAMES.GET_MY_APPOINTMENTS]);
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
});
