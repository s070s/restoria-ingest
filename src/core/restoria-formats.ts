/**
 * Scraped contact text → values Restoria's import accepts.
 *
 * The rules mirror Restoria's `isPhoneNumber` and `EMAIL_PATTERN` (`Restoria/src/lib/value-formats.ts`, checked
 * 2026-10-29). Phone: digits, spaces, "+" at the start and ( ) . / - only, with at least 5 digits. Re-check that file
 * if Restoria changes it: a value Restoria rejects keeps the imported record at «Εκκρεμούν στοιχεία».
 */

const PHONE_PATTERN = /^\+?[\d\s().\/-]+$/;
const MIN_PHONE_DIGITS = 5;
const EMAIL_PATTERN = /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-\.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
/** Listings often hold several numbers in one field: «210 1234567, 697 1234567», «… / …» or «… ή …». */
const NUMBER_SEPARATOR = /[,;|\n]|\s\/\s|\s(?:ή|και|or|and)\s/i;
/** A label before the number («Τηλ.:», «Κιν:», "Tel:"): everything before the first digit, "+" or "(". */
const LEADING_LABEL = /^[^\d+(]+/;

export interface CleanedPhone {
  /** The first number, as Restoria accepts it; "" when none could be read. */
  phone: string;
  /** Every other number in the text (shown to the Owner, never imported as the site's phone). */
  others: string[];
}

export function isRestoriaEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value);
}

export function isRestoriaPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "").length;
  return PHONE_PATTERN.test(value) && digits >= MIN_PHONE_DIGITS;
}

/** One candidate number: drop a leading label and squeeze spaces; "" when it still is not a phone. */
function cleanOne(part: string): string {
  const candidate = part.trim().replace(LEADING_LABEL, "").replace(/\s+/g, " ").trim();
  return isRestoriaPhone(candidate) ? candidate : "";
}

export function cleanScrapedPhone(raw: string | null | undefined): CleanedPhone {
  if (!raw) return { phone: "", others: [] };
  const numbers = raw.split(NUMBER_SEPARATOR).map(cleanOne).filter(Boolean);
  return { phone: numbers[0] ?? "", others: numbers.slice(1) };
}
