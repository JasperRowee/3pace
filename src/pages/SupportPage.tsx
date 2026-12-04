import { useEffect, useState } from "react";
import { Mail, MessageSquareWarning, ShieldCheck } from "lucide-react";
import { SITE_CONFIG, fetchLiveGitHubData, getInitialSiteData, type LiveSiteData } from "../config/site.ts";
import { useLang } from "../i18n/useLang.ts";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

export function SupportPage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());

  useEffect(() => {
    document.title = zh ? "技术支持 — 3pace" : "Support — 3pace";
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

  return (
    <>
      <SiteHeader
        activePage="support"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
      />

      <main className="legal-wrap">
        <article className="legal-card legal-prose">
          <h1>{zh ? "技术支持与常见问题" : "Support & FAQ"}</h1>
          <div className="legal-meta">
            {zh ? "适用于 3pace macOS 与 iOS（TestFlight / App Store）用户" : "For 3pace macOS & iOS (TestFlight / App Store) users"}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, margin: "24px 0 10px" }}>
            <a
              href={`mailto:${SITE_CONFIG.contactEmail}`}
              style={{
                padding: 16,
                borderRadius: 16,
                border: "0.5px solid var(--border)",
                background: "var(--bg-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <Mail size={18} />
              <strong style={{ fontSize: 14.5 }}>{zh ? "邮件支持" : "Email Support"}</strong>
              <span style={{ fontSize: 13, color: "var(--ink-2)" }}>{SITE_CONFIG.contactEmail}</span>
            </a>

            <a
              href={`${SITE_CONFIG.githubUrl}/issues`}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: 16,
                borderRadius: 16,
                border: "0.5px solid var(--border)",
                background: "var(--bg-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <MessageSquareWarning size={18} />
              <strong style={{ fontSize: 14.5 }}>{zh ? "问题反馈（GitHub）" : "Report an Issue"}</strong>
              <span style={{ fontSize: 13, color: "var(--ink-2)" }}>{SITE_CONFIG.githubRepo}</span>
            </a>

            <a
              href="./privacy.html"
              style={{
                padding: 16,
                borderRadius: 16,
                border: "0.5px solid var(--border)",
                background: "var(--bg-soft)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <ShieldCheck size={18} />
              <strong style={{ fontSize: 14.5 }}>{zh ? "隐私政策" : "Privacy Policy"}</strong>
              <span style={{ fontSize: 13, color: "var(--ink-2)" }}>{zh ? "查看权限与本地数据说明" : "Permissions & local-first guarantees"}</span>
            </a>
          </div>

          <h2>{zh ? "1. 如何将 iPhone 配对到我的 Mac？" : "1. How do I pair my iPhone with my Mac?"}</h2>
          <p>
            {zh
              ? "在 Mac 打开 3pace 桌面端，进入「设置 → 手机连接」展示配对二维码；在 iPhone 打开 3pace 扫码即可建立加密直连。出门在外可开启内置 Tailscale 自动重连。"
              : "Open 3pace on your Mac, go to Settings → Mobile Connect to display your pairing QR code, and scan it with 3pace on iPhone. Enable embedded Tailscale to stay connected outside your local Wi-Fi."}
          </p>

          <h2>{zh ? "2. 为什么需要本地网络 / 相机 / 辅助功能权限？" : "2. Why does 3pace request Local Network, Camera, or Accessibility?"}</h2>
          <p>
            {zh
              ? "相机仅用于扫描配对码与好友名片码；本地网络用于局域网内极速直连你的 Mac；macOS 辅助功能与屏幕录制仅在你主动开启「远程控制 Mac」时需要。"
              : "Camera is strictly for scanning QR pairing/friend codes; Local Network discovers your Mac on Wi-Fi; macOS Accessibility & Screen Recording are optional and only needed when you turn on Remote Control."}
          </p>

          <h2>{zh ? "3. 如何完全清除我的数据？" : "3. How do I erase all my data?"}</h2>
          <p>
            {zh
              ? "3pace 没有云端账号。在 Mac 删除 ~/.3pace 文件夹并在 iPhone 卸载 App 即可彻底清除所有数据与缓存。"
              : "3pace has no cloud account. Delete ~/.3pace on your Mac and uninstall the iOS app to wipe all data permanently."}
          </p>
        </article>
      </main>

      <SiteFooter lang={lang} />
    </>
  );
}
