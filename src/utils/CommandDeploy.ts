import { REST, Routes } from 'discord.js'
import { checkCommands } from './CommandLimits.js'
import type { Secrets } from '../Bot.js'
import type { GuildHolder } from '../GuildHolder.js'
import type { Button } from '../interface/Button.js'
import type { Command } from '../interface/Command.js'
import type { ContextMenuCommand } from '../interface/ContextMenuCommand.js'
import type { Menu } from '../interface/Menu.js'
import type { Modal } from '../interface/Modal.js'

/** The bot's commands and components by id, and deploying a guild's commands to Discord. */

export function getItemsFromArray<T extends (Button | Menu | Modal | Command | ContextMenuCommand)>(itemArray: T[]): Map<string, T> {
    const items = new Map()
    for (const item of itemArray) {
        if (items.has(item.getID())) {
            throw new Error('Duplicate item ' + item.getID())
        }
        items.set(item.getID(), item)
    }
    return items
}

export async function deployCommands(
    commandsMap: Map<string, Command | ContextMenuCommand>,
    guildHolder: GuildHolder,
    secrets: Secrets
) {
    const commands = Array.from(commandsMap.values())
        .filter(command => !("isAvailable" in command) || typeof command.isAvailable !== "function" || command.isAvailable(guildHolder))
        .map(command => command.getBuilder(guildHolder).toJSON())

    checkCommands(commands)
    const rest = new REST().setToken(secrets.token)

    return rest.put(Routes.applicationGuildCommands(secrets.clientId, guildHolder.getGuildId()), { body: commands })
}
