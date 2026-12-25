import type { ChatInputCommandInteraction } from "discord.js";
import type { GuildHolder } from "../GuildHolder.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { JobStopped, withJob, type JobInfo } from "./Jobs.js";

/** Long-running existing commands share the same registry and cancellation rules as mentions. */
export function commandJob(name: string, verb: string): JobInfo | undefined {
    const command = name + "/" + verb;
    switch (command) {
        case "mwa/republisheverything": return { kind: "Republish archive", admin: true };
        case "mwa/setuparchives": return { kind: "Set up archive forums", admin: true, atomic: true };
        case "mwa/refreshdesignerroles": return { kind: "Refresh designer roles", admin: true, atomic: true };
        case "mwa/applyglobaltags": return { kind: "Apply global tags", admin: true, atomic: true };
        case "editorpowers/closeposts": return { kind: "Close archive posts" };
        case "editorpowers/closesubmissions": return { kind: "Close completed submissions" };
        case "editorpowers/makeindex": return { kind: "Index archive forums" };
        case "editorpowers/forceretag": return { kind: "Refresh archive references", atomic: true };
        case "editorpowers/publish": return { kind: "Publish submission", atomic: true };
        case "editorpowers/retract": return { kind: "Retract submission", atomic: true };
        case "debug/importlrs": case "debug/importaca": return { kind: "Legacy import", admin: true };
        case "debug/updatedrafts": case "debug/updaterevisions": return { kind: "Refresh drafts", admin: true };
        case "debug/updatesubmissionsstatus": return { kind: "Refresh submission status", admin: true };
        case "debug/reextract": return { kind: "Re-extract draft", admin: true };
        case "debug/optimizewdl": case "debug/analyzewdl": case "debug/optimizeimage":
            return { kind: "Process attachment", admin: true, atomic: true };
        case "debug/importdictionary": return { kind: "Import dictionary", admin: true, atomic: true };
        case "guide/run": return { kind: "Testing guides" };
        case "review/health": return { kind: "Archive health" };
        case "review/queue": case "review/brief": case "review/workload": return { kind: "Review queue" };
        default: return undefined;
    }
}

export async function runCommand(holder: GuildHolder, interaction: ChatInputCommandInteraction, run: () => Promise<void>) {
    const info = commandJob(interaction.commandName, interaction.options.getSubcommand(false) ?? "");
    if (!info) return run();
    try {
        await withJob(holder, { ...info, channel: interaction.channelId, owner: interaction.user.id }, async job => {
            await run();
            job.checkpoint();
        });
    } catch (error) {
        if (!(error instanceof JobStopped)) throw error;
        const text = "Stopped at a safe point. Any completed work was kept.";
        if (interaction.deferred || interaction.replied) await interaction.editReply({ content: text, allowedMentions: { parse: [] } });
        else await answerEphemeral(interaction, text);
    }
}
