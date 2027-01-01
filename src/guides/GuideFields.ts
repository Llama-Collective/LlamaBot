import { LabelBuilder, TextInputBuilder, TextInputStyle, type ModalSubmitFields } from "discord.js";
import type { ArchiveChannelReference } from "../archive/RepositoryConfigs.js";
import { codec } from "../components/CustomIds.js";
import { editableText, SELECT_OPTIONS } from "../ui/DiscordLimits.js";
import { clip } from "../ui/Design.js";
import { choiceValue, singleChoice } from "../ui/ModalChoices.js";
import {
    GUIDE_KINDS, GUIDE_STRENGTHS, guideScope, kindLabels, scopeKey, strengthHelp, strengthLabels,
    WHOLE_SERVER, type GuideFiles, type GuideItem,
} from "./GuideTypes.js";

type Channels = readonly Pick<ArchiveChannelReference, "code" | "name">[];
export type GuidePage = { page: number; category?: string };
export const pageId = (id: string) => codec<GuidePage>(id, value => [String(value.page), value.category ?? ""], args => {
    if (args.length !== 2 || !/^[1-9]\d{0,8}$/.test(args[0]) || args[1].length > 64) return null;
    return { page: Number(args[0]), category: args[1] || undefined };
});
export const scopeError = "Choose Whole server or an archive channel code from this server.";

export function scopeCode(input: string, channels: Channels): string | undefined {
    const code = input.trim().toUpperCase();
    return code === WHOLE_SERVER ? code : channels.find(channel => channel.code.toUpperCase() === code)?.code;
}

export function categoryName(code: string, channels: Channels) {
    if (code === WHOLE_SERVER) return "Whole server";
    const name = channels.find(channel => channel.code.toUpperCase() === code.toUpperCase())?.name
        .replace(/[-_]+/g, " ").replace(/^./, first => first.toUpperCase());
    return name ? `${clip(name, 60)} (${code})` : code;
}

export function sourceCategories(files: GuideFiles, item: GuideItem) {
    return new Set(files.observations.filter(row => item.evidence.includes(row.id)).map(row => row.category));
}

export const strengthOptions = GUIDE_STRENGTHS.map(value => ({ value, label: strengthLabels[value], description: strengthHelp[value] }));
export const kindOptions = GUIDE_KINDS.map(value => ({ value, label: kindLabels[value] }));

/** Keep the scope from the card selected. The evidence category is always available alongside Whole server. */
export function guideFields(item: GuideItem, channels: Channels, sources: ReadonlySet<string>, selected = scopeKey(item.scope)) {
    const text = new TextInputBuilder().setCustomId("text").setStyle(TextInputStyle.Paragraph)
        .setMinLength(10).setMaxLength(500).setValue(editableText(item.text, "The guide item", 500)).setRequired(true);
    const codes = new Set([WHOLE_SERVER, selected, scopeKey(item.scope)]);
    const shortList = channels.length < SELECT_OPTIONS;
    for (const { code } of channels) {
        if (sources.has(code) || (shortList && item.status === "accepted")) codes.add(code);
    }
    const options = [...codes].slice(0, SELECT_OPTIONS).map(value => ({
        value, label: categoryName(value, channels),
        description: value === WHOLE_SERVER ? "Use in every category on this server" : "Use only in this category",
    }));
    const scope = singleChoice("scope", "Applies to", options, selected);
    if (!shortList && item.status === "accepted") scope.setDescription("To pick another category by name, use /guide edit and set category.");
    return [
        new LabelBuilder().setLabel("Testing instruction").setTextInputComponent(text),
        singleChoice("strength", "Strength", strengthOptions, item.strength),
        scope, singleChoice("kind", "Type of guidance", kindOptions, item.kind),
    ];
}

export function guideInputValues(fields: ModalSubmitFields) {
    const text = fields.getTextInputValue("text").trim();
    const value = choiceValue(fields, "strength")?.toLowerCase();
    const strength = GUIDE_STRENGTHS.find(option => option === value);
    const selected = choiceValue(fields, "kind");
    const kind = GUIDE_KINDS.find(option => option === selected);
    return { text, strength, kind };
}

/** Old proposal forms lacked scope and kind. A missing field in one of those forms preserves its original value. */
export function readGuideEdits(fields: ModalSubmitFields, channels: Channels, legacy = false) {
    const { text, strength, kind } = guideInputValues(fields);
    const code = scopeCode(choiceValue(fields, "scope") ?? "", channels);
    if (text.length < 10 || text.length > 500 || !strength) return;
    if ((!kind || !code) && (!legacy || fields.fields.has("kind") || fields.fields.has("scope"))) return;
    return (item: GuideItem) => ({
        text, strength, kind: kind ?? item.kind, scope: code ? guideScope(code, item.scope) : item.scope,
    });
}
