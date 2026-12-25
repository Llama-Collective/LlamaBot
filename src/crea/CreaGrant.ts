/**
 * Signs grants: a statement that one Discord member may test one submission in Crea with the archive's shared budget.
 * The format is the contract in the Crea repository's server/grants/README.md; Crea verifies with this bot's public
 * key, configured per archive. grant-vector.json (a test-only key shared with Crea) keeps signer and verifier in step.
 */
import { createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from "crypto";
import fs from "fs/promises";

export const GRANT_ROLES = ["author", "endorser", "editor", "moderator", "admin"] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];
export const GRANT_LIFETIME_S = 15 * 60;

export interface GrantPayload {
    archive: string;
    submission: string;
    revision: string;
    user: string;
    name: string;
    role: GrantRole;
    iat: number;
    exp: number;
    jti: string;
}

export type GrantRequest = Omit<GrantPayload, "iat" | "exp" | "jti" | "name"> & { name: string };

/** The display name as the grant carries it: trimmed, without control characters, 1-64 characters. */
export function grantName(name: string): string {
    const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64).trim();
    return cleaned || "Unknown";
}

/** Signs a payload exactly as given (field order included). */
export function signPayload(payload: GrantPayload, key: KeyObject): string {
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const signature = sign(null, Buffer.from(`v1.${body}`, "ascii"), key).toString("base64url");
    return `v1.${body}.${signature}`;
}

/**
 * Signs a bot message (thread snapshots, staff actions): `m1.<payload>.<signature>`. The prefix differs from grants'
 * so neither can stand in for the other. Every message carries `archive`, `iat` and a fresh `jti`.
 */
export function signMessage(fields: { archive: string; kind: string } & Record<string, unknown>, key: KeyObject, nowS = Math.floor(Date.now() / 1000)): string {
    const payload = { ...fields, iat: nowS, jti: randomBytes(16).toString("base64url") };
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return `m1.${body}.${sign(null, Buffer.from(`m1.${body}`, "ascii"), key).toString("base64url")}`;
}

/** A fresh grant for the request: its token, and its jti (which names the thread snapshot sent with it). */
export function signGrant(request: GrantRequest, key: KeyObject, nowS = Math.floor(Date.now() / 1000)): { token: string; jti: string } {
    const payload: GrantPayload = {
        archive: request.archive,
        submission: request.submission,
        revision: request.revision,
        user: request.user,
        name: grantName(request.name),
        role: request.role,
        iat: nowS,
        exp: nowS + GRANT_LIFETIME_S,
        jti: randomBytes(16).toString("base64url"),
    };
    return { token: signPayload(payload, key), jti: payload.jti };
}

/** The public key in the form Crea's CREA_ARCHIVES entry takes (the JWK `x`). */
export function publicGrantKey(key: KeyObject): string {
    const x = createPublicKey(key).export({ format: "jwk" }).x;
    if (!x) throw new Error("not an Ed25519 key");
    return x;
}

/**
 * Loads this instance's signing key (crea-grant-key.pem beside secrets.json), or null when there is none. The key is
 * created once on the server (`openssl genpkey -algorithm ed25519`, mode 600) and never copied between instances.
 */
export async function loadGrantKey(file = "crea-grant-key.pem"): Promise<KeyObject | null> {
    let pem: string;
    try {
        pem = await fs.readFile(file, "utf8");
    } catch (error: any) {
        if (error?.code === "ENOENT") return null;
        throw error;
    }
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== "ed25519") throw new Error(`${file} is not an Ed25519 private key`);
    return key;
}
