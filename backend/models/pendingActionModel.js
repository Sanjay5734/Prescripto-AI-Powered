import mongoose from "mongoose";

export const PENDING_ACTION_TYPES = Object.freeze(["booking", "cancellation"]);
export const PENDING_ACTION_STATUSES = Object.freeze([
    "pending",
    "processing",
    "confirmed",
    "cancelled",
    "expired",
    "failed",
]);

const pendingActionSchema = new mongoose.Schema(
    {
        confirmationId: {
            type: String,
            required: true,
            unique: true,
            index: true,
        },
        userId: {
            type: String,
            required: true,
            index: true,
        },
        conversationId: {
            type: String,
            default: null,
        },
        actionType: {
            type: String,
            enum: PENDING_ACTION_TYPES,
            required: true,
        },
        status: {
            type: String,
            enum: PENDING_ACTION_STATUSES,
            default: "pending",
            index: true,
        },
        payload: {
            type: Object,
            required: true,
        },
        expiresAt: {
            type: Date,
            required: true,
            index: true,
        },
        resolvedAt: {
            type: Date,
            default: null,
        },
        resultMessage: {
            type: String,
            default: "",
        },
        createdAppointmentId: {
            type: String,
            default: null,
        },
    },
    { timestamps: true }
);

pendingActionSchema.index({ userId: 1, confirmationId: 1 });

const pendingActionModel =
    mongoose.models.pendingAction ||
    mongoose.model("pendingAction", pendingActionSchema);

export default pendingActionModel;
