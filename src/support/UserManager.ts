import fs from 'fs/promises';
import { AttachmentsState, UserData } from './UserData.js';
import { Snowflake } from 'discord.js';
import { fileLeaf, managedDirectory, safeJoinPath, safeWorkspacePath } from '../utils/SafePath.js';
import { writeFileAtomic } from '../utils/AtomicFile.js';
import { WorkQueue } from '../utils/WorkQueue.js';

export class UserManager {
    private folderPath: string;
    private readonly writes = new WorkQueue();
    private readonly updatedPreferences = new Set<string>();

    constructor(folderPath: string) {
        this.folderPath = safeWorkspacePath(folderPath);
        managedDirectory(this.folderPath)
            .catch(error => {
                console.error(`Failed to create user data folder at ${this.folderPath}:`, error);
            });
    }

    public async getUserData(userId: string): Promise<UserData | null> {
        const userPath = safeJoinPath(this.folderPath, fileLeaf(`${userId}.json`));
        try {
            const data = JSON.parse(await fs.readFile(userPath, 'utf-8')) as UserData;
            if (!data.attachmentsAllowedState) {
                // Every stored record has a state (2026-12-18); one without is unverified, so it is not allowed.
                data.attachmentsAllowedState = AttachmentsState.DISALLOWED;
            }
            return data;
        } catch (error: any) {
            if (error.code === 'ENOENT') {
                return null; // User data not found
            }
            throw error; // Other errors
        }
    }

    public async getOrCreateUserData(userId: string, username: string): Promise<UserData> {
        let userData = await this.getUserData(userId);
        if (!userData) {
            userData = {
                id: userId as Snowflake,
                username,
                thankedCountTotal: 0,
                thankedBuffer: [],
                disableRole: false,
                lastThanked: 0,
                archivedPosts: [],
                attachmentsAllowedState: AttachmentsState.DISALLOWED,
                attachmentsAllowedExpiry: 0,
                messagesToDeleteOnTimeout: [],
                llmWarnings: [],
            }
        }
        return userData;
    }

    public async getAllUserIDs(): Promise<Snowflake[]> {
        const files = await fs.readdir(this.folderPath);
        const userIds: Snowflake[] = [];
        for (const file of files) {
            if (file.endsWith('.json')) {
                const userId = file.slice(0, -5); // Remove '.json' extension
                userIds.push(userId as Snowflake);
            }
        }
        return userIds;
    }

    /** A preference change may race an older thanks, designer or moderation update. Merge just
     * the owned fields with the latest record before writing either side. */
    public async saveUserData(userData: UserData, preference?: "disableRole" | "doNotContact"): Promise<void> {
        const {id}=userData;
        const userPath = safeJoinPath(this.folderPath, fileLeaf(`${id}.json`));
        const pending=structuredClone(userData);
        return this.writes.run(async () => {
            let next=pending;
            if (preference || this.updatedPreferences.has(id)) {
                const current=await this.getUserData(id);
                if (current && current.id!==id) throw new Error("Inconsistent user record");
                if (current && preference) next={...current,[preference]:pending[preference]};
                else if (current) next={...pending,disableRole:current.disableRole,doNotContact:current.doNotContact};
            }
            await writeFileAtomic(userPath, JSON.stringify(next, null, 2));
            if (preference) {
                this.updatedPreferences.add(id);
                Object.assign(userData,next);
            }
        });
    }

}
