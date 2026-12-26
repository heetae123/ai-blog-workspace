// The 3D scenes are the lab's plain JavaScript (rag/aibw_rag/web/sim). This is what the workspace uses of them.

declare module '@aibw/sim/sim.js' {
  /** A scene of the lab; only its own modules look into it. */
  export interface SimPlay {
    create: (...parts: never[]) => Promise<unknown>
  }

  /** What is known of the answer an AI writes from the pieces that were found. */
  export interface SimWriting {
    readonly now: Record<string, unknown> | null
    /** Calls `run` whenever `now` has changed; returns how to stop. */
    listen: (run: () => void) => () => void
  }

  /** Everything the scenes need of the page around them. A failure carries `said`: what to tell the reader. */
  export interface SimHost {
    lab: boolean
    load: (scene: string) => Promise<SimPlay>
    link: (scene: string) => string
    search: (query: string | null) => Promise<unknown>
    learning: () => Promise<unknown>
    settings: () => Promise<unknown>
    writing?: (query: string) => SimWriting
    /** The last button of the scene about a question. It is given the one that was asked last on this page. */
    end?: { text: string; run: (query: string) => void }
  }

  export interface SimOptions {
    host: SimHost
    scene: string
    query: string | null
    source: 'mine' | 'example'
    revision: string
    /** The reader asked something else on this page. */
    asked?: (query: string) => void
    broken?: (file: string) => void
  }

  export function open(root: HTMLElement, options: SimOptions): Promise<void>
  export function leave(): void
}

declare module '@aibw/sim/play-search.js' {
  export const create: import('@aibw/sim/sim.js').SimPlay['create']
}
declare module '@aibw/sim/play-learn.js' {
  export const create: import('@aibw/sim/sim.js').SimPlay['create']
}
declare module '@aibw/sim/play-settings.js' {
  export const create: import('@aibw/sim/sim.js').SimPlay['create']
}
