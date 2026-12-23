// Compiles the macOS helper binaries into bin/mac. Runs before `npm start` and `npm run build:mac`;
// does nothing on other platforms or when the binaries are already up to date.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

if (process.platform !== 'darwin') process.exit(0);

const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'bin', 'mac');
const targets = [
  { src: 'glance-helper.swift', out: 'glance-helper', cmd: 'swiftc', args: ['-O'] },
  {
    src: 'capture-exclusion.c',
    out: 'capture-exclusion.node',
    cmd: 'clang',
    args: ['-O2', '-Wall', '-bundle', '-undefined', 'dynamic_lookup', '-framework', 'CoreGraphics', '-framework', 'CoreFoundation'],
  },
];

fs.mkdirSync(outDir, { recursive: true });

for (const { src, out, cmd, args } of targets) {
  const srcPath = path.join(root, 'native', 'mac', src);
  const outPath = path.join(outDir, out);
  if (fs.existsSync(outPath) && fs.statSync(outPath).mtimeMs >= fs.statSync(srcPath).mtimeMs) continue;

  console.log(`[build-mac-native] ${src} -> bin/mac/${out}`);
  const result = spawnSync('xcrun', [cmd, ...args, srcPath, '-o', outPath], { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`[build-mac-native] Failed to compile ${src}. Install Apple's compiler with: xcode-select --install`);
    process.exit(1);
  }
}
