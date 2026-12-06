import "dotenv/config";
import mongoose from "mongoose";
import connectDB from "../config/mongodb.js";
import {
    DEFAULT_EMBEDDING_DIMENSIONS,
    DEFAULT_EMBEDDING_MODEL,
    repairExistingKnowledgeEmbeddings,
} from "../services/ragService.js";

const run = async () => {
    const force = process.argv.includes("--force");
    await connectDB();

    const summary = await repairExistingKnowledgeEmbeddings({
        embeddingModel: process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
        dimensions: Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || DEFAULT_EMBEDDING_DIMENSIONS,
        force,
    });

    console.log("Knowledge embedding repair complete:", {
        total: summary.total,
        repaired: summary.repaired,
        skipped: summary.skipped,
        errorCount: summary.errors.length,
        errors: summary.errors,
    });
};

try {
    await run();
} catch (error) {
    console.error("Knowledge embedding repair failed:", error.message);
    process.exitCode = 1;
} finally {
    if (mongoose.connection.readyState !== 0) {
        await mongoose.disconnect();
    }
}
