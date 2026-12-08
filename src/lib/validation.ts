import { z } from 'zod';

// --- Shared Schemas ---

export const uuid = z.string().uuid("Invalid ID format");

export const encryptedPayload = z.string().max(500_000, "Payload too large"); // ~500KB max

export const iv = z.string().max(100, "IV too large");

export const title = z.string().min(1, "Title is required").max(500, "Title too long");

export const description = z.string().max(5_000, "Description too long");

export const username = z.string().min(3, "Username too short").max(50, "Username too long");

export const inviteCode = z.string().min(1).max(100);

// SHA-256 hex digest of an invite code — see migrations/0023.
export const inviteCodeHash = z.string().regex(/^[0-9a-f]{64}$/, "Invalid invite code");

export const messageContent = z.object({
    unionId: uuid,
    contentBlob: encryptedPayload,
    iv: iv,
    id: uuid.optional(),
});

export const allianceMessageContent = z.object({
    allianceId: uuid,
    contentBlob: encryptedPayload,
    iv: iv,
    id: uuid.optional(),
});

// Wrapped alliance keys, one per recipient. Capped so a single call can't be
// used to push an unbounded batch through the upsert.
export const allianceKeysInput = z.array(z.object({
    userId: uuid,
    encryptedSharedKey: encryptedPayload.min(1),
})).min(1).max(1000);

export const createVoteInput = z.object({
    unionId: uuid,
    title: title,
    description: description,
    documentIds: z.array(uuid).max(20, "Too many attachments").default([]),
});

// Inputs to the Gemini drafting endpoints. Capped so a single request can't
// push an arbitrarily large prompt through our API key.
export const aiDraftInput = z.object({
    templateType: z.string().max(100),
    data: z.object({
        title: z.string().max(500),
        date: z.string().max(100),
        narrative: z.string().max(10_000),
        solution: z.string().max(10_000),
        voteThreshold: z.string().max(200),
        voteDate: z.string().max(100),
        memberMessage: z.string().max(5_000),
        unionName: z.string().max(200).optional(),
    }),
});

export const AI_MAX_DOCUMENT_CHARS = 100_000;

export const updateDocumentInput = z.object({
    docId: uuid,
    contentBlob: encryptedPayload,
    iv: iv,
});

export const unionSettingsInput = z.object({
    unionId: uuid,
    settings: z.object({
        location: z.string().max(200, "Location too long").optional(),
        description: z.string().max(2_000, "Description too long").optional(),
        is_public: z.boolean().optional(),
    }),
});

/**
 * Validate input and return either parsed data or an error string.
 */
export function validate<T>(schema: z.ZodSchema<T>, data: unknown): { data: T } | { error: string } {
    const result = schema.safeParse(data);
    if (!result.success) {
        return { error: result.error.issues[0]?.message || "Invalid input" };
    }
    return { data: result.data };
}
