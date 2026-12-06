import express from "express";
import cors from "cors";
import "dotenv/config";
import connectDB from "./config/mongodb.js";
import connectCloudinary from "./config/cloudinary.js";
import userRouter from "./routes/userRoute.js";
import doctorRouter from "./routes/doctorRoute.js";
import adminRouter from "./routes/adminRoute.js";
import aiRouter from "./routes/aiRoute.js";

// App config
const app = express();
const port = process.env.PORT || 4000;

app.disable("x-powered-by");

// Connect to database and Cloudinary
connectDB();
connectCloudinary();

// Security headers
app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    next();
});

// Middlewares
app.use(express.json({ limit: "256kb" }));

const defaultOrigins = ["http://localhost:5173","http://localhost:5174", "http://localhost:5175","https://prescripto-ai-powered-frontend.onrender.com","https://prescripto-ai-powered-admin.onrender.com"];
const envOrigins = [process.env.FRONTEND_URL, process.env.ADMIN_URL]
    .filter((u) => typeof u === "string" && u.trim())
    .map((u) => u.trim());
const allowedOrigins = Array.from(new Set([...defaultOrigins, ...envOrigins]));

app.use(
    cors({
        origin: allowedOrigins,
        credentials: true,
    })
);

// API endpoints
app.use("/api/user", userRouter);
app.use("/api/admin", adminRouter);
app.use("/api/doctor", doctorRouter);
app.use("/api/ai", aiRouter);

// Test API
app.get("/", (req, res) => {
    res.send("API Working");
});

// Safe JSON syntax and unhandled error handler (prevents leaking stack traces)
app.use((err, _req, res, _next) => {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({
            success: false,
            message: "Invalid JSON payload.",
        });
    }
    console.error("Unhandled server error:", err?.message || "Unknown error");
    return res.status(err?.statusCode || 500).json({
        success: false,
        message: "Internal server error.",
    });
});

// Start server
app.listen(port, () => {
    console.log(`Server started on PORT:${port}`);
});
