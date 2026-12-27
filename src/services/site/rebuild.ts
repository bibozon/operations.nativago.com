// El sitio público es estático: lo publicado aparece cuando se reconstruye. Este aviso pide esa reconstrucción a
// Vercel (deploy hook) cuando cambia lo que el visitante ve. La dirección del hook es un secreto: solo vive en la
// variable SITE_DEPLOY_HOOK_URL y nunca se registra. Sin la variable no hace nada; si falla, no rompe la acción.
const HOOK = /^https:\/\/api\.vercel\.com\/v1\/integrations\/deploy\/[\w-]+\/[\w-]+$/;

export async function requestSiteRebuild(why: string, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const url = (env.SITE_DEPLOY_HOOK_URL ?? '').trim();
  if (!url) return false;
  if (!HOOK.test(url)) {
    console.error('[site-rebuild] SITE_DEPLOY_HOOK_URL no es un deploy hook de Vercel');
    return false;
  }
  try {
    const res = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(4_000) });
    if (!res.ok) throw new Error(`Vercel respondió ${res.status}`);
    console.log(`[site-rebuild] pedida: ${why}`);
    return true;
  } catch (error) {
    console.error(`[site-rebuild] falló (${why}):`, error instanceof Error ? error.name : 'error');
    return false;
  }
}
