import { LabelBuilder, TextInputBuilder, TextInputStyle, type ModalSubmitFields } from "discord.js";
import { singleChoice, choiceValue } from "../ui/ModalChoices.js";
import { manualRange, versionLabel, type VersionRange } from "./VersionRange.js";

const modes = [
    { value: "exact", label: "This version only" },
    { value: "min", label: "This version or later" },
    { value: "max", label: "This version or earlier" },
    { value: "range", label: "Range", description: "Include the first and last versions" },
    { value: "tested", label: "Tested in", description: "Records one test without claiming broader compatibility" },
];

export const invalidVersion = "Use a version such as 1.21.4 or 26.4.1. For a range, enter both ends in order. Otherwise leave the last version blank.";

export function versionFields(range?: VersionRange, allowReset = false) {
    const mode = range?.exact ? "exact" : range?.tested ? "tested" : range?.min && range.max ? "range"
        : range?.min ? "min" : range?.max ? "max" : "exact";
    const input = (id: string, label: string, value?: string) => {
        const field = new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short)
            .setMaxLength(12).setRequired(id === "version" && !allowReset).setPlaceholder("e.g. 1.21.4 or 26.4.1");
        if (value) field.setValue(value);
        return new LabelBuilder().setLabel(label).setTextInputComponent(field);
    };
    const options = allowReset ? [...modes, { value: "auto", label: "Use post text", description: "Remove the manual correction and ignore both inputs below" }] : modes;
    return [
        singleChoice("mode", "Version filter", options, mode).setDescription(`Current value · ${versionLabel(range)}. The post text stays unchanged.`),
        input("version", "Version or start of range", range?.exact ?? range?.tested ?? range?.min ?? range?.max),
        input("through", "Last version (range only)", mode === "range" ? range?.max : undefined),
    ];
}

export function readVersionFields(fields: ModalSubmitFields) {
    return manualRange(choiceValue(fields, "mode") ?? "", fields.getTextInputValue("version").trim(),
        fields.getTextInputValue("through").trim());
}
