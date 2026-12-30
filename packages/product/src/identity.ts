export interface Product {
  readonly name: string;
  /** Lowercase letters and digits only: names folders, sockets, services and files. */
  readonly slug: string;
  /** Reverse-DNS id of the desktop app. macOS ties permissions and the keychain to it. */
  readonly appId: string;
  /** Linux desktop entry without `.desktop`, with Development builds adding `.Development`. */
  readonly linuxAppId: string;
  /** Folder in the user's home that holds all state. */
  readonly dataDirectory: string;
  readonly urlScheme: string;
  /** The terminal command the desktop app installs. */
  readonly command: string;
  readonly ports: { readonly server: number; readonly devServer: number; readonly devWeb: number };
  /** GitHub repository of releases. Null leaves updates off. */
  readonly updateRepository: { readonly owner: string; readonly repo: string } | null;
  /** Where usage data goes. Null sends none. */
  readonly telemetryHost: string | null;
  /** Another app's data folder in the user's home, which this one refuses to open. */
  readonly foreignDataDirectory: string | null;
  /** Home of the source, bug reports, downloads and documentation. */
  readonly repositoryUrl: string;
  /**
   * T3 Tools' own services: its phone apps, privacy policy, usage data and feedback inbox.
   * False hides them.
   */
  readonly t3Services: boolean;
  /** What this app is an unofficial fork of. Shown in About, and never replaced by rebrand.ts. */
  readonly forkOf: { readonly name: string; readonly company: string; readonly url: string } | null;
}
