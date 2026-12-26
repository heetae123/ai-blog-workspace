import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

/**
 * Per-run accounts (admin + users). No public sign-up exists, so accounts are made with
 * `manage.py create_admin` (password on stdin, never an argument; `--role USER` for the non-admin ones).
 * Passwords are random and live only in env.
 */
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const DOCKER =
  process.env.DOCKER_BIN ||
  (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe') : 'docker')
/** The stack that E2E_BASE_URL belongs to; another name for a second TEST stack next to the usual one. */
const PROJECT = process.env.E2E_COMPOSE_PROJECT || 'aibw-test'

export function compose(args: string[], input?: string): string {
  return execFileSync(
    DOCKER,
    ['compose', '-p', PROJECT, '--env-file', '.env.test', '-f', 'compose.yaml', '-f', 'compose.test.yaml', ...args],
    { cwd: REPO_ROOT, input, encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] },
  )
}

function randomPassword(): string {
  return `Pw-${randomBytes(12).toString('base64url')}-9x`
}

function createAccount(email: string, password: string, role: 'ADMIN' | 'USER'): void {
  compose(
    ['exec', '-T', 'backend', 'python', 'manage.py', 'create_admin', '--email', email, '--role', role, '--allow-additional'],
    `${password}\n`,
  )
}

export default async function globalSetup(): Promise<void> {
  const run = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`
  // One account set per project (desktop/mobile) so stateful specs (connections, faults, deactivation) never collide.
  const keys = ['ADMIN']
  for (const b of ['USER', 'OTHER', 'VICTIM', 'J', 'F']) for (const p of ['DESKTOP', 'MOBILE']) keys.push(`${b}_${p}`)
  const accounts: Record<string, { email: string; password: string }> = {}
  for (const k of keys) {
    accounts[k] = { email: `e2e-${k.toLowerCase().replace('_', '-')}-${run}@example.invalid`, password: randomPassword() }
  }
  for (const [key, a] of Object.entries(accounts)) createAccount(a.email, a.password, key === 'ADMIN' ? 'ADMIN' : 'USER')

  for (const [k, a] of Object.entries(accounts)) {
    process.env[`E2E_${k}_EMAIL`] = a.email
    process.env[`E2E_${k}_PASSWORD`] = a.password
  }
  process.env.E2E_RUN_ID = run
}

/**
 * Fixture only: the fake GitHub has no "create repository" UI/API (the app never creates repositories).
 * `fake_github_seed` (APP_ENV=TEST + fake externals only) writes ONLY into the fake external's file store (no DB).
 */
export function seedFakeRepo(userId: string, owner: string, repo: string): void {
  compose(['exec', '-T', 'backend', 'python', 'manage.py', 'fake_github_seed', '--user', userId, '--owner', owner, '--repo', repo, '--branch', 'main'])
}

export function faultCmd(kind: 'drive' | 'github', args: string[]): string {
  return compose(['exec', '-T', 'backend', 'python', 'manage.py', `fake_${kind}_fault`, ...args])
}
