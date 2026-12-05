import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Download, Smartphone, Star } from "lucide-react";
import {
  SITE_CONFIG,
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useReveal } from "../hooks/useReveal.ts";
import { useLang } from "../i18n/useLang.ts";
import { ActArenaRouting } from "../components/ActArenaRouting.tsx";
import { ActCollaboration } from "../components/ActCollaboration.tsx";
import { ActMobileDuoRemote } from "../components/ActMobileDuoRemote.tsx";
import { ActOsApproval } from "../components/ActOsApproval.tsx";
import { ActSubscriptionsLocal } from "../components/ActSubscriptionsLocal.tsx";
import { ActWorkflowsMiniApps } from "../components/ActWorkflowsMiniApps.tsx";
import { AppleLogo, GitHubLogo } from "../components/BrandIcons.tsx";
import { MockDmgModal, TestFlightModal } from "../components/DownloadModals.tsx";
import { ProductStage } from "../components/ProductStage.tsx";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

export function HomePage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());
  const [arch, setArch] = useState<"arm64" | "x64">("arm64");
  const [tfOpen, setTfOpen] = useState(false);
  const [mockDmgOpen, setMockDmgOpen] = useState(false);
  const [inlineTfQr, setInlineTfQr] = useState("");
  const dlReveal = useReveal();

  useEffect(() => {
    document.title = zh ? "3pace — 多模型与真人团队的本地协作空间" : "3pace — Local-first workspace for humans & AI teams";
  }, [zh]);

  useEffect(() => {
    let active = true;
    void fetchLiveGitHubData(siteData).then((next) => {
      if (active) setSiteData(next);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(siteData.testFlightUrl, {
      width: 180,
      margin: 1,
      color: { dark: "#0B0C0F", light: "#FFFFFF" },
    }).then((url) => {
      if (active) setInlineTfQr(url);
    });
    return () => {
      active = false;
    };
  }, [siteData.testFlightUrl]);

  const handleDownloadMac = (selectedArch: "arm64" | "x64" = arch) => {
    setArch(selectedArch);
    if (siteData.isMock) {
      setMockDmgOpen(true);
      return;
    }
    const url = selectedArch === "arm64" ? siteData.release.arm64Url : siteData.release.x64Url;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <>
      <SiteHeader
        activePage="home"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
      />

      <main>
        {/* Hero Header */}
        <section className="hero">
          <div className="hero-aura" aria-hidden="true" />
          <div className="container">
            <div className="hero-eyebrow">
              <span className="hero-badge-tag">{siteData.release.version}</span>
              <span>
                {zh ? "macOS 桌面端 + iOS / iPhone Duo 伴侣端 · 本地优先" : "macOS Desktop + iOS / iPhone Duo Companion · Local-First"}
              </span>
            </div>

            <h1 className="hero-title">
              {zh ? (
                <>
                  让真人团队，与各自的 Agent
                  <br />
                  在同一张桌面并肩工作。
                </>
              ) : (
                <>
                  Humans and their AI agents,
                  <br />
                  working side by side locally.
                </>
              )}
            </h1>

            <p className="hero-subtitle">
              {zh
                ? "把你、队友以及各自的 Claude、ChatGPT、Gemini 拉进同一个加密项目空间。从多人协作、盲测榜单、自定义工作流与小程序，到 OS 级权限审批与 iPhone 远程操控，一站式全部在本地运转。"
                : "Bring teammates and their own Claude, ChatGPT, and Gemini agents into one encrypted local workspace—spanning P2P collaboration, Blind Arena leaderboards, workflows, MiniApps, OS approvals, and live iPhone remote control."}
            </p>

            <div className="hero-ctas">
              <button type="button" onClick={() => handleDownloadMac("arm64")} className="btn btn-primary">
                <AppleLogo size={16} />
                <span>{zh ? "下载 macOS 版 (.dmg)" : "Download for macOS (.dmg)"}</span>
              </button>

              <button type="button" onClick={() => setTfOpen(true)} className="btn btn-secondary">
                <Smartphone size={16} />
                <span>{zh ? "加入 iOS TestFlight" : "Join iOS TestFlight"}</span>
              </button>

              <a
                href={SITE_CONFIG.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary tabular"
              >
                <GitHubLogo size={15} />
                <Star size={14} fill="currentColor" style={{ color: "#EAB308" }} />
                <span>{siteData.stars.toLocaleString()}</span>
              </a>
            </div>

            <div className="hero-meta tabular">
              <span>{siteData.release.minMacOs}</span>
              <span className="hero-meta-dot" />
              <span>{siteData.minIos}</span>
              <span className="hero-meta-dot" />
              <span>{zh ? "零中间商抽成 · 数据全存本机" : "Zero Markup · 100% Local Data"}</span>
            </div>
          </div>
        </section>

        {/* Act 1: Scroll-Unfolding Self-Playing macOS Desktop Theater + Capability Ribbon */}
        <ProductStage lang={lang} />

        <div className="chapter-divider" />

        {/* Act 2: Humans + Multi-Model P2P Collaboration Topology */}
        <ActCollaboration lang={lang} />

        <div className="chapter-divider" />

        {/* Act 3: Smart Routing + Blind Arena 3D Reveal + Private Leaderboard */}
        <ActArenaRouting lang={lang} />

        <div className="chapter-divider" />

        {/* Act 4: Custom Workflows + Generated MiniApps + Scheduled Plans & Reminders */}
        <ActWorkflowsMiniApps lang={lang} />

        <div className="chapter-divider" />

        {/* Act 5: OS-Level Execution + Local Permission Shield + Phone Approval */}
        <ActOsApproval lang={lang} />

        <div className="chapter-divider" />

        {/* Act 6: Cross-Device Companion + iPhone Duo Right-Rail + Mac Remote Control */}
        <ActMobileDuoRemote lang={lang} />

        <div className="chapter-divider" />

        {/* Act 7: Unified Subscriptions + 95%+ Prefix Cache + Local-First Architecture */}
        <ActSubscriptionsLocal lang={lang} />

        <div className="chapter-divider" />

        {/* Download Section: macOS DMG + iOS TestFlight */}
        <section id="download" className="chapter">
          <div ref={dlReveal.ref} className={`container reveal-block ${dlReveal.visible ? "is-visible" : ""}`}>
            <div className="section-head">
              <div className="section-kicker">{zh ? "立即开始" : "GET 3PACE"}</div>
              <h2 className="section-title">
                {zh ? "桌面端承载算力与数据，手机端随时随地接管。" : "Your Mac powers the work. Your iPhone keeps you in flow."}
              </h2>
            </div>

            <div className="download-grid">
              {/* macOS DMG Card */}
              <div className="dl-card interactive-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span className="bento-icon"><AppleLogo size={19} /></span>
                    <div>
                      <div style={{ fontSize: 19, fontWeight: 720, letterSpacing: "-0.02em" }}>
                        3pace for macOS
                      </div>
                      <div className="tabular" style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
                        {siteData.release.version} · {siteData.release.releasedAt} · {siteData.release.minMacOs}
                      </div>
                    </div>
                  </div>
                  {siteData.isMock && (
                    <span
                      style={{
                        padding: "3px 9px",
                        borderRadius: 999,
                        background: "var(--bg-soft)",
                        border: "0.5px solid var(--border)",
                        fontSize: 11,
                        fontWeight: 640,
                        color: "var(--ink-2)",
                      }}
                    >
                      Mock
                    </span>
                  )}
                </div>

                <div className="arch-switch" role="group" aria-label="Architecture">
                  <button
                    type="button"
                    onClick={() => setArch("arm64")}
                    className={`arch-btn ${arch === "arm64" ? "is-active" : ""}`}
                  >
                    Apple Silicon (M1–M4)
                  </button>
                  <button
                    type="button"
                    onClick={() => setArch("x64")}
                    className={`arch-btn ${arch === "x64" ? "is-active" : ""}`}
                  >
                    Intel (x64)
                  </button>
                </div>

                <div
                  style={{
                    padding: "12px 14px",
                    borderRadius: 14,
                    background: "var(--bg-soft)",
                    border: "0.5px solid var(--hairline)",
                    fontSize: 12.5,
                    display: "flex",
                    flexDirection: "column",
                    gap: 5,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ color: "var(--ink-3)" }}>{zh ? "安装包" : "Package"}</span>
                    <span style={{ fontFamily: "var(--font-mono)", fontWeight: 600 }}>
                      {arch === "arm64" ? siteData.release.arm64FileName : siteData.release.x64FileName}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ color: "var(--ink-3)" }}>{zh ? "体积" : "Size"}</span>
                    <span className="tabular">
                      {arch === "arm64" ? siteData.release.arm64Size : siteData.release.x64Size}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadMac(arch)}
                  className="btn btn-primary"
                  style={{ width: "100%" }}
                >
                  <Download size={16} />
                  <span>
                    {zh
                      ? `下载 .dmg（${arch === "arm64" ? "Apple Silicon" : "Intel"}）`
                      : `Download .dmg (${arch === "arm64" ? "Apple Silicon" : "Intel"})`}
                  </span>
                </button>
              </div>

              {/* iOS TestFlight Card */}
              <div className="dl-card interactive-card">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span className="bento-icon"><Smartphone size={19} /></span>
                    <div>
                      <div style={{ fontSize: 19, fontWeight: 720, letterSpacing: "-0.02em" }}>
                        3pace for iOS
                      </div>
                      <div className="tabular" style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
                        TestFlight · Build {siteData.testFlightBuild} · {siteData.minIos}
                      </div>
                    </div>
                  </div>
                  {siteData.isMock && (
                    <span
                      style={{
                        padding: "3px 9px",
                        borderRadius: 999,
                        background: "var(--bg-soft)",
                        border: "0.5px solid var(--border)",
                        fontSize: 11,
                        fontWeight: 640,
                        color: "var(--ink-2)",
                      }}
                    >
                      Mock
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                  <div
                    style={{
                      width: 108,
                      height: 108,
                      borderRadius: 16,
                      border: "0.5px solid var(--border)",
                      padding: 7,
                      background: "#ffffff",
                      flexShrink: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {inlineTfQr ? (
                      <img src={inlineTfQr} alt="TestFlight QR" style={{ width: "100%", height: "100%", borderRadius: 6 }} />
                    ) : (
                      <span style={{ fontSize: 11, color: "var(--ink-3)" }}>QR…</span>
                    )}
                  </div>
                  <div style={{ fontSize: 13.5, color: "var(--ink-2)", lineHeight: 1.65 }}>
                    <div>1. {zh ? "在 iPhone 安装 Apple TestFlight" : "Install Apple TestFlight on iPhone"}</div>
                    <div>2. {zh ? "扫码或点击下方按钮加入测试" : "Scan QR or tap below to join beta"}</div>
                    <div>3. {zh ? "扫描 Mac 端配对码即可加密直连" : "Scan Mac pairing QR to connect privately"}</div>
                  </div>
                </div>

                <button type="button" onClick={() => setTfOpen(true)} className="btn btn-secondary" style={{ width: "100%", marginTop: "auto" }}>
                  <Smartphone size={16} />
                  <span>{zh ? "打开 TestFlight 链接与二维码" : "Open TestFlight Link & QR"}</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter lang={lang} />

      <TestFlightModal open={tfOpen} onClose={() => setTfOpen(false)} lang={lang} siteData={siteData} />
      <MockDmgModal open={mockDmgOpen} arch={arch} onClose={() => setMockDmgOpen(false)} lang={lang} siteData={siteData} />
    </>
  );
}
