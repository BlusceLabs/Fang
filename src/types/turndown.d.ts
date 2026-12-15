// turndown ships without type declarations (only the CJS implementation).
declare module 'turndown' {
  export default class Turndown {
    constructor(options?: unknown)
    turndown(html: string): string
    use(plugin: unknown): this
  }
}
