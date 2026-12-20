// Sesión simulada: cada prueba fija el usuario con setAuth().
export let currentAuth: any = null;
export function setAuth(a: any) { currentAuth = a; }
export async function requireAuth() { return currentAuth; }
export function isStaffOrAbove(role: string) { return role === 'SUPERADMIN' || role === 'SUPPORT'; }
