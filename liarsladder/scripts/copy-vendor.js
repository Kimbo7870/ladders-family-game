const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const vendorDir = path.join(root, 'public', 'vendor');
const target = path.join(vendorDir, 'heic2any.min.js');

fs.mkdirSync(vendorDir, { recursive: true });

const candidates = [
  path.join(root, 'node_modules', 'heic2any', 'dist', 'heic2any.min.js'),
  path.join(root, 'node_modules', 'heic2any', 'dist', 'heic2any.js'),
  path.join(root, 'node_modules', 'heic2any', 'heic2any.min.js'),
  path.join(root, 'node_modules', 'heic2any', 'heic2any.js')
];

for (const candidate of candidates) {
  if (fs.existsSync(candidate)) {
    fs.copyFileSync(candidate, target);
    console.log(`Copied heic2any browser bundle to ${path.relative(root, target)}`);
    process.exit(0);
  }
}

if (!fs.existsSync(target)) {
  fs.writeFileSync(target, `
(function () {
  window.heic2any = window.heic2any || function () {
    return Promise.reject(new Error('HEIC conversion library was not found during install.'));
  };
})();
`.trimStart());
}

console.warn('Could not find heic2any browser bundle; left fallback stub in public/vendor.');
