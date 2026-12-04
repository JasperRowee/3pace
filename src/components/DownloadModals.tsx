import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, Download, ExternalLink, ShieldCheck, Smartphone, X } from "lucide-react";
import type { LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";

export interface TestFlightModalProps {
  open: boolean;
  onClose: () => void;
  lang: Lang;
  siteData: LiveSiteData;
}

export function TestFlightModal({ open, onClose, lang, siteData }: TestFlightModalProps) {
  const zh = lang === "zh";
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void QRCode.toDataURL(siteData.testFlightUrl, {
      width: 240,
      margin: 1,
      color: { dark: "#0B0C0F", light: "#FFFFFF" },
    }).then((url) => {
      if (active) setQrDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [open, siteData.testFlightUrl]);

  if (!open) return null;

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(siteData.testFlightUrl);
    } catch {
      // ignore
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="bento-icon" style={{ width: 34, height: 34, borderRadius: 10 }}>
              <Smartphone size={17} />
            </span>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                {zh ? "加入 iOS TestFlight 测试" : "Join iOS TestFlight"}
              </div>
              <div className="tabular" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                Build {siteData.testFlightBuild} · {siteData.minIos}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              width: 30,
              height: 30,
              borderRadius: 999,
              border: "none",
              background: "var(--bg-soft)",
              color: "var(--ink-2)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={16} />
          </button>
        </div>

        {siteData.isMock && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 12,
              background: "#FFFBEB",
              border: "0.5px solid rgba(217, 119, 6, 0.25)",
              color: "#92400E",
              fontSize: 12.5,
              lineHeight: 1.5,
            }}
          >
            {zh
              ? "当前为测试占位模式（Mock）。正式提审后在 src/config/site.ts 填入真实 TestFlight 链接并切换 mode 为 live 即可上线。"
              : "Running in Mock preview mode. Replace testFlightUrl in src/config/site.ts and set mode to 'live' when ready."}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "6px 0" }}>
          <div
            style={{
              width: 196,
              height: 196,
              borderRadius: 18,
              border: "0.5px solid var(--border)",
              padding: 12,
              background: "#ffffff",
              boxShadow: "var(--shadow-sm)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {qrDataUrl ? (
              <img src={qrDataUrl} alt="TestFlight QR Code" style={{ width: "100%", height: "100%", borderRadius: 8 }} />
            ) : (
              <span style={{ fontSize: 12, color: "var(--ink-3)" }}>Generating…</span>
            )}
          </div>
          <div style={{ fontSize: 13, color: "var(--ink-2)", textAlign: "center" }}>
            {zh ? "使用 iPhone 相机扫码，打开 Apple TestFlight 安装" : "Scan with iPhone Camera to install via Apple TestFlight"}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "8px 10px 8px 12px",
            borderRadius: 12,
            background: "var(--bg-soft)",
            border: "0.5px solid var(--hairline)",
          }}
        >
          <span
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 12,
              fontFamily: "var(--font-mono)",
              color: "var(--ink-2)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {siteData.testFlightUrl}
          </span>
          <button type="button" onClick={() => void copyUrl()} className="pill-ghost" style={{ height: 28 }}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? (zh ? "已复制" : "Copied") : (zh ? "复制" : "Copy")}</span>
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <a
            href={siteData.testFlightUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-primary"
            style={{ flex: 1, height: 42 }}
          >
            <ExternalLink size={15} />
            <span>{zh ? "直接打开 TestFlight" : "Open TestFlight"}</span>
          </a>
        </div>
      </div>
    </div>
  );
}

export interface MockDmgModalProps {
  open: boolean;
  arch: "arm64" | "x64";
  onClose: () => void;
  lang: Lang;
  siteData: LiveSiteData;
}

export function MockDmgModal({ open, arch, onClose, lang, siteData }: MockDmgModalProps) {
  const zh = lang === "zh";
  const [downloaded, setDownloaded] = useState(false);
  if (!open) return null;

  const fileName = arch === "arm64" ? siteData.release.arm64FileName : siteData.release.x64FileName;
  const size = arch === "arm64" ? siteData.release.arm64Size : siteData.release.x64Size;
  const sha = arch === "arm64" ? siteData.release.arm64Sha256 : siteData.release.x64Sha256;

  const triggerTestDownload = () => {
    const content = [
      `3pace macOS Mock Installer Placeholder`,
      `Version: ${siteData.release.version}`,
      `Architecture: ${arch}`,
      `File: ${fileName}`,
      `Mode: mock (switch SITE_CONFIG.mode to "live" in src/config/site.ts for real DMG release assets)`,
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileName}.mock.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloaded(true);
    window.setTimeout(() => setDownloaded(false), 2000);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="bento-icon" style={{ width: 34, height: 34, borderRadius: 10 }}>
              <Download size={17} />
            </span>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700 }}>
                {zh ? "macOS 测试占位安装包" : "macOS Mock Installer Preview"}
              </div>
              <div className="tabular" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                {siteData.release.version} · {arch === "arm64" ? "Apple Silicon" : "Intel x64"} · {size}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              width: 30,
              height: 30,
              borderRadius: 999,
              border: "none",
              background: "var(--bg-soft)",
              color: "var(--ink-2)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={16} />
          </button>
        </div>

        <div
          style={{
            padding: "12px 14px",
            borderRadius: 14,
            background: "var(--bg-soft)",
            border: "0.5px solid var(--hairline)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12.5,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span style={{ color: "var(--ink-3)" }}>{zh ? "文件名" : "Filename"}</span>
            <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>{fileName}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span style={{ color: "var(--ink-3)" }}>{zh ? "系统要求" : "Requirement"}</span>
            <span>{siteData.release.minMacOs}</span>
          </div>
          {sha && (
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span style={{ color: "var(--ink-3)" }}>SHA-256</span>
              <span style={{ fontFamily: "var(--font-mono)", color: "var(--ink-2)" }}>
                {sha.slice(0, 16)}…
              </span>
            </div>
          )}
        </div>

        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5, color: "var(--ink-2)", lineHeight: 1.55 }}>
          <ShieldCheck size={16} style={{ color: "var(--online)", flexShrink: 0, marginTop: 2 }} />
          <span>
            {zh
              ? "当前站点处于 Mock 测试模式。正式发布后将 mode 改为 live，此处点击会直接触发 GitHub Releases 真实签名 .dmg 下载。"
              : "Previewing in Mock mode. Flip mode to 'live' in src/config/site.ts to download the signed GitHub Release .dmg directly."}
          </span>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={triggerTestDownload} className="btn btn-primary" style={{ flex: 1, height: 42 }}>
            {downloaded ? <Check size={15} /> : <Download size={15} />}
            <span>{downloaded ? (zh ? "已下载测试文件" : "Test File Downloaded") : (zh ? "下载占位测试文件" : "Download Mock File")}</span>
          </button>
          <button type="button" onClick={onClose} className="btn btn-secondary" style={{ height: 42 }}>
            {zh ? "关闭" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
