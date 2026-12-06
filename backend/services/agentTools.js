import mongoose from "mongoose";
import { Type } from "@google/genai";
import appointmentModel from "../models/appointmentModel.js";
import doctorModel from "../models/doctorModel.js";
import {
    getDoctorAvailabilityById,
    getSlotMatchVariants,
    listUserAppointments,
    normalizeSlotTime,
    parseBookingDate,
    searchPublicDoctors,
} from "./appointmentService.js";
import { createPendingConfirmation } from "./confirmationService.js";

export const TOOL_NAMES = Object.freeze({
    SEARCH_DOCTORS: "searchDoctors",
    CHECK_DOCTOR_AVAILABILITY: "checkDoctorAvailability",
    GET_MY_APPOINTMENTS: "getMyAppointments",
    PREPARE_APPOINTMENT_BOOKING: "prepareAppointmentBooking",
    PREPARE_APPOINTMENT_CANCELLATION: "prepareAppointmentCancellation",
});

export const ALLOWED_TOOL_NAMES = new Set(Object.values(TOOL_NAMES));

export const TOOL_STATUS_MESSAGES = Object.freeze({
    [TOOL_NAMES.SEARCH_DOCTORS]: "Searching for doctors...",
    [TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY]: "Checking available slots...",
    [TOOL_NAMES.GET_MY_APPOINTMENTS]: "Fetching your appointments...",
    [TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING]: "Preparing booking confirmation...",
    [TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION]:
        "Preparing cancellation confirmation...",
});

const VALID_APPOINTMENT_STATUSES = new Set([
    "all",
    "upcoming",
    "completed",
    "cancelled",
]);

/**
 * Gemini function declarations for read-only discovery + non-destructive
 * booking/cancellation confirmation preparation.
 */
export const PRESCRIPTO_TOOL_DECLARATIONS = [
    {
        name: TOOL_NAMES.SEARCH_DOCTORS,
        description:
            "Search live public doctor profiles on Prescripto by speciality, doctor name, maximum consultation fee, or minimum years of experience. Returns matching doctors with public details and doctorId.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                speciality: {
                    type: Type.STRING,
                    description:
                        "Medical speciality filter, e.g. General physician, Gynecologist, Dermatologist, Pediatricians, Neurologist, or Gastroenterologist.",
                },
                doctorName: {
                    type: Type.STRING,
                    description: "Partial or full name of the doctor to search for.",
                },
                maxFees: {
                    type: Type.NUMBER,
                    description: "Maximum consultation fee (non-negative number).",
                },
                experience: {
                    type: Type.STRING,
                    description:
                        "Minimum years of experience (e.g. '4' or '4 Years').",
                },
                availableOnly: {
                    type: Type.BOOLEAN,
                    description:
                        "If true (default), return only doctors currently marked Available.",
                },
            },
        },
    },
    {
        name: TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY,
        description:
            "Check genuinely available 30-minute appointment slots for a specific doctorId on a date within the next 7 days.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                doctorId: {
                    type: Type.STRING,
                    description:
                        "The exact MongoDB doctorId returned by searchDoctors.",
                },
                date: {
                    type: Type.STRING,
                    description:
                        "Target appointment date in YYYY-MM-DD (preferred) or D_M_YYYY format.",
                },
            },
            required: ["doctorId", "date"],
        },
    },
    {
        name: TOOL_NAMES.GET_MY_APPOINTMENTS,
        description:
            "Retrieve the currently authenticated patient's own appointments, optionally filtered by status.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                status: {
                    type: Type.STRING,
                    description:
                        "Optional status filter: all, upcoming, completed, or cancelled.",
                },
            },
        },
    },
    {
        name: TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING,
        description:
            "Prepare a pending appointment booking confirmation card after the patient has chosen a specific doctor, date, and available time slot. Does NOT finalize booking; the patient must click Confirm in the UI.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                doctorId: {
                    type: Type.STRING,
                    description: "Exact MongoDB doctorId for the chosen doctor.",
                },
                date: {
                    type: Type.STRING,
                    description: "Chosen appointment date in YYYY-MM-DD or D_M_YYYY format.",
                },
                slotTime: {
                    type: Type.STRING,
                    description: "Chosen available slot time (e.g. '10:30 AM').",
                },
            },
            required: ["doctorId", "date", "slotTime"],
        },
    },
    {
        name: TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION,
        description:
            "Prepare a pending appointment cancellation confirmation card for an upcoming appointment belonging to the authenticated patient. Does NOT cancel immediately; the patient must click Confirm Cancellation in the UI.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                appointmentId: {
                    type: Type.STRING,
                    description:
                        "Exact MongoDB appointmentId from getMyAppointments.",
                },
            },
            required: ["appointmentId"],
        },
    },
];

const validateOptionalShortString = (value, fieldName, maxLen = 100) => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string") {
        throw new Error(`${fieldName} must be a string.`);
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLen) {
        throw new Error(`${fieldName} must not exceed ${maxLen} characters.`);
    }
    return trimmed || null;
};

const extractAndValidateDateArg = (safeArgs) => {
    const rawCandidate =
        safeArgs.date !== undefined
            ? safeArgs.date
            : safeArgs.appointmentDate !== undefined
                ? safeArgs.appointmentDate
                : safeArgs.slotDate;

    const dateStr = validateOptionalShortString(rawCandidate, "date", 32);
    if (!dateStr) {
        return {
            error: "Appointment date is required (YYYY-MM-DD). Please ask the patient to clarify the date.",
        };
    }

    const parsed = parseBookingDate(dateStr);
    if (parsed.error) {
        return { error: parsed.error };
    }

    return { date: parsed.isoDate, slotDate: parsed.slotDate };
};

const parseExperienceInput = (value) => {
    if (value === undefined || value === null || value === "") return null;
    if (typeof value === "number") {
        if (!Number.isFinite(value) || value < 0 || value > 80) {
            throw new Error("experience must be between 0 and 80 years.");
        }
        return Math.floor(value);
    }
    if (typeof value !== "string") {
        throw new Error("experience must be a string or number.");
    }
    const trimmed = value.trim();
    const match = /(\d+)/.exec(trimmed);
    if (!match) {
        throw new Error("experience must contain a valid number of years.");
    }
    const years = Number(match[1]);
    if (!Number.isFinite(years) || years < 0 || years > 80) {
        throw new Error("experience must be between 0 and 80 years.");
    }
    return years;
};

const defaultFindDoctorForBooking = (id) =>
    doctorModel
        .findById(id)
        .select("name speciality degree experience fees available slots_booked address")
        .lean();

const defaultFindDuplicateAppointment = ({
    userId,
    docId,
    slotDate,
    slotTimeVariants,
}) =>
    appointmentModel
        .findOne({
            userId,
            docId,
            slotDate,
            slotTime: { $in: slotTimeVariants },
            cancelled: false,
        })
        .lean();

const defaultFindAppointmentById = (id) => appointmentModel.findById(id).lean();

/**
 * Creates a validated, allowlisted tool executor bound to backend services
 * and the verified `userId` (never accepting userId from model arguments).
 */
export const createAgentToolExecutor = ({
    searchDoctorsFn = searchPublicDoctors,
    checkAvailabilityFn = getDoctorAvailabilityById,
    listAppointmentsFn = listUserAppointments,
    findDoctorForBookingFn = defaultFindDoctorForBooking,
    findDuplicateAppointmentFn = defaultFindDuplicateAppointment,
    findAppointmentByIdFn = defaultFindAppointmentById,
    createConfirmationFn = (params) => createPendingConfirmation(params),
    nowProvider = () => new Date(),
} = {}) => {
    return async ({ name, args = {}, userId, conversationId = null }) => {
        if (!userId) {
            return {
                ok: false,
                error: "Authenticated user identity is required.",
            };
        }

        if (typeof name !== "string" || !ALLOWED_TOOL_NAMES.has(name)) {
            return {
                ok: false,
                error: `Tool "${String(name)}" is not allowed or does not exist.`,
            };
        }

        const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};

        try {
            if (name === TOOL_NAMES.SEARCH_DOCTORS) {
                const speciality = validateOptionalShortString(safeArgs.speciality, "speciality");
                const doctorName = validateOptionalShortString(safeArgs.doctorName, "doctorName");
                const minExperienceYears = parseExperienceInput(safeArgs.experience);

                let maxFees = null;
                if (safeArgs.maxFees !== undefined && safeArgs.maxFees !== null) {
                    if (
                        typeof safeArgs.maxFees !== "number" ||
                        !Number.isFinite(safeArgs.maxFees) ||
                        safeArgs.maxFees < 0
                    ) {
                        return {
                            ok: false,
                            error: "maxFees must be a non-negative number.",
                        };
                    }
                    maxFees = safeArgs.maxFees;
                }

                const availableOnly =
                    typeof safeArgs.availableOnly === "boolean"
                        ? safeArgs.availableOnly
                        : true;

                const doctors = await searchDoctorsFn({
                    speciality,
                    doctorName,
                    maxFees,
                    minExperienceYears,
                    availableOnly,
                });

                const limitedDoctors = doctors.slice(0, 10);
                return {
                    ok: true,
                    totalMatches: doctors.length,
                    multipleMatches: doctors.length > 1,
                    doctors: limitedDoctors,
                };
            }

            if (name === TOOL_NAMES.CHECK_DOCTOR_AVAILABILITY) {
                const doctorId = validateOptionalShortString(safeArgs.doctorId, "doctorId", 64);
                const dateCheck = extractAndValidateDateArg(safeArgs);

                if (!doctorId || !mongoose.Types.ObjectId.isValid(doctorId)) {
                    return {
                        ok: false,
                        error: "A valid doctorId is required.",
                    };
                }
                if (dateCheck.error) {
                    return {
                        ok: false,
                        error: dateCheck.error,
                    };
                }

                const availability = await checkAvailabilityFn({
                    doctorId,
                    date: dateCheck.date,
                    now: nowProvider(),
                });

                if (availability.error) {
                    return {
                        ok: false,
                        error: availability.error,
                    };
                }

                return {
                    ok: true,
                    ...availability,
                };
            }

            if (name === TOOL_NAMES.GET_MY_APPOINTMENTS) {
                const rawStatus = validateOptionalShortString(safeArgs.status, "status", 32);
                const status = rawStatus ? rawStatus.toLowerCase() : "all";
                if (!VALID_APPOINTMENT_STATUSES.has(status)) {
                    return {
                        ok: false,
                        error: "status must be one of: all, upcoming, completed, cancelled.",
                    };
                }

                const appointments = await listAppointmentsFn({
                    userId: String(userId),
                    status,
                });

                return {
                    ok: true,
                    count: appointments.length,
                    appointments: appointments.slice(0, 20),
                };
            }

            if (name === TOOL_NAMES.PREPARE_APPOINTMENT_BOOKING) {
                const doctorId = validateOptionalShortString(safeArgs.doctorId, "doctorId", 64);
                const dateCheck = extractAndValidateDateArg(safeArgs);
                const slotTime = validateOptionalShortString(safeArgs.slotTime, "slotTime", 32);

                if (!doctorId || !mongoose.Types.ObjectId.isValid(doctorId)) {
                    return { ok: false, error: "A valid doctorId is required." };
                }
                if (dateCheck.error) {
                    return { ok: false, error: dateCheck.error };
                }
                if (!slotTime || /^(undefined|null)$/i.test(slotTime)) {
                    return { ok: false, error: "A specific slotTime is required." };
                }

                const availability = await checkAvailabilityFn(
                    {
                        doctorId,
                        date: dateCheck.date,
                        now: nowProvider(),
                    },
                    { findDoctorById: findDoctorForBookingFn }
                );

                if (availability.error) {
                    return { ok: false, error: availability.error };
                }
                if (!availability.slotDate || !availability.isoDate) {
                    return {
                        ok: false,
                        error: "Unable to resolve a valid appointment date.",
                    };
                }
                if (!availability.available) {
                    return {
                        ok: false,
                        error:
                            availability.message ||
                            "This doctor is currently not available for appointments.",
                    };
                }

                const matchedSlot = availability.availableSlots.find(
                    (s) => normalizeSlotTime(s) === normalizeSlotTime(slotTime)
                );
                if (!matchedSlot) {
                    return {
                        ok: false,
                        error: `Slot "${slotTime}" is not available on ${availability.isoDate}. Ask the patient to pick from the available slots.`,
                        availableSlots: availability.availableSlots,
                    };
                }

                const duplicate = await findDuplicateAppointmentFn({
                    userId: String(userId),
                    docId: String(doctorId),
                    slotDate: availability.slotDate,
                    slotTimeVariants: getSlotMatchVariants(matchedSlot),
                });
                if (duplicate) {
                    return {
                        ok: false,
                        error:
                            "You already have an active appointment with this doctor at that date and time.",
                    };
                }

                const clinicAddress = [
                    availability.address?.line1,
                    availability.address?.line2,
                ]
                    .filter(Boolean)
                    .join(", ");

                const pendingConfirmation = await createConfirmationFn({
                    userId: String(userId),
                    conversationId,
                    actionType: "booking",
                    payload: {
                        docId: String(doctorId),
                        doctorName: availability.doctorName,
                        speciality: availability.speciality,
                        degree: availability.degree || "",
                        fees: availability.fees,
                        clinicAddress,
                        slotDate: availability.slotDate,
                        isoDate: availability.isoDate,
                        slotTime: matchedSlot,
                    },
                });

                return {
                    ok: true,
                    requiresConfirmation: true,
                    pendingConfirmation,
                    message:
                        "Pending booking confirmation prepared. Wait for the patient to click Confirm Booking in the UI.",
                };
            }

            if (name === TOOL_NAMES.PREPARE_APPOINTMENT_CANCELLATION) {
                const appointmentId = validateOptionalShortString(
                    safeArgs.appointmentId,
                    "appointmentId",
                    64
                );
                if (!appointmentId || !mongoose.Types.ObjectId.isValid(appointmentId)) {
                    return { ok: false, error: "A valid appointmentId is required." };
                }

                const apt = await findAppointmentByIdFn(appointmentId);
                if (!apt || String(apt.userId) !== String(userId)) {
                    return {
                        ok: false,
                        error: "Appointment not found for your account.",
                    };
                }
                if (apt.cancelled) {
                    return {
                        ok: false,
                        error: "This appointment is already cancelled.",
                    };
                }
                if (apt.isCompleted) {
                    return {
                        ok: false,
                        error: "Completed appointments cannot be cancelled.",
                    };
                }

                const pendingConfirmation = await createConfirmationFn({
                    userId: String(userId),
                    conversationId,
                    actionType: "cancellation",
                    payload: {
                        appointmentId: String(apt._id),
                        docId: String(apt.docId),
                        doctorName: apt.docData?.name || "Doctor",
                        speciality: apt.docData?.speciality || "",
                        slotDate: apt.slotDate,
                        slotTime: apt.slotTime,
                        amount: apt.amount,
                        currentStatus: "upcoming",
                        paymentPaid: Boolean(apt.payment),
                    },
                });

                return {
                    ok: true,
                    requiresConfirmation: true,
                    pendingConfirmation,
                    message:
                        "Pending cancellation confirmation prepared. Wait for the patient to click Confirm Cancellation in the UI.",
                };
            }

            return {
                ok: false,
                error: "Unhandled tool.",
            };
        } catch (error) {
            return {
                ok: false,
                error: error?.message || "Tool execution failed.",
            };
        }
    };
};

export const executeAgentTool = createAgentToolExecutor();
