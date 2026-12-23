// Builds Glance.app and installs it to /Applications.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

if (process.platform !== 'darwin') {
  console.error('build:mac only runs on a Mac.');
  process.exit(1);
}

const root = path.resolve(__dirname, '..');
// Staged outside the repo on purpose: iCloud-synced folders such as ~/Desktop stamp extended
// attributes onto the bundle, and codesign refuses to sign anything carrying them.
const stage = path.join(os.homedir(), 'Library', 'Caches', 'GlanceBuild');
const dest = '/Applications/Glance.app';

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) process.exit(result.status || 1);
}

function bundleId(app) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  return spawnSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist], { encoding: 'utf8' }).stdout.trim();
}

run(process.execPath, [path.join(__dirname, 'build-mac-native.js')]);
run(process.execPath, [
  path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
  '--mac',
  'dir',
  `-c.directories.output=${stage}`,
]);

const outDir = fs.readdirSync(stage).find((name) => /^mac/.test(name) && fs.existsSync(path.join(stage, name, 'Glance.app')));
const built = path.join(stage, outDir, 'Glance.app');

// With a broken signature macOS shows permissions as granted but silently ignores them
run('codesign', ['--verify', '--deep', '--strict', built]);

if (fs.existsSync(dest)) {
  if (bundleId(dest) !== bundleId(built)) {
    console.error(`${dest} is a different app, so it was left alone. The build is at ${built}`);
    process.exit(1);
  }
  spawnSync('pkill', ['-f', `${dest}/Contents/MacOS/Glance`]);
  fs.rmSync(dest, { recursive: true, force: true });
}
run('ditto', [built, dest]);
console.log(`\nInstalled ${dest}`);
