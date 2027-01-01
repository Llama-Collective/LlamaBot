import sharp from "sharp";

// Flat glyphs on a transparent 48-unit grid. Each colour contrasts with both
// light and dark Discord themes. Shape and alt text carry the meaning without it.
const teal = "#159894", blue = "#5288de", grey = "#7b899c";
const green = "#259b59", amber = "#bd7a06", red = "#e45954";

const fill = (d: string) => `<path fill="currentColor" fill-rule="evenodd" d="${d}"/>`;
const line = (d: string, width = 4) =>
    `<path fill="none" stroke="currentColor" stroke-width="${width}" d="${d}"/>`;
const figure = (description: string, color: string, drawing: string) => ({ description, color, drawing });

const chat = "M5 7H43V35H20L10 43V35H5Z";
const document = "M9 4H29L39 14V44H9Z";
const tray = line("M6 29V40H42V29");
const clipboard = "M7 8H16V4H32V8H41V44H7ZM20 8V12H28V8Z";

// Icons are fixed across people, visits and redraws. Only these paths enter the SVG.
export const icons = {
    authors: figure("Authors", teal, fill(
        "M19 6a7 7 0 1 0 0 14a7 7 0 1 0 0-14M4 40V29L12 24H26L34 29V40Z" +
        "M30 8a6 6 0 1 1 0 11A12 12 0 0 0 30 8M32 24H38L45 29V40H38V27Z")),
    channel: figure("Discord channel", blue, line("M19 5L12 43M36 5L29 43M7 16H43M5 32H41", 5)),
    tags: figure("Tags", teal, fill("M5 6H24L44 26L26 44L5 23ZM12 13V19H18V13Z")),
    images: figure("Images", teal, fill("M4 7H44V41H4ZM10 35H38L29 20L21 30L16 25ZM12 14V20H18V14Z")),
    attachments: figure("File attachments", blue, line(
        "M43 22L23 42H13L5 34V25L25 5H34L40 11V14L20 34H16L13 31V29L29 13")),
    files: figure("Download files", teal, tray + line("M24 5V31M13 20L24 31L35 20", 5)),
    uploads: figure("Uploaded files", teal, tray + line("M24 32V7M13 18L24 7L35 18", 5)),
    draft: figure("Draft", blue, fill("M6 33L29 10L38 19L15 42H6ZM32 7L36 3L45 12L41 16Z")),
    review: figure("Review submission", blue, line("M33 20A13 13 0 1 1 7 20A13 13 0 1 1 33 20ZM29 29L43 43", 5)),
    feedback: figure("Open feedback", blue, fill(chat + "M13 15H35V19H13ZM13 23H28V27H13Z")),
    resolved: figure("Feedback addressed", green, fill(chat + "M16 20L21 25L32 14L35 17L21 31L13 23Z")),
    ready: figure("Ready to publish", green, fill("M4 20L44 4L28 44L22 28L37 11L20 26Z")),
    published: figure("Published", green, fill(document + "M16 23L22 29L32 19L35 22L22 35L13 26Z")),
    hold: figure("On hold", amber, fill("M10 6H20V42H10ZM28 6H38V42H28Z")),
    locked: figure("Republishing locked", amber, line("M14 21V11L19 6H29L34 11V21") +
        fill("M7 19H41V43H7ZM22 27H26V35H22Z")),
    rejected: figure("Submission rejected", red, fill("M16 5H32L43 16V32L32 43H16L5 32V16ZM12 21H36V27H12Z")),
    retracted: figure("Post retracted", grey, fill(document + "M13 26L24 16V23H34V29H24V36Z")),

    tools: figure("Post tools", blue, fill("M32 5H23L17 11V22L4 35L13 44L26 31H37L43 25V16L34 25L24 15Z")),
    suggestions: figure("Suggested changes", amber, fill("M17 34V30L10 22V12L18 5H30L38 12V22L31 30V34ZM17 38H31V43H17Z")),
    board: figure("Review board", teal, fill(clipboard + "M14 20H34V24H14ZM14 29H29V33H14Z")),
    overdue: figure("Overdue reviews", amber, line("M42 24A18 18 0 1 1 6 24A18 18 0 1 1 42 24ZM24 12V25L33 30")),
    queue: figure("Review queue", teal, line("M5 11H11M17 11H43M5 24H11M17 24H43M5 37H11M17 37H43", 5)),
    clear: figure("Review queue clear", green, tray + line("M11 17L21 27L37 11", 5)),
    assignment: figure("Review assignment", blue, fill(clipboard + "M24 18a5 5 0 1 0 0 10a5 5 0 1 0 0-10M14 38V34L19 31H29L34 34V38Z")),
    workload: figure("Editor workload", teal, fill("M6 25H15V41H6ZM20 6H29V41H20ZM34 16H43V41H34Z")),
    brief: figure("Review summary", teal, fill("M5 7H37V37H40V13H44V41H5ZM11 14H20V24H11ZM24 14H32V18H24ZM24 21H32V25H24ZM11 30H32V34H11Z")),

    help: figure("Ask for help", teal, fill(chat + "M16 17V12H32V21L26 24V26H22V22L28 19V16H20V17ZM22 28H26V32H22Z")),
    settings: figure("Settings", blue, line("M5 11H43M5 24H43M5 37H43") + line("M15 5V17M33 18V30M15 31V43", 6)),
    monitor: figure("System monitor", teal, line("M5 7H43V34H5ZM24 34V41M14 41H34M11 21H17L21 15L27 26L31 20H37")),
    working: figure("Job status", amber, fill("M9 5H39V14L28 24L39 34V43H9V34L20 24L9 14ZM14 10V12L24 21L34 12V10Z")),
    idle: figure("No jobs to show", grey, line("M6 25L13 10H35L42 25V39H6ZM6 25H17L20 30H28L31 25H42")),
    guide: figure("Import guide", blue, fill("M4 7L22 11V42L4 38ZM26 11L32 10V24L35 21L38 24V8L44 7V38L26 42Z")),
    source: figure("Source links", blue, line("M20 16H6V32H20M28 16H42V32H28M13 24H35")),
    collect: figure("Group posts for import", teal, fill("M4 8H19L24 13H44V40H4ZM35 26L25 17V23H13V29H25V35Z")),

    testing: figure("Test with Crea", blue, line("M14 6H34M18 6V18L6 41H42L30 18V6") + fill("M14 27H34L41 41H7Z")),
    testPass: figure("Test passed", green, line("M6 23L19 36L42 12", 7)),
    testFail: figure("Test failed", red, line("M9 9L39 39M39 9L9 39", 7)),
    testMixed: figure("Mixed test results", amber, line("M4 23L10 29L21 18M28 17L42 31M42 17L28 31")),
    outdated: figure("Test may be outdated", amber, fill("M24 4L45 42H3ZM22 18H26V29H22ZM22 33H26V37H22Z")),
    superseded: figure("Replaced by a newer result", grey, line("M5 15H40M31 6L40 15L31 24M43 33H8M17 24L8 33L17 42")),
};

export type Icon = keyof typeof icons;

// A new filename keeps Discord from reusing an old panel's attached portrait.
export const iconFilename = (icon: Icon) => `llamabot-icon-${icon}.png`;

const cache = new Map<Icon, Promise<Buffer>>();
export function iconPng(icon: Icon): Promise<Buffer> {
    let pending = cache.get(icon);
    if (!pending) {
        const { color, drawing } = icons[icon];
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192" viewBox="0 0 48 48"
            color="${color}">${drawing}</svg>`;
        pending = sharp(Buffer.from(svg)).png({ palette: true, colours: 96 }).toBuffer();
        cache.set(icon, pending);
        void pending.catch(() => cache.delete(icon));
    }
    return pending;
}
