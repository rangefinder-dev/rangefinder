import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './serve.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../dist');
const { port } = await serve(root, Number(process.env.PORT ?? 4500));
console.log(`Serving ${root} at http://127.0.0.1:${port}/`);
