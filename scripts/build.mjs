import {readFile,mkdir,writeFile,cp} from 'node:fs/promises';
import {extname} from 'node:path';
import {STATIC_ASSETS} from './static-assets.mjs';

const types = {'.html':'text/html', '.css':'text/css', '.js':'application/javascript',
  '.webmanifest':'application/manifest+json', '.png':'image/png'};
const assets = {};
for (const path of STATIC_ASSETS) {
  const mime = types[extname(path)];
  if (!mime) throw new Error('Unknown asset type for ' + path);
  // The Worker embeds its asset table as JSON. Keep PNG bytes intact through serialization.
  const png = mime === 'image/png';
  assets[path] = {body:await readFile('public' + path, png ? 'base64' : 'utf8'),
    type:png ? mime : mime + '; charset=utf-8'};
}
await mkdir('dist/server',{recursive:true});
await writeFile('dist/server/index.js',`const ASSETS=${JSON.stringify(assets)};\n`+await readFile('src/worker.js','utf8'));
await cp('src/a100.js','dist/server/a100.js');
await cp('src/fun-jobs.js','dist/server/fun-jobs.js');
await cp('src/sbatch-rankings.js','dist/server/sbatch-rankings.js');
// Direct Cloudflare deployment uses the checked-in root wrangler.jsonc.
// Keep the same local preview surface through publication.
for(const path of Object.keys(assets))await cp('public'+path,'dist'+path);
console.log('Built Worker and dashboard assets.');
