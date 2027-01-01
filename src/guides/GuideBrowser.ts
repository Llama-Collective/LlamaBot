import type { ButtonInteraction } from "discord.js";
import { codec } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { button, buttons, card, clip, count, silent } from "../ui/Design.js";
import { acceptedGuideItems } from "./GuideCheck.js";
import { readGuides } from "./GuideStore.js";
import type { GuideItemKind } from "./GuideTypes.js";

type GuidePage = { page: number; category?: string };
const browse = codec<GuidePage>("gd-page", value => [String(value.page), value.category ?? ""], args => {
    if (args.length !== 2 || !/^[1-9]\d{0,8}$/.test(args[0]) || args[1].length > 64) return null;
    return { page: Number(args[0]), category: args[1] || undefined };
});
const labels: Record<GuideItemKind, string> = {
    "test-set": "Test set", procedure: "Procedure", check: "Check", pitfall: "Pitfall", limit: "Crea limit",
};
const perPage = 6;

/** Read from this archive on every click so retired items disappear and new approvals become visible. */
export async function guidePage(holder: GuildHolder, request: GuidePage) {
    const category = request.category?.trim().toUpperCase();
    const channels = await holder.getRepositoryManager().getChannelReferences();
    const names = new Map(channels.map(channel => [channel.code.toUpperCase(), channel.name]));
    const name = (code: string) => {
        const title = names.get(code.toUpperCase());
        return title ? `${clip(title, 80)} (${code})` : code;
    };
    if (category && !names.has(category)) {
        return { content: "Use an archive channel code from this server.", components: [], embeds: [], allowedMentions: silent };
    }
    const items = acceptedGuideItems((await readGuides(holder)).items, category);
    const pages = Math.max(1, Math.ceil(items.length / perPage));
    const page = Math.min(request.page, pages);
    const embed = card(category ? `Testing guide · ${name(category)}` : "Testing guides · All categories", "sand");
    if (!items.length) embed.setDescription("No accepted guide items yet.");
    for (const item of items.slice((page - 1) * perPage, page * perPage)) {
        const heading = [!category && name(item.scope.category), labels[item.kind], item.strength].filter(Boolean).join(" · ");
        const scope = [item.scope.version, item.scope.tags?.join(", ")].filter(Boolean).join(" · ");
        const detail = [clip(scope, 120), `\`${item.id}\``].filter(Boolean).join(" · ");
        embed.addFields({ name: clip(heading, 180), value: `${item.text}\n${detail}` });
    }
    embed.setFooter({ text: `${count(items.length, "accepted item")} · Page ${page} of ${pages}` });
    const nav = new GuidePageButton();
    const actions = [];
    if (page > 1) actions.push(nav.getBuilder({ page: page - 1, category }, "Previous"));
    if (page < pages) actions.push(nav.getBuilder({ page: page + 1, category }, "Next"));
    if (category) actions.push(nav.getBuilder({ page: 1 }, "All categories"));
    return { embeds: [embed], components: actions.length ? [buttons(...actions)] : [], allowedMentions: silent };
}

export class GuidePageButton implements Button<GuidePage> {
    readonly queuesTarget = true;
    readonly customId = browse;
    getID() { return browse.id; }
    getBuilder(request: GuidePage, label: string) { return button(browse.write(request), label); }
    async execute(holder: GuildHolder, interaction: ButtonInteraction, request: GuidePage) {
        if (!isFeatureOn(holder, "testingGuides")) return answerEphemeral(interaction, "Testing guides are turned off in this archive.");
        await interaction.deferUpdate();
        await interaction.editReply(await guidePage(holder, request));
    }
}
