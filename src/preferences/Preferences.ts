import { ChannelType, MessageFlags, PermissionFlagsBits as P, type ButtonInteraction, type GuildMember } from "discord.js";
import { codec } from "../components/CustomIds.js";
import { answerEphemeral } from "../interaction/Reply.js";
import type { Button } from "../interface/Button.js";
import { GuildConfigs as G } from "../config/GuildConfigs.js";
import { BotStateConfigs as B } from "../features/BotState.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import { hasEditorRole, memberIsStaff } from "../permissions/Permissions.js";
import { openSubmissions } from "../review/OpenSubmissions.js";
import { canRead, mayShare } from "../staff/Access.js";
import { RequestError } from "../staff/Actions.js";
import { button, canIllustrate, count, page as renderPage, type Page } from "../ui/Design.js";
import { pageBounds, pageControls } from "../ui/Pagination.js";
import { WorkQueue } from "../utils/WorkQueue.js";

/** One guild and the authenticated person. There is deliberately no target account field. */
export type Preference =
    | { setting: "capacity"; limit: number | "resume" }
    | { setting: "digest" | "contact" | "helper"; enabled: boolean }
    | { setting: "subscription"; enabled: boolean; channel: string };
export type PreferencePlan = {
    actor: string;
    guild: string;
    setting: Preference;
    title: string;
    description: string;
    expected: string | { ids: string[]; following: string[] };
    receipt: string;
};

const queues = new WeakMap<GuildHolder, WorkQueue>();
function changes(holder: GuildHolder) {
    let queue = queues.get(holder);
    if (!queue) {
        queue = new WorkQueue();
        queues.set(holder, queue);
    }
    return queue;
}

export async function preferenceMember(holder: GuildHolder, actor: string, channel: string) {
    const member = await holder
        .getGuild()
        .members.fetch({ user: actor, force: true })
        .catch(() => null);
    if (
        !member ||
        member.id !== actor ||
        member.user.bot ||
        !isFeatureOn(holder, "staffAssistant") ||
        !(await canRead(holder, member, channel))
    )
        throw new RequestError("I can’t check your settings here. Try /llama settings in a channel you can read.");
    return member;
}

export function canGetDigest(holder: GuildHolder, member: GuildMember) {
    return (
        isFeatureOn(holder, "reviewBoard") &&
        (memberIsStaff(member, holder) ||
            holder
                .getConfigManager()
                .getConfig(G.ENDORSE_ROLE_IDS)
                .some((id) => member.roles.cache.has(id)))
    );
}

function editor(holder: GuildHolder, member: GuildMember) {
    return isFeatureOn(holder, "editorAssignments") && hasEditorRole(member, holder);
}

export function capacityOf(holder: GuildHolder, id: string) {
    const state = holder.getBotState();
    const limit = state.getConfig(B.EDITOR_CAPACITY)[id] ?? null;
    const previous = state.getConfig(B.EDITOR_RESUME_LIMIT)[id];
    const resume = limit === 0 && Number.isInteger(previous) && previous > 0 && previous <= 100 ? previous : null;
    return { limit, resume };
}

function limitText(value: number | null) {
    return value === null ? "No limit" : value === 0 ? "Paused" : count(value, "open review");
}

async function saveCapacity(holder: GuildHolder, id: string, limit: number) {
    if (!Number.isInteger(limit) || limit < -1 || limit > 100)
        throw new RequestError("Choose a whole number between 0 and 100, or remove your limit.");
    const state = holder.getBotState();
    const old = state.getConfig(B.EDITOR_CAPACITY),
        saved = state.getConfig(B.EDITOR_RESUME_LIMIT);
    const limits = { ...old },
        resume = { ...saved };
    if (limit === 0 && old[id] > 0) resume[id] = old[id];
    else if (limit !== 0 || old[id] !== 0) delete resume[id];
    if (limit === -1) delete limits[id];
    else limits[id] = limit;
    state.setConfig(B.EDITOR_CAPACITY, limits);
    state.setConfig(B.EDITOR_RESUME_LIMIT, resume);
    try {
        await state.saveConfigOrThrow();
    } catch (error) {
        state.setConfig(B.EDITOR_CAPACITY, old);
        state.setConfig(B.EDITOR_RESUME_LIMIT, saved);
        throw error;
    }
}

async function saveDigest(holder: GuildHolder, id: string, enabled: boolean) {
    const config = holder.getConfigManager();
    const old = config.getConfig(G.DIGEST_SUBSCRIBERS);
    const others = old.filter((member) => member !== id);
    config.setConfig(G.DIGEST_SUBSCRIBERS, enabled ? [...others, id] : others);
    try {
        await config.saveConfigOrThrow();
    } catch (error) {
        config.setConfig(G.DIGEST_SUBSCRIBERS, old);
        throw error;
    }
}

/** The helper preference can only opt into the normal earned-role check. */
async function saveFlag(holder: GuildHolder, id: string, username: string, setting: "contact" | "helper", enabled?: boolean) {
    const user = await holder.getUserManager().getOrCreateUserData(id, username);
    if (user.id !== id) throw new RequestError("I couldn’t match your saved settings to your account.");
    const key = setting === "contact" ? "doNotContact" : "disableRole";
    user[key] = enabled === undefined ? !user[key] : !enabled;
    await holder.getUserManager().saveUserData(user, key);
    if (setting === "helper") await holder.checkHelper(user);
    return !user[key];
}

// Legacy commands and the agent use the same settings, serialized with confirmation checks.
export const setCapacity = (holder: GuildHolder, id: string, value: number) =>
    changes(holder).run(() => saveCapacity(holder, id, value));
export const setDigest = (holder: GuildHolder, id: string, on: boolean) => changes(holder).run(() => saveDigest(holder, id, on));
export const togglePreference = (holder: GuildHolder, id: string, username: string, setting: "contact" | "helper") =>
    changes(holder).run(() => saveFlag(holder, id, username, setting));

export async function archiveForums(holder: GuildHolder, member: GuildMember) {
    const categories = holder.getConfigManager().getConfig(G.ARCHIVE_CATEGORY_IDS);
    const rooms = await holder.getGuild().channels.fetch();
    const result: string[] = [];
    for (const room of rooms.values()) {
        if (
            room?.type === ChannelType.GuildForum &&
            room.guildId === holder.getGuildId() &&
            room.parentId &&
            categories.includes(room.parentId) &&
            room.id !== holder.getSubmissionsChannelId() &&
            room.permissionsFor(member)?.has(P.ViewChannel | P.ReadMessageHistory)
        )
            result.push(room.id);
    }
    return result.sort();
}

export type Profile = {
    assignments?: { limit: number | null; resume: number | null; open: number; rotation: boolean };
    assignmentHelp?: string;
    contact: boolean;
    helper: boolean;
    digest?: boolean;
    subscriptions: string[];
};

export async function profile(holder: GuildHolder, member: GuildMember): Promise<Profile> {
    const id = member.id;
    const config = holder.getConfigManager();
    const user = await holder.getUserManager().getUserData(id);
    if (user && user.id !== id) throw new RequestError("I couldn’t match your saved settings to your account.");
    const followed = new Set(await holder.getUserSubscriptionManager().channelsFor(id));
    const subscriptions = followed.size ? (await archiveForums(holder, member)).filter((id) => followed.has(id)) : [];
    const assignments = editor(holder, member)
        ? {
              ...capacityOf(holder, id),
              open: (await openSubmissions(holder)).filter((item) => item.editor === id).length,
              rotation: config.getConfig(G.EDITOR_ROTATION_ENABLED),
          }
        : undefined;
    return {
        assignments,
        ...(!assignments && memberIsStaff(member,holder) && isFeatureOn(holder,"editorAssignments") ? {
            assignmentHelp: config.getConfig(G.EDITOR_ROLE_IDS).length
                ? "An editor role is required to receive assignments and set a review limit."
                : "This server hasn’t chosen an editor role yet.",
        } : {}),
        contact: !user?.doNotContact,
        helper: !user?.disableRole,
        digest: canGetDigest(holder, member) ? config.getConfig(G.DIGEST_SUBSCRIBERS).includes(id) : undefined,
        subscriptions,
    };
}

const settingsId = codec<number>("settings-page", page => [String(page)], args =>
    args.length === 1 && /^[1-9]\d{0,8}$/.test(args[0]) ? Number(args[0]) : null);

export function settingsPage(data: Profile, requested = 1): Page {
    const sections: NonNullable<Page["sections"]> = [];
    const a = data.assignments;
    if (a) {
        const state = a.limit === 0 || !data.contact ? "Paused" : a.limit !== null && a.open >= a.limit ? "Full" : "Available";
        const detail = a.limit === 0 ? `Resume  ·  ${limitText(a.resume)}` : a.limit === null ? "No limit" : `Limit ${a.limit}`;
        const notes = [
            !a.rotation && "The server assigns reviews manually.",
            !data.contact && "Automatic contact is off.",
        ].filter(Boolean);
        sections.push({
            label: `Reviews  ·  ${state}`,
            text: [`${count(a.open, "open review")}  ·  ${detail}`, ...notes].join("\n"),
        });
    } else if (data.assignmentHelp) {
        sections.push({label:"Reviews  ·  Outside rotation",text:data.assignmentHelp});
    }
    const alerts = [
        `Automatic contact  ·  ${data.contact ? "On" : "Off"}`,
        data.digest !== undefined && `Weekly review DM  ·  ${data.digest ? "On" : "Off"}`,
        `Helper role  ·  ${data.helper ? "When earned" : "Off"}`,
    ].filter(Boolean);
    sections.push({ label: "Notifications & roles", text: alerts.join("\n"), divide: true });
    const n = data.subscriptions.length;
    const { page, pages, start, end } = pageBounds(n, 20, requested);
    sections.push({
        label: count(n, "subscription") + (pages > 1 ? ` · Page ${page} of ${pages}` : ""),
        text: n ? data.subscriptions.slice(start, end).map(id => `<#${id}>`).join("  ") : "No new submission alerts.",
        divide: true,
    });
    return {
        title: "Your settings",
        tone: "teal",
        icon: "settings",
        sections,
        controls: pageControls(page, pages, page => settingsId.write(page)),
        footer: a ? "Try “Pause my assignments” or “Set my limit to 3.”" : "Try “Notify me about new submissions in #redstone.”",
    };
}

export class SettingsPageButton implements Button<number> {
    readonly queuesTarget = true;
    readonly customId = settingsId;
    getID() { return this.customId.id; }
    getBuilder(page: number, label: string) { return button(settingsId.write(page), label); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, page: number) {
        if (!interaction.message.flags.has(MessageFlags.Ephemeral) || interaction.guildId !== holder.getGuildId()) {
            return answerEphemeral(interaction, "Open /llama settings to view your subscriptions.");
        }
        await interaction.deferUpdate();
        const owner = await preferenceMember(holder, interaction.user.id, interaction.channelId);
        const data = await profile(holder, owner);
        await interaction.editReply(await renderPage(settingsPage(data, page), canIllustrate(interaction.appPermissions)));
    }
}

function checkSetting(holder: GuildHolder, member: GuildMember, setting: Preference) {
    if (setting.setting === "capacity" && !editor(holder, member))
        throw new RequestError("Only an editor with assignments enabled can set a review limit.");
    if (setting.setting === "digest" && !canGetDigest(holder, member))
        throw new RequestError("The review digest is for endorsers and staff where the review board is enabled.");
}

/** Build an exact preview. Only requested changes appear in public. Previous values stay in the ticket. */
export async function preparePreference(
    holder: GuildHolder,
    member: GuildMember,
    setting: Preference,
    room?: string
): Promise<PreferencePlan> {
    checkSetting(holder, member, setting);
    const id = member.id;
    const owner = { actor: id, guild: holder.getGuildId() };
    if (setting.setting === "capacity") {
        const { limit, resume } = capacityOf(holder, id);
        if (setting.limit === "resume" && limit !== 0) throw new RequestError("Your review assignments aren’t paused.");
        const value = setting.limit === "resume" ? (resume ?? -1) : setting.limit;
        if (!Number.isInteger(value) || value < -1 || value > 100)
            throw new RequestError("Choose a whole number between 0 and 100, or remove your limit.");
        const paused = value === 0;
        const title = paused
            ? "Pause new assignments"
            : setting.limit === "resume"
              ? "Resume new assignments"
              : value === -1
                ? "Remove my review limit"
                : "Set my review limit";
        const effect = paused
            ? "You can still claim a review."
            : value === -1
              ? "No limit on open reviews."
              : `Up to ${count(value, "open review")}.`;
        const description = effect + " Your current reviews stay with you.";
        return {
            ...owner,
            setting,
            title,
            description,
            expected: JSON.stringify([limit, resume]),
            receipt: paused ? "New assignments paused. Your current reviews are unchanged." : `Review limit saved. ${effect}`,
        };
    }
    const { enabled } = setting;
    if (setting.setting === "subscription") {
        const all = setting.channel === "all";
        const forums = await archiveForums(holder, member);
        if (!all && (!forums.includes(setting.channel) || (room && !(await mayShare(holder, setting.channel, room)))))
            throw new RequestError("Please choose an archive forum you can read. Use /llama settings for a restricted forum.");
        const scope = all ? forums : [setting.channel];
        const prior = await holder.getUserSubscriptionManager().channelsFor(id);
        const following = scope.filter((channel) => prior.includes(channel));
        const ids = all && !enabled ? prior : scope;
        if (enabled && !ids.length) throw new RequestError("No accessible archive forums are available.");
        const where = all ? (enabled ? "all accessible archive forums" : "all archive forums") : `<#${setting.channel}>`;
        return {
            ...owner,
            setting,
            title: enabled ? "Subscribe to submissions" : "Stop submission alerts",
            description: enabled
                ? `Mention you on new submissions for ${where}.`
                : `Stop mentioning you on new submissions for ${where}.`,
            expected: { ids, following: all && !enabled ? prior : following },
            receipt: enabled ? `Subscribed to ${where}.` : `Unsubscribed from ${where}.`,
        };
    }
    const word = enabled ? "on" : "off";
    if (setting.setting === "digest") {
        return {
            ...owner,
            setting,
            title: `Turn ${word} my weekly digest`,
            description: enabled ? "Get a weekly DM when a submission is waiting on you." : "Stop weekly review DMs.",
            expected: String(holder.getConfigManager().getConfig(G.DIGEST_SUBSCRIBERS).includes(id)),
            receipt: `Weekly digest ${word}.`,
        };
    }
    const user = await holder.getUserManager().getUserData(id);
    if (user && user.id !== id) throw new RequestError("I couldn’t match your saved settings to your account.");
    if (setting.setting === "helper")
        return {
            ...owner,
            setting,
            title: `Turn ${word} my helper role`,
            description: enabled
                ? "Show the helper role when you meet this server’s requirements."
                : "Hide the helper role. You’ll keep your points.",
            expected: String(!user?.disableRole),
            receipt: enabled ? "Helper role enabled when earned." : "Helper role disabled.",
        };
    return {
        ...owner,
        setting,
        title: `Turn ${word} automatic contact`,
        description: enabled
            ? "Allow automatic contact again. Your review limit and subscriptions stay the same."
            : "Skip you for new editor assignments. Your current reviews, digest and subscriptions stay the same.",
        expected: String(!user?.doNotContact),
        receipt: `Automatic contact ${word}.`,
    };
}

export async function applyPreference(
    holder: GuildHolder,
    actor: string,
    channel: string,
    plan: PreferencePlan,
    shared: boolean
) {
    return changes(holder).run(async () => {
        if (actor !== plan.actor || holder.getGuildId() !== plan.guild)
            throw new RequestError("These preferences belong to another member or server.");
        const member = await preferenceMember(holder, actor, channel);
        const { setting } = plan;
        const live = await preparePreference(holder, member, setting, shared ? channel : undefined);
        if (
            JSON.stringify(live.expected) !== JSON.stringify(plan.expected) ||
            live.description !== plan.description ||
            live.title !== plan.title
        )
            throw new RequestError("Your settings changed since this preview. Ask again to review the current values.");
        checkSetting(holder, member, setting);
        switch (setting.setting) {
            case "capacity": {
                const value = setting.limit === "resume" ? (capacityOf(holder, actor).resume ?? -1) : setting.limit;
                await saveCapacity(holder, actor, value);
                break;
            }
            case "digest":
                await saveDigest(holder, actor, setting.enabled);
                break;
            case "subscription": {
                if (typeof live.expected === "string") throw new RequestError("Please check your subscriptions again.");
                const { ids, following } = live.expected;
                await holder
                    .getUserSubscriptionManager()
                    .update(actor, setting.channel === "all" && !setting.enabled ? null : ids, setting.enabled, following);
                break;
            }
            default:
                await saveFlag(holder, actor, member.user.username, setting.setting, setting.enabled);
        }
        return live.receipt;
    });
}
