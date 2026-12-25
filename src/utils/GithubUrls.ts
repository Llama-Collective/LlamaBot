/** GitHub repository URLs: the owner and project a URL names, and raw and LFS media download URLs. */

export function getGithubOwnerAndProject(url: string): { owner: string, project: string } {
    const parsedUrl = new URL(url);
    const pathParts = parsedUrl.pathname.split('/').filter(part => part.length > 0);

    if (pathParts.length < 2) {
        throw new Error('Invalid GitHub URL');
    }

    const owner = pathParts[0];
    const project = pathParts[1].replace(/\.git$/, ''); // Remove .git if present
    return { owner, project };
}

/**
 * The repository a GitHub URL names, as lowercase "owner/repository" (GitHub names are case-insensitive), or null if
 * the URL does not name one. This is the repository RepositoryManager.updateRemote pushes to.
 */
export function getRepositoryKey(url: string): string | null {
    try {
        const { owner, project } = getGithubOwnerAndProject(url.trim());
        if (!owner || !project) return null;
        return `${owner}/${project}`.toLowerCase();
    } catch {
        return null;
    }
}

function trimSlashes(path: string): string {
    return path.replace(/^\/+|\/+$/g, '');
}

export function buildGithubRawContentURL(owner: string, project: string, branchName: string, path: string = ''): string {
    const base = `https://raw.githubusercontent.com/${owner}/${project}/refs/heads/${branchName}`;
    const cleanPath = trimSlashes(path);
    return cleanPath ? `${base}/${cleanPath}` : base;
}

export function buildGithubMediaContentURL(owner: string, project: string, branchName: string, path: string = ''): string {
    const base = `https://media.githubusercontent.com/media/${owner}/${project}/refs/heads/${branchName}`;
    const cleanPath = trimSlashes(path);
    return cleanPath ? `${base}/${cleanPath}` : base;
}
