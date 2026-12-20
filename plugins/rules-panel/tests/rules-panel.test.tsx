import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import {
  clockTime,
  commitCount,
  configDirOf,
  daysSince,
  displayPath,
  docsFromLoaded,
  gist,
  withoutAsides,
  importsOf,
  modeLabel,
  modelLabel,
  parseRules,
  parseStatus,
  resolveImport,
  tallyAgents,
} from '../hooks/rules'

const PANE = {
  plugin: 'rules-panel',
  component: 'Pane',
  requestId: 'rules-panel',
  props: {
    title: '決まりと動き',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 80 },
    view: {},
  },
} as const

const HOME = 'C:\\Users\\u'
const CONFIG = `${HOME}\\.claude`
const GLOBAL_PATH = `${CONFIG}\\CLAUDE.md`
const TRANSCRIPT = `${CONFIG}\\projects\\p\\s.jsonl`
const CWD = 'C:\\work\\demo'

const GLOBAL = [
  '# 進め方',
  '',
  '- テストを通してから終える。通らないときは、その理由を報告する。',
  '  - 広いファイル探索（`Explore`）',
  '',
  '# 話し方',
  '',
  '返事は短く書く。専門用語には説明を添える。',
].join('\n')
const PROJECT_CLAUDE = '@AGENTS.md\n'
const PROJECT_AGENTS = '# デモ\n\n## 決まり\n- 事実は一次情報で確かめる。出典を書く。\n'
const NESTED_PATH = `${CWD}\\api\\CLAUDE.md`
const OTHER_PATH = 'C:\\work\\other\\CLAUDE.md'

/** What a rules file holds on disk: the global one by its path, the project's (relative, so made absolute) by name. */
function fileAt(path: string): string | undefined {
  if (path === GLOBAL_PATH) return GLOBAL
  if (path === NESTED_PATH) return '- API の決まり。\n'
  if (/[\\/]CLAUDE\.md$/.test(path)) return PROJECT_CLAUDE
  if (/[\\/]AGENTS\.md$/.test(path)) return PROJECT_AGENTS

  return undefined
}

/** The world beneath the plugin: a session in CWD on a side branch, its rules on disk. */
function world(on: On, stored?: Readonly<Record<string, unknown>>) {
  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 20, 1, 0) })
  const w = {
    clock,
    model: 'claude-opus-5-5',
    mtimes: new Map<string, number>(),
    status: undefined as string | undefined,
    changes: 0,
    unpublished: 0,
  }
  mock.store(on, stored)
  on('command.register', () => ({ value: { command: 'rules' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: TRANSCRIPT } }))
  on('session.cwd', () => ({ value: CWD }))
  on('session.model', () => ({ value: w.model }))
  // `path` reaches the hook made absolute, under the test's working folder.
  on('vcs.detect', (_, e) => ({
    vcs: 'git',
    root: e.path,
    mainRoot: null,
    revision: 'abc1234',
    branch: 'fix/x',
    defaultBranch: 'main',
    remote: null,
  }))
  on('fs.read', (_, e) => {
    const text = /[\\/]STATUS\.md$/.test(e.path) ? w.status : fileAt(e.path)
    if (text === undefined) throw new Error(`ENOENT: ${e.path}`)

    return { value: text }
  })
  on(
    'fs.stat',
    (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: w.mtimes.get(e.path) ?? 0, isLink: false } }) as never,
  )
  on('classic.UserPromptSubmit', () => ({}))
  on('classic.Stop', () => ({}))
  on('classic.InstructionsLoaded', () => ({}))
  on('classic.PostToolUse', () => ({}))
  on(
    'vcs.status',
    () =>
      ({
        changes: Array.from({ length: w.changes }, (_, i) => ({ path: `f${i}`, state: 'modified' })),
        unpublished: w.unpublished,
      }) as never,
  )
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', () => ({ text: '' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }) as never)

  return w
}

type Drawing = {
  findAll: (query: { type: string }) => Promise<{ key: string | undefined; text?: string; props: Record<string, unknown> }[]>
  press: (target: { key: string }) => Promise<unknown>
}

// A bullet draws its mark and its text apart, so a long item wraps under its text.
// Joined back, each bullet reads as one line.
async function lines(ui: Drawing): Promise<string[]> {
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text ?? '')
  const joined: string[] = []
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i] ?? ''
    if (/^　*・$/.test(t) && i + 1 < texts.length) {
      joined.push(t + (texts[i + 1] ?? ''))
      i++
    } else joined.push(t)
  }
  return joined
}

/** Opens every folded section and rules file. */
async function openAll(ui: Drawing): Promise<void> {
  for (const button of await ui.findAll({ type: 'Button' })) {
    if (button.props.label === '開く' && button.key) await ui.press({ key: button.key })
  }
}

const START = { cwd: CWD, surface: 'desktop', isInteractive: true } as const
const SPAWN = {
  prompt: '調べて',
  provider: { plugin: 'engine', tier: 'core' },
  parentModel: 'claude-opus-5-5',
  permissionMode: 'default',
} as const
const done = (turnId: string, agentId: string) =>
  ({ reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId, agentId }) as never

test('a rules file reads as headed sections, a bullet by its first sentence', async () => {
  const sections = parseRules(GLOBAL)
  expect(sections.map(s => s.heading)).toEqual(['進め方', '話し方'])
  expect(sections[0]?.items[1]).toEqual({ text: '広いファイル探索（Explore）', depth: 1 })
  expect(gist(sections[0]?.items[0]?.text ?? '')).toBe('テストを通してから終える。')
  expect(sections[1]?.items[0]?.text).toBe('返事は短く書く。専門用語には説明を添える。')
  expect(parseRules('@AGENTS.md\n')).toEqual([])
})

test('what Claude does not read as rules is left out, and wrapped lines go on', async () => {
  const text = [
    '---',
    'description: front matter',
    '---',
    '## C#',
    '<!-- a note',
    '- still the note -->',
    '- 一つ目。<!-- inline --> 続き',
    '  折り返した行。',
    '- Keep each change small and',
    '  easy to review.',
    'A paragraph that wraps',
    'onto the next line.',
    '一行目の決まり。',
    '二行目の決まり。',
    '***',
    '~~~',
    '```',
    '- inside the fence',
    '~~~',
    '| a | b |',
    '|---|---|',
    '- 最後。',
  ].join('\n')
  const sections = parseRules(text)
  expect(sections.map(s => s.heading)).toEqual(['C#'])
  expect(sections[0]?.items.map(i => i.text)).toEqual([
    '一つ目。 続き折り返した行。',
    'Keep each change small and easy to review.',
    'A paragraph that wraps onto the next line.',
    '一行目の決まり。',
    '二行目の決まり。',
    '最後。',
  ])
  expect(importsOf('@AGENTS.md\n```\n@inside.md\n```\n<!-- @hidden.md -->\n  @docs/rules.md \n')).toEqual([
    'AGENTS.md',
    'docs/rules.md',
  ])
})

test('the small helpers', async () => {
  expect(modelLabel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(modelLabel('claude-opus-5-5[1m]')).toBe('Opus 5.5')
  expect(modelLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(modelLabel('claude-opus-5')).toBe('Opus 5')
  expect(modelLabel(undefined)).toBe('—')
  expect(modeLabel('auto')).toBe('自動で判定（auto）')
  expect(modeLabel('acceptEdits')).toBe('編集は自動で許可（acceptEdits）')
  expect(modeLabel('someNewMode')).toBe('someNewMode')
  expect(gist('Run the tests. Then stop.')).toBe('Run the tests.')
  expect(gist('Use v2.1.353 or later')).toBe('Use v2.1.353 or later')
  // Long asides are explanations: the gist leaves them out, short labels and （途中） stay.
  expect(gist('通知はDiscordでしか受け取れない（メールでも受け取れるようにし、見落とさないため。手間がかかる）')).toBe(
    '通知はDiscordでしか受け取れない',
  )
  expect(gist('Keepaを足すか（足すなら毎日更新されるが、毎月お金がかかる）。粗いと感じてから決める')).toBe('Keepaを足すか。')
  expect(gist('まとめを確かめ終えていない（合っていないと、あとで読みにくく役に立たない）（途中）')).toBe(
    'まとめを確かめ終えていない（途中）',
  )
  expect(withoutAsides('血統カード（v1.0）で遊べる')).toBe('血統カード（v1.0）で遊べる')
  expect(withoutAsides('外（中（入れ子の説明がここにある）もまだ続く説明）の後')).toBe('外の後')
  expect(withoutAsides('閉じない（説明')).toBe('閉じない（説明')
  expect(commitCount('git -C "/c/work/demo" commit -q -F -')).toBe(1)
  expect(commitCount('cd x && git add . && git commit -m "x"')).toBe(1)
  expect(commitCount('git commit -m a && git commit -m b')).toBe(2)
  expect(commitCount('git.exe --git-dir /x/.git commit -m a')).toBe(1)
  expect(commitCount('git log --grep commit')).toBe(0)
  expect(commitCount('git commit --dry-run')).toBe(0)
  expect(commitCount('git commit-tree HEAD^{tree}')).toBe(0)
  expect(configDirOf(TRANSCRIPT)).toBe(CONFIG)
  expect(configDirOf('')).toBe(undefined)
  expect(daysSince('2026-12-13', new Date(2026, 11, 20, 23, 0).getTime())).toBe(7)
  expect(daysSince('なし', 0)).toBe(undefined)
  expect(resolveImport('CLAUDE.md', 'AGENTS.md', undefined)).toBe('AGENTS.md')
  expect(resolveImport('C:\\a\\CLAUDE.md', 'AGENTS.md', undefined)).toBe('C:\\a\\AGENTS.md')
  expect(displayPath(`${CWD}\\CLAUDE.md`, CWD, HOME)).toBe('CLAUDE.md')
  expect(displayPath('c:\\WORK\\demo\\sub\\AGENTS.md', CWD, HOME)).toBe('sub\\AGENTS.md')
  expect(displayPath(GLOBAL_PATH, CWD, HOME)).toBe('~\\.claude\\CLAUDE.md')
  expect(displayPath('C:\\work\\demo2\\CLAUDE.md', CWD, HOME)).toBe('C:\\work\\demo2\\CLAUDE.md')
  expect(
    tallyAgents(
      [
        { id: '1', type: 'worker', description: 'a', isRunning: true },
        { id: '2', type: 'reviewer', description: 'b', isRunning: false },
        { id: '3', type: 'worker', description: 'c', isRunning: false },
      ],
      { worker: 60, reviewer: 1 },
    ),
  ).toEqual([
    { type: 'worker', count: 60, running: 1 },
    { type: 'reviewer', count: 1, running: 0 },
  ])
})

test('loaded files show grouped with their imports, auto memory left out', async () => {
  const docs = docsFromLoaded(
    [
      { path: GLOBAL_PATH, kind: 'user', content: GLOBAL },
      { path: `${CWD}\\CLAUDE.md`, kind: 'project', content: PROJECT_CLAUDE },
      { path: `${CWD}\\AGENTS.md`, kind: 'project', content: PROJECT_AGENTS, parent: `${CWD}\\CLAUDE.md` },
      { path: `${CONFIG}\\projects\\p\\memory\\MEMORY.md`, kind: 'memory', content: '- メモ' },
      { path: `${CWD}\\CLAUDE.local.md`, kind: 'local', content: '- 手元だけの決まり。' },
    ],
    path => displayPath(path, CWD, HOME),
    5,
  )
  expect(docs.map(d => [d.label, d.path, d.loadedAt])).toEqual([
    ['全体の決まり', '~\\.claude\\CLAUDE.md', 5],
    ['このプロジェクトの決まり', 'CLAUDE.md → AGENTS.md', 5],
    ['自分だけの決まり', 'CLAUDE.local.md', 5],
  ])
  expect(docs[1]?.files).toEqual([`${CWD}\\CLAUDE.md`, `${CWD}\\AGENTS.md`])
  expect(docs[1]?.sections.map(s => s.heading)).toEqual(['決まり'])
})

test('before Claude Code loads the rules, the pane reads them from disk, on every surface', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await $.classic.UserPromptSubmit({ prompt: 'こんにちは', permission_mode: 'auto' })
  await w.clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await openAll(ui)

    expect((await ui.find({ type: 'Text', text: /^モデル/ }))?.text).toBe('モデル: Opus 5.5')
    expect((await ui.find({ type: 'Text', text: /^権限モード/ }))?.text).toBe('権限モード: 自動で判定（auto）')
    expect((await ui.find({ type: 'Text', text: /^ブランチ/ }))?.text).toMatch(/^ブランチ: \S+ の fix\/x（既定は main）$/)
    expect((await ui.find({ type: 'Text', text: /^サブエージェント/ }))?.text).toBe('サブエージェント: まだ使っていない')
    expect((await ui.find({ type: 'Text', text: /^全体の決まり/ }))?.text).toBe('全体の決まり')
    expect((await ui.find({ type: 'Text', text: /CLAUDE\.md$/ }))?.text).toBe('~\\.claude\\CLAUDE.md')
    expect((await ui.find({ type: 'Text', text: /→/ }))?.text).toBe('CLAUDE.md → AGENTS.md')
    expect((await ui.find({ type: 'Text', text: /テストを通して/ }))?.text).toBe('テストを通してから終える。')
    expect((await ui.find({ type: 'Text', text: /一次情報/ }))?.text).toBe('事実は一次情報で確かめる。')
    expect((await ui.find({ type: 'Text', text: /読んだ内容$/ }))?.text).toMatch(/^\d\d:\d\d にファイルから読んだ内容$/)
    await ui.unmount()
  }
})

test('once Claude Code loads the rules, the pane shows what it loaded and says when a file changed since', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.settle()
  await $.prompt.context({
    blocks: [
      { name: 'claudeMd', text: '…' },
      { name: 'currentDate', text: '2026-12-20' },
    ],
    instructionFiles: [
      { path: GLOBAL_PATH, kind: 'user', content: GLOBAL },
      { path: `${CWD}\\CLAUDE.md`, kind: 'project', content: PROJECT_CLAUDE },
      {
        path: `${CWD}\\AGENTS.md`,
        kind: 'project',
        content: '## 決まり\n- 読み込んだときの決まり。\n',
        parent: `${CWD}\\CLAUDE.md`,
      },
    ],
  })
  // The person switched the model, and the turn ran on it.
  w.model = 'claude-sonnet-5-5'
  await $.classic.Stop({
    stop_hook_active: false,
    model: 'claude-sonnet-5-5',
    effort: { level: 'high' },
    permission_mode: 'plan',
  })
  // The project's AGENTS.md is edited after Claude Code loaded it.
  w.mtimes.set(`${CWD}\\AGENTS.md`, w.clock.now() + 1000)
  await $.turn.start({ text: '続けて', turnId: 't1' })
  await w.clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAll(ui)
  expect((await ui.find({ type: 'Text', text: /^モデル/ }))?.text).toBe('モデル: Sonnet 5.5・effort high')
  expect((await ui.find({ type: 'Text', text: /^権限モード/ }))?.text).toBe('権限モード: 計画モード（plan）')
  expect((await ui.find({ type: 'Text', text: /→/ }))?.text).toBe('CLAUDE.md → AGENTS.md')
  // What Claude Code loaded, not what the disk says now.
  expect((await ui.find({ type: 'Text', text: /読み込んだときの決まり/ }))?.text).toBe('読み込んだときの決まり。')
  expect(await ui.findAll({ type: 'Text', text: /一次情報/ })).toEqual([])
  expect((await ui.findAll({ type: 'Text', text: /変更あり/ })).length).toBe(1)
  expect((await ui.find({ type: 'Text', text: /読み込んだ内容$/ }))?.text).toMatch(/^\d\d:\d\d に Claude が読み込んだ内容$/)
  await ui.unmount()
})

test('rules taken in partway follow the rest, with when and why, each checked against its own load', async ($, on) => {
  const w = world(on)
  const t0 = w.clock.now()
  const nested = {
    file_path: NESTED_PATH,
    memory_type: 'Project',
    load_reason: 'nested_traversal',
    trigger_file_path: `${CWD}\\api\\handler.ts`,
  } as const
  await $.session.start(START)
  await w.clock.settle()
  await $.prompt.context({
    blocks: [
      { name: 'claudeMd', text: '…' },
      { name: 'currentDate', text: '2026-12-20' },
    ],
    instructionFiles: [{ path: GLOBAL_PATH, kind: 'user', content: GLOBAL }],
  })
  // A minute on, the main session reads a file in a sub-folder, and Claude Code takes in that folder's CLAUDE.md.
  await w.clock.advance(60_000)
  await $.classic.InstructionsLoaded(nested as never)
  await w.clock.settle()
  // A subagent's is its own, and a file taken in again shows once.
  await $.classic.InstructionsLoaded({ ...nested, file_path: `${CWD}\\web\\CLAUDE.md`, agent_id: 'a1' } as never)
  await $.classic.InstructionsLoaded(nested as never)
  await w.clock.settle()
  // Another minute on, the session moves to another folder: claudeMd alone, with the files there.
  await w.clock.advance(60_000)
  await $.prompt.context({
    blocks: [{ name: 'claudeMd', text: '…' }],
    instructionFiles: [
      { path: GLOBAL_PATH, kind: 'user', content: '- 移ったあとの全体の決まり。' },
      { path: OTHER_PATH, kind: 'project', content: '- 別のプロジェクトの決まり。' },
    ],
  })
  // The global file changed after the conversation loaded it, the sub-folder's after it was taken in,
  // the other folder's before the move took it in.
  w.mtimes.set(GLOBAL_PATH, t0 + 30_000)
  w.mtimes.set(NESTED_PATH, t0 + 90_000)
  w.mtimes.set(OTHER_PATH, t0 + 90_000)
  await $.turn.start({ text: '続けて', turnId: 't1' })
  await w.clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openAll(ui)
  const texts = await lines(ui)
  const changed = '読み込んだあとに変更あり（/compact か新しい会話で反映）'
  expect(texts.slice(texts.indexOf('今の決まり'))).toEqual([
    '今の決まり',
    '全体の決まり',
    '~\\.claude\\CLAUDE.md',
    changed,
    '■ 進め方',
    '　・テストを通してから終える。',
    '　　・広いファイル探索（Explore）',
    '■ 話し方',
    '　・返事は短く書く。',
    'このプロジェクトの決まり',
    'api\\CLAUDE.md',
    `途中で読み込み（${clockTime(t0 + 60_000)}、handler.ts を読んだとき）`,
    changed,
    '　・API の決まり。',
    'このプロジェクトの決まり',
    OTHER_PATH,
    `途中で読み込み（${clockTime(t0 + 120_000)}、作業フォルダを移ったとき）`,
    '　・別のプロジェクトの決まり。',
    `${clockTime(t0)} に Claude が読み込んだ内容`,
  ])
  await ui.unmount()
})

const STATUS = [
  '# デモ',
  '- 概要: 決まりを横に出す道具を作る。ほかの説明もある。',
  '- 仕様: README',
  '- 更新: 2026-12-20',
  '',
  '## できていること',
  '- パネルが開く。',
  '- テストが通る。',
  '',
  '## 残っていること',
  '- 見た目を確かめる。くわしく。',
  '',
  '## 決まっていないこと',
  '- 名前をどうするか。',
].join('\n')

test('the project STATUS.md shows on top: what it is, what is left, what is done by count', async ($, on) => {
  const w = world(on)
  w.status = STATUS
  on('tool.call', async () => ({ result: { ok: true }, text: 'ok' }) as never)
  expect(parseStatus('- 概要: a。\n- 更新: 2026-01-02\n\n## 残っていること\n- b。\n')).toEqual({
    summary: 'a。',
    updated: '2026-01-02',
    sections: [{ heading: '残っていること', items: [{ text: 'b。', depth: 0 }] }],
  })
  await $.session.start(START)
  await w.clock.settle()

  const project = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
    const texts = await lines(ui)
    await ui.unmount()

    return texts.slice(
      texts.findIndex(text => text.startsWith('このプロジェクト')),
      texts.indexOf('今の動き（このセッション）'),
    )
  }
  const fresh = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await fresh.find({ type: 'Text', text: /^このプロジェクト/ }))?.props.color).toBe(undefined)
  await fresh.unmount()
  expect(await project()).toEqual([
    'このプロジェクト（2026-12-20 更新）',
    '決まりを横に出す道具を作る。',
    '■ できていること 2件',
    '■ 残っていること',
    '　・見た目を確かめる。',
    '■ 決まっていないこと',
    '　・名前をどうするか。',
  ])

  // 「開く」 shows what is done; 「全文」 every line in full.
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'open:status:できていること' })
  await ui.press({ key: 'full' })
  await ui.unmount()
  expect(await project()).toEqual([
    'このプロジェクト（2026-12-20 更新）',
    '決まりを横に出す道具を作る。ほかの説明もある。',
    '■ できていること',
    '　・パネルが開く。',
    '　・テストが通る。',
    '■ 残っていること',
    '　・見た目を確かめる。くわしく。',
    '■ 決まっていないこと',
    '　・名前をどうするか。',
  ])

  // Claude rewrites STATUS.md: the pane reads it again.
  w.status = STATUS.replace('2026-12-20', '2026-12-21')
  await $.tool.call({ tool: 'Edit', file_path: 'C:\\work\\demo\\STATUS.md' } as never)
  await w.clock.settle()
  expect((await project())[0]).toBe('このプロジェクト（2026-12-21 更新）')

  // A project with no STATUS.md says so.
  w.status = undefined
  await $.turn.start({ text: '続けて', turnId: 't1' })
  await w.clock.settle()
  expect(await project()).toEqual(['このプロジェクト', 'STATUS.md がない'])
})

test('what needs a look comes first, with the uncommitted work, how much was handed over, and sections folded as left', async ($, on) => {
  const w = world(on, { open: { 'doc:~\\.claude\\CLAUDE.md': true } })
  w.status = STATUS.replace('2026-12-20', '2026-12-01')
  w.changes = 3
  w.unpublished = 2
  await $.session.start(START)
  await w.clock.settle()
  await $.prompt.context({
    blocks: [
      { name: 'claudeMd', text: '…' },
      { name: 'currentDate', text: '2026-12-20' },
    ],
    instructionFiles: [
      { path: GLOBAL_PATH, kind: 'user', content: GLOBAL },
      { path: `${CWD}\\CLAUDE.md`, kind: 'project', content: PROJECT_CLAUDE },
      { path: `${CWD}\\AGENTS.md`, kind: 'project', content: PROJECT_AGENTS, parent: `${CWD}\\CLAUDE.md` },
    ],
  })
  // The main session edits twice, a subagent once; a read is no edit.
  await $.classic.PostToolUse({ tool_name: 'Edit', tool_input: {}, tool_response: {} } as never)
  await $.classic.PostToolUse({ tool_name: 'Write', tool_input: {}, tool_response: {} } as never)
  await $.classic.PostToolUse({ tool_name: 'Edit', tool_input: {}, tool_response: {}, agent_id: 'a1' } as never)
  await $.classic.PostToolUse({ tool_name: 'Read', tool_input: {}, tool_response: {} } as never)
  w.mtimes.set(GLOBAL_PATH, w.clock.now() + 1000)
  await $.turn.start({ text: '続けて', turnId: 't1' })
  await w.clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const texts = await lines(ui)
  expect(texts.slice(0, 5)).toEqual([
    '気になる点',
    '・決まりのファイルが読み込んだあとに変わった（1 件）。/compact か新しい会話で反映',
    '・既定でないブランチ（fix/x）で作業している',
    `・STATUS.md の更新が ${daysSince('2026-12-01', w.clock.now()) ?? ''} 日前（2026-12-01）`,
    'このプロジェクト（2026-12-01 更新）',
  ])
  // The stale date shows in yellow on the project's own line too.
  expect((await ui.find({ type: 'Text', text: /^このプロジェクト/ }))?.props.color).toBe('yellow')
  expect(texts).toContain('未コミット: 3 ファイル・push していないコミット 2 件')
  expect(texts).toContain('編集: メイン 2・サブエージェント 1')
  // The global rules stay open as an earlier session left them; the project's show their headings only.
  expect(texts).toContain('　・テストを通してから終える。')
  expect(texts).toContain('決まり 1')
  expect(texts).not.toContain('　・事実は一次情報で確かめる。')
  await ui.press({ key: 'open:doc:CLAUDE.md → AGENTS.md' })
  expect(await lines(ui)).toContain('　・事実は一次情報で確かめる。')
  await ui.unmount()

  // A new conversation counts its edits afresh.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await w.clock.settle()
  const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await after.find({ type: 'Text', text: /^編集/ }))?.text).toBe('編集: まだない')
  await after.unmount()
})

test('subagents and commits are counted, and start over with the conversation', async ($, on) => {
  const w = world(on)
  let n = 0
  on('agent.spawn', async () => ({ model: 'claude-opus-5-5', agentId: `a${++n}` }) as never)
  on('tool.call', async (_$, e) => {
    const call = e as unknown as { fail?: boolean }

    return (call.fail ? { result: 'failed', text: 'error', isError: true } : { result: { ok: true }, text: 'ok' }) as never
  })
  await $.session.start(START)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'u1', description: 'テストを直す', subagentType: 'worker' } as never)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'u2', description: '探す', subagentType: 'Explore' } as never)
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'u3', description: '型を直す', subagentType: 'worker' } as never)
  await $.turn.complete(done('s2', 'a2'))
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "x"' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git commit --dry-run' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "y"', fail: true } as never)
  await w.clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^サブエージェント/ }))?.text).toBe(
    'サブエージェント: worker 2（実行中 2）・Explore 1',
  )
  expect((await ui.find({ type: 'Text', text: /型を直す/ }))?.text).toBe('worker（実行中）: 型を直す')
  expect((await ui.find({ type: 'Text', text: /探す$/ }))?.text).toBe('Explore: 探す')
  expect((await ui.find({ type: 'Text', text: /^権限モード/ }))?.text).toBe('権限モード: 通常（default）')
  expect((await ui.find({ type: 'Text', text: /^コミット/ }))?.text).toBe('コミット: 1 件')
  await ui.unmount()

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await w.clock.settle()
  const after = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await after.find({ type: 'Text', text: /^サブエージェント/ }))?.text).toBe('サブエージェント: まだ使っていない')
  expect((await after.find({ type: 'Text', text: /^コミット/ }))?.text).toBe('コミット: 0 件')
  expect((await after.find({ type: 'Text', text: /読んだ内容$/ }))?.text).toMatch(/にファイルから読んだ内容$/)
  await after.unmount()
})
