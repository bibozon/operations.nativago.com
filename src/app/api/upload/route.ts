import { NextRequest, NextResponse } from 'next/server';
import { getAuthUserFromRequest } from '@/lib/auth';
import { uploadPhoto } from '@/lib/photo';


export async function POST(req: NextRequest) {
  const authUser = getAuthUserFromRequest(req);
  if (!authUser) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const data = await req.formData();
  const file = data.get('file');

  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: 'No file' }, { status: 400 });
  }

  // Tipo por los primeros bytes (no por el content-type del navegador) y nombre aleatorio en Blob: src/lib/photo.ts.
  const up = await uploadPhoto(file);
  if (up.ok) return NextResponse.json({ url: up.url });
  const msg = { photo_type: 'Formato no soportado. Usa JPG, PNG, WEBP o AVIF.', photo_size: 'La imagen supera el máximo de 5MB.', photo_upload: 'No se pudo subir la imagen. Intenta de nuevo.' }[up.error];
  return NextResponse.json({ error: msg }, { status: up.error === 'photo_upload' ? 502 : 400 });
}
