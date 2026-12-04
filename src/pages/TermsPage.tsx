import { useEffect, useState } from "react";
import { SITE_CONFIG, fetchLiveGitHubData, getInitialSiteData, type LiveSiteData } from "../config/site.ts";
import { useLang } from "../i18n/useLang.ts";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

export function TermsPage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());

  useEffect(() => {
    document.title = zh ? "使用条款 — 3pace" : "Terms of Use — 3pace";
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
        activePage="terms"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
      />

      <main className="legal-wrap">
        <article className="legal-card legal-prose">
          {zh ? (
            <>
              <h1>使用条款</h1>
              <div className="legal-meta">更新日期：{SITE_CONFIG.privacyUpdatedAtZh}</div>
              <h2>1. 软件许可</h2>
              <p>3pace 是面向个人与小团队的本地优先 AI 协同软件。下载或使用 3pace（macOS 桌面端与 iOS 伴侣端），即表示你同意遵守本条款及对应的开源协议。</p>
              <h2>2. 第三方 AI 服务</h2>
              <p>3pace 仅作为本机客户端调用你自行登录或配置密钥的第三方 AI 模型服务（例如 Anthropic、OpenAI、Google）。你应遵守各模型服务商的使用规范与配额政策，并自行承担相关费用。</p>
              <h2>3. 本地数据与安全责任</h2>
              <p>你的所有数据保存在你自己的 Mac 与 iPhone 上。请妥善保管设备解锁密码、配对二维码与 API 密钥，并定期备份 <code>~/.3pace</code> 目录。</p>
              <h2>4. 免责声明</h2>
              <p>AI 模型生成的内容与自动化任务结果仅供参考。在执行文件修改、命令行操作或远程控制 Mac 之前，请自行复核操作风险。3pace 按「现状」提供，不对间接损失承担赔偿责任。</p>
              <h2>5. 联系方式</h2>
              <p>
                如有任何条款问题，请联系 <a href={`mailto:${SITE_CONFIG.contactEmail}`} style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.contactEmail}</a>。
              </p>
            </>
          ) : (
            <>
              <h1>Terms of Use</h1>
              <div className="legal-meta">Last Updated: {SITE_CONFIG.privacyUpdatedAtEn}</div>
              <h2>1. License</h2>
              <p>3pace is a local-first AI workspace for macOS and iOS. By installing or using 3pace, you agree to these terms and applicable open-source license terms.</p>
              <h2>2. Third-Party AI Providers</h2>
              <p>3pace connects directly to third-party AI providers (such as Anthropic, OpenAI, and Google) using your own credentials or CLI logins. You remain responsible for complying with each provider&apos;s terms and billing.</p>
              <h2>3. Your Data & Security</h2>
              <p>All workspace data resides locally on your devices. You are responsible for safeguarding your devices, pairing codes, API keys, and backups of <code>~/.3pace</code>.</p>
              <h2>4. Disclaimer</h2>
              <p>AI-generated outputs and automated routines should be reviewed before executing destructive commands or file edits. 3pace is provided &quot;as is&quot; without warranties of any kind.</p>
              <h2>5. Contact</h2>
              <p>
                Questions? Email <a href={`mailto:${SITE_CONFIG.contactEmail}`} style={{ textDecoration: "underline", color: "var(--ink)" }}>{SITE_CONFIG.contactEmail}</a>.
              </p>
            </>
          )}
        </article>
      </main>

      <SiteFooter lang={lang} />
    </>
  );
}
