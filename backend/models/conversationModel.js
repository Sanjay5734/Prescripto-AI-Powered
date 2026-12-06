import mongoose from "mongoose";

const messageSchema = new mongoose.Schema(
    {
        role: {
            type: String,
            enum: ["user", "assistant"],
            required: true,
        },
        content: {
            type: String,
            required: true,
            trim: true,
        },
        clientMessageId: {
            type: String,
            default: null,
        },
        sources: {
            type: [
                {
                    _id: false,
                    sourceType: { type: String },
                    category: { type: String },
                    title: { type: String },
                },
            ],
            default: undefined,
        },
        pendingConfirmation: {
            type: {
                _id: false,
                confirmationId: { type: String },
                actionType: { type: String },
                status: { type: String },
                expiresAt: { type: Date },
                payload: { type: Object },
                resultMessage: { type: String },
            },
            default: undefined,
        },
        createdAt: {
            type: Date,
            default: Date.now,
        },
    },
    { _id: true }
);

const conversationSchema = new mongoose.Schema(
    {
        userId: {
            type: String,
            required: true,
            index: true,
        },
        title: {
            type: String,
            default: "New Chat",
            trim: true,
            maxlength: 100,
        },
        messages: {
            type: [messageSchema],
            default: [],
        },
    },
    { timestamps: true }
);

conversationSchema.index({ userId: 1, updatedAt: -1 });

const conversationModel =
    mongoose.models.conversation ||
    mongoose.model("conversation", conversationSchema);

export default conversationModel;
