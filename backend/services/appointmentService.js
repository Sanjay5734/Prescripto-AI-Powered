import mongoose from "mongoose";
import doctorModel from "../models/doctorModel.js";
import appointmentModel from "../models/appointmentModel.js";
import userModel from "../models/userModel.js";

export const BOOKING_WINDOW_DAYS = 7;

const pad2 = (n) => String(n).padStart(2, "0");

/**
 * Normalizes slot time strings (e.g., "10:00 am" / "10:00 AM") for reliable comparison.
 */
export const normalizeSlotTime = (timeStr) =>
    String(timeStr || "")
        .replace(/\s+/g, " ")
        .trim()
        .toUpperCase();

/**
 * Builds common case variants for matching an existing slot in MongoDB arrays.
 */
export const getSlotMatchVariants = (slotTime) => {
    const clean = String(slotTime || "").replace(/\s+/g, " ").trim();
    if (!clean) return [];
    const upper = clean.toUpperCase();
    const lower = clean.toLowerCase();
    return Array.from(new Set([clean, upper, lower]));
};

/**
 * Formats a Date into Prescripto's existing `D_M_YYYY` key format (e.g., "5_12_2026").
 */
export const formatSlotDateKey = (dateObj) =>
    `${dateObj.getDate()}_${dateObj.getMonth() + 1}_${dateObj.getFullYear()}`;

/**
 * Formats a Date into `YYYY-MM-DD` for unambiguous display and tool responses.
 */
export const formatIsoDate = (dateObj) =>
    `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;

/**
 * Parses `YYYY-MM-DD` or `D_M_YYYY` strictly into a local Date at 00:00:00.
 * Rejects impossible calendar dates such as 2026-02-30.
 */
export const parseBookingDate = (rawDate) => {
    if (typeof rawDate !== "string" || !rawDate.trim()) {
        return { error: "Date is required (use YYYY-MM-DD format)." };
    }

    const input = rawDate.trim();
    if (/^(undefined|null|nan|invalid date)$/i.test(input)) {
        return { error: "A valid appointment date (YYYY-MM-DD) is required." };
    }

    let year;
    let month;
    let day;

    const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(input);
    const underscoreMatch = /^(\d{1,2})_(\d{1,2})_(\d{4})$/.exec(input);

    if (isoMatch) {
        year = Number(isoMatch[1]);
        month = Number(isoMatch[2]);
        day = Number(isoMatch[3]);
    } else if (underscoreMatch) {
        day = Number(underscoreMatch[1]);
        month = Number(underscoreMatch[2]);
        year = Number(underscoreMatch[3]);
    } else {
        return { error: "Invalid date format. Use YYYY-MM-DD (e.g., 2026-12-06)." };
    }

    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return { error: "Invalid calendar date." };
    }

    const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
    if (
        parsed.getFullYear() !== year ||
        parsed.getMonth() !== month - 1 ||
        parsed.getDate() !== day
    ) {
        return { error: "Invalid calendar date." };
    }

    return {
        dateObj: parsed,
        slotDate: formatSlotDateKey(parsed),
        isoDate: formatIsoDate(parsed),
    };
};

/**
 * Generates available 30-minute slots matching Prescripto's Appointment.jsx rules:
 * - Rolling 7-day window starting today
 * - Hours 10:00 AM to 8:30 PM (before 21:00)
 * - Today starts at max(10:00, currentHour + 1) with :00 or :30
 * - Excludes any slot present in `doctor.slots_booked[slotDate]`
 */
export const computeAvailableSlots = (doctor, dateInput, now = new Date()) => {
    if (!doctor) {
        return { error: "Doctor not found." };
    }

    const parsed = parseBookingDate(dateInput);
    if (parsed.error) {
        return { error: parsed.error };
    }

    const todayStart = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        0,
        0,
        0,
        0
    );
    const maxDay = new Date(todayStart);
    maxDay.setDate(todayStart.getDate() + (BOOKING_WINDOW_DAYS - 1));

    if (parsed.dateObj < todayStart) {
        return { error: "Cannot check availability for a past date." };
    }
    if (parsed.dateObj > maxDay) {
        return {
            error: `Availability is only open for the next ${BOOKING_WINDOW_DAYS} days (through ${formatIsoDate(maxDay)}).`,
        };
    }

    if (!doctor.available) {
        return {
            available: false,
            slotDate: parsed.slotDate,
            isoDate: parsed.isoDate,
            slots: [],
            message: `${doctor.name} is currently marked Not Available for appointments.`,
        };
    }

    const currentDate = new Date(parsed.dateObj);
    const endTime = new Date(parsed.dateObj);
    endTime.setHours(21, 0, 0, 0);

    const isToday = parsed.dateObj.getTime() === todayStart.getTime();
    if (isToday) {
        const nowHour = now.getHours();
        const nowMinute = now.getMinutes();
        const startHour = nowHour > 10 ? nowHour + 1 : 10;
        const startMinute = nowMinute > 30 ? 30 : 0;
        if (startHour >= 21) {
            return {
                available: true,
                slotDate: parsed.slotDate,
                isoDate: parsed.isoDate,
                slots: [],
                message: "No booking slots remain for today. Please choose another date within the next 7 days.",
            };
        }
        currentDate.setHours(startHour, startMinute, 0, 0);
    } else {
        currentDate.setHours(10, 0, 0, 0);
    }

    const bookedRaw = Array.isArray(doctor.slots_booked?.[parsed.slotDate])
        ? doctor.slots_booked[parsed.slotDate]
        : [];
    const bookedSet = new Set(bookedRaw.map(normalizeSlotTime));

    const slots = [];
    while (currentDate < endTime) {
        const formattedTime = currentDate.toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
        });

        if (!bookedSet.has(normalizeSlotTime(formattedTime))) {
            slots.push(formattedTime);
        }

        currentDate.setMinutes(currentDate.getMinutes() + 30);
    }

    return {
        available: true,
        slotDate: parsed.slotDate,
        isoDate: parsed.isoDate,
        slots,
    };
};

const extractExperienceYears = (expStr) => {
    const match = /(\d+)/.exec(String(expStr || ""));
    return match ? Number(match[1]) : 0;
};

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Searches public doctor records in MongoDB with validated filters.
 */
export const searchPublicDoctors = async (
    { speciality, doctorName, maxFees, minExperienceYears, availableOnly = true } = {},
    {
        fetchDoctors = (query) =>
            doctorModel
                .find(query)
                .select("name speciality degree experience about available fees address")
                .lean(),
    } = {}
) => {
    const query = {};
    if (availableOnly) {
        query.available = true;
    }
    if (speciality && typeof speciality === "string" && speciality.trim()) {
        query.speciality = {
            $regex: new RegExp(escapeRegex(speciality.trim()), "i"),
        };
    }
    if (doctorName && typeof doctorName === "string" && doctorName.trim()) {
        query.name = {
            $regex: new RegExp(escapeRegex(doctorName.trim()), "i"),
        };
    }
    if (maxFees !== undefined && maxFees !== null) {
        query.fees = { $lte: maxFees };
    }

    let doctors = await fetchDoctors(query);
    if (!Array.isArray(doctors)) doctors = [];

    if (minExperienceYears !== undefined && minExperienceYears !== null) {
        doctors = doctors.filter(
            (doc) => extractExperienceYears(doc.experience) >= minExperienceYears
        );
    }

    return doctors.map((doc) => ({
        doctorId: String(doc._id),
        name: doc.name,
        speciality: doc.speciality,
        degree: doc.degree,
        experience: doc.experience,
        fees: doc.fees,
        available: Boolean(doc.available),
        about: doc.about,
        address: {
            line1: doc.address?.line1 || "",
            line2: doc.address?.line2 || "",
        },
    }));
};

/**
 * Checks genuine available slots for a doctor on a given date.
 */
export const getDoctorAvailabilityById = async (
    { doctorId, date, now = new Date() },
    {
        findDoctorById = (id) =>
            doctorModel
                .findById(id)
                .select("name speciality degree experience fees available slots_booked address")
                .lean(),
    } = {}
) => {
    if (!doctorId || !mongoose.Types.ObjectId.isValid(doctorId)) {
        return { error: "Invalid doctorId." };
    }

    const doctor = await findDoctorById(doctorId);
    if (!doctor) {
        return { error: "Doctor not found." };
    }

    const availability = computeAvailableSlots(doctor, date, now);
    if (availability.error) {
        return { error: availability.error };
    }

    return {
        doctorId: String(doctor._id),
        doctorName: doctor.name,
        speciality: doctor.speciality,
        degree: doctor.degree,
        fees: doctor.fees,
        address: {
            line1: doctor.address?.line1 || "",
            line2: doctor.address?.line2 || "",
        },
        available: availability.available,
        isoDate: availability.isoDate,
        slotDate: availability.slotDate,
        availableSlots: availability.slots,
        message: availability.message || null,
    };
};

/**
 * Lists appointments strictly for the authenticated `userId` with optional status filter.
 */
export const listUserAppointments = async (
    { userId, status = "all" },
    {
        findAppointmentsByUser = (uid) =>
            appointmentModel
                .find({ userId: uid })
                .sort({ date: -1 })
                .lean(),
    } = {}
) => {
    if (!userId) {
        throw new Error("Verified userId is required.");
    }

    const rawAppointments = await findAppointmentsByUser(String(userId));
    const normalizedStatus = String(status || "all").trim().toLowerCase();

    const mapped = (rawAppointments || []).map((apt) => {
        const derivedStatus = apt.cancelled
            ? "cancelled"
            : apt.isCompleted
                ? "completed"
                : "upcoming";

        return {
            appointmentId: String(apt._id),
            doctorId: String(apt.docId),
            doctorName: apt.docData?.name || "Doctor",
            speciality: apt.docData?.speciality || "",
            clinicAddress: [apt.docData?.address?.line1, apt.docData?.address?.line2]
                .filter(Boolean)
                .join(", "),
            slotDate: apt.slotDate,
            slotTime: apt.slotTime,
            amount: apt.amount,
            status: derivedStatus,
            paymentPaid: Boolean(apt.payment),
            bookedAt: apt.date ? new Date(apt.date).toISOString() : null,
        };
    });

    if (normalizedStatus === "all") {
        return mapped;
    }

    return mapped.filter((item) => item.status === normalizedStatus);
};

const defaultBookingAdapter = {
    async findDoctorById(docId) {
        return doctorModel.findById(docId).select("-password").lean();
    },
    async findUserById(userId) {
        return userModel.findById(userId).select("-password").lean();
    },
    async findActiveDuplicateAppointment({ userId, docId, slotDate, slotTimeVariants }) {
        return appointmentModel
            .findOne({
                userId,
                docId,
                slotDate,
                slotTime: { $in: slotTimeVariants },
                cancelled: false,
            })
            .lean();
    },
    async reserveDoctorSlotAtomically({ docId, slotDate, slotTime, slotTimeVariants }) {
        const slotKey = `slots_booked.${slotDate}`;
        return doctorModel
            .findOneAndUpdate(
                {
                    _id: docId,
                    available: true,
                    [slotKey]: { $nin: slotTimeVariants },
                },
                {
                    $push: { [slotKey]: slotTime },
                },
                { new: true }
            )
            .select("-password")
            .lean();
    },
    async releaseDoctorSlot({ docId, slotDate, slotTimeVariants }) {
        const slotKey = `slots_booked.${slotDate}`;
        return doctorModel.updateOne(
            { _id: docId },
            { $pull: { [slotKey]: { $in: slotTimeVariants } } }
        );
    },
    async createAppointment(data) {
        const doc = new appointmentModel(data);
        const saved = await doc.save();
        return saved.toObject ? saved.toObject() : saved;
    },
    async findAppointmentById(appointmentId) {
        return appointmentModel.findById(appointmentId).lean();
    },
    async markAppointmentCancelledAtomically({ appointmentId, userId }) {
        return appointmentModel
            .findOneAndUpdate(
                {
                    _id: appointmentId,
                    userId,
                    cancelled: false,
                    isCompleted: false,
                },
                { $set: { cancelled: true } },
                { new: true }
            )
            .lean();
    },
};

const releaseSlotWithRetry = async ({
    adapter,
    docId,
    slotDate,
    slotTimeVariants,
    context,
}) => {
    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
            await adapter.releaseDoctorSlot({ docId, slotDate, slotTimeVariants });
            return { released: true };
        } catch (err) {
            lastError = err;
            if (attempt === 1) {
                await new Promise((resolve) => setTimeout(resolve, 25));
            }
        }
    }

    // Structured non-PII server alert for manual/cron slot reconciliation.
    console.error("[APPOINTMENT_SLOT_RELEASE_FAILED]", {
        context,
        docId: String(docId),
        slotDate,
        reason: lastError?.message || "Unknown error",
    });
    return { released: false, error: lastError };
};

/**
 * Shared atomic booking logic used by both `userController.bookAppointment`
 * and confirmed AI booking actions.
 *
 * Uses atomic `findOneAndUpdate` on `doctor.slots_booked.<slotDate>` so concurrent
 * requests for the same slot cannot double-book, and rolls back the slot if
 * appointment creation fails (works on both standalone MongoDB and replica sets).
 */
export const executeBookAppointment = async (
    { userId, docId, slotDate, slotTime, validateWindow = false, now = new Date() },
    adapter = defaultBookingAdapter
) => {
    if (!userId) {
        return { success: false, message: "Not Authorized Login Again" };
    }
    if (!docId || !mongoose.Types.ObjectId.isValid(docId)) {
        return { success: false, message: "Doctor not found" };
    }
    if (typeof slotDate !== "string" || !slotDate.trim() || typeof slotTime !== "string" || !slotTime.trim()) {
        return { success: false, message: "Appointment date and time are required" };
    }

    const parsedDate = parseBookingDate(slotDate);
    if (parsedDate.error) {
        return { success: false, message: parsedDate.error };
    }

    const canonicalSlotDate = parsedDate.slotDate;
    let cleanSlotTime = slotTime.replace(/\s+/g, " ").trim();
    const slotVariants = getSlotMatchVariants(cleanSlotTime);

    const existingDoctor = await adapter.findDoctorById(docId);
    if (!existingDoctor) {
        return { success: false, message: "Doctor not found" };
    }
    if (!existingDoctor.available) {
        return { success: false, message: "Doctor Not Available" };
    }

    if (validateWindow) {
        const availability = computeAvailableSlots(existingDoctor, canonicalSlotDate, now);
        if (availability.error) {
            return { success: false, message: availability.error };
        }
        const matchedSlot = availability.slots.find(
            (s) => normalizeSlotTime(s) === normalizeSlotTime(cleanSlotTime)
        );
        if (!matchedSlot) {
            return { success: false, message: "Slot Not Available" };
        }
        cleanSlotTime = matchedSlot;
    }

    const userData = await adapter.findUserById(String(userId));
    if (!userData) {
        return { success: false, message: "User not found" };
    }

    const duplicate = await adapter.findActiveDuplicateAppointment({
        userId: String(userId),
        docId: String(docId),
        slotDate: canonicalSlotDate,
        slotTimeVariants: slotVariants,
    });
    if (duplicate) {
        return {
            success: false,
            message: "You already have an active appointment for this doctor and slot",
        };
    }

    const reservedDoctor = await adapter.reserveDoctorSlotAtomically({
        docId: String(docId),
        slotDate: canonicalSlotDate,
        slotTime: cleanSlotTime,
        slotTimeVariants: slotVariants,
    });

    if (!reservedDoctor) {
        return { success: false, message: "Slot Not Available" };
    }

    const docSnapshot = { ...reservedDoctor };
    delete docSnapshot.slots_booked;

    try {
        const savedAppointment = await adapter.createAppointment({
            userId: String(userId),
            docId: String(docId),
            userData,
            docData: docSnapshot,
            amount: reservedDoctor.fees,
            slotTime: cleanSlotTime,
            slotDate: canonicalSlotDate,
            date: Date.now(),
        });

        return {
            success: true,
            message: "Appointment Booked",
            appointment: {
                appointmentId: String(savedAppointment._id),
                doctorId: String(docId),
                doctorName: reservedDoctor.name,
                speciality: reservedDoctor.speciality,
                slotDate: canonicalSlotDate,
                slotTime: cleanSlotTime,
                amount: reservedDoctor.fees,
                status: "upcoming",
                paymentPaid: false,
            },
        };
    } catch (error) {
        // Compensating rollback: retry slot release if appointment creation fails.
        const rollback = await releaseSlotWithRetry({
            adapter,
            docId: String(docId),
            slotDate: canonicalSlotDate,
            slotTimeVariants: slotVariants,
            context: "booking_rollback",
        });
        if (!rollback.released) {
            error.rollbackFailed = true;
        }
        throw error;
    }
};

/**
 * Shared atomic cancellation logic used by both `userController.cancelAppointment`
 * and confirmed AI cancellation actions.
 */
export const executeCancelAppointment = async (
    { userId, appointmentId },
    adapter = defaultBookingAdapter
) => {
    if (!userId) {
        return { success: false, message: "Not Authorized Login Again" };
    }
    if (!appointmentId || !mongoose.Types.ObjectId.isValid(appointmentId)) {
        return { success: false, message: "Appointment not found" };
    }

    const existing = await adapter.findAppointmentById(appointmentId);
    if (!existing) {
        return { success: false, message: "Appointment not found" };
    }
    if (String(existing.userId) !== String(userId)) {
        return { success: false, message: "Unauthorized action" };
    }
    if (existing.cancelled) {
        return { success: false, message: "Appointment is already cancelled" };
    }
    if (existing.isCompleted) {
        return { success: false, message: "Completed appointments cannot be cancelled" };
    }

    const cancelledDoc = await adapter.markAppointmentCancelledAtomically({
        appointmentId: String(appointmentId),
        userId: String(userId),
    });

    if (!cancelledDoc) {
        return {
            success: false,
            message: "Appointment could not be cancelled or was already updated",
        };
    }

    const slotVariants = getSlotMatchVariants(existing.slotTime);
    const release = await releaseSlotWithRetry({
        adapter,
        docId: String(existing.docId),
        slotDate: existing.slotDate,
        slotTimeVariants: slotVariants,
        context: "cancellation_slot_release",
    });

    return {
        success: true,
        message: "Appointment Cancelled",
        slotReleasePending: !release.released,
        appointment: {
            appointmentId: String(existing._id),
            doctorId: String(existing.docId),
            doctorName: existing.docData?.name || "Doctor",
            slotDate: existing.slotDate,
            slotTime: existing.slotTime,
            status: "cancelled",
        },
    };
};
