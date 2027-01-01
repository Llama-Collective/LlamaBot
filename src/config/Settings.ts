import { ChannelType, type Snowflake } from "discord.js";
import type { Config } from "./ConfigManager.js";
import { GuildConfigs } from "./GuildConfigs.js";
import { allFeatures, dependents, featureConfig, featureDescription, featureOn, isBotFeature, isFeature, missingNeeds, type Feature } from "../features/Features.js";

/**
 * Every per-archive setting an admin can change, listed once: where it is stored (its GuildConfigs key), its stable
 * name, what it does, its value type, its default, who may set it and how. `/mwa setconfig` (its choices, parsing and
 * replies), `/mwa setfeature` and `/mwa settings` are driven from this list. Stored values keep the format the
 * GuildConfigs entry has always had; nothing here changes what is on disk.
 */

/** What a setting reads and writes: a guild's ConfigManager. */
export interface SettingsStore {
    getConfig<T>(config: Config<T>): T;
    setConfig<T>(config: Config<T>, value: T): void;
}

/** What setting a value may need from the guild. */
export interface SettingContext {
    /** The guild's channel with this id, or null. */
    fetchChannel(id: Snowflake): Promise<{ readonly id: Snowflake; readonly type: ChannelType; readonly parentId?: string | null } | null>;
    /** Registers the guild's slash commands again (a Crea feature decides which commands the guild gets). */
    redeployCommands(): void;
}

/** The kind of value a setting holds. */
export type SettingType = "boolean" | "integer" | "string" | "channel" | "channels" | "role" | "roles" | "users" | "duration";

/** Who may change a setting. Every setting is an admin's today (`isAdmin`: the guild's administrators and the sysadmin). */
export type SettingAccess = "admin";

/** The answer to an attempt to set a value: the reply and who sees it, or why the value was refused (shown privately). */
export type SetOutcome =
    | { readonly ok: true; readonly reply: string; readonly visibility: "public" | "private" }
    | { readonly ok: false; readonly problem: string };

interface SettingInfo {
    /** The stable name: `/mwa setconfig name:` for a setting set there. Never rename one. */
    readonly name: string;
    /** A short human name (the `/mwa setconfig` choice's label). */
    readonly label: string;
    readonly description: string;
    /** The GuildConfigs key the value is stored under. */
    readonly key: string;
    readonly type: SettingType;
    readonly setBy: SettingAccess;
    /** The default, as shown to admins. */
    readonly defaultText: string;
    /** The value in effect, as shown to admins. */
    currentText(store: SettingsStore): string;
    /** Whether `/mwa settings` lists it; always when absent. A feature's own settings are listed once it is on. */
    readonly shownWhen?: (store: SettingsStore) => boolean;
}

/** A setting set by `/mwa setconfig name:<name> value:<text>`. */
export interface ConfigSetting extends SettingInfo {
    readonly via: "setconfig";
    /** Whether `/mwa setconfig` offers it as a choice. One that is not is still accepted by name, as before. */
    readonly offered: boolean;
    /** Parses and checks an admin's text and stores the value; the store is unchanged when the value is refused. */
    set(raw: string, store: SettingsStore, context: SettingContext): Promise<SetOutcome>;
}

/** A setting with its own command (it needs a menu, a check of its own or a follow-up action). */
export interface CommandSetting extends SettingInfo {
    readonly via: "command";
    /** The command that sets it, as typed. */
    readonly command: string;
}

export type Setting = ConfigSetting | CommandSetting;

// ----- Parsers. Each returns undefined for a value it refuses. -----

/** `true` or `false` in any letter case (no surrounding spaces), as `/mwa setconfig` has always read booleans. */
export function parseBoolean(raw: string): boolean | undefined {
    const normalized = raw.toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return undefined;
}

export interface IntegerBounds {
    readonly min?: number;
    readonly max?: number;
}

/**
 * An integer within the bounds. Read with `Number`, as `/mwa setconfig` always has, so `' 3 '`, `'1e2'` and `'0x10'`
 * are read as 3, 100 and 16 and an empty text as 0.
 */
export function parseInteger(raw: string, bounds: IntegerBounds = {}): number | undefined {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed)) return undefined;
    if (bounds.min !== undefined && parsed < bounds.min) return undefined;
    if (bounds.max !== undefined && parsed > bounds.max) return undefined;
    return parsed;
}

/** Text with its surrounding spaces removed, not empty and at most `maxLength` characters. */
export function parseText(raw: string, maxLength: number): string | undefined {
    const text = raw.trim();
    return text.length > 0 && text.length <= maxLength ? text : undefined;
}

const SNOWFLAKE = /^[0-9]{17,20}$/;

/** A channel or role named by mention or id; `''` when the text asks to clear it (empty, `clear` or `none`). */
function parseReference(raw: string, mention: RegExp): Snowflake | "" | undefined {
    const normalized = raw.trim();
    const lower = normalized.toLowerCase();
    if (lower === "clear" || lower === "none" || normalized === "") return "";
    const match = normalized.match(mention);
    const id = match ? match[1] : normalized;
    return SNOWFLAKE.test(id) ? id : undefined;
}

/** A channel as `<#id>` or a bare id; `''` asks to clear it (empty, `clear` or `none`). */
export function parseChannelReference(raw: string): Snowflake | "" | undefined {
    return parseReference(raw, /^<#(\d+)>$/);
}

/** A role as `<@&id>` or a bare id; `''` asks to clear it (empty, `clear` or `none`). */
export function parseRoleReference(raw: string): Snowflake | "" | undefined {
    return parseReference(raw, /^<@&(\d+)>$/);
}

/** One of the values, in any letter case, with surrounding spaces ignored. */
export function parseEnum<V extends string>(raw: string, values: readonly V[]): V | undefined {
    const wanted = raw.trim().toLowerCase();
    return values.find(value => value.toLowerCase() === wanted);
}

/**
 * Some of the values, separated by commas or spaces, in the order `values` lists them and each once; empty or `none`
 * is the empty list. Undefined when any item is not a value.
 */
export function parseEnumList<V extends string>(raw: string, values: readonly V[]): V[] | undefined {
    const items = raw.split(/[\s,]+/).filter(item => item.length > 0);
    if (items.length === 1 && items[0].toLowerCase() === "none") return [];
    const picked = new Set<V>();
    for (const item of items) {
        const value = parseEnum(item, values);
        if (value === undefined) return undefined;
        picked.add(value);
    }
    return values.filter(value => picked.has(value));
}

// ----- How values are shown to admins (mentions are shown with pings off). -----

const onOff = (value: boolean): string => value ? "on" : "off";
const integerText = (value: number): string => String(value);
const channelText = (id: Snowflake): string => id ? `<#${id}>` : "not set";
const roleText = (id: Snowflake): string => id ? `<@&${id}>` : "not set";
const channelsText = (ids: readonly Snowflake[]): string => ids.length ? ids.map(channelText).join(", ") : "none";
const rolesText = (ids: readonly Snowflake[]): string => ids.length ? ids.map(roleText).join(", ") : "none";
const textValue = (value: string): string => value ? `\`${value.replaceAll("`", "'")}\`` : "not set";
const usersText = (users: readonly unknown[]): string => `${users.length} ${users.length === 1 ? "user" : "users"}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const daysText = (ms: number): string => {
    const days = Math.round((ms / DAY_MS) * 1000) / 1000;
    return `${days} ${days === 1 ? "day" : "days"}`;
};

// ----- Builders -----

interface Described {
    readonly name: string;
    readonly label: string;
    readonly description: string;
}

function info<T>(spec: Described, config: Config<T>, type: SettingType, format: (value: T) => string): SettingInfo {
    return {
        name: spec.name,
        label: spec.label,
        description: spec.description,
        key: config.id,
        type,
        setBy: "admin",
        defaultText: format(config.default),
        currentText: store => format(store.getConfig(config)),
    };
}

const BOOLEAN_PROBLEM = "Provide a boolean value (true/false) for this config.";

function booleanSetting(spec: Described & { readonly config: Config<boolean>; readonly offered: boolean }): ConfigSetting {
    return {
        ...info(spec, spec.config, "boolean", onOff),
        via: "setconfig",
        offered: spec.offered,
        async set(raw, store) {
            const value = parseBoolean(raw);
            if (value === undefined) return { ok: false, problem: BOOLEAN_PROBLEM };
            store.setConfig(spec.config, value);
            return { ok: true, reply: `Set \`${spec.name}\` to ${value ? "enabled" : "disabled"}.`, visibility: "public" };
        },
    };
}

function integerSetting(spec: Described & {
    readonly config: Config<number>;
    readonly offered: boolean;
    readonly bounds: IntegerBounds;
    /** The refusal, in the setting's own words. */
    readonly problem: string;
    /** The name the confirmation uses (kept from the replies admins know). */
    readonly shownAs: string;
}): ConfigSetting {
    return {
        ...info(spec, spec.config, "integer", integerText),
        via: "setconfig",
        offered: spec.offered,
        async set(raw, store) {
            const value = parseInteger(raw, spec.bounds);
            if (value === undefined) return { ok: false, problem: spec.problem };
            store.setConfig(spec.config, value);
            return { ok: true, reply: `Set \`${spec.shownAs}\` to ${value}.`, visibility: "public" };
        },
    };
}

function channelSetting(spec: Described & {
    readonly config: Config<Snowflake>;
    readonly offered: boolean;
    /** The channel kinds accepted. */
    readonly channelTypes: readonly ChannelType[];
    /** Whether empty, `clear` or `none` clears the setting. */
    readonly clearable: boolean;
    /** The refusal of text that names no channel. */
    readonly unreadable: string;
    /** The refusal of a channel that is missing or of another kind. */
    readonly wrongType: string;
    /** The reply after clearing. */
    readonly cleared: string;
    /** The reply after setting. */
    confirm(id: Snowflake): string;
}): ConfigSetting {
    return {
        ...info(spec, spec.config, "channel", channelText),
        via: "setconfig",
        offered: spec.offered,
        async set(raw, store, context) {
            const reference = parseChannelReference(raw);
            if (reference === "" && spec.clearable) {
                store.setConfig(spec.config, "");
                return { ok: true, reply: spec.cleared, visibility: "public" };
            }
            if (reference === undefined || reference === "") return { ok: false, problem: spec.unreadable };
            const channel = await context.fetchChannel(reference);
            if (!channel || !spec.channelTypes.includes(channel.type)) return { ok: false, problem: spec.wrongType };
            if (spec.config === GuildConfigs.GUIDE_FORUM_ID &&
                (channel.id === store.getConfig(GuildConfigs.SUBMISSION_CHANNEL_ID) ||
                 channel.id === store.getConfig(GuildConfigs.DICTIONARY_CHANNEL_ID) ||
                 store.getConfig(GuildConfigs.ARCHIVE_CATEGORY_IDS).includes(channel.parentId ?? ""))) {
                return { ok: false, problem: "Choose a dedicated forum outside the archive, submissions and dictionary forums." };
            }
            store.setConfig(spec.config, channel.id);
            return { ok: true, reply: spec.confirm(channel.id), visibility: "public" };
        },
    };
}

/**
 * One feature flag (src/features/Features.ts): on when its name is in its list (`creaFeatures` for Crea's, `botFeatures`
 * for the bot's). Setting it adds or removes only that name (other stored names, known or not, stay) and registers the
 * guild's commands again. A feature is not turned on while a feature it needs is off, nor off while one that needs it
 * is on. `/mwa setfeature` is the command admins use; `/mwa setconfig` accepts the feature's name too.
 */
/** A role setting set by name with `/mwa setconfig` (a mention or an id; `clear` or `none` removes it). */
function roleSetting(spec: Described & { readonly config: Config<Snowflake> }): ConfigSetting {
    return {
        ...info(spec, spec.config, "role", roleText),
        via: "setconfig",
        offered: false,
        async set(raw, store) {
            const reference = parseRoleReference(raw);
            if (reference === undefined) return { ok: false, problem: "Provide a valid role mention or ID for this config." };
            store.setConfig(spec.config, reference);
            return { ok: true, reply: reference ? `Set \`${spec.name}\` to <@&${reference}>.` : `Cleared \`${spec.name}\`.`, visibility: "public" };
        },
    };
}

function featureSetting(feature: Feature): ConfigSetting {
    const config = featureConfig(feature);
    return {
        ...info({ name: feature, label: `${isBotFeature(feature) ? "Feature" : "Crea"}: ${feature}`, description: featureDescription(feature) }, config, "boolean", () => "off"),
        currentText: store => onOff(featureOn(store, feature)),
        // The Crea features are listed as before; the bot's own once on, so an archive that turned nothing on reads
        // the settings it always had.
        shownWhen: isBotFeature(feature) ? store => featureOn(store, feature) : undefined,
        via: "setconfig",
        offered: false,
        async set(raw, store, context) {
            const enabled = parseBoolean(raw);
            if (enabled === undefined) return { ok: false, problem: BOOLEAN_PROBLEM };
            if (enabled) {
                const missing = missingNeeds(store, feature);
                if (missing.length > 0) return { ok: false, problem: `Turn on ${missing.map(name => `\`${name}\``).join(", ")} first: \`${feature}\` needs it.` };
            } else {
                const needing = dependents(store, feature);
                if (needing.length > 0) return { ok: false, problem: `Turn off ${needing.map(name => `\`${name}\``).join(", ")} first: it needs \`${feature}\`.` };
            }
            const stored = store.getConfig(config);
            const next = enabled ? Array.from(new Set([...stored, feature])) : stored.filter(name => name !== feature);
            store.setConfig(config, next);
            context.redeployCommands();
            const on = allFeatures().filter(name => featureOn(store, name));
            const enabledNow = on.length ? on.map(name => `\`${name}\``).join(", ") : "none";
            return { ok: true, reply: `${featureDescription(feature)}: ${enabled ? "on" : "off"}. Enabled now: ${enabledNow}.`, visibility: "private" };
        },
    };
}

function commandSetting<T>(spec: Described & {
    readonly config: Config<T>;
    readonly type: SettingType;
    readonly format: (value: T) => string;
    readonly command: string;
}): CommandSetting {
    return { ...info(spec, spec.config, spec.type, spec.format), via: "command", command: spec.command };
}

// ----- The registry -----

/**
 * Every admin-settable per-archive setting. The `/mwa setconfig` choices are the offered ones, in this order (the order
 * and labels the command has always had).
 */
/** The setting, listed by `/mwa settings` only while one of the features it serves is on. */
function shownWith<T extends Setting>(features: readonly Feature[], setting: T): T {
    return { ...setting, shownWhen: (store: SettingsStore) => features.some(feature => featureOn(store, feature)) };
}

export const SETTINGS: readonly Setting[] = [
    booleanSetting({
        name: "autojoin", label: "Auto-join server links", offered: true, config: GuildConfigs.AUTOJOIN_ENABLED,
        description: "Reply with an invite when a message names a known Discord server",
    }),
    booleanSetting({
        name: "autolookup", label: "Auto-lookup post codes", offered: true, config: GuildConfigs.AUTOLOOKUP_ENABLED,
        description: "Reply with the post when a message mentions an archive post code",
    }),
    integerSetting({
        name: "minendorsements", label: "Minimum endorsements required", offered: true, config: GuildConfigs.MIN_ENDORSEMENTS_REQUIRED,
        description: "Endorsements a submission needs before it can be published",
        bounds: { min: 0 }, problem: "Provide a non-negative integer for minimum endorsements.", shownAs: "minEndorsements",
    }),
    integerSetting({
        name: "helperrolethreshold", label: "Helper role threshold", offered: true, config: GuildConfigs.HELPER_ROLE_THRESHOLD,
        description: "Thank-you points in the last 30 days that earn the helper role",
        bounds: { min: 0 }, problem: "Provide a non-negative integer for the helper role threshold.", shownAs: "helperRoleThreshold",
    }),
    booleanSetting({
        name: "llmenabled", label: "Conversational LLM enabled", offered: true, config: GuildConfigs.CONVERSATIONAL_LLM_ENABLED,
        description: "Everyone may talk to the bot anywhere (otherwise only staff and helpers, and anyone in its channel)",
    }),
    channelSetting({
        name: "llmchannel", label: "Conversational LLM channel", offered: true, config: GuildConfigs.CONVERSATIONAL_LLM_CHANNEL,
        description: "A channel where anyone can mention the bot to chat (`clear` or `none` removes it)",
        channelTypes: [ChannelType.GuildText], clearable: true,
        unreadable: "Provide a valid text channel mention or ID for this config.",
        wrongType: "Conversational LLM channel must be a text channel.",
        cleared: "Cleared the conversational LLM channel.",
        confirm: id => `Set conversational LLM channel to <#${id}>.`,
    }),
    booleanSetting({
        name: "editorrotation", label: "Editor rotation enabled", offered: true, config: GuildConfigs.EDITOR_ROTATION_ENABLED,
        description: "Assign new reviews automatically. With editorAssignments on, use workload and category interest.",
    }),
    booleanSetting({
        name: "selfendorsementdisallowed", label: "Self endorsement disallowed", offered: true, config: GuildConfigs.SELF_ENDORSEMENT_DISALLOWED,
        description: "Authors cannot endorse their own submissions",
    }),
    booleanSetting({
        name: "acknowledgethanks", label: "Acknowledge thanks", offered: false, config: GuildConfigs.ACKNOWLEDGE_THANKS,
        description: "Post a message when someone receives a thank-you point (otherwise react with a heart)",
    }),
    ...allFeatures().map(featureSetting),
    shownWith(["reviewBoard"], channelSetting({
        name: "reviewboardchannel", label: "Review board channel", offered: false, config: GuildConfigs.REVIEW_BOARD_CHANNEL_ID,
        description: "The staff channel where the review board is kept (`reviewBoard`; `clear` removes it)",
        channelTypes: [ChannelType.GuildText], clearable: true,
        unreadable: "Provide a valid text channel mention or ID for this config.",
        wrongType: "The review board channel must be a text channel.",
        cleared: "Cleared the review board channel.",
        confirm: id => `Set the review board channel to <#${id}>.`,
    })),
    shownWith(["reviewBoard"], channelSetting({
        name: "digestchannel", label: "Staff digest channel", offered: false, config: GuildConfigs.DIGEST_CHANNEL_ID,
        description: "Where the weekly staff digest is posted (`reviewBoard`; `clear`: by DM only)",
        channelTypes: [ChannelType.GuildText], clearable: true,
        unreadable: "Provide a valid text channel mention or ID for this config.",
        wrongType: "The digest channel must be a text channel.",
        cleared: "Cleared the digest channel.",
        confirm: id => `Set the digest channel to <#${id}>.`,
    })),
    shownWith(["submissionAgent", "aiAnnouncements", "reviewBoard", "archiveHealth", "testingGuides", "conversationSubmissions", "staffAssistant"], integerSetting({
        name: "agentmonthlytokens", label: "AI monthly token cap", offered: false, config: GuildConfigs.AGENT_MONTHLY_TOKENS,
        description: "Tokens the bot's AI may use for this archive each month; past it, everything falls back to manual",
        bounds: { min: 0 }, problem: "Provide a non-negative integer for the monthly token cap.", shownAs: "agentMonthlyTokens",
    })),
    shownWith(["testingGuides"], roleSetting({
        name: "guidemaintainerrole", label: "Guide maintainer role", config: GuildConfigs.GUIDE_MAINTAINER_ROLE_ID,
        description: "A role that maintains the testing guides with the editors (`clear` removes it)",
    })),
    shownWith(["testingGuides"], channelSetting({
        name: "guideforumchannel", label: "Testing guide forum", offered: false, config: GuildConfigs.GUIDE_FORUM_ID,
        description: "Where members propose testing checks and everyone can browse accepted guidance",
        channelTypes: [ChannelType.GuildForum], clearable: true,
        unreadable: "Provide a dedicated forum mention or ID.",
        wrongType: "The testing guide forum must be a forum channel.",
        cleared: "Cleared the testing guide forum.",
        confirm: id => `Set the testing guide forum to <#${id}>.`,
    })),
    shownWith(["testingGuides"], channelSetting({
        name: "guidedigestchannel", label: "Guide digest channel", offered: false, config: GuildConfigs.GUIDE_DIGEST_CHANNEL_ID,
        description: "Where the weekly testing-guide digest is posted (`testingGuides`; `clear` removes it)",
        channelTypes: [ChannelType.GuildText], clearable: true,
        unreadable: "Provide a valid text channel mention or ID for this config.",
        wrongType: "The guide digest channel must be a text channel.",
        cleared: "Cleared the guide digest channel.",
        confirm: id => `Set the guide digest channel to <#${id}>.`,
    })),
    commandSetting({
        name: "submissions", label: "Submission forum", config: GuildConfigs.SUBMISSION_CHANNEL_ID, type: "channel", format: channelText,
        description: "The forum where designs are submitted", command: "/mwa setsubmissions",
    }),
    commandSetting({
        name: "updates", label: "Updates channel", config: GuildConfigs.LOGS_CHANNEL_ID, type: "channel", format: channelText,
        description: "Where the bot posts archive updates", command: "/mwa setupdates",
    }),
    commandSetting({
        name: "archives", label: "Archive categories", config: GuildConfigs.ARCHIVE_CATEGORY_IDS, type: "channels", format: channelsText,
        description: "The categories that hold the archive forums", command: "/mwa setarchives",
    }),
    commandSetting({
        name: "dictionary", label: "Dictionary forum", config: GuildConfigs.DICTIONARY_CHANNEL_ID, type: "channel", format: channelText,
        description: "The forum of dictionary terms", command: "/mwa setdictionary",
    }),
    commandSetting({
        name: "endorseroles", label: "Endorse roles", config: GuildConfigs.ENDORSE_ROLE_IDS, type: "roles", format: rolesText,
        description: "Roles that may endorse submissions", command: "/mwa setendorseroles",
    }),
    commandSetting({
        name: "editorroles", label: "Editor roles", config: GuildConfigs.EDITOR_ROLE_IDS, type: "roles", format: rolesText,
        description: "Roles that may edit submissions", command: "/mwa seteditorroles",
    }),
    commandSetting({
        name: "helperrole", label: "Helper role", config: GuildConfigs.HELPER_ROLE_ID, type: "role", format: roleText,
        description: "The role given for thank-you points", command: "/mwa sethelperrole",
    }),
    commandSetting({
        name: "designerrole", label: "Designer role", config: GuildConfigs.DESIGNER_ROLE_ID, type: "role", format: roleText,
        description: "The role given to authors of archived designs", command: "/mwa setdesignerrole",
    }),
    commandSetting({
        name: "repo", label: "Git repository", config: GuildConfigs.GITHUB_REPO_URL, type: "string", format: textValue,
        description: "The GitHub repository the archive is published to", command: "/mwa setrepo",
    }),
    commandSetting({
        name: "website", label: "Website", config: GuildConfigs.WEBSITE_URL, type: "string", format: textValue,
        description: "The archive's website", command: "/mwa setwebsite",
    }),
    commandSetting({
        name: "thanksblacklist", label: "Thank-you blacklist", config: GuildConfigs.THANKS_BLACKLIST, type: "users", format: usersText,
        description: "Members who cannot receive thank-you points (`/mwa blacklistlist` shows them)", command: "/mwa blacklistadd",
    }),
    commandSetting({
        name: "honeypot", label: "Honeypot channel", config: GuildConfigs.HONEYPOT_CHANNEL_ID, type: "channel", format: channelText,
        description: "Anyone who posts here is timed out", command: "/antispam sethoneypot",
    }),
    commandSetting({
        name: "modlog", label: "Moderation log", config: GuildConfigs.MOD_LOG_CHANNEL_ID, type: "channel", format: channelText,
        description: "Where moderation events are logged", command: "/antispam setmodlog",
    }),
    commandSetting({
        name: "altdetection", label: "Alt account detection", config: GuildConfigs.ALT_ACCOUNT_DETECTION_ENABLED, type: "boolean", format: onOff,
        description: "Flag new members whose accounts are recent in the moderation log", command: "/antispam togglealtdetection",
    }),
    commandSetting({
        name: "altthreshold", label: "Alt account age", config: GuildConfigs.ALT_ACCOUNT_DETECTION_CREATION_THRESHOLD, type: "duration", format: daysText,
        description: "Accounts younger than this when they join are flagged", command: "/antispam setaltthreshold",
    }),
];

/** The settings `/mwa setconfig` accepts by name. */
export const CONFIG_SETTINGS: readonly ConfigSetting[] = SETTINGS.filter((setting): setting is ConfigSetting => setting.via === "setconfig");

/** Discord restricts the name to this list. Feature switches have their own command, their settings belong here. */
export function setConfigChoices(store?: SettingsStore): { name: string; value: string }[] {
    return CONFIG_SETTINGS.filter(setting => setting.offered || (store && !isFeature(setting.name) && setting.shownWhen?.(store)))
        .map(setting => ({ name: setting.label, value: setting.name }));
}

/** The setting `/mwa setconfig` sets under this name, or undefined. */
export function findConfigSetting(name: string): ConfigSetting | undefined {
    return CONFIG_SETTINGS.find(setting => setting.name === name);
}

/** The setting behind a feature flag (what `/mwa setfeature` sets). */
export function featureSettingFor(feature: Feature): ConfigSetting {
    const setting = findConfigSetting(feature);
    if (!setting) throw new Error(`No setting for feature ${feature}`);
    return setting;
}

/** The refusal of a name `/mwa setconfig` does not know. */
export function unknownConfigProblem(store?: SettingsStore): string {
    return `Invalid config name. Valid options: ${setConfigChoices(store).map(setting => setting.value).join(", ")}.`;
}

/** Every setting with its value and default, for `/mwa settings` (mentions in it are meant to be sent with pings off). */
export function describeSettings(store: SettingsStore): string {
    const line = (setting: Setting): string => {
        const how = setting.via === "setconfig" ? "" : ` (set with \`${setting.command}\`)`;
        return `- **${setting.label}** \`${setting.name}\`: ${setting.currentText(store)}, default ${setting.defaultText}${how}. ${setting.description}.`;
    };
    const shown = SETTINGS.filter(setting => !setting.shownWhen || setting.shownWhen(store));
    const configured = shown.filter(setting => setting.via === "setconfig");
    const others = shown.filter(setting => setting.via === "command");
    return [
        "## Settings",
        `Change these with \`/mwa setconfig\` (${allFeatures().some(feature => isBotFeature(feature) && featureOn(store, feature)) ? "features" : "Crea features"} with \`/mwa setfeature\`):`,
        ...configured.map(line),
        "",
        "Set with their own commands:",
        ...others.map(line),
    ].join("\n");
}
