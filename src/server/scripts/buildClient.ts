import { copyFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import tailwind from 'bun-plugin-tailwind';
import { ASSET_SECURITY_HEADERS, HSTS_HEADER } from '../api';
import { SEED_ASSET_PATH } from '../../worker/index';

const outDir = 'dist/client';
const seedSourcePath = path.resolve(process.cwd(), 'src/server/data/seedHistorical.json');
const seedOutPath = path.join(outDir, SEED_ASSET_PATH);

const SECURITY_HEADERS = `/*
${Object.entries({
  ...ASSET_SECURITY_HEADERS,
  'Strict-Transport-Security': HSTS_HEADER,
})
  .map(([k, v]) => `  ${k}: ${v}`)
  .join('\n')}

/
  Cache-Control: no-store, max-age=0

/index.html
  Cache-Control: no-store, max-age=0

/chunk-*
  Cache-Control: public, max-age=31536000, immutable

/favicon-*
  Cache-Control: public, max-age=31536000, immutable

${SEED_ASSET_PATH}
  Cache-Control: public, max-age=86400
`;

async function buildClient(): Promise<void> {
  await rm(outDir, { recursive: true, force: true });

  const result = await Bun.build({
    entrypoints: ['index.html'],
    outdir: outDir,
    publicPath: '/',
    splitting: true,
    naming: { chunk: 'chunk-[hash].[ext]' },
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [tailwind],
  });

  if (!result.success) {
    for (const log of result.logs) {
      console.error(log);
    }
    process.exit(1);
  }

  await mkdir(path.dirname(seedOutPath), { recursive: true });
  await copyFile(seedSourcePath, seedOutPath);
  await Bun.write(path.join(outDir, '_headers'), SECURITY_HEADERS);
  const seedStat = Bun.file(seedOutPath);
  console.log(
    `${path.relative(process.cwd(), seedOutPath)} (${(seedStat.size / 1024).toFixed(1)} kB)`,
  );

  for (const output of result.outputs) {
    const rel = path.relative(process.cwd(), output.path);
    console.log(`${rel} (${(output.size / 1024).toFixed(1)} kB)`);
  }
}

await buildClient();
