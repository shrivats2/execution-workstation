/**
 * Exact decimal and rational arithmetic for authoritative prices, quantities, fees, and basis points.
 *
 * Precision & Rounding Policy:
 * - All authoritative inputs are parsed from decimal strings (never IEEE-754 floats) into exact
 *   arbitrary-precision rationals (`bigint` numerator / positive `bigint` denominator) reduced by GCD.
 * - Intermediate calculations (weighted fill average, arrival slippage, fee bps, all-in bps,
 *   interval VWAP) remain exact rationals with zero intermediate rounding error.
 * - Rounding occurs strictly at presentation/serialization boundaries via `formatFixed(scale)`
 *   using symmetric Round-Half-Away-From-Zero (`ROUND_HALF_AWAY_FROM_ZERO`).
 * - Overflow protection: magnitudes are bounded by `MAX_DECIMAL_DIGITS = 38` before arithmetic
 *   to prevent runaway allocation on malformed input.
 */

const MAX_DECIMAL_DIGITS = 38;
const DECIMAL_RE = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/;

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export class DomainParseError extends Error {
  readonly code = 'INVALID_DECIMAL';
  constructor(message: string) {
    super(message);
    this.name = 'DomainParseError';
  }
}

export class ExactRational {
  readonly num: bigint;
  readonly den: bigint;

  private constructor(num: bigint, den: bigint) {
    if (den === 0n) {
      throw new RangeError('Division by zero in ExactRational');
    }
    if (num === 0n) {
      this.num = 0n;
      this.den = 1n;
      return;
    }
    const normalizedNum = den < 0n ? -num : num;
    const normalizedDen = den < 0n ? -den : den;
    const g = gcdBigInt(normalizedNum, normalizedDen);
    this.num = normalizedNum / g;
    this.den = normalizedDen / g;
  }

  static readonly ZERO = new ExactRational(0n, 1n);
  static readonly ONE = new ExactRational(1n, 1n);
  static readonly TEN_THOUSAND = new ExactRational(10_000n, 1n);

  static fromInt(n: number | bigint): ExactRational {
    if (typeof n === 'number' && !Number.isSafeInteger(n)) {
      throw new DomainParseError(`Expected safe integer, got ${String(n)}`);
    }
    return new ExactRational(BigInt(n), 1n);
  }

  static fromFraction(num: bigint, den: bigint): ExactRational {
    return new ExactRational(num, den);
  }

  static parse(raw: string): ExactRational {
    const trimmed = raw.trim();
    const match = DECIMAL_RE.exec(trimmed);
    if (!match) {
      throw new DomainParseError(`Invalid decimal string: "${raw}"`);
    }
    const signStr = match[1] ?? '';
    const intPart = match[2] ?? '';
    const fracPart = match[3] ?? match[4] ?? '';
    const totalDigits = intPart.length + fracPart.length;
    if (totalDigits === 0 || totalDigits > MAX_DECIMAL_DIGITS) {
      throw new DomainParseError(
        `Decimal "${raw}" exceeds allowed digit count [1..${MAX_DECIMAL_DIGITS}]`,
      );
    }
    const combined = `${intPart}${fracPart}`;
    const magnitude = BigInt(combined);
    const signed = signStr === '-' ? -magnitude : magnitude;
    const den = 10n ** BigInt(fracPart.length);
    return new ExactRational(signed, den);
  }

  add(other: ExactRational): ExactRational {
    return new ExactRational(this.num * other.den + other.num * this.den, this.den * other.den);
  }

  sub(other: ExactRational): ExactRational {
    return new ExactRational(this.num * other.den - other.num * this.den, this.den * other.den);
  }

  mul(other: ExactRational): ExactRational {
    return new ExactRational(this.num * other.num, this.den * other.den);
  }

  div(other: ExactRational): ExactRational {
    if (other.num === 0n) {
      throw new RangeError('Division by zero in ExactRational.div');
    }
    return new ExactRational(this.num * other.den, this.den * other.num);
  }

  negate(): ExactRational {
    return new ExactRational(-this.num, this.den);
  }

  abs(): ExactRational {
    return this.num < 0n ? this.negate() : this;
  }

  cmp(other: ExactRational): -1 | 0 | 1 {
    const diff = this.num * other.den - other.num * this.den;
    if (diff < 0n) return -1;
    if (diff > 0n) return 1;
    return 0;
  }

  equals(other: ExactRational): boolean {
    return this.num === other.num && this.den === other.den;
  }

  isZero(): boolean {
    return this.num === 0n;
  }

  isPositive(): boolean {
    return this.num > 0n;
  }

  isNegative(): boolean {
    return this.num < 0n;
  }

  /**
   * Formats the rational rounded to `scale` decimal places using Round-Half-Away-From-Zero.
   */
  formatFixed(scale: number): string {
    if (!Number.isInteger(scale) || scale < 0 || scale > 18) {
      throw new RangeError(`Invalid scale: ${scale}`);
    }
    const negative = this.num < 0n;
    const absNum = negative ? -this.num : this.num;
    const factor = 10n ** BigInt(scale);
    const scaledNum = absNum * factor;
    const quotient = scaledNum / this.den;
    const remainder = scaledNum % this.den;
    const doubledRem = remainder * 2n;
    const rounded = doubledRem >= this.den ? quotient + 1n : quotient;

    if (rounded === 0n) {
      return scale === 0 ? '0' : `0.${'0'.repeat(scale)}`;
    }

    const prefix = negative ? '-' : '';
    if (scale === 0) {
      return `${prefix}${rounded.toString()}`;
    }
    const digits = rounded.toString().padStart(scale + 1, '0');
    const splitIdx = digits.length - scale;
    return `${prefix}${digits.slice(0, splitIdx)}.${digits.slice(splitIdx)}`;
  }

  /**
   * Converts to a fixed decimal string trimmed of trailing fractional zeros when exact within
   * `maxScale`, or rounded at `maxScale` if non-terminating.
   */
  formatExactOrMaxScale(maxScale = 8): string {
    const fixed = this.formatFixed(maxScale);
    if (!fixed.includes('.')) {
      return fixed;
    }
    const trimmed = fixed.replace(/\.?0+$/, '');
    return trimmed === '-0' ? '0' : trimmed;
  }

  /**
   * Display-only number conversion (strictly non-authoritative, e.g. for SVG chart coordinates).
   */
  toDisplayNumber(): number {
    return Number(this.formatFixed(8));
  }
}
