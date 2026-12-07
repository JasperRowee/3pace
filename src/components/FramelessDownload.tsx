import "../styles/frameless-dark-dl.css";
import { useEffect, useRef, useState } from "react";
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
import { SITE_CONFIG, type LiveSiteData } from "../config/site.ts";
import { useIsMobile } from "../hooks/useIsMobile.ts";
import { useReveal } from "../hooks/useReveal.ts";
import type { Lang } from "../i18n/useLang.ts";
import { AppleLogo, GitHubLogo } from "./BrandIcons.tsx";

export interface FramelessDownloadProps {
  lang: Lang;
  siteData: LiveSiteData;
  arch: "arm64" | "x64";
  onChangeArch: (arch: "arm64" | "x64") => void;
  onDownloadMac: (arch: "arm64" | "x64") => void;
  onOpenTestFlight: () => void;
}

export function FramelessDownload({
  lang,
  siteData,
  arch,
  onChangeArch,
  onDownloadMac,
  onOpenTestFlight,
}: FramelessDownloadProps) {
  const zh = lang === "zh";
  const isMobile = useIsMobile(768);
  const reveal = useReveal(0.14);

  const [platform, setPlatform] = useState<"macos" | "ios">(() => {
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches) {
      return "ios";
    }
    return "macos";
  });
  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const prevMobileRef = useRef(isMobile);

  useEffect(() => {
    if (prevMobileRef.current !== isMobile) {
      prevMobileRef.current = isMobile;
      setPlatform(isMobile ? "ios" : "macos");
      setShowQr(false);
    }
  }, [isMobile]);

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
    <section id="download" className="fd-section">
      <div className="container">
        <div className="fd-top-rule" aria-hidden="true" />

        <div
          ref={reveal.ref}
          className={`fd-inner choreo-group ${reveal.visible ? "is-in" : ""}`}
        >
          <div className="fd-kicker st-1">{zh ? "立即开始" : "GET 3PACE"}</div>

          <h2 className="fd-title st-2">
            {zh ? "桌面承载算力，手机随时接管。" : "Desktop power. Pocket control."}
          </h2>

          <p className="fd-subtitle st-3">
            {zh
              ? "在 Mac 本地安静运行所有模型与数据，出门时用 iPhone 端到端加密随时审批与对话。"
              : "Run every model and store every file locally on Mac, and stay in flow from iPhone over encrypted P2P."}
          </p>

          {/* Desktop: dual-platform segmented switcher */}
          {!isMobile && (
            <div
              className="fd-seg st-3"
              role="tablist"
              aria-label={zh ? "选择下载平台" : "Select platform"}
            >
              <button
                type="button"
                role="tab"
                aria-selected={platform === "macos"}
                onClick={() => setPlatform("macos")}
                className={`fd-seg-btn ${platform === "macos" ? "is-active" : ""}`}
              >
                <AppleLogo size={15} />
                <span>{zh ? "macOS 桌面端" : "macOS Desktop"}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={platform === "ios"}
                onClick={() => setPlatform("ios")}
                className={`fd-seg-btn ${platform === "ios" ? "is-active" : ""}`}
              >
                <Smartphone size={15} />
                <span>{zh ? "iOS 伴侣端" : "iOS Companion"}</span>
              </button>
            </div>
          )}

          {/* Active platform panel (Zero card box) */}
          <div className="fd-stage st-4" role="tabpanel">
            {platform === "macos" ? (
              <>
                <button
                  type="button"
                  onClick={() => onDownloadMac(arch)}
                  className="fd-primary-cta"
                >
                  <Download size={17} />
                  <span>
                    {zh
                      ? "下载 3pace for macOS (.dmg)"
                      : "Download 3pace for macOS (.dmg)"}
                  </span>
                </button>

                <div
                  className="fd-arch-row"
                  role="group"
                  aria-label={zh ? "芯片架构" : "CPU Architecture"}
                >
                  <button
                    type="button"
                    onClick={() => onChangeArch("arm64")}
                    aria-pressed={arch === "arm64"}
                    className={`fd-arch-btn ${arch === "arm64" ? "is-active" : ""}`}
                  >
                    Apple Silicon (M1–M4)
                  </button>
                  <span className="fd-arch-sep" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onChangeArch("x64")}
                    aria-pressed={arch === "x64"}
                    className={`fd-arch-btn ${arch === "x64" ? "is-active" : ""}`}
                  >
                    Intel (x64)
                  </button>
                </div>

                <div className="fd-file-meta tabular">
                  <span className="fd-file-name">{fileName}</span>
                  <span aria-hidden="true">·</span>
                  <span>{fileSize}</span>
                  {siteData.isMock && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Mock Preview</span>
                    </>
                  )}
                </div>

                {isMobile && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlatform("ios");
                      setShowQr(false);
                    }}
                    className="fd-mobile-switch"
                  >
                    <Smartphone size={15} />
                    <span>
                      {zh ? "返回 iOS TestFlight 下载" : "Back to iOS TestFlight"}
                    </span>
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onOpenTestFlight}
                  className="fd-primary-cta"
                >
                  <ExternalLink size={17} />
                  <span>
                    {zh ? "打开 Apple TestFlight" : "Open Apple TestFlight"}
                  </span>
                </button>

                <div className="fd-ios-meta tabular">
                  TestFlight · Build {siteData.testFlightBuild} · {siteData.minIos}
                </div>

                <button
                  type="button"
                  onClick={() => setShowQr((prev) => !prev)}
                  aria-expanded={showQr}
                  className={isMobile ? "fd-qr-light-link" : "fd-qr-toggle"}
                >
                  <QrCode size={15} />
                  <span>
                    {isMobile
                      ? showQr
                        ? zh
                          ? "收起二维码"
                          : "Hide QR code"
                        : zh
                          ? "给另一台设备扫码"
                          : "Scan on another device"
                      : showQr
                        ? zh
                          ? "收起扫码二维码"
                          : "Hide QR Code"
                        : zh
                          ? "显示扫码二维码"
                          : "Show QR Code"}
                  </span>
                  {showQr ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                {showQr && (
                  <div className="fd-qr-drawer">
                    <div className="fd-qr-frame">
                      {qrDataUrl ? (
                        <img
                          src={qrDataUrl}
                          alt={
                            zh
                              ? "Apple TestFlight 二维码"
                              : "Apple TestFlight QR Code"
                          }
                        />
                      ) : (
                        <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
                          {zh ? "生成中…" : "Generating…"}
                        </span>
                      )}
                    </div>

                    <ol className="fd-qr-steps">
                      <li className="fd-qr-step">
                        <span className="fd-qr-step-num">01</span>
                        <span>
                          {zh
                            ? "在 iPhone 上安装 Apple TestFlight 应用"
                            : "Install Apple TestFlight on your iPhone"}
                        </span>
                      </li>
                      <li className="fd-qr-step">
                        <span className="fd-qr-step-num">02</span>
                        <span>
                          {zh
                            ? "使用相机扫描二维码或直接打开上方链接加入测试"
                            : "Scan this QR code or tap the button above to join"}
                        </span>
                      </li>
                      <li className="fd-qr-step">
                        <span className="fd-qr-step-num">03</span>
                        <span>
                          {zh
                            ? "扫描 Mac 端配对码即可建立 Iroh 端到端加密直连"
                            : "Scan your Mac pairing QR for encrypted Iroh P2P sync"}
                        </span>
                      </li>
                    </ol>
                  </div>
                )}

                {isMobile && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlatform("macos");
                      setShowQr(false);
                    }}
                    className="fd-mobile-switch"
                  >
                    <AppleLogo size={14} />
                    <span>
                      {zh
                        ? "查看 macOS 桌面端 (.dmg) 下载"
                        : "View macOS Desktop (.dmg)"}
                    </span>
                  </button>
                )}
              </>
            )}
          </div>

          {/* Bottom minimal open-source metadata line */}
          <div className="fd-meta-bar tabular">
            <a
              href={SITE_CONFIG.githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="fd-gh-link"
            >
              <GitHubLogo size={15} />
              <Star size={14} fill="currentColor" style={{ color: "#EAB308" }} />
              <span>{siteData.stars.toLocaleString()}</span>
            </a>

            <span className="fd-meta-dot" aria-hidden="true" />
            <span className="fd-meta-item">{siteData.release.version}</span>

            <span className="fd-meta-dot" aria-hidden="true" />
            <span className="fd-meta-item">
              {siteData.release.minMacOs} · {siteData.minIos}
            </span>

            <span className="fd-meta-dot" aria-hidden="true" />
            <span className="fd-meta-item">
              {zh ? "MIT 本地优先" : "MIT Local-First"}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
