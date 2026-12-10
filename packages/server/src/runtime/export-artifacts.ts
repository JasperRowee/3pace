/**
 * Track 1 · exported PDF artifacts remember their source doc (`<dataDir>/export-artifacts.json`, written atomically).
 * Both attachment download routes re-authorize GET / HEAD of an artifact against that source with the same rules
 * as the export itself; ordinary attachments are not affected. A missing source — or an unreadable registry, when
 * artifacts cannot be told apart — leaves the file to the local owner only (fail closed).
 *
 * Wave 2 merge: ONE provenance registry and ONE download authorization for every track. The implementation lives
 * in Track 7's `pdf-export-access.ts` (same file, compatible entries, plus the project export policy and the bot
 * call policy); this module keeps Track 1's API.
 */
import { resolveAttachmentById } from "../attachments.ts";
import { type DocExportAuth, authorizeArtifactDownload, recordExportArtifact, removeExportArtifact } from "./pdf-export-access.ts";

export { authorizeArtifactDownload, recordExportArtifact, removeExportArtifact };
export type ArtifactAuth = DocExportAuth;

/** `<attId>` → stored file name (`<attId>-<name>`): the SAME resolution the attachment route reads with. */
export function storedNameForAttId(dataDir: string, attId: string): string | null {
  return resolveAttachmentById(dataDir, attId)?.storedName ?? null;
}
