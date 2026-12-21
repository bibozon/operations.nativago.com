/** Solo el primer nombre (para saludar sin exponer el nombre completo en rutas públicas sin login). */
export const firstName = (full: string): string => full.trim().split(/\s+/)[0] ?? '';
