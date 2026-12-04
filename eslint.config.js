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
);
