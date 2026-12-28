import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Commands { setup: string; test: string; test_files: string; lint: string; format: string }

/** Suggests commands from what is in the repo. The human confirms them, so a blank beats a guess. */
export function detect(dir: string): Commands {
  const has = (f: string) => existsSync(join(dir, f));
  const read = (f: string) => (has(f) ? readFileSync(join(dir, f), 'utf8') : '');
  const none: Commands = { setup: '', test: '', test_files: '', lint: '', format: '' };

  if (has('package.json')) {
    const pkg = JSON.parse(read('package.json'));
    const sc: Record<string, string> = pkg.scripts ?? {};
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const pm = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
    const setup = !Object.keys(deps).length ? '' : pm === 'npm' ? (has('package-lock.json') ? 'npm ci' : 'npm install') : `${pm} install${pm === 'pnpm' || pm === 'bun' ? ' --frozen-lockfile' : ''}`;
    const x = pm === 'pnpm' ? 'pnpm exec' : pm === 'yarn' ? 'yarn' : pm === 'bun' ? 'bunx' : 'npx';
    const pick = (...names: string[]) => { const n = names.find((k) => sc[k]); return n ? `${pm} run ${n}` : ''; };
    const files = deps.vitest ? `${x} vitest run {files}` : deps.jest ? `${x} jest {files}` : /node\s.*--test/.test(sc.test ?? '') ? 'node --test {files}' : '';
    return { setup, test: sc.test && !/no test specified/.test(sc.test) ? `${pm} test` : '', test_files: files, lint: pick('lint', 'lint:check'), format: pick('format', 'fmt', 'lint:fix') };
  }
  if (has('pyproject.toml') || has('requirements.txt') || has('setup.py')) {
    const toml = read('pyproject.toml');
    const uv = has('uv.lock') || /\buv (sync|run)\b/.test(read('Makefile') + read('README.md')), poetry = has('poetry.lock');
    const pre = uv ? 'uv run ' : poetry ? 'poetry run ' : '';
    const text = toml + read('requirements.txt') + read('requirements-dev.txt');
    const ruff = /ruff/.test(text);
    return { setup: uv ? 'uv sync --all-extras' : poetry ? 'poetry install' : '', test: `${pre}pytest`, test_files: `${pre}pytest {files}`, lint: ruff ? `${pre}ruff check .` : '', format: ruff ? `${pre}ruff format .` : /black/.test(text) ? `${pre}black .` : '' };
  }
  if (has('go.mod')) return { ...none, test: 'go test ./...', lint: 'go vet ./...', format: 'gofmt -w .' };
  if (has('Cargo.toml')) return { ...none, test: 'cargo test', lint: 'cargo clippy --all-targets -- -D warnings', format: 'cargo fmt' };
  if (has('mix.exs')) return { setup: 'mix deps.get', test: 'mix test', test_files: 'mix test {files}', lint: '', format: 'mix format' };
  if (has('Gemfile') && has('spec')) return { ...none, setup: 'bundle install', test: 'bundle exec rspec', test_files: 'bundle exec rspec {files}' };
  return none;
}
