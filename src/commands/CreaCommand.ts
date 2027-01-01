import type { KeyObject } from "node:crypto";
import { ChatInputCommandInteraction, InteractionContextType, MessageFlags, SlashCommandBuilder } from "discord.js";
import { GuildHolder } from "../GuildHolder.js";
import { Command } from "../interface/Command.js";
import { replyEphemeral } from "../utils/Util.js";
import { enabledCreaFeatures } from "../crea/CreaFeatures.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { signMessage } from "../crea/CreaGrant.js";
import { canManageCrea, sendToCrea } from "../crea/CreaClient.js";
import { withSubmission } from "../interaction/SubmissionGuard.js";
import { reviewCreaPublish } from "../crea/CreaPublishReview.js";
import { refreshTestingCredits } from "../crea/TestingCredits.js";
import type { Submission } from "../submissions/Submission.js";

/**
 * Staff controls for testing in Crea (decision 50): a submission's pool (raise or lower it, freeze it), blocking a
 * person, and choosing what of a submission's Crea session is published (`publish`, M5.2). Editors and guild admins only; Crea applies the signed request. Registered only where testWithCrea is on.
 */
export class CreaCommand implements Command {
    getID(): string {
        return "crea";
    }

    isAvailable(guildHolder: GuildHolder): boolean {
        return enabledCreaFeatures(guildHolder.getConfigManager().getConfig(GuildConfigs.CREA_FEATURES)).includes("testWithCrea");
    }

    getBuilder(_guildHolder: GuildHolder): SlashCommandBuilder {
        const builder = new SlashCommandBuilder()
            .setName(this.getID())
            .setDescription("Staff controls for testing submissions in Crea")
            .setContexts(InteractionContextType.Guild);
        builder.addSubcommand(sub => sub.setName("pool").setDescription("Raise or lower this submission's testing pool")
            .addNumberOption(option => option.setName("credits").setDescription("Credits added to the pool's limit (negative lowers it; replaces the last adjustment)").setRequired(true).setMinValue(-1_000_000).setMaxValue(1_000_000)));
        builder.addSubcommand(sub => sub.setName("freeze").setDescription("Stop testing spending on this submission"));
        builder.addSubcommand(sub => sub.setName("unfreeze").setDescription("Allow testing spending on this submission again"));
        builder.addSubcommand(sub => sub.setName("publish").setDescription("Choose what of this submission's Crea session is published with its entry"));
        builder.addSubcommand(sub => sub.setName("block").setDescription("Stop someone testing in Crea with this archive's budget")
            .addUserOption(option => option.setName("user").setDescription("Who").setRequired(true)));
        builder.addSubcommand(sub => sub.setName("unblock").setDescription("Let someone test in Crea again")
            .addUserOption(option => option.setName("user").setDescription("Who").setRequired(true)));
        return builder;
    }

    async execute(guildHolder: GuildHolder, interaction: ChatInputCommandInteraction): Promise<void> {
        const key = guildHolder.getBot().getCreaGrantKey();
        if (!this.isAvailable(guildHolder) || key === null) {
            await replyEphemeral(interaction, "Testing in Crea is not turned on for this archive.");
            return;
        }
        if (!canManageCrea(interaction, guildHolder)) {
            await replyEphemeral(interaction, "Only editors and admins can change testing in Crea.");
            return;
        }
        const archive = guildHolder.getGuild().id, by = interaction.user.id;
        const sub = interaction.options.getSubcommand();
        if (sub === "publish") {
            const submission = await withSubmission(guildHolder, interaction, null, { notFound: "Use this in a submission thread." });
            if (submission) await reviewCreaPublish(guildHolder, interaction, submission);
            return;
        }
        let message: string, done: string;
        let pool: Submission | undefined;
        if (sub === "block" || sub === "unblock") {
            const user = interaction.options.getUser("user", true);
            message = signMessage({ archive, kind: sub, user: user.id, by }, key);
            done = sub === "block" ? `<@${user.id}> can no longer test in Crea with this archive's budget.` : `<@${user.id}> can test in Crea again.`;
        } else {
            const submission = await withSubmission(guildHolder, interaction, null, { notFound: "Use this in a submission thread." });
            if (!submission) return;
            const amount = sub === "pool" ? interaction.options.getNumber("credits", true) : 0;
            if (sub !== "pool" && sub !== "freeze" && sub !== "unfreeze") return;
            ({ message, done } = poolChange(archive, submission.getId(), by, sub, amount, key));
            pool = submission;
        }
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        // Crea answers in the background: the submission's work queue never waits on another service (decision 41).
        void sendToCrea(message).then(
            () => {
                if (pool) void refreshTestingCredits(pool, true);
                return interaction.editReply({ content: done, allowedMentions: { parse: [] } });
            },
            (error: any) => interaction.editReply({ content: `Crea did not apply it: ${error?.message ?? error}. Try again in a moment.`, allowedMentions: { parse: [] } }),
        ).catch(error => console.warn("Could not answer /crea:", error));
    }
}


export function poolChange(archive: string, submission: string, by: string, action: "pool" | "freeze" | "unfreeze", amount: number, key: KeyObject) {
    if (!Number.isFinite(amount) || Math.abs(amount) > 1_000_000) throw new Error("Invalid testing limit.");
    const message = signMessage({ archive, kind: "pool", submission, action: action === "pool" ? "adjust" : action, amount, by }, key);
    const done = action === "pool" ? `This submission’s testing pool is now adjusted by ${amount} credits.` :
        action === "freeze" ? "Testing spending on this submission is frozen." : "Testing spending on this submission is allowed again.";
    return { message, done };
}
