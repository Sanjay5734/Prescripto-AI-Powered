import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
    computeAvailableSlots,
    executeBookAppointment,
    parseBookingDate,
} from "../services/appointmentService.js";
import { createAgentToolExecutor, TOOL_NAMES } from "../services/agentTools.js";
import {
    createPendingConfirmation,
    resolvePendingConfirmation,
} from "../services/confirmationService.js";

const createTestHarness = (nowInit) => {
    let currentNow = nowInit;
    const docId = new mongoose.Types.ObjectId().toString();
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        degree: "MBBS",
        fees: 50,
        available: true,
        address: { line1: "17th Cross", line2: "London" },
        slots_booked: {},
    };

    const appointments = new Map();
    const pendingItems = new Map();

    const adapter = {
        async findDoctorById(id) {
            return String(id) === docId ? structuredClone(doctor) : null;
        },
        async findUserById(id) {
            return { _id: id, name: "Asha", email: "asha@test.com" };
        },
        async findActiveDuplicateAppointment({ userId, docId: dId, slotDate, slotTimeVariants }) {
            for (const apt of appointments.values()) {
                if (
                    apt.userId === userId &&
                    apt.docId === dId &&
                    apt.slotDate === slotDate &&
                    slotTimeVariants.includes(apt.slotTime) &&
                    !apt.cancelled
                ) {
                    return structuredClone(apt);
                }
            }
            return null;
        },
        async reserveDoctorSlotAtomically({ slotDate, slotTime, slotTimeVariants }) {
            const current = doctor.slots_booked[slotDate] || [];
            if (current.some((s) => slotTimeVariants.includes(s))) return null;
            doctor.slots_booked[slotDate] = [...current, slotTime];
            return structuredClone(doctor);
        },
        async releaseDoctorSlot({ slotDate, slotTimeVariants }) {
            const current = doctor.slots_booked[slotDate] || [];
            doctor.slots_booked[slotDate] = current.filter(
                (s) => !slotTimeVariants.includes(s)
            );
        },
        async createAppointment(data) {
            assert.ok(data.slotDate && data.slotDate !== "undefined", "slotDate must be defined");
            const _id = new mongoose.Types.ObjectId().toString();
            const saved = { _id, cancelled: false, isCompleted: false, payment: false, ...data };
            appointments.set(_id, saved);
            return structuredClone(saved);
        },
    };

    const pendingStore = {
        async create(doc) {
            const stored = { ...structuredClone(doc), _id: new mongoose.Types.ObjectId().toString() };
            pendingItems.set(stored.confirmationId, stored);
            return structuredClone(stored);
        },
        async findByIdForUser(confirmationId, userId) {
            const found = pendingItems.get(confirmationId);
            return found && found.userId === userId ? structuredClone(found) : null;
        },
        async markExpired(confirmationId, userId, now) {
            const found = pendingItems.get(confirmationId);
            if (!found || found.userId !== userId) return null;
            found.status = "expired";
            found.resolvedAt = now;
            return structuredClone(found);
        },
        async claimForExecution(confirmationId, userId, now) {
            const found = pendingItems.get(confirmationId);
            if (!found || found.userId !== userId || found.status !== "pending" || new Date(found.expiresAt) <= now) {
                return null;
            }
            found.status = "processing";
            return structuredClone(found);
        },
        async finalizeExecution(confirmationId, userId, { status, resultMessage, createdAppointmentId, resolvedAt }) {
            const found = pendingItems.get(confirmationId);
            if (!found || found.userId !== userId) return null;
            found.status = status;
            found.resultMessage = resultMessage;
            found.createdAppointmentId = createdAppointmentId;
            found.resolvedAt = resolvedAt;
            return structuredClone(found);
        },
    };

    const executor = createAgentToolExecutor({
        nowProvider: () => currentNow,
        findDoctorForBookingFn: async (id) => adapter.findDoctorById(id),
        findDuplicateAppointmentFn: (p) => adapter.findActiveDuplicateAppointment(p),
        createConfirmationFn: (params) =>
            createPendingConfirmation(params, { pendingStore, nowProvider: () => currentNow }),
        checkAvailabilityFn: async ({ doctorId, date, now }) => {
            if (String(doctorId) !== docId) return { error: "Doctor not found." };
            const avail = computeAvailableSlots(doctor, date, now);
            if (avail.error) return { error: avail.error };
            return {
                doctorId: docId,
                doctorName: doctor.name,
                speciality: doctor.speciality,
                degree: doctor.degree,
                fees: doctor.fees,
                address: doctor.address,
                available: avail.available,
                isoDate: avail.isoDate,
                slotDate: avail.slotDate,
                availableSlots: avail.slots,
            };
        },
    });

    return {
        docId,
        doctor,
        appointments,
        adapter,
        pendingStore,
        executor,
        setNow(nextNow) {
            currentNow = nextNow;
        },
    };
};

test("End-to-end AI date flow: checkDoctorAvailability -> prepareAppointmentBooking -> confirm -> appointment creation", async () => {
    const h = createTestHarness(new Date(2026, 11, 5, 11, 0, 0, 0));

    // 1. Check availability for valid date
    const availRes = await h.executor({
        name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
        args: { doctorId: h.docId, date: "2026-12-06" },
        userId: "patient-1",
    });
    assert.equal(availRes.ok, true);
    assert.equal(availRes.slotDate, "6_12_2026");
    assert.equal(availRes.isoDate, "2026-12-06");
    assert.ok(availRes.availableSlots.includes("10:30 AM"));

    // 2. Prepare booking for valid date & slot
    const prepRes = await h.executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        args: { doctorId: h.docId, date: "2026-12-06", slotTime: "10:30 AM" },
        userId: "patient-1",
    });
    assert.equal(prepRes.ok, true);
    assert.equal(prepRes.pendingConfirmation.payload.slotDate, "6_12_2026");
    assert.equal(prepRes.pendingConfirmation.payload.isoDate, "2026-12-06");

    // 3. Confirm booking -> reaches executeBookAppointment and persists valid slotDate
    const confirmRes = await resolvePendingConfirmation(
        {
            userId: "patient-1",
            confirmationId: prepRes.pendingConfirmation.confirmationId,
            decision: "confirm",
        },
        {
            pendingStore: h.pendingStore,
            bookAppointmentFn: (params) => executeBookAppointment(params, h.adapter),
            nowProvider: () => new Date(2026, 11, 5, 11, 1, 0, 0),
        }
    );

    assert.equal(confirmRes.statusCode, 200);
    assert.equal(confirmRes.body.success, true);
    assert.equal(confirmRes.body.appointment.slotDate, "6_12_2026");

    const saved = Array.from(h.appointments.values())[0];
    assert.equal(saved.slotDate, "6_12_2026");
    assert.equal(saved.slotTime, "10:30 AM");
});

test("Rejects missing, undefined, null, and invalid dates across all layers", async () => {
    const h = createTestHarness(new Date(2026, 11, 5, 11, 0, 0, 0));

    // Missing / undefined / literal "undefined" / invalid inputs
    for (const badDate of [undefined, null, "", "   ", "undefined", "null", "2026-02-30", "2026-12-06T00:00:00Z", "next friday"]) {
        const availRes = await h.executor({
            name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
            args: { doctorId: h.docId, date: badDate },
            userId: "patient-1",
        });
        assert.equal(availRes.ok, false, `Expected failure for date=${String(badDate)}`);

        const prepRes = await h.executor({
            name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
            args: { doctorId: h.docId, date: badDate, slotTime: "10:00 AM" },
            userId: "patient-1",
        });
        assert.equal(prepRes.ok, false, `Expected prepare failure for date=${String(badDate)}`);

        const directBook = await executeBookAppointment(
            { userId: "patient-1", docId: h.docId, slotDate: badDate, slotTime: "10:00 AM" },
            h.adapter
        );
        assert.equal(directBook.success, false);
    }

    // createPendingConfirmation rejects undefined/missing slotDate
    await assert.rejects(
        () =>
            createPendingConfirmation(
                {
                    userId: "patient-1",
                    actionType: "booking",
                    payload: { docId: h.docId, slotTime: "10:00 AM" },
                },
                { pendingStore: h.pendingStore }
            ),
        /Invalid booking confirmation date/
    );
});

test("Supports appointmentDate/slotDate parameter aliases cleanly while rejecting past dates", async () => {
    const h = createTestHarness(new Date(2026, 11, 5, 11, 0, 0, 0));

    const aliasRes = await h.executor({
        name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
        args: { doctorId: h.docId, appointmentDate: "6_12_2026" },
        userId: "patient-1",
    });
    assert.equal(aliasRes.ok, true);
    assert.equal(aliasRes.isoDate, "2026-12-06");

    const pastRes = await h.executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        args: { doctorId: h.docId, date: "2026-12-04", slotTime: "10:00 AM" },
        userId: "patient-1",
    });
    assert.equal(pastRes.ok, false);
    assert.match(pastRes.error, /past date/i);
});

test("Handles near-midnight and midnight-rollover boundary without slot leak or UTC date shift", async () => {
    // 11:55 PM local time on Dec 5, 2026 (within 10-min confirmation TTL across midnight)
    const lateNight = new Date(2026, 11, 5, 23, 55, 0, 0);
    const h = createTestHarness(lateNight);

    // Late night today returns [] cleanly (no midnight rollover slot)
    const lateToday = await h.executor({
        name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
        args: { doctorId: h.docId, date: "2026-12-05" },
        userId: "patient-1",
    });
    assert.equal(lateToday.ok, true);
    assert.deepEqual(lateToday.availableSlots, []);

    // Preparing booking for 10:00 AM tomorrow (Dec 6) at 23:30 Dec 5 succeeds
    const prepTomorrow = await h.executor({
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        args: { doctorId: h.docId, date: "2026-12-06", slotTime: "10:00 AM" },
        userId: "patient-1",
    });
    assert.equal(prepTomorrow.ok, true);
    assert.equal(prepTomorrow.pendingConfirmation.payload.slotDate, "6_12_2026");

    // Confirming at 00:02 AM Dec 6 (after midnight crossed) still succeeds for Dec 6
    const afterMidnight = new Date(2026, 11, 6, 0, 2, 0, 0);
    const confirmTomorrow = await resolvePendingConfirmation(
        {
            userId: "patient-1",
            confirmationId: prepTomorrow.pendingConfirmation.confirmationId,
            decision: "confirm",
        },
        {
            pendingStore: h.pendingStore,
            bookAppointmentFn: (params) => executeBookAppointment(params, h.adapter),
            nowProvider: () => afterMidnight,
        }
    );
    assert.equal(confirmTomorrow.statusCode, 200);
    assert.equal(confirmTomorrow.body.appointment.slotDate, "6_12_2026");

    // Confirming a Dec 5 pending confirmation after midnight (Dec 6) is rejected as past date
    const staleDec5 = await createPendingConfirmation(
        {
            userId: "patient-1",
            actionType: "booking",
            payload: { docId: h.docId, slotDate: "5_12_2026", isoDate: "2026-12-05", slotTime: "08:00 PM" },
        },
        { pendingStore: h.pendingStore, nowProvider: () => lateNight }
    );
    const confirmPast = await resolvePendingConfirmation(
        {
            userId: "patient-1",
            confirmationId: staleDec5.confirmationId,
            decision: "confirm",
        },
        {
            pendingStore: h.pendingStore,
            bookAppointmentFn: (params) => executeBookAppointment(params, h.adapter),
            nowProvider: () => afterMidnight,
        }
    );
    assert.equal(confirmPast.statusCode, 409);
    assert.match(confirmPast.body.message, /past date/i);

    // parseBookingDate uses local calendar arithmetic (no UTC -1 day shift)
    const parsed = parseBookingDate("2026-12-06");
    assert.equal(parsed.slotDate, "6_12_2026");
    assert.equal(parsed.dateObj.getDate(), 6);
});

test("Existing normal userController.bookAppointment flow preserves D_M_YYYY booking and rejects undefined slotDate", async () => {
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_date";
    process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || "rzp_test_date";
    process.env.RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || "rzp_secret_date";

    const { bookAppointment } = await import("../controllers/userController.js");
    const doctorModel = (await import("../models/doctorModel.js")).default;
    const userModel = (await import("../models/userModel.js")).default;
    const appointmentModel = (await import("../models/appointmentModel.js")).default;

    const docId = new mongoose.Types.ObjectId().toString();
    const origDocFindById = doctorModel.findById;
    const origDocFindOneAndUpdate = doctorModel.findOneAndUpdate;
    const origUserFindById = userModel.findById;
    const origAptFindOne = appointmentModel.findOne;
    const origAptSave = appointmentModel.prototype.save;

    let savedAptPayload = null;

    doctorModel.findById = () => ({
        select: () => ({
            lean: async () => ({
                _id: docId,
                name: "Dr. Normal",
                speciality: "General physician",
                fees: 50,
                available: true,
                slots_booked: {},
            }),
        }),
    });
    doctorModel.findOneAndUpdate = () => ({
        select: () => ({
            lean: async () => ({
                _id: docId,
                name: "Dr. Normal",
                speciality: "General physician",
                fees: 50,
                available: true,
            }),
        }),
    });
    userModel.findById = () => ({
        select: () => ({
            lean: async () => ({ _id: "user-1", name: "Asha" }),
        }),
    });
    appointmentModel.findOne = () => ({ lean: async () => null });
    appointmentModel.prototype.save = async function saveMock() {
        savedAptPayload = this.toObject();
        return this;
    };

    const makeRes = () => ({
        body: null,
        json(p) {
            this.body = p;
            return this;
        },
    });

    try {
        const badRes = makeRes();
        await bookAppointment(
            { body: { userId: "user-1", docId, slotDate: undefined, slotTime: "10:00 AM" } },
            badRes
        );
        assert.equal(badRes.body.success, false);

        const okRes = makeRes();
        await bookAppointment(
            { body: { userId: "user-1", docId, slotDate: "6_12_2026", slotTime: "10:00 AM" } },
            okRes
        );
        assert.equal(okRes.body.success, true);
        assert.equal(okRes.body.message, "Appointment Booked");
        assert.equal(savedAptPayload.slotDate, "6_12_2026");
        assert.equal(savedAptPayload.slotTime, "10:00 AM");
    } finally {
        doctorModel.findById = origDocFindById;
        doctorModel.findOneAndUpdate = origDocFindOneAndUpdate;
        userModel.findById = origUserFindById;
        appointmentModel.findOne = origAptFindOne;
        appointmentModel.prototype.save = origAptSave;
    }
});
