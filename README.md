# 🏥 Prescripto AI – AI-Powered Doctor Appointment Booking Platform

Prescripto AI is a full-stack healthcare appointment booking platform enhanced with **Generative AI, Retrieval-Augmented Generation (RAG), and Agentic AI**.

The platform allows patients to discover doctors, check availability, book appointments, and manage their appointments. It also features an AI-powered conversational assistant that understands platform-related queries and helps users interact with appointment services through natural language.

## LIVE: https://prescripto-ai-powered-frontend.onrender.com/

## ✨ Key Features

### 👨‍⚕️ Doctor Appointment Platform
- Browse doctors based on specialities.
- View doctor profiles, experience, and consultation fees.
- Check available appointment slots.
- Book and cancel appointments.
- Manage upcoming appointments.
- Online payment integration.
- Separate dashboards for patients, doctors, and administrators.

### 🤖 AI-Powered Chatbot
- Integrated Gemini AI for natural language conversations.
- Answers Prescripto-related questions.
- Maintains persistent conversation history using MongoDB.
- Supports real-time streaming responses using Server-Sent Events (SSE).
- Provides contextual answers using the platform knowledge base.

### 🧠 Retrieval-Augmented Generation (RAG)
- Retrieves relevant information from Prescripto documentation.
- Uses Gemini Embeddings for semantic search.
- Stores knowledge chunks and embeddings in MongoDB.
- Uses MongoDB Atlas Vector Search for similarity-based retrieval.
- Provides relevant knowledge context to Gemini before generating responses.
- Supports source references for retrieved information.

### ⚡ Agentic AI – Appointment Assistant
The AI assistant can interact with backend services through controlled function calling.

Available capabilities include:
- Search doctors by speciality.
- Check doctor availability.
- Retrieve the user's appointments.
- Prepare appointment booking requests.
- Prepare appointment cancellation requests.
- Ask for explicit user confirmation before executing booking or cancellation actions.

**Security:** Appointment operations are validated on the backend. User ownership, appointment availability, and confirmation are checked before execution.

## 🛠️ Tech Stack

| Category | Technologies |
|---|---|
| Frontend | React.js, Tailwind CSS, Vite |
| Backend | Node.js, Express.js |
| Database | MongoDB, Mongoose |
| Authentication | JWT, bcrypt |
| AI / LLM | Google Gemini API |
| RAG | Gemini Embeddings, MongoDB Atlas Vector Search |
| AI Agent | Gemini Function Calling |
| Streaming | Server-Sent Events (SSE) |
| Payments | Razorpay / Stripe |
| Image Storage | Cloudinary |
| API Communication | Axios |

## 🏗️ Project Architecture

The application is organized into three independently deployable parts:

```text
Prescripto-AI/
│
├── frontend/                 # Patient application
│
├── admin/                    # Admin and doctor panel
│
└── backend/                  # Express API server
    │
    ├── config/
    ├── controllers/
    ├── middleware/
    ├── models/
    ├── routes/
    ├── services/
    │   ├── AI chatbot services
    │   ├── RAG retrieval services
    │   └── Agentic AI tools
    │
    └── scripts/
        └── ingestKnowledge.js
```

*Folder names may vary depending on the current implementation.*

## 🔄 How the AI System Works

### 1. AI Chatbot Workflow

```text
User Message
     |
     v
Backend API
     |
     v
Gemini AI
     |
     v
RAG Retrieval
     |
     v
MongoDB Atlas Vector Search
     |
     v
Relevant Knowledge Chunks
     |
     v
Gemini Generates Response
     |
     v
Response Stream to User
```

### 2. Agentic AI Workflow

```text
User Request
     |
     v
Gemini AI Agent
     |
     v
Intent Understanding
     |
     v
Backend Function Calling
     |
     +----------------------+
     |          |           |
     v          v           v
  Search    Check         Get My
  Doctors   Availability  Appointments
     |
     v
Prepare Booking / Cancellation
     |
     v
User Confirmation
     |
     v
Backend Validation
     |
     v
Execute Action
```

## 🔐 Security Features

- JWT-based authentication.
- Role-based access control.
- Protected backend API routes.
- Password hashing using bcrypt.
- User-specific conversation access.
- Server-side validation of appointment actions.
- Confirmation-based booking and cancellation.
- API credentials stored in backend environment variables.

## ⚙️ Installation and Setup

### Prerequisites

- Node.js and npm
- MongoDB Atlas account
- Google Gemini API key
- Cloudinary account
- Payment gateway credentials (if enabling online payments)

### 1. Clone the Repository

```bash
git clone https://github.com/Sanjay5734/Prescripto.git

cd Prescripto/prescripto-full-stack
```

### 2. Install Dependencies

Install dependencies separately in the frontend, admin, and backend directories:

```bash
cd frontend
npm install

cd ../admin
npm install

cd ../backend
npm install
```

### 3. Configure Environment Variables

Create a `.env` file inside the backend directory.

Example configuration:

```env
PORT=4000
MONGODB_URI=your_mongodb_connection_string

JWT_SECRET=your_jwt_secret

CLOUDINARY_NAME=your_cloudinary_name
CLOUDINARY_API_KEY=your_cloudinary_api_key
CLOUDINARY_SECRET_KEY=your_cloudinary_api_secret

GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=your_configured_gemini_model

# Add payment gateway credentials
# according to your existing backend configuration
```

Use the exact environment variable names expected by your backend configuration.

Never commit your `.env` file or expose API credentials.

### 4. Run the Application

Start the backend:

```bash
cd backend
npm run server
```

Start the patient frontend in another terminal:

```bash
cd frontend
npm run dev
```

Start the admin application:

```bash
cd admin
npm run dev
```

Check the `scripts` section of each `package.json` if your local commands differ.

## 🗄️ Database Collections

The application uses MongoDB collections including:

- `users` – Patient information and authentication.
- `doctors` – Doctor profiles and availability.
- `appointments` – Appointment records.
- `conversations` – AI conversation history.
- `chatsessions` – Chat session information.
- `knowledgechunks` – RAG knowledge documents and embeddings.
- `pendingactions` – Pending appointment confirmation actions.

## 🧪 AI Capabilities

| Feature | Implementation |
|---|---|
| Conversational AI | Google Gemini |
| Semantic Embeddings | Gemini Embedding API |
| Knowledge Retrieval | MongoDB Atlas Vector Search |
| Contextual Responses | RAG |
| AI Function Calling | Gemini Function Calling |
| Conversation Persistence | MongoDB |
| Real-time Responses | SSE |
| Appointment Actions | Backend tools with confirmation |

## 🔮 Future Enhancements

- More advanced AI-powered appointment recommendations.
- Improved contextual memory.
- Enhanced doctor discovery.
- Multilingual conversational support.
- Advanced healthcare workflow automation.

## ⚠️ Disclaimer

Prescripto AI is an appointment management and informational platform. Its AI assistant is designed to help users navigate platform features and appointment services. It is not a substitute for professional medical advice, diagnosis, or treatment.

## 👨‍💻 Author

**Sanjay Kumar**

- GitHub: [@Sanjay5734](https://github.com/Sanjay5734)

---

⭐ If you find this project interesting, consider giving the repository a star!
