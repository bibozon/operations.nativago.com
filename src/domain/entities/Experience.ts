export type ExperienceCardDTO = {
  id: string;
  title: string;
  description: string;
  image: string | null;
  price: number;
  durationMinutes: number;
  capacity: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  createdAt: Date;
  /** Exige hablar con el operador antes de la salida (buceo y otras de riesgo). `requirements`: texto del operador o null. */
  precheck: { requirements: string | null } | null;
  city: { id: string; name: string; country: string };
  category: { id: string; name: string; slug: string; depositRate: number };
  operator: { id: string; name: string; phone: null };
};
