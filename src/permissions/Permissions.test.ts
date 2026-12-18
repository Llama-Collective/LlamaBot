import assert from "node:assert/strict";
import { test } from "node:test";
import { PermissionFlagsBits } from "discord.js";
import "../testing/nativeStubs.js";

const Permissions = await import("./Permissions.js");
const { SysAdmin } = await import("../Bot.js");
const { SubmissionConfigs } = await import("../submissions/SubmissionConfigs.js");
const { GuildConfigs } = await import("../config/GuildConfigs.js");
const Util = await import("../utils/Util.js");
const CreaClient = await import("../crea/CreaClient.js");

const OWNER = "239078039831445503", CO_AUTHOR = "239078039831445505", HIDDEN_AUTHOR = "239078039831445509";
const ENDORSER = "239078039831445506", EDITOR = "239078039831445507", STRANGER = "239078039831445508";
const MODERATOR = "239078039831445510", GUILD_ADMIN = "239078039831445511", ENDORSING_AUTHOR = "239078039831445512";
const ENDORSE_ROLE = "1400000000000000001", EDITOR_ROLE = "1400000000000000002";

function submission(state: { onHold?: boolean; locked?: boolean } = {}) {
    const guildConfig = new Map<string, unknown>([[GuildConfigs.ENDORSE_ROLE_IDS.id, [ENDORSE_ROLE]], [GuildConfigs.EDITOR_ROLE_IDS.id, [EDITOR_ROLE]]]);
    const guildHolder = { getConfigManager: () => ({ getConfig: (config: { id: string; default: unknown }) => guildConfig.get(config.id) ?? config.default }) };
    const authors = [
        { type: "discord-in-guild", id: CO_AUTHOR },
        { type: "discord-in-guild", id: ENDORSING_AUTHOR },
        { type: "discord-in-guild", id: HIDDEN_AUTHOR, dontDisplay: true },
        { type: "unknown", username: "someone" },
    ];
    const config = new Map<string, unknown>([
        [SubmissionConfigs.AUTHORS.id, authors],
        [SubmissionConfigs.ON_HOLD.id, state.onHold ?? false],
        [SubmissionConfigs.IS_LOCKED.id, state.locked ?? false],
    ]);
    return {
        getGuildHolder: () => guildHolder,
        getConfigManager: () => ({ getConfig: (c: { id: string }) => config.get(c.id) ?? null }),
    } as any;
}

/** A guild member pressing something in the submission's thread. Discord counts Administrator as every permission. */
function interaction(user: string, roles: string[] = [], permissions: bigint[] = [], inThread = true) {
    return {
        user: { id: user },
        member: { user: { id: user }, roles: { cache: new Set(roles) } },
        channel: { isThread: () => inThread, ownerId: OWNER },
        memberPermissions: { has: (flag: bigint) => permissions.includes(PermissionFlagsBits.Administrator) || permissions.includes(flag) },
        inGuild: () => true,
        inCachedGuild: () => true,
    } as any;
}

const people = {
    sysadmin: interaction(SysAdmin),
    guildAdmin: interaction(GUILD_ADMIN, [], [PermissionFlagsBits.Administrator]),
    moderator: interaction(MODERATOR, [], [PermissionFlagsBits.ManageMessages]),
    editor: interaction(EDITOR, [EDITOR_ROLE]),
    endorser: interaction(ENDORSER, [ENDORSE_ROLE]),
    owner: interaction(OWNER),
    coAuthor: interaction(CO_AUTHOR),
    endorsingAuthor: interaction(ENDORSING_AUTHOR, [ENDORSE_ROLE]),
    hiddenAuthor: interaction(HIDDEN_AUTHOR),
    stranger: interaction(STRANGER),
};
type Person = keyof typeof people;

/** Which people pass a check: every person is checked, so a change for anyone shows. */
function passes(check: (person: any) => boolean): Person[] {
    return (Object.keys(people) as Person[]).filter(name => check(people[name]));
}

test("roles: the sysadmin passes every staff check; editor and endorser are roles, admin and moderator are permissions", () => {
    const s = submission(), g = s.getGuildHolder();
    assert.deepEqual(passes(p => Permissions.isAdmin(p)), ["sysadmin", "guildAdmin"]);
    assert.deepEqual(passes(p => Permissions.isModerator(p)), ["sysadmin", "guildAdmin", "moderator"]);
    assert.deepEqual(passes(p => Permissions.isEditor(p, g)), ["sysadmin", "editor"]);
    assert.deepEqual(passes(p => Permissions.isEndorser(p, g)), ["sysadmin", "endorser", "endorsingAuthor"]);
    // Authors: the thread's owner and every displayed author; a hidden author is not one.
    assert.deepEqual(passes(p => Permissions.isAuthor(p, s)), ["owner", "coAuthor", "endorsingAuthor"]);
    assert.equal(Permissions.isAuthor(interaction(OWNER, [], [], false), s), false);
});

test("editing, publishing and privileged tags", () => {
    const s = submission();
    assert.deepEqual(passes(p => Permissions.canEditSubmission(p, s)),
        ["sysadmin", "guildAdmin", "moderator", "editor", "endorser", "owner", "coAuthor", "endorsingAuthor"]);
    assert.deepEqual(passes(p => Permissions.canPublishSubmission(p, s)),
        ["sysadmin", "guildAdmin", "moderator", "editor", "owner", "coAuthor", "endorsingAuthor"]);
    // On hold or locked, authors cannot publish unless they also endorse.
    for (const held of [submission({ onHold: true }), submission({ locked: true })]) {
        assert.deepEqual(passes(p => Permissions.canPublishSubmission(p, held)), ["sysadmin", "guildAdmin", "moderator", "editor", "endorsingAuthor"]);
    }
    assert.deepEqual(passes(p => Permissions.canSetPrivilegedTags(p, s)), ["sysadmin", "guildAdmin", "moderator", "editor"]);
});

test("Crea: the role is the highest that applies, and only editors and admins manage it", () => {
    const s = submission();
    const roles = Object.fromEntries((Object.keys(people) as Person[]).map(name => [name, Permissions.creaRole(people[name], s)]));
    assert.deepEqual(roles, {
        sysadmin: "admin", guildAdmin: "admin", moderator: "moderator", editor: "editor", endorser: "endorser",
        owner: "author", coAuthor: "author", endorsingAuthor: "endorser", hiddenAuthor: null, stranger: null,
    });
    assert.deepEqual(passes(p => Permissions.canManageCrea(p, s.getGuildHolder())), ["sysadmin", "guildAdmin", "editor"]);
});

test("outside a guild, only the sysadmin passes", () => {
    const s = submission();
    const dm = (user: string) => ({ user: { id: user }, member: null, channel: null, inGuild: () => false, inCachedGuild: () => false }) as any;
    assert.equal(Permissions.isAdmin(dm(SysAdmin)), true);
    assert.equal(Permissions.isAdmin(dm(GUILD_ADMIN)), false);
    assert.equal(Permissions.isEditor(dm(SysAdmin), s.getGuildHolder()), true);
    assert.equal(Permissions.canEditSubmission(dm(SysAdmin), s), false);
});

test("the old locations re-export the same functions", () => {
    for (const name of ["isAdmin", "isModerator", "isAuthor", "isEndorser", "isEditor", "canEditSubmission", "canPublishSubmission", "canSetPrivilegedTags"] as const) {
        assert.equal(Util[name], Permissions[name], name);
    }
    assert.equal(CreaClient.creaRole, Permissions.creaRole);
    assert.equal(CreaClient.canManageCrea, Permissions.canManageCrea);
});
