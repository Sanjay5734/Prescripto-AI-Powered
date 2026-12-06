import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import multer from "multer";

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
]);

export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

const MIME_TO_EXT = Object.freeze({
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
});

const storage = multer.diskStorage({
    destination: function (_req, _file, callback) {
        callback(null, os.tmpdir());
    },
    filename: function (_req, file, callback) {
        const ext = MIME_TO_EXT[file?.mimetype] || path.extname(file?.originalname || "").toLowerCase() || ".img";
        const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext) ? ext : ".img";
        callback(null, `prescripto-${Date.now()}-${crypto.randomUUID()}${safeExt}`);
    },
});

const fileFilter = (_req, file, callback) => {
    if (!file || !ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype)) {
        const err = new Error("Unsupported image format. Please upload a JPG, PNG, WebP, or GIF image.");
        err.code = "INVALID_IMAGE_TYPE";
        err.statusCode = 400;
        return callback(err, false);
    }
    return callback(null, true);
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: MAX_IMAGE_FILE_SIZE_BYTES,
    },
});

export default upload;
