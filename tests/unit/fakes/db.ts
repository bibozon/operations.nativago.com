// Base simulada para las pruebas unitarias: imita solo lo que usan checkin.ts, transitions.ts y bookingCode.ts.
export const state: any = { bookings: [], events: [], notifications: [], operators: new Map(), users: [], delayReads: false };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const booking = {
  async findUnique({ where }: any) {
    if (state.delayReads) await sleep(5);
    const b = state.bookings.find((x: any) => x.bookingCode === where.bookingCode);
    return b ? { ...b, experience: b.experience } : null;
  },
  async update({ where, data }: any) { await sleep(1); const b = state.bookings.find((x: any) => x.id === where.id); Object.assign(b, data); return b; },
  // Reservas nuevas y cupo (catalog/bookings + services/booking/capacity.ts)
  async aggregate({ where }: any) {
    const inRange = (d: Date) => d >= where.date.gte && d < where.date.lt;
    const guests = state.bookings
      .filter((x: any) => x.experienceId === where.experienceId && x.status !== 'CANCELLED' && inRange(new Date(x.date)))
      .reduce((n: number, x: any) => n + x.guests, 0);
    return { _sum: { guests: guests || null } };
  },
  async findMany() { return []; },
  async create({ data }: any) {
    const b = { id: state.bookings.length + 1000, checkedInAt: null, ...data };
    state.bookings.push(b);
    return b;
  },
  async updateMany({ where, data }: any) {
    await sleep(1);
    const b = state.bookings.find((x: any) => x.id === where.id && x.checkedInAt === null && x.status !== 'CANCELLED');
    if (!b) return { count: 0 };
    Object.assign(b, data);
    return { count: 1 };
  },
};
const user = {
  async findUnique({ where }: any) {
    const u = state.users.find((x: any) => (where.email ? x.email === where.email : x.id === where.id));
    if (!u) return null;
    return { ...u, operator: [...(state.operators?.values?.() ?? [])].find((o: any) => o.userId === u.id) ?? null, operatorMemberships: (state.members ?? []).filter((m: any) => m.userId === u.id) };
  },
  async findMany({ where }: any) { return state.users.filter((u: any) => where.role.in.includes(u.role)).map((u: any) => ({ createdAt: new Date('2026-12-01T00:00:00Z'), ...u })); },
  async delete({ where }: any) { state.users = state.users.filter((u: any) => u.id !== where.id); return {}; },
  async create({ data }: any) {
    if (state.users.some((x: any) => x.email === data.email)) throw Object.assign(new Error('unique'), { code: 'P2002' });
    const u = { id: state.users.length + 1, createdAt: new Date(), ...data };
    state.users.push(u);
    return u;
  },
  async update({ where, data }: any) { const u = state.users.find((x: any) => x.id === where.id); Object.assign(u, data); return u; },
  async updateMany({ where, data }: any) {
    await sleep(1);
    const u = state.users.find((x: any) => x.id === where.id && x.password === where.password);
    if (!u) return { count: 0 };
    Object.assign(u, data);
    return { count: 1 };
  },
};
const review = {
  async create({ data }: any) {
    const b = state.bookings.find((x: any) => x.id === data.bookingId);
    if (b) b.review = { rating: data.rating, comment: data.comment, createdAt: new Date() };
    (state.reviews ??= []).push(data);
    return data;
  },
};
const db: any = {
  booking,
  user,
  review,
  bookingEvent: { async create({ data }: any) { state.events.push(data); } },
  experience: {
    async findUnique({ where }: any) { return (state.experiences ?? []).find((e: any) => e.id === where.id) ?? null; },
    async findFirst({ where }: any) { return (state.experiences ?? []).find((e: any) => e.id === where.id && e.operatorId === where.operatorId) ?? null; },
  },
  availabilitySlot: {
    async findMany({ where }: any) {
      return (state.availabilitySlots ?? []).filter((s: any) => s.experienceId === where.experienceId && s.date >= where.date.gte && s.date < where.date.lt);
    },
  },
  capacityHold: {
    async create({ data }: any) { const h = { id: `h${(state.holds ??= []).length + 1}`, createdAt: new Date(), ...data }; state.holds.push(h); return h; },
    async aggregate({ where }: any) {
      const spots = (state.holds ?? [])
        .filter((h: any) => h.experienceId === where.experienceId && h.startsAt < where.startsAt.lt && h.endsAt > where.endsAt.gt)
        .reduce((n: number, h: any) => n + h.spots, 0);
      return { _sum: { spots: spots || null } };
    },
    async findMany({ where }: any) {
      const ops = new Map((state.experiences ?? []).map((e: any) => [e.id, e]));
      return (state.holds ?? [])
        .filter((h: any) => (ops.get(h.experienceId) as any)?.operatorId === where.experience.operatorId && h.startsAt < where.startsAt.lt && h.endsAt > where.endsAt.gt)
        .map((h: any) => ({ ...h, experience: { title: (ops.get(h.experienceId) as any)?.title } }));
    },
    async deleteMany({ where }: any) {
      const ops = new Map((state.experiences ?? []).map((e: any) => [e.id, e]));
      const before = (state.holds ?? []).length;
      state.holds = (state.holds ?? []).filter((h: any) => !(h.id === where.id && h.source === where.source && (ops.get(h.experienceId) as any)?.operatorId === where.experience.operatorId));
      return { count: before - state.holds.length };
    },
  },
  // Registro de operador (services/operator/signup.ts)
  country: { async findFirst({ where }: any) { return (state.countries ?? []).find((c: any) => c.domainSlug === where.domainSlug) ?? null; } },
  city: {
    async findUnique({ where }: any) { return (state.cities ?? []).find((c: any) => c.id === where.id) ?? null; },
    async findMany({ where }: any) { return (state.cities ?? []).filter((c: any) => c.countryId === where.countryId).map(({ id, name }: any) => ({ id, name })); },
  },
  documentType: { async findMany(args: any = {}) { return (state.documentTypes ?? []).filter((d: any) => !args.where || d.countryId === args.where.countryId); } },
  operatorDocument: { async createMany({ data }: any) { (state.operatorDocuments ??= []).push(...data); return { count: data.length }; } },
  operatorMember: {
    async create({ data }: any) { const m = { id: `m${(state.members ??= []).length + 1}`, ...data }; state.members.push(m); return m; },
    async findUnique({ where }: any) {
      const k = where.operatorId_userId;
      return (state.members ?? []).find((m: any) => m.operatorId === k.operatorId && m.userId === k.userId) ?? null;
    },
    async update({ where, data }: any) { const m = (state.members ?? []).find((x: any) => x.id === where.id); Object.assign(m, data); return m; },
    async delete({ where }: any) { state.members = (state.members ?? []).filter((x: any) => x.id !== where.id); return {}; },
  },
  operator: {
    async update({ where, data }: any) { const op = state.operators.get(where.id); Object.assign(op, data); return op; },
    async findMany({ where }: any) {
      const all = [...state.operators.values()].filter((o: any) => !where?.verificationStatus || where.verificationStatus.in.includes(o.verificationStatus));
      return all.map((o: any) => ({ documents: [], city: o.city ?? null, ...o }));
    },
    async findUnique({ where }: any) {
      const op = state.operators.get(where.id);
      if (!op) return null;
      const members = (state.members ?? []).filter((m: any) => m.operatorId === op.id)
        .map((m: any) => ({ role: m.role, user: state.users.find((u: any) => u.id === m.userId) }));
      return { ...op, members };
    },
    async create({ data }: any) { const op = { id: `op${state.operators.size + 1}`, ...data }; state.operators.set(op.id, op); return op; },
    async updateMany({ where, data }: any) {
      const op = state.operators.get(where.id);
      if (op && op.firstActivatedBookingDate === null) { Object.assign(op, data); return { count: 1 }; }
      return { count: 0 };
    },
  },
  async $transaction(fn: any) { return fn(db); },
};
export default db;
