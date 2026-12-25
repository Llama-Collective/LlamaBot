/** Pure helpers for the archive repository's git use: commit messages, the GitHub remote and push credentials. */

const FALLBACK_COMMIT_MESSAGE = 'Updated archive data';
const MAX_SUBJECT_LENGTH = 500;
const MAX_MESSAGE_LENGTH = 5000;

function sanitizeCommitLine(line: string): string {
    return line
        .replace(/[\u0000-\u001F\u007F]/g, ' ')
        .replace(/[\\`$|&;<>]/g, '')
        .replace(/["']/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Cleans a commit message. Each line loses control characters, shell metacharacters and quotes and has its
 * whitespace collapsed (what the single-line message always got). Line breaks are kept: simple-git runs git without
 * a shell, so a multi-line body (publish details, a retraction's "Reason:" line) is safe. The first line is cut to
 * 500 characters and loses leading dashes; runs of blank lines become one; an empty message becomes a fallback.
 */
export function sanitizeCommitMessage(message: unknown): string {
    const text = typeof message === 'string' ? message : '';
    const lines = text.replace(/\r\n?/g, '\n').split('\n').map(sanitizeCommitLine);
    while (lines.length > 0 && lines[0].length === 0) {
        lines.shift();
    }
    while (lines.length > 0 && lines[lines.length - 1].length === 0) {
        lines.pop();
    }
    if (lines.length === 0) {
        return FALLBACK_COMMIT_MESSAGE;
    }

    const subject = lines[0].slice(0, MAX_SUBJECT_LENGTH).replace(/^-+/, '').trim() || FALLBACK_COMMIT_MESSAGE;
    const body: string[] = [];
    for (const line of lines.slice(1)) {
        if (line.length === 0 && body.length > 0 && body[body.length - 1].length === 0) {
            continue;
        }
        body.push(line);
    }
    const result = body.length > 0 ? `${subject}\n${body.join('\n')}` : subject;
    return result.slice(0, MAX_MESSAGE_LENGTH).trimEnd();
}

/** The archive repository's remote URL: no credentials in it, so nothing secret lands in .git/config. */
export function githubRemoteUrl(owner: string, project: string): string {
    return `https://github.com/${owner}/${project}.git`;
}

/** The base64 credentials GitHub accepts for an App installation token in an Authorization header. */
export function githubBasicCredentials(token: string): string {
    return Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
}

/**
 * The `-c` configuration that authenticates one git command (and git-lfs, which reads the same setting) to GitHub
 * with an installation token. Scoped to https://github.com/ so the header is not sent to LFS storage hosts.
 */
export function githubAuthConfig(token: string): string {
    return `http.https://github.com/.extraheader=AUTHORIZATION: basic ${githubBasicCredentials(token)}`;
}

/**
 * Removes credentials from text that may be logged or shown: the userinfo of any http(s) URL (such as
 * x-access-token:TOKEN@), Authorization header values, GitHub token strings, and each of `secrets` verbatim.
 */
export function redactSecrets(text: string, secrets: readonly string[] = []): string {
    let result = text;
    for (const secret of secrets) {
        if (secret) {
            result = result.split(secret).join('***');
        }
    }
    return result
        .replace(/x-access-token:[^\s@/]+@/gi, 'x-access-token:***@')
        .replace(/(https?:\/\/)(?!x-access-token:\*\*\*@)[^\s/@]+@/gi, '$1***@')
        .replace(/(authorization:\s*(?:basic|bearer|token)\s+)[^\s'"]+/gi, '$1***')
        .replace(/(authorization:\s*)(?!(?:basic|bearer|token)\s)[^\s'"]+/gi, '$1***')
        .replace(/\bgh[opsur]_[A-Za-z0-9_]{16,}/g, '***');
}

/** The message of a thrown value, whatever was thrown. */
export function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error);
}
