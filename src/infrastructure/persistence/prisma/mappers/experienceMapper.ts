import type { ExperienceCardDTO } from '@/domain/entities/Experience';

// Forma exacta del `select` de Prisma para armar un ExperienceCardDTO.
// Vive en infrastructure porque es un detalle de cómo Prisma devuelve los
// datos (capa anticorrupción entre el schema y el dominio).
export type PrismaExperienceForCard = {
  id: string;
  title: string;
  description: string;
  images: string[];
  price: number;
  durationMinutes: number;
  capacity: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  createdAt: Date;
  precheckRequired: boolean;
  requirements: string | null;
  city: { id: string; name: string; country: string };
  category: { id: string; name: string; slug: string; depositRate: number };
  operator: { id: string; name: string };
};

export function mapExperienceToCard(experience: PrismaExperienceForCard): ExperienceCardDTO {
  const { images, operator, precheckRequired, requirements, ...rest } = experience;
  // El teléfono del operador NO se publica (P31, LGPD): lo recibe quien ya reservó. La clave se conserva en null
  // para no romper a los clientes que la leen (Marketplace).
  return { ...rest, precheck: precheckRequired ? { requirements } : null, operator: { ...operator, phone: null }, image: images[0] ?? null };
}

export function mapExperiencesToCards(experiences: PrismaExperienceForCard[]): ExperienceCardDTO[] {
  return experiences.map(mapExperienceToCard);
}
