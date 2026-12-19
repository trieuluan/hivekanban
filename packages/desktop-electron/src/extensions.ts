import { createHash, createPublicKey, verify } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExtensionStatus } from '../../ui/src/lib/desktopExtensions';

// Trust the reviewed first local release. Later releases need a detached
// signature from the operator-configured publisher, never a key in the package.
const initialDigest =
  'a77f57d4904b3d9b23f023a4cde4798eebb15609a92ab1cf719ecd3b67a61d88';
type Release = { digest: string; version: string };
type State = { active: Release; previous?: Release; enabled: boolean };

async function metadata(dir: string) {
  const manifest = JSON.parse(
    await fs.readFile(path.join(dir, 'hiveworld.json'), 'utf8')
  );
  if (
    manifest.api !== 1 ||
    typeof manifest.version !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(manifest.version)
  )
    throw Error('Incompatible HiveWorld');
  const index = await fs.readFile(path.join(dir, 'index.html'), 'utf8');
  const entry = index.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1];
  if (!entry) throw Error('No renderer');
  await fs.access(path.join(dir, entry));
  return manifest.version as string;
}

export async function releaseDigest(dir: string) {
  const hash = createHash('sha256');
  async function walk(base: string) {
    for (const name of (await fs.readdir(path.join(dir, base))).sort()) {
      if (name === '.DS_Store') continue;
      const relative = base + name;
      const file = path.join(dir, relative);
      const stat = await fs.lstat(file);
      if (stat.isDirectory()) await walk(relative + '/');
      else {
        if (!stat.isFile()) throw Error('Invalid release entry');
        if (relative === 'hiveworld.sig') continue;
        const data = await fs.readFile(file);
        hash.update(JSON.stringify([relative, data.length])).update(data);
      }
    }
  }
  await walk('');
  return hash.digest('hex');
}

function newer(candidate: string, installed: string) {
  const parts = installed.split('.').map(Number);
  for (const [i, n] of candidate.split('.').map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i];
  }
  return false;
}

export class ExtensionManager {
  private readonly stateFile: string;
  private busy = false;
  constructor(
    private readonly root: string,
    private readonly source: string,
    private readonly publicKey?: string
  ) {
    this.stateFile = path.join(root, 'state.json');
  }
  private folder(r: Release) {
    if (!/^[a-f0-9]{64}$/.test(r.digest)) throw Error('Invalid release');
    return path.join(this.root, r.digest);
  }
  private async read(): Promise<State | undefined> {
    try {
      const state: State = JSON.parse(
        await fs.readFile(this.stateFile, 'utf8')
      );
      this.folder(state.active);
      if (state.previous) this.folder(state.previous);
      return state;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw e;
    }
  }
  private async validate(dir: string): Promise<Release> {
    const digest = await releaseDigest(dir);
    if (digest !== initialDigest) {
      if (!this.publicKey) throw Error('Untrusted release');
      const key = createPublicKey(await fs.readFile(this.publicKey));
      const signature = await fs.readFile(path.join(dir, 'hiveworld.sig'));
      if (
        key.asymmetricKeyType !== 'ed25519' ||
        !verify(null, Buffer.from(digest), key, signature)
      )
        throw Error('Invalid signature');
    }
    return { version: await metadata(dir), digest };
  }
  async status(catalog = false): Promise<ExtensionStatus> {
    const state = await this.read();
    const info: ExtensionStatus = { enabled: false };
    if (state) {
      info.version = state.active.version;
      info.previous = state.previous?.version;
      try {
        const dir = this.folder(state.active);
        if ((await metadata(dir)) !== info.version) throw Error();
        if (
          catalog &&
          (await this.validate(dir)).digest !== state.active.digest
        )
          throw Error();
        info.enabled = state.enabled === true;
      } catch {
        info.broken = true;
      }
    }
    if (catalog) {
      const version = await metadata(this.source).catch(() => undefined);
      if (
        version &&
        (!info.version || info.broken || newer(version, info.version))
      )
        info.available = version;
      else if (version) info.available = info.version;
    }
    return info;
  }
  async launchPath() {
    return this.lock(async () => {
      const state = await this.read();
      if (state?.enabled !== true) throw Error('HiveWorld disabled');
      const dir = this.folder(state.active);
      if ((await this.validate(dir)).digest !== state.active.digest)
        throw Error('Unexpected release');
      return dir;
    });
  }
  private async lock<T>(run: () => Promise<T>) {
    if (this.busy) throw Error('Extension busy');
    this.busy = true;
    try {
      return await run();
    } finally {
      this.busy = false;
    }
  }
  private async save(state: State) {
    const file = this.stateFile + '.tmp';
    await fs.writeFile(file, JSON.stringify(state));
    await fs.rename(file, this.stateFile);
  }
  async change(action: unknown, source = this.source) {
    return this.lock(async () => {
      const old = await this.read();
      if (action === 'uninstall') {
        await fs.rm(this.root, { recursive: true, force: true });
      } else if (action === 'install') {
        // Validate the selected directory before copying anything, and the staged bytes before publishing.
        await metadata(source);
        await this.validate(source);
        await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
        const stage = await fs.mkdtemp(path.join(this.root, 'stage-'));
        try {
          await fs.cp(source, stage, {
            recursive: true,
            filter: (file) => path.basename(file) !== '.DS_Store',
          });
          const active = await this.validate(stage);
          const target = this.folder(active);
          const same = old?.active.digest === active.digest;
          if (
            same &&
            !(await this.status()).broken &&
            (await releaseDigest(target).catch(() => null)) === active.digest
          ) {
            return this.status(true);
          }
          if (old && !same && !newer(active.version, old.active.version))
            throw Error('Expected a newer version');
          if (!same && old?.previous?.digest === active.digest)
            throw Error('Use rollback');
          await fs.rm(target, { recursive: true, force: true });
          await fs.rename(stage, target);
          await this.save({
            active,
            enabled: old?.enabled ?? true,
            previous: same ? old?.previous : old?.active,
          });
          if (!same && old?.previous)
            await fs.rm(this.folder(old.previous), {
              recursive: true,
              force: true,
            });
        } finally {
          await fs.rm(stage, { recursive: true, force: true });
        }
      } else if (old && action === 'rollback' && old.previous) {
        if (
          (await this.validate(this.folder(old.previous))).digest !==
          old.previous.digest
        )
          throw Error('Invalid rollback');
        await this.save({ ...old, active: old.previous, previous: old.active });
      } else if (old && (action === 'enable' || action === 'disable')) {
        if (
          action === 'enable' &&
          (await this.validate(this.folder(old.active))).digest !==
            old.active.digest
        )
          throw Error('Invalid install');
        await this.save({ ...old, enabled: action === 'enable' });
      } else throw Error('Invalid extension action');
      return this.status(true);
    });
  }
}
