// LANGUAGE DECISION: TypeScript for all new components; Python spike code stays behind
// the SideTap_Adapter process boundary. See README.md.
import tseslint from "typescript-eslint";

// Core packages may import only the Device_Adapter and SharingProvider contract packages.
// They must never import the SideTap_Adapter or any provider implementation (sharing).
export const coreRestrictedImports = {
  "no-restricted-imports": [
    "error",
    {
      patterns: [
        {
          group: [
            "@phone-harness/sidetap-adapter",
            "@phone-harness/sidetap-adapter/*",
            "@phone-harness/sharing",
            "@phone-harness/sharing/*",
            "**/sidetap-adapter/**",
            "**/packages/sharing/**",
          ],
          message:
            "core must depend only on adapter-contract and sharing-contract, never on the SideTap_Adapter or a provider implementation.",
        },
      ],
    },
  ],
};

export default tseslint.config(
  { ignores: ["**/node_modules/**", "**/dist/**", ".spike/**", "spikes/**"] },
  ...tseslint.configs.recommended,
  {
    files: ["packages/core/**/*.ts"],
    rules: coreRestrictedImports,
  },
  // Shared UI primitives and both renderers style through classes only: they run under a
  // CSP of script-src 'self' / style-src 'self', and Req 1.5 forbids inline style
  // attributes. packages/desktop/csp-guard.mjs repeats the check at build time.
  {
    files: ["packages/ui/**/*.tsx", "packages/desktop/renderer/src/**/*.{ts,tsx}", "packages/viewer/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: "JSXAttribute[name.name='style']", message: "Use stylesheet classes; inline style attributes are not allowed (renderer CSP, Req 1.5)." },
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "dangerouslySetInnerHTML is not allowed in the renderers (renderer CSP, Req 1.4)." },
      ],
    },
  },
);
