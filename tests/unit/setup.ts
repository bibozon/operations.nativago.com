import { vi } from 'vitest';

// Las pruebas unitarias no tocan la base real ni envían correos: estas tres piezas se
// reemplazan por dobles en memoria (tests/unit/fakes). Todo lo demás es el código real.
vi.mock('@/lib/db', () => import('./fakes/db'));
vi.mock('@/lib/requireRole', () => import('./fakes/requireRole'));
vi.mock('@/services/notifications/outbox', () => import('./fakes/outbox'));
