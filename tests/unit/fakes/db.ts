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
  async updateMany({ where, data }: any) {
    await sleep(1);
    const b = state.bookings.find((x: any) => x.id === where.id && x.checkedInAt === null && x.status !== 'CANCELLED');
    if (!b) return { count: 0 };
    Object.assign(b, data);
    return { count: 1 };
  },
};
const user = {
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
  operator: {
    async updateMany({ where, data }: any) {
      const op = state.operators.get(where.id);
      if (op && op.firstActivatedBookingDate === null) { Object.assign(op, data); return { count: 1 }; }
      return { count: 0 };
    },
  },
  async $transaction(fn: any) { return fn(db); },
};
export default db;
