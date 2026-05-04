const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const imageDir = path.join(root, 'media', 'images');
const audioDir = path.join(root, 'media', 'audio');

fs.mkdirSync(imageDir, { recursive: true });
fs.mkdirSync(audioDir, { recursive: true });

const svgFiles = {
  'country_001_top.svg': ['#153b67', 'Country clue A'],
  'country_001_bl.svg': ['#1e6b57', 'Country clue B'],
  'country_001_br.svg': ['#7a4d1d', 'Country clue C'],
  'puzzle_001.svg': ['#321d6b', 'Puzzle placeholder'],
  'movie_001.svg': ['#63223a', 'Movie image']
};

for (const [name, [bg, label]] of Object.entries(svgFiles)) {
  const file = path.join(imageDir, name);
  if (fs.existsSync(file)) continue;
  fs.writeFileSync(file, `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="640" viewBox="0 0 960 640">
  <rect width="960" height="640" fill="${bg}"/>
  <rect x="40" y="40" width="880" height="560" rx="24" fill="rgba(255,255,255,0.08)" stroke="#ffd166" stroke-width="8"/>
  <text x="480" y="320" text-anchor="middle" dominant-baseline="middle" font-family="Arial, sans-serif" font-size="54" font-weight="700" fill="#ffffff">${label}</text>
</svg>`);
}

function writeWav(name, frequency) {
  const sampleRate = 44100;
  const seconds = 4;
  const samples = sampleRate * seconds;
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < samples; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.min(1, i / 2205, (samples - i) / 2205);
    const value = Math.sin(2 * Math.PI * frequency * t) * 0.35 * envelope;
    buffer.writeInt16LE(Math.max(-1, Math.min(1, value)) * 32767, 44 + i * 2);
  }

  const file = path.join(audioDir, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buffer);
}

writeWav('song_001.wav', 440);
writeWav('movie_001.wav', 220);
