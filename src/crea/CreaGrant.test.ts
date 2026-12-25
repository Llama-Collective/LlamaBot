import { createPrivateKey, generateKeyPairSync, verify } from "crypto";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import { test } from "node:test";
import { fileURLToPath } from "url";
import { grantName, publicGrantKey, signGrant, signMessage, signPayload } from "./CreaGrant.js";
import { enabledCreaFeatures, isCreaFeature } from "./CreaFeatures.js";

const vector = JSON.parse(readFileSync(fileURLToPath(new URL("./grant-vector.json", import.meta.url)), "utf8"));
const testKey = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: vector.d, x: vector.x }, format: "jwk" });

test("signs the shared vector byte for byte (Crea's verifier checks the same token)", () => {
    assert.equal(signPayload(vector.payload, testKey), vector.token);
    assert.equal(publicGrantKey(testKey), vector.x);
});

test("a fresh grant lives 15 minutes, carries a 16-byte jti and verifies", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const { token, jti } = signGrant({ archive: vector.payload.archive, submission: vector.payload.submission, revision: vector.payload.revision,
        user: vector.payload.user, name: "  Test\u0007 Person ", role: "editor" }, privateKey, 1_800_000_000);
    const [version, body, signature] = token.split(".");
    assert.equal(version, "v1");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    assert.equal(payload.exp - payload.iat, 900);
    assert.equal(payload.name, "Test Person");
    assert.equal(Buffer.from(payload.jti, "base64url").length, 16);
    assert.equal(payload.jti, jti);
    assert.ok(verify(null, Buffer.from(`v1.${body}`, "ascii"), publicKey, Buffer.from(signature, "base64url")));
});

test("names are trimmed to 64 characters and never empty", () => {
    assert.equal(grantName("x".repeat(80)).length, 64);
    assert.equal(grantName(" \u0000 "), "Unknown");
});

test("feature flags form a closed set", () => {
    assert.ok(isCreaFeature("testWithCrea"));
    assert.ok(!isCreaFeature("toString"));
    assert.deepEqual(enabledCreaFeatures(["bogus", "testWithCrea"]), ["testWithCrea"]);
});

test("a bot message is m1-prefixed, carries archive, iat and a jti, and verifies", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const token = signMessage({ archive: vector.payload.archive, kind: "block", user: vector.payload.user, by: vector.payload.user }, privateKey, 1_800_000_000);
    const [prefix, body, signature] = token.split(".");
    assert.equal(prefix, "m1");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    assert.deepEqual([payload.kind, payload.archive, payload.iat, Buffer.from(payload.jti, "base64url").length], ["block", vector.payload.archive, 1_800_000_000, 16]);
    assert.ok(verify(null, Buffer.from(`m1.${body}`, "ascii"), publicKey, Buffer.from(signature, "base64url")));
});
