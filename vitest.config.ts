import { fileURLToPath } from 'node:url';

// Pruebas unitarias del CMS: `npm test` (descarga vitest con npx; no es dependencia
// del build de Vercel, así el lockfile no cambia). Sin base de datos ni correo: ver
// tests/unit/setup.ts. Las e2e/BDD siguen en Playwright (`npm run test:bdd`).
export default {
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: { include: ['tests/unit/**/*.test.ts'], setupFiles: ['tests/unit/setup.ts'], environment: 'node' },
};
