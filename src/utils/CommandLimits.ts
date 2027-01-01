import { requireLimit } from "../ui/DiscordLimits.js";

/** The combined command limit includes each nested option, choice and the longest localization
 * of each translatable field. Catch a bad deployment before replacing a guild's working schema.
 * https://docs.discord.com/developers/interactions/application-commands
 */
type Locales = Readonly<Record<string, string | null | undefined>> | null;
type Part = {
    name: string;
    name_localizations?: Locales;
    description?: string;
    description_localizations?: Locales;
    type?: number;
    choices?: readonly Part[];
    options?: readonly Part[];
    value?: string | number;
    autocomplete?: boolean;
    min_length?: number;
    max_length?: number;
};

export function checkCommands(commands: readonly Part[]) {
    const byType = new Map<number, Set<string>>();
    for (const command of commands) {
        const type = command.type ?? 1;
        const names = byType.get(type) ?? new Set<string>();
        byType.set(type, names);
        requireLimit(!names.has(command.name), "Duplicate command in this guild.");
        names.add(command.name);
        requireLimit(names.size <= (type === 1 ? 100 : 15), "Too many commands of the same type.");
        const name = command.name;
        function longest(base: string, localized: Locales | undefined, max: number) {
            const versions = [base, ...Object.values(localized ?? {}).filter((v): v is string => v != null)];
            requireLimit(
                versions.every((value) => value.trim() && value.length <= max),
                `Command ${name} needs text between 1 and ${max} characters.`
            );
            return Math.max(...versions.map((value) => value.length));
        }
        function size(part: Part, choice = false, top = false): number {
            let result = longest(part.name, part.name_localizations, choice ? 100 : 32);
            if (!choice && !(top && type !== 1)) result += longest(part.description ?? "", part.description_localizations, 100);
            if (typeof part.value === "string") {
                requireLimit(part.value.length <= 100, `Command ${name} has an oversized choice value.`);
                result += part.value.length;
            } else if (typeof part.value === "number") {
                requireLimit(
                    Number.isFinite(part.value) && Math.abs(part.value) <= 2 ** 53,
                    `Command ${name} has an out-of-range choice.`
                );
                result += String(part.value).length;
            }
            const min = part.min_length ?? 0;
            const max = part.max_length ?? 6000;
            requireLimit(
                Number.isInteger(min) && Number.isInteger(max) && min >= 0 && max >= 1 && min <= max && max <= 6000,
                `Command ${name} has an invalid string length range.`
            );
            const options = part.options ?? [];
            const choices = part.choices ?? [];
            requireLimit(
                options.length <= 25 && choices.length <= 25,
                `Command ${name} can have up to 25 options or choices per level.`
            );
            requireLimit(!choices.length || !part.autocomplete, `Command ${name} mixes fixed choices with autocomplete.`);
            requireLimit(
                new Set(options.map((option) => option.name)).size === options.length,
                `Command ${name} has a duplicate option.`
            );
            for (const option of options) result += size(option);
            for (const item of choices) result += size(item, true);
            return result;
        }
        requireLimit(
            size(command, false, true) <= 8000,
            `Command ${name} exceeds 8,000 characters including options and choices.`
        );
    }
}
