import { ComponentType, ModalSubmitFields, type LabelModalData } from "discord.js";

/** Build the same labeled fields discord.js supplies on submit. An array represents a string select. */
export function modalFields(input: Record<string, string | string[]>): ModalSubmitFields {
    const components: LabelModalData[] = Object.entries(input).map(([customId, value], index) => ({
        id: 2 * index + 1,
        type: ComponentType.Label,
        component: typeof value === "string"
            ? { id: 2 * index + 2, type: ComponentType.TextInput, customId, value }
            : { id: 2 * index + 2, type: ComponentType.StringSelect, customId, values: value },
    }));
    // The SDK constructs this internally when receiving a Discord interaction.
    return Reflect.construct(ModalSubmitFields, [components]);
}
