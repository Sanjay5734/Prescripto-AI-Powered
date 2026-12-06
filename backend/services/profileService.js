import fs from "node:fs/promises";
import { v2 as cloudinary } from "cloudinary";
import userModel from "../models/userModel.js";
import { getCloudinaryDiagnosticStatus } from "../config/cloudinary.js";

const ISO_DOB_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const normalizeProfileDob = (rawDob, fallbackDob = "Not Selected") => {
    if (rawDob === undefined) {
        return fallbackDob || "Not Selected";
    }
    const trimmed = String(rawDob).trim();
    if (!trimmed || /^(not selected|undefined|null|n\/a|invalid date)$/i.test(trimmed)) {
        return "Not Selected";
    }
    const match = ISO_DOB_RE.exec(trimmed);
    if (!match) {
        return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const utc = new Date(Date.UTC(year, month - 1, day));
    if (
        utc.getUTCFullYear() !== year ||
        utc.getUTCMonth() !== month - 1 ||
        utc.getUTCDate() !== day
    ) {
        return null;
    }
    return trimmed;
};

export const parseProfileAddress = (rawAddress, fallbackAddress = { line1: "", line2: "" }) => {
    if (
        rawAddress === undefined ||
        rawAddress === "" ||
        rawAddress === "undefined" ||
        rawAddress === "null"
    ) {
        return {
            line1: String(fallbackAddress?.line1 ?? ""),
            line2: String(fallbackAddress?.line2 ?? ""),
        };
    }

    let parsed = rawAddress;
    if (typeof rawAddress === "string") {
        try {
            parsed = JSON.parse(rawAddress);
        } catch {
            return null;
        }
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return null;
    }

    return {
        line1: String(parsed.line1 ?? fallbackAddress?.line1 ?? ""),
        line2: String(parsed.line2 ?? fallbackAddress?.line2 ?? ""),
    };
};

export const createUpdateProfileHandler = ({
    userStore = userModel,
    uploadImage = (filePath) =>
        cloudinary.uploader.upload(filePath, { resource_type: "image" }),
    unlinkFile = (filePath) => fs.unlink(filePath),
} = {}) => async (req, res) => {
    const imageFile = req.file;
    try {
        const userId = req.userId || req.body?.userId;
        if (!userId) {
            return res.status(401).json({ success: false, message: "Not Authorized Login Again" });
        }

        const existingUser = await userStore.findById(userId).select("-password");
        if (!existingUser) {
            return res.status(404).json({ success: false, message: "User not found." });
        }

        const { name, phone, address, dob, gender } = req.body || {};

        const nextName =
            name !== undefined && String(name).trim()
                ? String(name).trim()
                : existingUser.name;
        const nextPhone =
            phone !== undefined && String(phone).trim()
                ? String(phone).trim()
                : existingUser.phone;
        const nextGender =
            gender !== undefined && String(gender).trim()
                ? String(gender).trim()
                : existingUser.gender || "Not Selected";

        if (!nextName || !nextPhone) {
            return res.status(400).json({ success: false, message: "Name and phone are required." });
        }

        const nextDob = normalizeProfileDob(dob, existingUser.dob);
        if (nextDob === null) {
            return res.status(400).json({
                success: false,
                message: "Invalid date of birth format. Please use YYYY-MM-DD.",
            });
        }

        const nextAddress = parseProfileAddress(address, existingUser.address);
        if (nextAddress === null) {
            return res.status(400).json({
                success: false,
                message: "Invalid address format.",
            });
        }

        const updatePayload = {
            name: nextName,
            phone: nextPhone,
            address: nextAddress,
            dob: nextDob,
            gender: nextGender,
        };

        if (imageFile) {
            let imageUpload;
            try {
                imageUpload = await uploadImage(imageFile.path);
            } catch (uploadError) {
                const status = uploadError?.http_code ?? uploadError?.error?.http_code ?? null;
                const rawMsg = String(uploadError?.error?.message || uploadError?.message || "");
                const sanitizeErrText = (txt) =>
                    String(txt || "")
                        .replace(/(api_key|api_secret|signature)=[^\s&]+/gi, "$1=[REDACTED]")
                        .slice(0, 300);

                console.error("Profile image upload error:", {
                    httpCode: status,
                    name: uploadError?.name || "UploadError",
                    message: sanitizeErrText(uploadError?.message || "Unknown upload error"),
                    nestedError: uploadError?.error
                        ? {
                              message: sanitizeErrText(uploadError.error.message || ""),
                              httpCode: uploadError.error.http_code ?? null,
                          }
                        : null,
                    cloudinaryConfig: getCloudinaryDiagnosticStatus(),
                });
                const isPermissionError =
                    status === 401 ||
                    status === 403 ||
                    /missing permissions|forbidden|unauthorized|invalid signature/i.test(rawMsg);
                return res.status(502).json({
                    success: false,
                    message: isPermissionError
                        ? "Image upload failed: Cloudinary rejected the request (403/401 — check API key upload permissions and environment settings in Cloudinary Console)."
                        : "Unable to upload profile image right now. Please try again.",
                });
            }

            if (!imageUpload?.secure_url) {
                return res.status(502).json({
                    success: false,
                    message: "Image upload did not return a valid image URL.",
                });
            }

            updatePayload.image = imageUpload.secure_url;
        }

        const updatedUser = await userStore
            .findByIdAndUpdate(userId, updatePayload, { new: true })
            .select("-password");

        return res.json({
            success: true,
            message: "Profile Updated",
            userData: updatedUser,
        });
    } catch (error) {
        console.error("Update profile error:", error?.message || "Unknown error");
        return res.status(500).json({
            success: false,
            message: "Unable to update profile right now.",
        });
    } finally {
        if (imageFile?.path) {
            await unlinkFile(imageFile.path).catch(() => {});
        }
    }
};
