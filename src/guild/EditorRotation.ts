import { GuildMember } from "discord.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import type { GuildHolder } from "../GuildHolder.js";

/** Editor rotation: each new submission is assigned the next editor in turn, skipping editors who asked not to be contacted. */
export class EditorRotation {
    constructor(private readonly guildHolder: GuildHolder) { }

    /** Every member with an editor role, by id. */
    public async getEditors(): Promise<GuildMember[]> {
        const editorRoles = this.guildHolder.getConfigManager().getConfig(GuildConfigs.EDITOR_ROLE_IDS) || [];
        const editors: GuildMember[] = [];
        for (const roleId of editorRoles) {
            const role = this.guildHolder.getGuild().roles.cache.get(roleId);
            if (role) {
                const membersWithRole = role.members;
                editors.push(...membersWithRole.values());
            }
        }

        // sort by id
        editors.sort((a, b) => a.id.localeCompare(b.id));

        return editors;
    }

    /** The next editor in turn (advancing the rotation), or null when there is none to contact. */
    public async getNextEditorForRotation(): Promise<GuildMember | null> {
        const editors = await this.getEditors();
        if (editors.length === 0) {
            return null;
        }

        // filter out editors who have donotcontact true
        const filteredEditors = [];
        for (const editor of editors) {
            const userData = await this.guildHolder.getUserManager().getUserData(editor.id);
            if (userData && userData.doNotContact) {
                continue;
            }
            filteredEditors.push(editor);
        }

        if (filteredEditors.length === 0) {
            return null;
        }

        const config = this.guildHolder.getConfigManager();
        const editorIdx = config.getConfig(GuildConfigs.EDITOR_ROTATION_INDEX);
        const editor = filteredEditors[editorIdx % filteredEditors.length];
        config.setConfig(GuildConfigs.EDITOR_ROTATION_INDEX, (editorIdx + 1) % filteredEditors.length);
        return editor;
    }
}
