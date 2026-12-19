import fs from "fs/promises";
import { simpleGit, SimpleGit } from "simple-git";
import type { GuildHolder } from "../GuildHolder.js";
import { GuildConfigs } from "../config/GuildConfigs.js";
import { Lock } from "../utils/Lock.js";
import { getGithubOwnerAndProject } from "../utils/Util.js";
import { safeJoinPath } from "../utils/SafePath.js";
import { writeFileAtomic } from "../utils/AtomicFile.js";
import { errorMessage, githubAuthConfig, githubBasicCredentials, githubRemoteUrl, redactSecrets, sanitizeCommitMessage } from "./GitUtils.js";

/**
 * The archive's git repository: the repository lock, staging, commits and pushes. Every operation that changes the
 * repository runs inside withRepoLock and ends with commitAndPush; the methods documented as requiring the lock
 * assert it. The GitHub token is given to each push as a header and never stored in .git/config.
 */
export class ArchiveRepository {
    private git?: SimpleGit;
    private lock: Lock = new Lock('repository lock');
    /** The last failed push (redacted), until a push succeeds; every transaction retries while it is set. */
    private lastPushError: { at: number, message: string } | null = null;
    private lastLoggedPushError: string | null = null;
    private branchName: string = 'main';

    constructor(
        private readonly guildHolder: GuildHolder,
        private readonly folderPath: string,
    ) { }

    /**
     * Creates the folder and repository if missing, sets the bot's identity, and commits .gitignore and the LFS
     * .gitattributes if they do not exist yet. Requires the repository lock.
     */
    async open(lfsExtensions: () => string[]): Promise<void> {
        // try to access the folder, create it if it doesn't exist
        if (!await fs.access(this.folderPath).then(() => true).catch(() => false)) {
            await fs.mkdir(this.folderPath, { recursive: true });
        }
        const git = simpleGit(this.folderPath)
            .init()
            .addConfig('user.name', 'llamabot-archiver[bot]')
            .addConfig('user.email', '217070326+llamabot-archiver[bot]@users.noreply.github.com')
            .addConfig('pull.rebase', 'false')

        this.git = git;
        await git;

        // check if gitignore exists, create it if it doesn't
        const gitignorePath = safeJoinPath(this.folderPath, '.gitignore');
        if (!await fs.access(gitignorePath).then(() => true).catch(() =>
            false)) {
            await writeFileAtomic(gitignorePath, '.DS_Store\n');
            await git.add('.gitignore');
            await this.commit('Initial commit: add .gitignore');
        }

        // check if gitattributes exists, create it if it doesn't
        const gitattributesPath = safeJoinPath(this.folderPath, '.gitattributes');
        if (!await fs.access(gitattributesPath).then(() => true).catch(() =>
            false)) {
            const lfsLines = lfsExtensions().map(ext => `*.${ext} filter=lfs diff=lfs merge=lfs -text`);
            await writeFileAtomic(gitattributesPath, lfsLines.join('\n') + '\n');
            await git.add('.gitattributes');
            await this.commit('Initial commit: add .gitattributes for LFS');
        }
    }

    /** Reads the current branch name (main if it cannot be read). */
    async readBranchName(): Promise<void> {
        this.branchName = await this.fetchBranchName().catch(() => 'main');
    }

    private async fetchBranchName(): Promise<string> {
        if (!this.git) {
            throw new Error("Git not initialized");
        }
        const branchSummary = await this.git.branch();
        return branchSummary.current;
    }

    /** The repository, if open. */
    getGit(): SimpleGit | undefined {
        return this.git;
    }

    /** The repository; throws "Git not initialized" if it is not open. */
    requireGit(): SimpleGit {
        if (!this.git) {
            throw new Error("Git not initialized");
        }
        return this.git;
    }

    isReady(): boolean {
        return this.git !== undefined;
    }

    getBranchName(): string {
        return this.branchName;
    }

    /** Stages paths. Requires the repository lock; the enclosing transaction commits them. Errors are ignored. */
    async add(paths: string | string[]): Promise<void> {
        this.assertLockHeld('RepositoryManager.add');
        if (!this.git) {
            return;
        }
        await this.git.add(paths).catch(() => { });
    }

    /** Stages the removal of paths. Requires the repository lock; the enclosing transaction commits. Errors are ignored. */
    async rm(paths: string | string[]): Promise<void> {
        this.assertLockHeld('RepositoryManager.rm');
        if (!this.git) {
            return;
        }
        await this.git.rm(paths).catch(() => { });
    }

    /**
     * Runs `work` holding the repository lock, which is released however `work` ends. The lock is not reentrant:
     * `work` must not call withRepoLock (or a method that takes the lock) again; it calls the methods documented as
     * requiring the lock instead.
     */
    withRepoLock<T>(work: () => Promise<T>): Promise<T> {
        return this.lock.runExclusive(work);
    }

    /** Throws unless the calling code runs inside withRepoLock. */
    assertLockHeld(operation: string): void {
        this.lock.assertHeld(operation);
    }

    /**
     * The repository transaction step: stages `paths` (if given), commits everything staged with `message` (no
     * commit if nothing is staged), then pushes if a commit was made or an earlier push failed. Every operation ends
     * with it, so nothing it staged waits for an unrelated later commit. Requires the repository lock. A commit
     * failure is thrown; a push failure is recorded (getLastPushError), not thrown, and retried by the next call.
     * Returns whether a commit was made.
     */
    async commitAndPush(message: string, paths?: string | string[]): Promise<boolean> {
        this.assertLockHeld('RepositoryManager.commitAndPush');
        if (paths !== undefined) {
            // These are the transaction's required files. Report a failed add before recording a decision as saved.
            await this.requireGit().add(paths);
        }
        const committed = await this.commitStaged(message);
        if (committed || this.lastPushError) {
            await this.pushRecorded();
        }
        return committed;
    }

    /**
     * Commits everything staged with `message` (nothing happens if nothing is staged). Requires the repository lock.
     * Prefer commitAndPush, which also pushes; this is for a transaction that makes several commits.
     */
    async commit(message: string): Promise<void> {
        await this.commitStaged(message);
    }

    /** Commits everything staged; returns whether a commit was made. Requires the repository lock. Throws on failure. */
    async commitStaged(message: string): Promise<boolean> {
        this.assertLockHeld('RepositoryManager.commit');
        if (!this.git) {
            return false;
        }
        // simple-git resolves with an empty commit hash when there was nothing to commit.
        const result = await this.git.commit(sanitizeCommitMessage(message));
        return !!result.commit;
    }

    /**
     * Pushes the branch to origin. Requires the repository lock. A failure is recorded (getLastPushError) and
     * thrown with credentials redacted; transactions use pushRecorded instead, which does not throw.
     */
    async push(): Promise<void> {
        this.assertLockHeld('RepositoryManager.push');
        const failure = await this.tryPush();
        if (failure) {
            throw failure;
        }
    }

    /** The last push failure (time and redacted message), or null if the last push succeeded. */
    getLastPushError(): { at: number, message: string } | null {
        return this.lastPushError ? { ...this.lastPushError } : null;
    }

    /** Pushes; a failure is recorded, logged once per distinct message and not thrown. Requires the repository lock. */
    async pushRecorded(): Promise<boolean> {
        this.assertLockHeld('RepositoryManager.push');
        return (await this.tryPush()) === null;
    }

    /**
     * Points origin at the configured GitHub repository's token-free URL (rewriting an origin that still has a token
     * in it), and returns the repository's owner. Requires the repository lock. Credentials are given per push only.
     */
    async updateRemote(): Promise<{ owner: string, project: string }> {
        this.assertLockHeld('RepositoryManager.updateRemote');
        if (!this.git) {
            throw new Error("Git not initialized");
        }

        const remoteURL = this.guildHolder.getConfigManager().getConfig(GuildConfigs.GITHUB_REPO_URL);
        if (!remoteURL) {
            throw new Error("GitHub repository URL not set in guild configuration");
        }

        const { owner, project } = getGithubOwnerAndProject(remoteURL);
        if (!owner || !project) {
            throw new Error("Invalid GitHub repository URL");
        }

        const url = githubRemoteUrl(owner, project);
        const remotes = await this.git.getRemotes(true);
        const origin = remotes.find(r => r.name === 'origin');
        if (!origin) {
            await this.git.addRemote('origin', url);
        } else if (origin.refs.fetch !== url || origin.refs.push !== url) {
            await this.git.remote(['set-url', 'origin', url]);
            // A push URL set apart from the URL (none is set by this bot) would keep its own credentials.
            const pushUrls = await this.git.raw(['config', '--get-all', 'remote.origin.pushurl']).catch(() => '');
            if (pushUrls.trim().length > 0) {
                await this.git.raw(['config', '--unset-all', 'remote.origin.pushurl']);
            }
        }
        return { owner, project };
    }

    private async tryPush(): Promise<Error | null> {
        if (!this.git) {
            return null;
        }
        const secrets: string[] = [];
        try {
            const { owner } = await this.updateRemote();
            const token = await this.guildHolder.getBot().getGithubInstallationToken(owner);
            secrets.push(token, githubBasicCredentials(token));
            // The token goes to this one command as an Authorization header, never into .git/config.
            const pushGit = simpleGit({ baseDir: this.folderPath, config: [githubAuthConfig(token)] });
            await pushGit.push(['-u', 'origin', this.branchName]);
        } catch (e) {
            const message = redactSecrets(errorMessage(e), secrets).trim() || 'Unknown push error';
            this.lastPushError = { at: Date.now(), message };
            if (this.lastLoggedPushError !== message) {
                this.lastLoggedPushError = message;
                console.error(`Error pushing archive repository ${this.folderPath} to remote:`, message);
            }
            return new Error(message);
        }
        if (this.lastPushError) {
            console.log(`Pushed archive repository ${this.folderPath} to remote after an earlier failure`);
        }
        this.lastPushError = null;
        this.lastLoggedPushError = null;
        return null;
    }
}
