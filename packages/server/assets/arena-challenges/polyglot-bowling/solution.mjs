export class BowlingGame {
  constructor() {
    this.rolls = [];
  }
  roll(pins) {
    // BUG: missing validation for invalid pins, frame overflow, and post-game rolls
    this.rolls.push(pins);
  }
  score() {
    // BUG: naive sum, does not handle strikes, spares, or incomplete game checks
    return this.rolls.reduce((a, b) => a + b, 0);
  }
}
