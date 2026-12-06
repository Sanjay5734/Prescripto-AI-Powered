import test from "node:test";
import assert from "node:assert/strict";
import knowledgeChunkModel, {
    KNOWLEDGE_SOURCE_TYPES,
} from "../models/knowledgeChunkModel.js";
import {
    formatRagContext,
    repairExistingKnowledgeEmbeddings,
    retrieveRelevantContext,
} from "../services/ragService.js";

const makeNormalizedVec = (dim = 768, hotIndex = 0) => {
    const vec = Array(dim).fill(0);
    vec[hotIndex] = 1;
    return vec;
};

test("KNOWLEDGE_SOURCE_TYPES and formatRagContext support existing 'doctor' sourceType", () => {
    assert.ok(KNOWLEDGE_SOURCE_TYPES.includes("doctor"));
    assert.ok(KNOWLEDGE_SOURCE_TYPES.includes("doctor_profile"));

    const docChunks = [
        {
            sourceId: "6a8744a5658c566dea7c98d1",
            sourceType: "doctor",
            title: "Dr. Richard James (General physician)",
            content: "Dr. Richard James specializes in General physician.",
            metadata: { speciality: "General physician" },
            score: 0.9123,
        },
    ];

    const formatted = formatRagContext(docChunks);
    assert.match(formatted.contextText, /CURRENT_PUBLIC_DOCTOR_RECORD/);
    assert.match(formatted.contextText, /Dr\. Richard James/);
    assert.equal(formatted.sources.length, 1);
    assert.equal(formatted.sources[0].sourceType, "doctor");
    assert.equal(formatted.sources[0].title, "Dr. Richard James (General physician)");
});

test("retrieveRelevantContext accepts 'doctor' chunks when filtering sourceTypes or using fallback", async () => {
    const targetVec = makeNormalizedVec(768, 4);

    const res = await retrieveRelevantContext({
        query: "Tell me about Dr. Richard James",
        dimensions: 768,
        minScore: 0.5,
        embedder: async () => [targetVec],
        chunkStore: {
            async vectorSearch() {
                return [
                    {
                        sourceId: "doc-1",
                        sourceType: "doctor",
                        title: "Dr. Richard James (General physician)",
                        content: "MBBS, 4 Years experience, fee $50.",
                        metadata: { speciality: "General physician" },
                        score: 0.88,
                    },
                ];
            },
            async listChunksForDevFallback() {
                return [];
            },
        },
    });

    assert.equal(res.retrievalMode, "atlas_vector_search");
    assert.equal(res.chunks.length, 1);
    assert.equal(res.sources.length, 1);
    assert.equal(res.sources[0].sourceType, "doctor");
});

test("repairExistingKnowledgeEmbeddings repairs 3-dim chunks in place and skips valid chunks idempotently", async () => {
    const validVec = makeNormalizedVec(768, 2);
    const docs = [
        {
            _id: "id-1",
            sourceId: "faq-about-prescripto",
            sourceType: "faq",
            title: "About Prescripto",
            content: "Prescripto helps patients book doctor appointments.",
            metadata: { category: "platform" },
            embedding: [0, 1, 0],
            embeddingModel: undefined,
            dimensions: undefined,
        },
        {
            _id: "id-2",
            sourceId: "faq-already-valid",
            sourceType: "faq",
            title: "Valid Chunk",
            content: "Already has a valid 768-dim embedding.",
            metadata: { category: "platform" },
            embedding: validVec,
            embeddingModel: "gemini-embedding-001",
            dimensions: 768,
        },
    ];

    const updatedCalls = [];
    let embedCalls = 0;

    const fakeStore = {
        async findAllChunks() {
            return docs.map((d) => ({ ...d }));
        },
        async updateChunkEmbedding(id, patch) {
            updatedCalls.push({ id, patch });
            const target = docs.find((d) => d._id === id);
            Object.assign(target, patch);
        },
    };

    const fakeEmbedder = async ({ texts, taskType, model, dimensions }) => {
        embedCalls += 1;
        assert.equal(taskType, "RETRIEVAL_DOCUMENT");
        assert.equal(model, "gemini-embedding-001");
        assert.equal(dimensions, 768);
        assert.equal(texts.length, 1);
        assert.match(texts[0], /About Prescripto/);
        return [makeNormalizedVec(768, 9)];
    };

    const first = await repairExistingKnowledgeEmbeddings({
        chunkStore: fakeStore,
        embedder: fakeEmbedder,
    });

    assert.deepEqual(first, {
        total: 2,
        repaired: 1,
        skipped: 1,
        errors: [],
    });
    assert.equal(embedCalls, 1);
    assert.equal(updatedCalls.length, 1);
    assert.deepEqual(Object.keys(updatedCalls[0].patch).sort(), [
        "dimensions",
        "embedding",
        "embeddingModel",
    ]);
    assert.equal(docs[0].embedding.length, 768);
    assert.equal(docs[0].dimensions, 768);
    assert.equal(docs[0].embeddingModel, "gemini-embedding-001");
    assert.deepEqual(docs[0].metadata, { category: "platform" });

    // Second run must skip both without calling embedder
    const second = await repairExistingKnowledgeEmbeddings({
        chunkStore: fakeStore,
        embedder: fakeEmbedder,
    });
    assert.deepEqual(second, {
        total: 2,
        repaired: 0,
        skipped: 2,
        errors: [],
    });
    assert.equal(embedCalls, 1);
});

test("repairExistingKnowledgeEmbeddings rejects non-768 or non-finite vectors", async () => {
    const fakeStore = {
        async findAllChunks() {
            return [
                {
                    _id: "id-bad",
                    sourceId: "faq-bad",
                    sourceType: "faq",
                    title: "Bad",
                    content: "Some content",
                    embedding: [1, 0, 0],
                },
            ];
        },
        async updateChunkEmbedding() {
            throw new Error("Should not persist invalid vector");
        },
    };

    await assert.rejects(
        () =>
            repairExistingKnowledgeEmbeddings({
                chunkStore: fakeStore,
                embedder: async () => [[0.1, 0.2, 0.3]],
            }),
        /dimension mismatch/i
    );

    const vecWithNaN = makeNormalizedVec(768, 0);
    vecWithNaN[5] = Number.NaN;

    await assert.rejects(
        () =>
            repairExistingKnowledgeEmbeddings({
                chunkStore: fakeStore,
                embedder: async () => [vecWithNaN],
            }),
        /non-finite/i
    );

    assert.equal(knowledgeChunkModel.collection.collectionName, "knowledgechunks");
});

test("formatRagContext, retrieveRelevantContext, and repair handle legacy 'text' and 'category' fields", async () => {
    const legacyDoc = {
        _id: "id-legacy-1",
        sourceId: "faq-about-prescripto",
        chunkId: "faq-about-prescripto#0",
        sourceType: "faq",
        category: "Platform Overview",
        title: "About Prescripto",
        text: "Patients can browse trusted specialists, check live 30-minute availability slots, book appointments online.",
        embedding: [0, 1, 0],
    };

    const capturedEmbedInputs = [];
    await repairExistingKnowledgeEmbeddings({
        chunkStore: {
            async findAllChunks() {
                return [{ ...legacyDoc }];
            },
            async updateChunkEmbedding() {},
        },
        embedder: async ({ texts }) => {
            capturedEmbedInputs.push(...texts);
            return [makeNormalizedVec(768, 0)];
        },
    });
    assert.equal(capturedEmbedInputs.length, 1);
    assert.match(capturedEmbedInputs[0], /About Prescripto/);
    assert.match(capturedEmbedInputs[0], /30-minute availability slots/);

    const ragResult = await retrieveRelevantContext({
        query: "According to Prescripto's platform information, what is the appointment slot duration?",
        dimensions: 768,
        minScore: 0.5,
        embedder: async () => [makeNormalizedVec(768, 0)],
        chunkStore: {
            async vectorSearch() {
                return [{ ...legacyDoc, score: 0.89 }];
            },
            async listChunksForDevFallback() {
                return [];
            },
        },
    });

    assert.equal(ragResult.retrievalMode, "atlas_vector_search");
    assert.equal(ragResult.chunks.length, 1);
    assert.match(ragResult.chunks[0].content, /30-minute availability slots/);
    assert.match(ragResult.contextText, /30-minute availability slots/);
    assert.equal(ragResult.sources.length, 1);
    assert.equal(ragResult.sources[0].category, "Platform Overview");
    assert.equal(ragResult.sources[0].title, "About Prescripto");
});
