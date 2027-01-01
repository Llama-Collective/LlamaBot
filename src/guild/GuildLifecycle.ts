import { withJob } from "../staff/Jobs.js";
import { restoreTestingPanels, watchCreaRecordsIfDue } from "../crea/CreaRecord.js";
import { refreshBoardIfDue } from "../review/BoardMessage.js";
import { staffDigestIfDue } from "../review/StaffDigest.js";
import { guideAgentIfDue } from "../guides/GuideAgent.js";
import { syncGuideForum } from "../guides/GuideForum.js";
import { syncPublishedGuides } from "../guides/GuideStore.js";
import { scanHealth } from "../health/ArchiveHealth.js";
import { retagEverythingTask, updateMetadataTask } from "../archive/Tasks.js";
import type { GuildHolder } from "../GuildHolder.js";
import type { AntiSpamSystem } from "../support/AntiSpamSystem.js";
import { runGuardedSteps } from "./GuardedSteps.js";
import type { ThanksService } from "./ThanksService.js";

/**
 * A guild's life: start-up after its config loads, the every-second save loop, the daily tasks, and the flush on
 * shutdown or removal. Every step is guarded, so one failing (an index rebuild, a Discord fetch) is logged and the
 * others still run: the guild never stops saving.
 */
export class GuildLifecycle {
    /** Set once the repository is set up: the save loop does nothing before. */
    private ready: boolean = false;
    private retaggingRequested: boolean = true;

    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly services: { antiSpam: AntiSpamSystem; thanks: ThanksService },
    ) { }

    /**
     * Brings the guild up after its config has loaded. Saving starts once the repository is set up; each later step
     * is guarded, so one failing (an index rebuild, a Discord fetch) no longer leaves the guild never saving.
     */
    public async initialize(loaded: Promise<void>): Promise<void> {
        await loaded;
        const guild = this.guildHolder.getGuild();
        const repositoryManager = this.guildHolder.getRepositoryManager();
        try {
            await repositoryManager.init()
        } catch (e) {
            console.error('Error initializing repository manager:', e);
        }
        this.ready = true;
        await runGuardedSteps([
            ['rebuild indexes and embeddings', () => repositoryManager.rebuildIndexesAndEmbeddings()],
            ['update post channels cache', () => this.guildHolder.updatePostChannelsCache()],
            ['check users for helper role', () => this.services.thanks.checkAllUsersForHelperRole()],
        ], (name, e) => {
            console.error(`Error during guild initialization (${name}) for ${guild.name} (${guild.id}):`, e);
        });
        console.log(`GuildHolder initialized for guild: ${guild.name} (${guild.id})`);
        void restoreTestingPanels(this.guildHolder).catch(() => console.warn("Could not refresh the open Crea test panels."));
    }

    /**
     * Writes everything pending to disk: the guild config, cached submissions and the repository's state. Called on
     * shutdown and when the guild stops being served.
     */
    public async flush(loaded: Promise<void>): Promise<void> {
        await loaded;
        await runGuardedSteps([
            ['config', () => this.guildHolder.getConfigManager().saveConfig()],
            ['bot state', () => this.guildHolder.getBotState().saveConfig()],
            ['submissions', () => this.guildHolder.getSubmissionsManager().saveSubmissions()],
            ['repository', () => this.guildHolder.getRepositoryManager().save()],
        ], (name, e) => {
            console.error(`Error flushing ${name} for guild ${this.guildHolder.getGuildId()}:`, e);
        });
    }

    /**
     * Called every second to perform periodic tasks.
     */
    public async loop() {
        if (!this.ready) {
            return;
        }
        // Each step on its own, so one failing (and logging) does not stop the others from running every second.
        await runGuardedSteps([
            ['save config', () => this.guildHolder.getConfigManager().saveConfig()],
            ['save bot state', () => this.guildHolder.getBotState().saveConfig()],
            ['purge old submissions', () => this.guildHolder.getSubmissionsManager().purgeOldSubmissions()],
            ['save submissions', () => this.guildHolder.getSubmissionsManager().saveSubmissions()],
            ['save repository', () => this.guildHolder.getRepositoryManager().save()],
            ['anti-spam tick', () => this.services.antiSpam.tick()],
            // The staff review board, where reviewBoard is on: redrawn in the background when due.
            ['review board', async () => refreshBoardIfDue(this.guildHolder)],
            ['Crea findings', async () => watchCreaRecordsIfDue(this.guildHolder)],
        ], (name, e) => {
            console.error(`Error in guild loop (${name}) for ${this.guildHolder.getGuildId()}:`, e);
        });
    }

    /** Once a day (and at start-up): expire old thanks, refresh entry metadata, and retag when something asked for it. */
    public async dayTasks() {
        await this.services.thanks.purgeThanksBuffer();

        await this.guildHolder.getEditorRotation().reconcile().catch(error => {
            console.error("Could not check open editor assignments:", error);
        });

        await syncPublishedGuides(this.guildHolder).catch(error => console.error("Could not publish approved testing checks:", error));
        await syncGuideForum(this.guildHolder, true).catch(error => console.error("Could not sync the testing guide forum:", error));
        // The guide agent's weekly run, where testingGuides is on (plan §5.4).
        await guideAgentIfDue(this.guildHolder).catch(e => {
            console.error('Error running the guide agent:', e);
        });

        await scanHealth(this.guildHolder, true).catch(error => console.error("Archive health scan failed:", error));

        // The weekly staff digest, where reviewBoard is on.
        await staffDigestIfDue(this.guildHolder).catch(e => {
            console.error('Error sending the staff digest:', e);
        });

        await withJob(this.guildHolder, { kind: "Refresh archive metadata", atomic: true }, () =>
            updateMetadataTask(this.guildHolder)).catch(e => {
            console.error('Error updating entry authors:', e);
        });

        if (this.retaggingRequested) {
            await withJob(this.guildHolder, { kind: "Refresh archive references", atomic: true }, () =>
                retagEverythingTask(this.guildHolder)).catch(e => {
                console.error('Error retagging everything:', e);
            });
        }
    }

    public requestRetagging(value: boolean = true) {
        this.retaggingRequested = value;
    }
}
