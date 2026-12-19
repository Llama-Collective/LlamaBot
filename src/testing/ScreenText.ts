/** Read actual visible text from either a classic Discord message or a Components V2 screen. */
export function screenText(input: unknown): string {
    if (!input || typeof input !== "object") return "";
    if (Array.isArray(input)) return input.map(screenText).filter(Boolean).join("\n");
    if ("toJSON" in input && typeof input.toJSON === "function") return screenText(input.toJSON());
    const fields = input as Record<string, unknown>;
    const text = ["title", "content", "description", "name", "value", "label", "text"]
        .map(key => fields[key]).filter(item => typeof item === "string");
    const children = ["embeds", "fields", "footer", "components", "accessory"].map(key => screenText(fields[key]));
    return [...text, ...children].filter(Boolean).join("\n");
}
