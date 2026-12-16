import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Mirror the packaged Resources directory in the development bundle.
export function installMacSounds(bundle) {
  const source = fileURLToPath(
    new URL("../../assets/sounds/", import.meta.url),
  );
  for (const name of readdirSync(source)) {
    if (name.endsWith(".wav")) {
      copyFileSync(
        join(source, name),
        join(bundle, "Contents/Resources", name),
      );
    }
  }
}
