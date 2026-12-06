import crypto from "node:crypto";
import pendingActionModel from "../models/pendingActionModel.js";
import {
    executeBookAppointment,
    executeCancelAppointment,
    parseBookingDate,
} from "./appointmentService.js";

export const DEFAULT_CONFIRMATION_TTL_MS =
    Number(process.env.ACTION_CONFIRMATION_TTL_MS) || 10 * 60 * 1000;

export const defaultPendingActionStore = {
    async create(doc) {
        const created = await pendingActionModel.create(doc);
        return created.toObject ? created.toObject() : created;
    },

    async findByIdForUser(confirmationId, userId) {
        return pendingActionModel.findOne({ confirmationId, userId }).lean();
    },

    async markExpired(confirmationId, userId, now) {
        return pendingActionModel
            .findOneAndUpdate(
                { confirmationId, userId, status: "pending" },
                { $set: { status: "expired", resolvedAt: now } },
                { new: true }
            )
            .lean();
    },

    async claimForCancel(confirmationId, userId, now) {
        return pendingActionModel
            .findOneAndUpdate(
                {
                    confirmationId,
                    userId,
                    status: "pending",
                    expiresAt: { $gt: now },
                },
                {
                    $set: {
                        status: "cancelled",
                        resolvedAt: now,
                    },
                },
                { new: true }
            )
            .lean();
    },

    async claimForExecution(confirmationId, userId, now) {
        return pendingActionModel
            .findOneAndUpdate(
                {
                    confirmationId,
                    userId,
                    status: "pending",
                    expiresAt: { $gt: now },
                },
                { $set: { status: "processing" } },
                { new: true }
            )
            .lean();
    },

    async finalizeExecution(
        confirmationId,
        userId,
        { status, resultMessage, createdAppointmentId = null, resolvedAt }
    ) {
        return pendingActionModel
            .findOneAndUpdate(
                { confirmationId, userId },
                {
                    $set: {
                        status,
                        resultMessage,
                        createdAppointmentId,
                        resolvedAt,
                    },
                },
                { new: true }
            )
            .lean();
    },
};

/**
 * Creates a server-side, unpredictable, time-limited pending confirmation request.
 */
export const createPendingConfirmation = async (
    {
        userId,
        conversationId = null,
        actionType,
        payload,
        ttlMs = DEFAULT_CONFIRMATION_TTL_MS,
    },
    {
        pendingStore = defaultPendingActionStore,
        nowProvider = () => new Date(),
    } = {}
) => {
    if (!userId) {
        throw new Error("Authenticated userId is required.");
    }
    if (actionType !== "booking" && actionType !== "cancellation") {
        throw new Error("Unsupported confirmation actionType.");
    }

    const now = nowProvider();
    const normalizedPayload = payload && typeof payload === "object" ? { ...payload } : {};

    if (actionType === "booking") {
        const rawDate = normalizedPayload.slotDate || normalizedPayload.isoDate || normalizedPayload.date;
        const parsedDate = parseBookingDate(rawDate);
        if (parsedDate.error) {
            throw new Error(`Invalid booking confirmation date: ${parsedDate.error}`);
        }
        if (!normalizedPayload.docId || typeof normalizedPayload.slotTime !== "string" || !normalizedPayload.slotTime.trim()) {
            throw new Error("Booking confirmation requires valid docId, slotDate, and slotTime.");
        }
        normalizedPayload.slotDate = parsedDate.slotDate;
        normalizedPayload.isoDate = parsedDate.isoDate;
    }

    const confirmationId = crypto.randomBytes(24).toString("hex");
    const expiresAt = new Date(now.getTime() + ttlMs);

    const saved = await pendingStore.create({
        confirmationId,
        userId: String(userId),
        conversationId: conversationId ? String(conversationId) : null,
        actionType,
        status: "pending",
        payload: normalizedPayload,
        expiresAt,
    });

    return {
        confirmationId: saved.confirmationId,
        actionType: saved.actionType,
        status: saved.status,
        expiresAt: saved.expiresAt,
        payload: saved.payload,
    };
};

/**
 * Verifies ownership, expiry, and one-time use before executing a confirmed booking
 * or cancellation via the shared backend appointmentService.
 */
export const resolvePendingConfirmation = async (
    { userId, confirmationId, decision },
    {
        pendingStore = defaultPendingActionStore,
        bookAppointmentFn = executeBookAppointment,
        cancelAppointmentFn = executeCancelAppointment,
        nowProvider = () => new Date(),
    } = {}
) => {
    if (!userId) {
        return {
            statusCode: 401,
            body: { success: false, message: "Not Authorized Login Again" },
        };
    }

    if (
        typeof confirmationId !== "string" ||
        !/^[a-f0-9]{16,128}$/i.test(confirmationId.trim())
    ) {
        return {
            statusCode: 400,
            body: { success: false, message: "Invalid confirmationId." },
        };
    }

    if (decision !== "confirm" && decision !== "cancel") {
        return {
            statusCode: 400,
            body: {
                success: false,
                message: "Explicit decision ('confirm' or 'cancel') is required.",
            },
        };
    }

    const cleanId = confirmationId.trim();
    const uid = String(userId);
    const now = nowProvider();

    const record = await pendingStore.findByIdForUser(cleanId, uid);
    if (!record) {
        return {
            statusCode: 404,
            body: { success: false, message: "Confirmation request not found." },
        };
    }

    if (record.status === "expired") {
        return {
            statusCode: 410,
            body: {
                success: false,
                status: "expired",
                code: "CONFIRMATION_EXPIRED",
                message:
                    "This confirmation request has expired. Please ask Prescripto AI to prepare a new one.",
            },
        };
    }

    if (record.status !== "pending") {
        return {
            statusCode: 409,
            body: {
                success: false,
                status: record.status,
                code: "CONFIRMATION_ALREADY_USED",
                message: "This confirmation request has already been processed.",
            },
        };
    }

    if (new Date(record.expiresAt) <= now) {
        await pendingStore.markExpired(cleanId, uid, now);
        return {
            statusCode: 410,
            body: {
                success: false,
                status: "expired",
                code: "CONFIRMATION_EXPIRED",
                message:
                    "This confirmation request has expired. Please ask Prescripto AI to prepare a new one.",
            },
        };
    }

    if (decision === "cancel") {
        const cancelled = await pendingStore.claimForCancel(cleanId, uid, now);
        if (!cancelled) {
            return {
                statusCode: 409,
                body: {
                    success: false,
                    code: "CONFIRMATION_ALREADY_USED",
                    message: "This confirmation request has already been processed.",
                },
            };
        }

        const msg =
            record.actionType === "booking"
                ? "Booking request cancelled. No appointment was booked."
                : "Cancellation aborted. Your appointment remains active.";

        return {
            statusCode: 200,
            body: {
                success: true,
                status: "cancelled",
                actionType: record.actionType,
                confirmationId: cleanId,
                conversationId: record.conversationId,
                message: msg,
            },
        };
    }

    // Atomic one-time lock before performing database write
    const claimed = await pendingStore.claimForExecution(cleanId, uid, now);
    if (!claimed) {
        return {
            statusCode: 409,
            body: {
                success: false,
                code: "CONFIRMATION_ALREADY_USED",
                message: "This confirmation request has already been processed or expired.",
            },
        };
    }

    try {
        let execResult;
        if (claimed.actionType === "booking") {
            const rawDate =
                claimed.payload?.slotDate ||
                claimed.payload?.isoDate ||
                claimed.payload?.date;
            const parsedDate = parseBookingDate(rawDate);
            if (parsedDate.error) {
                await pendingStore.finalizeExecution(cleanId, uid, {
                    status: "failed",
                    resultMessage: parsedDate.error,
                    resolvedAt: now,
                });
                return {
                    statusCode: 400,
                    body: {
                        success: false,
                        status: "failed",
                        actionType: claimed.actionType,
                        confirmationId: cleanId,
                        message: parsedDate.error,
                    },
                };
            }

            execResult = await bookAppointmentFn({
                userId: uid,
                docId: claimed.payload?.docId,
                slotDate: parsedDate.slotDate,
                slotTime: claimed.payload?.slotTime,
                validateWindow: true,
                now,
            });
        } else {
            execResult = await cancelAppointmentFn({
                userId: uid,
                appointmentId: claimed.payload?.appointmentId,
            });
        }

        if (!execResult?.success) {
            const failMsg =
                execResult?.message || "Unable to complete the requested action.";
            await pendingStore.finalizeExecution(cleanId, uid, {
                status: "failed",
                resultMessage: failMsg,
                resolvedAt: now,
            });
            return {
                statusCode: 409,
                body: {
                    success: false,
                    status: "failed",
                    actionType: claimed.actionType,
                    confirmationId: cleanId,
                    conversationId: claimed.conversationId,
                    code:
                        /slot/i.test(failMsg)
                            ? "SLOT_UNAVAILABLE"
                            : "ACTION_EXECUTION_FAILED",
                    message: failMsg,
                },
            };
        }

        await pendingStore.finalizeExecution(cleanId, uid, {
            status: "confirmed",
            resultMessage: execResult.message,
            createdAppointmentId: execResult.appointment?.appointmentId || null,
            resolvedAt: now,
        });

        return {
            statusCode: 200,
            body: {
                success: true,
                status: "confirmed",
                actionType: claimed.actionType,
                confirmationId: cleanId,
                conversationId: claimed.conversationId,
                message: execResult.message,
                appointment: execResult.appointment,
            },
        };
    } catch (error) {
        await pendingStore
            .finalizeExecution(cleanId, uid, {
                status: "failed",
                resultMessage: "Unexpected database error during confirmation.",
                resolvedAt: now,
            })
            .catch(() => {});

        throw error;
    }
};
