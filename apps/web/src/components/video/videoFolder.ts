/** Folder of a video project inside a workspace, with its slash. Empty when they are the same. */
export function relativePrefix(root: string | null, directory: string): string {
  const base = root?.replace(/[/\\]+$/, "") ?? "";
  if (base === "" || !directory.startsWith(base)) return "";
  const rest = directory
    .slice(base.length)
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  return rest === "" ? "" : `${rest}/`;
}
