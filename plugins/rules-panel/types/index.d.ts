/** One line of a rules file: a bullet (its nesting in `depth`) or a paragraph. */
export type RuleItem = { text: string; depth: number }

/** A heading of a rules file and the lines under it. */
export type RuleSection = { heading: string; items: RuleItem[] }

/** One rules file, with the files it imports, as the pane shows it. */
export type RuleDoc = {
  label: string
  path: string
  sections: RuleSection[]
  /** The files behind it, absolute where Claude Code loaded them. */
  files: string[]
  /** When Claude Code loaded them, or the pane read them from disk. */
  loadedAt: number
  /** Set when Claude Code took them in after the conversation began: what brought them in, '' when not known. */
  addedBy?: string
  /** A file behind it changed on disk after Claude Code loaded it. */
  isChanged?: boolean
}

/**
 * The rules as the pane last saw them. `context`: the files Claude Code loaded
 * into this conversation; `files`: read from disk before it had (or before
 * the pane saw it); `none`: not read yet. `loadedAt` is when the conversation
 * loaded them; a file taken in later keeps its own time.
 */
export type Rules = { docs: RuleDoc[]; loadedAt: number; source: 'context' | 'files' | 'none' }

/**
 * The project's STATUS.md at the repository's root: `none` not read yet,
 * `missing` not there, `found` read. Its 概要 and 更新 lines come apart from
 * its headed sections; the 仕様 line is left out.
 */
export type Status = {
  state: 'none' | 'missing' | 'found'
  path?: string
  summary?: string
  updated?: string
  sections: RuleSection[]
}

/** What this session is doing now. */
export type Live = {
  model?: string
  effort?: string
  /** The main session's permission mode, as the classic hooks and main's subagent spawns report it. */
  permissionMode?: string
  /** undefined: not asked yet; null: not in a repository, or on no branch. */
  branch?: string | null
  defaultBranch?: string | null
  repoName?: string
  /** Files changed and not committed in the copy, and commits no remote holds; undefined when not known. */
  changes?: number
  unpublished?: number
  /** `git commit` commands that succeeded in this conversation. */
  commits: number
}

/** Files the main session and its subagents edited in this conversation, counted by successful edit. */
export type Edits = { main: number; sub: number }

export type SubAgent = { id: string; type: string; description: string; isRunning: boolean }

declare module 'claude-code' {
  interface PluginState {
    'rules-panel': {
      rules: Shaped<Rules>
      status: Shaped<Status>
      live: Shaped<Live>
      /** The latest subagents, newest last. */
      agents: Shaped<SubAgent[]>
      /** Every subagent this conversation started, counted by type. */
      totals: Shaped<Record<string, number>>
      isFull: Shaped<boolean>
      edits: Shaped<Edits>
      /** Which sections and rules files are open, by key; kept across sessions in `$.store` as `open`. */
      open: Shaped<Record<string, boolean>>
    }
  }
}
