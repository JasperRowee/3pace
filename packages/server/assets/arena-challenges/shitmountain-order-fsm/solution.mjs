export class OrderEngine {
  constructor() {
    this.orders = new Map();
    this.seen = [];
  }
  create(id, amountUsd) {
    this.orders.set(id, { id, status: "PENDING", paid: 0, refunded: 0, total: amountUsd, log: [] });
    return this.orders.get(id);
  }
  pay(id, amountUsd, idempotencyKey) {
    const o = this.orders.get(id);
    if (!o) throw new Error("not found");
    // BUG: no idempotency check, allows paying cancelled/refunded orders, float drift
    o.paid = o.paid + amountUsd;
    o.status = "PAID";
    o.log.push({ type: "pay", amount: amountUsd, key: idempotencyKey });
    return { ...o };
  }
  refund(id, amountUsd, idempotencyKey) {
    const o = this.orders.get(id);
    if (!o) throw new Error("not found");
    // BUG: allows over-refunding, float inaccuracy, wrong terminal state
    o.refunded = o.refunded + amountUsd;
    o.status = o.refunded >= o.paid ? "REFUNDED" : "PARTIAL_REFUND";
    o.log.push({ type: "refund", amount: amountUsd, key: idempotencyKey });
    return { ...o };
  }
  cancel(id) {
    const o = this.orders.get(id);
    if (!o) throw new Error("not found");
    o.status = "CANCELLED";
    return { ...o };
  }
  get(id) {
    return this.orders.get(id) || null;
  }
}
