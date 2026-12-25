// Subida de fotos de actividades a Vercel Blob, con reglas en UN solo lugar (panel viejo y ruta interna del panel nuevo).
// - El tipo se decide por los primeros bytes del archivo, no por el nombre ni por el content-type que manda el
//   navegador (un .html renombrado a .jpg no pasa).
// - El nombre en Blob es aleatorio: el nombre original del archivo (que puede traer datos personales o caracteres
//   raros) nunca llega a la URL pública.
// - Antes las páginas del panel viejo llamaban fetch('/api/upload') DESDE el servidor: una URL relativa no funciona
//   ahí (y tampoco llevaba la sesión), así que crear o editar con foto fallaba.
import { randomBytes } from 'node:crypto';
import { put } from '@vercel/blob';

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif';
export type PhotoError = 'photo_type' | 'photo_size' | 'photo_upload';
const EXT: Record<PhotoType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' };

export function sniffPhotoType(b: Uint8Array): PhotoType | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x);
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(4, 0x66, 0x74, 0x79, 0x70) && (at(8, 0x61, 0x76, 0x69, 0x66) || at(8, 0x61, 0x76, 0x69, 0x73))) return 'image/avif';
  return null;
}

type Uploader = (path: string, body: Blob, contentType: PhotoType) => Promise<string>;
const blobUploader: Uploader = async (path, body, contentType) => (await put(path, body, { access: 'public', contentType })).url;

export async function uploadPhoto(file: Blob, folder = 'experiences', upload: Uploader = blobUploader): Promise<{ ok: true; url: string } | { ok: false; error: PhotoError }> {
  if (file.size === 0 || file.size > MAX_PHOTO_BYTES) return { ok: false, error: 'photo_size' };
  const type = sniffPhotoType(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!type) return { ok: false, error: 'photo_type' };
  try {
    const url = await upload(`${folder}/${randomBytes(12).toString('base64url')}.${EXT[type]}`, file.slice(0, file.size, type), type);
    return { ok: true, url };
  } catch (error) {
    console.error('[photo] la subida a Blob falló', error instanceof Error ? error.message : error);
    return { ok: false, error: 'photo_upload' };
  }
}
