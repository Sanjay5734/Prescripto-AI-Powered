import crypto from "node:crypto";
import knowledgeChunkModel, {
    KNOWLEDGE_SOURCE_TYPES,
} from "../models/knowledgeChunkModel.js";
import { getGeminiClient } from "./geminiService.js";
import { evaluatePrescriptoScope } from "./scopeGuard.js";

export const DEFAULT_EMBEDDING_MODEL =
    process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001";
export const DEFAULT_EMBEDDING_DIMENSIONS =
    Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || 768;
export const DEFAULT_VECTOR_INDEX_NAME =
    process.env.ATLAS_VECTOR_INDEX_NAME || "prescripto_vector_index";
export const DEFAULT_RAG_TOP_K = Number(process.env.RAG_TOP_K) || 4;
export const DEFAULT_RAG_MIN_SCORE = Number(process.env.RAG_MIN_SCORE) || 0.55;
export const DEFAULT_CHUNK_SIZE = 700;
export const DEFAULT_CHUNK_OVERLAP = 120;
const MAX_EMBED_BATCH_SIZE = 20;
const MAX_DEV_FALLBACK_CHUNKS = 500;

/**
 * Cleans raw source text while preserving meaningful line breaks.
 */
export const cleanText = (text) => {
    if (typeof text !== "string") return "";
    return text
        .replace(/\r\n/g, "\n")
        .replace(/\u0000/g, "")
        .replace(/[^\S\n]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
};

/**
 * Splits cleaned text into overlapping chunks along natural boundaries where possible.
 */
export const chunkText = (
    rawText,
    { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP } = {}
) => {
    if (!Number.isFinite(chunkSize) || chunkSize <= 0) {
        throw new Error("chunkSize must be a positive number.");
    }
    if (!Number.isFinite(overlap) || overlap < 0 || overlap >= chunkSize) {
        throw new Error("overlap must be >= 0 and strictly less than chunkSize.");
    }

    const text = cleanText(rawText);
    if (!text) return [];
    if (text.length <= chunkSize) return [text];

    const chunks = [];
    let start = 0;

    while (start < text.length) {
        let end = Math.min(text.length, start + chunkSize);

        if (end < text.length) {
            const windowText = text.slice(start, end);
            const minSplit = Math.floor(chunkSize * 0.5);
            const breakCandidates = [
                windowText.lastIndexOf("\n\n"),
                windowText.lastIndexOf("\n"),
                windowText.lastIndexOf(". "),
                windowText.lastIndexOf(" "),
            ];
            const bestBreak = breakCandidates.find((idx) => idx >= minSplit);
            if (bestBreak !== undefined && bestBreak > 0) {
                end = start + bestBreak + 1;
            }
        }

        const chunk = text.slice(start, end).trim();
        if (chunk) {
            chunks.push(chunk);
        }

        if (end >= text.length) break;

        const nextStart = Math.max(start + 1, end - overlap);
        start = nextStart;
    }

    return chunks;
};

/**
 * L2-normalizes an embedding vector so cosine similarity works cleanly even with
 * truncated Matryoshka dimensions (e.g. 768 from gemini-embedding-001).
 */
export const normalizeVector = (values) => {
    let sumSq = 0;
    for (const v of values) {
        sumSq += v * v;
    }
    const norm = Math.sqrt(sumSq);
    if (!Number.isFinite(norm) || norm === 0) {
        throw new Error("Embedding vector has zero or invalid norm.");
    }
    return values.map((v) => v / norm);
};

/**
 * Validates embedding array type, exact dimension count, and numeric values.
 */
export const validateEmbeddingVector = (values, expectedDimensions) => {
    if (!Array.isArray(values) || values.length === 0) {
        throw new Error("Invalid embedding output: expected a non-empty vector array.");
    }
    if (expectedDimensions && values.length !== expectedDimensions) {
        throw new Error(
            `Embedding dimension mismatch: expected ${expectedDimensions}, got ${values.length}.`
        );
    }
    for (let i = 0; i < values.length; i += 1) {
        if (!Number.isFinite(values[i])) {
            throw new Error(`Invalid non-finite value at embedding index ${i}.`);
        }
    }
    return normalizeVector(values);
};

export const cosineSimilarity = (vecA, vecB) => {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length !== vecB.length) {
        return 0;
    }
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i += 1) {
        dot += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom > 0 ? dot / denom : 0;
};

/**
 * Generates validated embeddings in batches via the official @google/genai SDK.
 */
export const generateEmbeddings = async ({
    texts,
    taskType = "RETRIEVAL_DOCUMENT",
    model = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
    dimensions = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || DEFAULT_EMBEDDING_DIMENSIONS,
    client = null,
}) => {
    if (!Array.isArray(texts) || texts.length === 0) {
        throw new Error("texts must be a non-empty array.");
    }

    const cleanedTexts = texts.map((t) => cleanText(t));
    if (cleanedTexts.some((t) => !t)) {
        throw new Error("Cannot generate embeddings for empty text.");
    }

    const ai = client || getGeminiClient();
    const vectors = [];

    for (let i = 0; i < cleanedTexts.length; i += MAX_EMBED_BATCH_SIZE) {
        const batch = cleanedTexts.slice(i, i + MAX_EMBED_BATCH_SIZE);
        const response = await ai.models.embedContent({
            model,
            contents: batch,
            config: {
                taskType,
                outputDimensionality: dimensions,
            },
        });

        const embeddings = response?.embeddings;
        if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
            throw new Error(
                `Embedding batch count mismatch: expected ${batch.length}, got ${embeddings?.length ?? 0}.`
            );
        }

        for (const item of embeddings) {
            vectors.push(validateEmbeddingVector(item?.values, dimensions));
        }
    }

    return vectors;
};

export const computeContentHash = ({
    title,
    content,
    sourceType,
    embeddingModel,
    dimensions,
}) =>
    crypto
        .createHash("sha256")
        .update(
            JSON.stringify({
                title,
                content,
                sourceType,
                embeddingModel,
                dimensions,
            })
        )
        .digest("hex");

/**
 * Builds a sanitized public knowledge source from a doctor record.
 * Never includes private fields such as email, password, or raw booking internals.
 */
export const buildDoctorKnowledgeSource = (doctor) => {
    if (!doctor || !doctor._id || !doctor.name) {
        return null;
    }

    const addressParts = [doctor.address?.line1, doctor.address?.line2]
        .filter((part) => typeof part === "string" && part.trim())
        .map((part) => part.trim());

    const availabilityText = doctor.available
        ? "Currently marked Available for appointments on the platform."
        : "Currently marked Not Available for appointments on the platform.";

    const contentLines = [
        `Doctor Name: ${doctor.name}`,
        doctor.speciality ? `Speciality: ${doctor.speciality}` : null,
        doctor.degree ? `Degree / Qualification: ${doctor.degree}` : null,
        doctor.experience ? `Experience: ${doctor.experience}` : null,
        doctor.fees !== undefined && doctor.fees !== null
            ? `Consultation Fee: ${doctor.fees}`
            : null,
        addressParts.length > 0 ? `Clinic Address: ${addressParts.join(", ")}` : null,
        `Profile Availability Status: ${availabilityText} Live 30-minute time slots must be checked on the doctor's appointment page.`,
        doctor.about ? `About: ${doctor.about}` : null,
    ].filter(Boolean);

    return {
        sourceId: `doctor:${String(doctor._id)}`,
        sourceType: "doctor_profile",
        title: doctor.speciality ? `${doctor.name} (${doctor.speciality})` : doctor.name,
        metadata: {
            category: "Doctor Profile",
            speciality: doctor.speciality || "",
            available: Boolean(doctor.available),
            fees: doctor.fees ?? null,
        },
        content: contentLines.join("\n"),
    };
};

const defaultChunkStore = {
    async findExistingBySource(sourceId) {
        return knowledgeChunkModel
            .find({ sourceId })
            .select("chunkIndex contentHash")
            .lean();
    },

    async upsertChunk(doc) {
        return knowledgeChunkModel.findOneAndUpdate(
            { sourceId: doc.sourceId, chunkIndex: doc.chunkIndex },
            { $set: doc },
            { upsert: true, new: true }
        );
    },

    async deleteTrailingChunks(sourceId, fromChunkIndex) {
        return knowledgeChunkModel.deleteMany({
            sourceId,
            chunkIndex: { $gte: fromChunkIndex },
        });
    },

    async deleteStaleDoctorSources(activeDoctorSourceIds) {
        return knowledgeChunkModel.deleteMany({
            sourceType: "doctor_profile",
            sourceId: { $nin: activeDoctorSourceIds },
        });
    },

    async vectorSearch({
        queryVector,
        indexName,
        topK,
        sourceTypes,
    }) {
        const vectorStage = {
            index: indexName,
            path: "embedding",
            queryVector,
            numCandidates: Math.max(topK * 10, 40),
            limit: topK,
        };
        if (Array.isArray(sourceTypes) && sourceTypes.length > 0) {
            vectorStage.filter = { sourceType: { $in: sourceTypes } };
        }

        return knowledgeChunkModel.aggregate([
            { $vectorSearch: vectorStage },
            {
                $project: {
                    _id: 0,
                    sourceId: 1,
                    chunkId: 1,
                    sourceType: 1,
                    title: 1,
                    content: 1,
                    text: 1,
                    category: 1,
                    metadata: 1,
                    chunkIndex: 1,
                    score: { $meta: "vectorSearchScore" },
                },
            },
        ]);
    },

    async listChunksForDevFallback({ sourceTypes, dimensions }) {
        const filter = { dimensions };
        if (Array.isArray(sourceTypes) && sourceTypes.length > 0) {
            filter.sourceType = { $in: sourceTypes };
        }
        return knowledgeChunkModel
            .find(filter)
            .limit(MAX_DEV_FALLBACK_CHUNKS)
            .select("sourceId chunkId sourceType title content text category metadata chunkIndex embedding")
            .lean();
    },

    async findAllChunks() {
        return knowledgeChunkModel.collection
            .find(
                {},
                {
                    projection: {
                        _id: 1,
                        sourceId: 1,
                        chunkId: 1,
                        sourceType: 1,
                        title: 1,
                        content: 1,
                        text: 1,
                        embedding: 1,
                        embeddingModel: 1,
                        dimensions: 1,
                    },
                }
            )
            .toArray();
    },

    async updateChunkEmbedding(id, { embedding, embeddingModel, dimensions }) {
        return knowledgeChunkModel.collection.updateOne(
            { _id: id },
            { $set: { embedding, embeddingModel, dimensions } }
        );
    },
};

/**
 * Idempotently chunks, embeds (only changed/new chunks), and upserts knowledge sources.
 */
export const ingestKnowledgeSources = async ({
    sources = [],
    chunkSize = DEFAULT_CHUNK_SIZE,
    overlap = DEFAULT_CHUNK_OVERLAP,
    embeddingModel = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
    dimensions = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || DEFAULT_EMBEDDING_DIMENSIONS,
    activeDoctorSourceIds = null,
    chunkStore = defaultChunkStore,
    embedder = generateEmbeddings,
} = {}) => {
    const summary = {
        processedSources: 0,
        inserted: 0,
        updated: 0,
        skipped: 0,
        deletedChunks: 0,
        errors: [],
    };

    for (const source of sources) {
        if (
            !source ||
            typeof source.sourceId !== "string" ||
            !source.sourceId.trim() ||
            !KNOWLEDGE_SOURCE_TYPES.includes(source.sourceType) ||
            typeof source.title !== "string" ||
            !source.title.trim()
        ) {
            summary.errors.push("Skipped invalid knowledge source metadata.");
            continue;
        }

        const chunks = chunkText(source.content, { chunkSize, overlap });
        if (chunks.length === 0) {
            summary.errors.push(`Skipped empty content for source ${source.sourceId}.`);
            continue;
        }

        summary.processedSources += 1;

        const existingDocs = await chunkStore.findExistingBySource(source.sourceId);
        const existingMap = new Map(
            existingDocs.map((doc) => [doc.chunkIndex, doc.contentHash])
        );

        const toEmbed = [];
        for (let idx = 0; idx < chunks.length; idx += 1) {
            const content = chunks[idx];
            const contentHash = computeContentHash({
                title: source.title.trim(),
                content,
                sourceType: source.sourceType,
                embeddingModel,
                dimensions,
            });

            if (existingMap.get(idx) === contentHash) {
                summary.skipped += 1;
            } else {
                toEmbed.push({
                    chunkIndex: idx,
                    content,
                    contentHash,
                    isUpdate: existingMap.has(idx),
                });
            }
        }

        if (toEmbed.length > 0) {
            const vectors = await embedder({
                texts: toEmbed.map((item) => `${source.title.trim()}\n\n${item.content}`),
                taskType: "RETRIEVAL_DOCUMENT",
                model: embeddingModel,
                dimensions,
            });

            for (let i = 0; i < toEmbed.length; i += 1) {
                const item = toEmbed[i];
                await chunkStore.upsertChunk({
                    sourceId: source.sourceId.trim(),
                    sourceType: source.sourceType,
                    title: source.title.trim(),
                    content: item.content,
                    metadata: source.metadata || {},
                    embedding: vectors[i],
                    embeddingModel,
                    dimensions,
                    chunkIndex: item.chunkIndex,
                    contentHash: item.contentHash,
                });

                if (item.isUpdate) {
                    summary.updated += 1;
                } else {
                    summary.inserted += 1;
                }
            }
        }

        const staleDel = await chunkStore.deleteTrailingChunks(
            source.sourceId.trim(),
            chunks.length
        );
        summary.deletedChunks += staleDel?.deletedCount || 0;
    }

    if (Array.isArray(activeDoctorSourceIds)) {
        const orphanDel = await chunkStore.deleteStaleDoctorSources(activeDoctorSourceIds);
        summary.deletedChunks += orphanDel?.deletedCount || 0;
    }

    return summary;
};

export const isVectorSearchUnavailableError = (error) => {
    const msg = String(error?.message || "");
    const code = error?.code;
    return (
        code === 40324 ||
        code === "VECTOR_INDEX_UNAVAILABLE" ||
        /\$vectorSearch/i.test(msg) ||
        /vector\s*search/i.test(msg) ||
        /SearchNotEnabled/i.test(msg) ||
        /index.*not found/i.test(msg)
    );
};

const extractChunkText = (chunk) => cleanText(chunk?.content ?? chunk?.text ?? "");

const SOURCE_LABELS = Object.freeze({
    platform_doc: "Prescripto Docs",
    doctor_profile: "Doctor Record",
    doctor: "Doctor Record",
    faq: "Prescripto FAQ",
});

/**
 * Formats retrieved chunks into prompt-injection-hardened context text and safe
 * public source references for the frontend.
 */
export const formatRagContext = (chunks = []) => {
    if (!Array.isArray(chunks) || chunks.length === 0) {
        return {
            contextText: "",
            sources: [],
        };
    }

    const safeChunks = chunks.filter(
        (c) =>
            KNOWLEDGE_SOURCE_TYPES.includes(c?.sourceType) &&
            extractChunkText(c).length > 0
    );

    if (safeChunks.length === 0) {
        return {
            contextText: "",
            sources: [],
        };
    }

    const contextBlocks = safeChunks.map((chunk, idx) => {
        const sanitizedContent = extractChunkText(chunk).replace(
            /<\/?retrieved_untrusted_context>/gi,
            ""
        );
        const label =
            chunk.sourceType === "doctor_profile" || chunk.sourceType === "doctor"
                ? "CURRENT_PUBLIC_DOCTOR_RECORD"
                : "PRESCRIPTO_DOCUMENTATION";
        return `[Source ${idx + 1} | ${label} | Title: ${chunk.title}]\n${sanitizedContent}`;
    });

    const seen = new Set();
    const sources = [];
    for (const chunk of safeChunks) {
        const key = `${chunk.sourceType}:${chunk.title}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sources.push({
            sourceType: chunk.sourceType,
            category:
                chunk.metadata?.category ||
                chunk.category ||
                SOURCE_LABELS[chunk.sourceType] ||
                "Reference",
            title: chunk.title,
            score: Number((chunk.score ?? 0).toFixed(3)),
        });
    }

    return {
        contextText: `<retrieved_untrusted_context>\n${contextBlocks.join("\n\n---\n\n")}\n</retrieved_untrusted_context>`,
        sources,
    };
};

let devFallbackWarned = false;

/**
 * Retrieves top-K relevant knowledge chunks using MongoDB Atlas Vector Search,
 * falling back in development only when the Atlas Vector Search index/stage is unavailable.
 */
export const retrieveRelevantContext = async ({
    query,
    topK = Number(process.env.RAG_TOP_K) || DEFAULT_RAG_TOP_K,
    minScore = Number(process.env.RAG_MIN_SCORE) || DEFAULT_RAG_MIN_SCORE,
    sourceTypes = null,
    indexName = process.env.ATLAS_VECTOR_INDEX_NAME || DEFAULT_VECTOR_INDEX_NAME,
    embeddingModel = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
    dimensions = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || DEFAULT_EMBEDDING_DIMENSIONS,
    allowDevFallback = process.env.NODE_ENV === "production"
        ? process.env.ALLOW_RAG_DEV_FALLBACK === "true"
        : process.env.ALLOW_RAG_DEV_FALLBACK !== "false",
    chunkStore = defaultChunkStore,
    embedder = generateEmbeddings,
} = {}) => {
    const cleanedQuery = cleanText(query);
    if (!cleanedQuery) {
        return {
            chunks: [],
            contextText: "",
            sources: [],
            retrievalMode: "skipped_empty_query",
        };
    }

    const scope = evaluatePrescriptoScope(cleanedQuery);
    if (!scope.allowed) {
        return {
            chunks: [],
            contextText: "",
            sources: [],
            retrievalMode: "skipped_out_of_scope",
        };
    }

    const validSourceTypes = Array.isArray(sourceTypes)
        ? sourceTypes.filter((t) => KNOWLEDGE_SOURCE_TYPES.includes(t))
        : null;

    const [queryVector] = await embedder({
        texts: [cleanedQuery],
        taskType: "RETRIEVAL_QUERY",
        model: embeddingModel,
        dimensions,
    });

    let rawResults = [];
    let retrievalMode = "atlas_vector_search";

    try {
        rawResults = await chunkStore.vectorSearch({
            queryVector,
            indexName,
            topK,
            sourceTypes: validSourceTypes,
        });
    } catch (error) {
        if (!allowDevFallback || !isVectorSearchUnavailableError(error)) {
            throw error;
        }

        if (!devFallbackWarned) {
            console.warn(
                `[DEV FALLBACK] MongoDB Atlas Vector Search index "${indexName}" is unavailable; using development cosine fallback over stored chunks.`
            );
            devFallbackWarned = true;
        }

        retrievalMode = "dev_cosine_fallback";
        const candidates = await chunkStore.listChunksForDevFallback({
            sourceTypes: validSourceTypes,
            dimensions,
        });

        rawResults = candidates
            .map((doc) => ({
                sourceId: doc.sourceId,
                chunkId: doc.chunkId,
                sourceType: doc.sourceType,
                title: doc.title,
                content: extractChunkText(doc),
                category: doc.category,
                metadata: doc.metadata,
                chunkIndex: doc.chunkIndex,
                score: cosineSimilarity(queryVector, doc.embedding),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    }

    const filtered = rawResults
        .filter(
            (item) =>
                item &&
                KNOWLEDGE_SOURCE_TYPES.includes(item.sourceType) &&
                typeof item.score === "number" &&
                item.score >= minScore &&
                extractChunkText(item).length > 0
        )
        .map((item) => ({
            ...item,
            content: extractChunkText(item),
        }));

    const { contextText, sources } = formatRagContext(filtered);

    console.info("[RAG_DIAGNOSTIC]", {
        indexName,
        retrievalMode,
        embeddingModel,
        queryEmbeddingDimensions: queryVector?.length || 0,
        rawRetrievedCount: rawResults.length,
        filteredChunkCount: filtered.length,
        minScore,
        retrievedChunks: filtered.map((c) => ({
            chunkId: c.chunkId || c.sourceId || null,
            sourceId: c.sourceId || null,
            sourceType: c.sourceType,
            title: c.title,
            score: Number((c.score ?? 0).toFixed(4)),
            contentLength: extractChunkText(c).length,
        })),
        contextChars: contextText.length,
    });

    return {
        chunks: filtered,
        contextText,
        sources,
        retrievalMode,
    };
};

const hasValidStoredEmbedding = (doc, embeddingModel, dimensions) =>
    Array.isArray(doc?.embedding) &&
    doc.embedding.length === dimensions &&
    doc.embedding.every((val) => typeof val === "number" && Number.isFinite(val)) &&
    doc.dimensions === dimensions &&
    doc.embeddingModel === embeddingModel;

/**
 * Idempotently regenerates missing or mismatched embedding vectors on existing
 * knowledgechunks documents in place without modifying content or metadata.
 */
export const repairExistingKnowledgeEmbeddings = async ({
    embeddingModel = process.env.GEMINI_EMBEDDING_MODEL || DEFAULT_EMBEDDING_MODEL,
    dimensions = Number(process.env.GEMINI_EMBEDDING_DIMENSIONS) || DEFAULT_EMBEDDING_DIMENSIONS,
    force = false,
    chunkStore = defaultChunkStore,
    embedder = generateEmbeddings,
} = {}) => {
    const docs = await chunkStore.findAllChunks();
    const summary = {
        total: docs.length,
        repaired: 0,
        skipped: 0,
        errors: [],
    };

    const pending = [];
    for (const doc of docs) {
        if (!force && hasValidStoredEmbedding(doc, embeddingModel, dimensions)) {
            summary.skipped += 1;
            continue;
        }

        const embedInput = [cleanText(doc.title), extractChunkText(doc)]
            .filter(Boolean)
            .join("\n\n");

        if (!embedInput) {
            summary.errors.push(`Skipped empty chunk ${doc.sourceId || doc._id}`);
            continue;
        }

        pending.push({ doc, embedInput });
    }

    for (let i = 0; i < pending.length; i += MAX_EMBED_BATCH_SIZE) {
        const batch = pending.slice(i, i + MAX_EMBED_BATCH_SIZE);
        const vectors = await embedder({
            texts: batch.map((item) => item.embedInput),
            taskType: "RETRIEVAL_DOCUMENT",
            model: embeddingModel,
            dimensions,
        });

        if (!Array.isArray(vectors) || vectors.length !== batch.length) {
            throw new Error(
                `Repair embedding batch count mismatch: expected ${batch.length}, got ${vectors?.length ?? 0}.`
            );
        }

        for (let j = 0; j < batch.length; j += 1) {
            const validated = validateEmbeddingVector(vectors[j], dimensions);
            await chunkStore.updateChunkEmbedding(batch[j].doc._id, {
                embedding: validated,
                embeddingModel,
                dimensions,
            });
            summary.repaired += 1;
        }
    }

    return summary;
};
