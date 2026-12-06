import { v2 as cloudinary } from 'cloudinary';

export const getCloudinaryDiagnosticStatus = () => {
    const envCloudName = process.env.CLOUDINARY_NAME?.trim() || '';
    const envApiKey = process.env.CLOUDINARY_API_KEY?.trim() || '';
    const envApiSecret = process.env.CLOUDINARY_SECRET_KEY?.trim() || '';
    const sdkConfig = cloudinary.config();

    return {
        env: {
            CLOUDINARY_NAME: Boolean(envCloudName),
            CLOUDINARY_API_KEY: Boolean(envApiKey),
            CLOUDINARY_SECRET_KEY: Boolean(envApiSecret),
            CLOUDINARY_URL: Boolean(process.env.CLOUDINARY_URL?.trim()),
        },
        sdk: {
            cloudNameConfigured: Boolean(sdkConfig?.cloud_name),
            cloudNameLength: sdkConfig?.cloud_name?.length || 0,
            apiKeyConfigured: Boolean(sdkConfig?.api_key),
            apiKeyLength: sdkConfig?.api_key?.length || 0,
            apiSecretConfigured: Boolean(sdkConfig?.api_secret),
            apiSecretLength: sdkConfig?.api_secret?.length || 0,
            secure: Boolean(sdkConfig?.secure),
        },
    };
};

const connectCloudinary = async () => {
    const cloudName = process.env.CLOUDINARY_NAME?.trim();
    const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
    const apiSecret = process.env.CLOUDINARY_SECRET_KEY?.trim();

    if (!cloudName || !apiKey || !apiSecret) {
        console.warn(
            "Cloudinary configuration incomplete: check CLOUDINARY_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_SECRET_KEY."
        );
    }

    cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
    });

    const diag = getCloudinaryDiagnosticStatus();
    console.info("[CLOUDINARY_CONFIG]", diag);
    return diag;
};

export default connectCloudinary;
