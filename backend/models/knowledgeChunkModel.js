import mongoose from "mongoose";

export const KNOWLEDGE_SOURCE_TYPES = Object.freeze([
    "platform_doc",
    "doctor_profile",
    "doctor",
    "faq",
]);

const knowledgeChunkSchema = new mongoose.Schema(
    {
        sourceId: {
            type: String,
            required: true,
            index: true,
            trim: true,
        },
        sourceType: {
            type: String,
            enum: KNOWLEDGE_SOURCE_TYPES,
            required: true,
            index: true,
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 200,
        },
        content: {
            type: String,
            required: false,
            trim: true,
        },
        text: {
            type: String,
            required: false,
            trim: true,
        },
        chunkId: {
            type: String,
            required: false,
            trim: true,
            index: true,
        },
        category: {
            type: String,
            required: false,
            trim: true,
        },
        metadata: {
            type: Object,
            default: {},
        },
        embedding: {
            type: [Number],
            required: true,
        },
        embeddingModel: {
            type: String,
            required: true,
            trim: true,
        },
        dimensions: {
            type: Number,
            required: true,
        },
        chunkIndex: {
            type: Number,
            required: true,
            min: 0,
        },
        contentHash: {
            type: String,
            required: true,
            index: true,
        },
    },
    { timestamps: true }
);

knowledgeChunkSchema.index({ sourceId: 1, chunkIndex: 1 }, { unique: true });

const knowledgeChunkModel =
    mongoose.models.knowledgeChunk ||
    mongoose.model("knowledgeChunk", knowledgeChunkSchema);

export default knowledgeChunkModel;
