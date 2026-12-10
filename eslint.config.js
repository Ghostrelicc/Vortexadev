import js from "@eslint/js";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", ".output", ".vinxi"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "server-only",
              message:
                "TanStack Start does not use the Next.js `server-only` package. Rename the module to `*.server.ts` or mark it with `@tanstack/react-start/server-only`.",
            },
          ],
        },
      ],
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
      // Every useMutation must surface failures to the operator. A mutation
      // without onError fails silently and the admin assumes it worked.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name='useMutation'] > ObjectExpression:not(:has(> Property[key.name='onError']))",
          message:
            "useMutation must include an onError handler (e.g. onError: (e: Error) => toast.error(e?.message || 'Action failed')) — silent mutation failures hide broken admin actions.",
        },
      ],

    },
  },
  eslintPluginPrettier,
);
