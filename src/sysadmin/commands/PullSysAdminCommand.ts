import { Notifier } from "../../notify/Notifier.js";
import { exec } from "child_process";
import fs from "fs/promises";
import { Message } from "discord.js";
import { SysAdminCommand } from "../SysAdminCommand.js";
import { SysAdminCommandContext } from "../SysAdminCommandContext.js";
import { safeJoinPath } from "../../utils/SafePath.js";

export class PullSysAdminCommand implements SysAdminCommand {
    public aliases = ["pull"];

    public async execute(_context: SysAdminCommandContext, message: Message, _args: string[]): Promise<void> {
        await Notifier.reply("command-output", message, "Running git pull...");

        try {
            await fs.access(safeJoinPath(process.cwd(), ".git"));
        } catch (error) {
            console.error("Not a git repository:", error);
            await Notifier.reply("command-output", message, "Not a git repository. Cannot refresh.");
            return;
        }

        try {
            await this.runGitPull();
            await Notifier.reply("command-output", message, "Bot refreshed successfully!");
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.error(`Error pulling changes: ${errorMessage}`);
            await Notifier.reply("command-output", message, `Error pulling changes: ${errorMessage}`);
        }
    }

    private runGitPull(): Promise<void> {
        return new Promise((resolve, reject) => {
            exec("git pull", { cwd: process.cwd() }, (error, stdout, _stderr) => {
                if (error) {
                    reject(error);
                    return;
                }

                console.log(`Git pull output: ${stdout}`);
                resolve();
            });
        });
    }
}
