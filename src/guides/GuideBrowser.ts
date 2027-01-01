import {
    ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder, StringSelectMenuBuilder,
    type AnySelectMenuInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type Interaction, type ModalSubmitInteraction,
} from "discord.js";
import { codec } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import type { Menu } from "../interface/Menu.js";
import type { Modal } from "../interface/Modal.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { button, buttons, card, clip, count, silent, type Controls } from "../ui/Design.js";
import { isGuideMaintainer } from "./GuideAccess.js";
import { acceptedGuideItems } from "./GuideCheck.js";
import { updateGuideMessages } from "./GuideDigest.js";
import { forumAddress, visibleGuideForum } from "./GuideForum.js";
import { categoryName, guideFields, pageId, readGuideEdits, scopeCode, scopeError, sourceCategories, type GuidePage } from "./GuideFields.js";
import { changeGuides, readGuides } from "./GuideStore.js";
import { kindLabels, scopeKey, scopeLabel, strengthHelp, strengthLabels, WHOLE_SERVER, type GuideItem } from "./GuideTypes.js";

const perPage = 6;
const disabled = "Testing guides are turned off in this archive.";
const restricted = "Only editors and guide maintainers can edit this guide.";
const changed = "This item changed or was retired. Open /guide show to see the latest version.";

/** Read from this archive on every click so retired items disappear and new approvals become visible. */
export async function guidePage(holder: GuildHolder, request: GuidePage, viewer?: Interaction, filterPage = 1) {
    const manage = viewer && isGuideMaintainer(viewer, holder);
    const channels = await holder.getRepositoryManager().getChannelReferences();
    const category = request.category && scopeCode(request.category, channels);
    if (request.category && !category) {
        return { content: scopeError, components: [], embeds: [], allowedMentions: silent };
    }
    const [files, visible] = await Promise.all([readGuides(holder), visibleGuideForum(holder, viewer)]);
    const items = acceptedGuideItems(files.items, category);
    const pages = Math.max(1, Math.ceil(items.length / perPage));
    const page = Math.max(1, Math.min(request.page, pages));
    const start = (page - 1) * perPage;
    const shown = items.slice(start, start + perPage);
    const title = category ? categoryName(category, channels) : "All categories";
    const embed = card(`Testing guide · ${title}`, "sand");
    const shared = items.filter(item => item.scope.guild).length;
    const local = items.length - shared;
    if (!items.length) embed.setDescription("No accepted guide items yet." + (manage ? " Use /guide add to write one." : ""));
    else if (category === WHOLE_SERVER || !local) embed.setDescription("These checks apply in every category.");
    else if (shared) embed.setDescription(`${shared} server-wide · ${local} category-specific`);
    for (const [index, item] of shown.entries()) {
        const where = categoryName(scopeKey(item.scope), channels);
        const limits = [item.scope.version, item.scope.tags?.join(", ")].filter(Boolean).join(" · ");
        const short = item.text.length <= 225 && !item.text.includes("\n");
        const heading = `${start + index + 1}. ${short ? item.text : kindLabels[item.kind]}`;
        const thread = visible && forumAddress(holder, item.id);
        const details = [where, short && kindLabels[item.kind], `${strengthLabels[item.strength]} (${strengthHelp[item.strength].toLowerCase()})`,
            clip(limits, 120), thread && `[Discussion](<${thread}>)`];
        const value = (short ? "" : item.text + "\n") + "-# " + details.filter(Boolean).join(" · ");
        embed.addFields({ name: heading, value });
    }
    embed.setFooter({ text: `${count(items.length, "accepted item")} · Page ${page} of ${pages}` });
    const nav = new GuidePageButton();
    const actions = [];
    if (page > 1) actions.push(nav.getBuilder({ page: page - 1, category }, "Previous"));
    if (page < pages) actions.push(nav.getBuilder({ page: page + 1, category }, "Next"));
    if (category) actions.push(nav.getBuilder({ page: 1 }, "All categories"));
    if (category !== WHOLE_SERVER && shared && local) actions.push(nav.getBuilder({ page: 1, category: WHOLE_SERVER }, "Whole server only"));
    const forum = visible && forumAddress(holder);
    if (forum) actions.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(forum).setLabel("Browse testing forum"));
    const components: Controls[] = actions.length ? [buttons(...actions)] : [];
    const codes = new Set(files.items.flatMap(item => item.status === "accepted" && item.scope.category ? [item.scope.category] : []));
    const choices = channels.filter(channel => codes.has(channel.code)).map(channel => ({
        value: channel.code, label: categoryName(channel.code, channels),
    }));
    if (choices.length) {
        const filter = new GuideFilterMenu().getBuilder(choices, filterPage, { category, page });
        components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(filter));
    }
    if (manage && shown.length) {
        const edit = new GuideItemMenu().getBuilder(shown, { category, page });
        components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(edit));
    }
    return { embeds: [embed], components, allowedMentions: silent };
}

export class GuidePageButton implements Button<GuidePage> {
    readonly queuesTarget = true;
    readonly customId = pageId("gd-page");
    getID() { return this.customId.id; }
    getBuilder(request: GuidePage, label: string) { return button(this.customId.write(request), label); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, request: GuidePage) {
        if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, disabled);
        await interaction.deferUpdate();
        await interaction.editReply({ content: null, ...await guidePage(holder, request, interaction) });
    }
}

/** Only categories with their own extra checks need an entry. Slash autocomplete searches all categories. */
export class GuideFilterMenu implements Menu<GuidePage> {
    readonly queuesTarget = true;
    readonly customId = pageId("gd-filter");
    getID() { return this.customId.id; }
    getBuilder(choices: { value: string; label: string }[], number: number, request: GuidePage) {
        const size = choices.length <= 25 ? 25 : 23;
        const pages = Math.ceil(choices.length / size);
        const current = Math.max(1, Math.min(pages, number));
        const menu = new StringSelectMenuBuilder().setCustomId(this.customId.write(request))
            .setPlaceholder("Show checks for a category" + (pages > 1 ? ` · ${current}/${pages}` : ""));
        if (current > 1) menu.addOptions({ label: "Previous categories", value: "page:" + (current - 1) });
        menu.addOptions(choices.slice((current - 1) * size, current * size));
        if (current < pages) menu.addOptions({ label: "More categories", value: "page:" + (current + 1) });
        return menu;
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, request: GuidePage) {
        if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, disabled);
        const value = interaction.values[0];
        const next = /^page:(\d{1,8})$/.exec(value);
        await interaction.deferUpdate();
        const view = await guidePage(holder, next ? request : { category: value, page: 1 },
            interaction, next ? Number(next[1]) : 1);
        await interaction.editReply({ content: null, ...view });
    }
}

export class GuideItemMenu implements Menu<GuidePage> {
    readonly queuesTarget = true;
    readonly customId = pageId("gd-item");
    getID() { return this.customId.id; }
    getBuilder(items: GuideItem[], request: GuidePage) {
        return new StringSelectMenuBuilder().setCustomId(this.customId.write(request)).setPlaceholder("Edit an accepted item…")
            .addOptions(items.map((item, i) => ({
                label: clip(`${(request.page - 1) * perPage + i + 1}. ${item.text.replace(/\s+/g, " ")}`, 100),
                description: `${scopeLabel(item.scope)} · ${kindLabels[item.kind]} · ${strengthLabels[item.strength]}`,
                value: item.id,
            })));
    }
    async execute(holder: GuildHolder, interaction: AnySelectMenuInteraction, request: GuidePage) {
        await openAcceptedEditor(holder, interaction, interaction.values[0], undefined, request);
    }
}

export async function openAcceptedEditor(holder: GuildHolder, interaction: ChatInputCommandInteraction | AnySelectMenuInteraction | ButtonInteraction,
    id: string, category?: string, request?: GuidePage) {
    if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, disabled);
    if (!isGuideMaintainer(interaction, holder)) return answerEphemeral(interaction, restricted);
    const [files, channels] = await Promise.all([readGuides(holder), holder.getRepositoryManager().getChannelReferences()]);
    const item = files.items.find(candidate => candidate.id === id && candidate.status === "accepted");
    if (!item) return answerEphemeral(interaction, changed);
    const selected = category ? scopeCode(category, channels) : scopeKey(item.scope);
    if (!selected) return answerEphemeral(interaction, scopeError);
    const form = new GuideUpdateModal().getBuilder(item, request);
    form.addLabelComponents(...guideFields(item, channels, sourceCategories(files, item), selected));
    await interaction.showModal(form);
}

type EditTarget = { id: string; version: number; returnTo?: GuidePage };

export class GuideUpdateModal implements Modal<EditTarget> {
    readonly customId = codec<EditTarget>("gd-update", value => [
        value.id, String(value.version), String(value.returnTo?.page ?? 0), value.returnTo?.category ?? "",
    ], args => {
        if (args.length !== 4 || !args[0] || !/^\d{1,9}$/.test(args[1]) || !/^\d{1,9}$/.test(args[2])) return null;
        const returnTo = args[2] === "0" ? undefined : { category: args[3] || undefined, page: Number(args[2]) };
        return { id: args[0], version: Number(args[1]), returnTo };
    });
    getID() { return this.customId.id; }
    getBuilder(item: GuideItem, returnTo?: GuidePage) {
        return new ModalBuilder().setTitle("Edit accepted guide item")
            .setCustomId(this.customId.write({ id: item.id, version: item.history.length, returnTo }));
    }
    async execute(holder: GuildHolder, interaction: ModalSubmitInteraction, target: EditTarget) {
        if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, disabled);
        if (!isGuideMaintainer(interaction, holder)) return answerEphemeral(interaction, restricted);
        const edit = readGuideEdits(interaction.fields, await holder.getRepositoryManager().getChannelReferences());
        if (!edit) return answerEphemeral(interaction, "Write 10 to 500 characters and choose a valid strength, scope and type.");
        const update = target.returnTo && interaction.isFromMessage() && interaction.message.flags.has(MessageFlags.Ephemeral);
        if (update) await interaction.deferUpdate();
        else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        let content = changed;
        await changeGuides(holder, `edited ${target.id}`, files => {
            const item = files.items.find(candidate => candidate.id === target.id);
            if (!item || item.status !== "accepted" || item.history.length !== target.version) return false;
            const next = edit(item);
            const before = scopeLabel(item.scope);
            if (next.text === item.text && next.strength === item.strength && next.kind === item.kind && scopeKey(next.scope) === scopeKey(item.scope)) {
                content = "No changes to save.";
                return false;
            }
            Object.assign(item, next);
            const note = before === scopeLabel(item.scope) ? undefined : `${before} → ${scopeLabel(item.scope)}`;
            item.history.push({ at: Date.now(), by: interaction.user.id, action: "edited", note });
            content = `Saved. Applies to **${scopeLabel(item.scope)}**.`;
            return true;
        });
        const view = update && target.returnTo ? await guidePage(holder, target.returnTo, interaction) : {};
        await interaction.editReply({ ...view, content, allowedMentions: silent });
        await updateGuideMessages(holder);
    }
}
