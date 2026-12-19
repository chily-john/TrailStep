import { join } from "node:path";

export function installedPackageDirectoryPath(installRoot: string, packageName: string): string {
  return join(installRoot, "node_modules", ...packageName.split("/"));
}
