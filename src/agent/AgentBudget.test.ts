import assert from "node:assert/strict";
import { test } from "node:test";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import { canSpend, recordSpend, reserveSpend, spendingSummary, SUBMISSION_TOKEN_CAP, tokensLeft } from "./AgentBudget.js";

const SUBMISSION = "300000000000000001";
const DEC = Date.UTC(2026, 11, 18), JAN = Date.UTC(2027, 0, 2);

test("spending counts against the archive's month and the submission's share", () => {
    const guild = fakeGuild();
    guild.getConfigManager().setConfig(GuildConfigs.AGENT_MONTHLY_TOKENS, 1_000_000);
    recordSpend(guild, SUBMISSION, 200_000, DEC);
    assert.equal(tokensLeft(guild, undefined, DEC), 800_000);
    assert.equal(tokensLeft(guild, SUBMISSION, DEC), SUBMISSION_TOKEN_CAP - 200_000);
    assert.equal(canSpend(guild, SUBMISSION, 60_000, DEC), false);
    assert.equal(canSpend(guild, "announcements", 60_000, DEC), true);
    assert.equal(tokensLeft(guild, undefined, JAN), 1_000_000);
    assert.equal(canSpend(guild, SUBMISSION, 60_000, JAN), true);
});

test("a cap of zero stops every call", () => {
    const guild = fakeGuild();
    guild.getConfigManager().setConfig(GuildConfigs.AGENT_MONTHLY_TOKENS, 0);
    assert.equal(canSpend(guild, "guides", 1, DEC), false);
});

test("overlapping calls cannot double-spend the last tokens and a failed call releases its estimate", () => {
    const guild = fakeGuild();
    guild.getConfigManager().setConfig(GuildConfigs.AGENT_MONTHLY_TOKENS, 260_000);
    const first = reserveSpend(guild, SUBMISSION, 245_000, DEC)!;
    assert.equal(reserveSpend(guild, SUBMISSION, 6000, DEC), null);
    const second = reserveSpend(guild, "guides", 10_000, DEC)!;
    assert.equal(reserveSpend(guild, "dictionary", 8_000, DEC), null);
    assert.equal(spendingSummary(guild, DEC).tokens, 0);
    second(0, DEC);
    assert.equal(tokensLeft(guild, undefined, DEC), 15_000);
    first(50_000, DEC);
    first(50_000, DEC);
    assert.equal(tokensLeft(guild, SUBMISSION, DEC), 200_000);
    assert.equal(spendingSummary(guild, DEC).tokens, 50_000);
    assert.equal(tokensLeft(guild, SUBMISSION, JAN), 250_000);
});
