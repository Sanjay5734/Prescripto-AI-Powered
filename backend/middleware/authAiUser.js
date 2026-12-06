import jwt from "jsonwebtoken";

/**
 * Verifies patient JWT from `req.headers.token` and attaches `req.userId`.
 * Unlike `authUser`, this never assumes `req.body` exists so it works for
 * GET, DELETE, POST, and streaming requests.
 */
const authAiUser = (req, res, next) => {
    const token = req.headers?.token;

    if (!token || typeof token !== "string") {
        return res.status(401).json({
            success: false,
            message: "Not Authorized Login Again",
        });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (!decoded || !decoded.id) {
            return res.status(401).json({
                success: false,
                message: "Not Authorized Login Again",
            });
        }

        req.userId = String(decoded.id);
        return next();
    } catch (error) {
        return res.status(401).json({
            success: false,
            message: "Not Authorized Login Again",
        });
    }
};

export default authAiUser;
