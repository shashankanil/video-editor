import type { SignOptions } from "@electron/osx-sign";

import sign from "./sign-macos.ts";

/**
 * Signs without an Apple account. Apple Silicon runs no unsigned code, and a downloaded app whose
 * signature does not cover everything inside it is called damaged instead of unidentified.
 */
export default function signAdHoc(options: SignOptions): Promise<void> {
  const { optionsForFile } = options;
  return sign({
    ...options,
    // Never a certificate that happens to be in this Mac's keychain.
    identity: "-",
    identityValidation: false,
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: (file, context) => ({
      ...optionsForFile?.(file, context),
      // Library validation in the hardened runtime refuses libraries without a team id.
      hardenedRuntime: false,
      timestamp: "none",
    }),
  });
}
