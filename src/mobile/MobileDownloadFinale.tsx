import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  QrCode,
  Star,
} from "lucide-react";
import { AppleLogo, GitHubLogo } from "../components/BrandIcons.tsx";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import type { Lang } from "../i18n/useLang.ts";

interface MobileDownloadFinaleProps {
  lang: Lang;
  siteData: LiveSiteData;
  arch: "arm64" | "x64";
  onChangeArch: (arch: "arm64" | "x64") => void;
  onDownloadMac: (arch?: "arm64" | "x64") => void;
  onOpenTestFlight: () => void;
}

export function MobileDownloadFinale({
  lang,
  siteData,
  arch,
  onChangeArch,
  onDownloadMac,
  onOpenTestFlight,
}: MobileDownloadFinaleProps) {
  const zh = lang === "zh";
  const [showQr, setShowQr] = useState(false);
  const [showMac, setShowMac] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");

  useEffect(() => {
    if (!showQr || qrDataUrl) return;
    let active = true;
    void QRCode.toDataURL(siteData.testFlightUrl, {
      width: 260,
      margin: 1,
      color: { dark: "#0B0C0F", light: "#FFFFFF" },
    }).then((url) => {
      if (active) setQrDataUrl(url);
    });
    return () => {
      active = false;
    };
  }, [showQr, qrDataUrl, siteData.testFlightUrl]);

  const fileName =
    arch === "arm64" ? siteData.release.arm64FileName : siteData.release.x64FileName;
  const fileSize =
    arch === "arm64" ? siteData.release.arm64Size : siteData.release.x64Size;

  return (
    <section id="download" className="mb-finale">
      <div className="mb-finale-rule" aria-hidden="true" />

      <div className="mb-act-meta">
        <span className="mb-act-dot" aria-hidden="true" />
        <span>06 · {zh ? "立即体验 3PACE" : "GET 3PACE"}</span>
      </div>

      <h2 className="mb-finale-title">
        {zh ? "桌面承载算力，" : "Desktop power."}
        <span className="mb-act-title-dim" style={{ display: "block", marginTop: 2 }}>
          {zh ? "手机随时接管。" : "Pocket control."}
        </span>
      </h2>

      <p className="mb-finale-sub">
        {zh
          ? "先在 iPhone 安装伴侣端，回到 Mac 扫码配对，即刻建立零云端 E2EE 工作空间。"
          : "Install the iOS companion now, then scan your Mac pairing QR for encrypted local-first sync."}
      </p>

      {/* Primary iOS TestFlight CTA */}
      <button
        type="button"
        onClick={onOpenTestFlight}
        className="mb-cta-primary mb-tap"
      >
        <ExternalLink size={18} />
        <span>{zh ? "打开 Apple TestFlight" : "Open Apple TestFlight"}</span>
      </button>

      <div className="mb-finale-meta mb-tabular">
        TestFlight · Build {siteData.testFlightBuild} · {siteData.minIos}
      </div>

      {/* Expandable QR Drawer for Another Device */}
      <button
        type="button"
        onClick={() => setShowQr((v) => !v)}
        aria-expanded={showQr}
        className="mb-qr-toggle mb-tap"
      >
        <QrCode size={16} />
        <span>
          {showQr
            ? zh
              ? "收起扫码二维码"
              : "Hide QR code"
            : zh
              ? "给另一台设备扫码"
              : "Scan on another device"}
        </span>
        {showQr ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>

      {showQr && (
        <div className="mb-qr-box">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={zh ? "Apple TestFlight 二维码" : "Apple TestFlight QR Code"}
              className="mb-qr-img"
            />
          ) : (
            <div style={{ fontSize: 13, color: "#7c828f", padding: "24px 0" }}>
              {zh ? "正在生成二维码…" : "Generating QR…"}
            </div>
          )}

          <ol className="mb-qr-steps">
            <li>
              <span className="mb-mono" style={{ fontWeight: 700, color: "#838996" }}>01</span>
              <span>
                {zh ? "在 iPhone 上安装 Apple TestFlight" : "Install Apple TestFlight on iPhone"}
              </span>
            </li>
            <li>
              <span className="mb-mono" style={{ fontWeight: 700, color: "#838996" }}>02</span>
              <span>
                {zh ? "扫描二维码加入 3pace 公开测试" : "Scan QR to join the 3pace beta"}
              </span>
            </li>
            <li>
              <span className="mb-mono" style={{ fontWeight: 700, color: "#838996" }}>03</span>
              <span>
                {zh ? "与本机 Mac 扫码建立 Iroh E2EE 直连" : "Pair with your Mac over Iroh E2EE"}
              </span>
            </li>
          </ol>
        </div>
      )}

      {/* Lightweight Switch to macOS .dmg */}
      <button
        type="button"
        onClick={() => setShowMac((v) => !v)}
        aria-expanded={showMac}
        className="mb-qr-toggle mb-tap"
        style={{ marginTop: 10, background: "#FFFFFF" }}
      >
        <AppleLogo size={15} />
        <span>
          {showMac
            ? zh
              ? "收起 macOS (.dmg) 下载"
              : "Hide macOS (.dmg) options"
            : zh
              ? "查看 macOS 桌面端 (.dmg)"
              : "Switch to macOS Desktop (.dmg)"}
        </span>
        {showMac ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>

      {showMac && (
        <div className="mb-mac-panel">
          <div style={{ fontSize: 15, fontWeight: 700, color: "#0B0C0F" }}>
            {zh ? "选择你的 Mac 芯片架构" : "Choose your Mac architecture"}
          </div>

          <div className="mb-arch-seg" role="group" aria-label={zh ? "芯片架构" : "CPU Architecture"}>
            <button
              type="button"
              onClick={() => onChangeArch("arm64")}
              aria-pressed={arch === "arm64"}
              className={`mb-arch-pill mb-tap ${arch === "arm64" ? "is-active" : ""}`}
            >
              Apple Silicon
            </button>
            <button
              type="button"
              onClick={() => onChangeArch("x64")}
              aria-pressed={arch === "x64"}
              className={`mb-arch-pill mb-tap ${arch === "x64" ? "is-active" : ""}`}
            >
              Intel (x64)
            </button>
          </div>

          <button
            type="button"
            onClick={() => onDownloadMac(arch)}
            className="mb-mini-btn is-solid mb-tap"
            style={{ width: "100%", minHeight: 48 }}
          >
            <Download size={16} />
            <span>
              {zh ? "下载 macOS 安装包 (.dmg)" : "Download macOS (.dmg)"}
            </span>
          </button>

          <div
            className="mb-mono mb-tabular"
            style={{
              marginTop: 10,
              fontSize: 12,
              color: "#6b7180",
              textAlign: "center",
              wordBreak: "break-all",
            }}
          >
            {fileName} · {fileSize} · {siteData.release.minMacOs}
          </div>
        </div>
      )}

      {/* Minimal Open-Source Metadata Footer Strip */}
      <div className="mb-oss-foot mb-tabular">
        <a
          href={SITE_CONFIG.githubUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mb-oss-link"
        >
          <GitHubLogo size={15} />
          <Star size={13.5} fill="currentColor" style={{ color: "#EAB308" }} />
          <span>{siteData.stars.toLocaleString()}</span>
        </a>
        <span>·</span>
        <span>{siteData.release.version}</span>
        <span>·</span>
        <span>{zh ? "MIT 本地优先" : "MIT Local-First"}</span>
      </div>
    </section>
  );
}
