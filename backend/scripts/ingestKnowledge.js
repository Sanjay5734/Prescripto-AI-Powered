import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import connectDB from "../config/mongodb.js";
import doctorModel from "../models/doctorModel.js";
import { PRESCRIPTO_KNOWLEDGE_SOURCES } from "../data/prescriptoKnowledge.js";
import {
    buildDoctorKnowledgeSource,
    ingestKnowledgeSources,
} from "../services/ragService.js";

/**
 * Loads approved platform docs and sanitized public doctor fields from MongoDB,
 * then runs idempotent chunking, embedding, and upsert.
 */
export const runKnowledgeIngestion = async ({
    fetchDoctors = () =>
        doctorModel
            .find({})
            .select("name speciality degree experience about available fees address")
            .lean(),
    ingestFn = ingestKnowledgeSources,
} = {}) => {
    const doctors = await fetchDoctors();
    const doctorSources = doctors
        .map((doc) => buildDoctorKnowledgeSource(doc))
        .filter(Boolean);

    const activeDoctorSourceIds = doctorSources.map((s) => s.sourceId);
    const allSources = [...PRESCRIPTO_KNOWLEDGE_SOURCES, ...doctorSources];

    return ingestFn({
        sources: allSources,
        activeDoctorSourceIds,
    });
};

const isDirectExecution = () => {
    const currentFile = fileURLToPath(import.meta.url);
    const invokedFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
    return path.resolve(currentFile) === invokedFile;
};

if (isDirectExecution()) {
    (async () => {
        try {
            await connectDB();
            const summary = await runKnowledgeIngestion();
            console.log("Prescripto RAG knowledge ingestion completed:");
            console.log(
                JSON.stringify({
                    processedSources: summary.processedSources,
                    inserted: summary.inserted,
                    updated: summary.updated,
                    skipped: summary.skipped,
                    deletedChunks: summary.deletedChunks,
                    errorCount: summary.errors.length,
                })
            );
            if (summary.errors.length > 0) {
                console.warn("Ingestion warnings:", summary.errors);
            }
            process.exitCode = summary.errors.length > 0 ? 1 : 0;
        } catch (error) {
            console.error(
                "Prescripto RAG knowledge ingestion failed:",
                error?.message || "Unknown error"
            );
            process.exitCode = 1;
        } finally {
            await mongoose.disconnect().catch(() => {});
        }
    })();
}
