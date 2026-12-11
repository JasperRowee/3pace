import { useEffect, useState } from "react";
import QRCode from "qrcode";
import {
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  QrCode,
  Smartphone,
  Star,
} from "lucide-react";
import { AppleLogo, GitHubLogo } from "../components/BrandIcons.tsx";
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";

interface DesktopFinaleProps {
  lang: Lang;
  siteData: LiveSiteData;
  arch: "arm64" | "x64";
  onChangeArch: (arch: "arm64" | "x64") => void;
  onDownloadMac: (arch?: "arm64" | "x64") => void;
  onOpenTestFlight: () => void;
}

export function DesktopFinale({
  lang,
  siteData,
  arch,
  onChangeArch,
  onDownloadMac,
  onOpenTestFlight,
}: DesktopFinaleProps) {
  const zh = lang === "zh";
  const reveal = useReveal(0.14);

  const [platform, setPlatform] = useState<"macos" | "ios">("macos");
  const [showQr, setShowQr] = useState(false);
  const [qrUrl, setQrUrl] = useState("");

  useEffect(() => {
    if (!showQr || qrUrl) return;
    let active = true;
    void QRCode.toDataURL(siteData.testFlightUrl, {
      width: 240,
      margin: 1,
      color: { dark: "#0B0C0F", light: "#FFFFFF" },
    }).then((url) => {
      if (active) setQrUrl(url);
    });
    return () => {
      active = false;
    };
  }, [showQr, qrUrl, siteData.testFlightUrl]);

  const fileName =
    arch === "arm64" ? siteData.release.arm64FileName : siteData.release.x64FileName;
  const fileSize =
    arch === "arm64" ? siteData.release.arm64Size : siteData.release.x64Size;
  const shaSnippet =
    (arch === "arm64" ? siteData.release.arm64Sha256 : siteData.release.x64Sha256).slice(0, 12);

  return (
    <section id="download" className="dk-finale">
      <div
        ref={reveal.ref}
        className={`dk-shell dk-finale-inner dk-reveal ${reveal.visible ? "is-in" : ""}`}
      >
        <div className="dk-finale-hairline" aria-hidden="true" />

        <span className="dk-act-index tabular">FINALE / READY ON YOUR DESK</span>

        <h2 className="dk-finale-title">
          <span className="dk-finale-line-1">
            {zh ? "桌面承载算力，" : "Desktop power."}
          </span>
          <span className="dk-finale-line-2">
            {zh ? "手机随时接管。" : "Pocket control."}
          </span>
        </h2>

        <p className="dk-finale-sub">
          {zh
            ? "在 Mac 本地安静运行所有模型、编辑器与版本快照；出门时打开 iPhone 端到端加密接管审批与对话。"
            : "Run models, editors, and snapshots quietly on your Mac; pick up approvals and voice briefs from iPhone over encrypted P2P."}
        </p>

        {/* Clean Frameless Segmented Platform Switcher */}
        <div className="dk-finale-seg" role="tablist" aria-label={zh ? "选择下载平台" : "Platform"}>
          <button
            type="button"
            role="tab"
            aria-selected={platform === "macos"}
            onClick={() => setPlatform("macos")}
            className={`dk-seg-tab ${platform === "macos" ? "is-active" : ""}`}
          >
            <AppleLogo size={15} />
            <span>{zh ? "macOS 桌面端" : "macOS Desktop"}</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={platform === "ios"}
            onClick={() => setPlatform("ios")}
            className={`dk-seg-tab ${platform === "ios" ? "is-active" : ""}`}
          >
            <Smartphone size={15} />
            <span>iOS TestFlight</span>
          </button>
        </div>

        {/* Active Download Stage — Zero Heavy Boxes */}
        <div className="dk-finale-stage" role="tabpanel">
          {platform === "macos" ? (
            <>
              <button
                type="button"
                onClick={() => onDownloadMac(arch)}
                className="dk-finale-cta"
              >
                <Download size={17} />
                <span>
                  {zh ? "下载 3pace for macOS (.dmg)" : "Download 3pace for macOS (.dmg)"}
                </span>
              </button>

              <div className="dk-arch-line" role="group" aria-label={zh ? "芯片架构" : "CPU Architecture"}>
                <button
                  type="button"
                  onClick={() => onChangeArch("arm64")}
                  aria-pressed={arch === "arm64"}
                  className={`dk-arch-opt ${arch === "arm64" ? "is-active" : ""}`}
                >
                  Apple Silicon (M1–M4)
                </button>
                <span className="dk-arch-slash" aria-hidden="true">/</span>
                <button
                  type="button"
                  onClick={() => onChangeArch("x64")}
                  aria-pressed={arch === "x64"}
                  className={`dk-arch-opt ${arch === "x64" ? "is-active" : ""}`}
                >
                  Intel (x64)
                </button>
              </div>

              <div className="dk-file-line tabular">
                <code>{fileName}</code>
                <span aria-hidden="true">·</span>
                <span>{fileSize}</span>
                {shaSnippet && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>sha256:{shaSnippet}…</span>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onOpenTestFlight}
                className="dk-finale-cta"
              >
                <ExternalLink size={17} />
                <span>{zh ? "打开 Apple TestFlight" : "Open Apple TestFlight"}</span>
              </button>

              <div className="dk-file-line tabular">
                <span>TestFlight · Build {siteData.testFlightBuild}</span>
                <span aria-hidden="true">·</span>
                <span>{siteData.minIos}</span>
              </div>

              <button
                type="button"
                onClick={() => setShowQr((prev) => !prev)}
                aria-expanded={showQr}
                className="dk-qr-trigger"
              >
                <QrCode size={15} />
                <span>
                  {showQr
                    ? zh
                      ? "收起扫码二维码"
                      : "Hide QR Code"
                    : zh
                      ? "展开 iPhone 扫码二维码与 3 步配对"
                      : "Show iPhone QR Code & 3-Step Pairing"}
                </span>
                {showQr ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>

              {showQr && (
                <div className="dk-qr-panel">
                  <div className="dk-qr-box">
                    {qrUrl ? (
                      <img
                        src={qrUrl}
                        alt={zh ? "Apple TestFlight 扫码二维码" : "Apple TestFlight QR Code"}
                      />
                    ) : (
                      <span className="dk-qr-loading">{zh ? "生成中…" : "Generating…"}</span>
                    )}
                  </div>

                  <ol className="dk-qr-steps">
                    <li>
                      <span className="tabular">01</span>
                      <span>
                        {zh
                          ? "在 iPhone 上安装 Apple TestFlight 客户端"
                          : "Install Apple TestFlight on your iPhone"}
                      </span>
                    </li>
                    <li>
                      <span className="tabular">02</span>
                      <span>
                        {zh
                          ? "相机扫描左侧二维码或点击上方按钮加入内测"
                          : "Scan the QR code or click above to join the beta"}
                      </span>
                    </li>
                    <li>
                      <span className="tabular">03</span>
                      <span>
                        {zh
                          ? "扫描 Mac 端配对码，瞬间建立 Iroh E2EE 点对点直连"
                          : "Scan your Mac pairing QR to establish Iroh E2EE direct sync"}
                      </span>
                    </li>
                  </ol>
                </div>
              )}
            </>
          )}
        </div>

        {/* Quiet Open-Source Metadata Line */}
        <div className="dk-finale-meta tabular">
          <a
            href={SITE_CONFIG.githubUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="dk-finale-gh"
          >
            <GitHubLogo size={14.5} />
            <Star size={13} fill="currentColor" style={{ color: "#EAB308" }} />
            <span>{siteData.stars.toLocaleString()}</span>
          </a>
          <span className="dk-dot-sep" aria-hidden="true" />
          <span>{siteData.release.version}</span>
          <span className="dk-dot-sep" aria-hidden="true" />
          <span>
            {siteData.release.minMacOs} · {siteData.minIos}
          </span>
          <span className="dk-dot-sep" aria-hidden="true" />
          <span>{zh ? "MIT 开源 · 本地优先" : "MIT Open Source · Local-First"}</span>
        </div>
      </div>
    </section>
  );
}
