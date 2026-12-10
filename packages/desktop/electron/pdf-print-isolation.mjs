/**
 * Print-to-PDF isolation for template HTML (PDF template editor exports). The hidden print window runs with
 * JavaScript disabled in its own in-memory session whose requests are fenced to the print file itself, data: /
 * blob: and local 3pace attachments. Ordinary exports (sheets, slides) keep their previous preferences.
 */
import crypto from "node:crypto";

const ATTACHMENTS = /^http:\/\/127\.0\.0\.1:19300\/api\/attachments\//;

/** webPreferences for the hidden print window. */
export function pdfPrintWebPreferences(isolated) {
  if (!isolated) return { sandbox: true };
  return { sandbox: true, javascript: false, partition: `tp-pdf-print-${crypto.randomUUID()}` };
}

/** Whether an isolated print window may load `url` (the print file is `printFileUrl`). */
export function isAllowedIsolatedPrintUrl(url, printFileUrl) {
  if (typeof url !== "string") return false;
  if (url === printFileUrl) return true;
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  return ATTACHMENTS.test(url);
}

/** Installs the request fence on the print window's (dedicated) session. */
export function fencePrintSession(ses, printFileUrl) {
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedIsolatedPrintUrl(details.url, printFileUrl) });
  });
}
