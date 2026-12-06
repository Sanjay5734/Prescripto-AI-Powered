import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import authUser from "../middleware/authUser.js";
import upload from "../middleware/multer.js";
import connectCloudinary, { getCloudinaryDiagnosticStatus } from "../config/cloudinary.js";
import { createUpdateProfileHandler } from "../services/profileService.js";
import {
    prepareMarkdownForDisplay,
    sanitizeMarkdownUrl,
} from "../../frontend/src/utils/markdownStreaming.js";
import {
    formatProfileDobDisplay,
    getTodayLocalIso,
    isValidCalendarIsoDate,
    normalizeDobForSave,
    toDateInputValue,
} from "../../frontend/src/utils/profileDate.js";

test("prepareMarkdownForDisplay and sanitizeMarkdownUrl handle streaming tokens and unsafe links safely", () => {
    const completed =
        "We have three Dermatologists available on Prescripto:\n\n1. **Sarah Patel** (Fee: $30, 1 Year Experience)\n2. **Dr. Ava Mitchell** (Fee: $30, 1 Year Experience)";
    assert.equal(prepareMarkdownForDisplay(completed, { isStreaming: false }), completed);

    // Partial streaming bold token closes cleanly without duplicating markers
    assert.equal(
        prepareMarkdownForDisplay("1. **Dr. Sarah", { isStreaming: true }),
        "1. **Dr. Sarah**"
    );
    // Trailing bare ** without text yet is suppressed mid-stream
    assert.equal(
        prepareMarkdownForDisplay("1. **", { isStreaming: true }),
        "1. "
    );
    // Partial inline code and fenced block close cleanly while streaming
    assert.equal(
        prepareMarkdownForDisplay("Check `/appointments", { isStreaming: true }),
        "Check `/appointments`"
    );
    assert.equal(
        prepareMarkdownForDisplay("```json\n{\"ok\":true}", { isStreaming: true }),
        "```json\n{\"ok\":true}\n```"
    );

    // Link sanitization
    assert.equal(sanitizeMarkdownUrl("https://prescripto.example/doctors"), "https://prescripto.example/doctors");
    assert.equal(sanitizeMarkdownUrl("/doctors/Dermatologist"), "/doctors/Dermatologist");
    assert.equal(sanitizeMarkdownUrl("mailto:support@prescripto.com"), "mailto:support@prescripto.com");
    assert.equal(sanitizeMarkdownUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>"), "");
    assert.equal(sanitizeMarkdownUrl("//evil.example"), "");
});

test("profileDate utilities never return 'Not Selected' or invalid strings to HTML date inputs", () => {
    assert.equal(toDateInputValue("Not Selected"), "");
    assert.equal(toDateInputValue("not selected"), "");
    assert.equal(toDateInputValue(""), "");
    assert.equal(toDateInputValue(null), "");
    assert.equal(toDateInputValue(undefined), "");
    assert.equal(toDateInputValue("Invalid Date"), "");
    assert.equal(toDateInputValue("2026-02-30"), "");
    assert.equal(toDateInputValue("2006-08-04"), "2006-08-04");
    assert.equal(toDateInputValue("6_12_2026"), "2026-12-06");

    assert.equal(isValidCalendarIsoDate("2024-02-29"), true);
    assert.equal(isValidCalendarIsoDate("2025-02-29"), false);

    assert.equal(formatProfileDobDisplay("Not Selected"), "Not Selected");
    assert.equal(formatProfileDobDisplay(""), "Not Selected");
    assert.equal(formatProfileDobDisplay("2006-08-04"), "2006-08-04");

    assert.equal(normalizeDobForSave(""), "Not Selected");
    assert.equal(normalizeDobForSave("2006-08-04"), "2006-08-04");

    assert.match(getTodayLocalIso(new Date(2026, 11, 6, 23, 55)), /^2026-12-06$/);
});

test("updateProfile uploads valid image, preserves profile data, rejects invalid files, and stays atomic on upload failure", async () => {
    process.env.JWT_SECRET = "profile-test-secret";
    const userId = "6a874b41658c566dea7c9902";
    const token = jwt.sign({ id: userId }, process.env.JWT_SECRET);

    const dbUser = {
        _id: userId,
        name: "Sanjay Kumar",
        email: "sanjay@example.com",
        phone: "9100458956",
        address: { line1: "123 Main St", line2: "Bengaluru" },
        gender: "Male",
        dob: "2006-08-04",
        image: "https://res.cloudinary.com/demo/image/upload/old.png",
    };

    const fakeUserStore = {
        findById() {
            return {
                async select() {
                    return structuredClone(dbUser);
                },
            };
        },
        findByIdAndUpdate(_id, payload) {
            Object.assign(dbUser, payload);
            return {
                async select() {
                    return structuredClone(dbUser);
                },
            };
        },
    };

    let uploadBehavior = "ok";
    const uploadedTempFiles = [];

    const updateHandler = createUpdateProfileHandler({
        userStore: fakeUserStore,
        uploadImage: async (filePath) => {
            uploadedTempFiles.push(filePath);
            if (uploadBehavior === "forbidden") {
                const err = new Error("Server returned unexpected status code - 403");
                err.http_code = 403;
                err.name = "UnexpectedResponse";
                throw err;
            }
            return { secure_url: "https://res.cloudinary.com/demo/image/upload/new-avatar.png" };
        },
    });

    const uploadMiddleware = (req, res, next) => {
        upload.single("image")(req, res, (err) => {
            if (err) {
                return res.status(400).json({ success: false, message: err.message });
            }
            return next();
        });
    };

    const app = express();
    app.use(express.json());
    app.post("/api/user/update-profile", authUser, uploadMiddleware, updateHandler);

    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/api/user/update-profile`;

    try {
        const pngBytes = Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
            "base64"
        );

        // 1. Unauthenticated request rejected before touching multer/disk
        const unauthFd = new FormData();
        unauthFd.append("image", new Blob([pngBytes], { type: "image/png" }), "avatar.png");
        const unauthRes = await fetch(url, { method: "POST", body: unauthFd });
        const unauthJson = await unauthRes.json();
        assert.equal(unauthJson.success, false);
        assert.equal(uploadedTempFiles.length, 0);

        // 2. Invalid MIME type rejected cleanly with 400
        const badTypeFd = new FormData();
        badTypeFd.append("image", new Blob(["not an image"], { type: "text/plain" }), "bad.txt");
        const badTypeRes = await fetch(url, { method: "POST", headers: { token }, body: badTypeFd });
        assert.equal(badTypeRes.status, 400);
        const badTypeJson = await badTypeRes.json();
        assert.equal(badTypeJson.success, false);
        assert.match(badTypeJson.message, /Unsupported image format/i);

        // 3. Upload failure (403) does not mutate existing user profile data and removes temp file
        uploadBehavior = "forbidden";
        const failFd = new FormData();
        failFd.append("name", "Should Not Persist");
        failFd.append("image", new Blob([pngBytes], { type: "image/png" }), "avatar.png");
        const failRes = await fetch(url, { method: "POST", headers: { token }, body: failFd });
        assert.equal(failRes.status, 502);
        const failJson = await failRes.json();
        assert.equal(failJson.success, false);
        assert.match(failJson.message, /Cloudinary rejected the request/i);
        assert.equal(dbUser.name, "Sanjay Kumar");
        assert.equal(dbUser.image, "https://res.cloudinary.com/demo/image/upload/old.png");

        // Temp file cleaned up
        const failedTmp = uploadedTempFiles[uploadedTempFiles.length - 1];
        await assert.rejects(() => fs.stat(failedTmp));

        // 4. Successful image-only update saves URL, preserves existing fields, and returns updated userData
        uploadBehavior = "ok";
        const okFd = new FormData();
        okFd.append("image", new Blob([pngBytes], { type: "image/png" }), "avatar.png");
        const okRes = await fetch(url, { method: "POST", headers: { token }, body: okFd });
        assert.equal(okRes.status, 200);
        const okJson = await okRes.json();
        assert.equal(okJson.success, true);
        assert.equal(okJson.userData.image, "https://res.cloudinary.com/demo/image/upload/new-avatar.png");
        assert.equal(okJson.userData.name, "Sanjay Kumar");
        assert.equal(okJson.userData.dob, "2006-08-04");
        assert.deepEqual(okJson.userData.address, { line1: "123 Main St", line2: "Bengaluru" });

        // Temp file cleaned up
        const okTmp = uploadedTempFiles[uploadedTempFiles.length - 1];
        await assert.rejects(() => fs.stat(okTmp));
        assert.ok(path.dirname(okTmp).toLowerCase().includes(os.tmpdir().toLowerCase()));
    } finally {
        server.closeAllConnections?.();
        await new Promise((r) => server.close(r));
    }
});

test("connectCloudinary and getCloudinaryDiagnosticStatus verify credentials safely without exposing secrets", async () => {
    const prevName = process.env.CLOUDINARY_NAME;
    const prevKey = process.env.CLOUDINARY_API_KEY;
    const prevSecret = process.env.CLOUDINARY_SECRET_KEY;

    try {
        process.env.CLOUDINARY_NAME = "demo_cloud";
        process.env.CLOUDINARY_API_KEY = "123456789012345";
        process.env.CLOUDINARY_SECRET_KEY = "super-secret-value-xyz";

        const diag = await connectCloudinary();
        const status = getCloudinaryDiagnosticStatus();
        const serialized = JSON.stringify({ diag, status });

        assert.equal(diag.env.CLOUDINARY_NAME, true);
        assert.equal(diag.env.CLOUDINARY_API_KEY, true);
        assert.equal(diag.env.CLOUDINARY_SECRET_KEY, true);
        assert.equal(diag.sdk.cloudNameConfigured, true);
        assert.equal(diag.sdk.apiKeyConfigured, true);
        assert.equal(diag.sdk.apiSecretConfigured, true);
        assert.equal(diag.sdk.secure, true);
        assert.doesNotMatch(serialized, /demo_cloud|123456789012345|super-secret-value-xyz/);
    } finally {
        process.env.CLOUDINARY_NAME = prevName;
        process.env.CLOUDINARY_API_KEY = prevKey;
        process.env.CLOUDINARY_SECRET_KEY = prevSecret;
        await connectCloudinary();
    }
});
