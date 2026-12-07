// Code rules ESLint can check without type information. Formatting is
// Prettier's job and types are tsc's. The TypeScript rules in words are in
// .claude/skills/typescript-best-practices/SKILL.md; tests/boundaries.test.ts
// enforces the same no-any / no-cast rules with the TypeScript parser.
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "node_modules/**",
      "dist/**",
      "desktop/node_modules/**",
      "desktop/dist/**",
      "desktop/out/**",
      "worker/migrations/**",
      "**/.wrangler/**",
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      // No `as` casts or `<T>` assertions; `as const` is allowed.
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" },
      ],
      "@typescript-eslint/ban-ts-comment": "error",
      "no-console": ["error", { allow: ["error", "warn"] }],
    },
  },
  {
    // Command-line tools talk to the person running them.
    files: ["scripts/**/*.ts", "kit/**/*.ts", "tests/**/*.ts", "desktop/scripts/**/*.ts"],
    rules: { "no-console": "off" },
  },
);
