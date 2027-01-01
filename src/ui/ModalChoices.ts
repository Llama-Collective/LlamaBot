import { ComponentType, LabelBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle, type ModalSubmitFields } from "discord.js";
import { SELECT_OPTIONS } from "./DiscordLimits.js";

type Choice = { label: string; value: string; description?: string };

export function singleChoice(id: string, label: string, options: readonly Choice[], current: string): LabelBuilder {
    const menu = new StringSelectMenuBuilder()
        .setCustomId(id)
        .setRequired(true)
        .setMinValues(1)
        .setMaxValues(1)
        .setOptions(options.map(option => ({ ...option, default: option.value === current })));
    return new LabelBuilder().setLabel(label).setStringSelectMenuComponent(menu);
}

/** Forms opened before an update and long lists can still submit a text input. */
export function choiceValue(fields: ModalSubmitFields, id: string): string | undefined {
    const field = fields.fields.get(id);
    if (field?.type === ComponentType.TextInput) return field.value.trim();
    if (field?.type !== ComponentType.StringSelect) return;
    const values = fields.getStringSelectValues(id);
    return values.length === 1 ? values[0] : undefined;
}

/** Positions are one-based. Adding an item offers one extra position, last by default. */
export function positionFields(current: number, total: number, label = "Position in list"): LabelBuilder[] {
    if (total === 1) return [];
    if (total > SELECT_OPTIONS) {
        const input = new TextInputBuilder().setCustomId("orderInput").setStyle(TextInputStyle.Short)
            .setRequired(true).setMaxLength(String(total).length).setValue(String(current));
        return [new LabelBuilder().setLabel(label).setDescription(`Enter a number from 1 to ${total}.`).setTextInputComponent(input)];
    }
    const positions = Array.from({ length: total }, (_, index) => {
        const value = String(index + 1);
        const label = index === 0 ? "1 · First" : index + 1 === total ? `${total} · Last` : value;
        return { label, value };
    });
    return [singleChoice("orderInput", label, positions, String(current))];
}

export const positionUnavailable = "That position is unavailable. Reopen the form and choose again.";

export function selectedPosition(fields: ModalSubmitFields, total: number): number | undefined {
    if (total === 1 && !fields.fields.has("orderInput")) return 1;
    const value = choiceValue(fields, "orderInput");
    if (!value || !/^[1-9]\d*$/.test(value)) return;
    const position = Number(value);
    return position <= total ? position : undefined;
}
