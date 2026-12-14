// Build-time constants injected by the bundler.

declare const MACRO: {
  /** App version, e.g. "0.0.27". */
  VERSION: string
  /** ISO timestamp of the build, or '' when unknown. */
  BUILD_TIME: string
  /** npm package name of the CLI. */
  PACKAGE_URL: string
  /** npm package name of the native binary package. */
  NATIVE_PACKAGE_URL: string
  /** User-facing feedback channel name. */
  FEEDBACK_CHANNEL: string
  /** Sentence fragment telling users where to report issues. */
  ISSUES_EXPLAINER: string
  /** URL to the version changelog. */
  VERSION_CHANGELOG: string
}
