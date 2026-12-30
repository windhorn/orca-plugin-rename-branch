// Runs the worker against Orca's stand-in host and a real Git repository, with fake `orca`, `gh`
// and `claude` commands on PATH.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import type { MockHost, TestWorker } from 'orca/testing'
import * as main from './worker'

const ISSUE = {
  provider: 'github',
  type: 'issue',
  number: 123,
  title: 'ログインすると 500 エラーになる',
  url: 'https://github.com/acme/app/issues/123'
}
const FIX = { type: 'fix', slug: 'login-error' }

let dir: string
let host: MockHost
let worker: TestWorker

const git = (...args: string[]) =>
  execFileSync('git', ['-C', join(dir, 'app'), ...args], { encoding: 'utf8' }).trim()

const script = (name: string, lines: string[]) =>
  writeFileSync(join(dir, name), ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o755 })

/** Makes `claude` answer, after someone has run Git with `meanwhile` in the issue's workspace. */
const sonnet = (answer: object, meanwhile?: string) => {
  writeFileSync(join(dir, 'answer.json'), JSON.stringify(answer))
  script('claude', [
    `printf '%s\\n' "$@" > '${dir}/claude.args'`,
    `cat > '${dir}/claude.stdin'`,
    ...(meanwhile ? [`git -C '${dir}/me-issue-123' ${meanwhile}`] : []),
    `cat '${dir}/answer.json'`
  ])
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rename-branch-')))
  Object.assign(process.env, {
    PATH: `${dir}:/usr/bin:/bin`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1'
  })
  execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'app')])
  git('-c', 'user.name=me', '-c', 'user.email=me@example.com', 'commit', '-qm', 'x', '--allow-empty')

  script('orca', [
    'case "$*" in',
    `  "worktree show --worktree id:app::"*" --json") cat "\${4#id:app::}.json";;`,
    '  *) echo "unexpected call: orca $*" >&2; exit 1;;',
    'esac'
  ])
  writeFileSync(join(dir, 'issue.json'), JSON.stringify({ title: ISSUE.title, body: '', labels: [] }))
  script('gh', [`echo "$*" > '${dir}/gh.args'`, `cat '${dir}/issue.json'`])
  sonnet(FIX)

  host = mockHost({ results: { 'notifications.show': { delivered: true } } })
  worker = await mountWorker(main, { host })
})

afterEach(async () => {
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
  assert.deepEqual(worker.refusals, [])
})

type Request = { projectId?: string; name?: string; branch?: string }

/** What Orca says before it creates a workspace. */
const request = ({ projectId = 'app', name = 'issue-123', branch }: Request = {}) =>
  worker.hooks.fire('workspace.create.before', {
    kind: 'worktree',
    projectId,
    name,
    ...(branch && { branch })
  })

/** Adds the workspace's worktree, reports it, and resolves with its branch once the worker is done. */
const report = async (branch = 'me/issue-123', workspace: object = {}) => {
  const path = join(dir, branch.replaceAll('/', '-'))
  git('worktree', 'add', '-q', '-b', branch, path)
  const worktree = {
    repoId: 'app',
    hostId: 'local',
    displayName: ISSUE.title,
    linkedWorkItem: ISSUE,
    ...workspace
  }
  writeFileSync(`${path}.json`, JSON.stringify({ ok: true, result: { worktree } }))
  await worker.emit('workspace.created', {
    workspaceId: `app::${path}`,
    kind: 'worktree',
    path,
    branch
  })
  return git('-C', path, 'branch', '--show-current')
}

const branches = () => git('branch', '--format=%(refname:short)').split('\n')
const read = (name: string) => readFileSync(join(dir, name), 'utf8')
const notified = () => host.callsOf('notifications.show') as { title: string; body: string }[]
/** Nobody read the issue, nothing was renamed, and nobody was bothered about it. */
const assertLeftAlone = (branch: string) => {
  assert.ok(branches().includes(branch))
  assert.ok(!existsSync(join(dir, 'claude.args')))
  assert.deepEqual(notified(), [])
}

test('names the branch after the linked issue', async () => {
  await request()
  assert.equal(await report(), 'fix/123-login-error')
  assert.deepEqual(branches(), ['fix/123-login-error', 'main'])
  assert.deepEqual(notified(), [])
})

test('takes the prefix from what the issue is about', async () => {
  sonnet({ type: 'chore', slug: 'initial-setup' })
  await request()
  assert.equal(await report(), 'chore/123-initial-setup')
})

test('gives Sonnet the title, body and labels of the issue, and no tools', async () => {
  const issue = { title: ISSUE.title, body: '`+` を含むアドレスで起きる', labels: [{ name: 'bug' }] }
  writeFileSync(join(dir, 'issue.json'), JSON.stringify(issue))
  await request()
  await report()
  assert.equal(read('gh.args').trim(), `issue view ${ISSUE.url} --json title,body,labels`)
  assert.deepEqual(JSON.parse(read('claude.stdin')), issue)
  assert.match(read('claude.args'), /^--model\nsonnet$/m)
  assert.match(read('claude.args'), /^--tools\n$/m)
})

test('does not change what Orca is about to create', async () => {
  assert.deepEqual(await request({ branch: 'mine' }), {
    kind: 'continue',
    event: { kind: 'worktree', projectId: 'app', name: 'issue-123', branch: 'mine' }
  })
})

test('keeps a branch the person chose, even one that looks like a name from Orca', async () => {
  await request({ branch: 'feature/issue-123' })
  assert.equal(await report('feature/issue-123'), 'feature/issue-123')
  assertLeftAlone('feature/issue-123')
})

test('tells it from the one Orca names for a workspace created at the same time', async () => {
  await request({ branch: 'feature/issue-123' })
  await request()
  assert.equal(await report('feature/issue-123'), 'feature/issue-123')
  assertLeftAlone('feature/issue-123')
  assert.equal(await report('me/issue-123'), 'fix/123-login-error')
})

test('keeps the branch of a workspace the person named', async () => {
  await request()
  // Orca labels a workspace with the name that was typed, and otherwise after the issue.
  assert.equal(await report('me/issue-123', { displayName: 'issue-123' }), 'me/issue-123')
  assertLeftAlone('me/issue-123')
})

test('keeps the branch of a workspace the person named when Orca numbered it', async () => {
  await request({ name: 'login' })
  assert.equal(await report('me/login-2', { displayName: 'login' }), 'me/login-2')
  // Orca can also ask again, for the numbered name.
  await request({ name: 'login-3' })
  assert.equal(await report('me/login-3', { displayName: 'login' }), 'me/login-3')
  assertLeftAlone('me/login-3')
})

test('renames when Orca took the name as it is from the issue title', async () => {
  sonnet({ type: 'docs', slug: 'correct-spelling' })
  await request({ name: 'typo' })
  const workspace = { displayName: 'typo', linkedWorkItem: { ...ISSUE, title: 'typo' } }
  assert.equal(await report('me/typo', workspace), 'docs/123-correct-spelling')
})

test('renames a workspace whose name was taken, so that Orca numbered it', async () => {
  await request()
  await report()
  sonnet({ type: 'fix', slug: 'second-try' })
  await request()
  assert.equal(await report('me/issue-123-2'), 'fix/123-second-try')
})

test('renames when Orca had to change the name for Git', async () => {
  await request({ name: 'remove-yarn.lock' })
  assert.equal(await report('me/remove-yarn-lock'), 'fix/123-login-error')
})

test('keeps the branch of a workspace without a linked GitHub issue', async () => {
  const items = [null, { ...ISSUE, type: 'pr' }, { ...ISSUE, provider: 'linear' }]
  for (const [i, linkedWorkItem] of items.entries()) {
    await request({ name: `work-${i}` })
    assert.equal(await report(`me/work-${i}`, { linkedWorkItem }), `me/work-${i}`)
    assertLeftAlone(`me/work-${i}`)
  }
})

test('keeps the branch of a workspace that was restored rather than created', async () => {
  // Orca reports it like a new one, but only announces the ones it creates. This announcement is
  // for a workspace of the same name in another project.
  await request({ projectId: 'other' })
  assert.equal(await report(), 'me/issue-123')
  assertLeftAlone('me/issue-123')
})

test('does not take a restored workspace for one created earlier under the same name', async () => {
  await request()
  await report()
  assert.equal(await report('me/issue-123-2'), 'me/issue-123-2')
})

test('keeps the branch of a workspace on another machine', async () => {
  await request()
  assert.equal(await report('me/issue-123', { hostId: 'ssh:box' }), 'me/issue-123')
  assertLeftAlone('me/issue-123')
})

test('keeps the branch that the repositories of one workspace share', async () => {
  await request()
  const taskFolderMembers = [{ memberId: 'api', branch: 'me/issue-123' }]
  assert.equal(await report('me/issue-123', { taskFolderMembers }), 'me/issue-123')
  assertLeftAlone('me/issue-123')
})

test('keeps a branch renamed while Sonnet was reading', async () => {
  sonnet(FIX, 'branch -m mine')
  await request()
  assert.equal(await report(), 'mine')
  assert.deepEqual(branches(), ['main', 'mine'])
  assert.deepEqual(notified(), [])
})

test('keeps a branch left for another while Sonnet was reading', async () => {
  sonnet(FIX, 'checkout -q -b mine')
  await request()
  assert.equal(await report(), 'mine')
  assert.deepEqual(branches(), ['main', 'me/issue-123', 'mine'])
  assert.deepEqual(notified(), [])
})

test('keeps a branch pushed while Sonnet was reading', async () => {
  sonnet(FIX, 'update-ref refs/remotes/origin/me/issue-123 HEAD')
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.deepEqual(notified(), [])
})

test('numbers a name that is taken here or on a remote', async () => {
  git('branch', 'fix/123-login-error')
  git('update-ref', 'refs/remotes/origin/fix/123-login-error-2', 'HEAD')
  await request()
  assert.equal(await report(), 'fix/123-login-error-3')
})

test('gives workspaces of one issue created together different names', async () => {
  await Promise.all([request(), request()])
  const names = await Promise.all([report(), report('me/issue-123-2')])
  assert.deepEqual(names.sort(), ['fix/123-login-error', 'fix/123-login-error-2'])
  assert.deepEqual(notified(), [])
})

test('makes a valid, short branch name of any subject', async () => {
  sonnet({ type: 'fix', slug: ' Login: 500 Error / ログイン..lock ' })
  await request()
  assert.equal(await report(), 'fix/123-login-500-error-lock')

  sonnet({ type: 'fix', slug: 'a-'.repeat(100) })
  await request()
  assert.match(await report('me/issue-123-2'), /^fix\/123-[a-z-]{19,49}[a-z]$/)
})

test('keeps the branch and says why when Sonnet gives no usable name', async () => {
  const answers = [{ type: 'hotfix', slug: 'login' }, { type: 'fix', slug: '修正' }, { type: 'fix' }]
  for (const [i, answer] of answers.entries()) {
    sonnet(answer)
    await request({ name: `work-${i}` })
    assert.equal(await report(`me/work-${i}`), `me/work-${i}`)
    assert.equal(notified().length, i + 1)
  }
})

test('shows what Sonnet said when it was not a name', async () => {
  script('claude', ['echo "I cannot help with that."'])
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.equal(notified().length, 1)
  assert.match(notified()[0].body, /I cannot help with that\./)
})

test('keeps the branch and says why when Claude fails', async () => {
  script('claude', ['echo "Not logged in · Please run /login"', 'exit 1'])
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.equal(notified().length, 1)
  const [{ title, body }] = notified()
  assert.equal(title, 'ブランチ名を変更できませんでした')
  assert.match(body, /me\/issue-123/)
  assert.match(body, /Not logged in/)
})

test('keeps the branch and says why when the issue cannot be read', async () => {
  script('gh', ['echo "GraphQL: Could not resolve to an issue" >&2', 'exit 1'])
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.equal(notified().length, 1)
  assert.equal(notified()[0].body, 'me/issue-123: GraphQL: Could not resolve to an issue')
  assert.ok(!existsSync(join(dir, 'claude.args')))
})

test('keeps the branch and says why when Git refuses the name, then goes on', async () => {
  // Git stores branches as files, so none can be named `fix/...` beside this one.
  git('branch', 'fix')
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.equal(notified().length, 1)
  assert.match(notified()[0].body, /refs\/heads\/fix/)

  sonnet({ type: 'docs', slug: 'login-help' })
  await request()
  assert.equal(await report('me/issue-123-2'), 'docs/123-login-help')
})

test('survives Claude giving up at length before it has read a long issue', async () => {
  writeFileSync(join(dir, 'issue.json'), JSON.stringify({ title: 'x', body: '長'.repeat(60_000) }))
  script('claude', ['printf "gave up%2000s" .', 'exit 1'])
  await request()
  assert.equal(await report(), 'me/issue-123')
  assert.equal(notified().length, 1)
})
