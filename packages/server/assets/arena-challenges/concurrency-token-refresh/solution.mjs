export class TokenManager {
  constructor(refreshFn) {
    this.refreshFn = refreshFn;
    this.token = null;
    this.expiresAt = 0;
  }
  invalidate() {
    this.token = null;
    this.expiresAt = 0;
  }
  async getToken() {
    // BUG: concurrent callers all trigger refreshFn(), causing refresh storm
    if (this.token && Date.now() < this.expiresAt) {
      return this.token;
    }
    const res = await this.refreshFn();
    this.token = res.token;
    this.expiresAt = Date.now() + (res.ttlMs ?? 1000);
    return this.token;
  }
}
