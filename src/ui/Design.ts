import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    EmbedBuilder,
    MessageFlags,
    PermissionFlagsBits as P,
    SectionBuilder,
    SeparatorBuilder,
    TextDisplayBuilder,
    ThumbnailBuilder,
    type MessageActionRowComponentBuilder,
    type RepliableInteraction,
} from "discord.js";
import { MAX_DISPLAY_TEXT, MAX_COMPONENTS, splitText } from "../review/MessagePacking.js";
import { BUTTON_LABEL, BUTTONS_PER_ROW, checkText, CUSTOM_ID, requireLimit } from "./DiscordLimits.js";
import { truncateStringWithEllipsis } from "../utils/StringUtils.js";
import { iconFilename, iconPng, icons, type Icon } from "./Icons.js";

import { color, type Tone } from "./Colors.js";
export { color, type Tone };
export const silent = { parse: [] as never[], repliedUser: false };
export type Controls = ActionRowBuilder<MessageActionRowComponentBuilder>;
export type Section = {
    label?: string;
    text: string;
    /** A small action immediately beside the item it affects. */
    action?: ButtonBuilder;
    thumbnail?: { url: string; description: string };
    controls?: Controls;
    divide?: boolean;
};
export type Page = {
    title: string;
    /** Short context, normally omitted when the title is sufficient. */
    context?: string;
    description?: string;
    tone?: Tone;
    icon?: Icon;
    headerControls?: Controls[];
    sections?: Section[];
    footer?: string;
    controls?: Controls[];
};

export function clip(text: string, limit: number): string {
    return truncateStringWithEllipsis(text, limit, "…");
}
export const count = (n: number, noun: string, plural = noun + "s") => `${n.toLocaleString("en-US")} ${n === 1 ? noun : plural}`;

export function card(title: string, tone: Tone = "teal", description?: string) {
    const embed = new EmbedBuilder().setTitle(clip(title, 256)).setColor(color[tone]);
    if (description) embed.setDescription(clip(description, 4096));
    return embed;
}

type Permissions = { has(bit: bigint): boolean } | null | undefined;
export function canIllustrate(permissions: Permissions): boolean {
    return !!permissions?.has(P.AttachFiles);
}

/** A missing thumbnail is always preferable to losing a control or a response. */
async function iconAttachment(icon: Icon) {
    const bytes = await iconPng(icon).catch(() => null);
    if (!bytes) return;
    const name = iconFilename(icon);
    const { description } = icons[icon];
    return {
        url: "attachment://" + name,
        description,
        file: new AttachmentBuilder(bytes, { name, description }),
    };
}

/** A standard embed is used on messages that must remain editable by older Discord handlers. */
export async function illustrate(embed: EmbedBuilder, icon: Icon | undefined, show: boolean) {
    const art = show && icon ? await iconAttachment(icon) : undefined;
    if (art) embed.setThumbnail(art.url);
    return { embeds: [embed], files: art ? [art.file] : [], attachments: [] as [], allowedMentions: silent };
}

export function button(id: string, text: string, style: ButtonStyle = ButtonStyle.Secondary) {
    checkText(id, CUSTOM_ID, "The action identifier");
    const label = clip(text, BUTTON_LABEL);
    checkText(label, BUTTON_LABEL, "The button label");
    return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
}

export function buttons(...controls: ButtonBuilder[]) {
    requireLimit(controls.length && controls.length <= BUTTONS_PER_ROW, "Choose between one and five buttons for each row.");
    return new ActionRowBuilder<ButtonBuilder>().addComponents(...controls);
}

/** Budget both text and nested components. The decision controls follow the last part of their own item. */
export function sectionPages(sections: readonly Section[], perPage: number, budget = 3300): Section[][] {
    const pages: Section[][] = [[]];
    let used = 0,
        nodes = 0;
    for (const section of sections) {
        const heading = section.label ? `**${section.label}**\n` : "";
        const parts = splitText(heading + section.text, budget);
        for (const [index, text] of parts.entries()) {
            const last = index === parts.length - 1;
            const part: Section =
                parts.length === 1 && (section.label?.length ?? 0) <= 160
                    ? section
                    : {
                          text,
                          divide: section.divide,
                          action: last ? section.action : undefined,
                          thumbnail: last ? section.thumbnail : undefined,
                          controls: last ? section.controls : undefined,
                      };
            const cost = (part.action || part.thumbnail ? 4 : 2) + (part.controls ? part.controls.components.length + 1 : 0);
            if (pages.at(-1)!.length >= perPage || used + text.length > budget || nodes + cost > MAX_COMPONENTS - 9) {
                pages.push([]);
                used = 0;
                nodes = 0;
            }
            pages.at(-1)!.push(part);
            used += text.length;
            nodes += cost;
        }
    }
    return pages;
}

const display = (content: string) => new TextDisplayBuilder().setContent(content);
const divider = () => new SeparatorBuilder().setDivider(true);

/**
 * A self-contained Components V2 response. Keep all edits of this message in the same format.
 * Native sections give the action a visual owner even when the text wraps on mobile. Reserve
 * space for footers and controls independently of any long, member-written content.
 */
export async function page(model: Page, showArt = false) {
    const container = new ContainerBuilder().setAccentColor(color[model.tone ?? "teal"]);
    const sections = (model.sections ?? []).filter((section) => section.text || section.label);
    const footer = model.footer && clip(model.footer, 260);
    // Count the container, heading, accessories and each nested control. Decoration can give
    // up its space before an actual item or its action has to move to a separate page.
    const rowCost = (row?: Controls) => (row ? 1 + row.components.length : 0);
    const required =
        2 +
        (footer ? 1 : 0) +
        (model.headerControls ?? []).reduce((total, row) => total + rowCost(row), 0) +
        sections.reduce((total, s) => total + (s.action || s.thumbnail ? 3 : 1) + rowCost(s.controls), 0) +
        (model.controls ?? []).reduce((total, row) => total + rowCost(row), 0);
    requireLimit(required <= MAX_COMPONENTS, "This page has too many controls. Choose a smaller group.");
    const art = model.icon && showArt && required + 2 <= MAX_COMPONENTS
        ? await iconAttachment(model.icon) : undefined;
    let room = MAX_COMPONENTS - required - (art ? 2 : 0);
    const header = [
        model.context && `-# ${clip(model.context, 90)}`,
        `## ${clip(model.title, 160)}`,
        model.description && clip(model.description, sections.length ? 1000 : 3200),
    ]
        .filter(Boolean)
        .join("\n");
    if (art) {
        container.addSectionComponents(
            new SectionBuilder()
                .addTextDisplayComponents(display(header))
                .setThumbnailAccessory(new ThumbnailBuilder().setURL(art.url).setDescription(art.description))
        );
    } else container.addTextDisplayComponents(display(header));
    for (const row of model.headerControls ?? []) container.addActionRowComponents(row);

    let left = MAX_DISPLAY_TEXT - 10 - header.length - (footer?.length ?? 0);
    const values = sections.map((section) =>
        [section.label && `**${clip(section.label, 160)}**`, section.text].filter(Boolean).join("\n")
    );
    let needed = values.reduce((total, value) => total + value.length, 0);
    for (const [i, section] of sections.entries()) {
        const value = values[i];
        const size = needed <= left ? value.length : Math.floor(left / (sections.length - i));
        const text = display(clip(value, size));
        left -= text.data.content!.length;
        needed -= value.length;
        if (room > 0 && (section.divide ?? (i === 0 || !!section.action))) {
            container.addSeparatorComponents(divider());
            room--;
        }
        if (section.action) {
            container.addSectionComponents(
                new SectionBuilder().addTextDisplayComponents(text).setButtonAccessory(section.action)
            );
        } else if (section.thumbnail) {
            container.addSectionComponents(new SectionBuilder().addTextDisplayComponents(text)
                .setThumbnailAccessory(new ThumbnailBuilder().setURL(section.thumbnail.url).setDescription(section.thumbnail.description)));
        } else container.addTextDisplayComponents(text);
        if (section.controls) container.addActionRowComponents(section.controls);
    }
    if (footer) container.addTextDisplayComponents(display("-# " + footer));
    for (const row of model.controls ?? []) container.addActionRowComponents(row);
    return {
        flags: MessageFlags.IsComponentsV2 as const,
        components: [container],
        files: art ? [art.file] : [],
        attachments: [] as [],
        allowedMentions: silent,
    };
}
export type Screen = Awaited<ReturnType<typeof page>>;

export const privateScreen = (screen: Screen) => ({
    ...screen,
    flags: [MessageFlags.IsComponentsV2, MessageFlags.Ephemeral] as const,
});

/** Use a follow-up when a menu reset or another private response already acknowledged the interaction. */
export async function sendPrivatePage(interaction: RepliableInteraction, model: Page) {
    const payload = privateScreen(await page(model, canIllustrate(interaction.appPermissions)));
    if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
    else await interaction.reply(payload);
}

/** Buttons sent before the upgrade can still update a classic message with text or embeds. */
export function replacePage(screen: Screen, message: { flags?: { has(flag: MessageFlags): boolean } } | undefined) {
    return message?.flags && !message.flags.has(MessageFlags.IsComponentsV2) ? { ...screen, content: null, embeds: [] } : screen;
}
