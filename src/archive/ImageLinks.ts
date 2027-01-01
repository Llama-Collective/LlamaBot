import { marked, type Token } from "marked";
import type { BaseAttachment } from "../submissions/Attachment.js";
import { discordAttachmentLink } from "../utils/attachments/AttachmentKinds.js";

/** Discord can change the download signature and serve the same upload from either CDN. */
function sourceKey(url: string): string {
    return discordAttachmentLink(url) ? new URL(url).pathname : url;
}

/** Resolve links against files already saved for this post or this one comment. Never change the author's records. */
export function imageLinks(
    text: string, images: readonly BaseAttachment[], folder: "images" | "comments_attachments",
    discordUrl?: (path: string) => string,
): string {
    if (!/!\[|<img\b|https?:\/\/|images\//i.test(text)) return text;
    const paths = new Map<string, string>();
    for (const { path, url } of images) {
        if (!path?.startsWith(folder + "/") || !/^[\w-][\w.-]*$/.test(path.slice(folder.length + 1))) continue;
        if (url) paths.set(sourceKey(url), path);
        paths.set(path, path);
        paths.set("./" + path, path);
    }
    if (!paths.size && (folder !== "images" || !/!\[|<img\b/i.test(text))) return text;

    function render(token: Token, inLink = false): string {
        const { raw } = token;
        if (token.type === "html" && folder === "images" && !discordUrl) return raw.replace(/<img\b/gi, "&lt;img");
        if (token.type === "strong" || token.type === "em" || token.type === "del") {
            return raw.replace(token.text, () => token.tokens?.map(part => render(part, inLink)).join("") ?? token.text);
        }
        if (token.type !== "image" && token.type !== "link") return raw;
        const path = paths.get(sourceKey(token.href));
        const image = token.type === "image";
        if (token.type === "link" && token.autolink) {
            if (!path) return raw;
            return discordUrl ? discordUrl(path) : `[${path.slice(folder.length + 1)}](${path})`;
        }
        const label = token.tokens?.map(part => render(part, true)).join("") ?? token.text;
        if (inLink && image && (!path || discordUrl)) return label || "Image";
        if (!path) {
            const link = raw.replace(token.text, () => label);
            // A link alone does not opt the image into publication.
            return image && folder === "images" ? link.slice(1).replace(/^\[\]/, "[Image]") : link;
        }
        const href = discordUrl ? discordUrl(path) : path;
        const title = token.title ? ` "${token.title.replaceAll('"', '&quot;')}"` : "";
        return `${image && !discordUrl ? "!" : ""}[${label || "Image"}](${href}${title})`;
    }

    // Keep the source formatting of lists and quotes. Parse inline tokens with the document's link definitions.
    const lexer = new marked.Lexer();
    return lexer.lex(text).map(block => {
        if (block.type === "code" || block.type === "def") return block.raw;
        return lexer.inlineTokens(block.raw).map(token => render(token)).join("");
    }).join("");
}
