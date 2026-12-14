/** Moved to the kernel (docs/kernel-and-os.md, phase 2): src/kernel/secrets.ts — this path re-exports it, for the code that imports it here. */
// By name, not `export *`: an ES module importing this through tsx (an integration with "type": "module") sees only names it can find in
// the compiled file, not a star re-export (as src/db/index.ts).
export {
  deleteSecret,
  getSecret,
  importFromEnvFile,
  listSecrets,
  moveSecrets,
  secretFrom,
  secretMode,
  setSecret,
  storedSecrets,
} from "@/kernel/secrets";
export type { SecretDef, SecretMode, SecretRow } from "@/kernel/secrets";
