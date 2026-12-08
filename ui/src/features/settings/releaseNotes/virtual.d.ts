// The release notes, made at build time by src/features/settings/releaseNotes/plugin.ts.
declare module "virtual:kalzit-release-notes" {
  /** The version this build belongs to. */
  export const CURRENT: string;
  /**
   * This version and every earlier one, newest first, each with the address in the bundle of its
   * notes: a JSON file holding a `ReleaseNotes` of ./parse.ts.
   */
  export const RELEASES: readonly { version: string; url: string }[];
}
