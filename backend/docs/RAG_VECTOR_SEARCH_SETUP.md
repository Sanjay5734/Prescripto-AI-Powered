# Prescripto AI — RAG & MongoDB Atlas Vector Search Setup

## 1. Embedding Model & Dimensions
- **Model**: `gemini-embedding-001` (via `@google/genai` `ai.models.embedContent`)
- **Output Dimensions**: `768` (configured via `outputDimensionality: 768` and L2-normalized in `services/ragService.js`)
- **Collection**: `knowledgechunks` (from `models/knowledgeChunkModel.js`)

## 2. Environment Variables (`backend/.env`)
```env
GEMINI_API_KEY=your_google_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash
GEMINI_EMBEDDING_MODEL=gemini-embedding-001
GEMINI_EMBEDDING_DIMENSIONS=768
ATLAS_VECTOR_INDEX_NAME=prescripto_vector_index
RAG_TOP_K=4
RAG_MIN_SCORE=0.55
ALLOW_RAG_DEV_FALLBACK=true
```

## 3. Create the MongoDB Atlas Vector Search Index
1. Open your MongoDB Atlas cluster → **Atlas Search** → **Create Search Index**.
2. Choose **JSON Editor** and select your database and collection **`knowledgechunks`**.
3. Set the index name to **`prescripto_vector_index`** (matching `ATLAS_VECTOR_INDEX_NAME`).
4. Paste this exact index definition:

```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 768,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "sourceType"
    }
  ]
}
```

5. Click **Create Search Index** and wait until the index status becomes **Active**.

## 4. Run Knowledge Ingestion
Run the idempotent ingestion script from `backend/`:
```powershell
cd "C:\Users\sanja\OneDrive\Documents\Desktop\Prescripto-AI\Prescripto\prescripto-full-stack\backend"
node scripts/ingestKnowledge.js
```
This chunks and embeds:
- Verified Prescripto platform documentation & FAQs (`platform_doc`, `faq`)
- Public fields from live MongoDB `doctors` records (`doctor_profile` — excluding passwords, emails, and private patient data)

Unchanged chunks are skipped via `contentHash`, and stale chunks for deleted doctors are removed automatically.

## 5. Refreshing Doctor Knowledge
Re-run `node scripts/ingestKnowledge.js` whenever doctors are added or updated, or trigger an authenticated admin refresh:
```http
POST /api/ai/rag/ingest
Headers: atoken: <admin_jwt>
```

## 6. Local Development Fallback & Testing
- If `prescripto_vector_index` is missing in Atlas or you are testing on local MongoDB without Atlas Search, `retrieveRelevantContext` logs a `[DEV FALLBACK]` warning and computes cosine similarity over stored chunks (up to 500 chunks) when `ALLOW_RAG_DEV_FALLBACK=true`.
- Set `ALLOW_RAG_DEV_FALLBACK=false` in production so missing Atlas Vector Search indexes fail loudly rather than falling back.
- Test automated RAG checks without live credentials:
  ```powershell
  npm.cmd test
  ```
