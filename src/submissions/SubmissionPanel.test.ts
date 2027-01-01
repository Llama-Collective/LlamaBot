import "../testing/nativeStubs.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, type Message } from "discord.js";
import { ConfigManager } from "../config/ConfigManager.js";
import { fakeGuild } from "../testing/FakeGuild.js";
import type { Submission } from "./Submission.js";
import { SubmissionConfigs as C } from "./SubmissionConfigs.js";
import { SubmissionStatus } from "./SubmissionStatus.js";
import { renderPanelSections } from "./PanelSections.js";
import { outbound } from "../ui/Outbound.js";

const { refreshViewedPanel } = await import("./SubmissionPanel.js");

test("open feedback is bounded, oldest first, and leaves hidden details and resolved items out of the public checklist", async () => {
    const { StarterEmbed } = await import("../embed/StarterEmbed.js");
    const holder = fakeGuild(["panel", "submissionAgent", "archiveHealth"]);
    const cfg = new ConfigManager("panel-never-written.json");
    const thread = { id: "150000000000000001", guildId: holder.getGuildId(), ownerId: "150000000000000002" };
    Object.assign(holder, { getBot: () => ({ getCreaGrantKey: () => null }) });
    const sub = {
        getId: () => thread.id,
        getConfigManager: () => cfg,
        getGuildHolder: () => holder,
        getSubmissionChannel: async () => thread,
        getRevisionsManager: () => ({ getCurrentRevision: () => null }),
        areEndorsersRequired: () => false,
        isPublishable: () => false,
    } as unknown as Submission;
    const items = Array.from({ length: 70 }, (_, i) => ({
        id: "test" + i,
        kind: "question" as const,
        text: "Message " + i + " ||hidden|| @everyone https://example.org/?token=key " + "long ".repeat(80),
        authorId: thread.ownerId,
        messageId: String(BigInt(thread.id) + BigInt(i)),
        at: i,
        source: "person" as const,
        addressedTo: "reviewers",
        state: i === 0 ? ("resolved" as const) : ("open" as const),
        report: i === 2,
    }));
    cfg.setConfig(C.FEEDBACK, items.reverse());
    const extras = await renderPanelSections(sub);
    const panel = await StarterEmbed.create(sub, extras);
    const value = panel.getEmbed().data.fields?.find((field) => field.name === "Open feedback")?.value;
    assert.ok(value && value.length <= 1024);
    assert.match(value, /Message 1.*150000000000000002>[\s\S]*reader reported[\s\S]*Message 3[\s\S]*66 more open/);
    assert.doesNotMatch(value, /hidden|everyone|token=|Message [024]|150000000000000003>/);
    await outbound(await panel.payload(false), "exact");
    cfg.setConfig(
        C.FEEDBACK,
        items.map((item) => ({ ...item, state: "resolved" }))
    );
    const settled = await renderPanelSections(sub);
    assert.deepEqual(settled.parts.find((section) => section.id === "feedback")?.part.lines, []);
    assert.doesNotMatch(JSON.stringify((await StarterEmbed.create(sub, settled)).getEmbed()), /Open feedback|Message 1/);
});

test("More upgrades only the stored open checklist, once, without re-posting or transitioning the submission", async () => {
    const holder = fakeGuild();
    const cfg = new ConfigManager("panel-never-written.json");
    const client = { user: { id: "bot" } };
    Object.assign(holder, { getBot: () => ({ client, getCreaGrantKey: () => null }) });
    const thread = {
        id: "thread",
        guildId: holder.getGuildId(),
        ownerId: "creator",
        isThread: () => true,
        isDMBased: () => false,
        permissionsFor: () => ({ has: () => false }),
    };
    const sub = {
        getGuildHolder: () => holder,
        getConfigManager: () => cfg,
        getId: () => thread.id,
        getSubmissionChannel: async () => thread,
        getRevisionsManager: () => ({ getCurrentRevision: () => null }),
        areEndorsersRequired: () => false,
        isPublishable: () => false,
        statusUpdated: async () => assert.fail("must not trigger a status change"),
        save: async () => assert.fail("must not rewrite the original submission"),
    } as unknown as Submission;
    const sent: unknown[] = [];
    const current = {
        id: "pinned",
        client,
        author: { id: "bot" },
        guildId: thread.guildId,
        channel: thread,
        channelId: thread.id,
        embeds: [{ description: "Old layout" }],
        edit: async (payload: unknown) => sent.push(payload),
    };
    cfg.setConfig(C.STATUS_MESSAGE_ID, current.id);
    const extras = { headline: null, parts: [] };
    const refresh = (partial = {}) => refreshViewedPanel(sub, { ...current, ...partial } as unknown as Message, extras);
    for (const change of [
        { id: "other" },
        { author: { id: "someone" } },
        { guildId: "elsewhere" },
        { channelId: "other" },
        { webhookId: "other" },
        { channel: { ...thread, archived: true } },
        { channel: { ...thread, locked: true } },
    ])
        await refresh(change);
    cfg.setConfig(C.STATUS, SubmissionStatus.ACCEPTED);
    await refresh();
    assert.equal(sent.length, 0);
    cfg.setConfig(C.STATUS, SubmissionStatus.NEW);
    await refresh();
    assert.equal(sent.length, 1);
    const message = JSON.parse(JSON.stringify(sent[0]));
    assert.equal(message.embeds[0].title, "Who designed this?");
    assert.deepEqual(message.allowedMentions.parse, []);
    const rows = () =>
        message.components.map((data: ReturnType<ActionRowBuilder<ButtonBuilder>["toJSON"]>) =>
            ActionRowBuilder.from<ButtonBuilder>(data)
        );
    await refresh({ embeds: message.embeds, components: rows() });
    assert.equal(sent.length, 1);

    const oldRows = rows();
    oldRows[0].addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary).setCustomId("old").setLabel("Test with Crea"));
    await refresh({ embeds: message.embeds, components: oldRows });
    assert.equal(sent.length, 2, "unchanged text must not leave a retired button on the checklist");
    const updated = JSON.parse(JSON.stringify(sent[1]));
    assert.deepEqual(updated.components, message.components);
    const echoed = rows();
    echoed[0].setId(1);
    echoed[0].components.forEach((button: ButtonBuilder, index: number) => button.setId(index + 2).setDisabled(false));
    await refresh({ embeds: updated.embeds, components: echoed });
    assert.equal(sent.length, 2, "Discord-generated IDs and explicit defaults must not trigger a second edit");
    echoed[0].components[0].setCustomId("obsolete");
    await refresh({ embeds: updated.embeds, components: echoed });
    assert.equal(sent.length, 3, "a previous handler with the same button label still needs to be upgraded");
    const withArt = { ...thread, permissionsFor: () => ({ has: () => true }) };
    cfg.setConfig(C.ON_HOLD, true);
    await refresh({ channel: withArt, embeds: updated.embeds, components: rows() });
    const held = JSON.parse(JSON.stringify(sent[3]));
    const icon = held.embeds[0].thumbnail.url.slice("attachment://".length);
    assert.equal(icon, "llamabot-icon-hold.png");
    const missing = { ...held.embeds[0], thumbnail: undefined };
    await refresh({ channel: withArt, embeds: [missing], components: rows() });
    assert.equal(sent.length, 5, "an existing held panel without art gains its icon when opened");
    const oldName = "llamabot-hold.png";
    await refresh({
        channel: withArt, components: rows(),
        embeds: [{ ...missing, thumbnail: { url: `https://cdn.discordapp.com/attachments/1/2/${oldName}` } }],
        attachments: [{ id: "old", name: oldName }],
    });
    assert.equal(sent.length, 6, "replace old artwork even when the checklist text is unchanged");
    const replaced = JSON.parse(JSON.stringify(sent[5]));
    assert.equal(replaced.files[0].name, icon);
    assert.deepEqual(replaced.attachments, []);
    const echoedIcon = { ...missing, thumbnail: { url: `https://cdn.discordapp.com/attachments/1/2/${icon}?ex=123` } };
    await refresh({ channel: withArt, embeds: [echoedIcon], components: rows() });
    assert.equal(sent.length, 6, "the Discord CDN URL refers to the same icon");
});

function threadFixture(archived = true) {
    const holder = fakeGuild();
    const cfg = new ConfigManager("thread-never-written.json");
    const client = { user: { id: "bot" } };
    const events: string[] = [];
    Object.assign(holder, {
        getBot: () => ({ client, getCreaGrantKey: () => null }),
        getSchemaStyles: () => ({}),
        getGuild: () => ({ channels: { fetch: async () => ({ type: ChannelType.GuildForum, availableTags: [] }) } }),
    });
    const thread = {
        id: "thread", name: "Draft", ownerId: null, parentId: "parent", appliedTags: [], client,
        guildId: holder.getGuildId(), archived, isThread: () => true, isDMBased: () => false,
        permissionsFor: () => ({ has: () => false }),
        setArchived: async (value: boolean) => {
            events.push(value ? "closed" : "opened");
            thread.archived = value;
        },
        messages: { fetch: async () => ({ client, channel: thread, edit: async () => { events.push("edited"); } }) },
        send: async () => { throw new Error("Could not post the missing panel"); },
    };
    const sub = {
        getConfigManager: () => cfg, getGuildHolder: () => holder, getId: () => thread.id,
        getSubmissionChannel: async (readOnly = false) => {
            if (!readOnly && thread.archived) await thread.setArchived(false);
            return thread;
        },
        getRevisionsManager: () => ({ getCurrentRevision: () => null }),
        areEndorsersRequired: () => false, isPublishable: () => false,
    } as unknown as Submission;
    cfg.setConfig(C.STATUS_MESSAGE_ID, "pinned");
    return { thread, holder, cfg, sub, events };
}

test("status updates restore the original archive state even if a panel cannot be fetched or created", async t => {
    const { statusUpdated } = await import("./SubmissionFlow.js");
    const logged = t.mock.method(console, "error", () => {});
    for (const archived of [true, false]) {
        for (const missingId of [false, true]) {
            const { thread, cfg, sub, events } = threadFixture(archived);
            if (missingId) cfg.deleteConfig(C.STATUS_MESSAGE_ID);
            thread.messages.fetch = async () => { throw new Error("offline"); };
            await statusUpdated(sub);
            assert.deepEqual(events, archived ? ["opened", "closed"] : []);
            assert.equal(thread.archived, archived);
        }
    }
    assert.equal(logged.mock.callCount(), 4);
});

test("reading the checklist and private draft does not reopen a discussion", async () => {
    const { StarterEmbed } = await import("../embed/StarterEmbed.js");
    const { RevisionEmbed } = await import("../embed/RevisionEmbed.js");
    const { sub, events } = threadFixture();
    await StarterEmbed.create(sub);
    await RevisionEmbed.render(sub, { records: {}, styles: {}, references: [] } as unknown as import("./Revision.js").Revision);
    assert.deepEqual(events, []);
});

test("the thread stays open until subscriber work finishes and unknown contacts do not produce a broken mention", async () => {
    const { statusUpdated } = await import("./SubmissionFlow.js");
    const { sub, cfg, thread, holder, events } = threadFixture();
    cfg.setConfig(C.ARCHIVE_CHANNEL_ID, "archive");
    cfg.setConfig(C.IMAGES, []);
    cfg.setConfig(C.ATTACHMENTS, []);
    cfg.setConfig(C.TAGS, []);
    cfg.setConfig(C.AUTHORS, []);
    Object.assign(sub, { getRevisionsManager: () => ({ getCurrentRevision: () => ({ id: "draft" }), getRevisionById: async () => null }) });
    Object.assign(holder, {
        getUserSubscriptionManager: () => ({ getSubscribersForChannel: async () => {
            await new Promise(resolve => setImmediate(resolve));
            events.push("subscribers");
            return [];
        } }),
    });
    Object.assign(thread, { send: async ({ content }: { content: string }) => events.push(content) });
    await statusUpdated(sub);
    assert.deepEqual(events, ["opened", "edited", "Your draft is ready to publish.", "subscribers", "closed"]);
});
