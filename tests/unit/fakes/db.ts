// Base simulada para las pruebas unitarias: imita solo lo que usan checkin.ts, transitions.ts y bookingCode.ts.
export const state: any = { bookings: [], events: [], notifications: [], operators: new Map(), users: [], delayReads: false };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const booking = {
  async findUnique({ where }: any) {
    if (state.delayReads) await sleep(5);
    const b = state.bookings.find((x: any) => (where.id !== undefined ? x.id === where.id : x.bookingCode === where.bookingCode));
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
  // Personas por día (services/catalog/operatorActivities.ts); el resto de usos esperan una lista vacía.
  async findMany({ where }: any = {}) {
    // Recordatorios (services/notifications/reminders.ts): próximas 24 h, sin cancelar ni check-in.
    if (where?.date?.gt && where?.date?.lte) {
      return state.bookings.filter((x: any) => x.status !== 'CANCELLED' && !x.checkedInAt && new Date(x.date) > where.date.gt && new Date(x.date) <= where.date.lte)
        .sort((a: any, b: any) => +new Date(a.date) - +new Date(b.date));
    }
    if (!where?.experienceId || !where?.date?.gte) return [];
    return state.bookings.filter((x: any) => x.experienceId === where.experienceId && x.status !== 'CANCELLED' && new Date(x.date) >= where.date.gte && (!where.date.lt || new Date(x.date) < where.date.lt));
  },
  async create({ data }: any) {
    const b = { id: state.bookings.length + 1000, checkedInAt: null, ...data };
    state.bookings.push(b);
    return b;
  },
  async updateMany({ where, data }: any) {
    await sleep(1);
    const b = state.bookings.find((x: any) => x.id === where.id && (where.checkedInAt === undefined || (x.checkedInAt ?? null) === where.checkedInAt)
      && (where.guestsArrived === undefined || (x.guestsArrived ?? Infinity) < where.guestsArrived.lt)
      && (typeof where.status === 'string' ? x.status === where.status : !where.status?.not || x.status !== where.status.not));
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
// Actividad con ciudad, categoría y país (como los include de Prisma).
const withRefs = (e: any) => ({
  ...e,
  city: (state.cities ?? []).find((c: any) => c.id === e.cityId) ?? null,
  category: (state.categories ?? []).find((c: any) => c.id === e.categoryId) ?? null,
  country: state.operators?.get?.(e.operatorId)?.country ?? null,
  operator: e.operator ?? state.operators?.get?.(e.operatorId) ?? null,
});
const db: any = {
  booking,
  user,
  review,
  bookingPrecheck: { async create({ data }: any) { const b = state.bookings.find((x: any) => x.id === data.bookingId); return (b.precheck = data); }, async upsert({ where, create, update }: any) { const b = state.bookings.find((x: any) => x.id === where.bookingId); b.precheck = b.precheck ? { ...b.precheck, ...update } : { ...create }; return b.precheck; } },
  supportCase: {
    async findUnique({ where }: any) { const c = (state.cases ?? []).find((x: any) => x.protocol === where.protocol); return c ? { ...c, messages: (state.messages ?? []).filter((m: any) => m.caseId === c.id).sort((a: any, b: any) => a.createdAt - b.createdAt) } : null; },
    async upsert({ where, create, update }: any) { let c = (state.cases ??= []).find((x: any) => x.protocol === where.protocol); if (c) Object.assign(c, update); else state.cases.push(c = { id: `c${state.cases.length + 1}`, firstReplyAt: null, updatedAt: new Date(), ...create }); return c; },
    async update({ where, data }: any) { return Object.assign(state.cases.find((x: any) => x.id === where.id), data); },
    async findMany({ where }: any) {
      const op = where.booking.is.experience?.operatorId;
      return (state.cases ?? []).map((c: any) => ({ ...c, booking: state.bookings.find((b: any) => b.id === c.bookingId), messages: (state.messages ?? []).filter((m: any) => m.caseId === c.id).reverse() })).filter((c: any) => !op || c.booking.experience.operatorId === op);
    },
  },
  supportMessage: {
    async create({ data }: any) { const m = { id: `m${(state.messages ??= []).length + 1}`, authorId: null, internal: false, createdAt: new Date(), ...data }; state.messages.push(m); return m; },
    async findMany({ where }: any) { return (state.messages ?? []).filter((m: any) => m.caseId === where.caseId && !m.internal && m.createdAt >= where.createdAt.gte).sort((a: any, b: any) => b.createdAt - a.createdAt); },
    async updateMany({ where, data }: any) { const c = (state.cases ?? []).find((x: any) => x.protocol === where.case.protocol); const m = (state.messages ?? []).find((x: any) => x.id === where.id && x.caseId === c?.id && x.sender === where.sender && (where.authorId === undefined || x.authorId === where.authorId)); if (m) Object.assign(m, data); return { count: m ? 1 : 0 }; },
  },
  bookingEvent: { async create({ data }: any) { state.events.push(data); } },
  experience: {
    async findUnique({ where }: any) { const e = (state.experiences ?? []).find((x: any) => x.id === where.id); return e ? { ...e } : null; }, // copia, como Prisma
    async findFirst({ where }: any) { const e = (state.experiences ?? []).find((x: any) => x.id === where.id && x.operatorId === where.operatorId); return e ? withRefs(e) : null; },
    async findMany({ where }: any) { return (state.experiences ?? []).filter((e: any) => (!where.operatorId || e.operatorId === where.operatorId) && (!where.status || e.status === where.status)).map(withRefs); },
    async create({ data }: any) { const e = { id: `exp${(state.experiences ??= []).length + 1}`, capacity: 0, meetingPoint: null, meetingPointPhoto: null, createdAt: new Date(), updatedAt: null, ...data }; state.experiences.push(e); return e; },
    async update({ where, data }: any) { const e = state.experiences.find((x: any) => x.id === where.id); Object.assign(e, data, { updatedAt: new Date() }); return e; },
  },
  category: {
    async findUnique({ where }: any) { return (state.categories ?? []).find((c: any) => c.id === where.id) ?? null; },
    async findMany() { return (state.categories ?? []).map(({ id, name, slug }: any) => ({ id, name, slug })); },
  },
  // Cola real de avisos (solo avisos-cola.test.ts la usa sin el doble de outbox).
  notificationOutbox: {
    async createMany({ data }: any) { for (const d of data) if (!(state.outbox ??= []).some((r: any) => r.dedupeKey === d.dedupeKey)) state.outbox.push({ id: state.outbox.length + 1, status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), createdAt: new Date(), ...d }); return { count: data.length }; },
    async findMany({ where }: any) { return (state.outbox ?? []).filter((r: any) => r.status === where.status && r.nextAttemptAt <= where.nextAttemptAt.lte && (where.bookingId === undefined || r.bookingId === where.bookingId)); },
    async updateMany({ where, data }: any) {
      const r = (state.outbox ?? []).find((x: any) => x.id === where.id && x.status === where.status && x.nextAttemptAt <= where.nextAttemptAt.lte);
      if (!r) return { count: 0 };
      r.nextAttemptAt = data.nextAttemptAt; r.attempts += data.attempts?.increment ?? 0; return { count: 1 };
    },
    async update({ where, data }: any) { const r = state.outbox.find((x: any) => x.id === where.id); Object.assign(r, data); return r; },
  },
  experienceAuditLog: {
    async create({ data }: any) { (state.audit ??= []).push(data); return data; },
    async findMany({ where }: any) { return [...(state.audit ?? [])].reverse().filter((l: any) => l.action === where.action && where.experienceId.in.includes(l.experienceId)); },
  },
  availabilitySlot: {
    async findMany({ where }: any) {
      return (state.availabilitySlots ?? []).filter((s: any) => s.experienceId === where.experienceId && s.date >= where.date.gte && (!where.date.lt || s.date < where.date.lt))
        .sort((a: any, b: any) => a.startTime - b.startTime);
    },
    async findFirst({ where }: any) { return (state.availabilitySlots ?? []).find((s: any) => (where.id === undefined || s.id === where.id) && s.id !== where.NOT?.id && s.experienceId === where.experienceId && (!where.startTime || (s.startTime >= where.startTime.gte && s.startTime < where.startTime.lt))) ?? null; },
    async updateMany({ where, data }: any) { const s = (state.availabilitySlots ?? []).find((x: any) => x.id === where.id && +(x.delayedTo ?? 0) === +(where.delayedTo ?? 0)); if (!s) return { count: 0 }; Object.assign(s, data); return { count: 1 }; },
    async createMany({ data }: any) {
      const all = (state.availabilitySlots ??= []);
      const fresh = data.filter((d: any) => !all.some((s: any) => s.experienceId === d.experienceId && +s.startTime === +d.startTime));
      for (const d of fresh) all.push({ id: `slot${all.length + 1}`, ...d });
      return { count: fresh.length };
    },
    async groupBy() {
      const max = new Map<string, Date>();
      for (const s of state.availabilitySlots ?? []) if (!max.has(s.experienceId) || s.startTime > max.get(s.experienceId)!) max.set(s.experienceId, s.startTime);
      return [...max].map(([experienceId, startTime]) => ({ experienceId, _max: { startTime } }));
    },
    async create({ data }: any) {
      const all = (state.availabilitySlots ??= []);
      if (all.some((s: any) => s.experienceId === data.experienceId && +s.date === +data.date && +s.startTime === +data.startTime)) throw Object.assign(new Error('unique'), { code: 'P2002' });
      const s = { id: `slot${all.length + 1}`, ...data }; all.push(s); return s;
    },
    async deleteMany({ where }: any) { state.availabilitySlots = state.availabilitySlots.filter((s: any) => !where.id.in.includes(s.id)); return {}; },
    async delete({ where }: any) { state.availabilitySlots = state.availabilitySlots.filter((s: any) => s.id !== where.id); return {}; },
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
        .filter((h: any) => (where.experienceId ? h.experienceId === where.experienceId : (ops.get(h.experienceId) as any)?.operatorId === where.experience.operatorId) && h.startsAt < where.startsAt.lt && h.endsAt > where.endsAt.gt)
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
  country: { async findUnique({ where }: any) { return (state.countries ?? []).find((c: any) => c.id === where.id) ?? null; }, async findFirst({ where }: any) { return (state.countries ?? []).find((c: any) => c.domainSlug === where.domainSlug) ?? null; } },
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
