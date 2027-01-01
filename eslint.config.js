import tseslint from "typescript-eslint";

// Check runtime mistakes in both the Node launcher and the bot. TypeScript
// checks types, unused locals and unused parameters in the typecheck step.
const correctness = [
    "array-callback-return", "for-direction", "getter-return", "no-async-promise-executor",
    "no-class-assign", "no-compare-neg-zero", "no-cond-assign", "no-const-assign",
    "no-constant-binary-expression", "no-dupe-args", "no-dupe-else-if", "no-dupe-keys",
    "no-duplicate-case", "no-empty-character-class", "no-ex-assign", "no-fallthrough",
    "no-func-assign", "no-import-assign", "no-invalid-regexp", "no-loss-of-precision",
    "no-misleading-character-class", "no-new-native-nonconstructor", "no-obj-calls",
    "no-self-assign", "no-self-compare", "no-setter-return", "no-sparse-arrays",
    "no-this-before-super", "no-unexpected-multiline", "no-unreachable", "no-unreachable-loop",
    "no-unsafe-finally", "no-unsafe-negation", "no-unsafe-optional-chaining",
    "no-unused-private-class-members", "no-useless-backreference", "no-useless-catch",
    "no-useless-rename", "require-yield", "use-isnan", "valid-typeof",
];

export default [
    { ignores: ["config/**", "coverage/**", "dist/**", "python/**", ".python-install-cache/**"] },
    {
        files: ["*.js", "src/**/*.ts"],
        rules: Object.fromEntries(correctness.map(name => [name, "error"])),
    },
    {
        files: ["src/**/*.ts"],
        languageOptions: { parser: tseslint.parser },
        plugins: { "@typescript-eslint": tseslint.plugin },
        rules: {
            "@typescript-eslint/no-duplicate-enum-values": "error",
            "@typescript-eslint/no-extra-non-null-assertion": "error",
            "@typescript-eslint/no-misused-new": "error",
            "@typescript-eslint/no-non-null-asserted-optional-chain": "error",
            "@typescript-eslint/no-unsafe-declaration-merging": "error",
            "@typescript-eslint/no-unsafe-function-type": "error",
        },
    },
];
