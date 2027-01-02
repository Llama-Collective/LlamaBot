import { ButtonStyle, type ButtonInteraction } from "discord.js";
import { one } from "../components/CustomIds.js";
import { isFeatureOn } from "../features/Features.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { Button } from "../interface/Button.js";
import { beginTool } from "../interaction/ToolInput.js";
import { answerEphemeral } from "../interaction/Reply.js";
import { button, buttons, canIllustrate, page, type Page } from "../ui/Design.js";
import { canRead, freshStaff } from "./Access.js";
import { openJobs } from "./JobControls.js";
import { StaffFields, type Task } from "./Actions.js";
import { importGuide } from "../conversation/ImportPreview.js";

const nav = one("staff-home");
export const openQueue = (assigned = false) => button(nav.write(assigned ? "mine" : "queue"), assigned ? "My reviews" : "Review queue");
export const openWorkload = () => button(nav.write("workload"), "Workload");

export function staffHome(holder: GuildHolder): Page {
    const reviews = isFeatureOn(holder, "reviewBoard");
    const imports = isFeatureOn(holder, "conversationSubmissions");
    const launch = [openJobs()];
    if (reviews) launch.unshift(openQueue());
    if (imports) launch.push(button(nav.write("import"), "Import tips"));
    return {
        title: "What can I help with?", icon: "help", tone: "sand",
        description: "Mention me or use `/llama ask` privately.",
        sections: [{ text: [
            "“What’s missing from this submission?”",
            reviews && "“Who has room to review the oldest draft?”",
            isFeatureOn(holder,"editorAssignments") && "“Pause my new assignments.”",
            imports && "“Group the designs in #legacy into drafts.”",
            isFeatureOn(holder, "testWithCrea") && "“Exclude the mixed Crea result.”",
            isFeatureOn(holder, "testWithCrea") && "“Clean up the live Crea session.”",
            isFeatureOn(holder, "publishToCrea") && "“Prune the published session file.”",
        ].filter(Boolean).join("\n") }],
        footer: "Review changes before saving. See your preferences with /llama settings.",
        controls: [buttons(...launch)],
    };
}

export class StaffHomeButton implements Button<string> {
    readonly customId = nav;
    readonly queuesTarget = true;
    getID() { return nav.id; }
    getBuilder() { return button(nav.write("home"), "Staff tools", ButtonStyle.Secondary); }

    async execute(holder: GuildHolder, interaction: ButtonInteraction, route: string) {
        if (!isFeatureOn(holder, "staffAssistant")) return answerEphemeral(interaction, "Staff tools are off in this archive.");
        await beginTool(interaction);
        const member = await freshStaff(holder, interaction.user.id);
        const art = canIllustrate(interaction.appPermissions);
        if (!member || !isFeatureOn(holder, "staffAssistant")) {
            await interaction.editReply({ content: "Only current staff can open this view." });
            return;
        }
        if (route === "home" || route === "import" && isFeatureOn(holder, "conversationSubmissions")) {
            await interaction.editReply(await page(route === "home" ? staffHome(holder) : importGuide(), art));
            return;
        }
        const task: Task | undefined = route === "queue" ? { action: "queue", filter: "all" } :
            route === "mine" ? { action: "queue", filter: "assigned" } :
            route === "workload" ? { action: "workload" } : undefined;
        const forum = holder.getSubmissionsChannelId();
        if (!task || !forum || !await canRead(holder, member, forum) || route === "mine" && !isFeatureOn(holder, "editorAssignments")) {
            await interaction.editReply({ content: "This view is unavailable. Check your access to the submissions forum." });
            return;
        }
        const { ReviewCommand } = await import("../commands/ReviewCommand.js");
        await new ReviewCommand().run(holder, interaction, new StaffFields(task.action, task));
    }
}
