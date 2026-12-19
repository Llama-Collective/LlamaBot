import { BaseAttachment } from "./Attachment.js"

export type Image = BaseAttachment & {
    width?: number,
    height?: number
    processedUrl?: string, // URL to the processed image if available
    /** Alt text the author confirmed (archiveHealth, plan §11.9 D); the website may show it. */
    alt?: string,
}