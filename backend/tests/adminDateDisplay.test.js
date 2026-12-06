import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
    calculatePatientAge,
    formatSlotDate,
} from "../../admin/src/utils/dateHelpers.js";
import { executeBookAppointment } from "../services/appointmentService.js";

test("formatSlotDate formats December, January, single-digit, double-digit, and ISO dates accurately", () => {
    // December dates (reported bug: 6_12_2026 -> 6 undefined 2026)
    assert.equal(formatSlotDate("6_12_2026"), "6 December 2026");
    assert.equal(formatSlotDate("7_12_2026"), "7 December 2026");
    assert.equal(formatSlotDate("31_12_2026"), "31 December 2026");

    // January dates (previously off by +1 -> Feb)
    assert.equal(formatSlotDate("1_1_2026"), "1 January 2026");
    assert.equal(formatSlotDate("05_01_2026"), "5 January 2026");
    assert.equal(formatSlotDate("20_01_2000"), "20 January 2000");

    // Existing DB dates & ISO fallback
    assert.equal(formatSlotDate("21_8_2026"), "21 August 2026");
    assert.equal(formatSlotDate("12_10_2026"), "12 October 2026");
    assert.equal(formatSlotDate("2026-12-06"), "6 December 2026");
});

test("formatSlotDate handles missing or invalid appointment dates without undefined or crashes", () => {
    for (const bad of [undefined, null, "", "   ", "6_13_2026", "30_2_2026", "not-a-date", "undefined"]) {
        const res = formatSlotDate(bad);
        assert.equal(res, "N/A", `Expected N/A for ${String(bad)}`);
        assert.equal(String(res).includes("undefined"), false);
    }
});

test("calculatePatientAge handles valid DOBs, birthday boundaries, 'Not Selected', and invalid DOBs without NaN", () => {
    const refDec = new Date(2026, 11, 6, 12, 0, 0); // 6 Dec 2026
    const refBeforeBday = new Date(2026, 7, 3, 12, 0, 0); // 3 Aug 2026

    assert.equal(calculatePatientAge("2006-08-04", refDec), 20);
    assert.equal(calculatePatientAge("2006-08-04", refBeforeBday), 19);
    assert.equal(calculatePatientAge("20_01_2000", refDec), 26);

    for (const badDob of ["Not Selected", undefined, null, "", "invalid-dob", "2030-01-01", "2026-02-30"]) {
        const age = calculatePatientAge(badDob, refDec);
        assert.equal(age, "N/A", `Expected N/A for DOB=${String(badDob)}`);
        assert.equal(Number.isNaN(age), false);
    }
});

test("Newly booked, existing, and cancelled appointments format cleanly for Admin Dashboard", async () => {
    const docId = new mongoose.Types.ObjectId().toString();
    const doctor = {
        _id: docId,
        name: "Dr. Richard James",
        speciality: "General physician",
        fees: 50,
        available: true,
        slots_booked: {},
    };
    const adapter = {
        async findDoctorById() {
            return structuredClone(doctor);
        },
        async findUserById() {
            return { _id: "u1", name: "Asha", dob: "Not Selected" };
        },
        async findActiveDuplicateAppointment() {
            return null;
        },
        async reserveDoctorSlotAtomically({ slotDate, slotTime }) {
            doctor.slots_booked[slotDate] = [slotTime];
            return structuredClone(doctor);
        },
        async releaseDoctorSlot() {},
        async createAppointment(data) {
            return { _id: "apt-new-1", cancelled: false, isCompleted: false, ...data };
        },
    };

    const booked = await executeBookAppointment(
        {
            userId: "u1",
            docId,
            slotDate: "6_12_2026",
            slotTime: "10:30 AM",
            validateWindow: true,
            now: new Date(2026, 11, 5, 11, 0, 0),
        },
        adapter
    );

    assert.equal(booked.success, true);
    assert.equal(formatSlotDate(booked.appointment.slotDate), "6 December 2026");

    // Cancelled appointment with 'Not Selected' DOB
    const cancelledRecord = {
        slotDate: "6_12_2026",
        cancelled: true,
        userData: { dob: "Not Selected" },
    };
    assert.equal(formatSlotDate(cancelledRecord.slotDate), "6 December 2026");
    assert.equal(calculatePatientAge(cancelledRecord.userData?.dob), "N/A");
});
