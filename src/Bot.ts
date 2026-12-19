import { runCommand } from "./staff/CommandJobs.js";
import type { KeyObject } from "crypto";
import { loadGrantKey, publicGrantKey } from "./crea/CreaGrant.js";
import { AutocompleteInteraction, ChatInputCommandInteraction, Client, ContextMenuCommandInteraction, Events, GatewayIntentBits, Guild, Interaction, Partials, Snowflake } from "discord.js";
import { GuildHolder } from "./GuildHolder.js";
import { LLMQueue } from "./llm/LLMQueue.js";
import fs from "fs/promises";
import { Command } from "./interface/Command.js";
import { Button } from "./interface/Button.js";
import { Menu } from "./interface/Menu.js";
import { Modal } from "./interface/Modal.js";
import { deployCommands, getItemsFromArray, replyEphemeral } from "./utils/Util.js";
import { getButtons } from "./components/buttons/index.js";
import { getCommands } from "./commands/index.js";
import { getMenus } from "./components/menus/index.js";
import { getModals } from "./components/modals/index.js";
import { splitCustomId } from "./components/CustomIds.js";
import { answerEphemeral } from "./interaction/Reply.js";
import { checkedInteraction, explainLimit } from "./interaction/CheckedInteraction.js";
import { TempDataStore } from "./utils/TempDataStore.js";
import { App } from "octokit";
import { ContextMenuCommand } from "./interface/ContextMenuCommand.js";
import { DiscordServersDictionary } from "./archive/DiscordServersDictionary.js";
import { GuildWhitelistManager } from "./config/GuildWhitelistManager.js";
import { APITokenManager } from "./api/APITokenManager.js";
import { SysAdminCommandHandler } from "./sysadmin/SysAdminCommandHandler.js";
import { safeJoinPath } from "./utils/SafePath.js";
import { Models, type ModelRole } from "./llm/Models.js";

export const SysAdmin = '239078039831445504';

/**
 * The Secrets type defines the structure for the bot's secrets, including the token and client ID.
 */
export type Secrets = {
    token: string;
    clientId: string;
    githubAppId: string;
    // xaiApiKey?: string;
    openAIApiKey?: string;
    /** Model id per role, overriding the defaults (src/llm/Models.ts). Optional. */
    models?: Partial<Record<ModelRole, string>>;
}

/**
 * The Bot class is responsible for managing the Discord bot's lifecycle across multiple guilds.
 */
export class Bot {
    /**
     * A map of guild IDs to GuildHolder instances, which manage the state and interactions for each guild.
     */
    guilds: Map<string, GuildHolder>;
    /** The bot's secrets, once start() has read them. */
    private secrets?: Secrets;

    /**
      * The discord.js Client instance used to interact with the Discord API.
      */
    client: Client;

    /**
     * The LLM request queue, which holds requests to be processed by the LLM.
     */
    llmQueue: LLMQueue;

    /**
     * Commands available for the bot, loaded from the commands directory.
     */
    commands: Map<string, Command | ContextMenuCommand>;

    /**
     * Buttons available for the bot, loaded from the buttons directory.
     */
    buttons: Map<string, Button>;

    /**
     * Menus available for the bot, loaded from the menus directory.
     */
    menus: Map<string, Menu>;

    /**
     * Modals available for the bot, loaded from the modals directory.
     */
    modals: Map<string, Modal>;

    /**
     * Indicates whether the bot is ready and connected to Discord.
     */
    ready: boolean = false;

    /**
     * Temp data store
     */
    tempData: TempDataStore;

    /**
     * Github client
     */
    githubClient?: App;

    // /**
    //  * Xai bot client
    //  */
    // xaiClient?: XaiProvider;

    /** The language models (src/llm/Models.ts): none until start() has read the secrets. */
    models: Models = Models.none();

    /**
     * Global Discord servers dictionary, shared across guilds.
     */
    globalDiscordServersDictionary: DiscordServersDictionary;
    private guildWhitelistManager: GuildWhitelistManager;
    private apiTokenManager: APITokenManager;
    private sysAdminCommandHandler: SysAdminCommandHandler;

    
    dayTaskTimestamps: Map<string, number> = new Map();
    private runningDayTasks = false;

    private creaGrantKey: KeyObject | null = null;

    constructor() {
        this.guilds = new Map()
        this.llmQueue = new LLMQueue(this)
        this.commands = new Map()
        this.buttons = new Map()
        this.menus = new Map()
        this.modals = new Map()
        this.tempData = new TempDataStore();
        this.globalDiscordServersDictionary = new DiscordServersDictionary(safeJoinPath(process.cwd(), 'config', 'global'));
        this.guildWhitelistManager = new GuildWhitelistManager(safeJoinPath(process.cwd(), 'config', 'global', 'guild_whitelist.json'));
        this.apiTokenManager = new APITokenManager(safeJoinPath(process.cwd(), 'config', 'global', 'api_tokens.json'));

        this.client = new Client({
            intents: [
                GatewayIntentBits.DirectMessages,
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMessages,
                GatewayIntentBits.MessageContent,
                GatewayIntentBits.GuildMembers,
                GatewayIntentBits.GuildModeration
            ],
            partials: [
                Partials.Channel,
                Partials.Message,
                Partials.Reaction
            ]
        });

        this.sysAdminCommandHandler = new SysAdminCommandHandler(SysAdmin, {
            client: this.client,
            guilds: this.guilds,
            dayTaskTimestamps: this.dayTaskTimestamps,
            guildWhitelistManager: this.guildWhitelistManager,
            setupGuild: guild => this.setupGuild(guild, 24 * 60 * 60 * 1000),
            removeGuild: guildId => this.removeGuild(guildId),
        });
    }

    public getGlobalDiscordServersDictionary(): DiscordServersDictionary {
        return this.globalDiscordServersDictionary;
    }

    async start() {
        const secretsPath = safeJoinPath(process.cwd(), 'secrets.json')
        const secrets = JSON.parse(await fs.readFile(secretsPath, 'utf-8')) as Secrets
        if (!secrets.token || !secrets.clientId) {
            throw new Error('Missing token or clientId in secrets.json')
        }

        await this.apiTokenManager.load();
        await this.guildWhitelistManager.load();
        this.creaGrantKey = await loadGrantKey();
        if (this.creaGrantKey) console.log(`Crea grants are signed with key ${publicGrantKey(this.creaGrantKey)}`);

        this.commands = getItemsFromArray(getCommands())
        this.buttons = getItemsFromArray(getButtons())
        this.menus = getItemsFromArray(getMenus());
        this.modals = getItemsFromArray(getModals());

        this.secrets = secrets
        this.setupListeners()
        const loggedIn = this.client.login(secrets.token)


        this.githubClient = new App({
            appId: secrets.githubAppId,
            privateKey: await fs.readFile(safeJoinPath(process.cwd(), 'key.pem'), 'utf-8'),
        });

        // if (secrets.xaiApiKey) {
        //     const xaiClient = createXai({
        //         apiKey: secrets.xaiApiKey
        //     });
        //     this.xaiClient = xaiClient;
        // }
        this.models = Models.fromConfig(secrets);
        for (const { role, model } of this.models.overrides()) console.log(`LLM role ${role} uses model ${model}`);

        return new Promise((resolve, reject) => {
            this.client.once('clientReady', async () => {
                this.ready = true

                const guilds = await Promise.all((await this.client.guilds.fetch()).map((guild) => guild.fetch()));
                for (const [i, guild] of guilds.entries()) {
                    await this.setupGuild(guild, 24 * 60 * 60 * 1000 + i * 60 * 60 * 1000); // day tasks staggered by 1 hour
                }

                this.loop()

                // Startup day tasks run once each guild has initialized, in the background, so saving starts at once.
                for (const guildHolder of this.guilds.values()) {
                    guildHolder.whenInitialized()
                        .then(() => guildHolder.dayTasks())
                        .catch(error => console.error(`Error running startup day tasks for guild ${guildHolder.getGuildId()}:`, error));
                }

                console.log('Bot is ready')
                resolve(this)
            })

            this.client.once('error', (err) => {
                console.error('Error starting bot:', err)
                reject(err)
            })
            loggedIn.catch((err) => {
                console.error('Error logging in:', err)
                reject(err)
            })
        })
    }

    setupListeners() {
        this.client.on(Events.GuildCreate, async (guild) => {
            console.log(`Joined guild: ${guild.name} (${guild.id})`)

            await this.setupGuild(guild, 24 * 60 * 60 * 1000);
        })

        this.client.on(Events.GuildDelete, (guild) => {
            console.log(`Left guild: ${guild.name} (${guild.id})`)
            void this.removeGuild(guild.id);
        })


        this.client.on(Events.GuildAuditLogEntryCreate, async (entry, guild) => {
            const guildHolder = this.guilds.get(guild.id)
            if (!guildHolder) return;
            try {
                await guildHolder.handleAuditLogEntry(entry)
            } catch (error) {
                console.error('Error handling audit log entry:', error)
            }
        });

        this.client.on(Events.GuildRoleDelete, async (role) => {
            const guildHolder = this.guilds.get(role.guild.id)
            if (!guildHolder) return;
            try {
                await guildHolder.handleRoleDelete(role)
            } catch (error) {
                console.error('Error handling role delete:', error)
            }
        });

        this.client.on(Events.GuildMemberAdd, async (member) => {
            const guildHolder = this.guilds.get(member.guild.id)
            if (!guildHolder) return;
            try {
                await guildHolder.handleMemberAdd(member)
            } catch (error) {
                console.error('Error handling member add:', error)
            }
        });

        this.client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
            const guildHolder = this.guilds.get(newMember.guild.id)
            if (!guildHolder) return;
            try {
                await guildHolder.handleMemberUpdate(oldMember, newMember)
            } catch (error) {
                console.error('Error handling member update:', error)
            }
        });

        this.client.on(Events.GuildMemberRemove, async (member) => {
            const guildHolder = this.guilds.get(member.guild.id)
            if (!guildHolder) return;
            try {
                await guildHolder.handleMemberRemove(member)
            } catch (error) {
                console.error('Error handling member remove:', error)
            }
        });

        this.client.on(Events.ChannelCreate, async (channel) => {
            if (channel.isDMBased() || !channel.guild) return;
            const guildHolder = this.guilds.get(channel.guild.id);
            if (!guildHolder) return;
            try {
                await guildHolder.handleChannelCreate(channel);
            } catch (error) {
                console.error('Error handling channel create:', error);
            }
        });

        this.client.on(Events.ChannelDelete, async (channel) => {
            if (channel.isDMBased() || !channel.guild) return;
            const guildHolder = this.guilds.get(channel.guild.id);
            if (!guildHolder) return;
            try {
                await guildHolder.handleChannelDelete(channel);
            } catch (error) {
                console.error('Error handling channel delete:', error);
            }
        });

        this.client.on(Events.InteractionCreate, async (received) => {
            const interaction = checkedInteraction(received);
            if (interaction.isAutocomplete()) {
                if (!interaction.inGuild()) {
                    await interaction.respond([]);
                    return;
                }

                const guildHolder = this.guilds.get(interaction.guildId);
                const command = this.commands.get(interaction.commandName) as Command | undefined;
                if (!guildHolder || !command || !command.autocomplete) {
                    await interaction.respond([]);
                    return;
                }

                try {
                    await command.autocomplete(guildHolder, interaction as AutocompleteInteraction);
                } catch (error) {
                    console.error(error);
                    if (!interaction.responded) await interaction.respond([]);
                }
                return;
            }

            if (!interaction.inGuild()) {
                replyEphemeral(interaction, 'Cannot use outside of guild!').catch(err => console.error('Failed to send ephemeral reply:', err));
                return;
            }

            const guildHolder = this.guilds.get(interaction.guildId)
            if (!guildHolder) {
                replyEphemeral(interaction, 'Guild not found!').catch(err => console.error('Failed to send ephemeral reply:', err));
                return;
            }

            if (interaction.isCommand()) {
                const command = this.commands.get(interaction.commandName)
                if (!command) return

                try {
                    const useQueue = !interaction.isChatInputCommand() || (command as Command).usesThreadQueue?.(interaction) !== false;
                    await this.inSubmissionThread(guildHolder, interaction, async () => {
                        if (interaction.isContextMenuCommand()) {
                            await (command as ContextMenuCommand).execute(guildHolder, interaction as ContextMenuCommandInteraction)
                        } else {
                            const slash = interaction as ChatInputCommandInteraction;
                            await runCommand(guildHolder, slash, () => (command as Command).execute(guildHolder, slash));
                        }
                    }, useQueue)
                } catch (error) {
                    if (await explainLimit(interaction, error)) return;
                    console.error(error)
                    return answerEphemeral(interaction, 'An error occurred while executing the command.');
                }
            } else if (interaction.isButton()) {
                const { id, args } = splitCustomId(interaction.customId)
                const button = this.buttons.get(id)
                if (!button) return
                const value = button.customId.read(args)
                if (value === null) {
                    console.warn(`Ignoring a button with a custom id this bot never wrote: ${interaction.customId}`)
                    return
                }

                try {
                    await this.inSubmissionThread(guildHolder, interaction, () => button.execute(guildHolder, interaction, value), !button.queuesTarget)
                } catch (error) {
                    if (await explainLimit(interaction, error)) return;
                    console.error(error)
                    return answerEphemeral(interaction, 'An error occurred while executing the button.');
                }
            } else if (interaction.isAnySelectMenu()) {
                const { id, args } = splitCustomId(interaction.customId)
                const menu = this.menus.get(id)
                if (!menu) return
                const value = menu.customId.read(args)
                if (value === null) {
                    console.warn(`Ignoring a menu with a custom id this bot never wrote: ${interaction.customId}`)
                    return
                }

                try {
                    await this.inSubmissionThread(guildHolder, interaction, () => menu.execute(guildHolder, interaction, value), !menu.queuesTarget)
                } catch (error) {
                    if (await explainLimit(interaction, error)) return;
                    console.error(error)
                    return answerEphemeral(interaction, 'An error occurred while executing the menu.');
                }
            } else if (interaction.isModalSubmit()) {
                const { id, args } = splitCustomId(interaction.customId)
                const modal = this.modals.get(id)
                if (!modal) return
                const value = modal.customId.read(args)
                if (value === null) {
                    console.warn(`Ignoring a modal with a custom id this bot never wrote: ${interaction.customId}`)
                    return
                }

                try {
                    await this.inSubmissionThread(guildHolder, interaction, () => modal.execute(guildHolder, interaction, value))
                } catch (error) {
                    if (await explainLimit(interaction, error)) return;
                    console.error(error)
                    return answerEphemeral(interaction, 'An error occurred while executing the modal.');
                }
            } else {
                return replyEphemeral(interaction, 'Unknown interaction type!')
            }
        })

        this.client.on(Events.MessageCreate, async (message) => {
            if (message.partial) {
                await message.fetch()
                    .catch(error => {
                        console.log('Something went wrong when fetching the message: ', error);
                    });
            }

            if (!message.inGuild()) {
                await this.sysAdminCommandHandler.handleMessage(message)
                return
            }

            const guildHolder = this.guilds.get(message.guildId)
            if (!guildHolder) return

            // Handle message in guild
            try {
                await guildHolder.handleMessage(message)
            } catch (error) {
                console.error('Error handling message:', error)
            }
        })


        this.client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {


            if (!oldMessage.guildId || !newMessage.guildId) return

            const guildHolder = this.guilds.get(newMessage.guildId)
            if (!guildHolder) return;

            if (newMessage.partial) {
                await newMessage.fetch()
                    .catch(error => {
                        console.log('Something went wrong when fetching the message: ', error);
                    });
            }

            // Handle message in guild
            try {
                await guildHolder.handleMessageUpdate(oldMessage, newMessage)
            } catch (error) {
                console.error('Error handling message update:', error)
            }
        });


        this.client.on(Events.MessageDelete, async (message) => {
            if (!message.guildId) return

            const guildHolder = this.guilds.get(message.guildId)
            if (!guildHolder) return

            // Handle message in guild
            try {
                await guildHolder.handleMessageDelete(message)
            } catch (error) {
                console.error('Error handling message delete:', error)
            }
        })

        this.client.on(Events.ThreadDelete, async (thread) => {
            if (!thread.isTextBased()) return


            const guildHolder = this.guilds.get(thread.guildId)
            if (!guildHolder) return

            // Handle message in guild
            try {
                await guildHolder.handleThreadDelete(thread)
            } catch (error) {
                console.error('Error handling thread delete:', error)
            }
        })

        this.client.on(Events.ThreadUpdate, async (oldThread, newThread) => {
            if (!newThread.isTextBased()) return

            const guildHolder = this.guilds.get(newThread.guildId)
            if (!guildHolder) return

            // Handle message in guild
            try {
                await guildHolder.handleThreadUpdate(oldThread, newThread)
            } catch (error) {
                console.error('Error handling thread update:', error)
            }
        });

        this.client.on('error', (error) => {
            console.error('Discord client error:', error)
        })
    }

    /**
     * Starts serving a whitelisted guild: its holder is registered once its config has loaded (so no event sees
     * default settings), and its commands are deployed. Does nothing for a guild already served or not whitelisted.
     */
    public async setupGuild(guild: Guild, firstDayTaskIn: number): Promise<void> {
        if (!this.guildWhitelistManager.isGuildAllowed(guild.id)) {
            console.log(`Guild ${guild.name} (${guild.id}) is not whitelisted. Skipping setup (leave disabled).`);
            return;
        }
        if (this.guilds.has(guild.id) || !this.secrets) {
            return;
        }
        const holder = new GuildHolder(this, guild, this.globalDiscordServersDictionary);
        await holder.whenLoaded();
        this.guilds.set(guild.id, holder);
        this.dayTaskTimestamps.set(guild.id, Date.now() + firstDayTaskIn);
        this.redeployCommands(holder);
    }

    /** Registers the guild's slash commands again (after a feature flag changes which ones it gets). */
    public redeployCommands(holder: GuildHolder): void {
        if (!this.secrets) return;
        deployCommands(this.commands, holder, this.secrets).catch(error => {
            console.error(`Error deploying commands for guild ${holder.getGuild().name} (${holder.getGuildId()}):`, error);
        });
    }

    /** Stops serving a guild, first writing everything it has pending to disk. */
    public async removeGuild(guildId: Snowflake): Promise<void> {
        const holder = this.guilds.get(guildId);
        this.guilds.delete(guildId);
        this.dayTaskTimestamps.delete(guildId);
        await holder?.flush();
    }

    /**
     * Runs an interaction's handler as work on the submission whose thread it is in, if any (Submission.run): it
     * waits at most 1.5 s for earlier work on that submission, leaving time to answer within Discord's 3 s.
     */
    private async inSubmissionThread<T>(guildHolder: GuildHolder, interaction: Interaction, handler: () => Promise<T>, useQueue = true): Promise<T> {
        // A queue action can point at another thread or at this one. Never take two submission queues or enter one twice.
        if (!useQueue) return handler();
        const channel = interaction.channel;
        if (channel?.isThread() && channel.parentId === guildHolder.getSubmissionsChannelId()) {
            const submission = await guildHolder.getSubmissionsManager().getSubmission(channel.id);
            if (submission) return submission.run(handler, 1500);
        }
        return handler();
    }

    /** Writes every served guild's pending state to disk (on shutdown). */
    public async flushAll(): Promise<void> {
        await Promise.all(Array.from(this.guilds.values(), holder => holder.flush()));
    }

    async loop() {
        if (!this.ready) {
            console.error('Bot is not ready')
            return
        }
        try {
            await this.loopOnce();
        } catch (error) {
            console.error('Error in bot loop:', error);
        } finally {
            setTimeout(() => this.loop(), 1000)
        }
    }

    /** One pass of the 1 s loop. Each guild runs on its own, so one failing never stops the others from saving. */
    private async loopOnce() {
        for (const guildHolder of this.guilds.values()) {
            try {
                await guildHolder.loop()
            } catch (error) {
                console.error(`Error in loop for guild ${guildHolder.getGuildId()}:`, error);
            }
        }

        // A slow link check or guide model call must never suspend the one-second save loop of every guild.
        if (this.runningDayTasks) return;
        const now = Date.now();
        for (const [guildId, holder] of this.guilds) {
            if (now < (this.dayTaskTimestamps.get(guildId) ?? 0)) continue;
            this.runningDayTasks = true;
            this.dayTaskTimestamps.set(guildId, now + 24 * 60 * 60 * 1000);
            holder.dayTasks().catch(error => {
                console.error(`Error running day tasks for guild ${guildId}:`, error);
                if (this.guilds.get(guildId) === holder) this.dayTaskTimestamps.set(guildId, Date.now() + 60 * 60 * 1000);
            }).finally(() => { this.runningDayTasks = false; });
            break;
        }
    }

    public getTempDataStore(): TempDataStore {
        return this.tempData;
    }

    public getApiTokenManager(): APITokenManager {
        return this.apiTokenManager;
    }

    public getGuildWhitelistManager(): GuildWhitelistManager {
        return this.guildWhitelistManager;
    }

    /**
     * Get the Github installation token for an organization.
     * @param orgId The ID of the organization.
     */
    /** This instance's Crea grant signing key (crea-grant-key.pem), or null when it has none. */
    public getCreaGrantKey(): KeyObject | null {
        return this.creaGrantKey;
    }

    public async getGithubInstallationToken(orgId: string): Promise<string> {
        const installations: { access_tokens_url: any; }[] = [];
        await this.githubClient?.eachInstallation(({ installation }) => {
            if (installation.account?.login === orgId) {
                installations.push(installation);
            }
        });

        if (installations.length === 0) {
            throw new Error(`No GitHub installation found for organization ${orgId}`);
        }

        const url = installations[0].access_tokens_url;

        const response = await this.githubClient?.octokit.request('POST ' + url, {
            headers: {
                'Accept': 'application/vnd.github+json',
            }
        });

        if (!response || !response.data || !response.data.token) {
            throw new Error(`Failed to get GitHub installation token for organization ${orgId}`);
        }
        return response.data.token;
    }
}
