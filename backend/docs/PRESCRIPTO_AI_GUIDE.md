# Prescripto AI — Architecture, Setup & Deployment Guide

## 1. AI Architecture Overview
Prescripto AI is integrated directly into the existing Prescripto MERN application:
- **Backend (`backend/`)**: Express REST + SSE endpoints mounted at `/api/ai`, powered by `@google/genai`, MongoDB/Mongoose, and existing JWT auth.
- **Patient Frontend (`frontend/`)**:
  - Floating `ChatWidget` (`src/components/ChatWidget.jsx`) available across all pages.
  - Full-page `AiAssistant` (`src/pages/AiAssistant.jsx`, route `/ai-assistant`) with conversation sidebar.
  - Shared `usePrescriptoStreamChat` hook, `ActionConfirmationCard`, and `ChatSources`.

### Authentication & Isolation
- Patient AI routes use `middleware/authAiUser.js`, verifying `req.headers.token` (`JWT_SECRET`) and setting `req.userId` (works for `GET`, `POST`, `PATCH`, `DELETE`, and SSE without relying on `req.body`).
- Admin RAG ingestion (`POST /api/ai/rag/ingest`) uses existing `middleware/authAdmin.js` (`req.headers.atoken`).
- Existing `authUser.js`, `authDoctor.js`, and payment verification routes remain untouched.

## 2. Gemini Configuration
- **SDK**: `@google/genai` (backend only; `GEMINI_API_KEY` is never exposed to `frontend/` or `admin/`).
- **Chat Model**: `GEMINI_MODEL=gemini-2.5-flash` (default).
- **Timeout Guard**: `GEMINI_REQUEST_TIMEOUT_MS=30000` aborts stalled requests cleanly.
- **History Bounding**: `MAX_HISTORY_MESSAGES=12` keeps token usage predictable.

## 3. RAG & MongoDB Atlas Vector Search
- **Embedding Model**: `gemini-embedding-001` with `outputDimensionality: 768`, L2-normalized and validated in `services/ragService.js`.
- **Storage**: `knowledgechunks` collection (`models/knowledgeChunkModel.js`) with unique `{ sourceId, chunkIndex }` index and SHA-256 `contentHash` deduplication.
- **Atlas Vector Search Index (`prescripto_vector_index` on `knowledgechunks`)**:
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
- **Production vs Development Fallback**: When `NODE_ENV=production`, silent cosine fallback is disabled unless `ALLOW_RAG_DEV_FALLBACK=true` is explicitly set.
- **Ingestion**:
  ```powershell
  cd backend
  node scripts/ingestKnowledge.js
  ```
  Indexes verified platform documentation (`data/prescriptoKnowledge.js`) and sanitized public doctor fields (never passwords, emails, or patient data).

## 4. Agentic Function Calling & Confirmed Writes
Allowlisted tools (`services/agentTools.js`):
1. `searchDoctors` — read-only search over public doctor profiles.
2. `checkDoctorAvailability` — computes live 30-min slots (`10:00 AM`–`08:30 PM`, 7-day rolling window) from `doctor.slots_booked`.
3. `getMyAppointments` — reads appointments scoped strictly to verified `req.userId`.
4. `prepareAppointmentBooking` — validates slot & creates a one-time `pendingAction` confirmation card (no DB write).
5. `prepareAppointmentCancellation` — verifies ownership & status and creates a one-time `pendingAction` confirmation card (no DB write).

### Booking & Cancellation Confirmation Security
- `POST /api/ai/confirm-action` validates `{ confirmationId, decision }`, rejects unexpected payload keys, verifies `req.userId` ownership, checks `expiresAt` (`410` if expired), and claims an atomic one-time `pending → processing` lock (`409` on replay).
- Executes shared `executeBookAppointment` / `executeCancelAppointment` (`services/appointmentService.js`), also used by `userController.js`.
- `executeBookAppointment` reserves the doctor slot atomically (`findOneAndUpdate`) and rolls back the slot with retry + structured non-PII logging if appointment creation fails.

## 5. API Endpoints (`/api/ai`)
- `POST /api/ai/chat` — Non-streaming RAG + agentic chat (`authAiUser`, rate-limited)
- `POST /api/ai/chat/stream` — SSE streaming (`meta`, `tool_status`, `token`, `confirmation_required`, `done`, `error`) (`authAiUser`, rate-limited)
- `POST /api/ai/confirm-action` — Explicit booking/cancellation confirmation (`authAiUser`, rate-limited)
- `GET /api/ai/conversations` — List user's conversations (`authAiUser`)
- `POST /api/ai/conversations` — Create conversation (`authAiUser`)
- `GET /api/ai/conversations/:id` — Load conversation (`authAiUser`)
- `PATCH /api/ai/conversations/:id` — Rename conversation (`authAiUser`)
- `DELETE /api/ai/conversations/:id` — Delete conversation (`authAiUser`)
- `POST /api/ai/rag/ingest` — Admin RAG refresh (`authAdmin`, rate-limited)

## 6. Local Development & Testing
```powershell
# Backend tests (all Phases 1–7)
cd backend
npm.cmd test

# Run services
cd backend && npm.cmd run server
cd frontend && npm.cmd run dev
cd admin && npm.cmd run dev
```

## 7. Production Deployment Notes
- Set `NODE_ENV=production`, `FRONTEND_URL`, `ADMIN_URL`, `MONGODB_URI`, `JWT_SECRET`, and `GEMINI_API_KEY` on the backend host.
- Ensure MongoDB Atlas Vector Search index `prescripto_vector_index` is **Active** before enabling traffic, and run `node scripts/ingestKnowledge.js`.
- **Rate Limiting**: `middleware/aiRateLimit.js` uses an in-memory Map suitable for a single Node instance. If scaling across multiple backend instances, replace `createRateLimiter` with a shared Redis-backed store.

## 8. Verification Scope & Limitations
- **Verified with automated tests (mocked external services)**: Auth middleware, rate limiting, conversation CRUD & isolation, SSE framing/abort/timeout, RAG chunking/dimensions/fallback/injection hardening, tool allowlist & iteration limits, confirmation replay/expiry/race protection, rollback recovery, and `vite build` for `frontend` & `admin`.
- **Requires live credentials for manual E2E verification**: Live Gemini API streaming/embeddings (`GEMINI_API_KEY`), live Atlas `$vectorSearch` (`MONGODB_URI` + active index), and live Razorpay/Stripe checkout callbacks.
