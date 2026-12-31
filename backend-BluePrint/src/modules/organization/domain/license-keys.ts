/**
 * Public keys of the seller, PEM (Ed25519). A licence is accepted when any of them verifies it, so a new key is
 * added here before the old one is retired; removing a key stops the licences signed with it.
 * The private key never belongs in this repository or in a delivery: docs/business-plan/LICENSING.md.
 * Empty until the owner makes the pair with `npm run license -- keygen`.
 */
export const LICENSE_PUBLIC_KEYS: readonly string[] = [];
