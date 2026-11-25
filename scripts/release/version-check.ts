// Fails when package.json, tauri.conf.json and Cargo.toml version numbers drift apart.
// Run in CI (pr.yml) and before tagging a release.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tauriConf = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const cargo = readFileSync(join(root, 'src-tauri/Cargo.toml'), 'utf8');

const cargoVersion = cargo.match(/^version = "(.+)"$/m)?.[1];
const versions = {
  'package.json': packageJson.version,
  'src-tauri/tauri.conf.json': tauriConf.version,
  'src-tauri/Cargo.toml': cargoVersion,
};

const values = Object.values(versions);
if (new Set(values).size > 1) {
  console.error('Version mismatch — bump all three files together:');
  for (const [file, version] of Object.entries(versions)) console.error(`  ${file}: ${version}`);
  process.exit(1);
}
console.log(`versions match: ${values[0]}`);
