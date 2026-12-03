import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, ChatAttachment } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

describe("File raw preview & rename endpoints (/api/files/raw, /api/files/rename)", () => {
  let tmpDir: string;
  let mountedDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-file-ops-"));
    mountedDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-mounted-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(mountedDir, { recursive: true, force: true });
  });

  it("GET /api/files/raw serves allowed files with inline/attachment disposition and blocks traversal with 403", async () => {
    const samplePath = path.join(tmpDir, "notes-中文.md");
    fs.writeFileSync(samplePath, "# Hello 3pace\n", "utf8");

    // 1. Absolute path inside dataDir (inline)
    const resInline = await fetch(
      `${srv.baseUrl}/api/files/raw?path=${encodeURIComponent(samplePath)}`,
    );
    expect(resInline.status).toBe(200);
    expect(resInline.headers.get("content-type")).toContain("text/markdown");
    const dispInline = resInline.headers.get("content-disposition") ?? "";
    expect(dispInline).toContain("inline;");
    expect(dispInline).toContain(encodeURIComponent("notes-中文.md"));
    expect(await resInline.text()).toBe("# Hello 3pace\n");

    // 2. Relative path inside dataDir with download=1
    const resDownload = await fetch(
      `${srv.baseUrl}/api/files/raw?path=${encodeURIComponent("notes-中文.md")}&download=1`,
    );
    expect(resDownload.status).toBe(200);
    expect(resDownload.headers.get("content-disposition") ?? "").toContain("attachment;");

    // 3. Mounted project folder file
    const mountRes = await fetch(`${srv.baseUrl}/api/folders`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "TestMounted", rootPath: mountedDir }),
    });
    expect(mountRes.status).toBe(200);
    const mountedFile = path.join(mountedDir, "report.json");
    fs.writeFileSync(mountedFile, JSON.stringify({ ok: true }), "utf8");

    const resMounted = await fetch(
      `${srv.baseUrl}/api/files/raw?path=${encodeURIComponent(mountedFile)}`,
    );
    expect(resMounted.status).toBe(200);
    expect(resMounted.headers.get("content-type")).toContain("application/json");
    expect(await resMounted.json()).toEqual({ ok: true });

    // 4. Blocks /etc/passwd absolute path with 403
    const resEtc = await fetch(`${srv.baseUrl}/api/files/raw?path=${encodeURIComponent("/etc/passwd")}`);
    expect(resEtc.status).toBe(403);

    // 5. Blocks relative traversal with 403
    const resTraversal = await fetch(
      `${srv.baseUrl}/api/files/raw?path=${encodeURIComponent("../../../../../../../etc/passwd")}`,
    );
    expect(resTraversal.status).toBe(403);

    // 6. Blocks symlink pointing outside allowed roots with 403
    const symlinkPath = path.join(tmpDir, "escape-link.txt");
    if (fs.existsSync("/etc/passwd")) {
      fs.symlinkSync("/etc/passwd", symlinkPath);
      const resSymlink = await fetch(
        `${srv.baseUrl}/api/files/raw?path=${encodeURIComponent(symlinkPath)}`,
      );
      expect(resSymlink.status).toBe(403);
    }
  });

  it("PATCH /api/files/rename renames files and updates attachment metadata while blocking invalid names, traversal, and conflicts", async () => {
    // 1. Rename a regular file in dataDir
    const origPath = path.join(tmpDir, "draft.txt");
    const existingPath = path.join(tmpDir, "existing.txt");
    fs.writeFileSync(origPath, "draft content", "utf8");
    fs.writeFileSync(existingPath, "do not overwrite", "utf8");

    // Refuses overwrite conflict with 409
    const conflictRes = await fetch(`${srv.baseUrl}/api/files/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: origPath, newName: "existing.txt" }),
    });
    expect(conflictRes.status).toBe(409);

    // Rejects invalid characters & traversal in newName with 400
    for (const badName of ["", "   ", "../hack.txt", "sub/file.txt", "sub\\file.txt", ".."]) {
      const badRes = await fetch(`${srv.baseUrl}/api/files/rename`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: origPath, newName: badName }),
      });
      expect(badRes.status).toBe(400);
    }

    // Rejects path traversal outside allowed roots with 403
    const outsideRes = await fetch(`${srv.baseUrl}/api/files/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "/etc/passwd", newName: "passwd2" }),
    });
    expect(outsideRes.status).toBe(403);

    // Clean rename succeeds
    const renameRes = await fetch(`${srv.baseUrl}/api/files/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: origPath, newName: "final.txt" }),
    });
    expect(renameRes.status).toBe(200);
    const renameJson = (await renameRes.json()) as {
      ok: boolean;
      oldPath: string;
      newPath: string;
      name: string;
    };
    expect(renameJson.ok).toBe(true);
    expect(renameJson.name).toBe("final.txt");
    expect(fs.existsSync(origPath)).toBe(false);
    expect(fs.existsSync(renameJson.newPath)).toBe(true);
    expect(fs.readFileSync(renameJson.newPath, "utf8")).toBe("draft content");

    // 2. Upload attachment, post to a thread, rename via attachmentId, verify snapshot + /api/files/raw
    const uploadRes = await fetch(`${srv.baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "spec-v1.md",
        mimeType: "text/markdown",
        dataBase64: Buffer.from("# Spec v1\n").toString("base64"),
      }),
    });
    expect(uploadRes.status).toBe(200);
    const { attachment } = (await uploadRes.json()) as { ok: true; attachment: ChatAttachment };

    const bootBefore = (await (await fetch(`${srv.baseUrl}/api/bootstrap`)).json()) as AppBootstrapSnapshot;
    const threadId = bootBefore.threads[0]!.id;

    const msgRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "[文件: spec-v1.md]",
        attachments: [attachment],
      }),
    });
    expect(msgRes.status).toBe(200);

    const renameAttRes = await fetch(`${srv.baseUrl}/api/files/rename`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ attachmentId: attachment.id, newName: "spec-v2.md" }),
    });
    expect(renameAttRes.status).toBe(200);
    const renameAttJson = (await renameAttRes.json()) as {
      ok: boolean;
      oldPath: string;
      newPath: string;
      name: string;
    };
    expect(renameAttJson.ok).toBe(true);
    expect(renameAttJson.name).toBe("spec-v2.md");
    expect(fs.existsSync(renameAttJson.newPath)).toBe(true);

    // Snapshot attachment metadata updated
    const bootAfter = (await (await fetch(`${srv.baseUrl}/api/bootstrap`)).json()) as AppBootstrapSnapshot;
    const allAtts = (bootAfter.messagesByThread[threadId] ?? []).flatMap((m) => m.attachments ?? []);
    const updatedAtt = allAtts.find((a) => a.id === attachment.id);
    expect(updatedAtt?.name).toBe("spec-v2.md");
    expect(updatedAtt?.localPath).toBe(renameAttJson.newPath);

    // GET /api/files/raw?attachmentId=... serves the renamed file
    const rawAttRes = await fetch(
      `${srv.baseUrl}/api/files/raw?attachmentId=${encodeURIComponent(attachment.id)}`,
    );
    expect(rawAttRes.status).toBe(200);
    expect(rawAttRes.headers.get("content-disposition") ?? "").toContain("spec-v2.md");
    expect(await rawAttRes.text()).toBe("# Spec v1\n");
  });
});
