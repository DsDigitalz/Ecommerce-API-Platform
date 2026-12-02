import fs from 'node:fs';
import path from 'node:path';
import { buildOpenApiDocument } from '../config/swagger';

const outPath = path.resolve(process.cwd(), 'docs/openapi.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(buildOpenApiDocument(), null, 2));
console.log(`Exported OpenAPI specification to ${outPath}`);
